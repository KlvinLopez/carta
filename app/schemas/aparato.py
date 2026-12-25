"""Aparatos autorizados del personal (T-3.27, Spec 003, ADR-019): el contrato de T-3.28 (panel
del dueño) y de T-3.29 (pantalla del aparato sin autorizar).

- **Aparato** (`/api/v1/op/aparatos/codigo`, sin credencial de aparato): `POST` pide un código de
  un solo uso que vence a los 10 min (AC-41.1) y pone la cookie de espera
  `carta_aparato_codigo`; `GET` pregunta cada 5 s, sólo con la pantalla visible, si el dueño ya
  lo aprobó (AC-41.2). Al aprobarse responde `autorizado` y pone la cookie `carta_aparato`.
- **Dueño** (`/api/v1/admin/restaurantes/{rid}/aparatos`, sólo el `propietario`, AC-41.10):
  aprobar con el código y un nombre, listar (con cuántos códigos esperan), renombrar, dar de
  baja (AC-41.6) y descartar los códigos pendientes.
- **«Usar este teléfono»** (T-4.64): el dueño pide un enlace de un solo uso para el teléfono que tiene
  en la mano (`POST …/aparatos/pase`) y ese teléfono lo mira y lo canjea en `/op/aparatos/pase`, sin
  credencial de aparato y con el secreto en el cuerpo (AC-41.15 a AC-41.17).
- El resto de `/op` responde 403 `APARATO_NO_AUTORIZADO` a un aparato sin autorizar para ese
  restaurante, sea cual sea el motivo (AC-41.3, AC-41.9, AC-41.11), y la línea `/op/eventos`
  termina con `fin` y motivo `aparato_no_autorizado` (AC-41.5).

Ni el código ni la credencial del aparato salen en ninguna respuesta de lectura: el código sólo
en la respuesta que lo crea (a quien lo va a mostrar); la credencial, sólo en `Set-Cookie`; el
secreto del enlace, sólo en la respuesta que lo crea.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from app.schemas.comun import Entrada, Esquema, Nombre40

NombreAparato = Nombre40


class PedirCodigoAparato(Entrada):
    """`POST /op/aparatos/codigo`: el restaurante cuya entrada del personal abrió el aparato."""

    slug: str = Field(min_length=1, max_length=100, examples=["la-ceiba"])


class CodigoAparatoRespuesta(Esquema):
    """El código para mostrar (y su QR, que arma la pantalla). Vence en `vence_en`; pregunta
    cada `consulta_cada_s` segundos mientras la pantalla se ve."""

    codigo: str = Field(pattern=r"^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$", examples=["K7QM-3XRA"])
    vence_en: datetime
    consulta_cada_s: int = Field(examples=[5])


class RestauranteDelAparato(Esquema):
    nombre: str
    slug: str


class EstadoCodigoAparato(Esquema):
    """`GET /op/aparatos/codigo`: `pendiente` hasta que el dueño lo apruebe; `autorizado`, con la
    cookie del aparato en la respuesta y el restaurante para ir a su entrada (se repite igual
    durante 10 min tras la aprobación, por si la respuesta se perdió).
    Vencido, usado o sin cookie de espera: 410 `CODIGO_VENCIDO` (pide uno nuevo)."""

    estado: Literal["pendiente", "autorizado"]
    vence_en: datetime | None = None
    restaurante: RestauranteDelAparato | None = None


class AprobarAparato(Entrada):
    """`POST /admin/restaurantes/{rid}/aparatos`: el código que muestra el aparato (con o sin
    guion, sin distinguir mayúsculas) y el nombre que le pone el dueño."""

    codigo: Annotated[str, StringConstraints(min_length=1, max_length=20)] = Field(
        examples=["K7QM-3XRA"]
    )
    nombre: NombreAparato = Field(examples=["Tablet de la barra"])


class RenombrarAparato(Entrada):
    nombre: NombreAparato = Field(examples=["Teléfono de Marisol"])


class PersonaDelAparato(Esquema):
    id: UUID
    nombre: str


class AparatoRespuesta(Esquema):
    """Un aparato autorizado (AC-41.6): cuándo se autorizó, cuándo se usó por última vez, quién
    entró por última vez y cuándo vence si no se usa (3 días sin usarse, AC-41.11)."""

    id: UUID
    nombre: str
    autorizado_en: datetime
    ultimo_uso_en: datetime
    vence_en: datetime
    ultima_persona: PersonaDelAparato | None = None


class AparatosRespuesta(Esquema):
    aparatos: list[AparatoRespuesta]
    maximo: int = Field(examples=[20], description="Tope de aparatos autorizados (AC-41.8).")
    pendientes: int = Field(
        examples=[0],
        description=(
            "Códigos que esperan aprobación; con alguno, el panel ofrece descartarlos "
            "(`POST .../aparatos/codigos/descartar`)."
        ),
    )


class PaseAparatoRespuesta(Esquema):
    """`POST /admin/restaurantes/{rid}/aparatos/pase`: a dónde va este teléfono para quedar autorizado. Vale
    una vez y hasta `vence_en`, y no se vuelve a enseñar. El secreto va detrás del `#`, que el navegador no
    manda a ningún servidor."""

    enlace: str = Field(examples=["https://carta.example/staff/la-ceiba#pase=…"])
    vence_en: datetime


class PresentarPase(Entrada):
    """`POST /op/aparatos/pase/mirar` y `/canjear`: lo que traía el enlace y la entrada en la que se abrió.
    Los dos son texto libre a propósito: algo mal formado contesta lo mismo que algo vencido, no un 422."""

    pase: str
    slug: str = Field(examples=["la-ceiba"])


class PaseMiradoRespuesta(Esquema):
    """Lo que hace falta para preguntar «¿Usar este teléfono en La Ceiba?». Mirar no gasta el enlace."""

    restaurante: RestauranteDelAparato
    ya_autorizado: bool = Field(
        description="Este teléfono ya opera este restaurante: no hay nada que preguntar."
    )
    dejara_de_servir_en: str | None = Field(
        default=None,
        examples=["El Farolito"],
        description="El otro restaurante en el que este teléfono dejaría de servir (AC-41.17).",
    )


class PaseCanjeadoRespuesta(Esquema):
    """El teléfono quedó autorizado: la cookie del aparato va en la respuesta. Falta el PIN."""

    restaurante: RestauranteDelAparato
