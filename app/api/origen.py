"""Guarda de origen de las escrituras del personal (T-3.4) y del comensal (T-4.1).

`SameSite=Lax` no frena una petición *same-site* (otro subdominio del mismo sitio) ni un
`POST` sin cuerpo que llega desde un formulario de otro sitio con una navegación de primer
nivel (revisión de T-3.4, B3; decisión de Calvin del 16 de diciembre para el comensal, fila de
04 §11). En los métodos que escriben, una petición con `Sec-Fetch-Site` distinto de
`same-origin`, o con un `Origin` que no es el de la app (`https://{DOMINIO}`; en desarrollo y
pruebas también `http://` y `http://localhost` o `http://127.0.0.1` con cualquier puerto),
recibe 403 `ORIGEN_NO_PERMITIDO` antes de leer nada. Sin esas cabeceras (clientes viejos,
pruebas) pasa: los navegadores actuales las mandan, y el teléfono y la app del personal
llaman a la API del propio origen con `fetch` (o `sendBeacon`), que las manda como
`same-origin`.
"""

from __future__ import annotations

import re

from fastapi import Request

from app.core.config import settings
from app.core.errores import ErrorCarta

METODOS_SEGUROS = frozenset({"GET", "HEAD", "OPTIONS"})
# En desarrollo y pruebas la app corre en cualquier puerto local (uvicorn, Vite en el 5173):
# la propia PWA manda `Origin: http://localhost:<puerto>` (segunda ronda de T-3.4, B1).
ORIGEN_LOCAL = re.compile(r"http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?")
MENSAJE_ORIGEN = "Esta acción sólo se puede hacer desde la app de Carta."


def origenes_permitidos() -> frozenset[str]:
    origenes = {f"https://{settings.DOMINIO}"}
    if settings.ENTORNO in ("desarrollo", "pruebas"):
        origenes.add(f"http://{settings.DOMINIO}")
    return frozenset(origenes)


def origen_permitido(origen: str) -> bool:
    if origen in origenes_permitidos():
        return True
    return (
        settings.ENTORNO in ("desarrollo", "pruebas") and ORIGEN_LOCAL.fullmatch(origen) is not None
    )


def comprobar_origen(request: Request) -> None:
    """403 `ORIGEN_NO_PERMITIDO` a una escritura que no viene de la propia app."""
    if request.method in METODOS_SEGUROS:
        return
    sitio = request.headers.get("sec-fetch-site")
    origen = request.headers.get("origin")
    if (sitio is not None and sitio != "same-origin") or (
        origen is not None and not origen_permitido(origen)
    ):
        raise ErrorCarta("ORIGEN_NO_PERMITIDO", MENSAJE_ORIGEN, 403)


__all__ = ["METODOS_SEGUROS", "comprobar_origen", "origen_permitido", "origenes_permitidos"]
