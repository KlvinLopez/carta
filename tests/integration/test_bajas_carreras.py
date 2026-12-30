"""T-4.47 · lo que pasa a la vez que una baja, con conexiones reales (ADR-024 §4, skill /pruebas §3).

La regla que cuidan: **nadie queda sentado en un restaurante apagado y ninguna comanda se pierde.** La
baja toma el restaurante `FOR UPDATE` y **después** cuenta las mesas; abrir una mesa necesita esa fila
`FOR KEY SHARE`, así que las dos siempre se esperan. Cada cruce va en los dos órdenes y sin esperas
fijas (`tests/carreras_pruebas.py`): `sin_confirmar` deja a alguien con todo escrito y a punto de
confirmar, y `espera_a` pregunta a PostgreSQL quién detiene a quién.

`terminan` vuelve a lanzar cualquier fallo que no sea un `ErrorCarta`: un abrazo mortal sale ahí.
"""

from __future__ import annotations

import asyncio
import os
import time
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.firebase import obtener_verificador
from app.db.models import (
    AparatoPersonal,
    BajaRestaurante,
    CategoriaMenu,
    Comanda,
    FotoPorBorrar,
    ImportacionMenu,
    ItemOrden,
    LlaveMesa,
    Mesa,
    MiembroSesion,
    OperadorRestaurante,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    RolOperador,
    RolPersonal,
    SesionGrupal,
    Usuario,
)
from app.main import app
from app.schemas.importacion import ResultadoImportacion
from app.services import (
    aparatos,
    assets,
    bajas,
    ciclo,
    correcciones,
    entrada,
    fotos_sin_uso,
    importaciones,
    llaves,
    mesas,
    operadores,
    personal,
)
from app.services import sesion as servicio_sesion
from app.services.assets import AlmacenLocal
from app.services.entrada import AutorPersonal
from tests import carreras_pruebas  # `testigo` suelto lo tomaría pytest por una prueba
from tests.aparato_pruebas import autorizar
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de
from tests.avisos_pruebas import cliente_confirmado
from tests.bd_pruebas import RAIZ
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import corre, detenida, espera_a, sin_confirmar, terminan
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import hash_de_pin_de_prueba

FOTO = Path(__file__).resolve().parents[1] / "fixtures" / "fotos" / "churros.jpg"
NOMBRE = "carrera COMÁNDA"  # `mesa_confirmada` lo llama «Carrera comanda»
Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]


@dataclass
class Escena:
    """Un restaurante confirmado: su dueña, una mesera con su aparato y dos importaciones."""

    motor: AsyncEngine
    mesa: MesaReal
    lupe: UUID
    marisol: AutorPersonal
    luis: UUID
    lista: UUID  # importación por confirmar
    fallida: UUID  # importación por reintentar
    almacen: AlmacenLocal

    @property
    def rid(self) -> UUID:
        return self.mesa.restaurante_id

    async def baja(self, s: AsyncSession) -> tuple[bajas.Baja, bajas.DatosDelAviso | None]:
        return await bajas.dar_de_baja(
            s, self.lupe, self.rid, nombre=NOMBRE, entro_en=datetime.now(UTC)
        )

    async def leer(self, consulta: Any) -> Any:
        async with self.mesa.fabrica() as s:
            return await s.scalar(consulta)

    async def activo(self) -> bool:
        return bool(await self.leer(select(Restaurante.activo).where(Restaurante.id == self.rid)))

    async def mesas_vivas(self) -> int:
        return int(
            await self.leer(
                select(func.count())
                .select_from(SesionGrupal)
                .where(
                    SesionGrupal.restaurante_id == self.rid,
                    SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
                )
            )
        )

    async def nadie_sentado_con_todo_apagado(self) -> None:
        assert await self.activo() or await self.mesas_vivas() == 0


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine, tmp_path: Path) -> AsyncIterator[Escena]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        rid = mesa.restaurante_id
        async with mesa.fabrica() as s:
            lupe = Usuario(firebase_uid=f"uid-baja-{uuid4().hex[:12]}", provider="google")
            gente = [
                PersonalRestaurante(restaurante_id=rid, nombre=n, pin_hash=hash_de_pin_de_prueba())
                for n in ("Marisol", "Luis")
            ]
            s.add_all([lupe, *gente])
            await s.flush()
            s.add(
                OperadorRestaurante(
                    usuario_id=lupe.id, restaurante_id=rid, rol=RolOperador.propietario
                )
            )
            filas = [
                ImportacionMenu(
                    restaurante_id=rid,
                    solicitado_por=lupe.id,
                    archivo_url=f"importaciones/{rid}/{estado}.pdf",
                    archivo_tipo="application/pdf",
                    estado=estado,
                    intentos=1,
                    resultado={} if estado == "listo" else None,
                )
                for estado in ("listo", "fallido")
            ]
            s.add_all(filas)
            await s.commit()
            aparato, _ = await autorizar(s, rid)
        try:
            yield Escena(
                motor=motor_pruebas,
                mesa=mesa,
                lupe=lupe.id,
                marisol=AutorPersonal(personal_id=gente[0].id, aparato_id=aparato.id),
                luis=gente[1].id,
                lista=filas[0].id,
                fallida=filas[1].id,
                almacen=AlmacenLocal(tmp_path),
            )
        finally:
            async with mesa.fabrica() as s:
                async with borrado_fisico(s):
                    # Antes que el restaurante: la importación retiene a su usuario (`RESTRICT`).
                    await s.execute(
                        text("DELETE FROM importacion_menu WHERE restaurante_id = :r"), {"r": rid}
                    )
                    await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": lupe.id})
                await s.commit()


