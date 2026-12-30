"""T-4.141: el panel no da por perdida una subida de la carta que el servidor todavía puede terminar (AC-25.1).

Si esperara menos, preguntaría por una que va bien y le diría a la persona que no se subió.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.api.admin import importaciones as ruta
from app.services import assets, importaciones

PANEL = Path(__file__).parents[2] / "frontend/src/admin/alta/cartaEnDuda.ts"


@pytest.mark.ac("AC-25.1")
def test_el_panel_espera_todo_lo_que_el_servidor_puede_tardar() -> None:
    [ms] = re.findall(r"PLAZO_SUBIR_MS = ([\d_]+);", PANEL.read_text("utf-8"))
    candado = re.fullmatch(r"(\d+)s", importaciones.PLAZO_CANDADO_CUOTA)
    assert candado is not None
    tarda = (
        ruta.PLAZO_SUBIDA_SEGUNDOS
        + assets.PLAZO_COLA_SEGUNDOS
        + assets.PLAZO_ALMACEN_SEGUNDOS
        + int(candado[1])
    )
    assert int(ms) / 1000 > tarda
