"""T-3.1: protocolo de candados de la orden con **dos conexiones reales** (skill /pruebas §3).

Datos confirmados de verdad (restaurante, mesa, platillo y comensales) y limpieza propia en el
`finally` de la fixture. «Cerrar la cuenta» es aquí una escritura directa bajo `FOR UPDATE` de
la sesión, como la hará T-3.8 (AC-29.3: con ítems sin confirmar no cierra). En ningún orden
queda un ítem nuevo en una cuenta cerrada, y dos inserciones en la misma orden que después la
confirman no terminan en `DeadlockDetectedError` (nota de T-1.1).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import CategoriaMenu, Mesa, Platillo, Restaurante
from app.services import orden
from app.services import sesion as servicio_sesion
from tests.borrado_pruebas import borrado_fisico
from tests.fabricas import codigo_de_mesa
from tests.llave_pruebas import entrar_con_llave


@dataclass
class MesaReal:
    fabrica: async_sessionmaker[AsyncSession]
    restaurante_id: UUID
    mesa: Mesa
    platillo_id: UUID

    async def comensal(self) -> Invitado:
        async with self.fabrica() as s:
            return (await entrar_con_llave(s, self.mesa.codigo_publico)).invitado


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    """Restaurante, mesa y platillo confirmados; al final se borran las órdenes (desbloqueando
    las confirmadas: INV-3 no deja borrar sus ítems) y el restaurante, que arrastra lo demás."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante = Restaurante(nombre="Carrera orden", slug=f"carrera-orden-{uuid4().hex[:8]}")
        s.add(restaurante)
        await s.flush()
        mesa = Mesa(restaurante_id=restaurante.id, numero=1, codigo_publico=codigo_de_mesa())
        categoria = CategoriaMenu(restaurante_id=restaurante.id, nombre="Bebidas", orden=1)
        s.add(categoria)
        await s.flush()
        platillo = Platillo(
            restaurante_id=restaurante.id,
            categoria_id=categoria.id,
            nombre="Café",
            precio=Decimal("33.33"),
        )
        s.add_all([mesa, platillo])
        await s.commit()
    try:
        yield MesaReal(fabrica, restaurante.id, mesa, platillo.id)
    finally:
        servicio_sesion.cache_estados.vaciar()
        async with fabrica() as s:
            ordenes = (
                await s.scalars(
                    text(
                        "SELECT o.id FROM orden_personal o JOIN sesion_grupal g "
                        "ON g.id = o.sesion_id WHERE g.restaurante_id = :r"
                    ),
                    {"r": restaurante.id},
                )
            ).all()
            async with borrado_fisico(s):
                for orden_id in ordenes:
                    await s.execute(
                        text(
                            "UPDATE orden_personal SET estado = 'armando', bloqueada = false, "
                            "confirmada_en = NULL WHERE id = :o"
                        ),
                        {"o": orden_id},
                    )
                    await s.execute(
                        text("DELETE FROM orden_personal WHERE id = :o"), {"o": orden_id}
                    )
                await s.execute(delete(Restaurante).where(Restaurante.id == restaurante.id))
            await s.commit()


async def _pid(s: AsyncSession) -> int:
    return int(await s.scalar(text("SELECT pg_backend_pid()")) or 0)


async def _esperar_bloqueo(fabrica: async_sessionmaker[AsyncSession], pid: int) -> None:
    """Hasta que la conexión `pid` esté esperando un candado (máximo 5 s)."""
    async with fabrica() as s:
        for _ in range(500):
            esperando = await s.scalar(
                text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                {"pid": pid},
            )
            if esperando:
                return
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("la otra conexión nunca esperó el candado")