TOMA_EL_RESTAURANTE = "SELECT 1 FROM restaurante WHERE id = :r FOR UPDATE"


def _suspender(e: Escena) -> str:
    """La sentencia de `deploy/README.md` con que Carta apaga un restaurante."""
    guia = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
    sql = guia[guia.index("**Suspender.**") :].split("```sql\n", 1)[1].split("```", 1)[0]
    assert "**Pulsa Run dos veces**" in guia
    return sql.replace("<id del restaurante>", str(e.rid))


def _codigo(respuesta: Any) -> tuple[int, str]:
    assert isinstance(respuesta, ErrorCarta), respuesta
    return respuesta.http, respuesta.codigo


async def _llave(e: Escena) -> llaves.LlaveDada:
    async with e.mesa.fabrica() as s:
        return await llaves.dar_del_personal(s, e.rid, e.mesa.mesa.id, e.marisol)


def _entrar(token: str) -> Que:
    return lambda s: entrada.entrar(s, None, llave=token)


# Dónde se queda la baja mientras llega el otro: recién tomado el candado, sin haber contado, o con todo
# escrito y sin confirmar.
def _baja_detenida(e: Escena, parche: pytest.MonkeyPatch, donde: str) -> Any:
    if donde == "sin-contar":
        return detenida(e, parche, bajas, "_exigir_mesas_cerradas", e.baja)
    return sin_confirmar(e, parche, e.baja)


DONDE = pytest.mark.parametrize("donde", ["sin-contar", "sin-confirmar"])


