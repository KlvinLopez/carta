"""El motor de la aplicación con plazos cortos, para romperle la conexión (T-4.94)."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.conexion import Plazos
from app.db.database import crear_motor
from tests.cable_pruebas import Cable

# Cortos, para no esperar 12 s por prueba, y con la misma relación entre sí que los de verdad.
PLAZOS_CORTOS = Plazos(
    conectar_s=0.8,
    instante_s=0.5,
    sentencia_base_s=1.5,
    sentencia_s=2.0,
    transaccion_quieta_s=1.0,
)
TOPE_S = 10.0  # el de la prueba: con un plazo perdido es un rojo y no una CI colgada


@asynccontextmanager
async def motor_por(
    cable: Cable, *, pool: int = 5, de_mas: int = 5, plazos: Plazos = PLAZOS_CORTOS
) -> AsyncIterator[AsyncEngine]:
    """El motor de la aplicación, por el cable."""
    motor = crear_motor(cable.url, pool=pool, de_mas=de_mas, plazos=plazos)
    try:
        yield motor
    finally:
        cable.volver()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(motor.dispose(), TOPE_S)


async def leer(motor: AsyncEngine, sql: str = "SELECT 1") -> Any:
    async with motor.connect() as conexion:
        return (await conexion.execute(text(sql))).scalar()


async def llenar(motor: AsyncEngine, cuantas: int) -> None:
    """Deja `cuantas` conexiones sanas en el pool."""
    await asyncio.gather(*[leer(motor, "SELECT pg_sleep(0.05)") for _ in range(cuantas)])
