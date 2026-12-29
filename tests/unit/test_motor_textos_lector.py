"""El lector de los textos legales (ADR-027 §2, T-4.112): lo que llega a una pantalla."""

from __future__ import annotations

import re

import pytest

from app.core import textos_legales
from app.core.markdown_legal import (
    Armador,
    Enlace,
    ErrorTexto,
    Lista,
    Parrafo,
    Tabla,
    Titulo,
    a_html,
    leer_bloques,
    un_renglon,
    visible,
)
from app.core.versiones_legales import TEXTOS
from app.schemas.textos import bloques_de
from tests.textos_pruebas import ajustes

RESTAURANTE = {
    "NOMBRE DEL RESTAURANTE": "La Ceiba",
    "DOMICILIO DEL RESTAURANTE": "Avenida Dos 2",
    "CORREO DEL RESTAURANTE": "hola@ceiba.example",
}


def plano(elementos: object) -> str:
    """Todo lo que se lee, en orden."""
    partes: list[str] = []
    for bloque in bloques_de(elementos):  # type: ignore[arg-type]
        volcado = bloque.model_dump()
        grupos = (
            volcado.get("elementos")
            or [*volcado.get("encabezado", []), *[c for f in volcado.get("filas", []) for c in f]]
            or [volcado["trozos"]]
        )
        partes += ["".join(t["texto"] for t in trozos) for trozos in grupos]
    return "\n".join(partes)


def leer(markdown: str, **datos: str) -> tuple:
    return Armador({k.replace("_", " "): v for k, v in datos.items()}).leer(markdown, "prueba")


# ── Lo que un dato no puede hacer ───────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.3")
@pytest.mark.parametrize(
    "valor",
    [
        "Calle 1\n2. Piso",
        "1. Edificio Uno",
        "- Interior 4",
        "Calle [3] esquina",
        "[enlace](https://malo.example)",
        "a](https://malo.example) b",
        "**Negrita** y `código`",
        "<script>alert(1)</script> & \"comillas\" 'simples'",
        "# Título | celda | # carta.cooking/privacidad",
        "> cita",
    ],
)
def test_un_dato_sale_como_texto_y_no_cambia_la_estructura(valor: str) -> None:
    renglon = un_renglon(valor)
    elementos = leer("Vive en [DOMICILIO].", DOMICILIO=renglon)

    (parrafo,) = elementos
    assert isinstance(parrafo, Parrafo)
    (trozo,) = parrafo.trozos
    assert trozo.texto == f"Vive en {renglon}."
    assert trozo.enlace is None and not trozo.negrita


@pytest.mark.ac("AC-49.3")
def test_un_dato_al_principio_de_un_renglon_no_vuelve_lista_el_parrafo() -> None:
    (parrafo,) = leer("[DOMICILIO] es el domicilio.", DOMICILIO="2. Piso")
    assert isinstance(parrafo, Parrafo)
    assert parrafo.trozos[0].texto == "2. Piso es el domicilio."


@pytest.mark.parametrize(
    ("valor", "esperado"),
    [
        ("Calle 1\nPiso 2", "Calle 1, Piso 2"),
        ("Calle 1,\r\nPiso 2,\n", "Calle 1, Piso 2"),
        ("Calle 1\u2028Piso 2\x00\u200b", "Calle 1, Piso 2"),
        ("  Calle\t1  ", "Calle 1"),
        (" \n , \n ", ""),
    ],
)
def test_un_dato_queda_en_un_renglon(valor: str, esperado: str) -> None:
    assert un_renglon(valor) == esperado


@pytest.mark.ac("AC-49.3")
def test_el_html_escapa_todo_lo_escrito() -> None:
    salida = a_html(leer("Soy [DOMICILIO].", DOMICILIO='<b onclick="x">&'))
    assert salida == "<p>Soy &lt;b onclick=&quot;x&quot;&gt;&amp;.</p>"


# ── Lo que no llega a una pantalla ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "markdown",
    [
        "Falta [NOMBRE DEL RESPONSABLE].",
        "Falta {día del cambio}.",
        "**Falta [DOMICILIO]**.",
        "| a | b |\n|---|---|\n| [DOMICILIO] | x |",
        "- [DOMICILIO]",
    ],
)
def test_un_hueco_sin_dato_no_sale(markdown: str) -> None:
    with pytest.raises(ErrorTexto, match="falta"):
        leer(markdown)


@pytest.mark.parametrize(
    "markdown",
    [
        "Un [corchete] suelto.",
        "Un *asterisco suelto.",
        "Con _énfasis_ de guion bajo.",
        "Con ~~tachado~~.",
        "Una ![imagen](x.png).",
        "Un <br> de HTML.",
        "Un enlace a [la hoja](hoja-para-revisar.md).",
        "Un enlace a [otra cosa](javascript:alert(1)).",
        "Un enlace a [otra cosa](http://sin-s.example).",
        "Ve a carta.cooking/no-existe.",
        "Una llave { suelta.",
        "    ```\ncódigo\n```",
        "1. uno\n3. tres",
    ],
)
def test_lo_que_el_lector_no_conoce_lo_dice(markdown: str) -> None:
    with pytest.raises(ErrorTexto, match="prueba"):
        leer(markdown)


@pytest.mark.ac("AC-49.3")
def test_un_nombre_con_guion_bajo_dentro_no_es_enfasis() -> None:
    (parrafo,) = leer("La cookie carta_invitado y la línea {x}.".replace(" y la línea {x}", ""))
    assert parrafo.trozos[0].texto == "La cookie carta_invitado."


