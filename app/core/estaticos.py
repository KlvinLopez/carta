"""La API sirve la PWA construida (`frontend/dist`), sin proxy delante (ADR-010, ADR-015).

Qué se sirve y con qué caché:

- `/assets/*`, `/panel-assets/*` y `/fonts/*` (nombres con hash, o fuentes que no cambian):
  `Cache-Control: public, max-age=31536000, immutable`.
- `index.html` para `/`, `/m/*` y `/staff/*`, y `panel.html` para `/admin*` (la entrada propia
  del panel, ADR-023 §4): `Cache-Control: no-cache` (el navegador revalida siempre y recibe 304 si
  no cambió). En qué dirección existe cada ruta lo decide antes `app.core.sitios`: aquí nunca
  llegan las de la otra, ni `/panel.html` por su nombre.
- Los archivos sueltos de la raíz del dist (`manifest.webmanifest`, íconos): `no-cache`.
- Lo que se revalida sale con `ETag` y **sin `Last-Modified`** (`_sin_fecha`).
- `/sw.js`: en la carta, el del build. En el panel, que no lleva *service worker*,
  `WORKER_DE_APAGADO`, que no sale del build y se sirve aunque no lo haya.
- Nada oculto: ningún segmento que empiece por `.` se sirve (`.vite/`, `.env`).

Qué no:

- `/api/...` sin ruta sigue siendo 404 JSON; un asset inexistente también (envoltura de
  `app.core.errores`), nunca `index.html`.
- Cualquier otra ruta (`/wp-admin`, `/otra`) es 404 JSON: la SPA sólo vive bajo sus prefijos.
- Sólo `GET` y `HEAD`; nada fuera del dist (`..`, dotfiles, directorios).

Cómo: un montaje de `StaticFiles` por cada carpeta inmutable, y `RespaldoSpa` como
`router.default`, el ASGI al que Starlette recurre **cuando ninguna ruta coincide** (en lugar
de su `not_found`). Así `/health`, `/docs` y la API conservan sus 405 (un montaje en `/` o una
ruta comodín los taparía), y una ruta de la SPA con `%` mal codificado (`/m/%ZZ`) llega aquí
tal cual y recibe `index.html`: React Router absorbe el `decodeURI` fallido.

Si el dist no existe la aplicación arranca igual (aviso en el log): `/` responde 404 con la
envoltura y el código `FRONTEND_NO_CONSTRUIDO`; `/assets/*` 404 (`check_dir=False`). Con un dist sin
`panel.html` pasa lo mismo sólo en `/admin*`: nunca se entrega el documento de la otra dirección.

`/docs` y `/redoc` sólo existen en desarrollo (ver `app.core.cabeceras.RUTAS_DOCS`).
"""

from __future__ import annotations

import logging
import mimetypes
import os
from email.utils import parsedate_to_datetime
from pathlib import Path

from fastapi import FastAPI
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import FileResponse, Response
from starlette.staticfiles import NotModifiedResponse, StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.cabeceras import marcar_documento_spa
from app.core.errores import ErrorCarta
from app.core.sitios import (
    CLAVE_SITIO,
    DOCUMENTO_AVISOS,
    DOCUMENTO_PANEL,
    PAGINA_AVISOS,
    PAGINAS_COMENSAL,
    PAGINAS_PANEL,
    PAGINAS_PERSONAL,
    PANEL,
    WORKER,
    Sitios,
)

log = logging.getLogger("carta.estaticos")

# `python:3.12-slim` no trae /etc/mime.types: sin esto las fuentes saldrían como octet-stream.
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("application/manifest+json", ".webmanifest")

CACHE_INMUTABLE = "public, max-age=31536000, immutable"
CACHE_REVALIDAR = "no-cache"
DOCUMENTO_CARTA = "index.html"
DOCUMENTOS = (DOCUMENTO_CARTA, DOCUMENTO_PANEL)
CARPETAS_INMUTABLES = ("assets", "panel-assets", "fonts")
# Lo que hay en `/admin/avisos/` (ADR-025 §2) y de qué archivo del dist sale. Lo demás de ahí no
# existe: nunca `panel.html`, que pediría la sesión en una página que no la tiene.
ARCHIVOS_DE_AVISOS = {
    f"{PAGINA_AVISOS.ruta}/": DOCUMENTO_AVISOS,
    f"{PAGINA_AVISOS.ruta}/sw.js": "admin/avisos/sw.js",
    f"{PAGINA_AVISOS.ruta}/app.webmanifest": "admin/avisos/app.webmanifest",
}
# El `/sw.js` del panel (AC-43.14). Una versión anterior a T-4.39 instala el suyo en las dos
# direcciones: tras una marcha atrás se queda en la del panel, y con la red a más de 3 s contesta con
# su `index.html` en lugar de `panel.html`, cuyo código es el que lo quitaría. El navegador busca
# `/sw.js` en cada visita, aunque la página la haya puesto el worker viejo: éste lo releva, se da de
# baja, borra sus cachés y vuelve a cargar las páginas que aquél controlaba, ya sin nadie en medio.
# No se espera a `navigate`: el relevo no depende de que la red conteste.
WORKER_DE_APAGADO = Path(__file__).with_name("worker_de_apagado.js").read_text(encoding="utf-8")
MENSAJE_SIN_FRONTEND = (
    "Frontend no construido: falta {} en FRONTEND_DIST "
    "(`npm --prefix frontend run build`, o usa la imagen de Docker)."
)


