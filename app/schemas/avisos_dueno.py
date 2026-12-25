"""Los avisos al teléfono del dueño (T-4.59, US-45, ADR-025): lo que piden el panel, la página de avisos del
iPhone y su worker. **La dirección de un teléfono entra y nunca sale**, y ningún error la repite."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from app.schemas.comun import Entrada, Esquema

# Sin forma: si sirve lo decide `app.core.webpush`, y una mala contesta lo mismo que una ajena.
Destino = Annotated[
    str,
    StringConstraints(min_length=1, max_length=2048),
    Field(description="`endpoint` de la suscripción del navegador. Es un secreto."),
]


class SuscripcionNavegador(Entrada):
    """Lo que da `PushManager.subscribe()`."""

    destino: Destino
    p256dh: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    auth: Annotated[str, StringConstraints(min_length=1, max_length=100)]


class DestinoNavegador(Entrada):
    destino: Destino


class CodigoEscrito(Entrada):
    codigo: Annotated[str, StringConstraints(min_length=1, max_length=40)] = Field(
        description="Como se lee en el iPhone; con o sin guion, en mayúsculas o minúsculas.",
        examples=["K7QM-4TXR"],
    )


class NumeroEscrito(Entrada):
    numero: Annotated[str, StringConstraints(pattern=r"^[0-9]{2}$")] = Field(examples=["47"])


class AcuseEntrada(Entrada):
    acuse: Annotated[str, StringConstraints(min_length=1, max_length=1000)] = Field(
        description="El que venía cifrado dentro del aviso."
    )


class LlavePublica(Esquema):
    """`GET /admin/avisos/llave`."""

    llave_publica: str = Field(description="`applicationServerKey` para suscribirse.")


class CodigoRespuesta(Esquema):
    """`POST /admin/avisos/codigo`. No se vuelve a enseñar."""

    codigo: str = Field(examples=["K7QM-4TXR"])
    vence_en_s: int


class SigoRespuesta(Esquema):
    conectado: bool


class TelefonoRespuesta(Esquema):
    id: UUID
    clase: Literal["android", "iphone"]
    estado: Literal["conectado", "ya_no_recibe", "espera_numero", "espera_confirmacion"] = Field(
        description=(
            "`espera_numero`: al iPhone le llegó una de prueba con un número y falta escribirlo; "
            "`espera_confirmacion`: el Android todavía no confirma la suya; `ya_no_recibe`: hay que "
            "activarlo otra vez."
        )
    )
    conectado_en: datetime | None
    confirmado_en: datetime | None = Field(
        description="La última vez que enseñó un aviso. Cambia cuando llega la de prueba."
    )


class AvisosRespuesta(Esquema):
    """`GET /admin/avisos`: los teléfonos de la persona que pregunta, no los del restaurante."""

    llave_publica: str | None = Field(
        description=(
            "`applicationServerKey` para suscribirse. Nula con los avisos apagados: no se puede activar ni "
            "probar ninguno, y quitarlos sí. Entonces un `conectado` no recibe nada, pero suena otra vez en "
            "cuanto se enciendan."
        )
    )
    maximo: int = Field(description="Cuántos teléfonos conectados puede tener.")
    telefonos: list[TelefonoRespuesta]


class PruebaRespuesta(Esquema):
    """Cómo salió la de prueba. Que llegó se sabe cuando cambia `confirmado_en`."""

    salio: Literal["si", "quiza", "no", "ya_no_existe"] = Field(
        description="`ya_no_existe`: su navegador dejó de recibir y Carta quitó el teléfono."
    )
    telefono: TelefonoRespuesta | None


class EsteTelefono(Esquema):
    """Si el teléfono que pregunta es de esta persona y sigue conectado."""

    conectado: bool
    telefono_id: UUID | None
