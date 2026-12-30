"""Sentry sin datos personales y las etiquetas de cada petición (T-4.2, 05 §5).

Qué sale hacia Sentry: el tipo y el mensaje de la excepción, su traza (nombres de archivo,
función y línea), el método y la ruta de la petición, la versión, el entorno y dos etiquetas,
`request_id` y `restaurante_id`. **Nada más**: sin IP, sin usuario, sin cookies, sin cabeceras,
sin cuerpo, sin consulta (`?…`) ni fragmento (`#…`) de la URL, sin variables locales, sin
migas de pan y sin trazas de rendimiento. Lo que el SDK recoja de más lo quita `limpiar_evento`
antes de enviar; es la línea que manda y se prueba con eventos reales (`tests/unit/test_observabilidad.py`).

La URL pierde el código de la mesa y el secreto de la llave (`ruta_para_log`, el mismo
criterio del registro de acceso) y los textos pierden cualquier palabra con la forma de uno de
ellos. Todo mensaje de excepción sale sólo con su primera línea (las demás llevan los parámetros
de la sentencia o el valor recibido) y sin lo citado, salvo lo que sólo nombra código (T-4.102).
De un `log.exception` sale la plantilla y, de sus argumentos, sólo números e ids.

Sin DSN no se importa nada de Sentry ni se manda nada. El DSN no se registra.
"""

from __future__ import annotations

import logging
import os
import re
import sys
import time
from collections import deque
from collections.abc import Callable, Mapping
from typing import Any
from urllib.parse import urlsplit

from app import __version__
from app.core.config import Settings
from app.core.datos_legales import tachar_datos
from app.core.errores import ErrorCarta
from app.core.peticion import ruta_para_log
from app.core.registro import etiquetas_actuales
from app.core.webpush import tachar_destinos

log = logging.getLogger("carta.observabilidad")

# `https://<llave>@<host>/<proyecto>`: el host de ingesta es lo único que la CSP necesita.
_HOST_DE_INGESTA = re.compile(r"[a-z0-9]([a-z0-9.-]*[a-z0-9])?")
# Palabras con la forma de un código de mesa (`token_urlsafe(16)`, 22 caracteres) o del secreto
# del QR de la llave (`token_urlsafe(32)`, 43) en un texto libre. Sobrar es inocuo.
_PALABRA_CODIGO = re.compile(
    r"(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])"
)
TACHADO = "<tachado>"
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
    """El texto sin los datos de quien opera Carta (ADR-027), sin direcciones de los servicios de
    avisos (AC-45.27) y sin palabras con la forma de un código de mesa o de un secreto de llave."""
    return _PALABRA_CODIGO.sub(TACHADO, tachar_destinos(tachar_datos(texto)))


# Primeras líneas que traen el valor recibido: el de un parámetro que la base rechazó (asyncpg:
# `invalid input for query argument $1: 'Ana' (expected str, got int)`), el de un texto que no cabe
# en un tipo (`invalid input syntax for type uuid: "Ana"`) y el de Pydantic (`input_value=…`). Las dos
# últimas son el `DETAIL` de la base, que trae la fila sin comillas: `_detalles_de_la_cadena` ya lo
# cambia por el mensaje, y éstas lo paran si llega por otro camino.
_VALOR_EN_LA_LINEA = (
    re.compile(r"(?i)(argument \$\d+:).*"),
    re.compile(r"(?i)(invalid input (?:syntax|value)[^:\n]*:).*"),
    re.compile(r"(?i)(input_value=).*"),
    re.compile(r"(?i)('input':).*"),
    re.compile(r"(?i)(^key \([^)\n]{1,200}\)=).*"),
    re.compile(r"(?i)(^failing row contains).*"),
)


# T-4.102: la regla de comillas del teléfono (`limpieza.ts`). El primer brazo consume las
# contracciones del inglés (`can't decode`), que no abren nada.
VALOR = "<valor>"
_COMILLA = re.compile(
    r"\b(?:can|don|doesn|isn|aren|won|couldn|shouldn|wouldn|hasn|haven|wasn|weren|didn)['’]t\b"
    r"""|(["'`«»“”‘’‚„‹›「」『』＂＇])""",
    re.IGNORECASE,
)
# Lo que se mira de un mensaje: sobra para los 500 que salen y acota lo que tardan las expresiones,
# que corren sobre un texto que puede venir de fuera.
_LARGO_A_MIRAR = LARGO_MAXIMO_MENSAJE * 10

