"""Lo que la pantalla de quien come supone del aviso corto (T-4.114, AC-49.8, AC-49.11).

La tarjeta y la hoja con que se enseña en la mesa (`frontend/src/comensal/textos/AvisoTardio.tsx`) toman su
título del propio texto, para no escribir otro: el primer bloque que manda `GET /p/textos` tiene que ser
una línea corta, sola y en negrita. El nombre del archivo lo quita el servidor.
"""

from __future__ import annotations

import pytest

from app.api.textos import _aviso
from app.core.textos_legales import publicacion
from app.schemas.textos import BloqueParrafo
from tests.textos_pruebas import ajustes


@pytest.mark.ac("AC-49.11")
@pytest.mark.parametrize("nombre", ["aviso-corto-comensal", "aviso-del-dueno"])
def test_el_aviso_corto_empieza_por_su_titulo(nombre: str) -> None:
    titulo, *resto = _aviso(publicacion(ajustes()), nombre).bloques
    assert isinstance(titulo, BloqueParrafo)
    [trozo] = titulo.trozos
    assert trozo.negrita and trozo.enlace is None and len(trozo.texto) <= 40, trozo.texto
    assert len(resto) >= 3
