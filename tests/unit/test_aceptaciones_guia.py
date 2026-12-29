"""T-4.116: la guía de quien les escribe a los dueños (05 §12), que alguien que no programa copia línea por línea.
Con la base, `tests/integration/test_aceptaciones_lista.py`."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.core.textos_legales import FRASES

RAIZ = Path(__file__).resolve().parents[2]
GUIA = (
    (RAIZ / "docs" / "plan" / "05_Operacion.md")
    .read_text("utf-8")
    .split("\n## 12. ", 1)[1]
    .split("\n---\n", 1)[0]
)
GUION = (RAIZ / "scripts" / "aceptaciones.py").read_text("utf-8")

pytestmark = pytest.mark.ac("AC-49.27")


def test_las_dos_lineas_corren_el_guion_dentro_del_contenedor() -> None:
    lineas = [x.strip() for x in GUIA.splitlines() if x.strip().startswith("railway ssh ")]
    assert len(lineas) == 2
    for linea in lineas:
        assert linea.endswith(
            " -e produccion -s api -- /app/.venv/bin/python /app/scripts/aceptaciones.py"
        )
    assert "railway run" not in GUIA  # traería la URL de la base a la laptop


def test_lo_que_la_guia_dice_que_contesta_es_lo_que_contesta() -> None:
    dichos = re.findall(r"^\| `(.+?)` \|", GUIA, re.M)
    assert len(dichos) == 6
    # En el código los textos van partidos en renglones.
    junto = re.sub(r"\"\s*\n\s*f?\"", "", GUION)
    for dicho in dichos:
        assert dicho.split("…")[0].rstrip(":") in junto, dicho


def test_el_correo_que_cita_existe_y_dice_30_dias() -> None:
    frases = (RAIZ / "docs" / "legal" / "frases-de-las-pantallas.md").read_text("utf-8")
    assert "«Correo para cada dueño»" in GUIA
    assert re.search(r"^## Correo para cada dueño, 30 días antes", frases, re.M)
    terminos = (RAIZ / "docs" / "legal" / "terminos.md").read_text("utf-8")
    assert "30 días antes" in terminos and "72 horas" in terminos
    assert "**72 horas como máximo**" in GUIA and "--anunciada-el" in GUIA
    assert "se_conserva_la_aceptacion" in FRASES