_CAMPO = r"[a-z_][a-z0-9_]{0,62}"  # un nombre como los de la base y los argumentos nuestros
_ATRIBUTO = r"[a-z_]\w{0,62}"  # en mayúscula puede ser una clave leída de un dato
_TIPO = r"[A-Za-z_]\w{0,62}(?:\.[A-Za-z_]\w{0,62}){0,9}"
_MODULO = r"[a-z_]\w{0,62}(?:\.[A-Za-z_]\w{0,62}){0,9}"
# Citas que sólo nombran código. Cada una exige lo que dice qué es (o el principio de la línea):
# una comilla suelta no se da por buena, aunque lo de dentro parezca un nombre.
_CITA_DE_CODIGO = re.compile(
    "|".join(
        (
            rf"<class '{_TIPO}'>",
            # Postgres: nombres del esquema, que es nuestro.
            rf'\b(?:constraint|column|relation|table|index) "{_CAMPO}(?:\.{_CAMPO})?"',
            # Los `TypeError` y `AttributeError` de Python.
            rf"^'{_TIPO}' object (?:has no attribute '{_ATRIBUTO}'"
            r"|is not (?:subscriptable|iterable|callable|an iterator|reversible)"
            r"|does not support item (?:assignment|deletion)|cannot be interpreted as an integer)",
            rf"^(?:(?:partially initialized )?module|type object) '{_TIPO}'"
            rf" has no attribute '{_ATRIBUTO}'",
            rf"^argument of type '{_TIPO}' is not (?:iterable|a container or iterable)",
            rf"^unsupported operand type\(s\) for [^'\"]{{1,24}}: '{_TIPO}' and '{_TIPO}'",
            rf"^'[<>]=?' not supported between instances of '{_TIPO}' and '{_TIPO}'",
            rf'^can only concatenate (?:str|list|tuple|bytes) \(not "{_TIPO}"\) to ',
            rf"^object of type '{_TIPO}' has no len\(\)",
            rf"^unhashable type: '{_TIPO}'",
            rf"argument must be [^'\"]{{1,80}}, not '{_TIPO}'",
            rf"\b(?:unexpected keyword argument|multiple values for (?:keyword )?argument) '{_CAMPO}'",
            rf"\brequired (?:positional|keyword-only) arguments?: '{_CAMPO}'"
            rf"(?:(?:,? and|,) '{_CAMPO}'){{0,20}}",
            rf"^No module named '{_MODULO}'",
            rf"^cannot import name '{_TIPO}' from (?:partially initialized module )?'{_MODULO}'",
            # JSON mal formado y bytes que no decodifican: lo citado es un signo o el códec.
            r"^Expecting '[,:]' delimiter",
            r"^'[a-z0-9_-]{1,20}' codec can't (?:decode|encode) ",
            # Los mensajes de `app/` citan entre acentos graves un campo, una constante o un archivo.
            r"`(?:/|[a-z_][a-z0-9_]{0,40}|[A-Z][A-Z0-9_]{2,40}"
            r"|(?:[a-z_]{1,30}/){1,6}[a-z_]{1,30}\.py)`",
        )
    ),
    re.ASCII,
)
# `KeyError` de un campo: la línea entera es la clave.
_CLAVE = re.compile(rf"'{_CAMPO}'|\"{_CAMPO}\"")


def _sin_lo_citado(linea: str) -> str:
    """Desde la primera comilla que no es de una cita de código, hasta el final: `<valor>`. No se
    busca la que cierra, porque lo citado puede traer comillas dentro."""
    citas = (cita.span() for cita in _CITA_DE_CODIGO.finditer(linea))
    desde, hasta = next(citas, (len(linea), len(linea)))
    for comilla in _COMILLA.finditer(linea):
        if comilla.group(1) is None:
            continue
        posicion = comilla.start()
        while posicion >= hasta and desde < len(linea):
            desde, hasta = next(citas, (len(linea), len(linea)))
        if not desde <= posicion < hasta:
            return linea[:posicion] + VALOR
    return linea


