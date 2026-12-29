"""Las dos direcciones de Carta y qué contesta cada una (ADR-023 §2, Spec 005).

El mismo proceso atiende la carta (`DOMINIO`: el comensal y la app del personal) y el panel del
dueño (`DOMINIO_PANEL`). `TABLA` es la única lista de qué se sirve en cada una; lo que no está en
ella responde 404 en todas partes, también en desarrollo. Añadir una ruta o un archivo a la raíz
del build sin clasificarlo hace fallar `tests/unit/test_sitios.py`, que lo nombra (AC-43.4).

El filtro (`MiddlewareSitios`) va por dentro del de cabeceras, para que su 404 las lleve, y por
fuera de los límites y del cuerpo. Decide con `scope["path"]`, lo mismo que mira el enrutador, y
**no autentica a nadie**: el `Host` lo escribe quien pide; cada audiencia sigue con su credencial.

- **El nombre se compara exacto**, en minúsculas y sin el puerto. Vacío, repetido, con punto final
  o con cualquier otra forma no es ninguna de las dos direcciones: sólo contesta a las sondas
  de salud, que llegan con un nombre propio de quien aloja o con `127.0.0.1`. `X-Forwarded-Host` no
  se lee.
- **La mudanza** (ADR-023 §6): en la carta, `/admin…` redirige con 302 a la misma ruta y consulta
  del panel, y `/api/v1/admin…` responde 410 `PANEL_EN_OTRA_DIRECCION`. El 410 lo da el filtro, así
  que no está en `/openapi.json`.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Final, Literal
from urllib.parse import quote

from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocketClose

from app.core.config import Settings, settings, sin_puerto
from app.core.errores import ErrorCarta, manejar_http_exception, responder_error
from app.core.textos_legales import publicacion

Sitio = Literal["carta", "panel"]
CARTA: Final = "carta"
PANEL: Final = "panel"

SOLO_CARTA: frozenset[Sitio | None] = frozenset({CARTA})
SOLO_PANEL: frozenset[Sitio | None] = frozenset({PANEL})
LAS_DOS: frozenset[Sitio | None] = frozenset({CARTA, PANEL})
# `None` es «cualquier otro nombre»: sólo las sondas de salud.
CUALQUIERA: frozenset[Sitio | None] = frozenset({CARTA, PANEL, None})


@dataclass(frozen=True, slots=True)
class Fila:
    """Una entrada de la tabla: la ruta exacta o, con `prefijo`, ella y todo lo que cuelga de ella
    (`/m` y `/m/…`, nunca `/metrics`)."""

    ruta: str
    sitios: frozenset[Sitio | None]
    prefijo: bool = False

    def cubre(self, ruta: str) -> bool:
        return ruta == self.ruta or (self.prefijo and ruta.startswith(self.ruta + "/"))


# Los íconos van uno por uno a propósito: un archivo nuevo en la raíz del build no se sirve hasta
# que alguien decide en qué dirección.
ICONOS = (
    "/icono.svg",
    "/icono-180.png",
    "/icono-192.png",
    "/icono-512.png",
    "/icono-maskable.svg",
    "/icono-maskable-512.png",
)

# Estas filas tienen nombre porque alguien más las usa: qué documento contesta en cada una
# (`app.core.estaticos`) y los avisos de mudanza del panel (`MiddlewareSitios`).
PAGINAS_COMENSAL = Fila("/m", SOLO_CARTA, prefijo=True)
PAGINAS_PERSONAL = Fila("/staff", SOLO_CARTA, prefijo=True)
PAGINAS_PANEL = Fila("/admin", SOLO_PANEL, prefijo=True)
# «Carta Avisos» (ADR-025 §2): su página, su worker y su manifiesto. No es el panel: la sirve su
# propio documento, sin la cámara.
PAGINA_AVISOS = Fila("/admin/avisos", SOLO_PANEL, prefijo=True)
API_PANEL = Fila("/api/v1/admin", SOLO_PANEL, prefijo=True)
# Las páginas de los textos legales (ADR-027 §1), que arma `app.core.paginas_legales`. En las dos
# direcciones: enlazan a ellas la carta, la app del personal y el panel. Sin publicar no existen en
# ninguna (`MiddlewareSitios`).
PAGINAS_LEGALES = tuple(
    Fila(ruta, LAS_DOS, prefijo=True)
    for ruta in ("/privacidad", "/terminos", "/acerca", "/derechos-de-autor")
)
# En la carta, el *service worker* del build. En el panel, que no lleva, uno que sólo quita el que
# dejó ahí una versión anterior tras una marcha atrás (`worker_de_apagado.js`):
# con un 404 el navegador conserva el viejo, que con la red lenta seguiría enseñando su documento.
WORKER = Fila("/sw.js", LAS_DOS)

TABLA: tuple[Fila, ...] = (
    # La carta: el comensal y la app del personal.
    Fila("/", SOLO_CARTA),
    PAGINAS_COMENSAL,
    PAGINAS_PERSONAL,
    Fila("/api/v1/p", SOLO_CARTA, prefijo=True),
    Fila("/api/v1/op", SOLO_CARTA, prefijo=True),
    # Nadie abre `/index.html`, pero el *service worker* lo precarga: con un 404 no se instala y
    # el comensal nuevo se queda sin menú sin conexión, sin que nada lo avise.
    Fila("/index.html", SOLO_CARTA),
    Fila("/manifest.webmanifest", SOLO_CARTA),
    # La imagen de la vista previa de un enlace en un chat (T-4.118): los dos documentos la piden aquí.
    Fila("/compartir.png", SOLO_CARTA),
    Fila("/openapi.json", SOLO_CARTA),
    Fila("/metrics", SOLO_CARTA, prefijo=True),
    # El panel del dueño.
    PAGINA_AVISOS,
    PAGINAS_PANEL,
    API_PANEL,
    # Sus trozos, fuera de `/assets`: el *service worker* de una versión anterior, que una marcha
    # atrás deja en esta dirección, contesta `/assets` desde una caché que un script de aquella
    # carta podía escribir (ADR-023).
    Fila("/panel-assets", SOLO_PANEL, prefijo=True),
    # Las dos.
    *PAGINAS_LEGALES,
    WORKER,
    Fila("/assets", LAS_DOS, prefijo=True),
    Fila("/fonts", LAS_DOS, prefijo=True),
    *(Fila(icono, LAS_DOS) for icono in ICONOS),
    # Las sondas: quien aloja la imagen y su `HEALTHCHECK` llegan con otro nombre.
    Fila("/health", CUALQUIERA),
    Fila("/ready", CUALQUIERA),
)

# Rutas que sólo existen con `ENTORNO=desarrollo` (`create_app`).
TABLA_DESARROLLO: tuple[Fila, ...] = (
    Fila("/almacen", LAS_DOS, prefijo=True),
    Fila("/docs", LAS_DOS, prefijo=True),
    Fila("/redoc", LAS_DOS),
)

# El documento del panel y el de «Carta Avisos»: se entregan en `/admin…` y `/admin/avisos/`
# (`app.core.estaticos`), nunca por su nombre.
DOCUMENTO_PANEL = "panel.html"
DOCUMENTO_AVISOS = "avisos.html"
NUNCA_POR_SU_NOMBRE = frozenset({f"/{DOCUMENTO_PANEL}", f"/{DOCUMENTO_AVISOS}"})

_HOST = re.compile(rb"([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(:[0-9]{1,5})?")
# Lo que puede ir tal cual en `Location`: ASCII visible salvo `#`, que abriría el fragmento. El `%`
# está dentro: la ruta no se decodifica ni se vuelve a codificar.
_TAL_CUAL = "".join(chr(c) for c in range(0x21, 0x7F) if chr(c) != "#")

# Clave del `scope` con la dirección por la que entró la petición (`Sitio | None`).
CLAVE_SITIO = "carta.sitio"


def es_pagina_legal(ruta: str) -> bool:
    return any(fila.cubre(ruta) for fila in PAGINAS_LEGALES)


class Sitios:
    """Las dos direcciones de este despliegue y la tabla que les toca."""

    def __init__(
        self, carta: str, panel: str, *, desarrollo: bool = False, local: bool = False
    ) -> None:
        self.panel = panel
        # En desarrollo y pruebas la app corre por HTTP; fuera de ahí el destino es siempre https.
        self.local = local
        self.tabla = (*TABLA, *TABLA_DESARROLLO) if desarrollo else TABLA
        self._por_nombre: dict[str, Sitio] = {sin_puerto(carta): CARTA, sin_puerto(panel): PANEL}

    @classmethod
    def de(cls, ajustes: Settings) -> Sitios:
        return cls(
            ajustes.DOMINIO,
            ajustes.DOMINIO_PANEL,
            desarrollo=ajustes.ENTORNO == "desarrollo",
            local=ajustes.es_desarrollo,
        )

    def sitio_de(self, scope: Scope) -> Sitio | None:
        """A qué dirección llegó la petición, o `None` si no es ninguna de las dos."""
        partes = _host_de(scope)
        return self._por_nombre.get(partes[1].decode("ascii").lower()) if partes else None

    def direccion_del_panel(self, scope: Scope) -> str:
        """A dónde se manda a quien busca el panel en la carta: siempre la de `Settings`.

        Sólo en desarrollo y pruebas, y si `DOMINIO_PANEL` no trae puerto, se le añade el de la
        petición: quien abrió `localhost:8000/admin` no tiene nada escuchando en el 80."""
        partes = _host_de(scope) if self.local and ":" not in self.panel else None
        return self.panel + partes[2].decode("ascii") if partes and partes[2] else self.panel

    def sitios_de_ruta(self, ruta: str) -> frozenset[Sitio | None] | None:
        """En qué direcciones existe la ruta, o `None` si nadie la clasificó."""
        for fila in self.tabla:
            if fila.cubre(ruta):
                return fila.sitios
        return None

    def sin_clasificar(self, rutas: Iterable[str]) -> list[str]:
        """Las rutas que nadie clasificó, y que por eso responden 404 en todas partes."""
        return sorted(
            ruta
            for ruta in rutas
            if ruta not in NUNCA_POR_SU_NOMBRE and self.sitios_de_ruta(ruta) is None
        )

    def mudanza_de_pagina(self, scope: Scope) -> str:
        """El `Location` de una página de antes: la misma ruta y consulta, en el panel.

        Se arma con `raw_path` y `query_string` **sin decodificar**: con la ruta decodificada un
        `%3F` se vuelve `?` y manda al fragmento el código de un enlace de acceso, y un `%0d%0a`
        parte la cabecera. El dominio sale de `Settings`; de la petición, sólo ruta y consulta
        (y en local, el puerto)."""
        cruda = scope.get("raw_path")
        # Algunos clientes ASGI dejan la consulta en `raw_path`; uvicorn no.
        ruta = bytes(cruda).split(b"?", 1)[0] if cruda else b""
        if not ruta.startswith(b"/"):
            # Sin ruta cruda (es opcional en ASGI) o sin la barra (`%2Fadmin`), que la pegaría al
            # dominio: la decodificada, vuelta a codificar.
            ruta = quote(scope["path"], safe="/").encode("ascii")
        consulta = bytes(scope.get("query_string", b""))
        esquema = scope.get("scheme", "http") if self.local else "https"
        destino = f"{esquema}://{self.direccion_del_panel(scope)}{quote(ruta, safe=_TAL_CUAL)}"
        return f"{destino}?{quote(consulta, safe=_TAL_CUAL)}" if consulta else destino


def _host_de(scope: Scope) -> re.Match[bytes] | None:
    """El `Host` partido en nombre y `:puerto`, o `None` si falta, se repite o no tiene esa forma."""
    nombres = [valor for clave, valor in scope.get("headers", ()) if clave.lower() == b"host"]
    return _HOST.fullmatch(nombres[0]) if len(nombres) == 1 else None


def _redirigir(destino: str) -> Response:
    """302 con `no-store`: un 301 o un 308 los recuerda el navegador, y una marcha atrás dejaría a
    los dueños fuera. `Response` y no `RedirectResponse`, que volvería a codificar el destino."""
    return Response(status_code=302, headers={"Location": destino, "Cache-Control": "no-store"})


def _sin_publicar(ruta: str) -> bool:
    """Una página legal con los textos apagados. Se decide aquí y no al servirla para que conteste, con
    cualquier método y cuerpo, el mismo 404 de una ruta que nadie clasificó (AC-49.5)."""
    return es_pagina_legal(ruta) and not publicacion(settings).publicados


class MiddlewareSitios:
    """Deja pasar sólo lo que `TABLA` dice que existe en la dirección de la petición."""

    def __init__(self, app: ASGIApp, sitios: Sitios) -> None:
        self.app = app
        self.sitios = sitios

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        sitio = scope[CLAVE_SITIO] = self.sitios.sitio_de(scope)
        ruta: str = scope["path"]
        existe_en = self.sitios.sitios_de_ruta(ruta)
        if existe_en is not None and sitio in existe_en and not _sin_publicar(ruta):
            await self.app(scope, receive, send)
            return
        if scope["type"] != "http":
            # Carta no tiene WebSockets. Si un día los tiene, la tabla también los reparte.
            await WebSocketClose()(scope, receive, send)
            return
        if sitio == CARTA and API_PANEL.cubre(ruta):
            await responder_error(scope, receive, send, self._panel_en_otra_direccion(scope))
            return
        respuesta: Response
        if scope["method"] in ("GET", "HEAD") and sitio == CARTA and PAGINAS_PANEL.cubre(ruta):
            respuesta = _redirigir(self.sitios.mudanza_de_pagina(scope))
        elif scope["method"] in ("GET", "HEAD") and sitio == PANEL and ruta == "/":
            respuesta = _redirigir(PAGINAS_PANEL.ruta)
        else:
            # El mismo 404 que da el enrutador a una ruta inventada (AC-43.2).
            respuesta = await manejar_http_exception(Request(scope), HTTPException(404))
        await respuesta(scope, receive, send)

    def _panel_en_otra_direccion(self, scope: Scope) -> ErrorCarta:
        return ErrorCarta(
            "PANEL_EN_OTRA_DIRECCION",
            f"Tu panel de Carta ahora está en {self.sitios.direccion_del_panel(scope)}. "
            "Ábrelo ahí para seguir.",
            410,
        )