async def _empezar_cierre(s: AsyncSession, invitado: Invitado) -> bool:
    """«Cerrar la cuenta» como T-3.8, sin confirmar: `FOR UPDATE` de la sesión y, si el
    comensal no tiene ítems sin confirmar (AC-29.3), el `UPDATE` del miembro."""
    await s.execute(
        text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": invitado.sesion_id}
    )
    pendientes = await s.scalar(
        text(
            "SELECT count(*) FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
            "WHERE o.miembro_id = :m AND o.estado = 'armando' AND i.estado = 'vigente'"
        ),
        {"m": invitado.miembro_id},
    )
    if pendientes:
        return False
    await s.execute(
        text(
            "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
            "WHERE id = :m"
        ),
        {"m": invitado.miembro_id},
    )
    return True


async def _estado(mesa: MesaReal, invitado: Invitado) -> tuple[str, int]:
    """(estado de la cuenta, ítems del comensal). Nunca ('cuenta_cerrada', n > 0) con n
    ítems sin confirmar."""
    async with mesa.fabrica() as s:
        estado = await s.scalar(
            text("SELECT estado FROM miembro_sesion WHERE id = :m"), {"m": invitado.miembro_id}
        )
        items = await s.scalar(
            text(
                "SELECT count(*) FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
                "WHERE o.miembro_id = :m"
            ),
            {"m": invitado.miembro_id},
        )
    return str(estado), int(items or 0)


@pytest.mark.ac("AC-10.1")
async def test_cierra_la_cuenta_primero_y_agregar_espera_y_recibe_409(
    mesa_real: MesaReal,
) -> None:
    carla = await mesa_real.comensal()
    async with mesa_real.fabrica() as cierre, mesa_real.fabrica() as pide:
        assert await _empezar_cierre(cierre, carla)
        pid_pide = await _pid(pide)
        tarea = asyncio.create_task(orden.agregar(pide, carla, mesa_real.platillo_id))
        await _esperar_bloqueo(mesa_real.fabrica, pid_pide)
        await cierre.commit()
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, timeout=10)
    assert (error.value.codigo, error.value.http) == ("CUENTA_CERRADA", 409)
    assert await _estado(mesa_real, carla) == ("cuenta_cerrada", 0)


@pytest.mark.ac("AC-10.1")
async def test_agregar_primero_y_el_cierre_espera_y_deja_la_cuenta_abierta(
    mesa_real: MesaReal,
) -> None:
    carla = await mesa_real.comensal()
    async with mesa_real.fabrica() as pide, mesa_real.fabrica() as cierre:
        contexto = await orden.bloquear_para_pedir(pide, carla)
        pid_cierre = await _pid(cierre)
        tarea = asyncio.create_task(_empezar_cierre(cierre, carla))
        await _esperar_bloqueo(mesa_real.fabrica, pid_cierre)
        await orden.insertar_item(pide, contexto, mesa_real.platillo_id)
        await pide.commit()
        cerro = await asyncio.wait_for(tarea, timeout=10)
        await cierre.commit()
    assert cerro is False
    assert await _estado(mesa_real, carla) == ("activo", 1)


@pytest.mark.ac("AC-10.1")
async def test_muchos_agregar_a_la_vez_en_la_misma_mesa_terminan_todos(
    mesa_real: MesaReal,
) -> None:
    comensales = [await mesa_real.comensal() for _ in range(3)]

    async def pedir(invitado: Invitado) -> None:
        async with mesa_real.fabrica() as s:
            await orden.agregar(s, invitado, mesa_real.platillo_id)

    resultados = await asyncio.gather(
        *(pedir(c) for c in comensales for _ in range(5)), return_exceptions=True
    )
    assert [r for r in resultados if r is not None] == []
    async with mesa_real.fabrica() as s:
        totales = (
            await s.execute(
                text(
                    "SELECT miembro_id, total FROM orden_personal WHERE sesion_id = :s "
                    "AND estado = 'armando'"
                ),
                {"s": comensales[0].sesion_id},
            )
        ).all()
        consumo = await orden.consumo_por_miembro(
            s, comensales[0].sesion_id, incluir_sin_confirmar=True
        )
    assert dict(totales) == {c.miembro_id: Decimal("166.65") for c in comensales}
    assert consumo.por_miembro == {c.miembro_id: 16665 for c in comensales}


