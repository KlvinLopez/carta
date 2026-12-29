"""`GET /admin/textos` (T-4.112, ADR-027 §4): el aviso corto del dueño y lo que acepta al crear.

**Sin token**: el panel lo enseña en la pantalla de entrar, antes de que haya sesión, y el borde no
deja pasar `/api/v1/p/` en la dirección del panel (ADR-023). No lee nada de la petición.
"""

from __future__ import annotations

from fastapi import APIRouter, Request, Response

from app.api import textos
from app.schemas.comun import errores
from app.schemas.textos import TextosDueno

router_sin_sesion = APIRouter(tags=["operador"], responses=errores(429))


@router_sin_sesion.get("/textos", response_model=TextosDueno, responses=textos.SIN_CAMBIOS)
async def textos_del_dueno(request: Request) -> Response:
    """El aviso corto del dueño, la frase de «Acepto y sigo» y la versión de los términos."""
    return textos.responder(request, "dueno")
