"""El candado con que un solo proceso revisa G1, en las pruebas.

`Vigilante.soltar()` cierra su conexión de golpe, sin esperar a nadie, y PostgreSQL libera el candado cuando la ve
caer: un instante después. Quien lo pide en ese instante no lo obtiene, y la prueba falla sólo con la máquina
cargada. Por eso ninguna prueba llama a `soltar()` y sigue: llama a `soltar_y_esperar`."""

from __future__ import annotations

import asyncio

import asyncpg

from app.services.alertas import CANDADO_G1, Vigilante
from tests.conftest import URL_PRUEBAS


async def esperar_candado_libre() -> None:
    """Se mira desde otra conexión hasta que se pueda tomar, y se suelta al instante."""
    otra = await asyncpg.connect(URL_PRUEBAS.replace("postgresql+asyncpg://", "postgresql://"))
    try:
        for _ in range(150):
            if await otra.fetchval("SELECT pg_try_advisory_lock($1)", CANDADO_G1):
                await otra.execute("SELECT pg_advisory_unlock($1)", CANDADO_G1)
                return
            await asyncio.sleep(0.02)
    finally:
        await otra.close()
    raise AssertionError("el candado de G1 no se liberó")


async def soltar_y_esperar(*vigilantes: Vigilante) -> None:
    for vigilante in vigilantes:
        await vigilante.soltar()
    if vigilantes:
        await esperar_candado_libre()
