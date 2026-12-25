"""El manifiesto de la app del personal, uno por restaurante (T-4.70, AC-45.36, ADR-025 §10).

Lo que hace que el ícono puesto desde `/staff/<slug>` abra la entrada del personal y no la carta. Lo
arma la API con la dirección que ya venía en la petición: no mira la base, así que contesta lo mismo
exista o no el restaurante y no dice cuáles hay.
"""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import Engine, event, text

from app.core import estaticos
from app.core.config import settings
from app.db import async_session
from app.main import create_app
from app.schemas.restaurante import LARGO_MAXIMO_SLUG, PATRON_SLUG
from app.services.operadores import slug_desde
from tests.dist_pruebas import construir_dist
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

RAIZ = Path(__file__).resolve().parents[2]
DE_LA_CARTA = json.loads(
    (RAIZ / "frontend" / "public" / "manifest.webmanifest").read_text(encoding="utf-8")
)


@pytest.fixture
def aplicacion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    return create_app()


@pytest.fixture
async def http(aplicacion: FastAPI) -> AsyncIterator[AsyncClient]:
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url=f"http://{SITIO_CARTA}") as cliente:
        yield cliente


async def _manifiesto(http: AsyncClient, slug: str) -> Response:
    return await http.get(f"/staff/{slug}/app.webmanifest")


@pytest.mark.ac("AC-45.36")
async def test_el_icono_del_personal_abre_su_entrada(http: AsyncClient) -> None:
    respuesta = await _manifiesto(http, "la-ceiba")
    assert respuesta.status_code == 200
    assert respuesta.headers["content-type"] == "application/manifest+json"
    assert respuesta.headers["cache-control"] == "no-cache"
    manifiesto = respuesta.json()
    assert manifiesto["id"] == manifiesto["start_url"] == manifiesto["scope"] == "/staff/la-ceiba"
    # Con otro `id`, el navegador lo trata como otra aplicación: no sustituye al ícono de la carta.
    assert DE_LA_CARTA["start_url"] == DE_LA_CARTA["scope"] == "/"
    assert manifiesto["name"] != DE_LA_CARTA["name"]
    assert manifiesto["short_name"] != DE_LA_CARTA["short_name"]


@pytest.mark.ac("AC-45.36")
async def test_se_ve_como_la_carta(http: AsyncClient) -> None:
    """Los colores y los íconos salen de los de la carta: cambian juntos."""
    manifiesto = (await _manifiesto(http, "la-ceiba")).json()
    iguales = ("lang", "dir", "display", "background_color", "theme_color", "icons")
    assert {c: manifiesto[c] for c in iguales} == {c: DE_LA_CARTA[c] for c in iguales}


async def test_contesta_lo_mismo_exista_o_no_el_restaurante(http: AsyncClient) -> None:
    """Sólo cambia la dirección que venía en la petición, y ninguno lleva un nombre."""
    uno, otro = await _manifiesto(http, "la-ceiba"), await _manifiesto(http, "no-existe-9")
    assert uno.text.replace("la-ceiba", "no-existe-9") == otro.text
    propias = {"x-request-id", "content-length", "x-carta-worker"}
    assert {k: v for k, v in uno.headers.items() if k not in propias} == {
        k: v for k, v in otro.headers.items() if k not in propias
    }


async def test_no_le_pregunta_nada_a_la_base(http: AsyncClient, esquema_migrado: str) -> None:
    vistas: list[str] = []

    def anota(_c: Any, _cur: Any, sql: str, *_: Any) -> None:
        vistas.append(sql)

    event.listen(Engine, "before_cursor_execute", anota)
    try:
        assert (await _manifiesto(http, "la-ceiba")).status_code == 200
        assert (await _manifiesto(http, "la_ceiba")).status_code == 404
        assert vistas == []
        async with async_session() as s:  # el control: lo que pasa por la base de la API sí se ve
            await s.execute(text("SELECT 1"))
        assert vistas == ["SELECT 1"]
    finally:
        event.remove(Engine, "before_cursor_execute", anota)


@pytest.mark.parametrize(
    "slug",
    [
        "La-Ceiba",
        "la_ceiba",
        "_avisos",
        "-ceiba",
        "ceiba-",
        "la--ceiba",
        "la%0Aceiba",
        "ceiba%0A",
        "%22%2C%22x%22%3A%22",
        "%3Cscript%3E",
        "..",
        "%2E%2E",
        "a%2Fb",
        "a/b",
        "caf%C3%A9",
        "%FF",
        "a" * (LARGO_MAXIMO_SLUG + 1),
        "",
    ],
)
async def test_una_direccion_sin_forma_es_el_404_de_siempre(http: AsyncClient, slug: str) -> None:
    respuesta = await _manifiesto(http, slug)
    assert respuesta.status_code == 404, respuesta.text
    error = respuesta.json()["error"]
    assert error["codigo"] == "RECURSO_NO_ENCONTRADO"
    assert error["mensaje"] == (await http.get("/assets/nada.js")).json()["error"]["mensaje"]


def test_ningun_restaurante_puede_tomar_la_carpeta_del_worker() -> None:
    """`/staff/_avisos/` (ADR-025 §10): ni pidiendo ese `slug` ni llamándose así."""
    assert re.fullmatch(PATRON_SLUG, "_avisos") is None
    assert slug_desde("_avisos") == "avisos"


def test_la_forma_es_la_del_contrato() -> None:
    assert f"^{estaticos.FORMA_SLUG.pattern}$" == PATRON_SLUG
    assert estaticos.LARGO_MAXIMO_SLUG == LARGO_MAXIMO_SLUG


async def test_solo_se_lee_y_solo_en_la_carta(http: AsyncClient) -> None:
    ruta = "/staff/la-ceiba/app.webmanifest"
    cabeza = await http.head(ruta)
    assert (cabeza.status_code, cabeza.content) == (200, b"")
    assert cabeza.headers["content-type"] == "application/manifest+json"
    assert (await http.post(ruta)).status_code == 404
    en_el_panel = await http.get(ruta, headers={"Host": SITIO_PANEL})
    assert en_el_panel.status_code == 404
    # La página del personal sigue siendo la de siempre.
    pagina = await http.get("/staff/la-ceiba")
    assert pagina.headers["content-type"].startswith("text/html")
