"""Registro (logging) en JSON, una línea por evento, con el `request_id` de la petición.

`request_id_actual` es la variable de contexto que fija el middleware de `app.core.peticion`;
cualquier log emitido mientras se atiende la petición la lleva sin que el código que lo emite
tenga que pasarla.

Regla para `extra=`: usa sólo las claves de `CAMPOS_EXTRA` (y `request_id`). Nunca pases
`message`, `asctime` ni otro atributo estándar de `LogRecord`: `logging` lanza `KeyError`
al construir el registro y la petición termina en 500. Es un error de programación, no se
tolera en tiempo de ejecución.
"""

from __future__ import annotations

import json
import logging
import sys
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

from app.core.datos_legales import tachar_datos
from app.core.webpush import tachar_destinos

request_id_actual: ContextVar[str | None] = ContextVar("request_id_actual", default=None)
# Las etiquetas de la petición en curso (`request_id`, y `restaurante_id` cuando la dependencia
# que lo saca del token lo anota; T-4.2): un diccionario que fija el middleware y que se muta
# en su sitio, así lo ve también quien corre en otra tarea o en un hilo con copia del contexto.
etiquetas_actuales: ContextVar[dict[str, str] | None] = ContextVar(
    "etiquetas_actuales", default=None
)

NOMBRE_MANEJADOR = "carta_json"
NOMBRE_FILTRO_UVICORN = "carta_sin_traza_duplicada"

# Campos `extra` que se copian a la línea cuando el registro los trae.
CAMPOS_EXTRA = (
    "metodo",
    "ruta",
    "plantilla",
    "estado",
    "latencia_ms",
    "restaurante_id",
    "codigo",
    "http",
)

# Atributos estándar de `LogRecord`; todo lo demás que traiga el registro es `extra`.
# `color_message` es el adorno con colores ANSI de uvicorn: no aporta nada a una línea JSON.
_ATRIBUTOS_ESTANDAR = frozenset(vars(logging.LogRecord("", 0, "", 0, "", (), None))) | {
    "message",
    "color_message",
}


def _tachar(texto: str) -> str:
    """Lo que no se escribe nunca: los datos de quien opera Carta (ADR-027 §3) y la dirección de un
    teléfono."""
    return tachar_destinos(tachar_datos(texto))


def _limpio(valor: Any, hondo: int = 0) -> Any:
    """Un `extra` tachado, también lo que traiga dentro de una lista o un diccionario."""
    if isinstance(valor, str):
        return _tachar(valor)
    if hondo < 5 and isinstance(valor, dict):
        return {_limpio(k, hondo + 1): _limpio(v, hondo + 1) for k, v in valor.items()}
    if hondo < 5 and isinstance(valor, (list, tuple)):
        return [_limpio(v, hondo + 1) for v in valor]
    return valor


def _seguro(valor: object) -> str:
    """`default` de `json.dumps`: un valor que no se serializa jamás tira la línea."""
    try:
        return _tachar(str(valor))
    except Exception:
        return repr(type(valor))


class FormateadorJson(logging.Formatter):
    """Serializa cada registro como un objeto JSON en una sola línea.

    Si algo del registro no se puede serializar (estructura circular, `__str__` que lanza),
    sale una línea mínima con `error_formato` en lugar de perder el evento.
    """

    def format(self, record: logging.LogRecord) -> str:
        datos: dict[str, Any] = {
            "ts": datetime.now(UTC).isoformat(timespec="milliseconds"),
            "nivel": record.levelname,
            "logger": record.name,
            "mensaje": _tachar(record.getMessage()),
            "request_id": getattr(record, "request_id", None) or request_id_actual.get(),
        }
        for clave, valor in vars(record).items():
            if clave in CAMPOS_EXTRA or (clave not in _ATRIBUTOS_ESTANDAR and clave not in datos):
                # La dirección de un teléfono también puede venir aquí: `ruta` la escribe quien pide.
                datos[clave] = _limpio(valor)
        if record.exc_info:
            datos["excepcion"] = _tachar(self.formatException(record.exc_info))
        try:
            return json.dumps(datos, ensure_ascii=False, default=_seguro)
        except Exception as error:
            minimo = {
                "ts": datos["ts"],
                "nivel": datos["nivel"],
                "logger": datos["logger"],
                "mensaje": datos["mensaje"],
                "request_id": datos["request_id"],
                "error_formato": _tachar(f"{type(error).__name__}: {error}"),
            }
            return json.dumps(minimo, ensure_ascii=False, default=_seguro)


class FiltroTrazaDuplicada(logging.Filter):
    """Descarta la traza que `ServerErrorMiddleware` relanza a `uvicorn.error`.

    La excepción ya la registró `app.core.errores` con `request_id`; uvicorn volvería a
    escribir la misma traza como «Exception in ASGI application», sin él.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        return not record.getMessage().startswith("Exception in ASGI application")


def configurar_registro(nivel: int = logging.INFO) -> None:
    """Deja el logger raíz escribiendo JSON a stdout. Idempotente.

    El log de acceso de uvicorn se apaga: la línea por petición la escribe el middleware
    de `request_id`, con ruta, estado y latencia. `httpx` y `httpcore` hablan sólo desde
    `WARNING`: en `INFO` escriben la URL de cada llamada, y la de un aviso al teléfono de un
    dueño es un secreto (AC-45.27). Los demás loggers de uvicorn se redirigen
    al raíz para que todo salga en el mismo formato, sin la traza duplicada.
    """
    raiz = logging.getLogger()
    raiz.setLevel(nivel)
    if not any(h.get_name() == NOMBRE_MANEJADOR for h in raiz.handlers):
        manejador = logging.StreamHandler(sys.stdout)
        manejador.set_name(NOMBRE_MANEJADOR)
        manejador.setFormatter(FormateadorJson())
        raiz.addHandler(manejador)

    logging.getLogger("uvicorn.access").disabled = True
    for nombre in ("httpx", "httpcore"):
        logging.getLogger(nombre).setLevel(logging.WARNING)
    for nombre in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(nombre)
        logger.handlers.clear()
        logger.propagate = True
    uvicorn_error = logging.getLogger("uvicorn.error")
    if not any(getattr(f, "name", None) == NOMBRE_FILTRO_UVICORN for f in uvicorn_error.filters):
        uvicorn_error.addFilter(FiltroTrazaDuplicada(NOMBRE_FILTRO_UVICORN))
