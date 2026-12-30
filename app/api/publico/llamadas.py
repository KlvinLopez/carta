"""Llamar al mesero (T-3.3, US-12, AC-12.3): `POST /p/llamar-mesero`.

La lógica vive en `app.services.llamadas`. Sin cuerpo (el contrato de T-3.0 no declara ninguno:
el motivo es siempre «atención»). Acepta `Idempotency-Key`: repetirla devuelve la llamada original
con `Idempotent-Replay: true`. Nada se guarda en el navegador ni en el borde.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contrato import MAX_IDEMPOTENCY_KEY
from app.api.publico.tope import RutaComensal
from app.core import idempotencia
from app.core.seguridad import Invitado, invitado_de_la_mesa
from app.db import get_db_session
from app.schemas.comun import ErrorRespuesta, errores
from app.schemas.orden import LlamadaRespuesta
from app.services import llamadas as servicio

router = APIRouter(route_class=RutaComensal)


@router.post(
    "/llamar-mesero",
    response_model=LlamadaRespuesta,
    status_code=201,
    summary=(
        f"Llama al mesero (una cada {servicio.ENFRIAMIENTO_MIN} minutos por sesión, "
        "`Idempotency-Key`)"
    ),
    description=(
        "Avisa al personal que la mesa lo necesita (AC-12.3). Vale en cualquier momento, también "
        "con la cuenta cerrada. 429 `LLAMADA_RECIENTE` si la mesa ya llamó hace menos de "
        f"{servicio.ENFRIAMIENTO_MIN} minutos (`Retry-After`; no es el límite general "
        "`DEMASIADAS_PETICIONES`); 403 `FUERA_DE_LA_MESA`; 409 `SESION_NO_VIGENTE` si la pantalla "
        "enseñaba otra mesa (AC-34.7); 410 `SESION_CERRADA`."
    ),
    responses={
        **errores(401, 403, 409, 410),
        429: {
            "model": ErrorRespuesta,
            "description": (
                f"`LLAMADA_RECIENTE`: la sesión ya llamó en los últimos "
                f"{servicio.ENFRIAMIENTO_MIN} minutos (de cualquier miembro). Lleva `Retry-After` "
                f"(1–{servicio.ENFRIAMIENTO_S} s) y `detalles.espera_s`; no es el límite general "
                "`DEMASIADAS_PETICIONES`, que también puede responder."
            ),
            "headers": {
                "Retry-After": {
                    "description": "Segundos que faltan para poder volver a llamar.",
                    "schema": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": servicio.ENFRIAMIENTO_S,
                    },
                }
            },
        },
    },
)
async def llamar_mesero(
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
    idempotency_key: Annotated[
        str | None,
        Header(
            alias="Idempotency-Key",
            max_length=MAX_IDEMPOTENCY_KEY,
            description=(
                "Una clave por intento de llamar. Repetirla (mientras sea una de las tres "
                "últimas del comensal y tenga menos de 24 h) devuelve la llamada original con "
                "`Idempotent-Replay: true` y no crea otra."
            ),
        ),
    ] = None,
) -> JSONResponse:
    resultado = await servicio.llamar(
        invitado=invitado, sesion=sesion, clave=idempotency_key or None
    )
    cabeceras = {"Cache-Control": "private, no-store"}
    if resultado.repetida:
        cabeceras[idempotencia.CABECERA_REPETICION] = "true"
    return JSONResponse(resultado.cuerpo, status_code=201, headers=cabeceras)
