"""T-3.8: el ciclo de la mesa con **dos conexiones reales** (skill /pruebas §3).

Datos confirmados de verdad (`comanda_pruebas.mesa_confirmada`, que borra todo al final). Para
fijar quién llega primero, una tercera conexión toma la sesión `FOR UPDATE`; las dos operaciones
se lanzan en orden y cada una espera el candado (`pg_stat_activity`) antes de soltarlo: la cola de
PostgreSQL las atiende en ese orden. Así cada prueba recorre las dos órdenes posibles.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import PersonalRestaurante
from app.services import ciclo, orden
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import hash_de_pin_de_prueba


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _persona(mesa: MesaReal, nombre: str) -> ciclo.AutorPersonal:
    async with mesa.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa.restaurante_id, nombre=nombre, pin_hash=hash_de_pin_de_prueba()
        )
        s.add(persona)
        await s.commit()
        return ciclo.AutorPersonal(personal_id=persona.id)


async def _con_ronda(mesa: MesaReal, cuantos: int) -> list[Invitado]:
    """Comensales con la primera ronda enviada y servida."""
    comensales = [await mesa.comensal() for _ in range(cuantos)]
    for invitado in comensales:
        await mesa.agregar(invitado)
    for invitado in comensales:
        await mesa.confirmar(invitado)
    async with mesa.fabrica() as s:
        await s.execute(
            text(
                "UPDATE comanda SET estado = 'servida', atendida_en = now(), servida_en = now() "
                "WHERE sesion_id = :s"
            ),
            {"s": comensales[0].sesion_id},
        )
        await s.commit()
    return comensales


async def _pid(s: AsyncSession) -> int:
    return int(await s.scalar(text("SELECT pg_backend_pid()")) or 0)


async def _esperar_bloqueo(fabrica: async_sessionmaker[AsyncSession], pid: int) -> None:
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


Operacion = Callable[[AsyncSession], Awaitable[Any]]


@asynccontextmanager
async def _sesiones(mesa: MesaReal) -> AsyncIterator[tuple[AsyncSession, AsyncSession]]:
    async with mesa.fabrica() as a, mesa.fabrica() as b:
        yield a, b


async def _en_orden(
    mesa: MesaReal, sesion_id: UUID, primera: Operacion, segunda: Operacion
) -> list[Any]:
    """Corre `primera` y `segunda` a la vez, cada una en su conexión, y garantiza que `primera`
    toma el candado de la sesión antes. Regresa sus resultados (o la excepción)."""
    async with mesa.fabrica() as candado, _sesiones(mesa) as (a, b):
        await candado.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": sesion_id}
        )
        pid_a, pid_b = await _pid(a), await _pid(b)
        tarea_a = asyncio.create_task(primera(a))
        await _esperar_bloqueo(mesa.fabrica, pid_a)
        tarea_b = asyncio.create_task(segunda(b))
        await _esperar_bloqueo(mesa.fabrica, pid_b)
        await candado.commit()
        return list(
            await asyncio.wait_for(
                asyncio.gather(tarea_a, tarea_b, return_exceptions=True), timeout=15
            )
        )


def _codigo(resultado: Any) -> str | None:
    return resultado.codigo if isinstance(resultado, ErrorCarta) else None


async def _fila(mesa: MesaReal, sql: str, **params: Any) -> Any:
    async with mesa.fabrica() as s:
        return (await s.execute(text(sql), params)).first()


# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.8", "AC-37.7")
@pytest.mark.parametrize("primero", ["Marisol", "Ernesto"])
async def test_dos_personas_validan_la_misma_cuenta_a_la_vez(
    mesa_real: MesaReal, primero: str
) -> None:
    """Gana la primera de la cola, sea quien sea (B10 de la ronda)."""
    marisol, ernesto = await _persona(mesa_real, "Marisol"), await _persona(mesa_real, "Ernesto")
    if primero == "Ernesto":
        marisol, ernesto = ernesto, marisol  # `marisol` es siempre quien llega primero
    (beto,) = await _con_ronda(mesa_real, 1)
    async with mesa_real.fabrica() as s:
        await ciclo.cerrar_mi_cuenta(s, beto, propina_centavos=7200)

    def validar(autor: ciclo.AutorPersonal) -> Operacion:
        return lambda s: ciclo.validar_pago(
            s, mesa_real.restaurante_id, beto.sesion_id, beto.miembro_id, autor
        )

    resultados = await _en_orden(mesa_real, beto.sesion_id, validar(marisol), validar(ernesto))
    assert [_codigo(r) for r in resultados] == [None, "PAGO_YA_VALIDADO"]
    fila = await _fila(
        mesa_real,
        "SELECT estado, pago_validado_por_personal_id, propina_centavos FROM miembro_sesion "
        "WHERE id = :m",
        m=beto.miembro_id,
    )
    assert tuple(fila) == ("pagada", marisol.personal_id, 7200)
    validaciones = await _fila(
        mesa_real,
        "SELECT count(*), min(autor_personal_id::text) FROM marca_ciclo "
        "WHERE sesion_id = :s AND paso = 'pago_validado'",
        s=beto.sesion_id,
    )
    assert tuple(validaciones) == (1, str(marisol.personal_id))


async def _cuenta_y_pendientes(mesa: MesaReal, invitado: Invitado) -> tuple[str, int]:
    fila = await _fila(
        mesa,
        "SELECT m.estado, (SELECT count(*) FROM item_orden i JOIN orden_personal o "
        "ON o.id = i.orden_id WHERE o.miembro_id = m.id AND o.estado = 'armando') "
        "FROM miembro_sesion m WHERE m.id = :m",
        m=invitado.miembro_id,
    )
    return str(fila[0]), int(fila[1])


@pytest.mark.ac("AC-29.3")
async def test_cerrar_primero_y_agregar_despues_deja_el_item_fuera(mesa_real: MesaReal) -> None:
    _, carla = await _con_ronda(mesa_real, 2)
    resultados = await _en_orden(
        mesa_real,
        carla.sesion_id,
        lambda s: ciclo.cerrar_mi_cuenta(s, carla),
        lambda s: orden.agregar(s, carla, mesa_real.platillo_id),
    )
    assert [_codigo(r) for r in resultados] == [None, "CUENTA_CERRADA"]
    assert await _cuenta_y_pendientes(mesa_real, carla) == ("cuenta_cerrada", 0)


@pytest.mark.ac("AC-29.3")
async def test_agregar_primero_y_cerrar_despues_deja_la_cuenta_abierta(
    mesa_real: MesaReal,
) -> None:
    _, carla = await _con_ronda(mesa_real, 2)
    resultados = await _en_orden(
        mesa_real,
        carla.sesion_id,
        lambda s: orden.agregar(s, carla, mesa_real.platillo_id),
        lambda s: ciclo.cerrar_mi_cuenta(s, carla),
    )
    assert [_codigo(r) for r in resultados] == [None, "PENDIENTES_SIN_CONFIRMAR"]
    assert await _cuenta_y_pendientes(mesa_real, carla) == ("activo", 1)


async def _mesa_con_una_cuenta_por_validar(
    mesa: MesaReal, autor: ciclo.AutorPersonal
) -> tuple[Invitado, Invitado]:
    ana, beto = await _con_ronda(mesa, 2)
    for invitado in (ana, beto):
        async with mesa.fabrica() as s:
            await ciclo.cerrar_mi_cuenta(s, invitado)
    async with mesa.fabrica() as s:
        await ciclo.validar_pago(s, mesa.restaurante_id, ana.sesion_id, ana.miembro_id, autor)
    return ana, beto


@pytest.mark.ac("AC-29.9", "AC-29.10")
async def test_mesa_limpia_mientras_alguien_valida_nunca_deja_una_cuenta_sin_pagar(
    mesa_real: MesaReal,
) -> None:
    """Limpia llega primero: ve la cuenta de Beto sin pagar y no limpia; la validación pasa."""
    marisol = await _persona(mesa_real, "Marisol")
    _, beto = await _mesa_con_una_cuenta_por_validar(mesa_real, marisol)
    sid, rid = beto.sesion_id, mesa_real.restaurante_id
    resultados = await _en_orden(
        mesa_real,
        sid,
        lambda s: ciclo.mesa_limpia(s, rid, sid, marisol),
        lambda s: ciclo.validar_pago(s, rid, sid, beto.miembro_id, marisol),
    )
    assert [_codigo(r) for r in resultados] == ["MESA_CON_PENDIENTES", None]
    assert tuple(
        await _fila(mesa_real, "SELECT estado FROM sesion_grupal WHERE id = :s", s=sid)
    ) == ("pagada",)


@pytest.mark.ac("AC-29.9", "AC-29.10")
async def test_validar_primero_y_mesa_limpia_despues_limpia_una_mesa_pagada(
    mesa_real: MesaReal,
) -> None:
    marisol = await _persona(mesa_real, "Marisol")
    _, beto = await _mesa_con_una_cuenta_por_validar(mesa_real, marisol)
    sid, rid = beto.sesion_id, mesa_real.restaurante_id
    resultados = await _en_orden(
        mesa_real,
        sid,
        lambda s: ciclo.validar_pago(s, rid, sid, beto.miembro_id, marisol),
        lambda s: ciclo.mesa_limpia(s, rid, sid, marisol),
    )
    assert [_codigo(r) for r in resultados] == [None, None]
    sin_pagar = await _fila(
        mesa_real,
        "SELECT g.estado, count(m.id) FILTER (WHERE m.estado <> 'pagada') FROM sesion_grupal g "
        "JOIN miembro_sesion m ON m.sesion_id = g.id WHERE g.id = :s GROUP BY g.estado",
        s=sid,
    )
    assert tuple(sin_pagar) == ("cerrada", 0)


@pytest.mark.ac("AC-29.10")
async def test_mesa_limpia_espera_a_la_cocina_que_esta_sirviendo(mesa_real: MesaReal) -> None:
    """M18: la cocina marca servida la comanda en A sin confirmar; «mesa limpia» en B lee las
    comandas `FOR SHARE`, espera y decide con `servida`, no con el `atendida` de antes."""
    marisol = await _persona(mesa_real, "Marisol")
    (ana,) = await _con_ronda(mesa_real, 1)
    sid, rid = ana.sesion_id, mesa_real.restaurante_id
    async with mesa_real.fabrica() as s:
        await s.execute(
            text("UPDATE comanda SET estado = 'atendida', servida_en = NULL WHERE sesion_id = :s"),
            {"s": sid},
        )
        await s.commit()
    async with mesa_real.fabrica() as s:
        await ciclo.cerrar_mi_cuenta(s, ana)
    async with mesa_real.fabrica() as s:
        await ciclo.validar_pago(s, rid, sid, ana.miembro_id, marisol)
    async with mesa_real.fabrica() as cocina, mesa_real.fabrica() as limpia:
        await cocina.execute(
            text("UPDATE comanda SET estado = 'servida', servida_en = now() WHERE sesion_id = :s"),
            {"s": sid},
        )
        pid = await _pid(limpia)
        tarea = asyncio.create_task(ciclo.mesa_limpia(limpia, rid, sid, marisol))
        await _esperar_bloqueo(mesa_real.fabrica, pid)
        await cocina.commit()
        await asyncio.wait_for(tarea, timeout=10)
    estado = await _fila(mesa_real, "SELECT estado FROM sesion_grupal WHERE id = :s", s=sid)
    assert tuple(estado) == ("cerrada",)
