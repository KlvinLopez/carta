"""Dar de baja un restaurante, volver a abrirlo y descargar su carta (T-4.47, US-44, ADR-024).

Sólo el `propietario`: a cualquier otro operador, el 404 de un restaurante que no existe. Son las
únicas rutas del panel que alcanzan un restaurante apagado, y sólo si lo apagó su dueño: la baja
repetida, la lista, volver a abrir y la carta de una baja. `restaurante_del_operador` y las demás
siguen sin verlo. La lógica vive en `app.services.bajas`, sin FastAPI.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import (
    DuenoActual,
    dueno_del_restaurante,
    identidad_firebase,
    no_encontrado,
    operador_actual,
)
from app.api.admin.limites import contar_carta
from app.core import observabilidad
from app.core.firebase import IdentidadFirebase
from app.db import Usuario, get_db_session
from app.schemas.baja import BajaRespuesta, BajasRespuesta, DarDeBaja
from app.schemas.comun import errores
from app.services import bajas, carta_csv
from app.services.aviso_de_baja import AvisadorDeBajas, obtener_avisador

router = APIRouter()

UN_CSV: dict[int | str, dict[str, Any]] = {
    200: {
        "content": {"text/csv": {"schema": {"type": "string"}}},
        "description": "La carta: una fila por platillo, en UTF-8 con BOM.",
    }
}


async def restaurante_abierto_o_no_del_propietario(
    rid: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> UUID:
    """El id, si quien pregunta es su propietario, **esté abierto o no**. Sólo para dar la baja."""
    if not await bajas.es_propietario(sesion, usuario.id, rid):
        raise no_encontrado()
    observabilidad.etiquetar_restaurante(rid)
    return rid


async def baja_del_propietario(
    baja_id: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> bajas.Baja:
    baja = await bajas.propia(sesion, usuario.id, baja_id)
    observabilidad.etiquetar_restaurante(baja.restaurante_id)
    return baja


def _archivo(contenido: bytes, slug: str) -> Response:
    return Response(
        content=contenido,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{carta_csv.nombre_de_archivo(slug)}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post(
    "/restaurantes/{rid}/baja", response_model=BajaRespuesta, responses=errores(403, 409, 503)
)
async def dar_de_baja(
    datos: DarDeBaja,
    rid: UUID = Depends(restaurante_abierto_o_no_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    sesion: AsyncSession = Depends(get_db_session),
    avisador: AvisadorDeBajas = Depends(obtener_avisador),
) -> BajaRespuesta:
    """Apaga el restaurante en el momento, sin borrar nada, y avisa por correo (AC-44.1, AC-44.7).
    Repetirla devuelve la misma baja, sin otro correo.

    403 `ENTRA_OTRA_VEZ` si hace más de 5 minutos que la persona entró con su cuenta: la sesión sigue
    viva, sólo hay que volver a autenticarse y repetir la petición con el token nuevo (AC-44.3). 409
    `NOMBRE_NO_COINCIDE` (AC-44.4); `MESAS_ABIERTAS`, con sus números en `detalles.mesas` (AC-44.5); y
    `REABIERTO_HACE_POCO`, con `detalles.puede_desde` (AC-44.11). 503 `SERVICIO_OCUPADO` si otra
    operación retiene el restaurante. Ninguno cambia nada."""
    baja, aviso = await bajas.dar_de_baja(
        sesion, usuario.id, rid, nombre=datos.nombre, entro_en=identidad.entro_en
    )
    if aviso is not None:
        avisador.avisar(aviso, identidad.correo)
    return BajaRespuesta.model_validate(baja)


@router.get("/bajas", response_model=BajasRespuesta)
async def listar_bajas(
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> BajasRespuesta:
    """Los restaurantes dados de baja que son suyos (AC-44.9). Uno que suspendió Carta no sale."""
    return BajasRespuesta(
        bajas=[BajaRespuesta.model_validate(b) for b in await bajas.listar(sesion, usuario.id)]
    )


@router.post("/bajas/{baja_id}/reabrir", response_model=BajaRespuesta, responses=errores(503))
async def reabrir(
    baja: bajas.Baja = Depends(baja_del_propietario),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> BajaRespuesta:
    """Vuelve a abrir el restaurante como estaba (AC-44.10). No pide entrar otra vez. Repetirlo
    contesta lo mismo si sigue abierto; si lo suspendió Carta, 404."""
    return BajaRespuesta.model_validate(await bajas.reabrir(sesion, usuario.id, baja.id))


@router.get("/restaurantes/{rid}/carta.csv", response_class=Response, responses=UN_CSV)
async def descargar_carta(
    _limite: None = Depends(contar_carta),
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """La carta en un archivo que abre Excel (AC-44.23): categoría, platillo, descripción, precio,
    alérgenos y etiquetas, sin lo dado de baja. Con la de una baja, como mucho 10 por minuto y
    operador (429)."""
    restaurante = dueno.restaurante
    return _archivo(await carta_csv.carta_en_csv(sesion, restaurante.id), restaurante.slug)


@router.get("/bajas/{baja_id}/carta.csv", response_class=Response, responses=UN_CSV)
async def descargar_carta_de_una_baja(
    _limite: None = Depends(contar_carta),
    baja: bajas.Baja = Depends(baja_del_propietario),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """La misma carta, mientras el restaurante esté dado de baja (AC-44.23). Ya abierto, 404: se
    descarga por la ruta del restaurante. Cuenta en el mismo límite (429)."""
    if not baja.apagado:
        raise no_encontrado()
    return _archivo(await carta_csv.carta_en_csv(sesion, baja.restaurante_id), baja.slug)
