"""Middleware ASGI de `request_id` y línea de log por petición.

- Lee `X-Request-ID` si viene (y es sano); si no, genera uno.
- Lo deja en `request.state.request_id`, en la variable de contexto del registro y en la
  cabecera `X-Request-ID` de la respuesta.
- Al terminar escribe una línea JSON con método, ruta, estado y latencia en milisegundos.

Es ASGI puro (no `BaseHTTPMiddleware`) para no romper la propagación de contexto ni las
respuestas en streaming. Si la petición termina en una excepción no controlada, la línea
sale con estado 500 y la excepción sigue su camino hasta el manejador de `app.core.errores`.

Debe ser el middleware **más externo** (el último `add_middleware` en `create_app`): uno
más externo que lance o responda por su cuenta saldría sin cabecera ni línea de acceso.
`app.core.errores.request_id_de` cubre ese caso leyendo la cabecera entrante.

La línea y las métricas (`app.core.metricas`, T-4.2) llevan además la **plantilla** de la ruta
(`/api/v1/p/menu/{slug}`, nunca el valor: es lo que permite agrupar la latencia por ruta) y, si
una dependencia lo anotó, el `restaurante_id` de la petición (`app.core.observabilidad`).

La ruta se registra con `ruta_para_log`: toda ruta de la SPA del comensal (`/m/…`) sale como
`/m/<codigo>`, porque el código es la credencial de la mesa (T-2.3, nota de T-2.4). Ni el log
ni la analítica guardan IPs.

Dos detalles de la medición: la latencia incluye las `BackgroundTasks` (corren antes de que
la aplicación devuelva el control); y si una excepción ocurre después de `http.response.start`
la línea lleva el estado ya enviado, no 500 (en la v1 no hay respuestas en streaming).
"""

from __future__ import annotations

import logging
import re
import sys
import time
import uuid

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.metricas import metricas
from app.core.registro import etiquetas_actuales, request_id_actual

log = logging.getLogger("carta.peticion")

CABECERA = "X-Request-ID"
LONGITUD_MAXIMA = 64
_FORMATO_VALIDO = re.compile(rf"[A-Za-z0-9._-]{{1,{LONGITUD_MAXIMA}}}")


# `/m`, `/m/<lo que sea>` y variantes con barras de más (`//m/x`) o mayúsculas: la SPA del
# comensal.
_RUTA_COMENSAL = re.compile(r"/+m(?:/.*)?", re.DOTALL | re.IGNORECASE)
# Un segmento con la forma exacta de un código de mesa (`secrets.token_urlsafe(16)`: 22
# caracteres) en cualquier otra ruta (`/x/m/<codigo>`, `/api/v1/p/menu/<codigo>`…). Un UUID
# (36) o un `slug` con otra longitud no casan.
_SEGMENTO_CODIGO = re.compile(r"(?<![^/])[A-Za-z0-9_-]{22}(?![^/])")
# La llave de la mesa (T-4.22, AC-42.11): viaja en el cuerpo o en el fragmento (`#`) del enlace
# de su QR, que el navegador nunca manda. Por si una ruta futura la pusiera en un segmento, se
# tacha el secreto del QR (`secrets.token_urlsafe(32)`: 43 caracteres) y las seis cifras.
_SEGMENTO_LLAVE = re.compile(r"(?<![^/])(?:[A-Za-z0-9_-]{43}|[0-9]{6})(?![^/])")
# El secreto de «Usar este teléfono» (T-4.64, AC-41.16) viaja en el fragmento y en el cuerpo. Quien pegue el
# enlace mal lo pondría en la ruta detrás de `pase=`, con el `#` y el `=` tal cual o codificados (una o más
# veces: el servidor ya decodificó la primera): se tacha entero lo que sigue, tenga la forma que tenga.
_PASE = re.compile(r"(pase(?:=|%(?:25)*3D))[^&/?#]*", re.IGNORECASE)
RUTA_COMENSAL_TACHADA = "/m/<codigo>"
CODIGO_TACHADO = "<codigo>"
LLAVE_TACHADA = "<llave>"
PASE_TACHADO = r"\1<pase>"


def ruta_para_log(ruta: str | None) -> str | None:
    """La ruta tal como se puede escribir en un log: sin el código de mesa (T-2.3), una llave
    de la mesa (T-4.22) ni el secreto de «Usar este teléfono» (T-4.64)."""
    if ruta is None:
        return None
    if _RUTA_COMENSAL.fullmatch(ruta):
        return RUTA_COMENSAL_TACHADA
    ruta = _PASE.sub(PASE_TACHADO, ruta)
    return _SEGMENTO_LLAVE.sub(LLAVE_TACHADA, _SEGMENTO_CODIGO.sub(CODIGO_TACHADO, ruta))


# Plantilla para lo que ninguna ruta reclamó: acota las claves de las métricas. Los estáticos
# y la SPA se nombran por su prefijo; todo lo demás (404 de rutas inventadas, escaneos) es una
# sola clave.
PLANTILLA_SIN_RUTA = "<sin_ruta>"
PLANTILLA_SPA = "<spa>"
# 408, 413 y 429 que responde un middleware antes de llegar a ninguna ruta (los topes de cuerpo y los
# límites de `/admin`): no son un escaneo de rutas inventadas y se leen aparte.
PLANTILLA_MIDDLEWARE = "<middleware>"
ESTADOS_DE_MIDDLEWARE = (408, 413, 429)
PREFIJOS_ESTATICOS = ("/assets/", "/panel-assets/", "/fonts/", "/almacen/")


