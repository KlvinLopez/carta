"""La llave de la mesa (T-4.22, Spec 004, US-42, ADR-021): lo que se ve y lo que se manda.

Contrato de toda la spec (como T-3.0): lo de aquí lo usan las rutas reales de T-4.22
(`POST /p/mesa/ver`, `POST /p/sesion/entrar` con la llave y `POST /p/mesa/agregar`) y las rutas
de contrato de T-4.23 («Dar entrada» en `/op` y en los pedidos del dueño, «No lo conozco» y
regresar una mesa marcada), que responden 404 hasta que T-4.23 las implementa.

Nada de aquí lleva datos del comensal (regla dura 10). Las cifras y el enlace del QR sólo salen
**una vez**, en la respuesta a quien da la llave: la base guarda su hash (AC-42.11).
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from app.db.models import CUPO_MAXIMO_LLAVE
from app.schemas.comun import Entrada, Esquema
from app.schemas.sesion import MAX_CODIGO_MESA

Variante = Literal["segura", "comoda"]


class RestauranteDeLaMesa(Esquema):
    nombre: str = Field(examples=["La Ceiba"])
    slug: str = Field(examples=["la-ceiba"], description="Para `GET /api/v1/p/menu/{slug}`.")


class VerMesa(Entrada):
    """`POST /p/mesa/ver`: el código que trae el QR impreso (`/m/{codigo_mesa}`)."""

    codigo_mesa: str = Field(
        min_length=1, max_length=MAX_CODIGO_MESA, examples=["Jx3k9QwLmN2pR7sT4vY8zA"]
    )


class MesaVista(Esquema):
    """Lo que ve quien escanea el QR de una mesa (AC-42.1): el menú y nada del estado de la mesa,
    la misma respuesta con la mesa libre, abierta, con la cuenta cerrada o con una llave en curso
    (AC-42.3)."""

    mesa_numero: int = Field(examples=[7])
    restaurante: RestauranteDeLaMesa
    abierto: bool = Field(
        description=(
            "`false` fuera del horario del restaurante (US-38): «estamos cerrados» y el menú; "
            "una llave vale igual, escanear no une a nadie (AC-42.26)."
        )
    )
    variante: Variante = Field(
        description=(
            "`segura`: sólo la llave mete a la mesa. `comoda`: «Unirme» sin llave mientras la "
            "mesa es nueva (AC-42.13); si ya no lo es, `entrar` responde `LLAVE_NECESARIA`."
        )
    )
    soy_comensal: bool = Field(
        description=(
            "La cookie es de un comensal que sigue en esta mesa: el teléfono la reanuda con "
            "`POST /p/sesion/entrar` sin llave."
        )
    )


class LlaveDada(Esquema):
    """La llave que se enseña en pantalla (AC-42.4, AC-42.5). **Sólo sale aquí y una vez**: ni
    las cifras ni el enlace se pueden volver a leer."""

    cifras: str = Field(
        pattern=r"^[0-9]{6}$", examples=["482913"], description="Se muestran «482 913»."
    )
    enlace: str = Field(
        examples=["https://carta.cooking/m/llave#<secreto>"],
        description=(
            "Lo que lleva el QR de la llave: abre Carta con la cámara del teléfono (lectura 3). "
            "El secreto va en el fragmento (`#`), que el navegador nunca manda: la pantalla lo "
            "pone en `llave` al unirse."
        ),
    )
    vence_en: datetime
    cupo: int = Field(ge=1, le=CUPO_MAXIMO_LLAVE, examples=[4])
    entradas: int = Field(ge=0, le=CUPO_MAXIMO_LLAVE, default=0, examples=[0])
    mesa_numero: int = Field(examples=[7])


class DarEntrada(Entrada):
    """«Dar entrada» (contrato para T-4.23, AC-42.4, AC-42.18): la sesión que el personal está
    viendo (nula con la mesa libre) y, si se ajustó antes de enseñarla, el cupo."""

    sesion_id: UUID | None = None
    cupo: int | None = Field(default=None, ge=1, le=CUPO_MAXIMO_LLAVE)
