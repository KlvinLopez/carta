"""Restaurantes del operador (US-15, T-1.2).

Todo pasa por el token del operador (`operador_actual` en el router de `/admin`) y por el
aislamiento por restaurante: el restaurante sale de `{rid}` validado contra el operador
(`restaurante_del_operador`), nunca del cuerpo (regla dura 5); uno ajeno o inexistente
responde el mismo 404 (AC-15.3). Las categorías y los platillos viven en `menu.py` (T-1.3).
"""

from collections.abc import Sequence

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import no_encontrado, operador_actual, restaurante_del_operador
from app.db import Restaurante, Usuario, get_db_session
from app.schemas.comun import errores
from app.schemas.restaurante import RestauranteCambios, RestauranteCrear, RestauranteRespuesta
from app.schemas.sin_movimiento import MesasSinMovimiento
from app.services import avisos, operadores, sin_movimiento
from app.services.cache_menu import cache_menu
from app.services.horario import columnas_del_horario

router = APIRouter()


async def _respuestas(
    sesion: AsyncSession, restaurantes: Sequence[Restaurante]
) -> list[RestauranteRespuesta]:
    """Cada restaurante con sus tiempos de «Mesas sin movimiento», que viven en otra tabla."""
    tiempos = await sin_movimiento.de_los_restaurantes(sesion, [r.id for r in restaurantes])
    return [
        RestauranteRespuesta.model_validate(r).model_copy(
            update={"mesas_sin_movimiento": MesasSinMovimiento.model_validate(tiempos[r.id])}
        )
        for r in restaurantes
    ]


async def _respuesta(sesion: AsyncSession, restaurante: Restaurante) -> RestauranteRespuesta:
    return (await _respuestas(sesion, [restaurante]))[0]


# ============================================================================
# Restaurantes (02 §5.3, US-15)
# ============================================================================


@router.get("/restaurantes", response_model=list[RestauranteRespuesta])
async def listar_restaurantes(
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> list[RestauranteRespuesta]:
    """Los restaurantes del operador (AC-15.2). Lista vacía si todavía no tiene ninguno."""
    return await _respuestas(sesion, await operadores.restaurantes_del_usuario(sesion, usuario.id))


@router.post(
    "/restaurantes",
    response_model=RestauranteRespuesta,
    status_code=status.HTTP_201_CREATED,
    responses=errores(409),
)
async def crear_restaurante(
    datos: RestauranteCrear,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> RestauranteRespuesta:
    """Alta: crea el restaurante y al operador como `propietario`, con `slug` único."""
    creado = await operadores.crear_restaurante(sesion, usuario, datos.model_dump())
    return await _respuesta(sesion, creado)


@router.get("/restaurantes/{rid}", response_model=RestauranteRespuesta)
async def ver_restaurante(
    restaurante: Restaurante = Depends(restaurante_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> RestauranteRespuesta:
    return await _respuesta(sesion, restaurante)


@router.patch("/restaurantes/{rid}", response_model=RestauranteRespuesta, responses=errores(409))
async def cambiar_restaurante(
    cambios: RestauranteCambios,
    restaurante: Restaurante = Depends(restaurante_del_operador),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> RestauranteRespuesta:
    """Nombre, logo, slug, datos de contacto, horario (US-38), la variante de entrada (AC-42.14)
    y los tiempos y sonidos de una mesa sin movimiento (AC-30.15); sólo cambian los campos
    enviados, y todos o ninguno.

    La variante de entrada la elige **el dueño** (`permisos.ROLES_DUENO`, registro R2; S1 de la
    ronda 1 de T-4.22): la cómoda deja abrir una mesa vacía con la foto del QR. A cualquier otro
    operador, con `variante_entrada` en el cuerpo, el 404 de siempre y no cambia nada.

    El menú público muestra nombre y logo y vive bajo el `slug`: se invalida el anterior y
    el nuevo (T-1.3). Los tiempos llegan solos a los aparatos del personal: el aviso de la base
    despierta a todos los workers, y aquí el piso deja de leerse de la memoria."""
    slug_anterior = restaurante.slug
    valores = cambios.model_dump(exclude_unset=True, mode="json")
    if "variante_entrada" in valores and (
        await operadores.restaurante_del_dueno(sesion, usuario.id, restaurante.id) is None
    ):
        raise no_encontrado()
    if "horario" in valores:
        valores.update(columnas_del_horario(valores.pop("horario")))
    cambiado = await operadores.actualizar_restaurante(sesion, restaurante, valores)
    cache_menu.invalidar(*{slug_anterior, cambiado.slug})
    if sin_movimiento.CAMPO in valores:
        avisos.memoria_piso.invalidar(cambiado.id)
    return await _respuesta(sesion, cambiado)
