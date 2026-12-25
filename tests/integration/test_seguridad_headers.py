"""T-2.3: cabeceras de seguridad y logs en las rutas del comensal.

- Las respuestas nuevas de esta tarea (202 de `eventos`, 429 del límite) llevan las mismas
  cabeceras de seguridad que el resto (`app/core/cabeceras.py`, T-0.6, 02 §12); el 429 sale
  con la envoltura, `Cache-Control: no-store` y `Retry-After`.
- El log de acceso nunca escribe el código de la mesa: toda ruta `/m/…` sale como
  `/m/<codigo>` (nota de T-2.4), tampoco en la traza de un 500.
- T-4.1: las respuestas nuevas (413 del tope global, 429 de `/admin`, 403 de origen del
  comensal) salen con la envoltura, `Cache-Control: no-store`, `X-Request-ID` y las mismas
  cabeceras: sus middlewares van por dentro del de cabeceras y del de `X-Request-ID`.
Los valores se comparan con literales.
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.admin import limites as limites_admin
from app.api.publico import limites
from app.api.topes import TOPE_JSON_ADMIN
from app.core.config import settings
from app.core.peticion import ruta_para_log
from app.db.models import Mesa
from app.main import create_app
from tests.cabeceras_pruebas import (
    CABECERAS_CARTA,
    CABECERAS_PANEL,
    TT_CARTA,
    TT_PANEL,
    comprobar_carta,
)
from tests.dist_pruebas import construir_dist
from tests.invitado_pruebas import P, con_token, entrar
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

A = "/api/v1/admin"
CODIGO = "Zx9_secreto-de-la-mesa"  # 22 caracteres, como `token_urlsafe(16)`
SECRETO = "Zx9_" * 10 + "abc"  # 43 caracteres, como `token_urlsafe(32)`


@pytest.fixture
def sin_r2(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)


async def test_202_de_eventos_y_429_del_limite_llevan_las_cabeceras(
    cliente: AsyncClient, mesa: Mesa, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, token = await entrar(cliente, mesa.codigo_publico)
    assert token
    lote = {"eventos": [{"tipo": "menu_view"}]}
    aceptado = await cliente.post(f"{P}/eventos", json=lote, headers=con_token(token))
    assert aceptado.status_code == 202
    assert aceptado.headers["cache-control"] == "no-store"
    _comprobar_sin_img(aceptado)

    monkeypatch.setattr(limites, "por_token", limites.VentanaMovil(1))
    assert (await cliente.get(f"{P}/sesion", headers=con_token(token))).status_code == 200
    rechazado = await cliente.get(f"{P}/sesion", headers=con_token(token))
    assert rechazado.status_code == 429
    _comprobar_sin_img(rechazado)
    assert rechazado.headers["cache-control"] == "no-store"
    assert rechazado.headers["retry-after"] == "60"
    assert rechazado.headers["x-request-id"] == rechazado.json()["error"]["request_id"]


def _comprobar_sin_img(respuesta: Any) -> None:
    """Las de la dirección de la petición, sin fijar los orígenes de la CSP: aquí la aplicación es
    la de siempre, y `R2_URL_PUBLICA` y Firebase dependen del entorno. La política exacta de cada
    dirección la comparan `test_cabeceras.py` y `test_sitios.py`."""
    del_panel = respuesta.request.headers["host"] == SITIO_PANEL
    for nombre, valor in (CABECERAS_PANEL if del_panel else CABECERAS_CARTA).items():
        if nombre == "content-security-policy":
            assert respuesta.headers[nombre].startswith("default-src 'self'; script-src 'self'")
            assert "frame-ancestors 'none'" in respuesta.headers[nombre]
            assert respuesta.headers[nombre].endswith(TT_PANEL if del_panel else TT_CARTA)
        else:
            assert respuesta.headers.get(nombre) == valor, nombre


# ---------------------------------------------------------------------------
# El código de la mesa no llega al log
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("ruta", "esperada"),
    [
        (f"/m/{CODIGO}", "/m/<codigo>"),
        ("/m", "/m/<codigo>"),
        ("/m/", "/m/<codigo>"),
        (f"//m/{CODIGO}", "/m/<codigo>"),
        (f"/m/{CODIGO}/otra/cosa", "/m/<codigo>"),
        (f"/m/{CODIGO}\n", "/m/<codigo>"),
        (f"/M/{CODIGO}", "/m/<codigo>"),
        (f"/./m/{CODIGO}", "/./m/<codigo>"),
        (f"/x/m/{CODIGO}", "/x/m/<codigo>"),
        (f"/staff/m/{CODIGO}", "/staff/m/<codigo>"),
        (f"/api/../m/{CODIGO}", "/api/../m/<codigo>"),
        (f"/api/v1/p/sesion/entrar/{CODIGO}", "/api/v1/p/sesion/entrar/<codigo>"),
        (f"/api/v1/p/menu/{CODIGO}", "/api/v1/p/menu/<codigo>"),
        (
            "/api/v1/p/platillos/123e4567-e89b-12d3-a456-426614174000",
            "/api/v1/p/platillos/123e4567-e89b-12d3-a456-426614174000",
        ),
        (f"/assets/x{CODIGO}.js", f"/assets/x{CODIGO}.js"),
        # T-4.64: el enlace de «Usar este teléfono» pegado en la ruta, tal cual o codificado.
        (f"/staff/la-ceiba#pase={SECRETO}", "/staff/la-ceiba#pase=<pase>"),
        (f"/staff/la-ceiba%23pase%3D{SECRETO}", "/staff/la-ceiba%23pase%3D<pase>"),
        (f"/staff/la-ceiba%2523PASE%253d{SECRETO}", "/staff/la-ceiba%2523PASE%253d<pase>"),
        (f"/staff/la-ceiba?pase={SECRETO[:20]}", "/staff/la-ceiba?pase=<pase>"),
        (f"/pase={SECRETO}/otra", "/pase=<pase>/otra"),
        (f"/api/v1/op/aparatos/pase/{SECRETO}", "/api/v1/op/aparatos/pase/<llave>"),
        ("/api/v1/op/aparatos/pase/mirar", "/api/v1/op/aparatos/pase/mirar"),
        ("/menu", "/menu"),
        ("/mx/abc", "/mx/abc"),
        ("/api/v1/p/sesion", "/api/v1/p/sesion"),
        ("/admin/m/abc", "/admin/m/abc"),
        (None, None),
    ],
)
def test_ruta_para_log(ruta: str | None, esperada: str | None) -> None:
    assert ruta_para_log(ruta) == esperada


@pytest.fixture
def aplicacion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sin_r2: None) -> FastAPI:
    """La aplicación con un dist mínimo (la SPA responde `/m/…`) y una ruta que falla."""
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "ENTORNO", "pruebas")
    aplicacion = create_app()

    async def explota() -> None:
        raise RuntimeError("detalle interno")

    aplicacion.add_api_route("/m/{codigo}/explota", explota)
    return aplicacion


@pytest.fixture
async def cliente_app(aplicacion: FastAPI) -> AsyncIterator[AsyncClient]:
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url=f"http://{SITIO_CARTA}") as c:
        yield c


VARIANTES = [
    f"/m/{CODIGO}",
    f"/M/{CODIGO}",
    f"//m/{CODIGO}",
    f"/x/m/{CODIGO}",
    f"/staff/m/{CODIGO}",
    f"/%2e/m/{CODIGO}",
    f"/api/v1/p/sesion/entrar/{CODIGO}",
    f"/api/v1/p/menu/{CODIGO}",
]


def _sin_codigo(caplog: pytest.LogCaptureFixture) -> None:
    for registro in caplog.records:
        if registro.name.startswith("httpx"):
            continue  # el cliente de la prueba, no la aplicación
        texto = registro.getMessage() + json.dumps(registro.__dict__, default=str)
        assert CODIGO not in texto, (registro.name, registro.getMessage())


async def test_el_log_de_acceso_tacha_el_codigo_de_la_mesa(
    cliente_app: AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO):
        respuesta = await cliente_app.get(f"/m/{CODIGO}")
        assert respuesta.status_code == 200
        comprobar_carta(respuesta)
        assert (await cliente_app.get(f"/m/{CODIGO}/explota")).status_code == 500
    acceso = [r for r in caplog.records if r.name == "carta.peticion"]
    assert len(acceso) == 2
    assert acceso[0].getMessage() == "GET /m/<codigo> 200"
    assert getattr(acceso[0], "ruta", None) == "/m/<codigo>"
    assert acceso[1].getMessage() == "GET /m/<codigo> 500"
    _sin_codigo(caplog)


@pytest.mark.parametrize("ruta", VARIANTES)
async def test_ninguna_variante_deja_el_codigo_en_el_log(
    cliente_app: AsyncClient, caplog: pytest.LogCaptureFixture, ruta: str
) -> None:
    with caplog.at_level(logging.INFO):
        await cliente_app.get(ruta)
        await cliente_app.post(ruta, json={})
    assert [r for r in caplog.records if r.name == "carta.peticion"]
    _sin_codigo(caplog)


# Desde T-4.39 sólo puede reventar una ruta clasificada en `app.core.sitios`: `/M/…` y `/x/…` son un
# 404 del filtro (los ve la prueba de arriba).
@pytest.mark.parametrize("ruta", [f"/staff/m/{CODIGO}/explota", f"/api/v1/p/{CODIGO}/explota"])
async def test_la_traza_del_500_no_lleva_el_codigo(
    aplicacion: FastAPI, caplog: pytest.LogCaptureFixture, ruta: str
) -> None:
    async def explota() -> None:
        raise RuntimeError("detalle interno")

    aplicacion.add_api_route("/staff/m/{codigo}/explota", explota)
    aplicacion.add_api_route("/api/v1/p/{codigo}/explota", explota)
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url=f"http://{SITIO_CARTA}") as c:
        with caplog.at_level(logging.INFO):
            assert (await c.get(ruta)).status_code == 500
    assert any(r.name == "carta.errores" for r in caplog.records)
    _sin_codigo(caplog)


# ---------------------------------------------------------------------------
# T-4.1: 413 global, 429 de /admin y 403 de origen
# ---------------------------------------------------------------------------


def _con_cabeceras_de_seguridad(respuesta: httpx.Response) -> None:
    _comprobar_sin_img(respuesta)
    assert respuesta.headers.get("cache-control") == "no-store"
    assert respuesta.headers.get("x-request-id")
    error = respuesta.json()["error"]
    assert error["request_id"] == respuesta.headers["x-request-id"]


async def test_413_del_tope_por_ruta_lleva_las_cabeceras(cliente: AsyncClient) -> None:
    """El 413 de `app.core.tope_cuerpo` (por `Content-Length`, sin leer) sale con la envoltura y
    las cabeceras; los topes por ruta se prueban en `test_tope_cuerpo.py`."""

    async def cuerpo() -> AsyncIterator[bytes]:
        yield b"{}"

    respuesta = await cliente.post(
        f"{A}/restaurantes",
        content=cuerpo(),
        headers={"Content-Length": str(TOPE_JSON_ADMIN + 1), "Content-Type": "application/json"},
    )
    assert respuesta.status_code == 413
    assert respuesta.json()["error"]["codigo"] == "ARCHIVO_EXCEDE_LIMITE"
    assert respuesta.json()["error"]["detalles"] == {"max_bytes": TOPE_JSON_ADMIN}
    _con_cabeceras_de_seguridad(respuesta)


async def test_content_length_invalido_es_400(cliente: AsyncClient) -> None:
    respuesta = await cliente.post(
        f"{A}/restaurantes", content=b"{}", headers={"Content-Length": "dos"}
    )
    # httpx corrige la cabecera al mandar: se prueba la forma doble (dos `Content-Length`).
    if respuesta.status_code != 400:
        respuesta = await cliente.post(
            f"{A}/restaurantes",
            content=b"{}",
            headers=[("Content-Length", "2"), ("Content-Length", "2")],
        )
    assert respuesta.status_code == 400, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "PAYLOAD_INVALIDO"


async def test_los_topes_propios_siguen(cliente: AsyncClient) -> None:
    """Por debajo del tope global, cada ruta conserva el suyo y su mensaje: el comensal 16 KB."""
    respuesta = await cliente.patch(
        "/api/v1/p/miembro", content=b"x" * (17 * 1024), headers={"Content-Type": "text/plain"}
    )
    assert respuesta.status_code == 413
    assert respuesta.json()["error"]["mensaje"] == "El cuerpo pasa de 16 KB."


async def test_429_de_admin_con_cabeceras(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(limites_admin, "por_ip", limites.VentanaMovil(1))
    primera = await cliente.get(f"{A}/restaurantes")
    assert primera.status_code == 401
    segunda = await cliente.get(f"{A}/restaurantes")
    assert segunda.status_code == 429
    assert segunda.json()["error"]["codigo"] == "DEMASIADAS_PETICIONES"
    assert int(segunda.headers["retry-after"]) >= 1
    _con_cabeceras_de_seguridad(segunda)


async def test_403_de_origen_del_comensal_con_cabeceras(
    cliente: AsyncClient, fabrica_restaurante, fabrica_mesa
) -> None:
    mesa = await fabrica_mesa(await fabrica_restaurante())
    _, token = await entrar(cliente, mesa.codigo_publico)
    assert token is not None
    respuesta = await cliente.post(
        "/api/v1/p/llamar-mesero",
        headers={**con_token(token), "Sec-Fetch-Site": "cross-site"},
    )
    assert respuesta.status_code == 403
    assert respuesta.json()["error"]["codigo"] == "ORIGEN_NO_PERMITIDO"
    _con_cabeceras_de_seguridad(respuesta)
