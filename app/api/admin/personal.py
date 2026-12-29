"""Personal y PIN del operador (US-26, AC-26.3, T-1.6).

El restaurante sale de `{rid}` validado (`restaurante_del_operador`) y la persona por id de
`personal_del_operador`: ajena = inexistente = 404 (regla dura 6, AC-15.3). El PIN entra en el
cuerpo y no sale nunca: ni en las respuestas, ni en los errores (`manejar_validacion` no
devuelve `input`), ni en el log. La lógica vive en `app.services.personal`, sin FastAPI. Alta y
cambio de PIN cuentan además en `app.api.admin.limites.contar_pin` (10 por minuto y operador
[supuesto], T-4.1).

El interruptor «El capitán puede liberar mesas con consumo sin cobrar» (AC-36.8, T-4.46) también
vive aquí, pero es sólo del dueño (`dueno_del_restaurante`): a un gerente, el 404 de siempre.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import (
    DuenoActual,
    dueno_del_restaurante,
    no_encontrado,
    operador_actual,
    restaurante_del_operador,
)
from app.api.admin.limites import contar_pin
from app.db import PersonalRestaurante, Restaurante, Usuario, get_db_session
from app.schemas.comun import error_503, errores
from app.schemas.personal import (
    CapitanLiberaConCargos,
    CapitanLiberaConCargosCambio,
    PersonalCambios,
    PersonalCrear,
    PersonalRespuesta,
    PinNuevo,
)
from app.services import avisos, permisos, personal

router = APIRouter()


async def personal_del_operador(
    personal_id: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> PersonalRestaurante:
    persona = await personal.personal_del_usuario(sesion, usuario.id, personal_id)
    if persona is None:
        raise no_encontrado()
    return persona


@router.get("/restaurantes/{rid}/personal", response_model=list[PersonalRespuesta])
async def listar_personal(
    activo: bool | None = None,
    restaurante: Restaurante = Depends(restaurante_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> list[PersonalRestaurante]:
    """Activos primero, por nombre; `activo` filtra (sin él, todos)."""
    return list(await personal.listar_personal(sesion, restaurante.id, activo))


PIN_OCUPADO = error_503(
    "`SERVICIO_OCUPADO`, con `Retry-After`: hay muchos cambios de PIN en curso."
)


@router.post(
    "/restaurantes/{rid}/personal",
    response_model=PersonalRespuesta,
    status_code=status.HTTP_201_CREATED,
    responses={**errores(409), **PIN_OCUPADO},  # 409: nombre repetido entre los activos
)
async def crear_personal(
    datos: PersonalCrear,
    restaurante: Restaurante = Depends(restaurante_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
    _limite: None = Depends(contar_pin),
) -> PersonalRestaurante:
    """Alta con el PIN que elige el operador (4–6 dígitos); la respuesta no lo repite."""
    return await personal.crear_personal(sesion, restaurante.id, datos.nombre, datos.rol, datos.pin)


@router.patch(
    "/personal/{personal_id}",
    response_model=PersonalRespuesta,
    responses=errores(409),  # nombre repetido entre los activos, o `DATOS_QUITADOS`
)
async def editar_personal(
    datos: PersonalCambios,
    persona: PersonalRestaurante = Depends(personal_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> PersonalRestaurante:
    """Nombre, rol y alta/baja. Dar de baja, reactivar o cambiar el rol revoca de inmediato
    la sesión vigente de la persona (AC-26.3). 409 `DATOS_QUITADOS` si se quitaron sus datos (T-4.108)."""
    return await personal.cambiar_personal(
        sesion,
        persona.id,
        persona.restaurante_id,
        nombre=datos.nombre,
        rol=datos.rol,
        activo=datos.activo,
    )


@router.post(
    "/personal/{personal_id}/pin",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={**errores(409), **PIN_OCUPADO},  # 409: `DATOS_QUITADOS`
)
async def cambiar_pin(
    datos: PinNuevo,
    persona: PersonalRestaurante = Depends(personal_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
    _limite: None = Depends(contar_pin),
) -> Response:
    """Reasigna el PIN y revoca la sesión vigente. Sin cuerpo de respuesta. 409 `DATOS_QUITADOS` si se
    quitaron los datos de esa persona (T-4.108)."""
    await personal.reasignar_pin(sesion, persona.id, persona.restaurante_id, datos.pin)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/restaurantes/{rid}/capitan-libera-con-cargos",
    response_model=CapitanLiberaConCargos,
    summary="¿El capitán puede liberar mesas con consumo sin cobrar? (AC-36.8)",
)
async def ver_capitan_libera_con_cargos(
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> CapitanLiberaConCargos:
    """Lo que está guardado. Sólo el dueño; nace apagado."""
    activo = await permisos.capitan_libera_con_cargos(sesion, dueno.restaurante.id)
    return CapitanLiberaConCargos(activo=activo)


@router.put(
    "/restaurantes/{rid}/capitan-libera-con-cargos",
    response_model=CapitanLiberaConCargos,
    summary="Dejar o no que el capitán libere mesas con consumo sin cobrar (AC-36.8)",
)
async def cambiar_capitan_libera_con_cargos(
    datos: CapitanLiberaConCargosCambio,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> CapitanLiberaConCargos:
    """Es el único permiso que se edita (AC-36.7): vale para los capitanes de este restaurante,
    desde su siguiente acción y sin volver a pedirles el PIN; a un mesero nunca se lo da. Regresa
    lo que quedó guardado; repetir el mismo valor no cambia nada."""
    rid = dueno.restaurante.id
    activo = await permisos.guardar_capitan_libera_con_cargos(
        sesion, rid, dueno.usuario_id, datos.activo
    )
    # El aviso de la base llega a todos los workers; en éste, el piso ya no se lee de la memoria
    # (como `RutaPedidos` y `RutaOp`, T-4.4).
    avisos.memoria_piso.invalidar(rid)
    return CapitanLiberaConCargos(activo=activo)
