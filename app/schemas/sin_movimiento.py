"""Los tiempos y los sonidos de una mesa sin movimiento (T-4.55, registro A4; AC-30.6, AC-30.15).

Cuatro zonas, siempre en este orden y contadas desde la última acción de la mesa: amarillo, rojo,
revisar y cerrar primero. El verde no se configura: es lo que hay antes del amarillo y nunca suena.
El orden lo comprueba `app.services.sin_movimiento` contra lo que ya está guardado (un `PATCH` puede
traer un solo tiempo); aquí sólo se valida cada valor por separado.
"""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import BeforeValidator, Field, StrictBool, WithJsonSchema, model_validator
from pydantic_core import PydanticCustomError

from app.schemas.comun import Entrada, Esquema

# El máximo es un supuesto del brief de T-4.55; lo repite `ck_ajuste_orden` (migración `0017`).
MAX_MINUTOS = 720
MENSAJE_MINUTOS = f"Escribe los minutos con un número entero, de 1 a {MAX_MINUTOS}."


def sin_default(esquema: dict[str, Any]) -> None:
    """`json_schema_extra` de un campo opcional que no publica su `default`: el servidor siempre lo
    manda (o, en un cuerpo parcial, faltar no es lo mismo que mandar `null`) y los tipos del
    frontend lo dejan opcional."""
    esquema.pop("default", None)


def _minutos(valor: object) -> object:
    """Un entero de JSON de 1 a `MAX_MINUTOS`: ni `null`, ni `true`, ni `"30"`, ni `30.0`. El mensaje
    lo lee el dueño, así que dice lo mismo que la pantalla y no el texto en inglés de Pydantic."""
    if type(valor) is not int or not 1 <= valor <= MAX_MINUTOS:
        raise PydanticCustomError("minutos", MENSAJE_MINUTOS)  # type: ignore[arg-type]
    return valor


# Con `None` sólo para decir «no vino»: mandar `null` es un error más de `_minutos`.
Minutos = Annotated[
    int | None,
    BeforeValidator(_minutos),
    WithJsonSchema({"type": "integer", "minimum": 1, "maximum": MAX_MINUTOS}),
]


# Lo mismo: el contrato no ofrece `null`, y mandarlo lo rechaza `SonidosCambios._sin_nulos`.
Sonido = Annotated[StrictBool | None, WithJsonSchema({"type": "boolean"})]


class SonidosPorZona(Esquema):
    """Qué zonas suenan en la app del personal. De fábrica, sólo revisar."""

    amarillo: bool = Field(examples=[False])
    rojo: bool = Field(examples=[False])
    revisar: bool = Field(examples=[True])
    cerrar_primero: bool = Field(examples=[False])


class MesasSinMovimiento(Esquema):
    """Desde cuántos minutos sin acciones empieza cada zona, y cuáles suenan."""

    amarillo_min: int = Field(examples=[20])
    rojo_min: int = Field(examples=[40])
    revisar_min: int = Field(examples=[80])
    cerrar_primero_min: int = Field(examples=[120])
    sonidos: SonidosPorZona


class SonidosCambios(Entrada):
    """`PATCH` parcial: sólo cambia el sonido de las zonas que vienen."""

    amarillo: Sonido = Field(default=None, json_schema_extra=sin_default)
    rojo: Sonido = Field(default=None, json_schema_extra=sin_default)
    revisar: Sonido = Field(default=None, json_schema_extra=sin_default)
    cerrar_primero: Sonido = Field(default=None, json_schema_extra=sin_default)

    @model_validator(mode="after")
    def _sin_nulos(self) -> SonidosCambios:
        for campo in self.model_fields_set:
            if getattr(self, campo) is None:
                raise ValueError(f"{campo} no puede ser nulo")
        return self


class MesasSinMovimientoCambios(Entrada):
    """`PATCH` parcial: sólo cambia lo que viene. Los tiempos se comparan entre sí con los que ya
    están guardados: amarillo < rojo < revisar < cerrar primero, sin iguales (422 si no)."""

    amarillo_min: Minutos = Field(default=None, examples=[20], json_schema_extra=sin_default)
    rojo_min: Minutos = Field(default=None, examples=[40], json_schema_extra=sin_default)
    revisar_min: Minutos = Field(default=None, examples=[80], json_schema_extra=sin_default)
    cerrar_primero_min: Minutos = Field(default=None, examples=[120], json_schema_extra=sin_default)
    sonidos: SonidosCambios | None = None

    @model_validator(mode="after")
    def _sin_nulos(self) -> MesasSinMovimientoCambios:
        if "sonidos" in self.model_fields_set and self.sonidos is None:
            raise ValueError("sonidos no puede ser nulo")
        return self
