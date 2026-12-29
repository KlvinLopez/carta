"""Lo que se pierde cuando una base **viva** se detiene unos segundos, con `master` y con T-4.94, y cuántas
conexiones se abren con la base parada si todos los que esperan se van antes de cualquier plazo.

    .venv/bin/python docs/plan/perf/2026-12-26-conexiones-muertas/pausas.py     (10 min)

15 clientes hacen transacciones cortas durante 30 s y el cable (`tests/cable_pruebas.py`) retiene lo que pasa
durante la pausa, una cada 5 s; al terminar, todo llega. Una transacción que falla es una petición que
recibe un error. Escribe `salidas/pausas.json`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import time
from pathlib import Path
from typing import Any

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
sys.path.insert(0, str(RAIZ))

from sqlalchemy import text  # noqa: E402
from sqlalchemy.exc import SQLAlchemyError  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine  # noqa: E402

from app.db.database import crear_motor  # noqa: E402
from tests.bd_pruebas import url_de_pruebas  # noqa: E402
from tests.cable_pruebas import Cable, cable_a  # noqa: E402

CLIENTES, DURA_S, CADA_S, VUELTAS = 15, 30.0, 5.0, 3
PAUSAS_S = (1.5, 2.5, 4.0)
SE_VAN_S, PARADA_S = 1.0, 20.0


def _motor(codigo: str, cable: Cable) -> AsyncEngine:
    if codigo == "ahora":
        return crear_motor(cable.url, pool=10, de_mas=10)
    return create_async_engine(  # el de `master`
        cable.url,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=10,
        pool_timeout=5,
        connect_args={"timeout": 5.0},
    )


async def _transaccion(motor: AsyncEngine) -> None:
    async with motor.connect() as conexion:
        for _ in range(3):
            await conexion.execute(text("SELECT 1"))
        await conexion.commit()


async def _con_pausas(codigo: str, pausa_s: float) -> dict[str, Any]:
    async with cable_a(url_de_pruebas()) as cable:
        motor = _motor(codigo, cable)
        hechas = fallidas = 0
        fin = time.monotonic() + DURA_S

        async def cliente() -> None:
            nonlocal hechas, fallidas
            while time.monotonic() < fin:
                try:
                    await _transaccion(motor)
                    hechas += 1
                except SQLAlchemyError:
                    fallidas += 1
                await asyncio.sleep(0.025)

        async def pausar() -> None:
            while time.monotonic() + CADA_S < fin:
                await asyncio.sleep(CADA_S - pausa_s)
                cable.callar()
                await asyncio.sleep(pausa_s)
                cable.volver()

        await asyncio.gather(pausar(), *[cliente() for _ in range(CLIENTES)])
        await motor.dispose()
        return {"codigo": codigo, "pausa_s": pausa_s, "hechas": hechas, "fallidas": fallidas}


async def _parada(codigo: str, se_van: bool) -> dict[str, Any]:
    """Cuántas conexiones se abren mientras la base no contesta."""
    async with cable_a(url_de_pruebas()) as cable:
        motor = _motor(codigo, cable)
        await asyncio.gather(*[_transaccion(motor) for _ in range(CLIENTES)])
        antes, fin = len(cable.tubos), time.monotonic() + PARADA_S
        cable.callar()

        async def cliente() -> None:
            while time.monotonic() < fin:
                try:
                    # Quien no se va se queda hasta el final de la parada.
                    limite = SE_VAN_S if se_van else fin - time.monotonic()
                    await asyncio.wait_for(_transaccion(motor), limite)
                except (SQLAlchemyError, TimeoutError):
                    await asyncio.sleep(0.025)

        await asyncio.gather(*[cliente() for _ in range(CLIENTES)])
        abiertas = len(cable.tubos) - antes
        cable.volver()
        await motor.dispose()
        return {"codigo": codigo, "se_van": se_van, "abiertas": abiertas}


async def main() -> None:
    logging.disable(logging.ERROR)
    pausas = [
        await _con_pausas(codigo, pausa)
        for _ in range(VUELTAS)
        for pausa in PAUSAS_S
        for codigo in ("antes", "ahora")
    ]
    paradas = [await _parada(c, v) for c in ("antes", "ahora") for v in (False, True)]
    salida = {
        "clientes": CLIENTES,
        "dura_s": DURA_S,
        "cada_s": CADA_S,
        "parada_s": PARADA_S,
        "se_van_s": SE_VAN_S,
        "pausas": pausas,
        "paradas": paradas,
    }
    texto = json.dumps(salida, indent=1)
    (AQUI / "salidas" / "pausas.json").write_text(texto + "\n", encoding="utf-8")
    print(texto)


if __name__ == "__main__":
    asyncio.run(main())
