"""T-4.93: leer una mesa no se hace lento con la base casi vacía (AC-02.3).

Una lista de valores fijos (`estado NOT IN ('retirado', 'flotante')`) mandada como parámetros deja a
PostgreSQL sin saber qué valores son cuando pasa al plan genérico (desde la sexta vez que una conexión
repite la sentencia). Con uno o dos estados distintos en la tabla cree que no pasa nadie, y cruzaba a cada
comensal con todos los demás; y sin los valores no puede usar un índice parcial que los nombra. Con los
valores escritos en el SQL (`app/services/listas_fijas.py`) no pasa ninguna de las dos.

Se mira **el plan** (qué tablas recorre enteras, cuántas filas lee, qué índice usa), nunca el tiempo, sobre
bases propias llenas por SQL (`tests/planes_pruebas.py`), con la sentencia que manda el servicio de verdad.
Los tiempos están en `docs/plan/perf/2026-12-25-plan-con-la-base-chica.md`.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from typing import Any

import pytest
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.services import sesion
from tests.bd_pruebas import alembic, base_desechable
from tests.planes_pruebas import explicar, preparar

COMENSALES = 300


@pytest.fixture(scope="module", params=["uno", "dos"])
async def base_chica(url_bd: str, request: pytest.FixtureRequest) -> AsyncIterator[AsyncEngine]:
    """300 comensales con uno o dos estados distintos: la primera noche."""
    async for motor in _base(url_bd, request.param):
        yield motor


async def _base(url_bd: str, mezcla: str) -> AsyncIterator[AsyncEngine]:
    async with base_desechable(url_bd, f"dudas_{mezcla}") as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        await preparar(url, COMENSALES, mezcla)
        motor = create_async_engine(url, poolclass=NullPool)
        yield motor
        await motor.dispose()


Mandada = tuple[str, Sequence[Any]]


async def _mandadas(
    motor: AsyncEngine, hacer: Callable[[AsyncSession], Awaitable[Any]]
) -> list[Mandada]:
    """Las sentencias que manda `hacer`, tal como le llegan a asyncpg. No deja nada escrito."""
    mandadas: list[Mandada] = []

    def anotar(_c: Any, _cur: Any, sql: str, parametros: Any, _x: Any, _m: bool) -> None:
        if "SAVEPOINT" not in sql:  # los pone la sesión de la prueba
            mandadas.append((sql, parametros))

    async with motor.connect() as conexion:
        exterior = await conexion.begin()
        event.listen(motor.sync_engine, "before_cursor_execute", anotar)
        try:
            async with AsyncSession(
                conexion, expire_on_commit=False, join_transaction_mode="create_savepoint"
            ) as s:
                await hacer(s)
        finally:
            event.remove(motor.sync_engine, "before_cursor_execute", anotar)
            await exterior.rollback()
    return mandadas


async def _con_el_generico(
    motor: AsyncEngine, sql: str, parametros: Sequence[Any], *, chica: bool = True
) -> dict[str, Any]:
    async with motor.connect() as conexion, conexion.begin():
        await conexion.execute(text("SELECT 1"))  # la transacción empieza con la primera sentencia
        cruda: Any = (await conexion.get_raw_connection()).driver_connection
        if not chica:  # en una tabla de 100 filas, leerla entera cuesta menos que cualquier índice
            await cruda.execute("SET LOCAL enable_seqscan = off")
        return await explicar(cruda, sql, parametros, "force_generic_plan")


@pytest.mark.ac("AC-02.3")
@pytest.mark.parametrize("sesiones", [1, 20], ids=["el-comensal", "el-piso"])
async def test_las_dudas_no_cruzan_a_todos_los_comensales(
    base_chica: AsyncEngine, sesiones: int
) -> None:
    """La consulta de «No lo conozco» con el plan genérico, para una mesa (el estado del comensal) y para
    las de un restaurante (el piso). Con los estados como parámetros leía 300 × 300 filas."""
    async with base_chica.connect() as conexion:
        ids = (
            await conexion.scalars(
                text("SELECT id FROM sesion_grupal ORDER BY id LIMIT :n"), {"n": sesiones}
            )
        ).all()
    [(sql, parametros)] = await _mandadas(
        base_chica, lambda s: sesion.dudas_pendientes(s, list(ids))
    )

    plan = await _con_el_generico(base_chica, sql, parametros)

    assert "miembro_sesion" not in plan["enteras"], plan
    assert plan["filas"] == 0, plan  # no hay ninguna duda guardada: no hay a quién buscar