# ---------------------------------------------------------------------------
# 1 y 2 · alguien se sienta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.5")
async def test_quien_ya_se_estaba_sentando_gana_y_la_baja_dice_que_mesa_cerrar(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La mesa se abrió y no se ha confirmado: nadie más la ve. La baja espera y entonces la cuenta.
    Contando antes del candado, o con uno que no detuviera a la llave foránea, no la vería."""
    dada = await _llave(escena)
    async with sin_confirmar(escena, monkeypatch, _entrar(dada.token)) as ana:
        async with corre(escena, escena.baja) as baja:
            await espera_a(escena, baja.c, ana.c)
            ana.seguir.set()
            entro, negada = await terminan(ana, baja)
    assert not isinstance(entro, ErrorCarta)
    assert _codigo(negada) == (409, "MESAS_ABIERTAS")
    assert negada.detalles == {"mesas": [1]}
    assert negada.mensaje == "Primero cierra la mesa 1."
    assert (await escena.activo(), await escena.mesas_vivas()) == (True, 1)


@DONDE
@pytest.mark.ac("AC-44.1")
async def test_quien_llega_con_la_llave_despues_de_la_baja_no_se_sienta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, donde: str
) -> None:
    dada = await _llave(escena)
    async with _baja_detenida(escena, monkeypatch, donde) as baja:
        async with corre(escena, _entrar(dada.token)) as ana:
            await espera_a(escena, ana.c, baja.c)
            baja.seguir.set()
            hecha, negada = await terminan(baja, ana)
    assert not isinstance(hecha, ErrorCarta)
    assert _codigo(negada) == (410, "SESION_CERRADA")
    assert not await escena.activo()
    ninguna = select(func.count()).select_from(SesionGrupal)
    assert await escena.leer(ninguna.where(SesionGrupal.restaurante_id == escena.rid)) == 0


@DONDE
@pytest.mark.ac("AC-44.5")
async def test_quien_se_une_a_una_mesa_que_ya_estaba_abierta_no_la_pierde(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, donde: str
) -> None:
    """Unirse a un grupo no abre mesa: puede terminar sin esperar. La baja ya la cuenta."""
    await escena.mesa.comensal()
    dada = await _llave(escena)
    if donde == "sin-confirmar":  # la baja no llega a escribir: hay una mesa abierta
        async with sin_confirmar(escena, monkeypatch, _entrar(dada.token)) as ana:
            async with corre(escena, escena.baja) as baja:
                [negada] = await terminan(baja)  # con ella a punto de confirmar
                ana.seguir.set()
                [entro] = await terminan(ana)
    else:
        async with _baja_detenida(escena, monkeypatch, donde) as baja:
            async with corre(escena, _entrar(dada.token)) as ana:
                [entro] = await terminan(ana)  # con el restaurante tomado por la baja
                baja.seguir.set()
                [negada] = await terminan(baja)
    assert not isinstance(entro, ErrorCarta)
    assert _codigo(negada) == (409, "MESAS_ABIERTAS")
    dentro = select(func.count()).select_from(MiembroSesion)
    assert await escena.leer(dentro.where(MiembroSesion.sesion_id == entro.sesion.id)) == 2


# ---------------------------------------------------------------------------
# 3 · «Dar entrada» con la mesa libre
# ---------------------------------------------------------------------------


async def _no_abre_nada(e: Escena, dada: llaves.LlaveDada) -> None:
    async with e.mesa.fabrica() as s:
        with pytest.raises(ErrorCarta) as por_qr:
            await entrada.entrar(s, None, llave=dada.token)
    async with e.mesa.fabrica() as s:
        with pytest.raises(ErrorCarta) as por_cifras:
            await entrada.entrar(s, e.mesa.mesa.codigo_publico, cifras=dada.cifras)
    assert (por_qr.value.http, por_qr.value.codigo) == (409, "LLAVE_VENCIDA")
    assert (por_cifras.value.http, por_cifras.value.codigo) == (404, "MESA_NO_ENCONTRADA")
    assert await e.mesas_vivas() == 0


@DONDE
@pytest.mark.ac("AC-44.1")
async def test_una_llave_que_se_da_durante_la_baja_no_abre_nada(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, donde: str
) -> None:
    async with _baja_detenida(escena, monkeypatch, donde) as baja:
        async with corre(
            escena,
            lambda s: llaves.dar_del_personal(
                s, escena.rid, escena.mesa.mesa.id, escena.marisol, sesion_vista=None
            ),
        ) as entrada_:
            await espera_a(escena, entrada_.c, baja.c)
            baja.seguir.set()
            hecha, dada = await terminan(baja, entrada_)
    assert not isinstance(hecha, ErrorCarta)
    await _no_abre_nada(escena, dada)
    # Si la dueña se arrepiente antes de que venza, sirve otra vez (spec 006 §10).
    async with escena.mesa.fabrica() as s:
        await bajas.reabrir(s, escena.lupe, hecha[0].id)
    async with escena.mesa.fabrica() as s:
        await entrada.entrar(s, None, llave=dada.token)
    assert await escena.mesas_vivas() == 1


@pytest.mark.ac("AC-44.1")
async def test_una_llave_dada_sin_nadie_sentado_no_detiene_la_baja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with sin_confirmar(
        escena,
        monkeypatch,
        lambda s: llaves.dar_del_personal(s, escena.rid, escena.mesa.mesa.id, escena.marisol),
    ) as entrada_:
        async with corre(escena, escena.baja) as baja:
            await espera_a(escena, baja.c, entrada_.c)
            entrada_.seguir.set()
            dada, hecha = await terminan(entrada_, baja)
    assert not isinstance(hecha, ErrorCarta)
    await _no_abre_nada(escena, dada)


# ---------------------------------------------------------------------------
# 4 y 5 · validar un pago y liberar la última mesa
# ---------------------------------------------------------------------------


async def _con_la_cuenta_cerrada(e: Escena) -> tuple[UUID, UUID]:
    """Ana comió y cerró su cuenta: la mesa entera está en «cuenta cerrada»."""
    ana = await e.mesa.comensal()
    await e.mesa.agregar(ana)
    await e.mesa.confirmar(ana)
    async with e.mesa.fabrica() as s:
        await s.execute(
            text(
                "UPDATE comanda SET estado = 'servida', atendida_en = now(), servida_en = now() "
                "WHERE sesion_id = :s"
            ),
            {"s": ana.sesion_id},
        )
        await s.commit()
        await ciclo.cerrar_cuenta_de_comensal(s, e.rid, ana.sesion_id, ana.miembro_id, e.marisol)
    return ana.sesion_id, ana.miembro_id


@pytest.mark.parametrize("primero", ["el-pago", "el-pago-ya-escrito", "la-baja"])
@pytest.mark.ac("AC-44.5")
async def test_el_pago_se_valida_siempre_y_la_mesa_pagada_todavia_detiene_la_baja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    sesion_id, miembro_id = await _con_la_cuenta_cerrada(escena)

    def pagar(s: AsyncSession) -> Any:
        return ciclo.validar_pago(s, escena.rid, sesion_id, miembro_id, escena.marisol)

    if primero == "la-baja":
        async with _baja_detenida(escena, monkeypatch, "sin-contar") as baja:
            async with corre(escena, pagar) as pago:
                await espera_a(escena, pago.c, baja.c)
                baja.seguir.set()
                negada, pagado = await terminan(baja, pago)
    else:
        parado = (
            detenida(escena, monkeypatch, ciclo, "_miembro_del_personal", pagar)
            if primero == "el-pago"
            else sin_confirmar(escena, monkeypatch, pagar)
        )
        async with parado as pago:
            async with corre(escena, escena.baja) as baja:
                if primero == "el-pago":  # sólo tiene su mesa: la baja ni espera
                    [negada] = await terminan(baja)
                else:
                    await espera_a(escena, baja.c, pago.c)
                pago.seguir.set()
                pagado, negada = await terminan(pago, baja)
    assert _codigo(negada) == (409, "MESAS_ABIERTAS")
    assert pagado is None
    como_quedo = select(MiembroSesion.estado).where(MiembroSesion.id == miembro_id)
    assert await escena.leer(como_quedo) == "pagada"
    estado = select(SesionGrupal.estado).where(SesionGrupal.id == sesion_id)
    assert await escena.leer(estado) == "pagada"
    # Pagada y sin liberar sigue siendo una mesa abierta (AC-44.5): nadie la puede perder de vista.
    async with escena.mesa.fabrica() as s:
        with pytest.raises(ErrorCarta) as otra:
            await escena.baja(s)
    assert otra.value.codigo == "MESAS_ABIERTAS"
    assert await escena.activo()


@pytest.mark.parametrize("primero", ["liberar", "liberar-ya-escrito", "la-baja"])
@pytest.mark.ac("AC-44.5")
async def test_liberar_la_ultima_mesa_termina_siempre_y_despues_ya_se_puede_dar_la_baja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    """Si «Liberar» todavía no escribe, la baja no la espera y ve la mesa abierta. Si ya escribió, la
    baja espera su `commit()` y ve la mesa libre: procede en ese mismo intento."""
    ana = await escena.mesa.comensal()

    def liberar(s: AsyncSession) -> Any:
        return ciclo.liberar(s, escena.rid, ana.sesion_id, escena.marisol)

    if primero == "la-baja":
        async with _baja_detenida(escena, monkeypatch, "sin-contar") as baja:
            async with corre(escena, liberar) as libera:
                await espera_a(escena, libera.c, baja.c)
                baja.seguir.set()
                respuesta, liberada = await terminan(baja, libera)
    elif primero == "liberar":
        async with detenida(escena, monkeypatch, ciclo, "_terminar", liberar) as libera:
            async with corre(escena, escena.baja) as baja:
                [respuesta] = await terminan(baja)
            libera.seguir.set()
            [liberada] = await terminan(libera)
    else:
        async with sin_confirmar(escena, monkeypatch, liberar) as libera:
            async with corre(escena, escena.baja) as baja:
                await espera_a(escena, baja.c, libera.c)
                libera.seguir.set()
                liberada, respuesta = await terminan(libera, baja)
    assert liberada is None
    assert await escena.mesas_vivas() == 0
    if primero == "liberar-ya-escrito":
        assert not isinstance(respuesta, ErrorCarta)
    else:
        assert _codigo(respuesta) == (409, "MESAS_ABIERTAS")
        assert await escena.activo()
        async with escena.mesa.fabrica() as s:
            await escena.baja(s)
    assert not await escena.activo()


# ---------------------------------------------------------------------------
# 6 · dos bajas, y volver a abrir
# ---------------------------------------------------------------------------


@DONDE
@pytest.mark.ac("AC-44.1")
async def test_dos_bajas_a_la_vez_son_la_misma_y_avisan_una_vez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, donde: str
) -> None:
    async with _baja_detenida(escena, monkeypatch, donde) as una:
        async with corre(escena, escena.baja) as otra:
            await espera_a(escena, otra.c, una.c)
            una.seguir.set()
            (primera, aviso), (segunda, sin_aviso) = await terminan(una, otra)
    assert primera == segunda
    assert aviso is not None and sin_aviso is None
    cuantas = select(func.count()).select_from(BajaRestaurante)
    assert await escena.leer(cuantas.where(BajaRestaurante.restaurante_id == escena.rid)) == 1


@pytest.mark.ac("AC-44.10")
async def test_dos_veces_volver_a_abrir_y_una_baja_que_llega_en_medio(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with escena.mesa.fabrica() as s:
        baja, _ = await escena.baja(s)

    def abrir(s: AsyncSession) -> Any:
        return bajas.reabrir(s, escena.lupe, baja.id)

    async with sin_confirmar(escena, monkeypatch, abrir) as una:
        async with corre(escena, abrir) as otra, corre(escena, escena.baja) as de_nuevo:
            await espera_a(escena, otra.c, una.c, de_nuevo.c)
            await espera_a(escena, de_nuevo.c, una.c, otra.c)
            una.seguir.set()
            primera, segunda, negada = await terminan(una, otra, de_nuevo)
    assert primera == segunda
    assert primera.deshecha_en is not None
    assert _codigo(negada) == (409, "REABIERTO_HACE_POCO")
    assert await escena.activo()


async def test_si_otra_operacion_retiene_el_restaurante_la_baja_contesta_y_no_cambia_nada(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El plazo lo pone la baja: sin él saldría el mismo 503 con el `lock_timeout` de las pruebas (5 s),
    así que se mide cuánto tardó."""
    monkeypatch.setattr(bajas, "PLAZO_CANDADO_MS", 200)
    async with sin_confirmar(
        escena,
        monkeypatch,
        lambda s: personal.cambiar_personal(s, escena.luis, escena.rid, nombre="Beto"),
    ) as edita:
        async with escena.mesa.fabrica() as s:
            empezo = time.monotonic()
            with pytest.raises(ErrorCarta) as ocupado:
                await escena.baja(s)
            assert time.monotonic() - empezo < 3
        edita.seguir.set()
        await terminan(edita)
    assert (ocupado.value.http, ocupado.value.codigo) == (503, "SERVICIO_OCUPADO")
    assert ocupado.value.cabeceras["Retry-After"]
    assert await escena.activo()


@pytest.mark.ac("AC-44.1")
async def test_el_503_de_la_baja_dice_cuanto_esperar(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bajas, "PLAZO_CANDADO_MS", 200)
    monkeypatch.setitem(
        app.dependency_overrides, obtener_verificador, lambda: VERIFICADOR_DE_PRUEBA
    )
    lupe = await escena.leer(select(Usuario.firebase_uid).where(Usuario.id == escena.lupe))
    async with (
        await cliente_confirmado() as cliente,
        carreras_pruebas.testigo(escena, TOMA_EL_RESTAURANTE, r=escena.rid) as t,
    ):
        respuesta = await cliente.post(
            f"/api/v1/admin/restaurantes/{escena.rid}/baja",
            json={"nombre": NOMBRE},
            headers=cabecera_de(lupe),
        )
        await t.s.rollback()
    assert respuesta.status_code == 503, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "3"
    assert await escena.activo()


@pytest.mark.ac("AC-44.2")
@pytest.mark.parametrize("que", ["dar", "reabrir"])
async def test_quien_deja_de_ser_dueno_mientras_espera_ya_no_decide(
    escena: Escena, que: str
) -> None:
    """La propiedad se lee otra vez con el restaurante tomado: lo leído antes de esperar no basta."""
    pide: Que = escena.baja
    if que == "reabrir":
        async with escena.mesa.fabrica() as s:
            dada, _ = await escena.baja(s)
        pide = lambda s: bajas.reabrir(s, escena.lupe, dada.id)  # noqa: E731
    abierto = await escena.activo()
    async with (
        carreras_pruebas.testigo(escena, TOMA_EL_RESTAURANTE, r=escena.rid) as t,
        corre(escena, pide) as espera,
    ):
        await espera_a(escena, espera.c, t)
        async with escena.mesa.fabrica() as s:
            await s.execute(
                update(OperadorRestaurante)
                .where(OperadorRestaurante.usuario_id == escena.lupe)
                .values(activo=False)
            )
            await s.commit()
        await t.s.rollback()
        (negada,) = await terminan(espera)
    assert _codigo(negada) == (404, "RECURSO_NO_ENCONTRADO")
    assert await escena.activo() == abierto


@pytest.mark.ac("AC-44.2")
async def test_quien_no_es_el_dueno_no_llega_a_tomar_el_restaurante(escena: Escena) -> None:
    """Con el restaurante tomado por otra operación, a un ajeno se le contesta sin hacer fila: si
    pudiera tomarlo, repitiendo la petición detendría a un restaurante que no es suyo."""
    async with (
        carreras_pruebas.testigo(escena, TOMA_EL_RESTAURANTE, r=escena.rid),
        escena.mesa.fabrica() as s,
    ):
        ajeno = bajas.dar_de_baja(s, uuid4(), escena.rid, nombre=NOMBRE, entro_en=datetime.now(UTC))
        with pytest.raises(ErrorCarta) as negada:
            await asyncio.wait_for(ajeno, 2)
    assert _codigo(negada.value) == (404, "RECURSO_NO_ENCONTRADO")


# ---------------------------------------------------------------------------
# Lo demás que toca el restaurante: nadie se abraza con la baja
# ---------------------------------------------------------------------------


async def _crear_importacion(e: Escena, s: AsyncSession) -> Any:
    datos = FOTO.read_bytes()
    return await importaciones.crear_importacion(s, e.lupe, e.rid, datos, e.almacen)


async def _confirmar_carta(e: Escena, s: AsyncSession) -> Any:
    revisado = ResultadoImportacion.model_validate(
        {
            "categorias": [
                {
                    "nombre": "Tacos",
                    "orden": 1,
                    "platillos": [{"nombre": "Pastor", "precio": 20, "precio_confianza": "alta"}],
                }
            ]
        }
    )
    return await importaciones.confirmar(s, e.rid, e.lista, revisado)


async def _cambiar_ajustes(e: Escena, s: AsyncSession) -> Any:
    restaurante = await s.get(Restaurante, e.rid)
    assert restaurante is not None
    return await operadores.actualizar_restaurante(s, restaurante, {"telefono": "5550001122"})


async def _subir_foto(e: Escena, s: AsyncSession) -> Any:
    return await assets.poner_foto(
        s, e.lupe, e.mesa.platillo_id, e.rid, FOTO.read_bytes(), e.almacen
    )


OTRAS: dict[str, Callable[[Escena, AsyncSession], Coroutine[Any, Any, Any]]] = {
    "editar-al-equipo": lambda e, s: personal.cambiar_personal(s, e.luis, e.rid, nombre="Beto"),
    "alta-de-personal": lambda e, s: personal.crear_personal(
        s, e.rid, "Nuevo", RolPersonal.mesero, "1234"
    ),
    "alta-de-mesas": lambda e, s: mesas.crear_mesas(s, e.rid, 2, 4),
    "subir-un-pdf": _crear_importacion,
    "reintentar-una-lectura": lambda e, s: importaciones.reintentar(s, e.rid, e.fallida),
    "confirmar-la-carta": _confirmar_carta,
    "cambiar-los-ajustes": _cambiar_ajustes,
    "subir-una-foto": _subir_foto,
}
# Lo que vuelve a mirar si el restaurante sigue abierto después de esperarlo.
SE_NIEGAN = {"subir-un-pdf", "reintentar-una-lectura", "confirmar-la-carta"}


async def _importaciones_vivas(e: Escena) -> int:
    return int(
        await e.leer(
            select(func.count())
            .select_from(ImportacionMenu)
            .where(
                ImportacionMenu.restaurante_id == e.rid,
                ImportacionMenu.estado.in_(("pendiente", "procesando")),
            )
        )
    )


async def _la_foto_se_guardo_o_se_nego(e: Escena, hecho: Any) -> None:
    """Subir una foto confirma dos veces: anota los archivos, los sube y vuelve a leer el platillo. Si la
    baja confirma antes de esa última lectura, 404; si no, se guarda. Las dos valen y nunca se pierde:
    los archivos están en el platillo o anotados para borrarse (T-4.44)."""
    foto = await e.leer(select(Platillo.foto_url).where(Platillo.id == e.mesa.platillo_id))
    if isinstance(hecho, ErrorCarta):
        assert _codigo(hecho) == (404, "RECURSO_NO_ENCONTRADO")
        assert foto is None
    else:
        assert foto is not None


@pytest.mark.parametrize("cual", OTRAS)
@pytest.mark.ac("AC-44.8", "AC-44.12")
async def test_la_baja_llega_mientras_otra_operacion_escribe(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, cual: str
) -> None:
    """La baja la espera, y las dos terminan. Lo que aquélla dejó pendiente de convertir se detiene."""
    async with (
        sin_confirmar(escena, monkeypatch, lambda s: OTRAS[cual](escena, s)) as otra,
        corre(escena, escena.baja) as baja,
    ):
        await espera_a(escena, baja.c, otra.c)
        otra.seguir.set()
        hecho, hecha = await terminan(otra, baja)
    if cual == "subir-una-foto":
        await _la_foto_se_guardo_o_se_nego(escena, hecho)
    else:
        assert not isinstance(hecho, ErrorCarta), hecho
    assert not isinstance(hecha, ErrorCarta), hecha
    assert not await escena.activo()
    assert await _importaciones_vivas(escena) == 0


@pytest.mark.parametrize("cual", OTRAS)
@pytest.mark.ac("AC-44.8", "AC-44.12")
async def test_otra_operacion_llega_mientras_se_da_la_baja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, cual: str
) -> None:
    """Espera, y las dos terminan. Una carta ya no entra a ningún lado: 404 y nada escrito. Lo demás se
    guarda en el restaurante apagado, donde nadie lo ve, y ahí estará si se vuelve a abrir; ninguna
    lo prende."""
    categorias = select(func.count()).select_from(CategoriaMenu)
    categorias = categorias.where(CategoriaMenu.restaurante_id == escena.rid)
    antes = await escena.leer(categorias)
    async with sin_confirmar(escena, monkeypatch, escena.baja) as baja:
        async with corre(escena, lambda s: OTRAS[cual](escena, s)) as otra:
            await espera_a(escena, otra.c, baja.c)
            baja.seguir.set()
            hecha, hecho = await terminan(baja, otra)
    assert not isinstance(hecha, ErrorCarta), hecha
    if cual in SE_NIEGAN:
        assert _codigo(hecho) == (404, "RECURSO_NO_ENCONTRADO")
        # Lo que no se encuentra es el restaurante: decir que la carta se borró sería mentira, y la
        # pantalla tiraría lo que la persona ya editó (T-4.80).
        assert (hecho.mensaje, hecho.detalles) == (mensaje_por_http(404), {})
        assert await escena.leer(categorias) == antes
        # Lo que alcanzó a guardar en R2 no se queda sin dueño.
        assert not [f for f in escena.almacen.raiz.rglob("*") if f.is_file()]
    elif cual == "subir-una-foto":
        await _la_foto_se_guardo_o_se_nego(escena, hecho)
    else:
        assert not isinstance(hecho, ErrorCarta), hecho
    assert not await escena.activo()
    assert await _importaciones_vivas(escena) == 0