def _limpiar_mensaje(valor: Any, tipo: str | None = None) -> Any:
    """**Cerrado por defecto:** sólo la primera línea de todo mensaje de excepción, sea de la
    librería que sea. Las siguientes llevan los parámetros de la sentencia, el valor recibido
    (`ResponseValidationError` de FastAPI: `{'type': …, 'input': <valor>}`), el `DETAIL` de la base
    o las notas (`add_note`); una cota de un esquema de respuesta más chica que la columna ya pasó
    en este repositorio y el `input` era un alias o la nota para la cocina. De la primera línea se
    quitan los formatos que citan sin comillas y todo lo que sigue a una comilla que no sea de una
    cita de código. `tipo` es el de la excepción: el de un `KeyError` de un campo se queda."""
    if not isinstance(valor, str):
        return valor
    # Los datos legales se tachan en el mensaje entero: cortar antes dejaría un domicilio a medias.
    linea = _primera_linea(tachar_datos(valor))
    for patron in _VALOR_EN_LA_LINEA:
        linea = patron.sub(rf"\1 {VALOR}", linea)
    if not (tipo == "KeyError" and _CLAVE.fullmatch(linea)):
        linea = _sin_lo_citado(linea)
    # Cortar al final: antes dejaría a medias un código, que ya no se reconocería.
    return tachar_texto(linea)[:LARGO_MAXIMO_MENSAJE]


def _primera_linea(texto: str) -> str:
    lineas = texto[:_LARGO_A_MIRAR].splitlines()
    return lineas[0] if lineas else ""


def _detalles_de_la_cadena(pista: Any) -> dict[str, str]:
    """El SDK toma `.detail` por mensaje cuando no hay `.message`, y en la excepción del dialecto de
    asyncpg ése es el `DETAIL` de PostgreSQL, con la fila: `Key (nombre)=(…) already exists.` o
    `Failing row contains (…)`. Va sin comillas, así que se reconoce por de dónde salió: por cada
    `.detail` de la cadena, lo que dice `str()` de su excepción."""
    info = pista.get("exc_info") if isinstance(pista, Mapping) else None
    pendientes: list[BaseException | None] = [info[1]] if info else []
    vistas: set[int] = set()
    detalles: dict[str, str] = {}
    while pendientes:
        error = pendientes.pop()
        if error is None or id(error) in vistas:
            continue
        vistas.add(id(error))
        pendientes += [error.__cause__, error.__context__, *getattr(error, "exceptions", ())]
        detalle = getattr(error, "detail", None)
        if isinstance(detalle, str) and detalle:
            try:
                dicho = str(error)
            except Exception:  # el mensaje de una excepción rota no tumba el aviso
                dicho = ""
            # Si `str()` es el mismo detalle, no hay de dónde sacar otra cosa.
            otro = _primera_linea(dicho) != _primera_linea(detalle)
            detalles[_primera_linea(detalle)] = dicho if otro and dicho else VALOR
    return detalles


# Como los deja el SDK, que serializa antes de `before_send`: `UUID('…')`, o el id ya en texto.
_UN_ID = re.compile(r"(?:UUID\(')?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:'\))?")


def _limpiar_registro(registro: Mapping[str, Any]) -> dict[str, Any]:
    """La plantilla del `log.exception` y, de sus argumentos, sólo los que no pueden ser lo que
    alguien escribió: números e ids (en una tarea de fondo es lo único que dice de qué restaurante
    es). `formatted` no sale. Unos argumentos con nombre traen llaves de un dato: tampoco."""
    limpio: dict[str, Any] = {"message": _limpiar_mensaje(registro.get("message"))}
    argumentos = registro.get("params")
    if isinstance(argumentos, (list, tuple)) and argumentos:
        limpio["params"] = [
            a
            if a is None
            or isinstance(a, (int, float))
            or (isinstance(a, str) and _UN_ID.fullmatch(a))
            else VALOR
            for a in argumentos
        ]
    return limpio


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


# [supuesto] Eventos que un worker manda a Sentry por minuto: la ráfaga de un mismo error (una base
# caída da uno por petición) no se come la cuota del plan gratuito, y 05 §5 pide la alerta a 10/min,
# que este tope deja ver. Dato por conseguir: eventos por día en staging con el piloto (panel de
# Sentry, Stats, tras T-4.7; 04 §11).
MAX_EVENTOS_POR_MINUTO = 30
VENTANA_DEL_LIMITE_S = 60.0


class LimitadorDeEventos:
    """Ventana móvil de un minuto por proceso (como los límites de tasa: sin Redis)."""

    def __init__(
        self, maximo: int = MAX_EVENTOS_POR_MINUTO, reloj: Callable[[], float] = time.monotonic
    ) -> None:
        self.maximo = maximo
        self._reloj = reloj
        self._horas: deque[float] = deque()

    def permite(self) -> bool:
        ahora = self._reloj()
        while self._horas and ahora - self._horas[0] >= VENTANA_DEL_LIMITE_S:
            self._horas.popleft()
        if len(self._horas) >= self.maximo:
            return False
        self._horas.append(ahora)
        return True


limitador = LimitadorDeEventos()


