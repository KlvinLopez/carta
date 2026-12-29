"""El aviso del personal con los datos de un restaurante, o sin los que no escribió (Spec 011).

`aviso-del-personal.md` trae dos partes: el corto, que va en la pantalla del PIN, y el completo. El
domicilio y el correo del restaurante son opcionales: cuando falta uno, la oración que lo lleva (en
el corto, el párrafo) se cambia entera por la suya de `frases-de-las-pantallas.md`. Aquí no se
escribe ninguna frase. No importa FastAPI: lo usan la página `/privacidad/personal` y `/op`.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass

from app.core.markdown_legal import Elemento, ErrorTexto, un_renglon
from app.core.textos_legales import (
    FRASES,
    FRASES_DE_LAS_PANTALLAS,
    Documento,
    Publicacion,
    armar,
    secciones_de_frases,
)

TEXTO = "aviso-del-personal"
CORTO = "## Aviso corto"
COMPLETO = "## Aviso completo"
DOMICILIO = "DOMICILIO DEL RESTAURANTE"
CORREO = "CORREO DEL RESTAURANTE"
# El final de una oración: ningún marcador lleva un punto.
_FIN_DE_ORACION = re.compile(r"(?<=\.) ")


@dataclass(frozen=True)
class Restaurante:
    """Lo que el aviso dice de un restaurante. En blanco es lo mismo que sin escribir."""

    nombre: str
    domicilio: str | None = None
    correo: str | None = None


def _partes(documento: Documento) -> tuple[str, str, str]:
    """Lo de antes del corto (título y versión), el corto y el completo, sin sus dos títulos."""
    inicio, hay_corto, resto = documento.markdown.partition(f"\n{CORTO}\n")
    if not hay_corto:
        raise ErrorTexto(f"{TEXTO}: falta el título «{CORTO}»")
    corto, hay_completo, completo = resto.partition(f"\n{COMPLETO}\n")
    if not hay_completo:
        raise ErrorTexto(f"{TEXTO}: falta el título «{COMPLETO}», después de «{CORTO}»")
    return inicio, corto, completo


def _frase(publicacion: Publicacion, clave: str) -> str:
    """Una de `FRASES` sin leer: entra en el lugar de otra dentro del texto."""
    titulo = FRASES[clave]
    escrita = secciones_de_frases(publicacion.documentos[FRASES_DE_LAS_PANTALLAS].markdown)
    if not escrita.get(titulo):
        raise ErrorTexto(f"{FRASES_DE_LAS_PANTALLAS}: falta el título «{titulo}»")
    return escrita[titulo]


def _sin(markdown: str, marcador: str, frase: str, *, parrafo: bool = False) -> str:
    """Pone `frase` en lugar de la oración (o del párrafo) que lleva `marcador`."""

    def cambiar(linea: str) -> str:
        if f"[{marcador}]" not in linea:
            return linea
        if parrafo:
            return frase
        oraciones = _FIN_DE_ORACION.split(linea)
        return " ".join(frase if f"[{marcador}]" in o else o for o in oraciones)

    return "\n".join(cambiar(linea) for linea in markdown.splitlines())


def _datos(restaurante: Restaurante) -> dict[str, str]:
    escritos = {
        "NOMBRE DEL RESTAURANTE": restaurante.nombre,
        DOMICILIO: restaurante.domicilio,
        CORREO: restaurante.correo,
    }
    limpios = {marcador: un_renglon(valor or "") for marcador, valor in escritos.items()}
    return {marcador: valor for marcador, valor in limpios.items() if valor}


def _armar(
    documento: Documento, markdown: str, datos: Mapping[str, str], suyos: Mapping[str, str]
) -> tuple[Elemento, ...]:
    parte = Documento(documento.texto, documento.version, documento.desde, markdown)
    return armar(parte, {**datos, **suyos})


def corto(publicacion: Publicacion, restaurante: Restaurante) -> tuple[Elemento, ...]:
    """El de la pantalla del PIN, sin el título «Aviso corto»."""
    documento = publicacion.documentos[TEXTO]
    _, markdown, _ = _partes(documento)
    suyos = _datos(restaurante)
    if DOMICILIO not in suyos:
        frase = _frase(publicacion, "personal_corto_sin_domicilio")
        markdown = _sin(markdown, DOMICILIO, frase, parrafo=True)
    return _armar(documento, markdown, publicacion.datos, suyos)


def completo(
    publicacion: Publicacion,
    restaurante: Restaurante,
    *,
    documento: Documento | None = None,
    datos: Mapping[str, str] | None = None,
) -> tuple[Elemento, ...]:
    """El que se lee entero, con su título y su versión y sin la parte del corto. `documento` y
    `datos` (los de quien opera Carta) son para una versión que no es la vigente."""
    documento = documento or publicacion.documentos[TEXTO]
    inicio, _, markdown = _partes(documento)
    suyos = _datos(restaurante)
    if DOMICILIO not in suyos:
        markdown = _sin(markdown, DOMICILIO, _frase(publicacion, "personal_sin_domicilio"))
    if CORREO not in suyos:
        markdown = _sin(markdown, CORREO, _frase(publicacion, "personal_sin_correo"))
    return _armar(
        documento,
        f"{inicio}\n{COMPLETO}\n{markdown}",
        publicacion.datos if datos is None else datos,
        suyos,
    )


def comprobar(publicacion: Publicacion) -> None:
    """Arma los dos con todo escrito y sin lo que un restaurante puede no haber escrito."""
    for domicilio in ("-", None):
        for correo in ("-", None):
            restaurante = Restaurante("-", domicilio, correo)
            corto(publicacion, restaurante)
            completo(publicacion, restaurante)
