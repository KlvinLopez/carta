"""Cabeceras de seguridad en toda respuesta (02_Arquitectura_v1 §12).

La imagen no lleva proxy delante (ADR-015): la propia API pone CSP, `nosniff`,
`Referrer-Policy`, `Permissions-Policy` y HSTS en **todas** las respuestas: estáticos, SPA,
API, errores manejados y el 500 de una excepción no controlada.

Decisiones:

- **CSP por `'self'`, sin nonces** (02 §12, decidido en la revisión de T-0.5): la build de
  Vite no inyecta estilos ni scripts en línea. `img-src` suma el origen público de R2 cuando
  `Settings.R2_URL_PUBLICA` lo tiene (las fotos de los platillos se sirven desde ahí); de la
  URL sólo se toma `esquema://host[:puerto]`, y si no es un origen limpio se ignora: una
  variable mal puesta no debe abrir la política ni romper la cabecera.
- **Ningún texto se convierte en código** (Trusted Types, ADR-023 §8, T-4.42). En la carta con
  una lista cerrada, la política `carta`, que crea `frontend/src/pwa/registro.ts` y sólo deja
  registrar `/sw.js` y el worker de avisos del personal (`/staff/_avisos/sw.js`). En el panel sin lista: esos nombres los pone Google, y uno cambiado dejaría
  fuera al dueño. `Settings.TRUSTED_TYPES` baja a `informar` (una segunda cabecera con sólo esas
  directivas, que avisa y no detiene nada) o a `apagado` sin desplegar código. Nunca lleva
  `report-uri` ni `report-to`: ese informe lo manda el navegador con la dirección completa, que en
  la mesa incluye su código. Los avisos salen de la PWA (`observabilidad/`).
- **HSTS sólo en `staging` y `produccion`.** Ahí la aplicación siempre va por HTTPS (el
  proxy del proveedor o Caddy, con Cloudflare delante). En desarrollo y pruebas corre por HTTP: el navegador
  ignora HSTS sin TLS, pero un `curl -I` en `localhost` sugeriría lo contrario y una
  cabecera «de adorno» confunde más de lo que protege. Un año e `includeSubDomains`, sin
  `preload` (exige registrarse en la lista de los navegadores y es irreversible en la práctica).
- **Cada dirección lleva las suyas** (ADR-023 §5): el código, los marcos y las conexiones de
  Google (Firebase Auth) sólo se permiten en el panel, que suma `Cross-Origin-Opener-Policy`. Se
  elige por `Host` (`CabecerasPorDireccion.para`), también en el 500. Cualquier otro nombre lleva
  las de la carta, que son las más estrechas.
- `frame-ancestors 'none'`, `base-uri 'none'` y `form-action 'self'` van explícitas:
  `default-src` no las cubre. `X-Frame-Options: DENY` para los navegadores sin
  `frame-ancestors`.
- El 500 de una excepción no controlada lo envía `ServerErrorMiddleware`, **por fuera** de
  todo middleware (ver `app.core.errores`): `registrar_cabeceras_seguridad` envuelve ese
  manejador para que también ese 500 las lleve.
- Lo que responde `/api/v1/admin` y `/api/v1/op` sin `Cache-Control` propio sale con
  `private, no-store` (revisión de T-1.2): son datos de una persona autenticada.
- Toda envoltura de error lleva `Cache-Control: no-store` (`app.core.errores._respuesta`):
  Cloudflare cachea por defecto los 404 de `.js`, `.css` y `.woff2`, y en el solape de un
  despliegue un 404 cacheado en el borde dejaría a todos sin ese trozo.

- **La cámara, sólo en el documento del panel** (AC-41.14, T-4.17; 02 §12, enmienda del 17
  de diciembre de 2026): toda respuesta lleva `camera=(), microphone=(), geolocation=()`,
  salvo el `panel.html` que `RespaldoSpa` sirve en la dirección del panel para una navegación a
  `/admin` o `/admin/…`, que lleva `camera=(self)` para que el dueño lea con la cámara el QR de un aparato. La
  excepción vive aquí y no en la ruta: `app.core.estaticos` sólo **declara** que lo que manda
  es el documento de la SPA (`marcar_documento_spa`) y el middleware decide por la ruta de la
  petición (`es_navegacion_al_panel`). Una ruta con `%` o con un segmento `.` o `..` se queda
  con la política general aunque el enrutador la sirva como `/admin/…`: ningún navegador
  manda una navegación así, y lo dudoso no relaja nada. La API (`/api/v1/admin/…` incluida),
  los estáticos, los errores (que no marcan) y el 500 (por fuera del middleware) conservan
  `camera=()`.

`MiddlewareCabecerasSeguridad` es ASGI puro, como `MiddlewareRequestId`, y se añade **antes**
que él en `create_app` (queda por dentro; el de `request_id` sigue siendo el más externo).
Las cabeceras se calculan una vez al crear la aplicación, no por petición.
"""

