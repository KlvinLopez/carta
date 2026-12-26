"""A qué hora se cierra una línea, para cada vida que le puede tocar (T-4.89, AC-40.4).

    PYTHONPATH=. uv run python docs/plan/perf/2026-12-25-linea-callada/vidas.py            # ≈ 2 min
    PYTHONPATH=. uv run python docs/plan/perf/2026-12-25-linea-callada/vidas.py 584f37d    # el de antes

Las 481 vidas de 480 a 720 s, de medio en medio segundo, con el reloj propio de
`tests/unit/test_latido_con_plazo.py` y sin azar. Un `cambio` corre la hora de los latidos. Con un
commit, usa el `avisos.py` de ese commit. Sale una línea por caso, con tabuladores."""

from __future__ import annotations

import asyncio
import importlib.util
import subprocess
import sys
import tempfile
from pathlib import Path
from uuid import uuid4

import app.services

MODULO = "app.services.avisos"
if len(sys.argv) > 1:
    fuente = subprocess.check_output(["git", "show", f"{sys.argv[1]}:app/services/avisos.py"])
    archivo = Path(tempfile.mkdtemp(prefix="carta-vidas-")) / "avisos.py"
    archivo.write_bytes(fuente)
    ficha = importlib.util.spec_from_file_location(MODULO, archivo)
    assert ficha is not None and ficha.loader is not None
    de_antes = importlib.util.module_from_spec(ficha)
    sys.modules[MODULO] = de_antes
    ficha.loader.exec_module(de_antes)
    app.services.avisos = de_antes

from app.services import avisos  # noqa: E402
from tests.unit import test_latido_con_plazo as t  # noqa: E402

VIDAS = [480 + i * 0.5 for i in range(481)]
BASES = {"parada": None, "tarda 0.3 s": 0.3, "tarda 3 s": 3.0}
CAMBIOS = (0, 4.9, 12.3)
TOLERANCIA_S = 0.001  # mirar el reloj de la prueba lo mueve una milmillonésima


def cierra(vida: float, cambio_a_los: float, tarda: float | None) -> tuple[float, float]:
    """A los cuántos segundos se cierra, y cuántos llevaba callada."""
    avisos.vida_de_linea = lambda _base: vida
    horas: list[tuple[float, float]] = []

    async def prueba() -> None:
        base = t.Base() if tarda is None else t.BaseLenta(tarda)
        registro = t._registro(base.leer)
        telefono = await t.Telefono(registro, uuid4(), lambda _foto: "v2").abrir()
        if cambio_a_los:
            bucle = asyncio.get_running_loop()
            bucle.call_later(cambio_a_los, telefono.linea.avisar_cambio, "v2")
        llegaron, cerro = await t._hasta_que_cierre(telefono)
        horas.append((cerro, cerro - llegaron[-1][0]))
        await asyncio.sleep(0.001)
        assert not [x for x in asyncio.all_tasks() if x.get_name() == "latido-mesa"]
        assert t._turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS

    t._correr(prueba)
    return horas[0]


def main() -> None:
    avisos.log.disabled = True
    t.settings.LINEA_LATIDO_S = t.LATIDO_ADR_S
    print(
        "base\tcambio a los\tvidas\tcierran tarde\tlo peor (s)\tpasan de 720\tla más larga (s)\tcallada al cerrar (s)"
    )
    for nombre, tarda in BASES.items():
        for cambio in CAMBIOS:
            cierres, calladas = zip(*(cierra(v, cambio, tarda) for v in VIDAS), strict=True)
            tarde = [c - v for c, v in zip(cierres, VIDAS, strict=True)]
            fila = [
                nombre,
                cambio,
                len(VIDAS),
                sum(x > TOLERANCIA_S for x in tarde),
                f"{max(tarde):.1f}",
                sum(c > 720 + TOLERANCIA_S for c in cierres),
                f"{max(cierres):.1f}",
                f"{max(calladas):.1f}",
            ]
            print(*fila, sep="\t", flush=True)


if __name__ == "__main__":
    main()