# FastAPI deja en `scope["route"]` la ruta con su camino **relativo** al router que la incluyó
# (`/menu/{slug}`, sin `/api/v1/p`). La plantilla completa sale de `/openapi.json` (los caminos
# públicos del contrato): se resuelve una vez por ruta, la primera vez que atiende una petición.
_COMPLETAS: dict[int, str] = {}
_PARAMETRO = re.compile(r"\{[^{}/]+?(:path)?\}")


def _regex_de(plantilla: str) -> re.Pattern[str]:
    partes: list[str] = []
    ultimo = 0
    for m in _PARAMETRO.finditer(plantilla):
        partes.append(re.escape(plantilla[ultimo : m.start()]))
        partes.append(".+" if m.group(1) else "[^/]+")
        ultimo = m.end()
    partes.append(re.escape(plantilla[ultimo:]))
    return re.compile("".join(partes))


def _completar(relativa: str, scope: Scope) -> str:
    """El camino completo de la ruta (`/api/v1/p/menu/{slug}`) o, si no está en el contrato, el
    relativo: un camino acotado, nunca el valor que mandó el cliente."""
    aplicacion = scope.get("app")
    path = scope.get("path") or ""
    try:
        caminos = list(aplicacion.openapi()["paths"]) if aplicacion is not None else []
    except Exception:  # un contrato roto no debe tumbar el registro de una petición
        caminos = []
    for camino in caminos:
        if camino.endswith(relativa) and _regex_de(camino).fullmatch(path):
            return str(camino)
    return relativa


def plantilla_de(scope: Scope, estado: int) -> str:
    """La plantilla de la ruta que atendió la petición (`scope["route"]` lo deja el enrutador)."""
    ruta = scope.get("route")
    relativa = getattr(ruta, "path", None)
    if isinstance(relativa, str) and relativa:
        completa = _COMPLETAS.get(id(ruta))
        if completa is None:
            completa = _COMPLETAS[id(ruta)] = _completar(relativa, scope)
        return completa
    if estado in ESTADOS_DE_MIDDLEWARE:
        return PLANTILLA_MIDDLEWARE
    path = scope.get("path") or ""
    for prefijo in PREFIJOS_ESTATICOS:
        if path.startswith(prefijo):
            return f"{prefijo}*"
    if estado == 200 and scope.get("method") in ("GET", "HEAD"):
        return PLANTILLA_SPA  # la SPA y sus archivos de la raíz (`index.html`, el manifest…)
    return PLANTILLA_SIN_RUTA


def generar_request_id() -> str:
    return uuid.uuid4().hex


def request_id_valido(valor: str | None) -> str | None:
    """El valor entrante si es seguro para cabeceras y logs; `None` si no sirve.

    `fullmatch`, no `match` con `$`: `$` aceptaría un salto de línea final.
    """
    if valor and _FORMATO_VALIDO.fullmatch(valor):
        return valor
    return None


class MiddlewareRequestId:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        entrante = Headers(scope=scope).get(CABECERA.lower())
        request_id = request_id_valido(entrante) or generar_request_id()
        scope.setdefault("state", {})["request_id"] = request_id
        token = request_id_actual.set(request_id)
        etiquetas = {"request_id": request_id}
        scope["state"]["etiquetas"] = etiquetas
        token_etiquetas = etiquetas_actuales.set(etiquetas)
        sentry = sys.modules.get("sentry_sdk")  # sin DSN nunca se importa (observabilidad.iniciar)
        if sentry is not None:
            try:
                if sentry.is_initialized():
                    sentry.set_tag("request_id", request_id)
            except Exception:  # la observabilidad nunca tumba una petición
                log.debug("no se pudo etiquetar la petición en Sentry", exc_info=True)

        inicio = time.perf_counter()
        estado = 500  # si nadie llega a responder, fue una excepción no controlada
        es_linea = False  # `text/event-stream`: una línea de avisos, no una lectura

        async def enviar(mensaje: Message) -> None:
            nonlocal estado, es_linea
            if mensaje["type"] == "http.response.start":
                estado = mensaje["status"]
                es_linea = (
                    Headers(raw=list(mensaje.get("headers", [])))
                    .get("content-type", "")
                    .startswith("text/event-stream")
                )
                cabeceras = MutableHeaders(raw=list(mensaje.get("headers", [])))
                cabeceras[CABECERA] = request_id
                mensaje = {**mensaje, "headers": cabeceras.raw}
            await send(mensaje)

        try:
            await self.app(scope, receive, enviar)
        finally:
            latencia_ms = round((time.perf_counter() - inicio) * 1000, 2)
            ruta = ruta_para_log(scope.get("path"))
            plantilla = plantilla_de(scope, estado)
            metricas.registrar(
                scope.get("method", "-"), plantilla, estado, latencia_ms, sse=es_linea
            )
            restaurante_id = etiquetas.get("restaurante_id")
            log.info(
                "%s %s %s",
                scope.get("method", "-"),
                ruta or "-",
                estado,
                extra={
                    "request_id": request_id,
                    "metodo": scope.get("method"),
                    "ruta": ruta,
                    "plantilla": plantilla,
                    "estado": estado,
                    "latencia_ms": latencia_ms,
                    **({"restaurante_id": restaurante_id} if restaurante_id else {}),
                },
            )
            etiquetas_actuales.reset(token_etiquetas)
            request_id_actual.reset(token)
