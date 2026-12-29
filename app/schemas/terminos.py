"""La aceptación de los términos (T-4.116, ADR-027 §6)."""

from __future__ import annotations

from datetime import datetime

from pydantic import Field

from app.schemas.comun import Esquema


class AceptacionDeTerminos(Esquema):
    """Qué versión se aceptó y cuándo, con la hora de la base. No dice quién."""

    version: int = Field(ge=1)
    aceptada_en: datetime


class TerminosDelRestaurante(Esquema):
    """Cómo está un restaurante con los términos, para su propietario."""

    falta: bool = Field(
        description="Falta aceptarlos: ninguno de sus dueños aceptó una versión igual o más nueva que la "
        "última que lo pide. No detiene nada (AC-49.19)."
    )
    version: int = Field(
        ge=1,
        description="La que vale hoy: la que se manda en `X-Carta-Acepto: terminos/<version>`.",
    )
    aceptada: AceptacionDeTerminos | None = Field(
        description="La más nueva que aceptó alguno de sus dueños. Mientras `falta`, es la que le sigue "
        "valiendo (AC-49.25); `null` si nadie ha aceptado ninguna."
    )
