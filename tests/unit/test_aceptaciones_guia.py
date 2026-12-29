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


def test_el_correo_de_una_falla_dice_lo_que_la_ley_pide() -> None:
    """Reglamento de la ley de datos, art. 65: cinco cosas, como mínimo. Y la guía manda a los dos correos."""
    correos = (RAIZ / "docs" / "legal" / "correos-a-los-duenos.md").read_text("utf-8")
    assert GUIA.count("(../legal/correos-a-los-duenos.md)") == 2
    servicio, falla = correos.split("\n## 1. ", 1)[1].split("\n## 2. ", 1)
    assert "30 días antes o más" in servicio and "\nAsunto: " in servicio
    correo = falla.split("\nAsunto: ", 1)[1].split("\n### ", 1)[0]
    partes = [p.rstrip(".:") for p in re.findall(r"^\*\*(.+?)\*\*", correo, re.M)]
    assert partes == [
        "Qué pasó",
        "Qué datos y de quién",
        "Qué hicimos",
        "Qué puedes hacer tú",
        "Dónde preguntar",
    ]
    assert "a más tardar en 72 horas" in falla


def test_nadie_ve_el_correo_de_otro_y_se_les_escribe_tambien_a_los_cerrados() -> None:
    assert "**Escribe uno por uno, o a todos en copia oculta (CCO).**" in GUIA
    assert "**con los restaurantes cerrados también**" in GUIA


def test_un_correo_del_boton_no_dispensa_de_buscar_el_de_cada_dueno() -> None:
    (que_pasa,) = re.findall(r"^\| `Correo comprobado con el botón.*?` \| (.+) \|$", GUIA, re.M)
    assert "**y además** a cada dueño" in que_pasa and "Firebase" in que_pasa
    assert (
        "«Su correo se busca en Firebase»" in GUIA and "Su correo se busca en Firebase: " in GUION
    )


@pytest.mark.ac("AC-49.21")
def test_no_se_borra_la_base_de_antes_sin_guardar_quien_acepto() -> None:
    """Una base recuperada de una copia no trae lo que se aceptó después, y no se le puede pasar."""
    recuperar = (RAIZ / "deploy" / "README.md").read_text("utf-8")
    borrar = recuperar.split("\n**Cuándo borrar la base de antes.**", 1)[1].split("\n---\n", 1)[0]
    pasos = re.findall(r"^\d\. \*\*(.+?)\*\*", borrar, re.M)
    assert [p.split()[0].strip(",:") for p in pasos[:4]] == [
        "Guarda",
        "Apágala",
        "Espera",
        "Bórrala",
    ]
    assert "[05 §12](../docs/plan/05_Operacion.md)" in borrar.split("\n2. ", 1)[0]
    assert (
        "| Aceptó los términos | No consta | Nada ese día: su panel se los vuelve a pedir |"
        in recuperar
    )

    titulo = "\n### Antes de borrar la base de antes: guarda quién aceptó los términos\n"
    guarda = GUIA.split(titulo, 1)[1]
    assert "[`aceptaciones.sql`](../../deploy/recuperacion/aceptaciones.sql)" in guarda
    assert "carpeta «Avisos»" in guarda and "10 años" in guarda and "**[ensayo]**" in guarda
    # La misma orden de §8.12, sólo que con otro archivo y sin la hora.
    (orden,) = re.findall(r"^ +(docker run .+)$", guarda, re.M)
    (la_de_siempre,) = re.findall(r"^ +(docker run .+que_se_perdio\.sql)$", recuperar, re.M)
    antes, psql = la_de_siempre.split(" -v corte=", 1)[0], " -At -f aceptaciones.sql"
    assert orden == antes + psql
    assert "**Salga lo que salga, cierra la puerta**" in guarda and "**Public Access**" in guarda
    # En la base nueva la consulta también contesta, sin lo que se perdió, y a los días ya trae otras: no
    # basta con que la última sea posterior a la copia. Recién restaurada da el error de una base vieja.
    assert "¿Es de después de que encendiste la base nueva? Estás en la nueva" in guarda
    assert "**lee otra vez el nombre de la tarjeta: la nueva da este mismo error**" in guarda
    # Quien corre la lista con Carta ya encendida sobre la base nueva no la apaga.
    assert "**si ya la encendiste sobre la base nueva, no la apagues**" in recuperar
