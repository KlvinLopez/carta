"""T-4.94 con la red de verdad: `iptables` tira los paquetes de una conexión y nadie se entera.

    PONER_REGLAS_DE_IPTABLES=si uv run pytest -m red tests/red -rs

**Sólo a mano y como root**, en una máquina con `iptables`; en la CI no corre. Cambia el cortafuegos de
quien la corre, así que pide decirlo: con `-m red` a secas se salta y `-rs` dice por qué. Con la variable y
sin permiso, falla. Quien corre la suite de siempre la ve descontada como `deselected`. Lo mismo, con un cable que
deja de reenviar y sin pedir permisos, corre siempre en `tests/integration/test_conexion_muerta.py`.
Lo que sólo se ve aquí: que el sistema operativo de la base suelta sola una conexión de cuyo equipo no
vuelve nada (los *keepalives*), porque con el cable de en medio la conexión de la base sigue sana.

Las reglas llevan los dos puertos de cada conexión, así que no tocan a nadie más, y se quitan al salir,
también si la prueba falla. Si alguien mató la corrida, la siguiente quita las que quedaron.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator, Iterator
from dataclasses import replace

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.database import crear_motor
from tests.iptables_pruebas import Red
from tests.motor_pruebas import PLAZOS_CORTOS, TOPE_S, leer, llenar

pytestmark = [
    pytest.mark.red,
    pytest.mark.skipif(
        os.environ.get("PONER_REGLAS_DE_IPTABLES") != "si",
        reason="pone reglas de iptables en esta máquina: pídelo con PONER_REGLAS_DE_IPTABLES=si",
    ),
]


@pytest.fixture
def red(url_bd: str) -> Iterator[Red]:
    Red.limpiar()
    try:
        yield Red(make_url(url_bd).port or 5432)
    finally:
        Red.limpiar()


@pytest.fixture
async def motor(esquema_migrado: str) -> AsyncIterator[AsyncEngine]:
    plazos = replace(PLAZOS_CORTOS, keepalive_idle_s=1, keepalive_cada_s=1)
    motor = crear_motor(esquema_migrado, pool=5, de_mas=5, plazos=plazos)
    yield motor
    await asyncio.wait_for(motor.dispose(), TOPE_S)


@pytest.fixture
async def base(url_bd: str) -> AsyncIterator[asyncpg.Connection]:
    """Una conexión sana, para mirar desde la base."""
    conexion = await asyncpg.connect(url_bd.replace("+asyncpg", ""))
    yield conexion
    await conexion.close()


async def _puerto(motor: AsyncEngine) -> int:
    return int(await leer(motor, "SELECT inet_client_port()"))


async def _viva(base: asyncpg.Connection, puerto: int) -> bool:
    return bool(
        await base.fetchval("SELECT count(*) FROM pg_stat_activity WHERE client_port = $1", puerto)
    )


async def _se_va(base: asyncpg.Connection, puerto: int) -> None:
    async with asyncio.timeout(TOPE_S):
        while await _viva(base, puerto):
            await asyncio.sleep(0.1)


async def test_guardada_en_el_pool(red: Red, motor: AsyncEngine, base: asyncpg.Connection) -> None:
    await llenar(motor, 1)
    puerto = await _puerto(motor)
    red.tragarse(puerto)
    assert await asyncio.wait_for(leer(motor), TOPE_S) == 1
    assert await _puerto(motor) != puerto
    # La base no supo que se fue: la suelta su sistema operativo, por los *keepalives*.
    await _se_va(base, puerto)


async def test_a_mitad_de_una_sentencia(
    red: Red, motor: AsyncEngine, base: asyncpg.Connection
) -> None:
    async with motor.connect() as conexion:
        puerto = await conexion.scalar(text("SELECT inet_client_port()"))
        lenta = asyncio.create_task(conexion.execute(text("SELECT pg_sleep(0.3)")))
        await asyncio.sleep(0.1)
        red.tragarse(puerto)
        with pytest.raises(DBAPIError) as error:
            await asyncio.wait_for(lenta, TOPE_S)
        assert error.value.connection_invalidated
    assert await asyncio.wait_for(leer(motor), TOPE_S) == 1
    await _se_va(base, puerto)


@pytest.mark.parametrize("abierta", [True, False], ids=["con-candado", "ya-deshecha"])
async def test_al_confirmar_la_base_suelta_lo_que_tenia(
    red: Red, motor: AsyncEngine, base: asyncpg.Connection, abierta: bool
) -> None:
    candado = 494_494
    async with motor.connect() as conexion:
        puerto = await conexion.scalar(text("SELECT inet_client_port()"))
        await conexion.execute(text(f"SELECT pg_advisory_xact_lock({candado})"))
        if not abierta:
            await conexion.rollback()
        red.tragarse(puerto)
        assert await base.fetchval("SELECT pg_try_advisory_lock($1)", candado) is not abierta
        with pytest.raises(DBAPIError):
            await asyncio.wait_for(conexion.execute(text("SELECT 1")), TOPE_S)
    await _se_va(base, puerto)
    assert await base.fetchval("SELECT pg_try_advisory_lock($1)", candado) is True
