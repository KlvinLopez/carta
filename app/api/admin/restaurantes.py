"""Restaurantes del operador (US-15, T-1.2).

Todo pasa por el token del operador (`operador_actual` en el router de `/admin`) y por el
aislamiento por restaurante: el restaurante sale de `{rid}` validado contra el operador
(`restaurante_del_operador`), nunca del cuerpo (regla dura 5); uno ajeno o inexistente
responde el mismo 404 (AC-15.3). Las categorías y los platillos viven en `menu.py` (T-1.3).
"""

from collections.abc import Sequence
from functools import partial
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.aceptaciones import AceptoTerminos
from app.api.admin.dependencias import (
    identidad_firebase,
    no_encontrado,
    operador_actual,
    restaurante_del_operador,
)
from app.api.admin.una_vez import ClaveDelIntento, anotar, creado
from app.core.firebase import IdentidadFirebase
from app.core.webpush import Mensajero
from app.db import Restaurante, Usuario, get_db_session
from app.schemas.comun import errores
from app.schemas.restaurante import RestauranteCambios, RestauranteCrear, RestauranteRespuesta
from app.schemas.sin_movimiento import MesasSinMovimiento
from app.schemas.terminos import TerminosDelRestaurante
from app.services import (
    aceptaciones,
    avisos,
    correo_comprobado,
    operadores,
    sin_movimiento,
    telefonos_dueno,
)
from app.services.cache_menu import cache_menu
from app.services.correo_comprobado import Mandador, obtener_mandador
from app.services.horario import columnas_del_horario
from app.services.telefonos_dueno import obtener_mensajero

router = APIRouter()

SOLO_DEL_DUENO = {"variante_entrada", "email"}
"""Lo que un gerente no cambia aunque edite lo demás."""


async def _respuestas(
    sesion: AsyncSession, restaurantes: Sequence[Restaurante], usuario_id: UUID
) -> list[RestauranteRespuesta]:
    """Cada restaurante con lo que vive en otras tablas: sus tiempos de «Mesas sin movimiento» y, si
    `usuario_id` es su dueño y los textos están publicados, cómo va con los términos (T-4.116)."""
    ids = [r.id for r in restaurantes]
    tiempos = await sin_movimiento.de_los_restaurantes(sesion, ids)
    terminos = aceptaciones.terminos_de_hoy()
    suyos = (
        await aceptaciones.de_sus_restaurantes(sesion, usuario_id, ids, terminos)
        if terminos
        else {}
    )
    return [
        RestauranteRespuesta.model_validate(r).model_copy(
            update={
                "mesas_sin_movimiento": MesasSinMovimiento.model_validate(tiempos[r.id]),
                "terminos": TerminosDelRestaurante.model_validate(suyos[r.id])
                if r.id in suyos
                else None,
            }
        )
        for r in restaurantes
    ]


async def _respuesta(
    sesion: AsyncSession, restaurante: Restaurante, usuario_id: UUID
) -> RestauranteRespuesta:
    return (await _respuestas(sesion, [restaurante], usuario_id))[0]


# ============================================================================
# Restaurantes (02 §5.3, US-15)
# ============================================================================


@router.get("/restaurantes", response_model=list[RestauranteRespuesta])
async def listar_restaurantes(
    usuario: Usuario = Depends(operador_actual),
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    sesion: AsyncSession = Depends(get_db_session),
) -> list[RestauranteRespuesta]:
    """Los restaurantes del operador (AC-15.2). Lista vacía si todavía no tiene ninguno.

    El panel la pide al abrirse, así que aquí se da por comprobado el correo de cada restaurante suyo
    que sea el de su cuenta (AC-45.2)."""
    await correo_comprobado.comprobar_los_suyos(sesion, usuario.id, identidad.correo)
    suyos = await operadores.restaurantes_del_usuario(sesion, usuario.id)
    return await _respuestas(sesion, suyos, usuario.id)


