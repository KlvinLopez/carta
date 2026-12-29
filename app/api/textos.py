"""La respuesta de `GET /p/textos` y `GET /admin/textos` (ADR-027 §4, T-4.112).

Sin cookie, sin token y sin base: sale de `app.core.textos_legales`, que lee los archivos una vez
por proceso. El cuerpo se arma una vez por estado de publicación y se sirve con `ETag`.
"""

from __future__ import annotations

import hashlib
from functools import lru_cache
from typing import Any, Literal

from fastapi import Request, Response
from pydantic import BaseModel

from app.core import textos_legales
from app.core.config import settings
from app.core.textos_legales import Publicacion, un_parrafo
from app.schemas.textos import (
    AvisoCorto,
    BloqueTitulo,
    TextosComensal,
    TextosDueno,
    bloques_de,
    trozos_de,
)
from app.services.sesion import coincide_etag

# [supuesto] Cuánto puede guardarse: un cambio de versión o de interruptor tarda eso en verse.
CACHE = "public, max-age=300"
SIN_CAMBIOS: dict[int | str, dict[str, Any]] = {
    304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."}
}
Audiencia = Literal["comensal", "dueno"]


def _aviso(publicacion: Publicacion, nombre: str) -> AvisoCorto:
    bloques = bloques_de(publicacion.texto(nombre))
    # El título del archivo («Aviso corto para quien come») es de quien lo edita, no de quien lo lee.
    if bloques and isinstance(bloques[0], BloqueTitulo) and bloques[0].nivel == 1:
        del bloques[0]
    return AvisoCorto(version=publicacion.documentos[nombre].version, bloques=bloques)


def _textos(audiencia: Audiencia, publicacion: Publicacion) -> BaseModel:
    publicados = publicacion.publicados
    if audiencia == "comensal":
        return TextosComensal(
            publicados=publicados,
            en_revision=publicacion.en_revision,
            aviso=_aviso(publicacion, "aviso-corto-comensal") if publicados else None,
            al_unirse=trozos_de(un_parrafo(publicacion.frase("al_unirse"))) if publicados else None,
            bajo_la_nota=(
                trozos_de(un_parrafo(publicacion.frase("bajo_la_nota"))) if publicados else None
            ),
        )
    return TextosDueno(
        publicados=publicados,
        en_revision=publicacion.en_revision,
        aviso=_aviso(publicacion, "aviso-del-dueno") if publicados else None,
        acepto_al_crear=(
            trozos_de(un_parrafo(publicacion.frase("acepto_al_crear"))) if publicados else None
        ),
        version_terminos=publicacion.documentos["terminos"].version if publicados else None,
    )


@lru_cache(maxsize=8)
def _cuerpo(audiencia: Audiencia, publicacion: Publicacion) -> tuple[bytes, str]:
    cuerpo = _textos(audiencia, publicacion).model_dump_json().encode("utf-8")
    return cuerpo, f'"{hashlib.sha256(cuerpo).hexdigest()[:32]}"'


def responder(request: Request, audiencia: Audiencia) -> Response:
    cuerpo, etag = _cuerpo(audiencia, textos_legales.publicacion(settings))
    cabeceras = {"ETag": etag, "Cache-Control": CACHE}
    if coincide_etag(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=cabeceras)
    return Response(content=cuerpo, media_type="application/json", headers=cabeceras)
