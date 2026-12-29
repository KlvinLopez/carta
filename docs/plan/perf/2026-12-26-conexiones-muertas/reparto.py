"""Cuánta CPU se llevan los procesos de carga y PostgreSQL (T-4.94): sin ese reparto, «a tope» no dice nada.

    .venv/bin/python docs/plan/perf/2026-12-26-conexiones-muertas/reparto.py <pid>…

Escribe cuántos núcleos ocuparon entre todos esos procesos desde que nacieron.
"""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Iterable
from pathlib import Path

POR_SEGUNDO = os.sysconf("SC_CLK_TCK")


def _campos(pid: int) -> list[str]:
    """Los de `/proc/<pid>/stat` después del nombre, que puede traer espacios."""
    try:
        return Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()
    except OSError:
        return []


def cpu_s(pids: Iterable[int]) -> float:
    """Segundos de procesador que llevan entre todos."""
    return sum((int(c[11]) + int(c[12])) / POR_SEGUNDO for pid in pids if (c := _campos(pid)))


def de_postgresql() -> list[int]:
    nombres = ((int(p.name), p / "comm") for p in Path("/proc").iterdir() if p.name.isdigit())
    encontrados = []
    for pid, nombre in nombres:
        try:
            if nombre.read_text().startswith("postgres"):
                encontrados.append(pid)
        except OSError:
            continue
    return encontrados


def nucleos_desde_que_nacieron(pids: list[int]) -> float:
    ahora = time.clock_gettime(time.CLOCK_BOOTTIME)
    return sum(cpu_s([p]) / (ahora - int(_campos(p)[19]) / POR_SEGUNDO) for p in pids)


if __name__ == "__main__":
    print(round(nucleos_desde_que_nacieron([int(p) for p in sys.argv[1:]]), 2))
