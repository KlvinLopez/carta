"""Cuánto retiene una conexión cada transacción, con `master` y con T-4.94, y de qué pieza sale.

    .venv/bin/python docs/plan/perf/2026-12-26-conexiones-muertas/costo.py

Cada transacción saca la conexión del pool (con su comprobación, tres viajes), hace tres sentencias (la
primera lleva el `BEGIN`), confirma y la devuelve. Un proceso por vuelta, alternando `master`, T-4.94, su
primera versión (que creaba y cancelaba un temporizador en cada viaje a la base) y T-4.94 sin una de sus
piezas: los plazos del worker, o los ajustes que pone la base. Escribe `salidas/costo.json`: microsegundos
por transacción, de reloj por fase y de procesador del worker.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from statistics import median
from typing import Any

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
COMMITS = {"master": "2ff184b", "por_viaje": "616199c"}
VUELTAS = 9
CUANTAS = 5_000
FASES = ("sacarla", "primera", "otras_dos", "confirmar")
VARIANTES = ("master", "entero", "por_viaje", "sin_plazos", "sin_ajustes")


def _quitar(variante: str) -> None:
    from app.db import conexion

    if variante == "sin_plazos":

        def nada(*_: Any) -> None:
            return None

        conexion._Guardia.__enter__ = nada  # type: ignore[method-assign]
        conexion._Guardia.__exit__ = nada  # type: ignore[method-assign]
    elif variante == "sin_ajustes":
        conexion.Plazos.ajustes_del_servidor = lambda _s: {}  # type: ignore[method-assign]


async def _una_vuelta() -> dict[str, float]:
    from sqlalchemy import text

    from app.db.database import engine

    sentencia = text("SELECT CAST(:a AS int)")
    fases = dict.fromkeys(FASES, 0.0)

    async def transaccion() -> None:
        marcas = [time.perf_counter()]
        async with engine.connect() as c:
            marcas.append(time.perf_counter())
            await c.execute(sentencia, {"a": 1})
            marcas.append(time.perf_counter())
            await c.execute(sentencia, {"a": 1})
            await c.execute(sentencia, {"a": 1})
            marcas.append(time.perf_counter())
            await c.commit()
        marcas.append(time.perf_counter())
        for fase, desde, hasta in zip(FASES, marcas[:-1], marcas[1:], strict=True):
            fases[fase] += hasta - desde

    async def como_uvicorn() -> None:
        # Se despierta cada 0.1 s. Sin ningún temporizador puesto, esperar a la red cuesta menos, y eso no
        # pasa nunca en un worker.
        while True:
            await asyncio.sleep(0.1)

    late = asyncio.create_task(como_uvicorn())
    for _ in range(300):
        await transaccion()
    fases.update(dict.fromkeys(FASES, 0.0))
    cpu = time.process_time()
    for _ in range(CUANTAS):
        await transaccion()
    cpu = time.process_time() - cpu
    late.cancel()
    await engine.dispose()
    en_us = {fase: s / CUANTAS * 1e6 for fase, s in fases.items()}
    return {**en_us, "reloj": sum(en_us.values()), "cpu": cpu / CUANTAS * 1e6}


def main() -> None:
    if sys.argv[1:2] == ["una"]:
        if sys.argv[2] not in COMMITS:
            _quitar(sys.argv[2])
        print(json.dumps(asyncio.run(_una_vuelta())))
        return
    with tempfile.TemporaryDirectory() as carpeta:
        for variante, commit in COMMITS.items():
            (Path(carpeta) / variante).mkdir()
            orden = f"git -C '{RAIZ}' archive {commit} app | tar -x -C '{carpeta}/{variante}'"
            subprocess.run(["sh", "-c", orden], check=True)
        vueltas: dict[str, list[dict[str, float]]] = {v: [] for v in VARIANTES}
        for n in range(VUELTAS):
            for variante in VARIANTES if n % 2 else reversed(VARIANTES):
                codigo = f"{carpeta}/{variante}" if variante in COMMITS else str(RAIZ)
                una = subprocess.run(
                    [sys.executable, str(AQUI / "costo.py"), "una", variante],
                    cwd=carpeta,
                    env={**os.environ, "PYTHONPATH": codigo},
                    check=True,
                    stdout=subprocess.PIPE,
                    text=True,
                )
                vueltas[variante].append(json.loads(una.stdout.splitlines()[-1]))
    resumen = {
        variante: {que: round(median(v[que] for v in vs)) for que in (*FASES, "reloj", "cpu")}
        for variante, vs in vueltas.items()
    }
    datos = {"vueltas": VUELTAS, "transacciones": CUANTAS, "mediana_us": resumen, "todas": vueltas}
    (AQUI / "salidas" / "costo.json").write_text(
        json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    for variante, r in resumen.items():
        print(
            variante,
            r,
            "cpu de",
            round(min(v["cpu"] for v in vueltas[variante])),
            "a",
            round(max(v["cpu"] for v in vueltas[variante])),
        )


if __name__ == "__main__":
    main()
