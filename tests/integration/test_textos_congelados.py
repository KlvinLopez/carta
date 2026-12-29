"""T-4.113: congelar los textos no puede dejar en rojo la CI del PR que los publica.

Una prueba que lee `docs/legal/versiones/indice.json` y supone que está vacío pasa hoy y falla ese día.
Aquí se congelan todos en una carpeta aparte, como manda `docs/legal/LEEME.md`, y se vuelven a correr
con ella las pruebas que los leen. En integración porque algunas usan la base.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

import pytest

from app.core import paginas_legales, textos_legales, versiones_legales
from app.core.versiones_legales import TEXTOS
from scripts.congelar_texto import congelar
from tests.textos_congelados import VARIABLE
from tests.textos_pruebas import carpeta_legal, congelar_todo, de_produccion, poner_numero

RAIZ = Path(__file__).resolve().parents[2]
# Un archivo nuevo que lea los textos entra solo.
LEE_LOS_TEXTOS = re.compile(
    r"\b(textos_legales|paginas_legales|aviso_del_personal|textos_pruebas|aceptaciones_pruebas)\b"
)
# Los que los nombran y no leen la carpeta desde este proceso.
NO_LA_LEEN = {
    "tests/integration/test_comprobar_cabeceras.py",  # los sirve otro proceso
    "tests/integration/test_derechos_equipo.py",  # sólo la fecha con letras
    "tests/integration/test_guia_del_reclamo.py",  # sólo los títulos de las páginas
    "tests/integration/test_textos_congelados.py",  # ésta
    "tests/unit/test_comprobar_cabeceras.py",  # sólo una constante
    "tests/unit/test_sitios.py",  # sólo las rutas
}


@pytest.fixture
def congelados(tmp_path: Path) -> Path:
    """Los textos del repositorio con la versión 1 en vigor y la 2 anunciada, y lo demás de la
    carpeta como está."""
    carpeta = tmp_path / "legal"
    ignorar = shutil.ignore_patterns(versiones_legales.CARPETA_DE_VERSIONES)
    shutil.copytree(textos_legales.RAIZ_LEGAL, carpeta, ignore=ignorar)
    carpeta_legal(carpeta)
    hoy = versiones_legales.hoy()
    congelar_todo(carpeta, hoy - timedelta(days=40))
    for texto in TEXTOS:
        poner_numero(carpeta, texto, 2)
        congelar(
            carpeta,
            texto=texto,
            desde=hoy + timedelta(days=40),
            motivo="cambio",
            anunciada_el=hoy,
            que_cambia="Algo",
        )
    return carpeta


@pytest.mark.ac("AC-49.23")
def test_con_todo_congelado_se_publican_y_se_arma_cada_pagina(
    congelados: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", congelados)
    hoy = versiones_legales.hoy()
    for dias in (0, 39, 40, 400):
        dia = hoy + timedelta(days=dias)
        monkeypatch.setattr(versiones_legales, "hoy", lambda ahora=None, dia=dia: dia)
        publicacion = textos_legales.publicacion(de_produccion())
        assert publicacion.publicados, publicacion.motivos
        con_numero = [f"{raiz}/{n}" for raiz in paginas_legales._CON_VERSIONES for n in (1, 2)]
        for ruta in (*paginas_legales.HOJAS, *con_numero):
            assert paginas_legales.pagina(ruta, de_produccion()) is not None, (dias, ruta)


@pytest.mark.timeout(240)  # medido: un minuto. Cortada a la mitad dejaría filas en la base
def test_con_todo_congelado_las_pruebas_de_los_textos_siguen_en_verde(congelados: Path) -> None:
    leen = {
        archivo.relative_to(RAIZ).as_posix()
        for archivo in (RAIZ / "tests").rglob("test_*.py")
        if LEE_LOS_TEXTOS.search(archivo.read_text(encoding="utf-8"))
    }
    assert leen >= NO_LA_LEEN
    corrida = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "--tb=short", "--show-capture=no", "-p"]
        + ["no:cacheprovider", "-p", "tests.textos_congelados", *sorted(leen - NO_LA_LEEN)],
        cwd=RAIZ,
        env={**os.environ, VARIABLE: str(congelados), "PYTHONPATH": str(RAIZ)},
        capture_output=True,
        text=True,
        timeout=220,
    )
    assert corrida.returncode == 0, corrida.stdout[-6000:] + corrida.stderr[-2000:]
