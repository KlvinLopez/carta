"""T-0.6: cabeceras de seguridad (02_Arquitectura_v1 §12) en **todas** las respuestas.

Estáticos, SPA, API, errores manejados (404, 405, 422) y el 500 de una excepción no controlada
(que `ServerErrorMiddleware` envía por fuera de todo middleware) llevan CSP, `X-Frame-Options`,
`nosniff`, `Referrer-Policy` y `Permissions-Policy`; HSTS sólo fuera de desarrollo y pruebas.
Toda envoltura de error lleva `Cache-Control: no-store`. Los valores se comparan con literales
(`tests/cabeceras_pruebas.py`), los de la dirección de cada respuesta (T-4.39, ADR-023 §5): la
aplicación de prueba lleva Firebase, y así la política de la carta y la del panel son distintas.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.core.cabeceras import (
    RUTAS_DOCS,
    CabecerasPorDireccion,
    MiddlewareCabecerasSeguridad,
)
from app.core.config import Settings, settings
from app.core.peticion import MiddlewareRequestId
from app.core.sitios import MiddlewareSitios, Sitios
from app.main import app, create_app
from tests.cabeceras_pruebas import (
    CON_CAMARA,
    CSP_CARTA,
    CSP_CARTA_SIN_TT,
    CSP_PANEL,
    FIREBASE_STAGING,
    HSTS,
    SIN_CAMARA,
    TT_CARTA,
    TT_PANEL,
    comprobar_carta,
    comprobar_panel,
    poner_firebase,
)
from tests.dist_pruebas import construir_dist
from tests.sitios_pruebas import BASE_DEL_CLIENTE, SITIO_CARTA, SITIO_PANEL, por_su_direccion


def _cliente_de(aplicacion: FastAPI) -> AsyncClient:
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    return AsyncClient(
        transport=transporte,
        base_url=BASE_DEL_CLIENTE,
        event_hooks={"request": [por_su_direccion]},
    )


@pytest.fixture
def aplicacion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    """La aplicación real con un dist mínimo, más una ruta que falla a propósito."""
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)
    # Como en CI: fuera de desarrollo no hay /docs (localmente ENTORNO es desarrollo).
    monkeypatch.setattr(settings, "ENTORNO", "pruebas")
    poner_firebase(monkeypatch)
    aplicacion = create_app()

    async def explota() -> None:
        raise RuntimeError("detalle interno")

    # Una en cada dirección (T-4.39): el 500 lleva las cabeceras de la suya.
    aplicacion.add_api_route("/api/v1/p/explota", explota)
    aplicacion.add_api_route("/api/v1/admin/explota", explota)
    return aplicacion


@pytest.fixture
async def cliente_app(aplicacion: FastAPI) -> AsyncIterator[AsyncClient]:
    async with _cliente_de(aplicacion) as c:
        yield c


def _comprobar(respuesta: Any) -> None:
    """Las de la dirección a la que fue la petición, sin la cámara."""
    del_panel = respuesta.request.headers["host"] == SITIO_PANEL
    (comprobar_panel if del_panel else comprobar_carta)(respuesta)
    # En pruebas (y desarrollo) la aplicación corre por HTTP: sin HSTS.
    assert "strict-transport-security" not in respuesta.headers


@pytest.mark.parametrize(
    ("metodo", "ruta", "estado", "cuerpo"),
    [
        ("GET", "/health", 200, None),  # API, JSON
        ("HEAD", "/health", 200, None),
        ("GET", "/", 200, None),  # SPA, index.html
        ("GET", "/m/abc", 200, None),
        ("GET", "/assets/Area-a1b2c3d4.js", 200, None),  # estático inmutable
        ("GET", "/panel-assets/panel-c9d0e1f2.js", 200, None),  # el del panel
        ("GET", "/fonts/DMSans-variable-latin.woff2", 200, None),
        ("GET", "/manifest.webmanifest", 200, None),
        ("GET", "/assets/no-existe.js", 404, None),  # error de StaticFiles, envoltura
        ("GET", "/api/v1/nada", 404, None),  # 404 del enrutador
        ("DELETE", "/health", 405, None),  # HTTPException con cabeceras propias (Allow)
        ("POST", "/api/v1/admin/restaurantes", 401, {}),  # sin token (T-1.2), antes del 422
        # Excepción no controlada: ServerErrorMiddleware, en cada dirección.
        ("GET", "/api/v1/p/explota", 500, None),
        ("GET", "/api/v1/admin/explota", 500, None),
        ("GET", "/openapi.json", 200, None),
        ("GET", "/docs", 404, None),  # fuera de desarrollo no se publica
    ],
)
async def test_toda_respuesta_lleva_las_cabeceras_de_seguridad(
    cliente_app: AsyncClient, metodo: str, ruta: str, estado: int, cuerpo: Any
) -> None:
    respuesta = await cliente_app.request(metodo, ruta, json=cuerpo)
    assert respuesta.status_code == estado, respuesta.text
    _comprobar(respuesta)


@pytest.mark.parametrize(
    ("metodo", "ruta", "estado", "cuerpo"),
    [
        ("GET", "/assets/no-existe.js", 404, None),
        ("GET", "/fonts/no-existe.woff2", 404, None),
        ("GET", "/api/v1/nada", 404, None),
        ("GET", "/no-existe.txt", 404, None),
        ("DELETE", "/health", 405, None),
        ("POST", "/api/v1/admin/restaurantes", 401, {}),
        ("GET", "/api/v1/p/explota", 500, None),
        ("GET", "/api/v1/admin/explota", 500, None),
    ],
)
async def test_los_errores_no_son_cacheables(
    cliente_app: AsyncClient, metodo: str, ruta: str, estado: int, cuerpo: Any
) -> None:
    """Cloudflare cachea por defecto los 404 de `.js`, `.css` y `.woff2`: en el solape de un
    despliegue, un 404 cacheado en el borde dejaría a todos sin ese trozo."""
    respuesta = await cliente_app.request(metodo, ruta, json=cuerpo)
    assert respuesta.status_code == estado, respuesta.text
    assert respuesta.headers["cache-control"] == "no-store"
    assert "error" in respuesta.json()


@pytest.mark.parametrize("ruta", ["/api/v1/p/explota", "/api/v1/admin/explota"])
async def test_el_500_conserva_la_envoltura_y_el_request_id_con_las_cabeceras(
    cliente_app: AsyncClient, ruta: str
) -> None:
    respuesta = await cliente_app.get(ruta, headers={"X-Request-ID": "rid-cab"})
    assert respuesta.status_code == 500
    assert respuesta.json()["error"]["codigo"] == "ERROR_INTERNO"
    assert respuesta.headers["X-Request-ID"] == "rid-cab"
    _comprobar(respuesta)


def test_el_manejador_del_500_registrado_es_el_envuelto(aplicacion: FastAPI) -> None:
    """Un `add_exception_handler(Exception, ...)` posterior lo pisaría en silencio."""
    manejador = aplicacion.exception_handlers[Exception]
    assert getattr(manejador, "__name__", "") == "manejar_500_con_cabeceras"
    assert app.exception_handlers[Exception].__name__ == "manejar_500_con_cabeceras"


async def test_asset_304_tambien_lleva_las_cabeceras(cliente_app: AsyncClient) -> None:
    primera = await cliente_app.get("/assets/Area-a1b2c3d4.js")
    segunda = await cliente_app.get(
        "/assets/Area-a1b2c3d4.js", headers={"If-None-Match": primera.headers["etag"]}
    )
    assert segunda.status_code == 304
    _comprobar(segunda)


async def test_sin_dist_el_404_de_la_raiz_lleva_las_cabeceras(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(tmp_path / "no-existe"))
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)
    async with _cliente_de(create_app()) as cliente:
        respuesta = await cliente.get("/")
    assert respuesta.status_code == 404
    assert respuesta.headers["cache-control"] == "no-store"
    _comprobar(respuesta)


async def test_csp_incluye_el_dominio_publico_de_r2_cuando_settings_lo_tiene(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", "https://img.carta.mx/fotos/")
    poner_firebase(monkeypatch)
    async with _cliente_de(create_app()) as cliente:
        respuestas = [await cliente.get(ruta) for ruta in ("/", "/health", "/admin")]
    for respuesta, csp in zip(respuestas, (CSP_CARTA, CSP_CARTA, CSP_PANEL), strict=True):
        assert respuesta.headers["content-security-policy"] == csp.replace(
            "img-src 'self'", "img-src 'self' https://img.carta.mx"
        )


def _con_estas_cabeceras(ajustes: Settings) -> FastAPI:
    """Una aplicación con sólo el middleware de cabeceras, sin el filtro."""
    aplicacion = FastAPI()
    aplicacion.add_middleware(
        MiddlewareCabecerasSeguridad,
        cabeceras=CabecerasPorDireccion.de(ajustes, Sitios(SITIO_CARTA, SITIO_PANEL)),
    )
    return aplicacion


async def test_hsts_en_staging_y_produccion() -> None:
    """Fuera de desarrollo y pruebas la aplicación va por HTTPS (Railway o Caddy): HSTS."""
    for entorno in ("staging", "produccion"):
        # Sin validar: un `Settings` de staging válido exige R2 desde T-1.4 (no es lo probado).
        aplicacion = _con_estas_cabeceras(
            Settings.model_construct(ENTORNO=entorno, SECRET_KEY="x" * 43)
        )

        @aplicacion.get("/")
        @aplicacion.get("/admin")
        async def raiz() -> dict[str, str]:
            return {"ok": "si"}

        async with _cliente_de(aplicacion) as cliente:
            for ruta in ("/", "/admin"):
                respuesta = await cliente.get(ruta)
                assert respuesta.headers["strict-transport-security"] == HSTS
                # Sin Firebase, la del panel sólo se distingue por no llevar lista (T-4.42).
                del_panel = respuesta.request.headers["host"] == SITIO_PANEL
                tt = TT_PANEL if del_panel else TT_CARTA
                assert respuesta.headers["content-security-policy"] == f"{CSP_CARTA_SIN_TT}; {tt}"


def test_el_middleware_de_cabeceras_queda_por_dentro_del_de_request_id() -> None:
    """`MiddlewareRequestId` sigue siendo el más externo (regla de CLAUDE.md); el de cabeceras
    va justo después."""
    clases = [m.cls for m in app.user_middleware]
    assert clases[0] is MiddlewareRequestId
    assert clases[1] is MiddlewareCabecerasSeguridad
    assert clases.count(MiddlewareCabecerasSeguridad) == 1
    # T-4.39: el filtro de las direcciones va por dentro de los dos (su 404 lleva las cabeceras y
    # queda en el log) y por fuera de los límites y del cuerpo.
    assert clases[2] is MiddlewareSitios
    assert clases.count(MiddlewareSitios) == 1


async def test_el_middleware_pisa_una_cabecera_que_una_ruta_intente_relajar() -> None:
    aplicacion = _con_estas_cabeceras(
        Settings.model_construct(ENTORNO="pruebas", SECRET_KEY="x" * 43, **FIREBASE_STAGING)
    )

    @aplicacion.get("/")
    @aplicacion.get("/admin")
    async def relajada() -> Any:
        return JSONResponse(
            {"ok": True},
            headers={
                "Content-Security-Policy": "default-src *",
                "Cross-Origin-Opener-Policy": "unsafe-none",
            },
        )

    async with _cliente_de(aplicacion) as cliente:
        carta = await cliente.get("/")
        panel = await cliente.get("/admin")
    assert carta.headers.get_list("content-security-policy") == [CSP_CARTA]
    comprobar_panel(panel)


# --- /docs: sólo en desarrollo, y sólo ahí sin CSP ------------------------------------------


async def test_en_desarrollo_docs_existe_y_solo_esas_rutas_salen_sin_csp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "ENTORNO", "desarrollo")
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)
    async with _cliente_de(create_app()) as cliente:
        docs = await cliente.get("/docs")
        redoc = await cliente.get("/redoc")
        salud = await cliente.get("/health")
        spa = await cliente.get("/")
    assert docs.status_code == 200 and "swagger" in docs.text.lower()
    assert redoc.status_code == 200
    for sin_csp in (docs, redoc):
        assert "content-security-policy" not in sin_csp.headers
        assert sin_csp.headers["x-frame-options"] == "DENY"
        assert sin_csp.headers["x-content-type-options"] == "nosniff"
    _comprobar(salud)
    _comprobar(spa)
    assert RUTAS_DOCS == {"/docs", "/docs/oauth2-redirect", "/redoc"}


async def test_fuera_de_desarrollo_docs_y_redoc_no_existen_pero_openapi_si(
    cliente_app: AsyncClient,
) -> None:
    for ruta in ("/docs", "/redoc", "/docs/oauth2-redirect"):
        respuesta = await cliente_app.get(ruta)
        assert respuesta.status_code == 404, ruta
        assert respuesta.json()["error"]["codigo"] == "RECURSO_NO_ENCONTRADO"
        _comprobar(respuesta)
    assert (await cliente_app.get("/openapi.json")).status_code == 200


# --- detrás de un proxy -------------------------------------------------------------------


async def test_detras_del_proxy_el_esquema_es_el_de_x_forwarded_proto() -> None:
    """La imagen fija `FORWARDED_ALLOW_IPS=*`: con el middleware de uvicorn configurado así,
    `X-Forwarded-Proto: https` desde la IP del proxy convierte el `scheme` en `https` (307 con
    `Location: https://`, cookies `Secure`, URLs de QR correctas)."""
    aplicacion = FastAPI()

    @aplicacion.get("/esquema")
    async def esquema(request: Request) -> dict[str, str]:
        return {"scheme": request.url.scheme, "host": request.client.host if request.client else ""}

    envuelta = ProxyHeadersMiddleware(aplicacion, trusted_hosts="*")
    transporte = ASGITransport(app=envuelta, raise_app_exceptions=False, client=("10.0.0.5", 1234))
    async with AsyncClient(transport=transporte, base_url=f"http://{SITIO_CARTA}") as cliente:
        respuesta = await cliente.get(
            "/esquema", headers={"X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.9"}
        )
    assert respuesta.json() == {"scheme": "https", "host": "203.0.113.9"}


# --- AC-41.14 (T-4.17): la cámara, sólo en el documento de la SPA para /admin ---------------


@pytest.fixture
def aplicacion_panel(aplicacion: FastAPI) -> FastAPI:
    """La aplicación real con una ruta bajo `/admin/…` que falla con la envoltura (409) y otra
    que revienta (500): ninguna de las dos es el documento de la SPA."""
    from app.core.errores import ErrorCarta

    async def falla() -> None:
        raise ErrorCarta("CONFLICTO_DE_PRUEBA", "Falla a propósito.", 409)

    async def revienta() -> None:
        raise RuntimeError("detalle interno")

    aplicacion.add_api_route("/admin/falla", falla)
    aplicacion.add_api_route("/admin/revienta", revienta)
    return aplicacion


@pytest.mark.ac("AC-41.14")
@pytest.mark.parametrize(
    ("metodo", "ruta"),
    [
        ("GET", "/admin"),
        ("GET", "/admin/"),
        ("GET", "/admin/personal"),
        ("GET", "/admin/pedidos/mesa/3"),
        ("GET", "/admin/personal?pestana=aparatos"),
        ("HEAD", "/admin/personal"),
    ],
)
async def test_el_documento_del_panel_permite_la_camara_a_su_origen(
    cliente_app: AsyncClient, metodo: str, ruta: str
) -> None:
    respuesta = await cliente_app.request(metodo, ruta)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["content-type"].startswith("text/html")
    comprobar_panel(respuesta, camara=True)


@pytest.mark.ac("AC-41.14")
async def test_el_documento_del_panel_revalidado_conserva_la_camara(
    cliente_app: AsyncClient,
) -> None:
    primera = await cliente_app.get("/admin/personal")
    segunda = await cliente_app.get(
        "/admin/personal", headers={"If-None-Match": primera.headers["etag"]}
    )
    assert segunda.status_code == 304
    comprobar_panel(segunda, camara=True)


@pytest.mark.ac("AC-41.14")
@pytest.mark.parametrize(
    ("metodo", "ruta", "estado", "cuerpo"),
    [
        # La API, también la del panel.
        ("POST", "/api/v1/admin/restaurantes", 401, {}),
        ("GET", "/api/v1/admin/restaurantes", 401, None),
        ("GET", "/api/v1/admin", 404, None),
        ("GET", "/health", 200, None),
        # Lo que se parece a /admin y no lo es.
        ("GET", "/administrador", 404, None),
        ("GET", "/adminx", 404, None),
        ("GET", "/ADMIN", 404, None),
        ("GET", "/m/admin", 200, None),
        ("GET", "/staff/admin", 200, None),
        # Las otras áreas y la raíz.
        ("GET", "/", 200, None),
        ("GET", "/m/abc", 200, None),
        ("GET", "/staff/la-ceiba", 200, None),
        ("GET", "/index.html", 200, None),  # el respaldo que precarga el service worker
        # Estáticos.
        ("GET", "/assets/Area-a1b2c3d4.js", 200, None),
        ("GET", "/fonts/DMSans-variable-latin.woff2", 200, None),
        ("GET", "/manifest.webmanifest", 200, None),
        ("GET", "/assets/no-existe.js", 404, None),
        # Errores bajo /admin: no son el documento.
        ("POST", "/admin/personal", 404, None),  # la SPA sólo responde GET y HEAD
        ("DELETE", "/admin", 404, None),
        ("GET", "/admin/falla", 409, None),  # envoltura de un error manejado
        ("GET", "/admin/revienta", 500, None),  # el 500 de ServerErrorMiddleware
        ("DELETE", "/health", 405, None),
    ],
)
async def test_todo_lo_demas_conserva_la_camara_cerrada(
    aplicacion_panel: FastAPI, metodo: str, ruta: str, estado: int, cuerpo: Any
) -> None:
    async with _cliente_de(aplicacion_panel) as cliente:
        respuesta = await cliente.request(metodo, ruta, json=cuerpo)
    assert respuesta.status_code == estado, respuesta.text
    _comprobar(respuesta)
    assert respuesta.headers.get_list("permissions-policy") == [SIN_CAMARA]


@pytest.mark.ac("AC-41.14")
async def test_el_413_de_la_api_del_panel_conserva_la_camara_cerrada(
    cliente_app: AsyncClient,
) -> None:
    cuerpo = b"{" + b" " * (70 * 1024) + b"}"
    respuesta = await cliente_app.post(
        "/api/v1/admin/restaurantes",
        content=cuerpo,
        headers={"Content-Type": "application/json", "Authorization": "Bearer x"},
    )
    assert respuesta.status_code == 413, respuesta.text
    _comprobar(respuesta)


@pytest.mark.ac("AC-41.14")
async def test_sin_dist_el_404_de_admin_conserva_la_camara_cerrada(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(tmp_path / "no-existe"))
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)
    poner_firebase(monkeypatch)
    async with _cliente_de(create_app()) as cliente:
        respuesta = await cliente.get("/admin")
    assert respuesta.status_code == 404
    assert respuesta.json()["error"]["codigo"] == "FRONTEND_NO_CONSTRUIDO"
    _comprobar(respuesta)


async def _pedir_crudo(
    aplicacion: FastAPI, ruta_cruda: bytes, host: str
) -> tuple[int, dict[str, str]]:
    """Como `uvicorn`: `path` decodificado y `raw_path` tal cual llegó, sin normalizar `..`
    (httpx normaliza `..` y los escapes antes de enviar)."""
    from urllib.parse import unquote

    capturado: dict[str, Any] = {}
    mensajes = [{"type": "http.request", "body": b"", "more_body": False}]

    async def receive() -> dict[str, Any]:
        return mensajes.pop(0) if mensajes else {"type": "http.disconnect"}

    async def send(mensaje: dict[str, Any]) -> None:
        if mensaje["type"] == "http.response.start":
            capturado["estado"] = mensaje["status"]
            capturado["cabeceras"] = {
                k.decode("latin-1").lower(): v.decode("latin-1") for k, v in mensaje["headers"]
            }

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": unquote(ruta_cruda.decode("ascii")),
        "raw_path": ruta_cruda,
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", host.encode())],
        "client": ("127.0.0.1", 1234),
        "server": (host, 80),
    }
    await aplicacion(scope, receive, send)
    return capturado["estado"], capturado["cabeceras"]


@pytest.mark.ac("AC-41.14")
@pytest.mark.parametrize(
    "ruta_cruda",
    [
        b"/admin%2Fpersonal",  # el enrutador la sirve como /admin/personal
        b"/admin/%2e%2e/m/abc",
        b"/admin/../m/abc",
        b"/admin/./personal",
        b"/m/../admin",
        b"/m/%2e%2e/admin",
        b"/m/..%2Fadmin",
        b"/%61dmin",  # /admin con una letra escapada
        b"/admin/personal%3F",
    ],
)
async def test_una_ruta_con_escapes_o_puntos_no_relaja_la_camara(
    aplicacion: FastAPI, ruta_cruda: bytes
) -> None:
    # En las dos direcciones (T-4.39): la carta redirige lo que el enrutador vería como `/admin`.
    for host, csp in ((SITIO_PANEL, CSP_PANEL), (SITIO_CARTA, CSP_CARTA)):
        estado, cabeceras = await _pedir_crudo(aplicacion, ruta_cruda, host)
        assert estado in ((200, 404) if host == SITIO_PANEL else (200, 302, 404)), ruta_cruda
        assert cabeceras["permissions-policy"] == SIN_CAMARA, (host, ruta_cruda)
        assert cabeceras["content-security-policy"] == csp, (host, ruta_cruda)


@pytest.mark.ac("AC-41.14")
async def test_la_misma_ruta_cruda_y_llana_si_permite_la_camara(aplicacion: FastAPI) -> None:
    """Control de la prueba anterior: el mismo camino crudo, sin escapes, sí la permite."""
    estado, cabeceras = await _pedir_crudo(aplicacion, b"/admin/personal", SITIO_PANEL)
    assert estado == 200
    assert cabeceras["permissions-policy"] == CON_CAMARA