@pytest.mark.ac("AC-49.3")
def test_los_enlaces_a_un_texto_van_a_su_pagina_y_el_sitio_escrito_tambien() -> None:
    (parrafo,) = leer(
        "Lee [el aviso](aviso-de-privacidad.md), [los términos](terminos.md), "
        "[la ley](https://ley.example/x), carta.cooking/privacidad/personal y "
        "escribe a hola@carta.cooking."
    )
    enlaces = {t.texto: t.enlace for t in parrafo.trozos if t.enlace}
    assert enlaces == {
        "el aviso": "/privacidad",
        "los términos": "/terminos#restaurantes",
        "la ley": "https://ley.example/x",
        "carta.cooking/privacidad/personal": "/privacidad/personal",
    }
    assert plano((parrafo,)).endswith("escribe a hola@carta.cooking.")


def test_una_llave_puede_llenarse_con_un_enlace() -> None:
    (parrafo,) = Armador(
        {}, {"página": Enlace("aquí", "/terminos/comensal/2"), "día": "lunes"}
    ).leer("El {día} está {página}.", "prueba")
    assert [(t.texto, t.enlace) for t in parrafo.trozos] == [
        ("El lunes está ", None),
        ("aquí", "/terminos/comensal/2"),
        (".", None),
    ]


def test_las_listas_y_las_tablas_se_agrupan() -> None:
    elementos = leer(
        "## T\n\n- a\n- b\n\n1. uno\n2. dos\n\n1. otra\n\n| x | y |\n|---|---|\n| 1 | 2 |"
    )
    assert [type(e) for e in elementos] == [Titulo, Lista, Lista, Lista, Tabla]
    assert [len(e.elementos) for e in elementos[1:4]] == [2, 2, 1]
    assert [e.ordenada for e in elementos[1:4]] == [False, True, True]


# ── Los textos de verdad ────────────────────────────────────────────────────────────────────────


def _llanos(markdown: str, nombre: str, datos: dict[str, str]) -> str:
    """Lo que se lee del escrito, con los datos puestos a mano."""
    lineas = []
    for bloque in leer_bloques(markdown, nombre):
        for texto in [c for f in bloque.filas for c in f] or [bloque.texto]:
            llano = visible(texto)
            for marcador, valor in datos.items():
                llano = llano.replace(f"[{marcador}]", valor)
            lineas.append(llano)
    return "\n".join(lineas)


@pytest.mark.ac("AC-49.3")
@pytest.mark.parametrize(
    "texto", [t for t in TEXTOS if t != textos_legales.FRASES_DE_LAS_PANTALLAS]
)
def test_cada_texto_llega_palabra_por_palabra_con_sus_datos(texto: str) -> None:
    los_ajustes = ajustes()
    publicacion = textos_legales.publicacion(los_ajustes)
    assert publicacion.publicados, publicacion.motivos
    documento = publicacion.documentos[texto]

    leido = plano(publicacion.texto(texto, RESTAURANTE))

    datos = {**publicacion.datos, **RESTAURANTE, "FECHA DE PUBLICACIÓN": "sin fecha"}
    assert leido == _llanos(documento.markdown, texto, datos)
    assert not re.search(r"\[[A-ZÁÉÍÓÚÑ ]+\]|\{|\*\*|\]\(", leido)


@pytest.mark.ac("AC-49.3")
def test_las_frases_del_archivo_son_las_del_catalogo_y_todas_se_leen() -> None:
    markdown = (textos_legales.RAIZ_LEGAL / "frases-de-las-pantallas.md").read_text("utf-8")
    secciones = textos_legales.secciones_de_frases(markdown)
    assert set(secciones) == set(textos_legales.FRASES.values())
    assert len(textos_legales.FRASES) == len(set(textos_legales.FRASES.values()))
    documento = textos_legales.Documento("frases-de-las-pantallas", 1, None, markdown)
    textos_legales.comprobar_texto(documento, {"NOMBRE DEL RESPONSABLE": "-", "DOMICILIO": "-"})


@pytest.mark.ac("AC-49.3")
def test_ninguna_pantalla_ni_el_servidor_escriben_un_texto_legal_por_su_cuenta() -> None:
    """Spec 011 §2: si alguien copia una frase legal dentro del código, esta prueba la nombra."""
    frases: set[str] = set()
    for archivo in TEXTOS:
        markdown = (textos_legales.RAIZ_LEGAL / f"{archivo}.md").read_text("utf-8")
        for bloque in leer_bloques(markdown, archivo):
            if bloque.tipo == "titulo":  # los de las frases son su nombre en el catálogo
                continue
            for texto in [c for f in bloque.filas for c in f] or [bloque.texto]:
                for oracion in re.split(
                    r"(?<=[.:;])\s+|\[[A-ZÁÉÍÓÚÑ ]+\]|\{[^}]*\}", visible(texto)
                ):
                    if len(oracion) >= 45:
                        frases.add(oracion)
    assert len(frases) > 100  # la lista no puede quedarse vacía
    raiz = textos_legales.RAIZ_LEGAL.parents[1]
    codigo = [
        *raiz.glob("app/**/*.py"),
        *raiz.glob("frontend/src/**/*.ts*"),
        *raiz.glob("frontend/*.html"),
    ]
    assert len(codigo) > 200
    copiadas = [
        (archivo.relative_to(raiz).as_posix(), frase)
        for archivo in codigo
        for contenido in [" ".join(archivo.read_text("utf-8").split())]
        for frase in frases
        if " ".join(frase.split()) in contenido
    ]
    assert not copiadas
