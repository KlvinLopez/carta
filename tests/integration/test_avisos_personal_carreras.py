"""T-4.70 · activar los avisos de un aparato a la vez que su sesión cambia de manos (ADR-025 §10), con
conexiones de verdad (`tests/carreras_pruebas.py`). Nada de esperas fijas.

El peligro es que quede una suscripción que la pantalla da por buena y que no suena, o que suena a quien ya
salió. Por eso `activar` toma la fila del aparato y lee después de quién es la sesión abierta."""

from __future__ import annotations

import asyncio
import dataclasses
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import CredencialAparato, CredencialPersonal
from app.core.webpush import LlaveDeCarta
from app.db.models import AparatoPersonal, PersonalRestaurante, Restaurante, SuscripcionPersonal
from app.services import aparatos, comanda, telefonos_personal
from app.services.telefonos_dueno import DatosDelNavegador
from tests import (
    carreras_pruebas,  # `testigo` suelto lo tomaría pytest por una prueba
    fabricas,
)
from tests.aparato_pruebas import autorizar
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import corre, detenida, espera_a, sin_confirmar, terminan
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import hash_de_pin_de_prueba
from tests.push_pruebas import Navegador, llave_nueva

Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]


class SinTope:
    def reservar(self, _: UUID) -> None: ...
    def soltar(self, _: UUID, *, fallo: bool) -> None: ...


@dataclass
class Escena:
    motor: AsyncEngine
    mesa: MesaReal
    llave: LlaveDeCarta
    slug: str
    aparato: UUID
    marisol: UUID
    beto: UUID

    async def haz(self, que: Que) -> Any:
        async with self.mesa.fabrica() as s:
            return await que(s)

    def entrar(self, quien: UUID) -> Que:
        async def con_pin(s: AsyncSession) -> CredencialPersonal:
            entrada = await comanda.entrar_con_pin(
                s,
                slug=self.slug,
                personal_id=quien,
                pin="1234",
                topes=SinTope(),
                aparato_id=self.aparato,
            )
            return entrada.credencial

        return con_pin

    def salir(self, credencial: CredencialPersonal) -> Que:
        return lambda s: aparatos.anotar_salida(s, self.aparato, credencial)

    def activar(self, credencial: CredencialPersonal, n: Navegador | None = None) -> Que:
        datos = DatosDelNavegador(**(n or Navegador.nuevo()).datos)
        return lambda s: telefonos_personal.activar(
            s, self.llave, credencial=credencial, datos=datos
        )

    async def quitar(self, s: AsyncSession) -> None:
        await telefonos_personal.quitar(
            s, restaurante_id=self.mesa.restaurante_id, aparato_id=self.aparato
        )

    async def le_suena(self) -> bool:
        async with self.mesa.fabrica() as s:
            quienes = await telefonos_personal.a_quien(s, self.llave, self.mesa.restaurante_id)
        return bool(quienes)

    async def cuantas(self) -> int:
        async with self.mesa.fabrica() as s:
            donde = SuscripcionPersonal.aparato_id == self.aparato
            return int(await s.scalar(select(func.count()).where(donde)) or 0)


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        async with mesa.fabrica() as s:
            gente = [
                PersonalRestaurante(
                    restaurante_id=mesa.restaurante_id, nombre=n, pin_hash=hash_de_pin_de_prueba()
                )
                for n in ("Marisol", "Beto")
            ]
            s.add_all(gente)
            slug = await s.scalar(
                select(Restaurante.slug).where(Restaurante.id == mesa.restaurante_id)
            )
            assert slug is not None
            aparato, _ = await autorizar(s, mesa.restaurante_id)
        yield Escena(motor_pruebas, mesa, llave_nueva(), slug, aparato.id, gente[0].id, gente[1].id)


def _codigo(respuesta: Any) -> str | None:
    return respuesta.codigo if isinstance(respuesta, ErrorCarta) else None


async def _en_orden(e: Escena, parche: pytest.MonkeyPatch, primero: Que, segundo: Que) -> list[Any]:
    """`primero` con todo escrito y sin confirmar; `segundo` llega y espera por él."""
    async with sin_confirmar(e, parche, primero) as uno, corre(e, segundo) as dos:
        await espera_a(e, dos.c, uno.c)
        uno.seguir.set()
        return await terminan(uno, dos)