from __future__ import annotations

import inspect
import logging
import re
from collections.abc import Iterable, Mapping
from typing import Any
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, Response
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core import observabilidad
from app.core.config import Settings
from app.core.sitios import CARTA, PANEL, Sitio, Sitios

log = logging.getLogger("carta.cabeceras")

HSTS = "max-age=31536000; includeSubDomains"
REFERRER_POLICY = "strict-origin-when-cross-origin"
PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()"
# Sólo el documento de la SPA para `/admin` y `/admin/…` (AC-41.14): el lector de QR del
# aparato (T-3.28). Micrófono y ubicación siguen cerrados.
PERMISSIONS_POLICY_PANEL = "camera=(self), microphone=(), geolocation=()"
PREFIJO_PANEL = "/admin"
# El panel corta la referencia con quien abrió su ventana (una página de la carta no la ve ni la
# maneja) y conserva la de la ventana emergente de Google.
COOP_PANEL = "same-origin-allow-popups"

# Sólo host (letras, dígitos, puntos y guiones) y puerto opcional: nada que pueda colarse
# como otra directiva o romper la cabecera.
_HOST_VALIDO = re.compile(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?")


def origen_imagenes(url_publica: str | None) -> str | None:
    """Origen (`esquema://host[:puerto]`) de `R2_URL_PUBLICA` para `img-src`, o `None`.

    Acepta `http` y `https` (en desarrollo puede ser un S3 local). Credenciales, espacios,
    `;` o cualquier otra cosa que no sea un origen limpio devuelven `None` con un aviso en el
    log: la política se queda en `'self'` y las fotos no cargan, que es visible y seguro.
    """
    if not url_publica or not url_publica.strip():
        return None
    try:
        partes = urlsplit(url_publica.strip())
    except ValueError:
        partes = None
    if (
        partes is None
        or partes.scheme not in ("http", "https")
        or not partes.netloc
        or "@" in partes.netloc
        or not _HOST_VALIDO.fullmatch(partes.netloc.lower())
    ):
        log.warning("R2_URL_PUBLICA no es un origen válido; img-src se queda en 'self'")
        return None
    return f"{partes.scheme}://{partes.netloc.lower()}"


def origenes_https(lista: str | None, variable: str = "FIREBASE_CSP_*") -> tuple[str, ...]:
    """Orígenes `https://host[:puerto]` de una lista separada por espacios o comas.

    Para abrir la CSP a Firebase Auth desde `Settings` (02 §12, T-1.2). Cada entrada debe
    ser un origen limpio por HTTPS (sin ruta salvo `/`, sin comodines, sin credenciales ni
    `;`); las demás se descartan con un aviso: una variable mal puesta no abre la política.
    Sin repetidos y en el orden dado.
    """
    if not lista:
        return ()
    origenes: list[str] = []
    for entrada in re.split(r"[\s,]+", lista.strip()):
        if not entrada:
            continue
        try:
            partes = urlsplit(entrada)
        except ValueError:
            partes = None
        if (
            partes is None
            or partes.scheme != "https"
            or "@" in partes.netloc
            or partes.path not in ("", "/")
            or partes.query
            or partes.fragment
            or not _HOST_VALIDO.fullmatch(partes.netloc.lower())
        ):
            log.warning("%s: se ignora una entrada que no es un origen https limpio", variable)
            continue
        origen = f"https://{partes.netloc.lower()}"
        if origen not in origenes:
            origenes.append(origen)
    return tuple(origenes)


NADIE = "'none'"


def _fuente(origenes: Iterable[str]) -> str:
    return " ".join(("'self'", *origenes))


def politica_csp(
    origen_imagenes_externas: str | None,
    *,
    connect_src: Iterable[str] = (),
    script_src: Iterable[str] = (),
    frame_src: Iterable[str] = (),
    al_final: Iterable[str] = (),
) -> str:
    """La política exacta de 02 §12, con el origen de R2 en `img-src` y, sólo en el panel, los de
    Firebase Auth en `connect-src`, `script-src` y `frame-src` (`cabeceras_seguridad`). `al_final`
    son directivas enteras: las de Trusted Types cuando se exigen."""
    img_src = "'self'" if not origen_imagenes_externas else f"'self' {origen_imagenes_externas}"
    marcos = tuple(frame_src)
    directivas = [
        "default-src 'self'",
        f"script-src {_fuente(script_src)}",
        "style-src 'self'",
        "font-src 'self'",
        f"img-src {img_src}",
        "manifest-src 'self'",
        f"connect-src {_fuente(connect_src)}",
        # Sin `'self'`: Carta no se enmarca a sí misma. El SDK de Firebase Auth abre en el panel
        # un iframe oculto de `<proyecto>.firebaseapp.com`.
        f"frame-src {' '.join(marcos) or NADIE}",
        f"object-src {NADIE}",
        # `default-src` no cubre estas tres: sin `frame-ancestors` la pantalla de PIN se
        # podría embeber en un iframe ajeno (clickjacking).
        f"frame-ancestors {NADIE}",
        f"base-uri {NADIE}",
        "form-action 'self'",
        *al_final,
    ]
    return "; ".join(directivas)


CSP_SIN_IMAGENES_EXTERNAS = politica_csp(None)


def directivas_de_trusted_types(sitio: Sitio) -> tuple[str, ...]:
    """Las de cada dirección. La lista de nombres, sólo en la carta: en el panel los pone Google."""
    exige = "require-trusted-types-for 'script'"
    return (exige,) if sitio == PANEL else (exige, "trusted-types carta")


def _origen_de_sentry(ajustes: Settings) -> tuple[str, ...]:
    """El host de ingesta del DSN de la PWA (T-4.2), y sólo él: la PWA manda ahí sus errores. Un
    DSN con otra forma no abre nada (se avisa)."""
    if not ajustes.SENTRY_DSN_PWA:
        return ()
    origen = observabilidad.host_de_ingesta(ajustes.SENTRY_DSN_PWA)
    if origen is None:
        log.warning("SENTRY_DSN_PWA no es un DSN por https; connect-src no se abre")
        return ()
    return (origen,)


def cabeceras_seguridad(ajustes: Settings, sitio: Sitio = CARTA) -> dict[str, str]:
    """Las cabeceras que lleva toda respuesta de una dirección en este entorno (ADR-023 §5).

    Sólo la política del panel se abre a Google (Firebase Auth): en la carta nadie entra con esa
    cuenta (AC-43.7). La de la carta es la más estrecha, y por eso la de por omisión."""

    def de_firebase(variable: str) -> tuple[str, ...]:
        return origenes_https(getattr(ajustes, variable), variable) if sitio == PANEL else ()

    trusted_types = directivas_de_trusted_types(sitio)
    cabeceras = {
        "Content-Security-Policy": politica_csp(
            origen_imagenes(ajustes.R2_URL_PUBLICA),
            connect_src=(*de_firebase("FIREBASE_CSP_CONNECT_SRC"), *_origen_de_sentry(ajustes)),
            script_src=de_firebase("FIREBASE_CSP_SCRIPT_SRC"),
            frame_src=de_firebase("FIREBASE_CSP_FRAME_SRC"),
            al_final=trusted_types if ajustes.TRUSTED_TYPES == "exigir" else (),
        ),
        # Navegadores sin `frame-ancestors`; los demás ignoran esta cabecera cuando hay CSP.
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": REFERRER_POLICY,
        "Permissions-Policy": PERMISSIONS_POLICY,
    }
    if ajustes.TRUSTED_TYPES == "informar":
        cabeceras["Content-Security-Policy-Report-Only"] = "; ".join(trusted_types)
    if sitio == PANEL:
        cabeceras["Cross-Origin-Opener-Policy"] = COOP_PANEL
    if not ajustes.es_desarrollo:
        cabeceras["Strict-Transport-Security"] = HSTS
    return cabeceras


class CabecerasPorDireccion:
    """Las cabeceras de cada dirección, calculadas una vez al crear la aplicación."""

    def __init__(
        self, sitios: Sitios, *, carta: Mapping[str, str], panel: Mapping[str, str]
    ) -> None:
        self.sitios = sitios
        self.carta = dict(carta)
        self.panel = dict(panel)

    @classmethod
    def de(cls, ajustes: Settings, sitios: Sitios) -> CabecerasPorDireccion:
        return cls(
            sitios,
            carta=cabeceras_seguridad(ajustes, CARTA),
            panel=cabeceras_seguridad(ajustes, PANEL),
        )

    def para(self, scope: Scope) -> Mapping[str, str]:
        """Las de la dirección que pidió el cliente. Con cualquier otro nombre, las de la carta."""
        return self.panel if self.sitios.sitio_de(scope) == PANEL else self.carta


def poner_cabeceras(destino: MutableHeaders, cabeceras: Mapping[str, str]) -> None:
    """Fija (no añade) cada cabecera: una ruta no puede relajar la política."""
    for nombre, valor in cabeceras.items():
        destino[nombre] = valor


# La documentación interactiva de FastAPI (Swagger desde un CDN, con un script en línea) no
# funciona bajo la CSP. Fuera de desarrollo no se publica (`create_app`); en desarrollo estas
# rutas, y sólo éstas, salen sin CSP (las demás cabeceras se conservan).
RUTAS_DOCS = frozenset({"/docs", "/docs/oauth2-redirect", "/redoc"})
CABECERAS_CSP = frozenset({"content-security-policy", "content-security-policy-report-only"})


# Respuestas autenticadas (operador y personal): nunca en una caché compartida ni en el disco
# del navegador. Sólo si la ruta no puso su propio `Cache-Control` (las envolturas de error
# llevan `no-store`; el ETag del sondeo de `/op` pondrá el suyo). Revisión de T-1.2, B4.
CACHE_PRIVADA = "private, no-store"
PREFIJOS_PRIVADOS = ("/api/v1/admin", "/api/v1/op")


def es_ruta_privada(ruta: str, prefijos: Iterable[str] = PREFIJOS_PRIVADOS) -> bool:
    return any(ruta == p or ruta.startswith(p + "/") for p in prefijos)


# Clave del `scope` donde el middleware deja la marca que `app.core.estaticos` enciende al
# servir el `index.html` de la SPA. Es un objeto mutable: si algún middleware intermedio copia
# el `scope` ({**scope}), la copia apunta a la misma marca.
CLAVE_DOCUMENTO_SPA = "carta.documento_spa"
# Un documento servido (o revalidado); cualquier otro estado es un error y no relaja nada.
ESTADOS_DOCUMENTO = frozenset({200, 304})


class _MarcaDocumento:
    __slots__ = ("servido",)

    def __init__(self) -> None:
        self.servido = False


def marcar_documento_spa(scope: Scope) -> None:
    """La llama `RespaldoSpa` justo antes de mandar el `index.html` (200 o 304). No decide
    nada: la política la elige el middleware con la ruta de la petición."""
    marca = scope.get(CLAVE_DOCUMENTO_SPA)
    if isinstance(marca, _MarcaDocumento):
        marca.servido = True


def es_navegacion_al_panel(scope: Scope) -> bool:
    """`/admin` o `/admin/…` escrito llano: sin `%` en la ruta cruda y sin segmentos `.` o `..`.

    `/administrador`, `/adminx`, `/m/admin` o `/api/v1/admin/…` no lo son. Una ruta con escapes
    (`/admin%2Fx`, `/m/%2e%2e/admin`) o con `..` (`/admin/../m/x`) tampoco, aunque el enrutador
    la sirva como `/admin/…`: el navegador normaliza antes de pedir, así que eso no es una
    navegación real, y la duda se resuelve hacia la política general.
    """
    ruta: str = scope.get("path", "")
    if not (ruta == PREFIJO_PANEL or ruta.startswith(PREFIJO_PANEL + "/")):
        return False
    if any(segmento in (".", "..") for segmento in ruta.split("/")):
        return False
    cruda = scope.get("raw_path")
    if isinstance(cruda, bytes | bytearray):
        # Algunos clientes ASGI (httpx) dejan la consulta en `raw_path`; uvicorn no.
        cruda = bytes(cruda).split(b"?", 1)[0]
        if b"%" in cruda or cruda.decode("latin-1") != ruta:
            return False
    return True


class MiddlewareCabecerasSeguridad:
    def __init__(
        self,
        app: ASGIApp,
        cabeceras: CabecerasPorDireccion,
        sin_csp: Iterable[str] = (),
        privadas: Iterable[str] = PREFIJOS_PRIVADOS,
    ) -> None:
        self.app = app
        self.cabeceras = cabeceras
        self.sin_csp = frozenset(sin_csp)
        self.privadas = tuple(privadas)
        # La excepción del documento sólo toca `Permissions-Policy`, y sólo si ya estaba en la
        # política del panel (un middleware sin ella no la gana por esta vía).
        self.documento_panel = {
            k: (PERMISSIONS_POLICY_PANEL if k.lower() == "permissions-policy" else v)
            for k, v in cabeceras.panel.items()
        }

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        a_poner = self.cabeceras.para(scope)
        en_el_panel = a_poner is self.cabeceras.panel
        if scope["path"] in self.sin_csp:
            a_poner = {k: v for k, v in a_poner.items() if k.lower() not in CABECERAS_CSP}
        privada = es_ruta_privada(scope["path"], self.privadas)
        marca: _MarcaDocumento | None = None
        if en_el_panel and es_navegacion_al_panel(scope):
            marca = _MarcaDocumento()
            scope[CLAVE_DOCUMENTO_SPA] = marca

        async def enviar(mensaje: Message) -> None:
            if mensaje["type"] == "http.response.start":
                cabeceras = MutableHeaders(raw=list(mensaje.get("headers", [])))
                documento = (
                    marca is not None
                    and marca.servido
                    and mensaje.get("status") in ESTADOS_DOCUMENTO
                )
                poner_cabeceras(cabeceras, self.documento_panel if documento else a_poner)
                if privada and "cache-control" not in cabeceras:
                    cabeceras["Cache-Control"] = CACHE_PRIVADA
                mensaje = {**mensaje, "headers": cabeceras.raw}
            await send(mensaje)

        await self.app(scope, receive, enviar)


def registrar_cabeceras_seguridad(
    app: FastAPI, cabeceras: CabecerasPorDireccion, sin_csp: Iterable[str] = ()
) -> None:
    """Añade el middleware y envuelve el manejador del 500 para que ese camino también las lleve.

    Llámala después de `registrar_manejadores` (necesita el manejador de `Exception`) y antes
    de `add_middleware(MiddlewareRequestId)`. Un `add_exception_handler(Exception, ...)`
    posterior pisaría la envoltura en silencio: lo vigila una prueba por el nombre del manejador.
    """
    app.add_middleware(MiddlewareCabecerasSeguridad, cabeceras=cabeceras, sin_csp=sin_csp)

    manejador_original = app.exception_handlers[Exception]

    async def manejar_500_con_cabeceras(request: Request, exc: Exception) -> Response:
        respuesta: Any = manejador_original(request, exc)
        if inspect.isawaitable(respuesta):
            respuesta = await respuesta
        poner_cabeceras(respuesta.headers, cabeceras.para(request.scope))
        return respuesta  # type: ignore[no-any-return]

    app.add_exception_handler(Exception, manejar_500_con_cabeceras)
