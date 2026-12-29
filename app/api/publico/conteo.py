"""`X-Carta-Conteo`: si de esta persona se puede contar algo (AC-49.11, ADR-027 §4, T-4.114).

Lo decide el servidor con cada petición que lleva algo que contar: su llegada y los minutos que miró
el menú (`POST /p/sesion/entrar`) y su uso del menú (`POST /p/eventos`). El teléfono también se calla,
pero una pestaña con una app anterior no sabe que hay un aviso que enseñar. **Una petición nueva que
traiga algo del uso de quien come pregunta aquí.**
"""

from __future__ import annotations

import re
from typing import Annotated

from fastapi import Header

from app.core import textos_legales
from app.core.config import settings

# Sin `max_length` ni patrón a propósito: una cabecera rara no puede dejar a nadie fuera de su mesa.
ConteoDelAviso = Annotated[
    str | None,
    Header(
        alias="X-Carta-Conteo",
        description=(
            "`aviso/<n>`: la versión del aviso corto (`GET /p/textos`) que este teléfono le "
            "enseñó a la persona. Con los textos publicados y sin ella (o con otra cosa) se le "
            "contesta igual y no se guarda nada que la cuente: ni su llegada desde la red del "
            "local, ni cuánto miró el menú. Con los textos sin publicar no se mira."
        ),
    ),
]
_AVISO_ENSENADO = re.compile(r"aviso/[1-9][0-9]{0,8}")


def se_puede_contar(conteo: str | None) -> bool:
    """Vale cualquier versión: quien tenía la pantalla abierta cuando cambió vio la de antes, y la vio."""
    if not textos_legales.publicacion(settings).publicados:
        return True
    return conteo is not None and _AVISO_ENSENADO.fullmatch(conteo) is not None
