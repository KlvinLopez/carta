"""El aviso de privacidad del personal con los datos de su restaurante (T-4.115, AC-49.13 a
AC-49.15). El texto es `docs/legal/aviso-del-personal.md`: su primera sección `##` es el aviso corto
y el resto, el completo. Sin domicilio o sin correo, la oración que lo pide se cambia por la frase
de `frases-de-las-pantallas.md` que le toca: aquí no se escribe ninguna frase legal.

Armarlo nunca detiene a nadie: si falla, quien lo pidió sigue sin él y queda una línea en el
registro.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Literal
from uuid import UUID

from app.core import textos_legales
from app.core.config import Settings
from app.core.markdown_legal import Elemento, ErrorTexto, Titulo, un_renglon
from app.schemas.textos import BloqueTexto, bloques_de

log = logging.getLogger(__name__)

TEXTO = "aviso-del-personal"
Falta = Literal["domicilio", "correo"]

_DATO_DE_CADA_FALTA: Mapping[Falta, str] = {
    "domicilio": "DOMICILIO DEL RESTAURANTE",
    "correo": "CORREO DEL RESTAURANTE",
}
# La frase que sustituye a la oración que pide ese dato, en el aviso corto y en el completo. Un
# hueco sin frase (una versión futura que lo mencione en otro sitio) es un `ErrorTexto` al armar.
_FRASE_DEL_CORTO: Mapping[Falta, str] = {"domicilio": "personal_corto_sin_domicilio"}
_FRASE_DEL_COMPLETO: Mapping[Falta, str] = {
    "domicilio": "personal_sin_domicilio",
    "correo": "personal_sin_correo",
}
_FIN_DE_ORACION = re.compile(r"(?<=\.) ")


@dataclass(frozen=True)
class AvisoDelPersonal:
    version: int
    en_revision: bool
    corto: list[BloqueTexto]
    completo: list[BloqueTexto]


def datos_que_faltan(direccion: str | None, correo: str | None) -> tuple[Falta, ...]:
    """Lo que el dueño no ha escrito. Sólo espacios, comas o saltos es no haberlo escrito."""
    escritos: Mapping[Falta, str | None] = {"domicilio": direccion, "correo": correo}
    return tuple(que for que, valor in escritos.items() if not un_renglon(valor or ""))


def _sin_el_dato(linea: str, marcador: str, frase: str) -> str:
    """La oración con el hueco se cambia por la frase; una que la frase ya dice no se repite."""
    hueco = f"[{marcador}]"
    if hueco not in linea:
        return linea
    salida: list[str] = []
    puesta = False
    for oracion in _FIN_DE_ORACION.split(linea):
        if hueco in oracion:
            if not puesta:
                salida.append(frase)
                puesta = True
        elif not (puesta and oracion in frase):
            salida.append(oracion)
    return " ".join(salida)


def _con_sus_frases(markdown: str, faltan: tuple[Falta, ...], frases: Mapping[str, str]) -> str:
    """El escrito con las oraciones de lo que falta ya cambiadas, cada sección con las suyas."""
    secciones = 0
    lineas = []
    for linea in markdown.splitlines():
        secciones += linea.startswith("## ")
        cuales = _FRASE_DEL_CORTO if secciones < 2 else _FRASE_DEL_COMPLETO
        for que in faltan:
            if clave := cuales.get(que):
                frase = frases.get(textos_legales.FRASES[clave])
                if not frase:
                    raise ErrorTexto(f"falta la frase «{textos_legales.FRASES[clave]}»")
                linea = _sin_el_dato(linea, _DATO_DE_CADA_FALTA[que], frase)
        lineas.append(linea)
    return "\n".join(lineas)


def _partes(
    elementos: tuple[Elemento, ...],
) -> tuple[tuple[Elemento, ...], tuple[Elemento, ...]]:
    """El corto (lo que hay bajo el primer `##`) y el completo (el título, la versión y lo demás)."""
    cortes = [i for i, e in enumerate(elementos) if isinstance(e, Titulo) and e.nivel == 2]
    if len(cortes) != 2:
        raise ErrorTexto(f"{TEXTO}: se esperaban dos secciones, el aviso corto y el completo")
    primero, segundo = cortes
    return elementos[primero + 1 : segundo], elementos[:primero] + elementos[segundo:]


def armar_aviso(
    publicacion: textos_legales.Publicacion,
    *,
    nombre: str,
    direccion: str | None,
    correo: str | None,
) -> AvisoDelPersonal:
    """Con los textos publicados. Lanza `ErrorTexto` si el texto no se puede leer entero."""
    documento = publicacion.documentos[TEXTO]
    frases = textos_legales.secciones_de_frases(
        publicacion.documentos[textos_legales.FRASES_DE_LAS_PANTALLAS].markdown
    )
    faltan = datos_que_faltan(direccion, correo)
    del_restaurante = {
        "NOMBRE DEL RESTAURANTE": un_renglon(nombre),
        "DOMICILIO DEL RESTAURANTE": un_renglon(direccion or ""),
        "CORREO DEL RESTAURANTE": un_renglon(correo or ""),
    }
    elementos = textos_legales.armar(
        replace(documento, markdown=_con_sus_frases(documento.markdown, faltan, frases)),
        {**publicacion.datos, **del_restaurante},
    )
    corto, completo = _partes(elementos)
    return AvisoDelPersonal(
        documento.version, documento.en_revision, bloques_de(corto), bloques_de(completo)
    )


def aviso_del_personal(
    ajustes: Settings,
    *,
    restaurante_id: UUID,
    nombre: str,
    direccion: str | None,
    correo: str | None,
) -> AvisoDelPersonal | None:
    """El aviso de ese restaurante, o `None` si los textos no se publican o no se pudo armar."""
    publicacion = textos_legales.publicacion(ajustes)
    if not publicacion.publicados:
        return None
    try:
        return armar_aviso(publicacion, nombre=nombre, direccion=direccion, correo=correo)
    except Exception as error:
        # Nunca el mensaje de un error ajeno: podría llevar los datos de una persona. El de
        # `ErrorTexto` sólo lleva nombres de archivo y de marcador.
        detalle = f": {error}" if isinstance(error, ErrorTexto) else ""
        log.error(
            "aviso del personal: no se pudo armar (%s%s) para el restaurante %s",
            type(error).__name__,
            detalle,
            restaurante_id,
        )
        return None