async def _confirmar_en(s: AsyncSession, orden_id: UUID) -> None:
    await s.execute(
        text(
            "UPDATE orden_personal SET estado = 'confirmada', bloqueada = true, "
            "confirmada_en = now() WHERE id = :o"
        ),
        {"o": orden_id},
    )


async def _orden_de(mesa: MesaReal, invitado: Invitado) -> UUID:
    async with mesa.fabrica() as s:
        await orden.agregar(s, invitado, mesa.platillo_id)
        valor = await s.scalar(
            select(text("id")).select_from(text("orden_personal")).where(text("miembro_id = :m")),
            {"m": invitado.miembro_id},
        )
    assert isinstance(valor, UUID)
    return valor


def _es_interbloqueo(error: BaseException) -> bool:
    return isinstance(error, DBAPIError) and "40P01" in {
        getattr(error.orig, "sqlstate", None),
        getattr(getattr(error.orig, "__cause__", None), "sqlstate", None),
    }


@pytest.mark.ac("AC-10.1")
async def test_sin_el_protocolo_dos_inserciones_que_confirman_se_interbloquean(
    mesa_real: MesaReal,
) -> None:
    """Control: el peligro de la nota de T-1.1 existe. Dos transacciones insertan un ítem en
    la misma orden sin tomar antes la sesión ni la orden (el trigger de INV-3 toma `FOR SHARE`
    de la orden) y después ambas la confirman: PostgreSQL aborta una con 40P01."""
    ana = await mesa_real.comensal()
    orden_id = await _orden_de(mesa_real, ana)
    insertar = text(
        "INSERT INTO item_orden (orden_id, platillo_id, cantidad, precio_unitario, subtotal, "
        "pedido_por_miembro_id) VALUES (:o, :p, 1, 33.33, 33.33, :m)"
    )
    valores = {"o": orden_id, "p": mesa_real.platillo_id, "m": ana.miembro_id}
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(insertar, valores)
        await b.execute(insertar, valores)
        pid_a = await _pid(a)

        async def confirmar(s: AsyncSession) -> None:
            await _confirmar_en(s, orden_id)
            await s.commit()

        tarea_a = asyncio.create_task(confirmar(a))
        await _esperar_bloqueo(mesa_real.fabrica, pid_a)
        resultados = await asyncio.gather(tarea_a, confirmar(b), return_exceptions=True)
        for s in (a, b):
            await s.rollback()
    assert sum(_es_interbloqueo(r) for r in resultados if isinstance(r, BaseException)) == 1


@pytest.mark.ac("AC-10.1")
async def test_con_el_protocolo_dos_inserciones_que_confirman_no_se_interbloquean(
    mesa_real: MesaReal,
) -> None:
    """Lo mismo siguiendo el protocolo del módulo: la segunda espera en la sesión y, cuando
    pasa, ve la orden confirmada (403 `ORDEN_BLOQUEADA`); nunca 40P01."""
    ana = await mesa_real.comensal()
    orden_id = await _orden_de(mesa_real, ana)

    async def inserta_y_confirma(s: AsyncSession) -> None:
        contexto = await orden.bloquear_para_pedir(s, ana)
        await orden.insertar_item(s, contexto, mesa_real.platillo_id)
        await _confirmar_en(s, orden_id)
        await s.commit()

    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        contexto = await orden.bloquear_para_pedir(a, ana)
        pid_b = await _pid(b)
        tarea_b = asyncio.create_task(inserta_y_confirma(b))
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)  # B espera en la sesión, no en la orden
        await orden.insertar_item(a, contexto, mesa_real.platillo_id)
        await _confirmar_en(a, orden_id)
        await a.commit()
        resultados = await asyncio.gather(tarea_b, return_exceptions=True)
        await b.rollback()
    assert not any(_es_interbloqueo(r) for r in resultados if isinstance(r, BaseException))
    assert isinstance(resultados[0], ErrorCarta)
    assert resultados[0].codigo == "ORDEN_BLOQUEADA"
    async with mesa_real.fabrica() as s:
        items = await s.scalar(
            text("SELECT count(*) FROM item_orden WHERE orden_id = :o"), {"o": orden_id}
        )
    assert items == 2


