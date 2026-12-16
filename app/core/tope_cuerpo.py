"""Tope global del cuerpo de toda petición, antes de analizarlo (T-4.1, revisión de T-1.2 (b)).

Las rutas con cuerpo grande ya tienen su propio tope (`RutaComensal` y `RutaOp`, 16 KiB; las
subidas multipart, 15 y 20 MB; confirmar una importación, 2 MB; `app.api.admin.subidas`). Las
demás rutas JSON de `/admin` usan la clase de ruta de FastAPI, que **lee el cuerpo entero antes
de cualquier dependencia**: sin esto un anónimo podía mandar cientos de MB a
`POST /admin/restaurantes` y la API los leía antes del 401. Este middleware pone el techo para
toda la aplicación, también para rutas que no existen:

1. `Content-Length` mayor que `maximo` → 413 con la envoltura, **sin leer nada**. Un
   `Content-Length` que no es un número → 400.
2. Sin `Content-Length` (*chunked*) o con uno mentiroso, cuenta los bytes que entrega: al pasar
   de `maximo` deja de leer, le dice a la aplicación que el cliente se fue (`http.disconnect`)
   y la respuesta que ésta intente se cambia por el 413 con la envoltura.

El código es el mismo de los topes de cada ruta (`ARCHIVO_EXCEDE_LIMITE`): el panel ya lo
conoce. `maximo` es el cuerpo legítimo más grande de la API (la importación de la carta con su margen
multipart, `app.main`): ningún tope propio queda por encima, así que los 413 de cada ruta (con
su mensaje) siguen saliendo igual y éste sólo atiende lo que ninguna ruta debería recibir.
"""

from __future__ import annotations

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errores import ErrorCarta, responder_error

MENSAJE_EXCEDIDO = "La petición es demasiado grande."


def excedido(maximo: int) -> ErrorCarta:
    return ErrorCarta("ARCHIVO_EXCEDE_LIMITE", MENSAJE_EXCEDIDO, 413, {"max_bytes": maximo})


class MiddlewareTopeCuerpo:
    def __init__(self, app: ASGIApp, maximo: int) -> None:
        self.app = app
        self.maximo = maximo

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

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
            if int(texto) > self.maximo:
                await responder_error(scope, receive, send, excedido(self.maximo))
                return

        leidos = 0
        pasado = False
        respondido = False
        tomado = False

        async def recibir() -> Message:
            nonlocal leidos, pasado
            if pasado:
                return {"type": "http.disconnect"}
            mensaje = await receive()
            if mensaje["type"] == "http.request":
                leidos += len(mensaje.get("body", b""))
                if leidos > self.maximo:
                    pasado = True
                    return {"type": "http.disconnect"}
            return mensaje

        async def enviar(mensaje: Message) -> None:
            nonlocal respondido, tomado
            if mensaje["type"] == "http.response.start" and not respondido:
                respondido = True
                if pasado:
                    # La aplicación responde a un «cliente que se fue» (400, 408…): la
                    # respuesta verdadera es el 413.
                    tomado = True
                    await responder_error(scope, receive, send, excedido(self.maximo))
                    return
            if tomado:
                return
            await send(mensaje)

        await self.app(scope, recibir, enviar)
        if pasado and not respondido:
            await responder_error(scope, receive, send, excedido(self.maximo))
