"""El resumen del restaurante (T-4.6, AC-24.3): las cuentas de la tarjeta del panel y, con un rango,
M1–M4 y G1. Lo ve cualquier operador del restaurante; a los demás, el 404 de siempre (AC-15.3).

Las mesas liberadas sin cobrar (T-4.54, AC-29.18) van en la misma tarjeta, pero son **sólo del
dueño**: a cualquier otro operador, el 404."""

from __future__ import annotations

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import (
    DuenoActual,
    dueno_del_restaurante,
    restaurante_del_operador,
)
from app.api.admin.limites import contar_liberadas, contar_resumen
from app.db import Restaurante, get_db_session
from app.schemas.comun import errores
from app.schemas.resumen import LiberadasSinPago, ResumenRestaurante
from app.services import metricas

router = APIRouter()


@router.get(
    "/restaurantes/{rid}/resumen", response_model=ResumenRestaurante, responses=errores(429, 503)
)
async def ver_resumen(
    response: Response,
    desde: Annotated[
        date | None,
        Query(description="Primer día del rango, en la zona del restaurante. Va con `hasta`."),
    ] = None,
    hasta: Annotated[
        date | None,
        Query(description=f"Último día, inclusive; {metricas.MAX_DIAS_RANGO} días como mucho."),
    ] = None,
    mesas_servidas: Annotated[
        int | None,
        Query(
            ge=1,
            le=1_000_000,
            description="Mesas que sirvió el restaurante en el rango: el denominador de M1. Sólo "
            "con `desde` y `hasta`.",
        ),
    ] = None,
    _limite: None = Depends(contar_resumen),
    restaurante: Restaurante = Depends(restaurante_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> metricas.Resumen:
    """Mesas, comensales que entraron y comandas de hoy y de la semana en curso (de lunes a hoy), sin
    importes. Con `desde` y `hasta`, además M1–M4 y G1 de ese rango: una métrica sin datos es `null`,
    nunca 0. Como mucho 30 por minuto y operador (429). 503 `SERVICIO_OCUPADO` si hay demasiados a la
    vez o la base no contesta a tiempo."""
    response.headers["Cache-Control"] = "private, no-store"
    return await metricas.resumen(
        sesion,
        restaurante.id,
        restaurante.zona_horaria,
        desde=desde,
        hasta=hasta,
        mesas_servidas=mesas_servidas,
    )


@router.get(
    "/restaurantes/{rid}/liberadas-sin-pago",
    response_model=LiberadasSinPago,
    responses=errores(429, 503),
)
async def ver_liberadas_sin_pago(
    response: Response,
    _limite: None = Depends(contar_liberadas),
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> metricas.LiberadasSinPago:
    """Las mesas que se liberaron con consumo sin cobrar en los últimos 30 días del restaurante, hoy
    incluido: mesa, día, hora, quién y cuánto, la última primero y 20 como mucho (`hay_mas`). Sólo
    para el propietario. Como mucho 30 por minuto y operador (429), aparte de las del resumen. Va por
    los mismos turnos que él: 503 `SERVICIO_OCUPADO` si hay demasiadas a la vez o la base no contesta
    a tiempo."""
    response.headers["Cache-Control"] = "private, no-store"
    return await metricas.liberadas_sin_pago(
        sesion, dueno.restaurante.id, dueno.restaurante.zona_horaria, dueno.usuario_id
    )
