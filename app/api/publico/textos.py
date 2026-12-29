"""`GET /p/textos` (T-4.112, ADR-027 §4): el aviso corto y las frases de quien come.

Público y sin cookie: el teléfono lo pide después de pintar el menú. Cuenta en los límites de `/p`
como cualquier lectura. Sin publicar responde 200 con `publicados: false`.
"""

from __future__ import annotations

from fastapi import APIRouter, Request, Response

from app.api import textos
from app.api.publico.tope import RutaComensal
from app.schemas.textos import TextosComensal

router = APIRouter(route_class=RutaComensal)


@router.get("/textos", response_model=TextosComensal, responses=textos.SIN_CAMBIOS)
async def textos_del_comensal(request: Request) -> Response:
    """El aviso corto para quien come, lo que va junto al botón para unirse y bajo la nota."""
    return textos.responder(request, "comensal")
