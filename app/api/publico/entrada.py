"""Entrada de la mesa del lado del comensal (T-3.10): la espera de una solicitud
(`GET /p/solicitud`, F3-4) y «salir de la mesa» (`POST /p/mesa/salir`, AC-34.4). La lógica vive
en `app.services.entrada`; aquí sólo cookies y cabeceras.
"""

from __future__ import annotations

import hashlib

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico.sesion import SIN_CACHE, respuesta_de_solicitud
from app.api.publico.tope import RutaComensal
from app.core.seguridad import (
    Invitado,
    emitir_token_invitado,
    invitado_actual,
    pase_de_solicitud,
    poner_cookie_invitado,
)
from app.db import get_db_session
from app.schemas.ciclo import SolicitudEstado
from app.schemas.comun import errores
from app.services import entrada as servicio
from app.services import sesion as servicio_sesion

router = APIRouter(route_class=RutaComensal)


@router.get(
    "/solicitud",
    response_model=SolicitudEstado,
    responses={
        304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."},
        **errores(404),
    },
)
async def estado_de_solicitud(
    request: Request, sesion: AsyncSession = Depends(get_db_session)
) -> Response:
    """Estado de mi solicitud de entrada (cookie `carta_solicitud`), con `ETag`: pendiente,
    aprobada, rechazada o vencida. **Aprobada, emite la cookie de invitado**: la persona ya es
    miembro y entra sin volver a escanear (F3-4). 404 `SOLICITUD_NO_ENCONTRADA` sin cookie
    válida o con la de otra solicitud. La pantalla de espera pregunta cada 5 s sólo mientras se
    ve (ADR-018, punto 10)."""
    estado = await servicio.estado_de_solicitud(sesion, pase_de_solicitud(request))
    cuerpo = respuesta_de_solicitud(estado).model_dump_json()
    etag = f'"{hashlib.sha256(cuerpo.encode()).hexdigest()[:32]}"'
    cabeceras = {"ETag": etag, "Cache-Control": SIN_CACHE}
    invitado = estado.invitado
    if servicio_sesion.coincide_etag(request.headers.get("if-none-match"), etag):
        respuesta = Response(status_code=304, headers=cabeceras)
    else:
        respuesta = Response(content=cuerpo, media_type="application/json", headers=cabeceras)
    if invitado is not None:  # también en el 304: la cookie pudo perderse con el 200 anterior
        poner_cookie_invitado(respuesta, emitir_token_invitado(invitado))
    return respuesta


@router.post("/mesa/salir", status_code=204, responses=errores(401, 409, 410))
async def salir_de_la_mesa(
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Salir de la mesa (AC-34.4): sin cargos validados sin pagar ni platillos suyos en una
    comanda que el personal aún no sirve, el comensal suelta su lugar y puede escanear otra
    mesa. 409 `CARGOS_SIN_PAGAR` (`detalles.restaurante.nombre`: «habla con La Ceiba») si los
    tiene; 410 si la mesa ya se cerró. Repetirlo no cambia nada."""
    await servicio.salir(sesion, invitado)
    return Response(status_code=204, headers={"Cache-Control": SIN_CACHE})
