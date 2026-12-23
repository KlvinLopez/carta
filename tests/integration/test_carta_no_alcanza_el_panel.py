"""T-4.41 · AC-43.6: lo que el servidor pone para que una página de la carta no alcance el panel.

Quien impide es el navegador, y eso lo comprueba en Chromium `frontend/scripts/verificar-panel.mjs`
(los ataques de la Spec 005 §7, cada uno con su control). Aquí se fija lo que el servidor tiene que
mandar para que el navegador lo haga, sin depender de Chromium: ningún permiso de lectura a otro
origen en la API del dueño, la ventana aislada (COOP) en los documentos del panel, y en los de la
carta ni cámara ni conexiones fuera de su origen.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient, Response

from app.core.config import settings
from app.main import app, create_app
from tests.cabeceras_pruebas import poner_firebase
from tests.dist_pruebas import construir_dist
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

API = "/api/v1/admin/restaurantes"
ORIGEN_DE_LA_CARTA = f"https://{SITIO_CARTA}"


@pytest.fixture
async def directo(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cliente: AsyncClient
) -> AsyncIterator[AsyncClient]:
    """La aplicación entera con un build mínimo, Firebase puesto y la base de la prueba. Cada
    petición escribe su `Host`."""
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "ENTORNO", "pruebas")
    poner_firebase(monkeypatch)
    aplicacion = create_app()
    aplicacion.dependency_overrides = app.dependency_overrides
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url="http://nadie.ejemplo") as http:
        yield http


def _sin_permiso_a_otro_origen(respuesta: Response) -> None:
    ajenas = [c for c in respuesta.headers if c.lower().startswith("access-control-")]
    assert ajenas == [], (respuesta.request.method, respuesta.status_code, ajenas)


@pytest.mark.ac("AC-43.6")
async def test_la_api_del_dueno_no_da_lectura_a_la_carta(
    directo: AsyncClient, cabecera_operador: dict[str, str]
) -> None:
    de_la_carta = {"Host": SITIO_PANEL, "Origin": ORIGEN_DE_LA_CARTA}
    consulta = await directo.options(
        API,
        headers=de_la_carta
        | {
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    _sin_permiso_a_otro_origen(consulta)
    assert consulta.status_code == 405
    sin_credencial = await directo.get(API, headers=de_la_carta)
    assert sin_credencial.status_code == 401
    _sin_permiso_a_otro_origen(sin_credencial)
    # Ni con la credencial buena: la respuesta sale, y el navegador no se la enseña a la carta.
    con_credencial = await directo.get(API, headers=de_la_carta | cabecera_operador)
    assert con_credencial.status_code == 200
    _sin_permiso_a_otro_origen(con_credencial)


@pytest.mark.ac("AC-43.6")
async def test_el_documento_del_panel_suelta_a_quien_lo_abrio(directo: AsyncClient) -> None:
    for ruta in ("/admin", "/admin/personal"):
        pagina = await directo.get(ruta, headers={"Host": SITIO_PANEL})
        assert pagina.status_code == 200
        assert pagina.headers["cross-origin-opener-policy"] == "same-origin-allow-popups"


@pytest.mark.ac("AC-43.6")
async def test_una_pagina_de_la_carta_no_tiene_camara_ni_conexiones_fuera_de_su_origen(
    directo: AsyncClient,
) -> None:
    for ruta in ("/", "/m/abc", "/staff/la-ceiba"):
        pagina = await directo.get(ruta, headers={"Host": SITIO_CARTA})
        assert pagina.status_code == 200
        assert "camera=()" in pagina.headers["permissions-policy"]
        politica = dict(
            directiva.strip().split(" ", 1)
            for directiva in pagina.headers["content-security-policy"].split(";")
        )
        assert politica["connect-src"] == "'self'", ruta