# ---------------------------------------------------------------------------
# Ronda de revisión: candados que se toman, se sueltan y se reintentan
# ---------------------------------------------------------------------------

NO_DISPONIBLE = "55P03"  # lock_not_available (NOWAIT)


def _sqlstate(error: BaseException) -> str | None:
    if not isinstance(error, DBAPIError):
        return None
    for candidato in (error.orig, getattr(error.orig, "__cause__", None)):
        codigo = getattr(candidato, "sqlstate", None)
        if isinstance(codigo, str):
            return codigo
    return None


async def _intenta(mesa: MesaReal, sql: str, **valores: object) -> str | None:
    """Corre `sql` (con `NOWAIT`) desde otra conexión: `None` si pasó, o su SQLSTATE."""
    async with mesa.fabrica() as s:
        try:
            await s.execute(text(sql), valores)
        except DBAPIError as error:
            return _sqlstate(error)
        finally:
            await s.rollback()
    return None


KEY_SHARE_SESION = "SELECT id FROM sesion_grupal WHERE id = :s FOR KEY SHARE NOWAIT"
UPDATE_SESION = "SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE NOWAIT"


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize(("exclusivo", "esperado"), [(True, NO_DISPONIBLE), (False, None)])
async def test_bloquear_para_pedir_exclusivo_toma_for_update(
    mesa_real: MesaReal, exclusivo: bool, esperado: str | None
) -> None:
    """M24, M25: `exclusivo=True` (confirmar, T-3.2) es `FOR UPDATE`, que choca con el
    `FOR KEY SHARE` de una llave foránea; sin él es `FOR NO KEY UPDATE`, que no choca. Los dos
    chocan con `FOR UPDATE` (cerrar la cuenta)."""
    ana = await mesa_real.comensal()
    async with mesa_real.fabrica() as s:
        await orden.bloquear_para_pedir(s, ana, exclusivo=exclusivo)
        assert await _intenta(mesa_real, KEY_SHARE_SESION, s=ana.sesion_id) == esperado
        assert await _intenta(mesa_real, UPDATE_SESION, s=ana.sesion_id) == NO_DISPONIBLE
        await s.rollback()


@pytest.mark.ac("AC-10.1")
async def test_orden_viva_toma_la_orden_for_update(mesa_real: MesaReal) -> None:
    """M26: paso 3 del protocolo, la orden con `FOR UPDATE` antes de tocar sus ítems."""
    ana = await mesa_real.comensal()
    orden_id = await _orden_de(mesa_real, ana)
    sql = "SELECT id FROM orden_personal WHERE id = :o FOR UPDATE NOWAIT"
    async with mesa_real.fabrica() as s:
        contexto = await orden.bloquear_para_pedir(s, ana)
        assert await _intenta(mesa_real, sql, o=orden_id) is None
        viva = await orden.orden_viva(s, contexto.miembro.id)
        assert viva is not None
        assert await _intenta(mesa_real, sql, o=orden_id) == NO_DISPONIBLE
        await s.rollback()