@router.post(
    "/restaurantes",
    response_model=RestauranteRespuesta,
    status_code=status.HTTP_201_CREATED,
    responses={**creado("El restaurante"), **errores(409)},
)
async def crear_restaurante(
    datos: RestauranteCrear,
    response: Response,
    clave: ClaveDelIntento = None,
    acepto: AceptoTerminos = None,
    usuario: Usuario = Depends(operador_actual),
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    mandador: Mandador = Depends(obtener_mandador),
    sesion: AsyncSession = Depends(get_db_session),
) -> RestauranteRespuesta:
    """Alta: crea el restaurante y al operador como `propietario`, con `slug` único. Si trae un correo
    que no es el de su cuenta, le manda a esa dirección el del botón (AC-45.1).

    Con `X-Carta-Acepto`, además guarda que aceptó los términos, o no guarda nada (AC-49.17). Sin ella
    se crea igual y queda pendiente (AC-49.18).

    Con la `Idempotency-Key` de un intento que ya lo creó, devuelve ése y no crea ni acepta nada
    (T-4.134): vale lo que aceptó entonces, aunque hoy los términos sean otros. 409
    `RESTAURANTE_YA_NO_ESTA` si lo creó y ya no puede verlo."""
    alta = await operadores.dar_de_alta(
        sesion,
        usuario,
        datos.model_dump(),
        acepta=partial(aceptaciones.los_que_acepta, acepto),
        clave=clave,
    )
    respuesta = await _respuesta(sesion, alta.restaurante, usuario.id)
    # También al repetir: el servidor pudo caerse entre crearlo y mandar el correo. Si ya salió, no sale otro.
    if respuesta.email:
        await correo_comprobado.al_guardar(
            sesion,
            mandador,
            restaurante_id=respuesta.id,
            usuario_id=usuario.id,
            de_la_cuenta=identidad.correo,
        )
    anotar(response, alta.repetida)
    return respuesta


@router.get("/restaurantes/{rid}", response_model=RestauranteRespuesta)
async def ver_restaurante(
    restaurante: Restaurante = Depends(restaurante_del_operador),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> RestauranteRespuesta:
    return await _respuesta(sesion, restaurante, usuario.id)


@router.patch("/restaurantes/{rid}", response_model=RestauranteRespuesta, responses=errores(409))
async def cambiar_restaurante(
    cambios: RestauranteCambios,
    tareas: BackgroundTasks,
    restaurante: Restaurante = Depends(restaurante_del_operador),
    usuario: Usuario = Depends(operador_actual),
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    mandador: Mandador = Depends(obtener_mandador),
    mensajero: Mensajero | None = Depends(obtener_mensajero),
    sesion: AsyncSession = Depends(get_db_session),
) -> RestauranteRespuesta:
    """Nombre, logo, slug, datos de contacto, horario (US-38), la variante de entrada (AC-42.14)
    y los tiempos y sonidos de una mesa sin movimiento (AC-30.15); sólo cambian los campos
    enviados, y todos o ninguno.

    La variante de entrada y el correo los cambia **el dueño** (`permisos.ROLES_DUENO`, registro R2;
    S1 de la ronda 1 de T-4.22, AC-45.6): la cómoda deja abrir una mesa vacía con la foto del QR, y al
    correo le llegan los avisos. A cualquier otro operador, con uno de los dos en el cuerpo, el 404 de
    siempre y no cambia nada. Un correo que no es el de su cuenta recibe el del botón (AC-45.1); cómo
    quedó lo dice `GET …/correo`. Si el correo cambió, se les dice a los teléfonos de sus dueños (AC-45.23).

    El menú público muestra nombre y logo y vive bajo el `slug`: se invalida el anterior y
    el nuevo (T-1.3). Los tiempos llegan solos a los aparatos del personal: el aviso de la base
    despierta a todos los workers, y aquí el piso deja de leerse de la memoria."""
    slug_anterior, correo_anterior = restaurante.slug, restaurante.email
    valores = cambios.model_dump(exclude_unset=True, mode="json")
    if SOLO_DEL_DUENO & valores.keys() and (
        await operadores.restaurante_del_dueno(sesion, usuario.id, restaurante.id) is None
    ):
        raise no_encontrado()
    if "horario" in valores:
        valores.update(columnas_del_horario(valores.pop("horario")))
    cambiado = await operadores.actualizar_restaurante(sesion, restaurante, valores)
    cache_menu.invalidar(*{slug_anterior, cambiado.slug})
    if sin_movimiento.CAMPO in valores:
        avisos.memoria_piso.invalidar(cambiado.id)
    respuesta = await _respuesta(sesion, cambiado, usuario.id)
    if mensajero is not None and (respuesta.email or "") != (correo_anterior or ""):
        tareas.add_task(
            telefonos_dueno.en_segundo_plano,
            "avisar que cambió un correo",
            partial(
                telefonos_dueno.avisar_del_correo,
                sesion,
                mensajero,
                restaurante_id=respuesta.id,
                lo_cambio=usuario.id,
            ),
        )
    if valores.get("email"):
        await correo_comprobado.al_guardar(
            sesion,
            mandador,
            restaurante_id=respuesta.id,
            usuario_id=usuario.id,
            de_la_cuenta=identidad.correo,
        )
    return respuesta
