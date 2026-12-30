"""Importación del menú desde un PDF o una foto (02 §5.3 y §7, US-25, AC-25.1 a AC-25.4; T-1.9).

- `POST /restaurantes/{rid}/importaciones` (multipart, un campo `archivo`): 202 con la
  importación `pendiente`. 401 y 404 **antes de leer el cuerpo**; sin llave de la API, 503
  `IMPORTACION_NO_DISPONIBLE` sin crear nada; la sesión se suelta antes de leer el cuerpo
  (`app.api.admin.subidas`). El trabajo lo hace `app.services.importaciones`. Con `Idempotency-Key`
  (T-4.141) la clave se busca antes de todo eso: quien repite no manda 20 MB para enterarse de que ya quedó, y
  quien sólo quiere saberlo manda la clave sin el archivo.
- `GET …/importaciones/{importacion_id}`: el estado, para el sondeo cada 3 s del asistente.
- `POST …/confirmar` con el borrador revisado: crea el menú (AC-25.3, INV-9); 409 si ya se
  confirmó o no está `listo`.
- `POST …/reintentar`: una importación `fallido` vuelve a la cola (AC-25.4); 409 si no.

Una importación de otro restaurante es 404 idéntico a una inexistente (AC-15.3).
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import limites, subidas
from app.api.admin.dependencias import operador_actual, restaurante_del_operador
from app.api.admin.una_vez import ClaveDelIntento, anotar, creado
from app.core.errores import ErrorCarta
from app.db import ImportacionMenu, Restaurante, Usuario, get_db_session
from app.schemas.comun import error_503, errores
from app.schemas.importacion import ConfirmarImportacion, ImportacionRespuesta
from app.services import importaciones, procesador
from app.services.assets import Almacen, obtener_almacen
from app.services.importacion_menu import MENSAJE_NO_DISPONIBLE, importacion_disponible

router = APIRouter()

# `confirmar`: el borrador revisado de una carta real ronda 100–400 KB; 2 MB es holgado y
# acota lo que se lee y valida en el bucle de eventos (revisión A2: 60 MB tardaban 8 s en
# Pydantic con el worker congelado).
MAX_CUERPO_CONFIRMAR = 2 * 1024 * 1024
PLAZO_CUERPO_SEGUNDOS = 30.0
_RutaConTopeConfirmar: type[APIRoute] = subidas.ruta_con_tope(
    MAX_CUERPO_CONFIRMAR, PLAZO_CUERPO_SEGUNDOS
)


class RutaConfirmar(_RutaConTopeConfirmar):  # type: ignore[misc,valid-type]
    """La clase de ruta con tope lee el cuerpo (hasta 2 MB) antes de las dependencias: el 401
    va antes de leer (revisión E4 de T-4.1; antes un anónimo hacía leer y analizar 2 MB)."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        con_tope = super().get_route_handler()

        async def manejador(request: Request) -> Response:
            await limites.identidad_antes_de_leer(request)
            return await con_tope(request)

        return manejador


router_confirmar = APIRouter(route_class=RutaConfirmar)

PLAZO_SUBIDA_SEGUNDOS = 60.0  # 20 MB en 60 s ≈ 2,8 Mbit/s

LIMITES = subidas.Limites(
    max_archivo=importaciones.MAX_BYTES,
    mensaje_tamano="Tu carta pasa de 20 MB; súbela más ligera.",
    mensaje_campo="Envía tu carta como multipart/form-data en el campo `archivo`.",
)
limite_por_cabecera = subidas.limite_por_cabecera(LIMITES)


def _exigir_disponible() -> None:
    """Sin `ANTHROPIC_API_KEY` no es culpa del operador: 503 y nada se crea."""
    if not importacion_disponible():
        raise ErrorCarta("IMPORTACION_NO_DISPONIBLE", MENSAJE_NO_DISPONIBLE, 503)


