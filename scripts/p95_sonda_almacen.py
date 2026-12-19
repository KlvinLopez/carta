"""p50, p95 y p99 de la sonda de `/ready` al almacén (R2), leídos del log de la API (T-4.2).

Lee por la entrada estándar las líneas JSON del log (`scripts/railway.py logs api`), toma las
`sonda del almacén: …` (cada worker deja una cada 20 s, `app/services/assets.py`) y dice cuántas
fueron, cuántas fallaron y la distribución de su duración en milisegundos. Es la cifra con la que se
decide si el plazo de la sonda (`PLAZO_SONDA_SEGUNDOS`, 3 s) se toca o si basta con exigir dos fallos
seguidos antes del 503. No imprime nada más que números.

    uv run python scripts/railway.py logs api | uv run python scripts/p95_sonda_almacen.py
"""

from __future__ import annotations

import json
import math
import sys
from collections.abc import Iterable


def percentil(ordenados: list[float], q: float) -> float:
    """Percentil por rango superior (nearest-rank): el valor bajo el cual cae la fracción `q`."""
    if not ordenados:
        raise ValueError("sin datos")
    return ordenados[max(0, math.ceil(q * len(ordenados)) - 1)]


def resumir(lineas: Iterable[str]) -> dict[str, float | int]:
    buenas: list[float] = []
    fallos: list[float] = []
    for linea in lineas:
        try:
            dato = json.loads(linea)
        except ValueError:
            continue
        if not isinstance(dato, dict) or not str(dato.get("mensaje", "")).startswith(
            "sonda del almacén"
        ):
            continue
        latencia = dato.get("latencia_ms")
        if not isinstance(latencia, int | float):
            continue
        (buenas if dato.get("estado") == "ok" else fallos).append(float(latencia))
    todas = sorted(buenas + fallos)
    resumen: dict[str, float | int] = {"sondas": len(todas), "fallos": len(fallos)}
    if todas:
        resumen.update(
            p50_ms=percentil(todas, 0.50),
            p95_ms=percentil(todas, 0.95),
            p99_ms=percentil(todas, 0.99),
            maximo_ms=todas[-1],
        )
    return resumen


def main() -> int:
    resumen = resumir(sys.stdin)
    for clave, valor in resumen.items():
        print(f"{clave}: {valor}")
    return 0 if resumen["sondas"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
