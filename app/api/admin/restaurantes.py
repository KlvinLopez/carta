"""Restaurantes del operador (US-15, T-1.2).

Todo pasa por el token del operador (`operador_actual` en el router de `/admin`) y por el
aislamiento por restaurante: el restaurante sale de `{rid}` validado contra el operador
(`restaurante_del_operador`), nunca del cuerpo (regla dura 5); uno ajeno o inexistente
responde el mismo 404 (AC-15.3). Las categorías y los platillos viven en `menu.py` (T-1.3).
"""

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import no_encontrado, operador_actual, restaurante_del_operador
from app.db import Restaurante, Usuario, get_db_session
from app.schemas.comun import errores
from app.schemas.restaurante import RestauranteCambios, RestauranteCrear, RestauranteRespuesta
from app.services import operadores
from app.services.cache_menu import cache_menu
from app.services.horario import columnas_del_horario

router = APIRouter()

# ============================================================================
# Restaurantes (02 §5.3, US-15)
# ============================================================================


@router.get("/restaurantes", response_model=list[RestauranteRespuesta])
async def listar_restaurantes(
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> list[Restaurante]:
    """Los restaurantes del operador (AC-15.2). Lista vacía si todavía no tiene ninguno."""
    return await operadores.restaurantes_del_usuario(sesion, usuario.id)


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
) -> Restaurante:
    """Alta: crea el restaurante y al operador como `propietario`, con `slug` único."""
    return await operadores.crear_restaurante(sesion, usuario, datos.model_dump())


@router.get("/restaurantes/{rid}", response_model=RestauranteRespuesta)
async def ver_restaurante(
    restaurante: Restaurante = Depends(restaurante_del_operador),
) -> Restaurante:
    return restaurante


@router.patch("/restaurantes/{rid}", response_model=RestauranteRespuesta, responses=errores(409))
async def cambiar_restaurante(
    cambios: RestauranteCambios,
    restaurante: Restaurante = Depends(restaurante_del_operador),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Restaurante:
    """Nombre, logo, slug, datos de contacto, horario (US-38) y la variante de entrada
    (AC-42.14); sólo cambian los campos enviados.

    La variante de entrada la elige **el dueño** (`permisos.ROLES_DUENO`, registro R2; S1 de la
    ronda 1 de T-4.22): la cómoda deja abrir una mesa vacía con la foto del QR. A cualquier otro
    operador, con `variante_entrada` en el cuerpo, el 404 de siempre y no cambia nada.

    El menú público muestra nombre y logo y vive bajo el `slug`: se invalida el anterior y
    el nuevo (T-1.3)."""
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
    return cambiado
