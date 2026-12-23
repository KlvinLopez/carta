"""Dar de baja un restaurante y volver a abrirlo (T-4.47, US-44, ADR-024): el contrato de T-4.48.

Todo es del propietario; a cualquier otro operador, el 404 de un restaurante que no existe. Mientras
esté dado de baja, el restaurante no sale en `GET /admin/restaurantes` y sus rutas de siempre dan
404: se le encuentra en `GET /admin/bajas`.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import Field

from app.schemas.comun import Entrada, Esquema


class DarDeBaja(Entrada):
    """`POST /admin/restaurantes/{rid}/baja`: el nombre del restaurante, escrito por la persona. No
    cuentan las mayúsculas, los acentos ni los espacios de más (AC-44.4)."""

    nombre: str = Field(min_length=1, max_length=400, examples=["la ceiba"])


class BajaRespuesta(Esquema):
    """Una baja. Sin `deshecha_en`, el restaurante sigue apagado y `id` sirve para volver a abrirlo y
    para descargar su carta."""

    id: UUID
    restaurante_id: UUID
    nombre: str = Field(description="El nombre del restaurante.", examples=["La Ceiba"])
    pedida_en: datetime
    deshecha_en: datetime | None = Field(
        default=None, description="Cuándo se volvió a abrir; `null` mientras esté dado de baja."
    )


class BajasRespuesta(Esquema):
    """`GET /admin/bajas`: los restaurantes que la persona dio de baja y siguen apagados, el más
    reciente primero (AC-44.9)."""

    bajas: list[BajaRespuesta]
