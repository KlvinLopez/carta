"""T-0.6: construcción de las cabeceras de seguridad a partir de `Settings`.

Los valores van como literales (los del brief y de 02 §12), no como las constantes del módulo:
una constante cambiada a `max-age=60` pasaría una prueba que la importa.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from app.core.cabeceras import (
    CSP_SIN_IMAGENES_EXTERNAS,
    HSTS,
    CabecerasPorDireccion,
    MiddlewareCabecerasSeguridad,
    cabeceras_seguridad,
    es_navegacion_al_panel,
    marcar_documento_spa,
    origen_imagenes,
    politica_csp,
)
from app.core.config import Settings
from app.core.sitios import CARTA, PANEL, Sitios
from tests.cabeceras_pruebas import (
    CON_CAMARA,
    CSP_CARTA,
    CSP_CARTA_SIN_TT,
    CSP_PANEL,
    CSP_PANEL_SIN_TT,
    FIREBASE_STAGING,
    SIN_CAMARA,
    TT_CARTA,
    TT_PANEL,
)
from tests.cabeceras_pruebas import HSTS as HSTS_02_12
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

COOP = "Cross-Origin-Opener-Policy"


def _ajustes(**valores: object) -> Settings:
    """Sin validar: la política sólo lee los campos, y desde T-1.4 un `Settings` de staging
    o producción válido exige R2 (con su origen en `img-src`), que no es lo que se prueba."""
    base: dict[str, object] = {"ENTORNO": "pruebas", "SECRET_KEY": "x" * 43}
    base.update(valores)
    return Settings.model_construct(**base)


def test_la_csp_es_la_de_02_12_sin_nonces() -> None:
    assert CSP_SIN_IMAGENES_EXTERNAS == CSP_CARTA_SIN_TT
    assert "unsafe-inline" not in CSP_SIN_IMAGENES_EXTERNAS
    assert "nonce" not in CSP_SIN_IMAGENES_EXTERNAS


def test_la_csp_lleva_las_directivas_que_default_src_no_cubre() -> None:
    directivas = {
        d.split(" ", 1)[0]: d.split(" ", 1)[1] for d in CSP_SIN_IMAGENES_EXTERNAS.split("; ")
    }
    assert directivas["frame-ancestors"] == "'none'"
    assert directivas["base-uri"] == "'none'"
    assert directivas["object-src"] == "'none'"
    assert directivas["frame-src"] == "'none'"
    assert directivas["form-action"] == "'self'"


@pytest.mark.parametrize(
    ("url", "origen"),
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("https://img.carta.mx", "https://img.carta.mx"),
        ("https://img.carta.mx/", "https://img.carta.mx"),
        ("https://img.carta.mx/fotos/platillos/", "https://img.carta.mx"),
        ("https://pub-0123abcd.r2.dev", "https://pub-0123abcd.r2.dev"),
        ("http://localhost:9000/carta-publico", "http://localhost:9000"),
        ("HTTPS://IMG.Carta.MX", "https://img.carta.mx"),
        # Lo que no es un origen limpio no entra en una cabecera.
        ("img.carta.mx", None),
        ("ftp://img.carta.mx", None),
        ("https://img.carta.mx; script-src *", None),
        ("https://img.carta.mx https://otro", None),
        ("https://usuario:clave@img.carta.mx", None),
        ("https://img.carta\n.mx", "https://img.carta.mx"),  # urlsplit quita \n, \r y \t
        ("https://img.carta.mx\n", "https://img.carta.mx"),
    ],
)
def test_origen_de_imagenes_desde_r2_url_publica(url: str | None, origen: str | None) -> None:
    assert origen_imagenes(url) == origen


def test_politica_csp_con_y_sin_origen_de_imagenes() -> None:
    assert politica_csp(None) == CSP_CARTA_SIN_TT
    assert politica_csp("https://img.carta.mx") == CSP_CARTA_SIN_TT.replace(
        "img-src 'self'", "img-src 'self' https://img.carta.mx"
    )


def test_valores_literales_del_brief_y_de_02_12() -> None:
    cabeceras = cabeceras_seguridad(_ajustes(ENTORNO="produccion"))
    assert cabeceras == {
        "Content-Security-Policy": CSP_CARTA,
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Strict-Transport-Security": HSTS_02_12,
    }


@pytest.mark.parametrize("entorno", ["desarrollo", "pruebas"])
def test_sin_hsts_donde_se_corre_por_http(entorno: str) -> None:
    cabeceras = cabeceras_seguridad(_ajustes(ENTORNO=entorno))
    assert "Strict-Transport-Security" not in cabeceras
    assert set(cabeceras) == {
        "Content-Security-Policy",
        "X-Frame-Options",
        "X-Content-Type-Options",
        "Referrer-Policy",
        "Permissions-Policy",
    }


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
def test_hsts_un_anio_con_subdominios_fuera_de_desarrollo(entorno: str) -> None:
    cabeceras = cabeceras_seguridad(_ajustes(ENTORNO=entorno))
    assert cabeceras["Strict-Transport-Security"] == HSTS_02_12
    assert HSTS == HSTS_02_12
    assert "preload" not in HSTS


def test_permissions_policy_sin_camara_microfono_ni_ubicacion() -> None:
    politica = cabeceras_seguridad(_ajustes())["Permissions-Policy"]
    for permiso in ("camera", "microphone", "geolocation"):
        assert f"{permiso}=()" in politica


def test_las_cabeceras_son_ascii_y_sin_saltos_de_linea() -> None:
    for nombre, valor in cabeceras_seguridad(_ajustes(R2_URL_PUBLICA="https://img.x.mx")).items():
        nombre.encode("ascii")
        valor.encode("ascii")
        assert "\n" not in valor and "\r" not in valor


# ---------------------------------------------------------------------------
# T-1.2 · La CSP se abre a Firebase Auth desde `Settings` (02 §12), cerrada por defecto
# ---------------------------------------------------------------------------


def _csp(sitio: Any, **valores: object) -> str:
    return cabeceras_seguridad(_ajustes(**valores), sitio)["Content-Security-Policy"]


def test_sin_firebase_en_settings_las_dos_politicas_son_la_de_02_12() -> None:
    for entorno in ("pruebas", "staging", "produccion"):
        for sitio, tt in ((CARTA, TT_CARTA), (PANEL, TT_PANEL)):
            assert _csp(sitio, ENTORNO=entorno) == f"{CSP_CARTA_SIN_TT}; {tt}"


@pytest.mark.ac("AC-43.7")
def test_solo_la_politica_del_panel_abre_los_origenes_de_firebase() -> None:
    assert _csp(PANEL, ENTORNO="staging", **FIREBASE_STAGING) == CSP_PANEL
    # La carta no lleva ni uno, aunque el entorno los tenga: ahí nadie entra con Google.
    carta = _csp(CARTA, ENTORNO="staging", **FIREBASE_STAGING)
    assert carta == CSP_CARTA
    assert "google" not in carta and "firebase" not in carta


@pytest.mark.ac("AC-43.7")
def test_solo_el_panel_corta_la_referencia_con_quien_lo_abrio() -> None:
    assert cabeceras_seguridad(_ajustes(), PANEL)[COOP] == "same-origin-allow-popups"
    assert COOP not in cabeceras_seguridad(_ajustes(), CARTA)
    # Sin decir la dirección, la política más estrecha.
    assert cabeceras_seguridad(_ajustes(**FIREBASE_STAGING)) == cabeceras_seguridad(
        _ajustes(**FIREBASE_STAGING), CARTA
    )


def test_firebase_y_r2_conviven_en_la_csp() -> None:
    con_r2 = {"R2_URL_PUBLICA": "https://img.carta.mx", **FIREBASE_STAGING}
    for sitio, base in ((CARTA, CSP_CARTA), (PANEL, CSP_PANEL)):
        assert _csp(sitio, **con_r2) == base.replace(
            "img-src 'self'", "img-src 'self' https://img.carta.mx"
        )


def test_las_listas_aceptan_comas_y_quitan_repetidos() -> None:
    csp = _csp(
        PANEL,
        FIREBASE_CSP_CONNECT_SRC=(
            " https://identitytoolkit.googleapis.com/,https://securetoken.googleapis.com ,"
            "https://IDENTITYTOOLKIT.googleapis.com"
        ),
    )
    assert (
        "connect-src 'self' https://identitytoolkit.googleapis.com "
        "https://securetoken.googleapis.com;" in csp
    )


@pytest.mark.parametrize(
    "entrada",
    [
        "http://identitytoolkit.googleapis.com",  # sin TLS
        "https://*.googleapis.com",  # comodín
        "*",
        "'unsafe-inline'",
        "'unsafe-eval'",
        "data:",
        "https://securetoken.googleapis.com/v1/token",  # con ruta
        "https://usuario:clave@apis.google.com",
        "https://apis.google.com?x=1",
        "https://apis.google.com;script-src",
        "apis.google.com",  # sin esquema
    ],
)
def test_una_entrada_que_no_es_un_origen_https_limpio_no_abre_la_csp(entrada: str) -> None:
    csp = _csp(
        PANEL,
        FIREBASE_CSP_CONNECT_SRC=entrada,
        FIREBASE_CSP_SCRIPT_SRC=entrada,
        FIREBASE_CSP_FRAME_SRC=entrada,
    )
    assert csp == f"{CSP_CARTA_SIN_TT}; {TT_PANEL}"


def test_una_entrada_mala_no_tira_las_buenas() -> None:
    csp = _csp(PANEL, FIREBASE_CSP_SCRIPT_SRC="https://*.google.com https://apis.google.com")
    assert "script-src 'self' https://apis.google.com;" in csp


# ---------------------------------------------------------------------------
# T-4.42 · Trusted Types: ningún texto se convierte en código (ADR-023 §8)
# ---------------------------------------------------------------------------

SOLO_AVISA = "Content-Security-Policy-Report-Only"


@pytest.mark.ac("AC-43.15")
@pytest.mark.parametrize("entorno", ["desarrollo", "pruebas", "staging", "produccion"])
def test_sin_la_variable_las_dos_direcciones_lo_exigen(entorno: str) -> None:
    carta = cabeceras_seguridad(_ajustes(ENTORNO=entorno, **FIREBASE_STAGING), CARTA)
    panel = cabeceras_seguridad(_ajustes(ENTORNO=entorno, **FIREBASE_STAGING), PANEL)
    assert carta["Content-Security-Policy"] == f"{CSP_CARTA_SIN_TT}; {TT_CARTA}"
    assert panel["Content-Security-Policy"] == f"{CSP_PANEL_SIN_TT}; {TT_PANEL}"
    # En el panel, ninguna lista: los nombres los pone Google.
    assert "trusted-types carta" not in panel["Content-Security-Policy"]
    assert SOLO_AVISA not in carta and SOLO_AVISA not in panel


@pytest.mark.ac("AC-43.15")
def test_informar_no_toca_la_politica_normal_y_avisa_con_solo_esas_directivas() -> None:
    con = {"TRUSTED_TYPES": "informar", **FIREBASE_STAGING}
    carta = cabeceras_seguridad(_ajustes(**con), CARTA)
    panel = cabeceras_seguridad(_ajustes(**con), PANEL)
    assert (carta["Content-Security-Policy"], carta[SOLO_AVISA]) == (CSP_CARTA_SIN_TT, TT_CARTA)
    assert (panel["Content-Security-Policy"], panel[SOLO_AVISA]) == (CSP_PANEL_SIN_TT, TT_PANEL)


def test_apagado_es_la_politica_de_antes() -> None:
    con = {"TRUSTED_TYPES": "apagado", **FIREBASE_STAGING}
    for sitio, csp in ((CARTA, CSP_CARTA_SIN_TT), (PANEL, CSP_PANEL_SIN_TT)):
        cabeceras = cabeceras_seguridad(_ajustes(**con), sitio)
        assert cabeceras["Content-Security-Policy"] == csp
        assert SOLO_AVISA not in cabeceras


@pytest.mark.ac("AC-43.17")
@pytest.mark.parametrize("modo", ["exigir", "informar", "apagado"])
def test_el_navegador_nunca_informa_por_su_cuenta(modo: str) -> None:
    """Ese informe lleva la dirección completa, que en la mesa incluye su código."""
    for sitio in (CARTA, PANEL):
        for nombre, valor in cabeceras_seguridad(_ajustes(TRUSTED_TYPES=modo), sitio).items():
            assert "report-uri" not in valor and "report-to" not in valor
            assert nombre.lower() not in ("report-to", "reporting-endpoints")


@pytest.mark.ac("AC-43.15")
@pytest.mark.parametrize("valor", ["", "Exigir", "exigir ", "si", "0", "off", "report-only"])
def test_un_valor_que_no_es_de_los_tres_no_arranca(
    valor: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("TRUSTED_TYPES", valor)
    with pytest.raises(ValidationError, match="TRUSTED_TYPES"):
        Settings(_env_file=None)


@pytest.mark.ac("AC-43.15")
def test_sin_la_variable_se_exige(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TRUSTED_TYPES", raising=False)
    assert Settings(_env_file=None).TRUSTED_TYPES == "exigir"
    for valor in ("exigir", "informar", "apagado"):
        monkeypatch.setenv("TRUSTED_TYPES", valor)
        assert Settings(_env_file=None).TRUSTED_TYPES == valor


@pytest.mark.parametrize("modo", ["exigir", "informar"])
async def test_la_documentacion_de_desarrollo_sale_sin_ninguna_de_las_dos(modo: str) -> None:
    async def app(scope: Any, receive: Any, send: Any) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    middleware = MiddlewareCabecerasSeguridad(
        app,
        cabeceras=CabecerasPorDireccion.de(_ajustes(TRUSTED_TYPES=modo), SITIOS),
        sin_csp=["/docs"],
    )
    enviados: list[dict[str, Any]] = []

    async def send(mensaje: dict[str, Any]) -> None:
        enviados.append(mensaje)

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b""}

    await middleware({"type": "http", "path": "/docs", "headers": HOST_CARTA}, receive, send)
    nombres = {k.decode().lower() for k, _ in enviados[0]["headers"]}
    assert not nombres & {"content-security-policy", "content-security-policy-report-only"}
    assert "x-content-type-options" in nombres


# ---------------------------------------------------------------------------
# Revisión de T-1.2 (B4) · Respuestas autenticadas: `private, no-store`
# ---------------------------------------------------------------------------


SITIOS = Sitios(SITIO_CARTA, SITIO_PANEL)
HOST_CARTA = [(b"host", SITIO_CARTA.encode())]
HOST_PANEL = [(b"host", SITIO_PANEL.encode())]


async def _respuesta(ruta: str, cabeceras_app: list[tuple[bytes, bytes]]) -> dict[str, str]:
    async def app(scope: Any, receive: Any, send: Any) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": cabeceras_app})
        await send({"type": "http.response.body", "body": b"{}"})

    unas = {"X-Content-Type-Options": "nosniff"}
    middleware = MiddlewareCabecerasSeguridad(
        app, cabeceras=CabecerasPorDireccion(SITIOS, carta=unas, panel=unas)
    )
    enviados: list[dict[str, Any]] = []

    async def send(mensaje: dict[str, Any]) -> None:
        enviados.append(mensaje)

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b""}

    await middleware({"type": "http", "path": ruta}, receive, send)
    return {k.decode().lower(): v.decode() for k, v in enviados[0]["headers"]}


@pytest.mark.parametrize(
    "ruta",
    ["/api/v1/admin", "/api/v1/admin/restaurantes", "/api/v1/op/mesas", "/api/v1/op"],
)
async def test_las_rutas_autenticadas_salen_privadas_y_sin_cache(ruta: str) -> None:
    assert (await _respuesta(ruta, []))["cache-control"] == "private, no-store"


@pytest.mark.parametrize(
    "ruta", ["/health", "/api/v1/p/menu/la-querencia", "/assets/app.js", "/api/v1/administrador"]
)
async def test_las_demas_rutas_no_cambian_su_cache(ruta: str) -> None:
    assert "cache-control" not in await _respuesta(ruta, [])


async def test_una_ruta_privada_que_pone_su_cache_la_conserva() -> None:
    cabeceras = await _respuesta("/api/v1/admin/x", [(b"cache-control", b"no-store")])
    assert cabeceras["cache-control"] == "no-store"


# ---------------------------------------------------------------------------
# AC-41.14 (T-4.17): `camera=(self)` sólo en el documento de la SPA para /admin
# ---------------------------------------------------------------------------

GENERAL = SIN_CAMARA


@pytest.mark.ac("AC-41.14")
@pytest.mark.parametrize(
    ("ruta", "cruda", "esperado"),
    [
        ("/admin", b"/admin", True),
        ("/admin/", b"/admin/", True),
        ("/admin/personal", b"/admin/personal", True),
        ("/admin/personal", b"/admin/personal?x=%20", True),  # httpx deja la consulta
        ("/admin/personal", None, True),  # sin raw_path, decide `path`
        ("/administrador", b"/administrador", False),
        ("/adminx", b"/adminx", False),
        ("/m/admin", b"/m/admin", False),
        ("/api/v1/admin/restaurantes", b"/api/v1/admin/restaurantes", False),
        ("/admin/personal", b"/admin%2Fpersonal", False),
        ("/admin/../m/x", b"/admin/../m/x", False),
        ("/admin/./x", b"/admin/./x", False),
        ("/admin/../m/x", b"/admin/%2e%2e/m/x", False),
        ("/admin", b"/%61dmin", False),
        ("/admin/x", b"/admin/y", False),  # crudo y decodificado no casan
    ],
)
def test_es_navegacion_al_panel(ruta: str, cruda: bytes | None, esperado: bool) -> None:
    scope: dict[str, Any] = {"type": "http", "path": ruta}
    if cruda is not None:
        scope["raw_path"] = cruda
    assert es_navegacion_al_panel(scope) is esperado


async def _permisos(
    ruta: str,
    *,
    marca: bool,
    estado: int = 200,
    host: list[tuple[bytes, bytes]] = HOST_PANEL,
) -> str:
    """El middleware sobre una app que manda HTML y, si `marca`, declara que es la SPA."""

    async def app(scope: Any, receive: Any, send: Any) -> None:
        if marca:
            marcar_documento_spa(scope)
        await send({"type": "http.response.start", "status": estado, "headers": []})
        await send({"type": "http.response.body", "body": b"<!doctype html>"})

    middleware = MiddlewareCabecerasSeguridad(
        app, cabeceras=CabecerasPorDireccion.de(_ajustes(), SITIOS)
    )
    enviados: list[dict[str, Any]] = []

    async def send(mensaje: dict[str, Any]) -> None:
        enviados.append(mensaje)

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b""}

    scope = {"type": "http", "path": ruta, "raw_path": ruta.encode(), "headers": host}
    await middleware(scope, receive, send)
    valores = [v.decode() for k, v in enviados[0]["headers"] if k.lower() == b"permissions-policy"]
    assert len(valores) == 1
    return valores[0]


@pytest.mark.ac("AC-41.14")
async def test_solo_el_documento_marcado_de_admin_lleva_la_camara() -> None:
    assert await _permisos("/admin/personal", marca=True) == CON_CAMARA
    assert await _permisos("/admin/personal", marca=True, estado=304) == CON_CAMARA
    # Una ruta bajo /admin que no es el documento de la SPA no la gana.
    assert await _permisos("/admin/personal", marca=False) == GENERAL
    # Un error, aunque se haya marcado antes de fallar, tampoco.
    for estado in (404, 409, 413, 500):
        assert await _permisos("/admin/personal", marca=True, estado=estado) == GENERAL
    # El documento de otra área, marcado, sigue cerrado.
    for ruta in ("/m/abc", "/staff/la-ceiba", "/"):
        assert await _permisos(ruta, marca=True) == GENERAL


@pytest.mark.ac("AC-43.7")
@pytest.mark.parametrize("host", [HOST_CARTA, [], HOST_PANEL * 2, [(b"host", b"otra.mx")]])
async def test_fuera_del_panel_nadie_gana_la_camara(host: list[tuple[bytes, bytes]]) -> None:
    """Ni con el documento marcado: la dirección manda sobre la ruta."""
    assert await _permisos("/admin/personal", marca=True, host=host) == GENERAL


@pytest.mark.ac("AC-41.14")
def test_marcar_sin_middleware_no_hace_nada() -> None:
    scope: dict[str, Any] = {"type": "http", "path": "/admin"}
    marcar_documento_spa(scope)
    assert scope == {"type": "http", "path": "/admin"}


@pytest.mark.ac("AC-41.14")
def test_la_politica_del_panel_solo_abre_la_camara_a_su_origen() -> None:
    from app.core.cabeceras import PERMISSIONS_POLICY_PANEL

    assert PERMISSIONS_POLICY_PANEL == CON_CAMARA
    assert cabeceras_seguridad(_ajustes())["Permissions-Policy"] == GENERAL


@pytest.mark.ac("AC-41.14")
def test_solo_estaticos_marca_el_documento_de_la_spa() -> None:
    """La cámara se abre por la marca: si otra parte de `app/` la encendiera, una ruta podría
    relajar la política (regla de `poner_cabeceras`). Sólo `RespaldoSpa` la enciende."""
    from pathlib import Path

    raiz = Path(__file__).resolve().parents[2] / "app"
    permitidos = {raiz / "core" / "estaticos.py", raiz / "core" / "cabeceras.py"}
    usos = sorted(
        str(archivo.relative_to(raiz.parent))
        for archivo in raiz.rglob("*.py")
        if "marcar_documento_spa" in archivo.read_text(encoding="utf-8")
        and archivo not in permitidos
    )
    assert usos == []
    assert "marcar_documento_spa(scope)" in (raiz / "core" / "estaticos.py").read_text(
        encoding="utf-8"
    )