def antes_de_enviar(evento: Any, pista: Any = None) -> Any:
    """`before_send` de la API: `limpiar_evento` y después el tope por minuto."""
    limpio = limpiar_evento(evento, pista)
    if limpio is None or not limitador.permite():
        return None
    return limpio


def sin_trazas(_contexto: Any) -> float:
    """`traces_sampler`: ninguna traza, **tampoco la que pide el cliente**. Con sólo
    `traces_sample_rate=0.0` el SDK 3.x continúa la decisión de la cabecera `sentry-trace` de la
    petición (`…-1`) y manda un `span` con la URL cruda sin pasar por `before_send`."""
    return 0.0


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
        evento["logentry"] = _limpiar_registro(registro)
    if isinstance(evento.get("message"), str):
        evento["message"] = _limpiar_mensaje(evento["message"])
    valores = (evento["exception"] or {}).get("values") or []
    detalles = _detalles_de_la_cadena(pista)
    for excepcion in valores:
        crudo = excepcion.get("value")
        if isinstance(crudo, str):
            crudo = detalles.get(_primera_linea(crudo), crudo)
        # El mensaje de un `ErrorCarta` se le redacta a la persona, con apodos sin comillas; dónde
        # se lanzó lo dice su traza.
        if excepcion.get("type") == ErrorCarta.__name__:
            excepcion["value"] = VALOR
        else:
            excepcion["value"] = _limpiar_mensaje(crudo, excepcion.get("type"))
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


class _SoloErrores:
    """Mixin del transporte: lo último que ve un sobre antes de salir.

    Del sobre sólo sale el evento de error, **sin la cabecera `trace`** (el contexto de traza
    dinámico: trae `transaction`, que en una petición que ninguna ruta reclamó es la URL cruda con
    el código de mesa, y la decisión de muestreo de quien llamó). Cualquier otro ítem (spans,
    transacciones, sesiones, informes de cliente, logs) se descarta aquí aunque una opción del
    SDK o una cabecera `sentry-trace` de la petición lo pidieran: no pasan por `before_send`."""

    def capture_envelope(self, envelope: Any) -> None:
        envelope.items[:] = [i for i in envelope.items if i.type == "event"]
        if not envelope.items:
            return
        envelope.headers.pop("trace", None)
        super().capture_envelope(envelope)  # type: ignore[misc]


def iniciar(ajustes: Settings, *, transporte: Any = None) -> bool:
    """Enciende Sentry en la API si hay DSN. Regresa si quedó encendido.

    `transporte` sólo lo usan las pruebas: la **clase** de un transporte que guarda los sobres en
    memoria (el de verdad es `HttpTransport`); en los dos casos va envuelto en `_SoloErrores`."""
    if not ajustes.SENTRY_DSN:
        return False
    os.environ.setdefault("SENTRY_AGENT_HINTS", "0")  # sin su recomendación impresa en el log
    import sentry_sdk
    from sentry_sdk.integrations.fastapi import FastApiIntegration
    from sentry_sdk.integrations.logging import LoggingIntegration
    from sentry_sdk.integrations.starlette import StarletteIntegration
    from sentry_sdk.transport import HttpTransport

    clase_de_transporte = type(
        "TransporteSoloErrores", (_SoloErrores, transporte or HttpTransport), {}
    )

    sin_5xx_de_http: set[int] = set()  # un `HTTPException` 5xx ya sale en la línea de acceso
    sentry_sdk.init(
        dsn=ajustes.SENTRY_DSN,
        release=f"carta@{__version__}",
        environment=ajustes.ENTORNO,
        before_send=antes_de_enviar,
        # Sin migas (traen URLs de las llamadas salientes), sin trazas de rendimiento, sin
        # sesiones ni informes de cliente: sólo errores.
        max_breadcrumbs=0,
        traces_sampler=sin_trazas,
        trace_propagation_targets=[],
        auto_enabling_integrations=False,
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
        shutdown_timeout=1,  # el apagado da `--timeout-graceful-shutdown 3` s en total
        # T-4.138: sondas TCP tras 45 s callada. Sin ellas la red olvida la conexión y el siguiente aviso
        # se pierde.
        keep_alive=True,
        transport=clase_de_transporte,
        integrations=[
            # Los `log.exception` (también los de las tareas de fondo) son eventos; migas no.
            LoggingIntegration(level=None, event_level=logging.ERROR),
            StarletteIntegration(failed_request_status_codes=sin_5xx_de_http),
            FastApiIntegration(failed_request_status_codes=sin_5xx_de_http),
        ],
    )
    log.info("Sentry encendido para la API (entorno %s)", ajustes.ENTORNO)
    return True