@pytest.mark.parametrize("primero", ["cancelar", "la-baja"])
async def test_cancelar_un_platillo_y_dar_entrada_a_esa_mesa_no_se_abrazan_con_la_baja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    """Las dos operaciones que se abrazaban con el candado completo antes de T-4.49, aquí a la vez
    que la baja, que ya tiene el restaurante o lo está esperando."""
    ana = await escena.mesa.comensal()
    await escena.mesa.agregar(ana)
    await escena.mesa.confirmar(ana)
    item = await escena.leer(select(ItemOrden.id).join(ItemOrden.orden))
    assert item is not None

    def cancelar(s: AsyncSession) -> Any:
        return correcciones.cancelar_item(s, escena.rid, ana.sesion_id, item, escena.marisol)

    def dar(s: AsyncSession) -> Any:
        return llaves.dar_del_personal(
            s, escena.rid, escena.mesa.mesa.id, escena.marisol, sesion_vista=ana.sesion_id
        )

    if primero == "cancelar":
        async with sin_confirmar(escena, monkeypatch, cancelar) as cancela:
            async with corre(escena, escena.baja) as baja, corre(escena, dar) as entrada_:
                await espera_a(escena, baja.c, cancela.c)
                await espera_a(escena, entrada_.c, cancela.c, baja.c)
                cancela.seguir.set()
                cancelado, negada, dada = await terminan(cancela, baja, entrada_)
    else:
        async with _baja_detenida(escena, monkeypatch, "sin-contar") as baja:
            async with corre(escena, cancelar) as cancela, corre(escena, dar) as entrada_:
                await espera_a(escena, cancela.c, baja.c, entrada_.c)
                await espera_a(escena, entrada_.c, baja.c, cancela.c)
                baja.seguir.set()
                negada, cancelado, dada = await terminan(baja, cancela, entrada_)
    assert cancelado is None and not isinstance(dada, ErrorCarta)
    assert _codigo(negada) == (409, "MESAS_ABIERTAS")
    assert await escena.leer(select(ItemOrden.estado).where(ItemOrden.id == item)) == (
        "cancelado_personal"
    )
    comandas = select(func.count()).select_from(Comanda)
    assert await escena.leer(comandas.where(Comanda.restaurante_id == escena.rid)) == 1
    vigentes = select(func.count()).select_from(LlaveMesa)
    assert await escena.leer(vigentes.where(LlaveMesa.sustituida_en.is_(None))) == 1
    assert await escena.leer(select(Mesa.activa).where(Mesa.id == escena.mesa.mesa.id))


