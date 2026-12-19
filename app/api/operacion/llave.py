"""«Dar entrada» desde un aparato del personal (T-4.23, Spec 004, AC-42.4, AC-42.10, AC-42.18).

La lógica vive en `app.services.llaves.dar_del_personal`; aquí sólo la cookie, la sesión que se ve
y la respuesta. Lo hace todo el personal (no está en la tabla de permisos de la Spec 001 §5): la
dependencia es `personal_actual`, como «Todo bien» o mandar la ronda.

**La sesión que se ve** (`DarEntrada.sesion_id`, nula con la mesa libre): si es de otro
restaurante o de otra mesa, 404 (regla dura 6); si ya no es la viva, o la mesa se abrió mientras
tanto, 409 `SESION_NO_VIGENTE`. **Cerrar primero** (AC-42.18): con la cuenta de la mesa cerrada o
pagada, 409 `CERRAR_PRIMERO` con `detalles.estado` y ninguna llave.

Las cifras y el enlace del QR **sólo salen aquí, una vez** (AC-42.11): ni el piso ni el detalle de
la mesa las vuelven a enseñar (`MesaOp.llave_en_curso` sólo trae «Entraron N de M»). La respuesta
nunca se guarda (`Cache-Control: private, no-store`).
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion.contrato import ERRORES_OP
from app.api.operacion.dependencias import personal_actual
from app.api.operacion.limites import RutaOp
from app.api.operacion.mesa import SIN_CACHE, _autor, _de_esta_mesa
from app.db import get_db_session
from app.schemas.comun import errores
from app.schemas.llave import DarEntrada, LlaveDada
from app.services import llaves
from app.services.comanda import PersonaActual

router = APIRouter(route_class=RutaOp)

RESUMEN = "«Dar entrada»: la llave de la mesa, 3 min, para sus lugares (AC-42.4, AC-42.10)"


def respuesta_de_llave(dada: llaves.LlaveDada, response: Response) -> LlaveDada:
    """La llave tal cual se enseña, una sola vez y sin caché."""
    response.headers["Cache-Control"] = SIN_CACHE
    return LlaveDada.model_validate(dada)


async def sesion_vista_de_la_mesa(
    sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID, cuerpo: DarEntrada
) -> UUID | None:
    """404 si la sesión que se ve es de otro restaurante o de otra mesa (regla dura 6)."""
    if cuerpo.sesion_id is not None:
        await _de_esta_mesa(sesion, restaurante_id, mesa_id, cuerpo.sesion_id)
    return cuerpo.sesion_id


@router.post(
    "/mesas/{mesa_id}/dar-entrada",
    response_model=LlaveDada,
    status_code=201,
    summary=RESUMEN,
    responses=errores(*ERRORES_OP),
)
async def dar_entrada(
    mesa_id: UUID,
    cuerpo: DarEntrada,
    response: Response,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> LlaveDada:
    """Un QR y seis cifras por 3 min [supuesto] para tantas personas como lugares tiene la mesa
    (o el `cupo` ajustado), con «Entraron N de M»; sustituye a la llave anterior del personal en
    esa mesa (AC-42.4). Desde cualquier aparato autorizado (AC-42.10). Con la cuenta de la mesa
    cerrada o pagada, 409 `CERRAR_PRIMERO` (`detalles.estado`); con otra sesión que la que se ve,
    409 `SESION_NO_VIGENTE`. Todo el personal."""
    rid = persona.restaurante_id
    vista = await sesion_vista_de_la_mesa(sesion, rid, mesa_id, cuerpo)
    dada = await llaves.dar_del_personal(
        sesion, rid, mesa_id, _autor(persona), cupo=cuerpo.cupo, sesion_vista=vista
    )
    return respuesta_de_llave(dada, response)
