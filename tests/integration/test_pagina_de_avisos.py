"""T-4.60: «Carta Avisos» vive en `/admin/avisos/`, sólo en la dirección del panel (ADR-025 §2).

Su página, su worker y su manifiesto llegan siempre de la red (`no-cache`, AC-45.28) y no son el
documento del panel: ni cámara, ni el panel en su lugar cuando falta algo.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import settings
from app.main import create_app
from tests.dist_pruebas import (
    MANIFEST_AVISOS,
    MARCA_AVISOS,
    MARCA_PANEL,
    SW_AVISOS,
    construir_dist,
)
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    return construir_dist(tmp_path / "dist")


@pytest.fixture
async def cliente(dist: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[AsyncClient]:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(dist))
    aplicacion = create_app()
    async with AsyncClient(
        transport=ASGITransport(app=aplicacion, raise_app_exceptions=False),
        base_url=f"http://{SITIO_PANEL}",
    ) as c:
        yield c


@pytest.mark.ac("AC-45.28")
@pytest.mark.parametrize(
    ("ruta", "tipo", "contiene"),
    [
        ("/admin/avisos/", "text/html", MARCA_AVISOS),
        ("/admin/avisos/sw.js", "text/javascript", SW_AVISOS),
        ("/admin/avisos/app.webmanifest", "application/manifest+json", MANIFEST_AVISOS),
    ],
)
async def test_la_pagina_su_worker_y_su_manifiesto_llegan_de_la_red(
    cliente: AsyncClient, ruta: str, tipo: str, contiene: str
) -> None:
    respuesta = await cliente.get(ruta)

    assert respuesta.status_code == 200
    assert respuesta.headers["content-type"].startswith(tipo)
    assert respuesta.headers["cache-control"] == "no-cache"
    assert contiene in respuesta.text
    assert MARCA_PANEL not in respuesta.text
    assert "last-modified" not in respuesta.headers
    # No es el documento del panel: la cámara sigue cerrada.
    assert respuesta.headers["permissions-policy"] == "camera=(), microphone=(), geolocation=()"

    revalidada = await cliente.get(ruta, headers={"If-None-Match": respuesta.headers["etag"]})
    assert revalidada.status_code == 304
    assert revalidada.headers["cache-control"] == "no-cache"


async def test_sin_la_barra_se_manda_a_la_pagina(cliente: AsyncClient) -> None:
    respuesta = await cliente.get("/admin/avisos")

    assert respuesta.status_code == 302
    assert respuesta.headers["location"] == "/admin/avisos/"
    assert respuesta.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "ruta",
    ["/admin/avisos/otra", "/admin/avisos/index.html", "/admin/avisos/sw.js/x", "/avisos.html"],
)
async def test_lo_demas_no_existe_y_nunca_es_el_panel(cliente: AsyncClient, ruta: str) -> None:
    respuesta = await cliente.get(ruta)

    assert respuesta.status_code == 404
    assert respuesta.headers["content-type"].startswith("application/json")


@pytest.mark.parametrize("ruta", ["/admin/avisos/", "/admin/avisos/sw.js"])
async def test_sin_su_archivo_no_se_entrega_el_panel(
    cliente: AsyncClient, dist: Path, ruta: str
) -> None:
    (dist / "avisos.html").unlink()
    (dist / "admin" / "avisos" / "sw.js").unlink()

    respuesta = await cliente.get(ruta)

    assert respuesta.status_code == 404
    assert respuesta.headers["content-type"].startswith("application/json")


async def test_en_la_carta_no_hay_pagina_de_avisos(cliente: AsyncClient) -> None:
    respuesta = await cliente.get(f"http://{SITIO_CARTA}/admin/avisos/sw.js")

    # La mudanza del panel: a la misma ruta en su dirección, nunca el archivo aquí.
    assert respuesta.status_code == 302
    assert respuesta.headers["location"].endswith("/admin/avisos/sw.js")
    assert SW_AVISOS not in respuesta.text
