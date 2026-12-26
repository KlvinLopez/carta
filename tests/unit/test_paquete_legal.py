"""El paquete legal en Word (`scripts/paquete_legal.py`, T-4.101): dice lo mismo que los `.md`, llena
los marcadores y nunca deja un dato dentro del repositorio, que es público."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.table import Table
from docx.text.paragraph import Paragraph

from scripts import paquete_legal
from scripts.paquete_legal import (
    MARCADOR,
    PAQUETE,
    RAIZ,
    TEXTOS,
    ErrorPaquete,
    armar,
    leer_bloques,
    visible,
)

# Los que terminan leyendo un comensal, un restaurante o su personal.
PUBLICOS = [t for t in TEXTOS if not t.archivo.startswith(("1-", "9-"))]


def renglones(ruta: Path) -> list[str]:
    """Lo que se lee en el Word, en su orden, con los enlaces y las celdas."""
    salida: list[str] = []
    for pieza in Document(str(ruta)).iter_inner_content():
        if isinstance(pieza, Paragraph):
            salida.append(pieza.text)
        elif isinstance(pieza, Table):
            salida += [c.text for fila in pieza.rows for c in fila.cells]
    return [r for r in salida if r]


def esperados(fuente: str) -> list[str]:
    textos: list[str] = []
    for bloque in leer_bloques((RAIZ / fuente).read_text(encoding="utf-8"), fuente):
        textos += [c for f in bloque.filas for c in f] if bloque.filas else [bloque.texto]
    return [visible(t) for t in textos if t]


@pytest.fixture(scope="module")
def armado(tmp_path_factory: pytest.TempPathFactory) -> Path:
    carpeta = tmp_path_factory.mktemp("paquete")
    armar(carpeta)
    return carpeta


@pytest.mark.parametrize("texto", TEXTOS, ids=lambda t: t.archivo)
def test_el_word_dice_lo_mismo_que_su_fuente(armado: Path, texto: paquete_legal.Texto) -> None:
    """Y antes, la lista de lo que le falta; sin corchetes, o «Reemplazar todo» la cambiaría."""
    dice, debe = renglones(armado / f"{texto.archivo}.docx"), esperados(texto.fuente)
    lista, cuerpo = dice[: -len(debe)], dice[-len(debe) :]
    assert cuerpo == debe
    faltan = sorted(set(MARCADOR.findall("\n".join(debe))))
    assert lista[: len(faltan) + 1] == (["Falta llenar", *faltan] if faltan else [])
    assert len(lista) == (len(faltan) + 2 if faltan else 0)


def test_el_paquete_trae_todos_los_textos_en_orden(armado: Path) -> None:
    todos = [r for t in TEXTOS for r in esperados(t.fuente)]
    assert renglones(armado / f"{PAQUETE}.docx")[-len(todos) :] == todos


def test_cada_lista_numerada_empieza_en_uno(armado: Path) -> None:
    """Los textos se citan por número: con una sola cuenta, la segunda lista seguiría a la primera."""
    documento = Document(str(armado / "6-terminos.docx"))
    listas = [
        p._p.pPr.numPr.numId.val
        for p in documento.paragraphs
        if p.style is not None and p.style.name == "List Number"
    ]
    fuente = (RAIZ / "docs/legal/terminos.md").read_text(encoding="utf-8")
    assert len(set(listas)) == len(re.findall(r"(?m)^1\. ", fuente)) > 5
    numeracion = documento.part.numbering_part.element
    for lista in set(listas):
        nueva = next(n for n in numeracion.num_lst if n.numId == lista)
        assert nueva.xpath("./w:lvlOverride/w:startOverride/@w:val") == ["1"]


def test_los_marcadores_se_llenan_y_los_demas_salen_resaltados(tmp_path: Path) -> None:
    datos = tmp_path / "datos.json"
    datos.write_text(json.dumps({"DOMICILIO": "Calle Inventada 1"}), encoding="utf-8")
    _, faltan = armar(tmp_path / "word", datos)
    documento = Document(str(tmp_path / "word" / "2-aviso-de-privacidad.docx"))
    corridas = [c for p in documento.paragraphs for c in p.runs]
    assert any("Calle Inventada 1" in c.text for c in corridas)
    resaltadas = {c.text for c in corridas if c.font.highlight_color == WD_COLOR_INDEX.YELLOW}
    assert resaltadas == {"[NOMBRE DEL RESPONSABLE]", "[FECHA DE PUBLICACIÓN]"}
    assert "DOMICILIO" not in faltan and "NOMBRE DEL RESPONSABLE" in faltan
    lista = [c.text for fila in documento.tables[0].rows for c in fila.cells]
    assert lista == ["Falta llenar", "FECHA DE PUBLICACIÓN", "NOMBRE DEL RESPONSABLE"]


def test_nada_queda_dentro_del_repositorio(tmp_path: Path) -> None:
    antes = set((RAIZ / "docs").rglob("*.docx"))
    with pytest.raises(ErrorPaquete, match="fuera del repositorio"):
        armar(RAIZ / "docs" / "legal")
    enlace = tmp_path / "atajo"
    enlace.symlink_to(RAIZ / "docs")
    with pytest.raises(ErrorPaquete, match="fuera del repositorio"):
        armar(enlace / "word")
    with pytest.raises(ErrorPaquete, match="fuera del repositorio"):
        armar(tmp_path, RAIZ / "pyproject.toml")
    assert set((RAIZ / "docs").rglob("*.docx")) == antes


@pytest.mark.parametrize(
    "datos",
    [
        '{"DOMICILO": "secreto-7"}',
        '{"DOMICILIO": ""}',
        '{"DOMICILIO": ["secreto-7"]}',
        '{"DOMICILIO": "secreto-7 | dos"}',
        '["secreto-7"]',
        "secreto-7",
    ],
)
def test_un_dato_que_no_vale_se_dice_sin_ensenarlo(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], datos: str
) -> None:
    archivo = tmp_path / "datos.json"
    archivo.write_text(datos, encoding="utf-8")
    argumentos = ["--salida", str(tmp_path / "word"), "--datos", str(archivo)]
    assert paquete_legal.main(argumentos) == 2
    dicho = capsys.readouterr()
    assert "No se armó" in dicho.err
    assert "secreto-7" not in dicho.err + dicho.out
    assert not (tmp_path / "word").exists()


@pytest.mark.parametrize(
    "markdown",
    ["  - anidada", "```", "1. uno\n3. tres", "| a | b |\n|---|---|\n| 1 |", "| a |\n| 1 |"],
)
def test_lo_que_no_sabe_escribir_lo_dice(markdown: str) -> None:
    with pytest.raises(ErrorPaquete, match=r"prueba\.md, línea \d"):
        list(leer_bloques(markdown, "prueba.md"))


@pytest.mark.parametrize("texto", PUBLICOS, ids=lambda t: t.archivo)
def test_un_texto_que_se_publica_no_lleva_notas_ni_preguntas(texto: paquete_legal.Texto) -> None:
    """T-4.101: las posturas van en la hoja. Un corchete es un marcador o un enlace, nada más."""
    fuente = (RAIZ / texto.fuente).read_text(encoding="utf-8")
    sin_enlaces = re.sub(r"\[[^\]]+\]\([^)]+\)", "", fuente)
    assert "[" not in MARCADOR.sub("", sin_enlaces)
    for nota in ("?", "abogad", "supuesto", "pendiente", "borrador", "T-4."):
        assert nota.lower() not in fuente.lower(), nota


def test_los_marcadores_estan_explicados_en_el_leeme() -> None:
    usados = {
        m for t in TEXTOS for m in MARCADOR.findall((RAIZ / t.fuente).read_text(encoding="utf-8"))
    }
    leeme = (RAIZ / "docs/legal/LEEME.md").read_text(encoding="utf-8")
    assert usados == set(re.findall(r"`\[([A-ZÁÉÍÓÚÑ ]+)\]`", leeme))
