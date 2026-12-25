"""T-4.71: el worker de avisos, servido también en `/staff/_avisos/` (ADR-025 §10).

Es el mismo archivo del build que el del dueño. Vive bajo un nombre que ningún restaurante puede
tomar (el `slug` no admite guion bajo), llega siempre de la red y ahí no existe nada más: ni la
página del personal en su lugar.
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import settings
from app.main import create_app
from app.schemas.restaurante import PATRON_SLUG
from tests.dist_pruebas import INDEX_HTML, SW_AVISOS, construir_dist
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

WORKER = "/staff/_avisos/sw.js"


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    return construir_dist(tmp_path / "dist")


@pytest.fixture
async def cliente(dist: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[AsyncClient]:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(dist))
    aplicacion = create_app()
    async with AsyncClient(
        transport=ASGITransport(app=aplicacion, raise_app_exceptions=False),
        base_url=f"http://{SITIO_CARTA}",
    ) as c:
        yield c


@pytest.mark.ac("AC-45.34")
async def test_el_worker_del_personal_es_el_de_avisos_y_llega_de_la_red(
    cliente: AsyncClient,
) -> None:
    respuesta = await cliente.get(WORKER)

    assert respuesta.status_code == 200
    assert respuesta.headers["content-type"].startswith("text/javascript")
    assert respuesta.headers["cache-control"] == "no-cache"
    assert respuesta.text == SW_AVISOS
    assert "last-modified" not in respuesta.headers
    assert respuesta.headers["permissions-policy"] == "camera=(), microphone=(), geolocation=()"

    revalidada = await cliente.get(WORKER, headers={"If-None-Match": respuesta.headers["etag"]})
    assert revalidada.status_code == 304


def test_ningun_restaurante_puede_tomar_esa_direccion() -> None:
    assert re.fullmatch(PATRON_SLUG, "_avisos") is None


@pytest.mark.parametrize(
    "ruta",
    [
        "/staff/_avisos",
        "/staff/_avisos/",
        "/staff/_avisos/otra",
        "/staff/_avisos/sw.js/x",
        "/staff/_avisos/app.webmanifest",
        "/staff/_avisos/index.html",
    ],
)
async def test_ahi_no_existe_nada_mas(cliente: AsyncClient, ruta: str) -> None:
    respuesta = await cliente.get(ruta)

    assert respuesta.status_code == 404
    assert respuesta.headers["content-type"].startswith("application/json")


async def test_sin_su_archivo_no_se_entrega_la_app_del_personal(
    cliente: AsyncClient, dist: Path
) -> None:
    (dist / "admin" / "avisos" / "sw.js").unlink()

    respuesta = await cliente.get(WORKER)

    assert respuesta.status_code == 404
    assert INDEX_HTML not in respuesta.text


async def test_un_restaurante_con_nombre_parecido_sigue_abriendo_su_entrada(
    cliente: AsyncClient,
) -> None:
    for ruta in ("/staff/avisos", "/staff/avisos/sw.js"):
        respuesta = await cliente.get(ruta)
        assert respuesta.status_code == 200
        assert respuesta.text == INDEX_HTML


async def test_en_el_panel_no_esta(cliente: AsyncClient) -> None:
    respuesta = await cliente.get(f"http://{SITIO_PANEL}{WORKER}")

    assert respuesta.status_code == 404
    assert SW_AVISOS not in respuesta.text