@pytest.mark.ac("AC-44.2")
async def test_suspender_a_mano_mientras_el_dueno_da_la_baja_necesita_la_segunda_vuelta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La sentencia de la guía espera a la baja, y al despertar no ve la fila que aquélla acaba de crear:
    el dueño podría deshacerla. Por eso la guía dice que se pulsa Run dos veces."""
    sql = _suspender(escena)

    async def suspender(s: AsyncSession) -> None:
        await s.execute(text(sql))
        await s.commit()

    viva = select(func.count()).select_from(BajaRestaurante)
    viva = viva.where(
        BajaRestaurante.restaurante_id == escena.rid, BajaRestaurante.deshecha_en.is_(None)
    )
    async with sin_confirmar(escena, monkeypatch, escena.baja) as baja:
        async with corre(escena, suspender) as carta:
            await espera_a(escena, carta.c, baja.c)
            baja.seguir.set()
            await terminan(baja, carta)
    assert await escena.leer(viva) == 1
    async with escena.mesa.fabrica() as s:
        await suspender(s)
    assert (await escena.leer(viva), await escena.activo()) == (0, False)


@pytest.mark.ac("AC-44.2")
async def test_la_sentencia_de_suspender_pegada_dos_veces_en_un_solo_run_tambien_vale(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Las dos en una transacción, que empezó cuando la baja tenía el restaurante tomado y todavía no su
    fila. Con `now()` la fila no admitiría deshacerse antes de pedirse: fallaría entera y la baja quedaría
    viva."""
    sql = _suspender(escena)

    async def dos_en_una(s: AsyncSession) -> None:
        await s.execute(text(sql))
        await s.execute(text(sql))
        await s.commit()

    async with _baja_detenida(escena, monkeypatch, "sin-contar") as baja:
        async with corre(escena, dos_en_una) as carta:
            await espera_a(escena, carta.c, baja.c)
            baja.seguir.set()
            await terminan(baja, carta)
    viva = select(func.count()).select_from(BajaRestaurante)
    viva = viva.where(
        BajaRestaurante.restaurante_id == escena.rid, BajaRestaurante.deshecha_en.is_(None)
    )
    assert (await escena.leer(viva), await escena.activo()) == (0, False)


