"""Los tres datos de quien opera Carta (ADR-027 §3): nombre, domicilio y lugar.

Son de una persona de verdad y viven sólo en variables selladas. Este módulo es el único que los
saca de `Settings`: dice si valen, los entrega para llenar los textos y **los tacha** de todo lo que
se escribe en el registro y en Sentry. Ninguna función de aquí pone un valor en un error.
"""

from __future__ import annotations

import json
import re
import unicodedata
from functools import lru_cache

from app.core.config import Settings, settings
from app.core.markdown_legal import un_renglon

# El marcador del texto → la variable que lo llena.
VARIABLES_DE_LOS_DATOS = {
    "NOMBRE DEL RESPONSABLE": "LEGAL_NOMBRE",
    "DOMICILIO": "LEGAL_DOMICILIO",
    "CIUDAD Y ESTADO": "LEGAL_LUGAR",
}
INTERRUPTOR = "LEGAL_PUBLICAR"
ENCENDIDO = "si"
# [supuesto] Un nombre o un domicilio completos caben de sobra; más es un pegado por error.
LARGO_MAXIMO = 300
# [supuesto] Menos no es un nombre, un domicilio ni una ciudad con su estado. No menos que lo que se
# tacha: así todo dato que se publica también se tacha.
LARGO_MINIMO = 5
# Lo que no puede traer un dato: un hueco sin llenar, con la forma que tenga.
_SIN_LLENAR = re.compile(r"\[[^\[\]]*\]|<[^<>]*>|\{[^{}]*\}")
# Lo más corto que se tacha: menos taparía medio registro.
_MINIMO_A_TACHAR = 4
TACHADO = "<dato>"


def encendido(ajustes: Settings) -> bool:
    return (ajustes.LEGAL_PUBLICAR or "").strip() == ENCENDIDO


def _crudo(ajustes: Settings, variable: str) -> str:
    valor = getattr(ajustes, variable)
    return valor.get_secret_value() if valor is not None else ""


def datos_de_carta(ajustes: Settings) -> tuple[dict[str, str], list[str], list[str]]:
    """`(datos por marcador, variables que faltan, variables que no valen)`, sin un solo valor en
    las dos listas. El dato queda en un solo renglón."""
    datos: dict[str, str] = {}
    faltan: list[str] = []
    no_valen: list[str] = []
    for marcador, variable in VARIABLES_DE_LOS_DATOS.items():
        valor = un_renglon(_crudo(ajustes, variable))
        if not valor:
            faltan.append(variable)
        elif (
            not LARGO_MINIMO <= len(valor) <= LARGO_MAXIMO
            or _SIN_LLENAR.search(valor)
            or any(unicodedata.category(c) == "Cs" for c in valor)  # no se puede escribir en UTF-8
        ):
            no_valen.append(variable)
        else:
            datos[marcador] = valor
    return datos, faltan, no_valen


@lru_cache(maxsize=4)
def _formas(valores: tuple[str, ...]) -> tuple[str, ...]:
    """Cada manera en que un valor puede aparecer escrito: tal cual, en un renglón, por líneas, como
    lo cita `repr` y como lo escapa JSON. De la más larga a la más corta."""
    formas: set[str] = set()
    for valor in valores:
        partes = {valor, valor.strip(), un_renglon(valor), *valor.splitlines()}
        for parte in (p.strip() for p in partes):
            if len(parte) >= _MINIMO_A_TACHAR:
                formas.add(parte)
                formas.add(repr(parte)[1:-1])
                formas.add(json.dumps(parte, ensure_ascii=False)[1:-1])
                formas.add(json.dumps(parte)[1:-1])
    return tuple(sorted(formas, key=len, reverse=True))


def tachar_datos(texto: str) -> str:
    """El texto sin ninguno de los tres datos. Se aplica a cada línea del registro y a cada mensaje
    que sale a Sentry, **antes** de cortarlo."""
    valores = tuple(
        crudo
        for variable in VARIABLES_DE_LOS_DATOS.values()
        if (crudo := _crudo(settings, variable))
    )
    if not valores:
        return texto
    for forma in _formas(valores):
        if forma in texto:
            texto = texto.replace(forma, TACHADO)
    return texto
