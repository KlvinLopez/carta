"""Plugin de pytest: las pruebas leen los textos legales de otra carpeta, ya congelados (T-4.113).

Lo usa `tests/integration/test_textos_congelados.py`, que vuelve a correr las pruebas de los textos
con él (`pytest -p tests.textos_congelados`). Se carga antes que ninguna prueba, y así lo ven también
los módulos que copian `RAIZ_LEGAL` al importarse.
"""

from __future__ import annotations

import os
from pathlib import Path

from app.core import textos_legales

VARIABLE = "CARTA_PRUEBAS_RAIZ_LEGAL"

if VARIABLE in os.environ:
    textos_legales.RAIZ_LEGAL = Path(os.environ[VARIABLE])
