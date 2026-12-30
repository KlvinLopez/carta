"""Analítica del teléfono (T-2.3, US-24; en dos tablas desde T-4.28, ADR-022): `POST /p/eventos`.

Exige la cookie de invitado (restaurante, sesión y miembro salen del token, regla dura 5) y
responde **202 sin cuerpo** a todo lote válido: si la base falla, si el lote ya llegó (mismo
`lote_id` en 24 h) o si el miembro ya mandó más de `LIMITE_EVENTOS_POR_TOKEN` eventos en el
último minuto, el lote se descarta en silencio (04_API_Spec §2.6: un fallo de analítica nunca
se ve en la app). También si, con los textos legales publicados, no dice qué aviso se le enseñó
(`X-Carta-Conteo`, AC-49.11), o si lo que se vio era la carta de otra mesa (`X-Carta-Sesion`,
AC-34.7). El límite general de 120 peticiones por minuto (`limites.limite_comensal`) sí
responde 429. De la petición sólo se lee el *user agent* (para su familia): nada de la IP.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico import limites
from app.api.publico.conteo import ConteoDelAviso, se_puede_contar
from app.api.publico.tope import RutaComensal
from app.core.seguridad import Invitado, es_la_mesa_que_se_ve, invitado_actual
from app.db import get_db_session
from app.schemas.comun import errores
from app.schemas.eventos import EventosLote
from app.services import analitica

router = APIRouter(route_class=RutaComensal)


# `response_class=Response`: el 202 no lleva cuerpo ni `Content-Type`; sin esto el contrato lo
# publicaba como `application/json` y `schemathesis` (T-4.9) lo marcaba.
@router.post(
    "/eventos",
    status_code=status.HTTP_202_ACCEPTED,
    response_class=Response,
    responses=errores(401),
)
async def eventos(
    cuerpo: EventosLote,
    request: Request,
    conteo: ConteoDelAviso = None,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Lote de hasta 50 eventos. `202` siempre que el cuerpo sea válido."""
    # La descripción de arriba es parte del contrato publicado (frontend/src/compartido/
    # api.d.ts): sin cookie válida es 401 (declarado en `responses`).
    sin_cuerpo = Response(
        status_code=status.HTTP_202_ACCEPTED, headers={"Cache-Control": "no-store"}
    )
    # Lo que se vio en la carta de otra mesa no se cuenta en ésta (AC-34.7): aquí no hay 409.
    if not es_la_mesa_que_se_ve(request, invitado) or not se_puede_contar(conteo):
        return sin_cuerpo
    if limites.eventos_por_token.intentar(str(invitado.miembro_id), len(cuerpo.eventos)):
        return sin_cuerpo
    await analitica.registrar_lote(
        sesion,
        restaurante_id=invitado.restaurante_id,
        sesion_id=invitado.sesion_id,
        miembro_id=invitado.miembro_id,
        eventos=[
            analitica.EventoCliente(e.tipo, e.platillo_id, e.ocurrido_en) for e in cuerpo.eventos
        ],
        user_agent=request.headers.get("user-agent"),
        lote_id=cuerpo.lote_id,
    )
    return sin_cuerpo