@pytest.mark.ac("AC-44.2", "AC-44.10")
async def test_el_dueno_no_abre_lo_que_carta_suspendio_mientras_su_peticion_esperaba(
    escena: Escena,
) -> None:
    """La baja se lee otra vez con el restaurante tomado: la de antes de esperar todavía estaba viva."""
    async with escena.mesa.fabrica() as s:
        dada, _ = await escena.baja(s)
    async with (
        carreras_pruebas.testigo(escena, TOMA_EL_RESTAURANTE, r=escena.rid) as carta,
        corre(escena, lambda s: bajas.reabrir(s, escena.lupe, dada.id)) as abre,
    ):
        await espera_a(escena, abre.c, carta)
        await carta.s.execute(text(_suspender(escena)))
        await carta.s.commit()
        (negada,) = await terminan(abre)
    assert _codigo(negada) == (404, "RECURSO_NO_ENCONTRADO")
    assert not await escena.activo()


# ---------------------------------------------------------------------------
# Autorizar un aparato, con el código o con «Usar este teléfono»
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("como", ["codigo", "enlace"])
@pytest.mark.parametrize("quien", ["la-baja", "carta"])
@pytest.mark.ac("AC-44.1", "AC-41.16")
async def test_no_se_autoriza_un_aparato_si_el_restaurante_se_apaga_mientras_espera(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, quien: str, como: str
) -> None:
    """El aparato nuevo espera la fila del restaurante por su llave foránea. Lo que se leyó antes de
    esperar decía que estaba abierto."""
    async with escena.mesa.fabrica() as s:
        restaurante = await s.get_one(Restaurante, escena.rid)
        slug = restaurante.slug
        pedido = await aparatos.pedir_codigo(s, restaurante, None, None)
    async with escena.mesa.fabrica() as s:
        enlace = await aparatos.pedir_pase(s, escena.rid, escena.lupe)
    suyos = select(func.count()).select_from(AparatoPersonal)
    suyos = suyos.where(AparatoPersonal.restaurante_id == escena.rid)
    antes = await escena.leer(suyos)

    def aprobar(s: AsyncSession) -> Any:
        if como == "enlace":
            return aparatos.canjear_pase(s, enlace.secreto, slug, None)
        return aparatos.aprobar(s, escena.rid, escena.lupe, pedido.codigo, "Tablet")

    if quien == "la-baja":
        async with sin_confirmar(escena, monkeypatch, escena.baja) as baja:
            async with corre(escena, aprobar) as aprueba:
                await espera_a(escena, aprueba.c, baja.c)
                baja.seguir.set()
                hecha, negada = await terminan(baja, aprueba)
        assert not isinstance(hecha, ErrorCarta)
    else:
        async with (
            carreras_pruebas.testigo(escena, TOMA_EL_RESTAURANTE, r=escena.rid) as carta,
            corre(escena, aprobar) as aprueba,
        ):
            await espera_a(escena, aprueba.c, carta)
            await carta.s.execute(text(_suspender(escena)))
            await carta.s.commit()
            (negada,) = await terminan(aprueba)
    assert _codigo(negada) == (
        (404, "RECURSO_NO_ENCONTRADO") if como == "codigo" else (410, "ENLACE_NO_VALIDO")
    )
    assert await escena.leer(suyos) == antes
    assert not await escena.activo()


