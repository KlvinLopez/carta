"""Respuesta ASGI de una línea de avisos (`text/event-stream`, ADR-018, T-3.20).

Manda los trozos de `app.services.avisos.flujo` según salen, sin `Content-Length` ni búfer
(`Cache-Control: no-store, no-transform` y `X-Accel-Buffering: no`, para que ni el borde ni un
proxy la guarden). Vigila la desconexión del cliente: al irse, la línea se cierra y sale del
registro. Al apagar el worker (`--timeout-graceful-shutdown`), uvicorn cancela la tarea: antes
de soltarla se intenta cerrar el flujo en orden (el `retry: 3000` del `hola` hace que el
navegador vuelva solo). La usarán también `GET /op/eventos` (T-3.4) y `GET /admin/eventos`
(T-3.7).
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncGenerator, Callable

from starlette.responses import Response
from starlette.types import Receive, Scope, Send

CABECERAS_LINEA = {
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
}


class RespuestaLinea(Response):
    media_type = "text/event-stream"

    def __init__(self, flujo: AsyncGenerator[bytes, None], al_cortar: Callable[[], None]) -> None:
        # Sin `self.body` antes de `init_headers`: así Starlette no pone `Content-Length: 0`.
        self.status_code = 200
        self.background = None
        self.flujo = flujo
        self.al_cortar = al_cortar
        self.init_headers(CABECERAS_LINEA)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:

        async def vigilar() -> None:
            while (await receive())["type"] != "http.disconnect":
                pass
            self.al_cortar()

        vigia = asyncio.create_task(vigilar(), name="linea-desconexion")
        terminada = False
        try:
            await send({"type": "http.response.start", "status": 200, "headers": self.raw_headers})
            async for trozo in self.flujo:
                await send({"type": "http.response.body", "body": trozo, "more_body": True})
            await send({"type": "http.response.body", "body": b"", "more_body": False})
            terminada = True
        except asyncio.CancelledError:
            if not terminada:
                with contextlib.suppress(Exception):
                    await send({"type": "http.response.body", "body": b"", "more_body": False})
            raise
        finally:
            vigia.cancel()
            self.al_cortar()
            await self.flujo.aclose()
