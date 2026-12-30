"""Entrada de la mesa del lado del comensal: «salir de la mesa» (`POST /p/mesa/salir`, AC-34.4,
T-3.10). La espera de una solicitud (`GET /p/solicitud`) la retiró T-4.26 con las solicitudes
(Spec 004, A14). La lógica vive en `app.services.entrada`; aquí sólo cabeceras.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico.sesion import SIN_CACHE
from app.api.publico.tope import RutaComensal
from app.core.seguridad import Invitado, invitado_de_la_mesa
from app.db import get_db_session
from app.schemas.comun import errores
from app.services import entrada as servicio

router = APIRouter(route_class=RutaComensal)


@router.post("/mesa/salir", status_code=204, responses=errores(401, 409, 410))
async def salir_de_la_mesa(
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Salir de la mesa (AC-34.4): sin cargos validados sin pagar ni platillos suyos en una
    comanda que el personal aún no sirve, el comensal suelta su lugar y puede escanear otra
    mesa. 409 `CARGOS_SIN_PAGAR` (`detalles.restaurante.nombre`: «habla con La Ceiba») si los
    tiene; 410 si la mesa ya se cerró. Repetirlo no cambia nada."""
    await servicio.salir(sesion, invitado)
    return Response(status_code=204, headers={"Cache-Control": SIN_CACHE})
