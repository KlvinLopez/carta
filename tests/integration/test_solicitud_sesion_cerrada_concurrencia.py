"""T-4.18 · ronda de revisión, A1: «Rechazar» y «Liberar» a la vez, con dos conexiones reales.

`ciclo._terminar` tiene la sesión `FOR UPDATE` y bloquea las solicitudes de esa sesión;
`entrada.rechazar` bloquea la solicitud y su marca `solicitud_rechazada` pide `FOR KEY SHARE`
de la sesión (FK). Si `rechazar` bloqueara la solicitud **antes** que la sesión, el orden quedaba
cruzado y PostgreSQL mataba a una de las dos (deadlock). Las dos pruebas recorren los dos
órdenes (skill /pruebas §3, `test_ciclo_concurrencia.py`):

- (a) rechazar ya tiene sus candados cuando llega liberar: los dos terminan sin excepción;
- (b) liberar tiene la sesión cuando llega rechazar: liberar confirma y rechazar da 409
  `SOLICITUD_VENCIDA` (la solicitud ya terminó con `cierre = mesa_liberada`).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.db.models import PersonalRestaurante
from app.services import ciclo, entrada
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import crear_solicitud, hash_de_pin_de_prueba


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _persona(mesa: MesaReal) -> entrada.AutorPersonal:
    async with mesa.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa.restaurante_id, nombre="Marisol", pin_hash=hash_de_pin_de_prueba()
        )
        s.add(persona)
        await s.commit()
        return entrada.AutorPersonal(personal_id=persona.id)


async def _con_solicitud(mesa: MesaReal, autor: entrada.AutorPersonal) -> tuple[UUID, UUID]:
    """Ana en la mesa con la entrada cerrada y la solicitud de Luis: (sesión, solicitud)."""
    ana = await mesa.comensal()
    async with mesa.fabrica() as s:
        await entrada.cambiar_entrada(s, mesa.restaurante_id, ana.sesion_id, True, autor)
    async with mesa.fabrica() as s:
        solicitud = await crear_solicitud(
            s, mesa.mesa.id, mesa.restaurante_id, sesion_id=ana.sesion_id, alias="Luis"
        )
        return ana.sesion_id, solicitud.id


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


async def _solicitud(mesa: MesaReal, solicitud_id: UUID) -> Any:
    async with mesa.fabrica() as s:
        return (
            await s.execute(
                text("SELECT estado, cierre FROM solicitud_entrada WHERE id = :s"),
                {"s": solicitud_id},
            )
        ).one()


async def _estado_sesion(mesa: MesaReal, sesion_id: UUID) -> str:
    async with mesa.fabrica() as s:
        return str(
            await s.scalar(text("SELECT estado FROM sesion_grupal WHERE id = :s"), {"s": sesion_id})
        )


@pytest.mark.ac("AC-33.11")
async def test_rechazar_primero_y_liberar_despues_terminan_los_dos(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    mesa = mesa_real
    autor = await _persona(mesa)
    sesion_id, solicitud_id = await _con_solicitud(mesa, autor)
    # `rechazar` se detiene en `autor_activo`, con sus candados ya tomados (la sesión y la
    # solicitud; sin el arreglo, sólo la solicitud). `ciclo._del_personal` usa su propia
    # referencia y no se detiene.
    original = entrada.autor_activo
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(sesion: AsyncSession, restaurante_id: UUID, a: Any) -> bool:
        dentro.set()
        await seguir.wait()
        return await original(sesion, restaurante_id, a)

    monkeypatch.setattr(entrada, "autor_activo", lento)
    async with mesa.fabrica() as a, mesa.fabrica() as b:
        pid_b = await _pid(b)
        tarea_a = asyncio.create_task(entrada.rechazar(a, mesa.restaurante_id, solicitud_id, autor))
        await asyncio.wait_for(dentro.wait(), 5)
        tarea_b = asyncio.create_task(ciclo.liberar(b, mesa.restaurante_id, sesion_id, autor))
        await _esperar_bloqueo(mesa.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(tarea_a, tarea_b, return_exceptions=True), 20
        )
    assert not any(isinstance(r, BaseException) for r in resultados), resultados
    assert tuple(await _solicitud(mesa, solicitud_id)) == ("rechazada", None)
    assert await _estado_sesion(mesa, sesion_id) == "cerrada"


@pytest.mark.ac("AC-33.11")
async def test_liberar_primero_y_rechazar_despues_da_solicitud_vencida(
    mesa_real: MesaReal,
) -> None:
    mesa = mesa_real
    autor = await _persona(mesa)
    sesion_id, solicitud_id = await _con_solicitud(mesa, autor)
    # Una tercera conexión tiene la sesión: liberar se forma primero y rechazar detrás.
    async with mesa.fabrica() as candado, mesa.fabrica() as a, mesa.fabrica() as b:
        await candado.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": sesion_id}
        )
        pid_a, pid_b = await _pid(a), await _pid(b)
        tarea_a = asyncio.create_task(ciclo.liberar(a, mesa.restaurante_id, sesion_id, autor))
        await _esperar_bloqueo(mesa.fabrica, pid_a)
        tarea_b = asyncio.create_task(entrada.rechazar(b, mesa.restaurante_id, solicitud_id, autor))
        await _esperar_bloqueo(mesa.fabrica, pid_b)
        await candado.commit()
        liberada, rechazo = await asyncio.wait_for(
            asyncio.gather(tarea_a, tarea_b, return_exceptions=True), 20
        )
    assert liberada is None, liberada
    assert isinstance(rechazo, ErrorCarta), rechazo
    assert (rechazo.codigo, rechazo.http) == ("SOLICITUD_VENCIDA", 409)
    assert tuple(await _solicitud(mesa, solicitud_id)) == ("vencida", "mesa_liberada")
    assert await _estado_sesion(mesa, sesion_id) == "cerrada"


@pytest.mark.ac("AC-33.11")
async def test_rechazar_no_espera_a_quien_esta_pidiendo(mesa_real: MesaReal) -> None:
    """Ronda B, B1: el candado previo de `rechazar` es `FOR KEY SHARE`, que no choca con el
    `FOR NO KEY UPDATE` de `entrar` y de `orden.bloquear_para_pedir`."""
    mesa = mesa_real
    autor = await _persona(mesa)
    sesion_id, solicitud_id = await _con_solicitud(mesa, autor)
    async with mesa.fabrica() as comensal, mesa.fabrica() as personal:
        await comensal.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR NO KEY UPDATE"), {"s": sesion_id}
        )
        try:
            await asyncio.wait_for(
                entrada.rechazar(personal, mesa.restaurante_id, solicitud_id, autor), 3
            )
        finally:
            await comensal.rollback()
    assert tuple(await _solicitud(mesa, solicitud_id)) == ("rechazada", None)
