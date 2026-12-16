"""Tope y plazo del cuerpo de toda petición, antes de analizarlo (T-4.1, revisión de T-1.2 (b)).

FastAPI lee y analiza el cuerpo JSON entero **antes** de cualquier dependencia: sin un tope
previo, un anónimo hacía que la API leyera y analizara 20 MB de JSON en `POST /admin/restaurantes`
antes del 401 (revisión de T-4.1, A1: el pico de memoria del proceso pasaba de 178 a 709 MB con
un solo cuerpo), y con `Content-Length: 100` y 2 bytes la conexión quedaba colgada sin plazo (A2).
Las rutas del comensal y del personal ya cortan antes de leer en su clase de ruta (`RutaComensal`,
`RutaOp`: 16 KiB y 10 s); `/admin` no comparte una clase de ruta (las subidas leen el cuerpo
ellas mismas), así que el tope y el plazo de cada ruta los decide aquí una **política**
(`Tope` por método y ruta, `app.api.topes.tope_de`):

1. `Content-Length` mayor que el tope → 413 con la envoltura, **sin leer nada**. Un
   `Content-Length` que no es un número, o repetido → 400.
2. Sin `Content-Length` (*chunked*) o con uno mentiroso, cuenta los bytes que entrega: al pasar
   del tope deja de leer, le dice a la aplicación que el cliente se fue (`http.disconnect`) y la
   respuesta que ésta intente se cambia por el 413 con la envoltura.
3. Con plazo, si el cuerpo no termina de llegar a tiempo, lo mismo con 408
   `SUBIDA_INCOMPLETA`. El plazo arranca en la primera lectura y sólo corre mientras falta
   cuerpo: una línea de avisos que se queda esperando la desconexión no lo gasta.

Donde una ruta tiene su propio tope (las subidas multipart, confirmar una importación), la
política le da uno **estrictamente mayor** (más `MARGEN`) y un plazo mayor: el 413 y el 408 de
la ruta, con su mensaje y su `max_bytes`, siguen saliendo igual (A3), y éste sólo atiende lo que
la ruta no debería recibir. El código es el mismo de los topes de cada ruta
(`ARCHIVO_EXCEDE_LIMITE`): el panel ya lo conoce.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errores import ErrorCarta, responder_error

MENSAJE_EXCEDIDO = "La petición es demasiado grande."
MENSAJE_PLAZO = "La petición tardó demasiado; inténtalo de nuevo."


@dataclass(frozen=True)
class Tope:
    maximo: int
    plazo: float | None = None  # segundos desde que llega la petición; None = sin plazo


Politica = Callable[[str, str], Tope]


def excedido(maximo: int) -> ErrorCarta:
    return ErrorCarta("ARCHIVO_EXCEDE_LIMITE", MENSAJE_EXCEDIDO, 413, {"max_bytes": maximo})


def vencido() -> ErrorCarta:
    return ErrorCarta("SUBIDA_INCOMPLETA", MENSAJE_PLAZO, 408)


class MiddlewareTopeCuerpo:
    def __init__(self, app: ASGIApp, politica: Politica) -> None:
        self.app = app
        self.politica = politica

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        tope = self.politica(scope.get("method", ""), scope.get("path", ""))
        declarados = [v for k, v in scope.get("headers", []) if k.lower() == b"content-length"]
        if declarados:
            texto = declarados[0].strip()
            if len(declarados) > 1 or not texto.isdigit():
                await responder_error(
                    scope,
                    receive,
                    send,
                    ErrorCarta("PAYLOAD_INVALIDO", "Content-Length inválido.", 400),
                )
                return
            if int(texto) > tope.maximo:
                await responder_error(scope, receive, send, excedido(tope.maximo))
                return

        bucle = asyncio.get_running_loop()
        # El plazo arranca en la **primera lectura** del cuerpo, no al llegar la petición
        # (revisión E2): en las subidas la ruta autentica y consulta antes de leer, y con
        # `Expect: 100-continue` el cliente no manda nada hasta esa lectura.
        vence: float | None = None
        leidos = 0
        completo = False
        fallo: ErrorCarta | None = None
        respondido = False
        tomado = False

        async def recibir() -> Message:
            nonlocal leidos, completo, fallo, vence
            if fallo is not None:
                return {"type": "http.disconnect"}
            if vence is None and tope.plazo is not None and not completo:
                vence = bucle.time() + tope.plazo
            if completo or vence is None:
                mensaje = await receive()
            else:
                try:
                    async with asyncio.timeout_at(vence):
                        mensaje = await receive()
                except TimeoutError:
                    fallo = vencido()
                    return {"type": "http.disconnect"}
            if mensaje["type"] == "http.request":
                leidos += len(mensaje.get("body", b""))
                if leidos > tope.maximo:
                    fallo = excedido(tope.maximo)
                    return {"type": "http.disconnect"}
                if not mensaje.get("more_body", False):
                    completo = True
            return mensaje

        async def enviar(mensaje: Message) -> None:
            nonlocal respondido, tomado
            if mensaje["type"] == "http.response.start" and not respondido:
                respondido = True
                if fallo is not None:
                    # La aplicación responde a un «cliente que se fue» (400, 408…): la
                    # respuesta verdadera es el 413 o el 408 de aquí.
                    tomado = True
                    await responder_error(scope, receive, send, fallo)
                    return
            if tomado:
                return
            await send(mensaje)

        await self.app(scope, recibir, enviar)
        if fallo is not None and not respondido:
            await responder_error(scope, receive, send, fallo)
