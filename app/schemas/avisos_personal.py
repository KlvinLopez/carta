"""Los avisos al personal en turno (T-4.70, US-45, ADR-025 §10): lo que piden la tarjeta «Activar avisos» de la
app del personal y su worker. La dirección del navegador entra y nunca sale."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.avisos_dueno import Destino
from app.schemas.comun import Entrada, Esquema


class EsteAparato(Entrada):
    destino: Destino | None = Field(
        default=None, description="La suscripción de este navegador, si ya tiene una."
    )


class AvisosDelAparato(Esquema):
    """Si a este aparato le va a sonar una comanda sin atender."""

    recibe: bool = Field(
        description=(
            "Con la sesión que tiene abierta ahora y por la dirección que mandó. Es la misma regla con la "
            "que Carta decide a quién se lo manda."
        )
    )
    llave_publica: str | None = Field(
        description=(
            "`applicationServerKey` para suscribirse. Nula sólo al quitar con los avisos apagados."
        )
    )


class PruebaDelAparato(Esquema):
    """Cómo salió la de prueba."""

    salio: Literal["si", "quiza", "no", "ya_no_existe"] = Field(
        description="`ya_no_existe`: su navegador dejó de recibir y Carta quitó los avisos."
    )