@pytest.mark.ac("AC-45.32")
async def test_marisol_activa_mientras_beto_entra(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    de_marisol = await e.haz(e.entrar(e.marisol))
    # Beto ya escribió que la sesión abierta es la suya y todavía no confirma (`entrar` confirma antes el
    # intento: detenerlo en su primer `commit` no cruza nada).
    async with (
        detenida(
            e,
            monkeypatch,
            aparatos,
            "anotar_entrada",
            e.entrar(e.beto),
            antes=aparatos.anotar_entrada,
        ) as beto,
        corre(e, e.activar(de_marisol)) as marisol,
    ):
        await espera_a(e, marisol.c, beto.c)
        beto.seguir.set()
        _, activada = await terminan(beto, marisol)
    assert _codigo(activada) == "AVISOS_PIDEN_TU_PIN"
    assert await e.cuantas() == 0 and not await e.le_suena()


@pytest.mark.ac("AC-45.32")
async def test_beto_entra_mientras_marisol_activa(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    de_marisol = await e.haz(e.entrar(e.marisol))
    activada, de_beto = await _en_orden(e, monkeypatch, e.activar(de_marisol), e.entrar(e.beto))
    assert activada is None and await e.le_suena()
    # Desde aquí le suena a Beto: el «Salir» de Marisol no lo calla y el suyo sí.
    await e.haz(e.salir(de_marisol))
    assert await e.le_suena()
    await e.haz(e.salir(de_beto))
    assert await e.cuantas() == 1 and not await e.le_suena()


@pytest.mark.ac("AC-45.32")
async def test_activar_que_llega_con_el_salir(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    de_marisol = await e.haz(e.entrar(e.marisol))
    _, activada = await _en_orden(e, monkeypatch, e.salir(de_marisol), e.activar(de_marisol))
    assert _codigo(activada) == "AVISOS_PIDEN_TU_PIN"
    assert await e.cuantas() == 0 and not await e.le_suena()
    de_marisol = await e.haz(e.entrar(e.marisol))
    await _en_orden(e, monkeypatch, e.activar(de_marisol), e.salir(de_marisol))
    assert await e.cuantas() == 1 and not await e.le_suena()


@pytest.mark.ac("AC-45.32")
async def test_activar_mientras_dan_de_baja_el_aparato(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    de_marisol = await e.haz(e.entrar(e.marisol))

    async def baja(s: AsyncSession) -> None:
        await s.execute(
            update(AparatoPersonal)
            .where(AparatoPersonal.id == e.aparato)
            .values(activo=False, baja_en=func.clock_timestamp(), motivo_baja="dueno")
        )
        await s.commit()

    _, activada = await _en_orden(e, monkeypatch, baja, e.activar(de_marisol))
    assert _codigo(activada) == "APARATO_NO_AUTORIZADO" and await e.cuantas() == 0


@pytest.mark.ac("AC-45.32")
async def test_dos_en_el_mismo_segundo_y_en_el_mismo_microsegundo(escena: Escena) -> None:
    """«Salir» compara persona **y** emisión: con la misma hora, la de otra persona no se toca."""
    e = escena
    de_beto = await e.haz(e.entrar(e.beto))
    await e.haz(e.activar(de_beto))
    await e.haz(e.salir(dataclasses.replace(de_beto, personal_id=e.marisol)))
    assert await e.le_suena()
    await e.haz(e.salir(de_beto))
    assert not await e.le_suena()


@pytest.mark.ac("AC-45.35")
async def test_la_misma_direccion_en_dos_aparatos_a_la_vez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e, n = escena, Navegador.nuevo()
    async with e.mesa.fabrica() as s:
        fila, _ = await autorizar(s, e.mesa.restaurante_id)
    otro = dataclasses.replace(e, aparato=fila.id)
    aqui, alla = await e.haz(e.entrar(e.marisol)), await e.haz(otro.entrar(e.beto))
    uno, dos = await _en_orden(e, monkeypatch, e.activar(aqui, n), otro.activar(alla, n))
    assert (uno, _codigo(dos)) == (None, "SUSCRIPCION_NO_VALIDA")
    assert (await e.cuantas(), await otro.cuantas()) == (1, 0)


@pytest.mark.ac("AC-45.35")
async def test_quitar_que_llega_mientras_se_activa(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dos pestañas de la misma tablet. Sin esperar, «Quitar» no ve la que se está activando y dice que ya no
    recibe."""
    e = escena
    de_marisol = await e.haz(e.entrar(e.marisol))
    await _en_orden(e, monkeypatch, e.activar(de_marisol), e.quitar)
    assert await e.cuantas() == 0
    await e.haz(e.activar(de_marisol))
    await _en_orden(e, monkeypatch, e.quitar, e.activar(de_marisol))
    assert await e.cuantas() == 1 and await e.le_suena()


async def _dos_que_se_cambian(e: Escena) -> list[tuple[Escena, Que]]:
    """Dos aparatos con sus avisos, por el id de su suscripción, y cada uno pidiendo la dirección del otro."""
    async with e.mesa.fabrica() as s:
        fila, _ = await autorizar(s, e.mesa.restaurante_id)
    otro = dataclasses.replace(e, aparato=fila.id)
    aqui, alla = await e.haz(e.entrar(e.marisol)), await e.haz(otro.entrar(e.beto))
    x, y = Navegador.nuevo(), Navegador.nuevo()
    await e.haz(e.activar(aqui, x))
    await e.haz(otro.activar(alla, y))
    async with e.mesa.fabrica() as s:
        por_id = await s.scalars(
            select(SuscripcionPersonal.aparato_id)
            .where(SuscripcionPersonal.restaurante_id == e.mesa.restaurante_id)
            .order_by(SuscripcionPersonal.id)
        )
    dos = {e.aparato: (e, e.activar(aqui, y)), otro.aparato: (otro, otro.activar(alla, x))}
    return [dos[a] for a in por_id]


@pytest.mark.ac("AC-45.35")
async def test_dos_aparatos_que_se_cambian_la_direccion_a_la_vez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cada uno borra la suya y pide la del otro: sin tomarlas antes, 34 de 36 cruces acababan en un abrazo
    mortal (medido el 25 de diciembre de 2026)."""
    e = escena
    (a, pide_a), (b, pide_b) = await _dos_que_se_cambian(e)
    toma = telefonos_personal._tomar_las_que_toca
    async with (
        detenida(e, monkeypatch, telefonos_personal, toma.__name__, pide_a, antes=toma) as uno,
        corre(e, pide_b) as dos,
    ):
        await espera_a(e, dos.c, uno.c)
        uno.seguir.set()
        respuestas = await terminan(uno, dos)
    assert [_codigo(r) for r in respuestas] == ["SUSCRIPCION_NO_VALIDA"] * 2
    assert (await a.cuantas(), await b.cuantas()) == (1, 1)


@pytest.mark.ac("AC-45.35")
async def test_las_dos_suscripciones_se_toman_por_id(escena: Escena) -> None:
    """Quien tiene la de id mayor espera por la otra sin haber tomado la suya."""
    e = escena
    (menor, _), (mayor, pide) = await _dos_que_se_cambian(e)
    toma = "SELECT 1 FROM suscripcion_personal WHERE aparato_id = :a FOR UPDATE"
    async with (
        carreras_pruebas.testigo(e, toma, a=menor.aparato) as t,
        corre(e, pide) as uno,
    ):
        await espera_a(e, uno.c, t)
        async with carreras_pruebas.testigo(e, toma + " NOWAIT", a=mayor.aparato):
            pass
        await t.s.rollback()
        assert [_codigo(r) for r in await terminan(uno)] == ["SUSCRIPCION_NO_VALIDA"]


@pytest.mark.ac("AC-41.12")
async def test_autorizarse_en_otro_restaurante_no_espera_a_la_baja_del_primero(
    escena: Escena, motor_pruebas: AsyncEngine
) -> None:
    """Retira un aparato del primero sin tomar su fila de `restaurante`: la baja la tiene completa mientras
    decide, y no toca aparatos."""
    e = escena
    async with e.mesa.fabrica() as s:
        fila, valor = await autorizar(s, e.mesa.restaurante_id)
    actual = CredencialAparato(fila.id, valor.partition(".")[2])
    dueno: UUID | None = None
    try:
        async with mesa_confirmada(motor_pruebas) as otra:
            async with otra.fabrica() as s:
                restaurante = await s.get_one(Restaurante, otra.restaurante_id)
                dueno = (await fabricas.crear_operador(s, restaurante)).usuario_id
                pase = await aparatos.pedir_pase(s, otra.restaurante_id, dueno)
            toma = "SELECT 1 FROM restaurante WHERE id = :r FOR UPDATE"
            async with (
                carreras_pruebas.testigo(e, toma, r=e.mesa.restaurante_id),
                otra.fabrica() as s,
            ):
                # Menos que los 5 s de las pruebas, y con margen para su `COMMIT`, que también espera un candado (`/pruebas`).
                await s.execute(text("SET lock_timeout = '3s'"))
                await aparatos.canjear_pase(s, pase.secreto, pase.slug, actual)
            async with e.mesa.fabrica() as s:
                assert not (await s.get_one(AparatoPersonal, fila.id)).activo
    finally:
        # Un usuario no cuelga de su restaurante: se quedaba en la base en cada corrida.
        async with e.mesa.fabrica() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": dueno})
            await s.commit()


async def test_un_aparato_ocupado_no_deja_esperando(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    monkeypatch.setattr(telefonos_personal, "PLAZO_CANDADO_MS", 50)
    de_marisol = await e.haz(e.entrar(e.marisol))
    toma = "SELECT 1 FROM aparato_personal WHERE id = :a FOR UPDATE"
    async with carreras_pruebas.testigo(e, toma, a=e.aparato):
        for que in (e.activar(de_marisol), e.quitar):
            # Antes de los 5 s que ya pone la conexión de las pruebas: el plazo es el suyo.
            with pytest.raises(Exception, match="lock timeout"):
                await asyncio.wait_for(e.haz(que), 2)
    assert await e.cuantas() == 0
