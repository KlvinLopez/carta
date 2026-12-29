"""Comprobar el correo de un restaurante (T-4.58, US-45, ADR-025 §7).

`router` son las rutas del panel. `router_del_enlace` son las de la página que abre quien recibe el
correo: **sin sesión**, porque esa persona puede no tener cuenta. Su credencial es el pase del enlace, que
va siempre en el cuerpo de un `POST` (nunca en la dirección, que se registra). Ver no cambia nada; un pase
inventado, cambiado o de hace meses da el mismo 404 en las tres. La lógica vive en
`app.services.correo_comprobado`, sin FastAPI.
"""

from __future__ import annotations

from functools import partial

from fastapi import APIRouter, BackgroundTasks, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import (
    DuenoActual,
    dueno_del_restaurante,
    identidad_firebase,
    operador_actual,
    restaurante_del_operador,
)
from app.core import observabilidad
from app.core.firebase import IdentidadFirebase
from app.core.webpush import Mensajero
from app.db import Restaurante, Usuario, get_db_session
from app.schemas.comun import error_503, errores
from app.schemas.correo import CorreoRespuesta, EnlaceRespuesta, PaseDelEnlace
from app.services import correo_comprobado, telefonos_dueno
from app.services.correo_comprobado import Envio, Mandador, Situacion, obtener_mandador
from app.services.telefonos_dueno import obtener_mensajero

router = APIRouter()


def _respuesta(situacion: Situacion, mandador: Mandador) -> CorreoRespuesta:
    return CorreoRespuesta(
        correo=situacion.correo,
        estado=situacion.estado.value,
        puede_cambiarlo=situacion.es_dueno,
        puede_mandar=mandador.puede,
        reintentar_en_s=situacion.reintentar_en_s,
        puede_desde=situacion.puede_desde,
    )


@router.get("/restaurantes/{rid}/correo", response_model=CorreoRespuesta)
async def ver_correo(
    restaurante: Restaurante = Depends(restaurante_del_operador),
    usuario: Usuario = Depends(operador_actual),
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    mandador: Mandador = Depends(obtener_mandador),
    sesion: AsyncSession = Depends(get_db_session),
) -> CorreoRespuesta:
    """Si al correo de Ajustes le llegan avisos, y qué falta. Lo ve cualquier operador del restaurante."""
    rid, quien = restaurante.id, usuario.id
    await correo_comprobado.comprobar_los_suyos(sesion, quien, identidad.correo)
    return _respuesta(
        await correo_comprobado.situacion(sesion, mandador, rid, quien, identidad.correo), mandador
    )


@router.post(
    "/restaurantes/{rid}/correo/comprobacion",
    response_model=CorreoRespuesta,
    responses={
        **errores(409),
        **error_503("`SIN_CORREO` o `CORREO_NO_SALIO`: no salió ningún correo."),
    },
)
async def pedir_comprobacion(
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    mandador: Mandador = Depends(obtener_mandador),
    sesion: AsyncSession = Depends(get_db_session),
) -> CorreoRespuesta:
    """«Mandar el correo» y «Mandar otra vez». Sólo el dueño; a otro, el 404 de siempre (AC-45.6).

    409 `YA_NO_CABEN_CORREOS` con `detalles.puede_desde` (AC-45.7), `CUENTA_SIN_COMPROBAR` (quien pide
    entró con un correo que Firebase no da por verificado) o `CORREO_NO_ACEPTADO`; 503 `SIN_CORREO`,
    `CORREO_NO_SALIO` o `SERVICIO_OCUPADO`: con ninguno sale nada. Si el correo guardado no
    necesita que se le mande nada, contesta cómo está y ya."""
    return _respuesta(
        await correo_comprobado.pedir(
            sesion,
            mandador,
            restaurante_id=dueno.restaurante.id,
            usuario_id=dueno.usuario_id,
            de_la_cuenta=identidad.correo,
        ),
        mandador,
    )


# ============================================================================
# La página del enlace, sin sesión
# ============================================================================

router_del_enlace = APIRouter(
    prefix="/correo",
    tags=["correo"],
    responses=errores(400, 404, 408, 413, 422, 429),
)


async def envio_del_pase(
    datos: PaseDelEnlace, sesion: AsyncSession = Depends(get_db_session)
) -> Envio:
    envio = await correo_comprobado.leer_pase(sesion, datos.pase)
    observabilidad.etiquetar_restaurante(envio.restaurante_id)
    return envio


@router_del_enlace.post("/ver", response_model=EnlaceRespuesta)
async def ver_enlace(
    envio: Envio = Depends(envio_del_pase), sesion: AsyncSession = Depends(get_db_session)
) -> EnlaceRespuesta:
    """Qué restaurante quiere avisar en ese correo. No comprueba ni cambia nada (AC-45.3)."""
    return EnlaceRespuesta(restaurante=await correo_comprobado.quien_pregunta(sesion, envio))


@router_del_enlace.post("/aceptar", status_code=status.HTTP_204_NO_CONTENT, responses=errores(409))
async def aceptar(
    envio: Envio = Depends(envio_del_pase), sesion: AsyncSession = Depends(get_db_session)
) -> None:
    """«Sí, avísenme aquí». 409 `ENLACE_YA_NO_SIRVE` si cambió el correo, salió otro, cumplió 24 h o ya
    dijeron que no (AC-45.5)."""
    await correo_comprobado.aceptar(sesion, envio)


@router_del_enlace.post("/rechazar", status_code=status.HTTP_204_NO_CONTENT)
async def rechazar(
    tareas: BackgroundTasks,
    envio: Envio = Depends(envio_del_pase),
    mensajero: Mensajero | None = Depends(obtener_mensajero),
    sesion: AsyncSession = Depends(get_db_session),
) -> None:
    """«No es para mí», aunque el enlace haya vencido (AC-45.4). La primera vez se les dice a los teléfonos
    de los dueños (AC-45.23)."""
    es_el_suyo = await correo_comprobado.rechazar(sesion, envio)
    if es_el_suyo and mensajero is not None:
        tareas.add_task(
            telefonos_dueno.en_segundo_plano,
            "avisar que rechazaron un correo",
            partial(
                telefonos_dueno.avisar_del_correo,
                sesion,
                mensajero,
                restaurante_id=envio.restaurante_id,
                lo_cambio=None,
            ),
        )
