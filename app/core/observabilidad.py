"""Sentry sin datos personales y las etiquetas de cada petición (T-4.2, 05 §5).

Qué sale hacia Sentry: el tipo y el mensaje de la excepción, su traza (nombres de archivo,
función y línea), el método y la ruta de la petición, la versión, el entorno y dos etiquetas,
`request_id` y `restaurante_id`. **Nada más**: sin IP, sin usuario, sin cookies, sin cabeceras,
sin cuerpo, sin consulta (`?…`) ni fragmento (`#…`) de la URL, sin variables locales, sin
migas de pan y sin trazas de rendimiento. Lo que el SDK recoja de más lo quita `limpiar_evento`
antes de enviar; es la línea que manda y se prueba con eventos reales (`tests/unit/test_observabilidad.py`).

La URL pierde el código de la mesa y el secreto de la llave (`ruta_para_log`, el mismo
criterio del registro de acceso) y los textos pierden cualquier palabra con la forma de uno de
ellos. Los errores de la base y de Pydantic reducen su mensaje a la primera línea: las demás
llevan los parámetros de la sentencia o el valor recibido (un alias, un nombre).

Sin DSN no se importa nada de Sentry ni se manda nada. El DSN no se registra.
"""

from __future__ import annotations

import logging
import os
import re
import sys
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlsplit

from app import __version__
from app.core.config import Settings
from app.core.peticion import ruta_para_log
from app.core.registro import etiquetas_actuales

log = logging.getLogger("carta.observabilidad")

# `https://<llave>@<host>/<proyecto>`: el host de ingesta es lo único que la CSP necesita.
_HOST_DE_INGESTA = re.compile(r"[a-z0-9]([a-z0-9.-]*[a-z0-9])?")
# Palabras con la forma de un código de mesa (`token_urlsafe(16)`, 22 caracteres) o del secreto
# del QR de la llave (`token_urlsafe(32)`, 43) en un texto libre. Sobrar es inocuo.
_PALABRA_CODIGO = re.compile(
    r"(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])"
)
TACHADO = "<tachado>"
# Los errores de estas librerías llevan en las líneas siguientes a la primera los parámetros de
# la sentencia (`[parameters: …]`) o el valor recibido (`input_value=…`).
MODULOS_DE_MENSAJE_CORTO = ("sqlalchemy", "asyncpg", "psycopg", "pydantic", "pydantic_core")
LARGO_MAXIMO_MENSAJE = 500
ETIQUETAS = ("request_id", "restaurante_id")


def host_de_ingesta(dsn: str | None) -> str | None:
    """`https://host` del DSN, o `None` si no tiene la forma de un DSN por HTTPS.

    Lo usa la CSP (`connect-src`) y no deja pasar nada que no sea un host limpio: una variable
    mal puesta no abre la política."""
    if not dsn:
        return None
    try:
        partes = urlsplit(dsn.strip())
        host = (partes.hostname or "").lower()
        puerto = partes.port
    except ValueError:
        return None
    if (
        partes.scheme != "https"
        or not partes.username
        or not _HOST_DE_INGESTA.fullmatch(host)
        or "." not in host
        or puerto not in (None, 443)
    ):
        return None
    return f"https://{host}"


def tachar_texto(texto: str) -> str:
    """El texto sin palabras con la forma de un código de mesa o de un secreto de llave."""
    return _PALABRA_CODIGO.sub(TACHADO, texto)


def _limpiar_mensaje(valor: Any, modulo: str | None) -> Any:
    if not isinstance(valor, str):
        return valor
    if modulo and modulo.split(".", 1)[0] in MODULOS_DE_MENSAJE_CORTO:
        valor = valor.split("\n", 1)[0]
    return tachar_texto(valor)[:LARGO_MAXIMO_MENSAJE]


def _limpiar_peticion(peticion: Mapping[str, Any]) -> dict[str, Any]:
    """Sólo método y ruta: la URL entera (consulta y fragmento incluidos) nunca sale."""
    limpia: dict[str, Any] = {}
    if isinstance(peticion.get("method"), str):
        limpia["method"] = peticion["method"]
    url = peticion.get("url")
    if isinstance(url, str):
        try:
            limpia["url"] = ruta_para_log(urlsplit(url).path) or "-"
        except ValueError:
            limpia["url"] = "-"
    return limpia


