"""Aparatos autorizados del personal en el panel del dueño (T-3.27, US-41; contrato de T-3.28).

Sólo el `propietario` del restaurante (AC-41.10): para el gerente, para `carta_ops` o para un
restaurante ajeno, el 404 de siempre (`no_encontrado`, ADR-013). El restaurante sale de `{rid}`
validado contra la cuenta del token, nunca del cuerpo (regla dura 5). La lógica vive en
`app.services.aparatos`, sin FastAPI.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import no_encontrado, operador_actual
from app.api.admin.limites import contar_pase
from app.core.enlaces import url_de_este_telefono
from app.db import Restaurante, Usuario, get_db_session
from app.schemas.aparato import (
    AparatoRespuesta,
    AparatosRespuesta,
    AprobarAparato,
    PaseAparatoRespuesta,
    RenombrarAparato,
)
from app.schemas.comun import errores
from app.services import aparatos
from app.services.aparatos import AparatoVista

router = APIRouter()


async def restaurante_del_propietario(
    rid: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Restaurante:
    restaurante = await aparatos.restaurante_del_propietario(sesion, usuario.id, rid)
    if restaurante is None:
        raise no_encontrado()
    return restaurante


def _respuesta(vista: AparatoVista) -> AparatoRespuesta:
    return AparatoRespuesta.model_validate(
        {
            "id": vista.id,
            "nombre": vista.nombre,
            "autorizado_en": vista.autorizado_en,
            "ultimo_uso_en": vista.ultimo_uso_en,
            "vence_en": vista.vence_en,
            "ultima_persona": (
                {"id": vista.ultima_persona[0], "nombre": vista.ultima_persona[1]}
                if vista.ultima_persona is not None
                else None
            ),
        }
    )


@router.get("/restaurantes/{rid}/aparatos", response_model=AparatosRespuesta)
async def listar_aparatos(
    restaurante: Restaurante = Depends(restaurante_del_propietario),
    sesion: AsyncSession = Depends(get_db_session),
) -> AparatosRespuesta:
    """Los aparatos autorizados y vigentes, por nombre (AC-41.6). Los vencidos (3 días sin
    usarse, AC-41.11), los dados de baja y los que se autorizaron en otro restaurante
    (AC-41.12) ya no salen; su registro se conserva."""
    vistas = await aparatos.listar(sesion, restaurante.id)
    return AparatosRespuesta(
        aparatos=[_respuesta(v) for v in vistas],
        maximo=aparatos.MAX_APARATOS,
        pendientes=await aparatos.pendientes_del_restaurante(sesion, restaurante.id),
    )


@router.post(
    "/restaurantes/{rid}/aparatos",
    response_model=AparatoRespuesta,
    status_code=status.HTTP_201_CREATED,
    responses=errores(409),
)
async def aprobar_aparato(
    datos: AprobarAparato,
    restaurante: Restaurante = Depends(restaurante_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> AparatoRespuesta:
    """Autoriza el aparato que muestra ese código y le pone nombre (AC-41.2). 409
    `CODIGO_NO_VALIDO` si venció, ya se usó o no es de este restaurante, sin decir cuál
    (AC-41.7); 409 `DEMASIADOS_APARATOS` con 20 autorizados (AC-41.8). Si el aparato estaba
    autorizado en otro restaurante, allí deja de estarlo (AC-41.12)."""
    vista = await aparatos.aprobar(sesion, restaurante.id, usuario.id, datos.codigo, datos.nombre)
    return _respuesta(vista)


# Va antes que `/aparatos/{aparato_id}`: el 405 lo contesta la primera ruta que casa, y detrás de ella «pase» pasaba
# por el id de un aparato y anunciaba `Allow: PATCH` (lo dice la prueba de contrato).
@router.post(
    "/restaurantes/{rid}/aparatos/pase",
    response_model=PaseAparatoRespuesta,
    status_code=status.HTTP_201_CREATED,
    summary="«Usar este teléfono»: un enlace de un solo uso para el teléfono del dueño",
    dependencies=[Depends(contar_pase)],
)
async def pedir_pase(
    response: Response,
    restaurante: Restaurante = Depends(restaurante_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> PaseAparatoRespuesta:
    """El enlace a la entrada del personal que autoriza **este** teléfono sin teclear un código (AC-41.15).
    Vale una vez y dos minutos, pedir otro vence el anterior y no se vuelve a enseñar (AC-41.16). No autoriza
    nada: eso pasa cuando el teléfono lo abre y la persona dice que sí. 404 para quien no es el
    propietario."""
    pase = await aparatos.pedir_pase(sesion, restaurante.id, usuario.id)
    response.headers["Cache-Control"] = "private, no-store"
    return PaseAparatoRespuesta(
        enlace=url_de_este_telefono(pase.slug, pase.secreto), vence_en=pase.vence_en
    )


@router.patch(
    "/restaurantes/{rid}/aparatos/{aparato_id}",
    response_model=AparatoRespuesta,
)
async def renombrar_aparato(
    aparato_id: UUID,
    datos: RenombrarAparato,
    restaurante: Restaurante = Depends(restaurante_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> AparatoRespuesta:
    """Cambia el nombre (AC-41.6). 404 si no es de este restaurante o ya no está autorizado."""
    vista = await aparatos.renombrar(sesion, restaurante.id, usuario.id, aparato_id, datos.nombre)
    return _respuesta(vista)


@router.post(
    "/restaurantes/{rid}/aparatos/{aparato_id}/baja",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def dar_de_baja_aparato(
    aparato_id: UUID,
    restaurante: Restaurante = Depends(restaurante_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Baja definitiva (AC-41.5): quien esté dentro sale en su siguiente petición, aviso o
    latido, y lo hecho desde el aparato conserva su autor. El registro se conserva (regla dura
    9). 404 si no es de este restaurante o ya no estaba autorizado."""
    await aparatos.dar_de_baja(sesion, restaurante.id, usuario.id, aparato_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/restaurantes/{rid}/aparatos/codigos/descartar",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def descartar_codigos(
    restaurante: Restaurante = Depends(restaurante_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Vence todos los códigos que esperan aprobación (`pendientes` de la lista): si alguien
    llenó los pendientes, el dueño los descarta y vuelve a autorizar. El aparato que esperaba
    recibe 410 y pide uno nuevo. 404 para quien no es el propietario."""
    await aparatos.descartar_pendientes(sesion, restaurante.id, usuario.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


__all__ = ["router"]
