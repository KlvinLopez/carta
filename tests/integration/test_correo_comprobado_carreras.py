"""T-4.58 · lo que pasa a la vez con el correo de un restaurante (ADR-025 §7), en los dos órdenes y con
conexiones de verdad (`tests/carreras_pruebas.py`). Nada de esperas fijas."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import AsyncExitStack
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.firebase import obtener_verificador
from app.db.models import (
    ComprobacionCorreo,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.main import app
from app.services import alertas, bajas, correo_comprobado, operadores
from app.services.alertas import ErrorCorreo
from app.services.correo_comprobado import (
    CANDADO_UNICO,
    Estado,
    Mandador,
    Situacion,
    obtener_mandador,
)
from tests import carreras_pruebas  # `testigo` suelto lo tomaría pytest por una prueba
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de
from tests.avisos_pruebas import cliente_confirmado
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import conexion, corre, detenida, espera_a, sin_confirmar, terminan
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.correo_pruebas import Resend

CUENTA = "lupe@correo.example"
OTRO = "caja@laceiba.example"
Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]
TOMA_EL_UNICO = f"SELECT pg_advisory_xact_lock({CANDADO_UNICO})"
TOMA_EL_RESTAURANTE = "SELECT 1 FROM restaurante WHERE id = :r FOR UPDATE"


@dataclass
class Escena:
    motor: AsyncEngine
    mesa: MesaReal
    lupe: UUID
    resend: Resend
    mandador: Mandador
    cuentas: list[UUID] = field(default_factory=list)

    @property
    def rid(self) -> UUID:
        return self.mesa.restaurante_id

    def pedir(self, rid: UUID | None = None, quien: UUID | None = None) -> Que:
        return lambda s: correo_comprobado.pedir(
            s,
            self.mandador,
            restaurante_id=rid or self.rid,
            usuario_id=quien or self.lupe,
            de_la_cuenta=CUENTA,
        )

    async def abrir_el_panel(self, s: AsyncSession) -> None:
        await correo_comprobado.comprobar_los_suyos(s, self.lupe, CUENTA)

    def guardar(self, correo: str) -> Que:
        async def que(s: AsyncSession) -> None:
            restaurante = await s.get(Restaurante, self.rid)
            assert restaurante is not None
            await operadores.actualizar_restaurante(s, restaurante, {"email": correo})

        return que

    async def perder_el_rol(self, s: AsyncSession) -> None:
        await s.execute(
            update(OperadorRestaurante)
            .where(OperadorRestaurante.usuario_id == self.lupe)
            .values(activo=False)
        )
        await s.commit()

    async def baja(self, s: AsyncSession) -> None:
        await bajas.dar_de_baja(
            s, self.lupe, self.rid, nombre="carrera comanda", entro_en=datetime.now(UTC)
        )

    def con_el_pase(self, que: Callable[[AsyncSession, Any], Any], cual: int = -1) -> Que:
        pase = self.resend.llegaron[cual].pase

        async def corre_con(s: AsyncSession) -> None:
            envio = await correo_comprobado.leer_pase(s, pase)
            await s.rollback()  # nada de lo leído antes del candado decide
            await que(s, envio)

        return corre_con

    def aceptar(self, cual: int = -1) -> Que:
        return self.con_el_pase(correo_comprobado.aceptar, cual)

    def rechazar(self, cual: int = -1) -> Que:
        return self.con_el_pase(correo_comprobado.rechazar, cual)

    async def ya_salio(self, s: AsyncSession) -> None:
        """Que pedir otro no se confunda con un segundo toque."""
        await s.execute(
            update(ComprobacionCorreo).values(
                pedida_en=ComprobacionCorreo.pedida_en - correo_comprobado.EN_CURSO
            )
        )
        await s.commit()

    async def haz(self, *que: Que) -> None:
        async with self.mesa.fabrica() as s:
            for uno in que:
                await uno(s)

    async def recibe(self) -> str | None:
        async with self.mesa.fabrica() as s:
            destino = await alertas.leer_destino(s, self.rid)
            return destino.correo if destino else None

    async def situacion(self) -> Situacion:
        async with self.mesa.fabrica() as s:
            return await correo_comprobado.situacion(s, self.mandador, self.rid, self.lupe, None)

    async def filas(self) -> int:
        async with self.mesa.fabrica() as s:
            return int(await s.scalar(select(func.count()).select_from(ComprobacionCorreo)) or 0)

    async def otros(self, cuantos: int, correo: Callable[[int], str]) -> list[tuple[UUID, UUID]]:
        """Restaurantes de cuentas distintas, cada uno con su correo escrito. Se van con el de `mesa`:
        comparten su prefijo."""
        async with self.mesa.fabrica() as s:
            slug = await s.scalar(select(Restaurante.slug).where(Restaurante.id == self.rid))
            pares = []
            for i in range(cuantos):
                r = Restaurante(nombre=f"Otro {i}", slug=f"{slug}-{i}", email=correo(i))
                u = Usuario(firebase_uid=f"uid-correo-{uuid4().hex[:12]}", provider="google")
                s.add_all([r, u])
                await s.flush()
                s.add(
                    OperadorRestaurante(
                        usuario_id=u.id, restaurante_id=r.id, rol=RolOperador.propietario
                    )
                )
                pares.append((r.id, u.id))
                self.cuentas.append(u.id)
            await s.commit()
            return pares


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        async with mesa.fabrica() as s:
            await s.execute(text("DELETE FROM comprobacion_correo"))  # restos de otra corrida
            lupe = Usuario(firebase_uid=f"uid-correo-{uuid4().hex[:12]}", provider="google")
            s.add(lupe)
            await s.flush()
            s.add(
                OperadorRestaurante(
                    usuario_id=lupe.id,
                    restaurante_id=mesa.restaurante_id,
                    rol=RolOperador.propietario,
                )
            )
            await s.execute(
                update(Restaurante).where(Restaurante.id == mesa.restaurante_id).values(email=OTRO)
            )
            await s.commit()
        resend = Resend()
        e = Escena(motor_pruebas, mesa, lupe.id, resend, resend.mandador(), [lupe.id])
        try:
            yield e
        finally:
            async with mesa.fabrica() as s:
                # Antes que las cuentas: la que comprobó un correo no se borra (`RESTRICT`).
                await s.execute(
                    text(
                        "UPDATE restaurante SET correo_comprobado_huella = NULL, "
                        "correo_comprobado_usuario_id = NULL "
                        "WHERE correo_comprobado_usuario_id = ANY(:u)"
                    ),
                    {"u": e.cuentas},
                )
                async with borrado_fisico(s):
                    await s.execute(
                        text("DELETE FROM usuario WHERE id = ANY(:u)"), {"u": e.cuentas}
                    )
                await s.commit()


def _codigo(respuesta: Any) -> str | None:
    return respuesta.codigo if isinstance(respuesta, ErrorCarta) else None


async def _en_orden(e: Escena, parche: pytest.MonkeyPatch, primero: Que, segundo: Que) -> list[Any]:
    """`primero` con todo escrito y sin confirmar; `segundo` llega y espera por él."""
    async with sin_confirmar(e, parche, primero) as uno, corre(e, segundo) as dos:
        await espera_a(e, dos.c, uno.c)
        uno.seguir.set()
        return await terminan(uno, dos)


# --- Cambiar el correo mientras alguien toca el botón --------------------------------------------


@pytest.mark.ac("AC-45.5")
@pytest.mark.parametrize("primero", ["guardar", "aceptar"])
async def test_cambiar_el_correo_mientras_tocan_el_boton(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    e = escena
    await e.haz(e.pedir())
    orden = [e.guardar("nuevo@laceiba.example"), e.aceptar()]
    if primero == "aceptar":
        orden.reverse()
    uno, dos = await _en_orden(e, monkeypatch, *orden)
    assert _codigo(uno) is None
    assert _codigo(dos) == ("ENLACE_YA_NO_SIRVE" if primero == "guardar" else None)
    assert (await e.situacion()).estado is Estado.FALTA and await e.recibe() is None


# --- Mandar otro mientras tocan el de antes -------------------------------------------------------


@pytest.mark.ac("AC-45.5")
async def test_mandar_otro_gana_al_boton_del_de_antes(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    await e.haz(e.pedir(), e.ya_salio)
    _, dos = await _en_orden(e, monkeypatch, e.pedir(), e.aceptar(0))
    assert _codigo(dos) == "ENLACE_YA_NO_SIRVE"
    assert await e.recibe() is None and (await e.situacion()).estado is Estado.ESPERANDO
    await e.haz(e.aceptar())
    assert await e.recibe() == OTRO


@pytest.mark.ac("AC-45.5")
async def test_si_el_boton_llega_antes_ya_no_se_manda_otro(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    await e.haz(e.pedir(), e.ya_salio)
    _, dos = await _en_orden(e, monkeypatch, e.aceptar(), e.pedir())
    assert dos.estado is Estado.COMPROBADO
    assert await e.recibe() == OTRO and len(e.resend.llegaron) == 1


# --- Aceptar y rechazar a la vez ------------------------------------------------------------------


@pytest.mark.ac("AC-45.4")
@pytest.mark.parametrize("primero", ["aceptar", "rechazar"])
async def test_el_no_gana_al_si_en_los_dos_ordenes(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    e = escena
    await e.haz(e.pedir())
    orden = [e.aceptar(), e.rechazar()]
    if primero == "rechazar":
        orden.reverse()
    uno, dos = await _en_orden(e, monkeypatch, *orden)
    assert _codigo(uno) is None
    assert _codigo(dos) == ("ENLACE_YA_NO_SIRVE" if primero == "rechazar" else None)
    assert await e.recibe() is None and (await e.situacion()).estado is Estado.RECHAZADO


@pytest.mark.ac("AC-45.4")
@pytest.mark.parametrize("primero", ["aceptar", "rechazar"])
async def test_rechazar_el_equivocado_mientras_aceptan_el_bueno(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    e = escena
    await e.haz(e.pedir(), e.guardar("bueno@laceiba.example"), e.pedir())
    orden = [e.aceptar(1), e.rechazar(0)]
    if primero == "rechazar":
        orden.reverse()
    assert [_codigo(r) for r in await _en_orden(e, monkeypatch, *orden)] == [None, None]
    assert await e.recibe() == "bueno@laceiba.example"


# --- Perder el rol mientras se comprueba solo -----------------------------------------------------


@pytest.mark.ac("AC-45.2")
@pytest.mark.parametrize("punto", ["_lo_de_su_cuenta", "_guardar_comprobado"])
async def test_perder_el_rol_mientras_se_comprueba_solo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, punto: str
) -> None:
    """Con el restaurante tomado, antes de volver a leer el rol y después de leerlo."""
    e = escena
    await e.haz(e.guardar(CUENTA))
    async with detenida(e, monkeypatch, correo_comprobado, punto, e.abrir_el_panel) as abriendo:
        await e.haz(e.perder_el_rol)
        abriendo.seguir.set()
        await terminan(abriendo)
    assert await e.recibe() is None
    async with e.mesa.fabrica() as s:
        cuenta = await s.scalar(
            select(Restaurante.correo_comprobado_usuario_id).where(Restaurante.id == e.rid)
        )
    assert cuenta == (None if punto == "_lo_de_su_cuenta" else e.lupe)


@pytest.mark.ac("AC-45.2")
async def test_el_rol_que_se_esta_perdiendo_deja_de_valer_al_confirmarse(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    await e.haz(e.guardar(CUENTA))
    async with sin_confirmar(e, monkeypatch, e.perder_el_rol) as perdiendo:
        await e.haz(e.abrir_el_panel)  # todavía no se ve
        assert await e.recibe() == CUENTA
        perdiendo.seguir.set()
        await terminan(perdiendo)
    assert await e.recibe() is None


@pytest.mark.ac("AC-45.2")
@pytest.mark.parametrize("primero", ["guardar", "abrir"])
async def test_abrir_el_panel_mientras_otra_persona_cambia_el_correo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    e = escena
    await e.haz(e.guardar(CUENTA))
    if primero == "abrir":
        await _en_orden(e, monkeypatch, e.abrir_el_panel, e.guardar(OTRO))
    else:
        async with sin_confirmar(e, monkeypatch, e.guardar(OTRO)) as guardando:
            await asyncio.wait_for(e.haz(e.abrir_el_panel), 2)  # no espera: lo deja para después
            guardando.seguir.set()
            await terminan(guardando)
    assert await e.recibe() is None
    await e.haz(e.abrir_el_panel)
    assert await e.recibe() is None


@pytest.mark.ac("AC-45.2")
async def test_abrir_el_panel_no_espera_a_quien_tiene_el_restaurante(escena: Escena) -> None:
    e = escena
    await e.haz(e.guardar(CUENTA))
    async with carreras_pruebas.testigo(e, TOMA_EL_RESTAURANTE, r=e.rid) as t:
        await asyncio.wait_for(e.haz(e.abrir_el_panel), 2)
        assert await e.recibe() is None
        await t.s.rollback()
    await e.haz(e.abrir_el_panel)
    assert await e.recibe() == CUENTA


@pytest.mark.ac("AC-45.2")
async def test_el_503_del_correo_dice_cuanto_esperar(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    monkeypatch.setattr(correo_comprobado, "PLAZO_CANDADO_MS", 200)
    monkeypatch.setitem(app.dependency_overrides, obtener_mandador, lambda: e.mandador)
    monkeypatch.setitem(
        app.dependency_overrides, obtener_verificador, lambda: VERIFICADOR_DE_PRUEBA
    )
    async with e.mesa.fabrica() as s:
        lupe = await s.scalar(select(Usuario.firebase_uid).where(Usuario.id == e.lupe))
    assert lupe is not None
    async with (
        await cliente_confirmado() as cliente,
        carreras_pruebas.testigo(e, TOMA_EL_RESTAURANTE, r=e.rid) as t,
    ):
        respuesta = await cliente.post(
            f"/api/v1/admin/restaurantes/{e.rid}/correo/comprobacion",
            headers=cabecera_de(lupe, correo=CUENTA),
        )
        await t.s.rollback()
    assert respuesta.status_code == 503, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "3"
    assert e.resend.llegaron == [] and await e.filas() == 0


@pytest.mark.ac("AC-45.6")
async def test_quien_deja_de_ser_dueno_mientras_espera_no_manda_nada(escena: Escena) -> None:
    e = escena
    async with (
        carreras_pruebas.testigo(e, TOMA_EL_RESTAURANTE, r=e.rid) as t,
        corre(e, e.pedir()) as pidiendo,
    ):
        await espera_a(e, pidiendo.c, t)
        await e.haz(e.perder_el_rol)
        await t.s.rollback()
        (r,) = await terminan(pidiendo)
    assert _codigo(r) == "RECURSO_NO_ENCONTRADO"
    assert e.resend.llegaron == [] and await e.filas() == 0


# --- Diez a la vez contra los topes ----------------------------------------------------------------


async def _a_la_vez(e: Escena, que: list[Que]) -> list[Any]:
    """Todas llegan al candado único mientras un testigo lo tiene, y se suelta cuando ya esperan."""
    async with carreras_pruebas.testigo(e, TOMA_EL_UNICO) as t, AsyncExitStack() as pila:
        en_curso = [await pila.enter_async_context(corre(e, uno)) for uno in que]
        for uno in en_curso:
            await espera_a(e, uno.c, t, *(otro.c for otro in en_curso))
        await t.s.rollback()
        return await terminan(*en_curso)


@pytest.mark.ac("AC-45.7")
async def test_diez_a_la_vez_al_mismo_buzon_no_pasan_de_seis(escena: Escena) -> None:
    e = escena
    pares = await e.otros(10, lambda i: f"victima+{i}@x.example")
    resultados = await _a_la_vez(e, [e.pedir(r, u) for r, u in pares])
    assert sorted(str(_codigo(r)) for r in resultados) == sorted(
        ["None"] * correo_comprobado.POR_BUZON + ["YA_NO_CABEN_CORREOS"] * 4
    )
    assert len(e.resend.llegaron) == await e.filas() == correo_comprobado.POR_BUZON


@pytest.mark.ac("AC-45.7")
async def test_diez_a_la_vez_de_la_misma_cuenta_no_pasan_de_tres(escena: Escena) -> None:
    e = escena
    pares = await e.otros(10, lambda i: f"r{i}@x.example")
    async with e.mesa.fabrica() as s:
        s.add_all(
            OperadorRestaurante(usuario_id=e.lupe, restaurante_id=r, rol=RolOperador.propietario)
            for r, _ in pares
        )
        await s.commit()
    await _a_la_vez(e, [e.pedir(r) for r, _ in pares])
    assert len(e.resend.llegaron) == await e.filas() == correo_comprobado.POR_CUENTA


@pytest.mark.ac("AC-45.1")
async def test_diez_toques_a_la_vez_mandan_un_correo(escena: Escena) -> None:
    e = escena
    async with (
        carreras_pruebas.testigo(e, TOMA_EL_RESTAURANTE, r=e.rid) as t,
        AsyncExitStack() as pila,
    ):
        en_curso = [await pila.enter_async_context(corre(e, e.pedir())) for _ in range(10)]
        for uno in en_curso:
            await espera_a(e, uno.c, t, *(otro.c for otro in en_curso))
        await t.s.rollback()
        resultados = await terminan(*en_curso)
    assert {r.estado for r in resultados} <= {Estado.ESPERANDO, Estado.SIN_SABER}
    assert len(e.resend.llegaron) == await e.filas() == 1


# --- Con la baja del restaurante, que lo toma con el candado completo ------------------------------


@pytest.mark.ac("AC-45.5")
@pytest.mark.parametrize("que", ["pedir", "aceptar", "rechazar"])
async def test_lo_que_llega_durante_la_baja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    e = escena
    await e.haz(e.pedir())
    _, dos = await _en_orden(e, monkeypatch, e.baja, getattr(e, que)())
    assert (
        _codigo(dos)
        == {
            "pedir": "RECURSO_NO_ENCONTRADO",
            "aceptar": "ENLACE_YA_NO_SIRVE",
            "rechazar": None,
        }[que]
    )
    assert len(e.resend.llegaron) == 1


@pytest.mark.ac("AC-45.7")
async def test_la_baja_no_se_abraza_con_quien_espera_el_candado_unico(escena: Escena) -> None:
    """`pedir` tiene el restaurante y espera el único; la baja espera el restaurante. Nadie espera al
    revés: al soltarse el único terminan los dos."""
    e = escena
    async with (
        carreras_pruebas.testigo(e, TOMA_EL_UNICO) as t,
        corre(e, e.pedir()) as pidiendo,
    ):
        await espera_a(e, pidiendo.c, t)
        async with corre(e, e.baja) as dando:
            await espera_a(e, dando.c, pidiendo.c)
            await t.s.rollback()
            pedido, baja = await terminan(pidiendo, dando)
    assert _codigo(pedido) in (None, "RECURSO_NO_ENCONTRADO") and _codigo(baja) is None
    assert len(e.resend.llegaron) == 1


# --- Mientras Resend contesta -----------------------------------------------------------------------


@dataclass
class Lento:
    """Un enviador que espera a que la prueba decida cómo termina."""

    llego: asyncio.Event = field(default_factory=asyncio.Event)
    seguir: asyncio.Event = field(default_factory=asyncio.Event)
    falla: ErrorCorreo | None = None

    async def enviar(self, *_: Any, **__: Any) -> None:
        self.llego.set()
        await self.seguir.wait()
        if self.falla:
            raise self.falla


@pytest.mark.ac("AC-45.1")
async def test_nadie_espera_a_resend_con_un_candado_en_la_mano(escena: Escena) -> None:
    e = escena
    lento = Lento()
    e.mandador = Mandador(lento)
    async with corre(e, e.pedir()) as pidiendo:
        await asyncio.wait_for(lento.llego.wait(), 5)
        async with conexion(e) as c:
            await c.s.execute(text("SET LOCAL lock_timeout = '500ms'"))
            await c.s.execute(text(TOMA_EL_RESTAURANTE), {"r": e.rid})
            await c.s.execute(text(TOMA_EL_UNICO))
        lento.seguir.set()
        await terminan(pidiendo)


@pytest.mark.ac("AC-45.5")
@pytest.mark.parametrize("tarde", [False, True])
async def test_lo_que_no_salio_se_quita_solo_si_nadie_pudo_repetirlo(
    escena: Escena, tarde: bool
) -> None:
    e = escena
    lento = Lento(falla=ErrorCorreo("no se pudo llamar a Resend (ConnectError)"))
    e.mandador = Mandador(lento)
    async with corre(e, e.pedir()) as pidiendo:
        await asyncio.wait_for(lento.llego.wait(), 5)
        if tarde:
            await e.haz(e.ya_salio)
        lento.seguir.set()
        (r,) = await terminan(pidiendo)
    assert _codigo(r) == "CORREO_NO_SALIO"
    assert await e.filas() == int(tarde)