@pytest.mark.ac("AC-10.1")
async def test_un_error_esperado_suelta_los_candados(mesa_real: MesaReal) -> None:
    """M32: tras un 409 o un 403 la transacción se deshace y la sesión queda libre (si no,
    cerrar la cuenta de otro esperaría a que se cerrara la conexión)."""
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    orden_beto = await _orden_de(mesa_real, beto)
    async with mesa_real.fabrica() as s:
        await s.execute(
            text(
                "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
                "WHERE id = :m"
            ),
            {"m": ana.miembro_id},
        )
        await _confirmar_en(s, orden_beto)
        await s.commit()
    async with mesa_real.fabrica() as s:
        for invitado, codigo in ((ana, "CUENTA_CERRADA"), (beto, "ORDEN_BLOQUEADA")):
            with pytest.raises(ErrorCarta) as error:
                await orden.agregar(s, invitado, mesa_real.platillo_id)
            assert error.value.codigo == codigo
            assert not s.in_transaction()
            assert await _intenta(mesa_real, UPDATE_SESION, s=ana.sesion_id) is None


@pytest.mark.ac("AC-10.1")
async def test_un_interbloqueo_real_se_resuelve_con_el_reintento(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """N02: X bloquea el platillo (`FOR UPDATE`); `agregar` toma la sesión y espera el
    `FOR KEY SHARE` de la llave foránea del ítem sobre el platillo; X pide la sesión. El
    detector aborta a `agregar` (esperaba desde antes), que deshace, vuelve a empezar desde una
    transacción limpia, espera a que X termine y agrega una sola vez."""
    ana = await mesa_real.comensal()
    avisos: list[str] = []
    monkeypatch.setattr(orden.log, "warning", lambda mensaje, *a: avisos.append(mensaje))
    async with mesa_real.fabrica() as x, mesa_real.fabrica() as pide:
        await x.execute(
            text("SELECT id FROM platillo WHERE id = :p FOR UPDATE"), {"p": mesa_real.platillo_id}
        )
        pid_pide = await _pid(pide)
        tarea = asyncio.create_task(orden.agregar(pide, ana, mesa_real.platillo_id))
        await _esperar_bloqueo(mesa_real.fabrica, pid_pide)
        await x.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": ana.sesion_id}
        )
        await x.commit()
        item = await asyncio.wait_for(tarea, timeout=15)
    assert len(avisos) == 1 and "40P01" in avisos[0]
    async with mesa_real.fabrica() as s:
        items = await s.scalar(
            text(
                "SELECT count(*) FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
                "WHERE o.miembro_id = :m"
            ),
            {"m": ana.miembro_id},
        )
    assert items == 1
    assert item.subtotal == Decimal("33.33")


@pytest.mark.ac("AC-10.2")
@pytest.mark.parametrize("operacion", ["modificar", "quitar"])
async def test_modificar_o_quitar_mientras_se_cierra_la_cuenta(
    mesa_real: MesaReal, operacion: str
) -> None:
    """C1: el cierre tiene la sesión; `modificar`/`quitar` espera y, al pasar, ve la cuenta
    cerrada (409) y el ítem queda como estaba. (El cierre de la prueba ignora el ítem sin
    confirmar para forzar el caso; T-3.8 pedirá confirmarlo o descartarlo, AC-29.3.)"""
    carla = await mesa_real.comensal()
    async with mesa_real.fabrica() as s:
        item_id = (await orden.agregar(s, carla, mesa_real.platillo_id, 2)).id
    async with mesa_real.fabrica() as cierre, mesa_real.fabrica() as cambia:
        await cierre.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": carla.sesion_id}
        )
        await cierre.execute(
            text(
                "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
                "WHERE id = :m"
            ),
            {"m": carla.miembro_id},
        )
        pid_cambia = await _pid(cambia)
        llamada = (
            orden.modificar(cambia, carla, item_id, cantidad=5)
            if operacion == "modificar"
            else orden.quitar(cambia, carla, item_id)
        )
        tarea = asyncio.create_task(llamada)
        await _esperar_bloqueo(mesa_real.fabrica, pid_cambia)
        await cierre.commit()
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, timeout=10)
    assert error.value.codigo == "CUENTA_CERRADA"
    async with mesa_real.fabrica() as s:
        cantidad = await s.scalar(
            text("SELECT cantidad FROM item_orden WHERE id = :i"), {"i": item_id}
        )
    assert cantidad == 2
