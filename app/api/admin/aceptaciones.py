"""Aceptar los términos después de crear el restaurante (T-4.116, ADR-027 §6; AC-49.19 y AC-49.20).

Sólo el `propietario`. Con los textos sin publicar la ruta contesta el 404 de una que no existe (AC-49.5).
Al crear, la aceptación viaja con el alta: `restaurantes.crear_restaurante`. La lógica vive en
`app.services.aceptaciones`, sin FastAPI.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import DuenoActual, dueno_del_restaurante, no_encontrado
from app.db import get_db_session
from app.schemas.comun import errores
from app.schemas.terminos import AceptacionDeTerminos
from app.services import aceptaciones

router = APIRouter()

CABECERA_ACEPTO = "X-Carta-Acepto"
# Sin tope ni patrón a propósito: con los textos sin publicar se ignora lo que traiga.
AceptoTerminos = Annotated[
    str | None,
    Header(
        alias=CABECERA_ACEPTO,
        description=(
            "`terminos/<versión>`: la que se le enseñó a quien tocó el botón. Si no es la que vale en ese "
            "momento, 409 `TERMINOS_CAMBIADOS` con la vigente en `detalles.vigente`, y no se escribe nada. "
            "Se ignora mientras los textos no estén publicados."
        ),
        examples=["terminos/1"],
    ),
]


@router.post(
    "/restaurantes/{rid}/aceptacion",
    response_model=AceptacionDeTerminos,
    responses=errores(409),
    summary="Acepta los términos por mi restaurante",
)
async def aceptar_terminos(
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    acepto: AceptoTerminos = None,
    sesion: AsyncSession = Depends(get_db_session),
) -> AceptacionDeTerminos:
    """Repetirla devuelve la primera, con su hora. Sin la cabecera también es 409: aquí no hay nada más que
    hacer que aceptar una versión."""
    terminos = aceptaciones.terminos_de_hoy()
    if terminos is None:
        raise no_encontrado()
    aceptaciones.exigir_la_vigente(acepto, terminos)
    aceptada = await aceptaciones.aceptar(
        sesion,
        usuario_id=dueno.usuario_id,
        restaurante_id=dueno.restaurante.id,
        terminos=terminos,
    )
    if aceptada is None:
        raise no_encontrado()
    return AceptacionDeTerminos.model_validate(aceptada)
