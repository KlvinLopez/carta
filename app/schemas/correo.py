"""El correo comprobado (T-4.58, US-45, ADR-025 §7): lo que ve Ajustes y lo que pide la página del enlace."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from app.schemas.comun import Entrada, Esquema

EstadoDelCorreo = Literal[
    "vacio",
    "no_sirve",
    "de_la_cuenta",
    "comprobado",
    "falta",
    "esperando",
    "sin_saber",
    "rechazado",
]


class CorreoRespuesta(Esquema):
    """`GET /admin/restaurantes/{rid}/correo`: si al correo de Ajustes le llegan avisos."""

    correo: str | None = Field(description="El guardado en Ajustes.")
    estado: EstadoDelCorreo = Field(
        description=(
            "`de_la_cuenta` y `comprobado`: le llegan avisos. `falta`: hay que mandar el correo del "
            "botón; `esperando`: ya se mandó; `sin_saber`: no se sabe si salió, y repetirlo no gasta "
            "otro; `rechazado`: quien lo recibe dijo que no es para él; `no_sirve`: no es una "
            "dirección. Quien no es el dueño sólo ve `vacio`, `no_sirve`, `comprobado` o `falta`."
        )
    )
    puede_cambiarlo: bool = Field(description="Sólo el dueño lo cambia y pide comprobarlo.")
    puede_mandar: bool = Field(description="Si Carta tiene cómo mandar correos ahora.")
    reintentar_en_s: int = Field(
        ge=0,
        description="Con uno recién mandado: segundos hasta que pedir otra vez vuelva a mandar algo.",
    )
    puede_desde: datetime | None = Field(
        description="Hoy ya no caben más: desde cuándo se puede pedir otro."
    )


# Sin forma: uno mal copiado es tan desconocido como uno inventado, y los dos dan el mismo 404.
Pase = Annotated[str, StringConstraints(min_length=1, max_length=200)]


class PaseDelEnlace(Entrada):
    """Lo que va después de `#` en el enlace del correo."""

    pase: Pase


class EnlaceRespuesta(Esquema):
    """`POST /admin/correo/ver`. No cambia nada."""

    restaurante: str | None = Field(
        description=(
            "El restaurante que quiere avisar en ese correo, entre comillas. `null`: el enlace ya no "
            "sirve para decir que sí, pero todavía sirve para decir que no."
        ),
        examples=["«La Ceiba»"],
    )