def limpiar_evento(evento: Any, pista: Any = None) -> Any:
    """`before_send`: deja el evento como dice la cabecera del módulo, o lo descarta.

    Sólo salen errores con excepción: un `log.error` sin traza (p. ej. el 503 de `/ready` cuando
    R2 tarda) no es un hallazgo y llenaría el proyecto."""
    if not ((evento.get("exception") or {}).get("values")):
        return None
    for campo in ("user", "breadcrumbs", "extra", "server_name", "modules", "sdk", "spans"):
        evento.pop(campo, None)
    if isinstance(evento.get("request"), dict):
        evento["request"] = _limpiar_peticion(evento["request"])
    # El nombre de la transacción es la plantilla de la ruta; en una tarea de fondo el SDK pone
    # la última sentencia SQL (`BEGIN;`, `ROLLBACK;`…): eso no es una ruta y no sale.
    transaccion = evento.get("transaction")
    if isinstance(transaccion, str) and transaccion.startswith("/"):
        evento["transaction"] = ruta_para_log(transaccion) or "-"
    else:
        evento.pop("transaction", None)
    contextos = evento.get("contexts")
    if isinstance(contextos, dict):
        contextos.pop("request", None)
    registro = evento.get("logentry")
    if isinstance(registro, dict):
        evento["logentry"] = {
            "message": _limpiar_mensaje(registro.get("formatted") or registro.get("message"), None)
        }
    if isinstance(evento.get("message"), str):
        evento["message"] = _limpiar_mensaje(evento["message"], None)
    valores = (evento["exception"] or {}).get("values") or []
    for excepcion in valores:
        excepcion["value"] = _limpiar_mensaje(excepcion.get("value"), excepcion.get("module"))
        for marco in (excepcion.get("stacktrace") or {}).get("frames") or []:
            marco.pop("vars", None)
    etiquetas = evento.get("tags")
    if not isinstance(etiquetas, dict):
        etiquetas = {}
    # La etiqueta que no llegó por el alcance de Sentry sale de la petición en curso.
    de_la_peticion = etiquetas_actuales.get() or {}
    for nombre in ETIQUETAS:
        if nombre not in etiquetas and nombre in de_la_peticion:
            etiquetas[nombre] = de_la_peticion[nombre]
    evento["tags"] = etiquetas
    return evento


def etiquetar(nombre: str, valor: object) -> None:
    """Deja la etiqueta en la petición en curso (la línea de acceso la copia) y, si Sentry está
    encendido, en su alcance."""
    texto = str(valor)
    actuales = etiquetas_actuales.get()
    if actuales is not None:
        actuales[nombre] = texto
    sentry = sys.modules.get("sentry_sdk")  # sin DSN nunca se importó
    if sentry is not None:
        try:
            if sentry.is_initialized():
                sentry.set_tag(nombre, texto)
        except Exception:  # la observabilidad nunca tumba una petición
            log.debug("no se pudo poner la etiqueta %s", nombre, exc_info=True)


def etiquetar_restaurante(restaurante_id: object) -> None:
    """`restaurante_id` de la petición: lo llama la dependencia que ya lo sacó del token (regla
    dura 5), nunca un parámetro de la petición."""
    etiquetar("restaurante_id", restaurante_id)


def iniciar(ajustes: Settings, *, transporte: Any = None) -> bool:
    """Enciende Sentry en la API si hay DSN. Regresa si quedó encendido.

    `transporte` sólo lo usan las pruebas (un transporte que guarda los sobres en memoria)."""
    if not ajustes.SENTRY_DSN:
        return False
    os.environ.setdefault("SENTRY_AGENT_HINTS", "0")  # sin su recomendación impresa en el log
    import sentry_sdk
    from sentry_sdk.integrations.fastapi import FastApiIntegration
    from sentry_sdk.integrations.logging import LoggingIntegration
    from sentry_sdk.integrations.starlette import StarletteIntegration

    sin_5xx_de_http: set[int] = set()  # un `HTTPException` 5xx ya sale en la línea de acceso
    sentry_sdk.init(
        dsn=ajustes.SENTRY_DSN,
        release=f"carta@{__version__}",
        environment=ajustes.ENTORNO,
        before_send=limpiar_evento,
        # Sin migas (traen URLs de las llamadas salientes), sin trazas de rendimiento, sin
        # sesiones ni informes de cliente: sólo errores.
        max_breadcrumbs=0,
        traces_sample_rate=0.0,
        auto_session_tracking=False,
        send_client_reports=False,
        max_request_body_size="never",
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "off"}},
            "http_bodies": [],
            "url_query_params": {"mode": "off"},
            "database_query_data": False,
            "queues": False,
            "stack_frame_variables": False,
        },
        server_name="",
        shutdown_timeout=2,
        transport=transporte,
        integrations=[
            # Los `log.exception` (también los de las tareas de fondo) son eventos; migas no.
            LoggingIntegration(level=None, event_level=logging.ERROR),
            StarletteIntegration(failed_request_status_codes=sin_5xx_de_http),
            FastApiIntegration(failed_request_status_codes=sin_5xx_de_http),
        ],
    )
    log.info("Sentry encendido para la API (entorno %s)", ajustes.ENTORNO)
    return True