def documento_de(ruta: str) -> str | None:
    """El documento de la SPA que contesta en esa ruta, o `None` si no es de la SPA."""
    if PAGINAS_PANEL.cubre(ruta):
        return DOCUMENTO_PANEL
    if ruta == "/" or PAGINAS_COMENSAL.cubre(ruta) or PAGINAS_PERSONAL.cubre(ruta):
        return DOCUMENTO_CARTA
    return None


class EstaticosInmutables(StaticFiles):
    """`StaticFiles` cuyos archivos (y sus 304) llevan caché de un año.

    Se monta con `check_dir=False` para que la aplicación arranque sin dist; `StaticFiles`
    vuelve a comprobar el directorio en la primera petición y lanzaría `RuntimeError` (500):
    aquí un directorio ausente es un 404 normal.
    """

    async def check_config(self) -> None:
        if self.directory is not None and not os.path.isdir(self.directory):
            raise HTTPException(status_code=404)
        await super().check_config()

    async def get_response(self, path: str, scope: Scope) -> Response:
        # Nada oculto (`.vite/manifest.json`, `.DS_Store`): un segmento con punto inicial es 404.
        if any(segmento.startswith(".") for segmento in path.split(os.sep) if segmento):
            raise HTTPException(status_code=404)
        respuesta = await super().get_response(path, scope)
        respuesta.headers["Cache-Control"] = CACHE_INMUTABLE
        return respuesta


class RespaldoSpa:
    """ASGI para lo que ninguna ruta atendió: un documento de la SPA (`index.html` o `panel.html`),
    un archivo de la raíz del dist o 404."""

    def __init__(self, dist: Path, no_encontrado: ASGIApp) -> None:
        self.dist = dist
        self._no_encontrado = no_encontrado

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._no_encontrado(scope, receive, send)
            return
        if scope["method"] not in ("GET", "HEAD"):
            raise HTTPException(status_code=404)

        ruta = _ruta_sin_root_path(scope)
        if WORKER.cubre(ruta) and scope.get(CLAVE_SITIO) == PANEL:
            apagado = Response(
                WORKER_DE_APAGADO,
                media_type="text/javascript",
                headers={"Cache-Control": CACHE_REVALIDAR},
            )
            await apagado(scope, receive, send)
            return
        if PAGINA_AVISOS.cubre(ruta):
            await self._de_avisos(ruta, scope)(scope, receive, _sin_fecha(send))
            return
        documento = documento_de(ruta)
        if documento is not None:
            archivo = self.dist / documento
            if not archivo.is_file():
                raise ErrorCarta(
                    "FRONTEND_NO_CONSTRUIDO", MENSAJE_SIN_FRONTEND.format(documento), 404
                )
        else:
            candidato = self._archivo_de_la_raiz(ruta)
            if candidato is None:
                raise HTTPException(status_code=404)
            archivo = candidato
        respuesta: Response = _respuesta_revalidable(archivo, scope)
        if archivo.name in DOCUMENTOS:
            # Sólo declara qué es; la política de permisos la decide `app.core.cabeceras`
            # por la ruta (AC-41.14: la cámara, sólo en el documento de `/admin`).
            marcar_documento_spa(scope)
        await respuesta(scope, receive, _sin_fecha(send))

    def _de_avisos(self, ruta: str, scope: Scope) -> Response:
        if ruta == PAGINA_AVISOS.ruta:
            # Con la barra: sin ella la página queda fuera del alcance de su worker.
            return Response(
                status_code=302,
                headers={"Location": f"{ruta}/", "Cache-Control": "no-store"},
            )
        relativo = ARCHIVOS_DE_AVISOS.get(ruta)
        if relativo is None or not (self.dist / relativo).is_file():
            if relativo == DOCUMENTO_AVISOS:
                raise ErrorCarta(
                    "FRONTEND_NO_CONSTRUIDO", MENSAJE_SIN_FRONTEND.format(relativo), 404
                )
            raise HTTPException(status_code=404)
        return _respuesta_revalidable(self.dist / relativo, scope)

    def _archivo_de_la_raiz(self, ruta: str) -> Path | None:
        """`/manifest.webmanifest`, `/icono.svg`…: un archivo regular directamente en el dist."""
        nombre = ruta[1:]
        if not nombre or "/" in nombre or nombre.startswith("."):
            return None
        candidato = self.dist / nombre
        try:
            if candidato.is_file() and candidato.resolve().parent == self.dist.resolve():
                return candidato
        except (OSError, ValueError):
            return None
        return None


