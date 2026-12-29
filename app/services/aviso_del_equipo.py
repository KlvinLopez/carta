"""El aviso del personal para las rutas (T-4.115, AC-49.13 a AC-49.15). El texto, con los datos del
restaurante o sin los que falten, lo arma `app/core/aviso_del_personal.py`; aquí se pone en bloques
y se cuida que armarlo nunca detenga a nadie: si falla, quien lo pidió sigue sin él y queda una
línea en el registro.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.core import aviso_del_personal, textos_legales
from app.core.config import Settings
from app.core.markdown_legal import ErrorTexto, un_renglon
from app.schemas.textos import BloqueTexto, bloques_de

log = logging.getLogger(__name__)

Falta = Literal["domicilio", "correo"]


@dataclass(frozen=True)
class AvisoDelEquipo:
    version: int
    en_revision: bool
    corto: list[BloqueTexto]
    completo: list[BloqueTexto]


def datos_que_faltan(direccion: str | None, correo: str | None) -> tuple[Falta, ...]:
    """Lo que el dueño no ha escrito. Sólo espacios, comas o saltos es no haberlo escrito."""
    escritos: Mapping[Falta, str | None] = {"domicilio": direccion, "correo": correo}
    return tuple(que for que, valor in escritos.items() if not un_renglon(valor or ""))


def armar_aviso(
    publicacion: textos_legales.Publicacion,
    *,
    nombre: str,
    direccion: str | None,
    correo: str | None,
) -> AvisoDelEquipo:
    """Con los textos publicados. Lanza `ErrorTexto` si el texto no se puede leer entero."""
    documento = publicacion.documentos[aviso_del_personal.TEXTO]
    suyo = aviso_del_personal.Restaurante(nombre, direccion, correo)
    return AvisoDelEquipo(
        documento.version,
        documento.en_revision,
        bloques_de(aviso_del_personal.corto(publicacion, suyo)),
        bloques_de(aviso_del_personal.completo(publicacion, suyo)),
    )


def aviso_del_restaurante(
    ajustes: Settings,
    *,
    restaurante_id: UUID,
    nombre: str,
    direccion: str | None,
    correo: str | None,
) -> AvisoDelEquipo | None:
    """El aviso de ese restaurante, o `None` si los textos no se publican o no se pudo armar."""
    try:
        publicacion = textos_legales.publicacion(ajustes)
        if not publicacion.publicados:
            return None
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
