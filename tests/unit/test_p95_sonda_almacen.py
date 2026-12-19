"""T-4.2: el resumen de las sondas al almacén que sale del log."""

from __future__ import annotations

import json

import pytest

from scripts.p95_sonda_almacen import percentil, resumir


def linea(
    ms: float, estado: str = "ok", mensaje: str = "sonda del almacén: ok (fallos seguidos: 0)"
) -> str:
    return json.dumps({"mensaje": mensaje, "latencia_ms": ms, "estado": estado})


def test_percentiles_por_rango_superior() -> None:
    datos = [float(n) for n in range(1, 101)]
    assert (percentil(datos, 0.50), percentil(datos, 0.95), percentil(datos, 0.99)) == (50, 95, 99)
    assert percentil([7.0], 0.99) == 7.0
    with pytest.raises(ValueError):
        percentil([], 0.5)


def test_resumen_cuenta_fallos_y_distribucion() -> None:
    lineas = [linea(float(n)) for n in range(1, 98)] + [
        linea(3001.0, "fallo", "sonda del almacén: plazo (fallos seguidos: 1)"),
        linea(3002.0, "fallo", "sonda del almacén: plazo (fallos seguidos: 2)"),
        linea(3000.0, "fallo", "sonda del almacén: plazo (fallos seguidos: 3)"),
    ]
    r = resumir(lineas)
    assert r["sondas"] == 100 and r["fallos"] == 3
    assert r["p50_ms"] == 50 and r["maximo_ms"] == 3002.0


def test_ignora_lo_que_no_es_una_sonda() -> None:
    r = resumir(
        [
            "no es json",
            json.dumps({"mensaje": "GET /ready 200", "latencia_ms": 5.0}),
            json.dumps({"mensaje": "sonda del almacén: ok (fallos seguidos: 0)"}),
            json.dumps([1, 2]),
            linea(12.5),
        ]
    )
    assert r["sondas"] == 1 and r["p95_ms"] == 12.5