@pytest.mark.ac("AC-41.16")
async def test_no_se_autoriza_con_un_enlace_si_quien_lo_pidio_deja_de_ser_dueno_mientras_espera(
    escena: Escena,
) -> None:
    """Quién es dueño se lee con el candado ya tomado, no antes de esperarlo."""
    async with escena.mesa.fabrica() as s:
        slug = (await s.get_one(Restaurante, escena.rid)).slug
    async with escena.mesa.fabrica() as s:
        enlace = await aparatos.pedir_pase(s, escena.rid, escena.lupe)
    suyos = select(func.count()).select_from(AparatoPersonal)
    suyos = suyos.where(AparatoPersonal.restaurante_id == escena.rid)
    antes = await escena.leer(suyos)
    async with (
        carreras_pruebas.testigo(escena, TOMA_EL_RESTAURANTE, r=escena.rid) as otro,
        corre(escena, lambda s: aparatos.canjear_pase(s, enlace.secreto, slug, None)) as canjea,
    ):
        await espera_a(escena, canjea.c, otro)
        await otro.s.execute(
            text(
                "UPDATE operador_restaurante SET rol = 'gerente' "
                "WHERE restaurante_id = :r AND usuario_id = :u"
            ),
            {"r": escena.rid, "u": escena.lupe},
        )
        await otro.s.commit()
        (negada,) = await terminan(canjea)
    assert _codigo(negada) == (410, "ENLACE_NO_VALIDO")
    assert await escena.leer(suyos) == antes


