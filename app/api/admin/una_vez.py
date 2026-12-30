"""`Idempotency-Key` en lo que crea el panel: el restaurante y las mesas (T-4.134), y los platillos, las categorías
y la lectura de una carta (T-4.141). 04_API_Spec §1.3.

La respuesta se pierde después del `commit()` y el panel repite: con la misma clave recibe lo que ya se
creó. Lo que se guarda y quién lo busca otra vez con la fila tomada, en `app.core.idempotencia`.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import Header, Response

from app.api.contrato import MAX_IDEMPOTENCY_KEY
from app.core.idempotencia import CABECERA_REPETICION

ClaveDelIntento = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        max_length=MAX_IDEMPOTENCY_KEY,
        description=(
            "Una clave por intento de crear. Mientras sea una de las tres últimas y tenga menos de 24 h, "
            "repetirla no crea nada: devuelve lo que ese intento ya creó, leído otra vez, con "
            "`Idempotent-Replay: true`, aunque el cuerpo o `X-Carta-Acepto` sean otros. Un rechazo no se "
            "guarda. Sin ella, cada petición crea."
        ),
    ),
]


def creado(que: str, estado: int = 201) -> dict[int | str, dict[str, Any]]:
    """El 2xx del contrato: lo que se creó, o lo que ya había creado la misma clave."""
    return {
        estado: {
            "description": (
                f"{que}. Con la misma `Idempotency-Key`, lo que ya se había creado, como está ahora, y la "
                f"cabecera `{CABECERA_REPETICION}: true`."
            )
        }
    }


def anotar(respuesta: Response, repetida: bool) -> None:
    if repetida:
        respuesta.headers[CABECERA_REPETICION] = "true"