def _sin_fecha(send: Send) -> Send:
    """Quita `Last-Modified` de lo que se revalida: el navegador guarda sólo el `ETag` y pregunta
    sólo con él.

    Una marcha atrás sirve archivos con fecha anterior, y hasta v0.2.0 la fecha contaba aunque el
    `ETag` no coincidiera: esa versión contestaba 304 y el navegador conservaba la página nueva,
    que pide archivos que la imagen anterior no tiene. Se quita al enviar y no de la respuesta,
    porque `FileResponse` lee ahí la suya para `If-Range`.
    """

    async def enviar(mensaje: Message) -> None:
        if mensaje["type"] == "http.response.start":
            del MutableHeaders(scope=mensaje)["last-modified"]
        await send(mensaje)

    return enviar


def _respuesta_revalidable(archivo: Path, scope: Scope) -> Response:
    """`FileResponse` con `no-cache`, o 304 si el navegador ya tiene esta versión.

    `FileResponse` sola no mira `If-None-Match`; se calcula aquí con sus mismas cabeceras
    (`ETag`, `Last-Modified`), como hace `StaticFiles`.
    """
    stat_result = os.stat(archivo)
    media_type = "text/html" if archivo.name in DOCUMENTOS else None
    respuesta = FileResponse(
        archivo,
        stat_result=stat_result,
        media_type=media_type,
        headers={"Cache-Control": CACHE_REVALIDAR},
    )
    if _no_modificado(respuesta.headers, Headers(scope=scope)):
        return NotModifiedResponse(respuesta.headers)
    return respuesta


def _no_modificado(respuesta: Headers, peticion: Headers) -> bool:
    """Si viene `If-None-Match`, decide sólo él; la fecha cuenta sin él (RFC 9110 §13.1.3)."""
    if_none_match = peticion.get("if-none-match")
    if if_none_match is not None:
        etags = [e.strip().removeprefix("W/") for e in if_none_match.split(",")]
        return "*" in etags or respuesta["etag"].removeprefix("W/") in etags
    if_modified_since = peticion.get("if-modified-since")
    last_modified = respuesta.get("last-modified")
    if if_modified_since and last_modified:
        try:
            return parsedate_to_datetime(last_modified) <= parsedate_to_datetime(if_modified_since)
        except (TypeError, ValueError):
            return False
    return False


def _ruta_sin_root_path(scope: Scope) -> str:
    ruta: str = scope["path"]
    root_path: str = scope.get("root_path", "")
    if root_path and ruta.startswith(root_path):
        return ruta[len(root_path) :] or "/"
    return ruta


def archivos_de_la_raiz(dist: Path) -> list[str]:
    """Las rutas de los archivos que el build deja sueltos en su raíz (`/sw.js`, `/icono.svg`…)."""
    if not dist.is_dir():
        return []
    return sorted(
        f"/{archivo.name}"
        for archivo in dist.iterdir()
        if archivo.is_file() and not archivo.name.startswith(".")
    )


def montar_frontend(app: FastAPI, dist: Path, sitios: Sitios) -> None:
    """Monta el dist en la aplicación. Se llama al final de `create_app`, después de las rutas."""
    documentos = (
        (DOCUMENTO_CARTA, "/"),
        (DOCUMENTO_PANEL, PAGINAS_PANEL.ruta),
        (DOCUMENTO_AVISOS, f"{PAGINA_AVISOS.ruta}/"),
    )
    for documento, ruta in documentos:
        if not (dist / documento).is_file():
            log.warning(
                "frontend no construido: no existe %s; `%s` responderá 404", dist / documento, ruta
            )
    for ruta in sitios.sin_clasificar(archivos_de_la_raiz(dist)):
        # La prueba no ve lo que añade el build de verdad: que al menos lo diga el arranque.
        log.error(
            "%s no está en `app.core.sitios.TABLA`: responde 404 en las dos direcciones", ruta
        )
    for carpeta in CARPETAS_INMUTABLES:
        app.mount(
            f"/{carpeta}",
            EstaticosInmutables(directory=dist / carpeta, check_dir=False),
            name=carpeta,
        )
    app.router.default = RespaldoSpa(dist, app.router.not_found)