@pytest.mark.ac("AC-44.12")
async def test_dar_de_baja_no_hace_que_se_borre_ninguna_foto(escena: Escena) -> None:
    """Con todo viejo y anotado, como si alguien hubiera marcado las fotos por error: las del restaurante
    apagado las sigue nombrando su carta, y su logo también cuenta. La que ya no usaba nadie se borra
    igual que en todos."""
    e = escena
    ahora = datetime.now(UTC)
    async with e.mesa.fabrica() as s:
        await _subir_foto(e, s)
    async with e.mesa.fabrica() as s:
        vieja = fotos_sin_uso.archivos_de(await s.get_one(Platillo, e.mesa.platillo_id))
        otra = FOTO.with_name("flan-de-cajeta.jpg").read_bytes()
        await assets.poner_foto(s, e.lupe, e.mesa.platillo_id, e.rid, otra, e.almacen)
        suyas = fotos_sin_uso.archivos_de(await s.get_one(Platillo, e.mesa.platillo_id))
    assert len(suyas) == len(vieja) == 3 and not suyas & vieja
    async with e.mesa.fabrica() as s:
        await e.baja(s)
        uso = await fotos_sin_uso.leer_uso(s)
        assert all(uso.nombra(a) for a in suyas) and not any(uso.nombra(a) for a in vieja)
        antes = ahora - timedelta(days=90)
        await s.execute(
            insert(FotoPorBorrar).values(
                [{"restaurante_id": e.rid, "bucket": a.bucket, "clave": a.clave} for a in suyas]
            )
        )
        await s.execute(
            update(FotoPorBorrar).where(FotoPorBorrar.restaurante_id == e.rid).values(desde=antes)
        )
        await s.commit()
    for archivo in suyas | vieja:
        os.utime(e.almacen.ruta(*archivo), (antes.timestamp(),) * 2)
    vuelta = await fotos_sin_uso.borrar_pendientes(e.mesa.fabrica, e.almacen, ahora=ahora)
    assert set(vuelta.borrados) == vieja
    assert all(e.almacen.ruta(*a).is_file() for a in suyas)


@pytest.mark.ac("AC-44.5")
async def test_seis_personas_se_sientan_a_la_vez_que_se_da_la_baja(escena: Escena) -> None:
    """Sin ordenar nada: gane quien gane, o hay mesa y sigue abierto, o está apagado y no hay nadie."""
    dada = await _llave(escena)
    async with escena.mesa.fabrica() as s:
        await s.execute(
            text("UPDATE llave_mesa SET cupo = 12 WHERE mesa_id = :m"), {"m": escena.mesa.mesa.id}
        )
        await s.commit()
    async with (
        corre(escena, _entrar(dada.token)) as a,
        corre(escena, escena.baja) as baja,
        corre(escena, _entrar(dada.token)) as b,
        corre(escena, _entrar(dada.token)) as c,
        corre(escena, escena.baja) as otra,
        corre(escena, _entrar(dada.token)) as d,
    ):
        entradas = await terminan(a, b, c, d)
        await terminan(baja, otra)
    await escena.nadie_sentado_con_todo_apagado()
    entraron = [r for r in entradas if not isinstance(r, ErrorCarta)]
    if await escena.activo():
        assert entraron
    else:
        assert not entraron
        # A quien ya esperaba la mesa se le dice que se cerró; a quien llega con el restaurante ya
        # apagado, que su llave no vale (lo mismo que exige `_no_abre_nada`).
        negadas = {_codigo(r) for r in entradas}
        assert negadas <= {(410, "SESION_CERRADA"), (409, "LLAVE_VENCIDA")}
