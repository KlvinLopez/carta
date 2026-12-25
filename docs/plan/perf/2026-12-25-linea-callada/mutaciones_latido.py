"""Rompe el plazo del latido (`app/services/avisos.py`, T-4.89) de una forma cada vez, en copias, y
anota cuántas pruebas de `tests/unit/test_latido_con_plazo.py` lo notan.

    uv run python docs/plan/perf/2026-12-25-linea-callada/mutaciones_latido.py \
        > docs/plan/perf/2026-12-25-linea-callada/salidas/mutaciones-latido.tsv   (≈ 50 s)

Sale con 1 si alguna no la nota nadie, si su texto ya no está o si sin romper nada algo falla."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[4]
PRUEBA = "tests/unit/test_latido_con_plazo.py"
AVISOS = "app/services/avisos.py"
CANAL = "frontend/src/compartido/eventos/canal.ts"
ESPERA = "        await asyncio.wait({lectura}, timeout=PLAZO_LECTURA_LATIDO_S)\n"

# Las cuatro que pidió la maestra B van primero.
MUTACIONES: list[tuple[str, ...]] = [
    ("sin plazo", AVISOS, "timeout=PLAZO_LECTURA_LATIDO_S)", "timeout=None)"),
    ("un plazo de 20 s", AVISOS, "PLAZO_LECTURA_LATIDO_S = 5.0", "PLAZO_LECTURA_LATIDO_S = 20.0"),
    (
        "al vencer cancela la lectura, y con ella la de quien esperaba la misma",
        AVISOS,
        ESPERA,
        f"{ESPERA}        if not lectura.done():\n            lectura.cancel()\n",
    ),
    (
        "un latido a tiempo sale sin versión",
        AVISOS,
        "                etag = lectura.result()\n",
        "                lectura.result()\n",
    ),
    (
        "el latido siguiente suelta la lectura colgada y pide otra",
        AVISOS,
        "not self._lectura.done():\n            return self._lectura\n",
        "not self._lectura.done():\n            self._lectura.cancel()\n",
    ),
    (
        "al irse la línea su lectura se queda",
        AVISOS,
        "        if self._lectura is not None:\n            self._lectura.cancel()\n",
        "",
    ),
    (
        "una lectura que falla tarde sale como excepción sin recoger",
        AVISOS,
        "        self._lectura.add_done_callback(lambda t: t.cancelled() or t.exception())\n",
        "",
    ),
    (
        "quien ya no vale recibe un latido en vez de `fin`",
        AVISOS,
        '            return Fin(evento="fin", motivo=sin_acceso.motivo)\n        except asyncio',
        "            etag = str(sin_acceso.motivo)\n        except asyncio",
    ),
    (
        "un `fin` que llegó durante la espera deja salir antes el latido",
        AVISOS,
        "if linea.tomar_fin() is None and not linea.cerrada:",
        "if not linea.cerrada:",
    ),
    (
        "el servidor late cada 30 s",
        "app/core/config.py",
        "LATIDO_ADR_S = 25.0",
        "LATIDO_ADR_S = 30.0",
        "LINEA_LATIDO_S: float = Field(LATIDO_ADR_S, ge=1, le=25)",
        "LINEA_LATIDO_S: float = Field(LATIDO_ADR_S, ge=1, le=30)",
    ),
    ("el teléfono se cansa a los 35 s", CANAL, "SILENCIO_MS = 40_000", "SILENCIO_MS = 35_000"),
]


def correr(copia: Path) -> tuple[int, list[str]]:
    """Cuántas pruebas corrieron y cuáles fallaron."""
    r = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-rf", PRUEBA],
        cwd=copia,
        env={**os.environ, "PYTHONPATH": str(copia), "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True,
        text=True,
        timeout=120,
    )
    cuentas = re.findall(r"(\d+) (?:passed|failed)", r.stdout.splitlines()[-1] if r.stdout else "")
    return sum(map(int, cuentas)), re.findall(r"^FAILED \S+::(\w+)", r.stdout, re.M)


def probar(mutacion: tuple[str, ...] | None) -> tuple[int, list[str]] | None:
    with tempfile.TemporaryDirectory(prefix="carta-latido-") as d:
        copia = Path(d)
        for carpeta in ("app", "tests"):
            sin_cache = shutil.ignore_patterns("__pycache__")
            shutil.copytree(RAIZ / carpeta, copia / carpeta, ignore=sin_cache)
        shutil.copy(RAIZ / "pyproject.toml", copia)
        (copia / CANAL).parent.mkdir(parents=True)
        shutil.copy(RAIZ / CANAL, copia / CANAL)
        if mutacion is not None:
            _, archivo, *pares = mutacion
            texto = (copia / archivo).read_text(encoding="utf-8")
            for de, a in zip(pares[::2], pares[1::2], strict=True):
                if texto.count(de) != 1:
                    return None
                texto = texto.replace(de, a)
            (copia / archivo).write_text(texto, encoding="utf-8")
        return correr(copia)


def main() -> int:
    sana = probar(None)
    if sana is None or sana[0] == 0 or sana[1]:
        print(f"Sin romper nada no pasan todas: {sana}", file=sys.stderr)
        return 1
    with ThreadPoolExecutor(3) as hilos:
        filas = list(hilos.map(probar, MUTACIONES))
    mal = 0
    print("mutación\tpruebas en rojo\tla primera")
    for (nombre, *_), fila in zip(MUTACIONES, filas, strict=True):
        if fila is None:
            print(f"{nombre}\tsu texto ya no está\t")
        elif fila[0] != sana[0]:
            print(f"{nombre}\tno corrieron todas ({fila[0]} de {sana[0]})\t")
        else:
            print(f"{nombre}\t{len(fila[1])}\t{fila[1][0] if fila[1] else ''}")
        mal += fila is None or fila[0] != sana[0] or not fila[1]
    if mal:
        print(f"{mal} mutación(es) sin quien las note.", file=sys.stderr)
    return 1 if mal else 0


if __name__ == "__main__":
    raise SystemExit(main())