async def importacion_del_operador(
    importacion_id: UUID,
    restaurante: Restaurante = Depends(restaurante_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> ImportacionMenu:
    return await importaciones.obtener(sesion, restaurante.id, importacion_id)


@router.post(
    "/restaurantes/{rid}/importaciones",
    response_model=ImportacionRespuesta,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(limite_por_cabecera)],
    responses={
        **creado("La importación `pendiente`", 202),
        **errores(400, 408, 409, 413, 415, 429),
        **error_503(
            "`IMPORTACION_NO_DISPONIBLE`: hoy no se pueden leer cartas. `ALMACEN_NO_DISPONIBLE`: "
            "no se pudo guardar el archivo. `SERVICIO_OCUPADO`, con `Retry-After`: hay demasiados "
            "archivos procesándose."
        ),
    },
    openapi_extra=subidas.cuerpo_multipart(
        "CartaImportada", "PDF (hasta 30 páginas), JPG o PNG de hasta 20 MB."
    ),
)
async def crear_importacion(
    request: Request,
    response: Response,
    clave: ClaveDelIntento = None,
    usuario: Usuario = Depends(operador_actual),
    restaurante: Restaurante = Depends(restaurante_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
    almacen: Almacen = Depends(obtener_almacen),
) -> ImportacionMenu:
    """Valida el archivo por su contenido, lo guarda en el bucket privado y crea la
    importación `pendiente` (AC-25.1). La lectura corre en segundo plano.

    Con la `Idempotency-Key` de un intento que ya la creó, devuelve ésa sin leer el archivo y no paga otra
    lectura (T-4.141); sin haberla creado y sin el archivo, el 422 `archivo_requerido` de siempre."""
    usuario_id, restaurante_id = usuario.id, restaurante.id

    async def la_que_ya_creo() -> ImportacionMenu | None:
        if clave is None:
            return None
        hecha = await importaciones.la_de_ese_intento(sesion, restaurante_id, clave)
        anotar(response, hecha is not None)
        return hecha

    if hecha := await la_que_ya_creo():
        return hecha
    try:
        _exigir_disponible()
        await importaciones.exigir_cupo(sesion, restaurante_id)  # 409 antes de leer el cuerpo
        await sesion.close()  # la conexión vuelve al pool mientras llega el cuerpo
        datos = await subidas.leer_archivo(request, LIMITES, PLAZO_SUBIDA_SEGUNDOS)
        alta = await importaciones.dar_de_alta(
            sesion, usuario_id, restaurante_id, datos, almacen, clave=clave
        )
    except ErrorCarta as error:
        # Otra petición del mismo intento pudo crearla mientras tanto, y hasta ser la que llenó el cupo: decirle
        # que no a ésta sería decir que no se hizo. Con un 404 el restaurante ya no es suyo y no se enseña nada.
        if error.http != 404 and (hecha := await la_que_ya_creo()):
            return hecha
        raise
    anotar(response, alta.repetida)
    procesador.despertar()
    return alta.importacion


@router.get(
    "/restaurantes/{rid}/importaciones/{importacion_id}", response_model=ImportacionRespuesta
)
async def consultar_importacion(
    importacion: ImportacionMenu = Depends(importacion_del_operador),
) -> ImportacionMenu:
    return importacion


@router_confirmar.post(
    "/restaurantes/{rid}/importaciones/{importacion_id}/confirmar",
    response_model=ImportacionRespuesta,
    responses=errores(400, 408, 409, 413),
)
async def confirmar_importacion(
    revisado: ConfirmarImportacion,
    importacion: ImportacionMenu = Depends(importacion_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> ImportacionMenu:
    """Crea las categorías y los platillos del borrador revisado (AC-25.3, INV-9)."""
    return await importaciones.confirmar(
        sesion,
        importacion.restaurante_id,
        importacion.id,
        revisado,
        no_lo_lleva=revisado.no_lo_lleva,
        que_lleva=revisado.que_lleva,
    )


@router.post(
    "/restaurantes/{rid}/importaciones/{importacion_id}/reintentar",
    response_model=ImportacionRespuesta,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        **errores(409, 429),
        **error_503("`IMPORTACION_NO_DISPONIBLE`: hoy no se pueden leer cartas."),
    },
)
async def reintentar_importacion(
    importacion: ImportacionMenu = Depends(importacion_del_operador),
    sesion: AsyncSession = Depends(get_db_session),
) -> ImportacionMenu:
    _exigir_disponible()
    resultado = await importaciones.reintentar(sesion, importacion.restaurante_id, importacion.id)
    procesador.despertar()
    return resultado


router.include_router(router_confirmar)
