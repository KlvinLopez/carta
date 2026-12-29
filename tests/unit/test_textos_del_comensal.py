"""Lo que la pantalla de quien come supone del aviso corto (T-4.114, AC-49.8, AC-49.11).

La tarjeta y la hoja con que se enseña en la mesa (`frontend/src/comensal/textos/AvisoTardio.tsx`) toman su
título del propio texto, para no escribir otro: el primer bloque tras el nombre del archivo tiene que
ser una línea corta, sola y en negrita.
"""

from __future__ import annotations

import pytest

from app.core.textos_legales import publicacion
from app.schemas.textos import BloqueParrafo, BloqueTitulo, bloques_de
from tests.textos_pruebas import ajustes


@pytest.mark.ac("AC-49.11")
def test_el_aviso_corto_empieza_por_su_titulo() -> None:
    nombre, titulo, *resto = bloques_de(publicacion(ajustes()).texto("aviso-corto-comensal"))
    assert isinstance(nombre, BloqueTitulo) and nombre.nivel == 1
    assert isinstance(titulo, BloqueParrafo)
    [trozo] = titulo.trozos
    assert trozo.negrita and trozo.enlace is None and len(trozo.texto) <= 40, trozo.texto
    assert len(resto) >= 3
