"""T-4.39 · Cada dirección sirve sólo lo suyo, sobre la aplicación entera (Spec 005, ADR-023).

**Aquí el `Host` se escribe siempre a mano.** El cliente de `tests/conftest.py` lo elige por el
prefijo de la ruta, que es cómodo para probar rutas pero escondería una mal repartida: `directo` no
lo usa, y sin `Host` explícito pregunta por un nombre que no es ninguna de las dos direcciones.
La tabla, fila por fila y contra una lista escrita a mano, está en `tests/unit/test_sitios.py`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.routing import Route

from app.api.admin import limites as limites_admin
from app.api.publico.limites import VentanaMovil
from app.core.config import settings
from app.db.models import Mesa, Platillo, Restaurante
from app.main import app, create_app
from tests.cabeceras_pruebas import comprobar_carta, comprobar_panel, poner_firebase
from tests.dist_pruebas import INDEX_HTML, MARCA_PANEL, PANEL_JS, PNG, SW, construir_dist
from tests.llave_pruebas import llave_del_personal
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

A = "/api/v1/admin"
P = "/api/v1/p"
OP = "/api/v1/op"
CARTA, PANEL, OTRO = SITIO_CARTA, SITIO_PANEL, "otro.ejemplo"
ASSET = "/assets/Area-a1b2c3d4.js"
DEL_PANEL = f"/{PANEL_JS}"

Pedir = Callable[..., Awaitable[Response]]


@pytest.fixture
def aplicacion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cliente: AsyncClient) -> FastAPI:
    """La aplicación real con un build mínimo, Firebase puesto y la base de la prueba (las mismas
    dependencias que `cliente`)."""
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)
    monkeypatch.setattr(settings, "ENTORNO", "pruebas")
    poner_firebase(monkeypatch)
    aplicacion = create_app()
    aplicacion.dependency_overrides = app.dependency_overrides
    return aplicacion


@pytest.fixture
async def directo(aplicacion: FastAPI) -> AsyncIterator[Pedir]:
    """`await directo(host, metodo, ruta, …)`, sin ningún ayudante que toque la petición."""
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url="http://nadie.ejemplo") as http:

        async def pedir(host: str, metodo: str, ruta: str, **extra: Any) -> Response:
            cabeceras = {"Host": host, **extra.pop("headers", {})}
            return await http.request(metodo, ruta, headers=cabeceras, **extra)

        yield pedir


def _codigo(respuesta: Response) -> str:
    return str(respuesta.json()["error"]["codigo"])


def _sin_ids(respuesta: Response) -> tuple[int, dict[str, Any], dict[str, str]]:
    """Todo lo que ve quien llama, salvo el identificador de la petición y `X-Carta-Worker`, que sólo
    existe con `ENTORNO=pruebas` y se pone por dentro del filtro."""
    cuerpo = respuesta.json()
    cuerpo["error"].pop("request_id")
    propias = ("x-request-id", "date", "x-carta-worker")
    cabeceras = {k: v for k, v in respuesta.headers.items() if k not in propias}
    return respuesta.status_code, cuerpo, cabeceras


# ---------------------------------------------------------------------------
# AC-43.1 · Las dos funcionan, cada una con lo suyo
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.1")
async def test_la_carta_sirve_el_menu_y_la_app_del_personal(
    directo: Pedir, mesa: Mesa, restaurante: Restaurante, platillo: Platillo
) -> None:
    for ruta in ("/", f"/m/{mesa.codigo_publico}", "/staff/la-ceiba", "/index.html"):
        pagina = await directo(CARTA, "GET", ruta)
        assert pagina.status_code == 200, ruta
        assert pagina.headers["content-type"].startswith("text/html")
        assert '<div id="app">' in pagina.text and MARCA_PANEL not in pagina.text
    for ruta in ("/sw.js", "/manifest.webmanifest", "/icono.svg", ASSET, "/openapi.json"):
        assert (await directo(CARTA, "GET", ruta)).status_code == 200, ruta
    menu = await directo(CARTA, "GET", f"{P}/menu/{restaurante.slug}")
    assert menu.status_code == 200 and platillo.nombre in menu.text
    # Llega a la ruta del personal, que pide un aparato autorizado.
    op = await directo(CARTA, "GET", f"{OP}/mesas")
    assert (op.status_code, _codigo(op)) == (403, "APARATO_NO_AUTORIZADO")


@pytest.mark.ac("AC-43.1")
async def test_el_panel_sirve_su_pagina_y_su_api(
    directo: Pedir, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    raiz = await directo(PANEL, "GET", "/")
    assert (raiz.status_code, raiz.headers["location"]) == (302, "/admin")
    assert raiz.headers["cache-control"] == "no-store"
    for ruta in ("/admin", "/admin/", "/admin/mesas"):
        pagina = await directo(PANEL, "GET", ruta)
        assert pagina.status_code == 200, ruta
        assert pagina.headers["content-type"].startswith("text/html")
        assert MARCA_PANEL in pagina.text
    for ruta in ("/icono.svg", ASSET, "/fonts/DMSans-variable-latin.woff2"):
        assert (await directo(PANEL, "GET", ruta)).status_code == 200, ruta
    lista = await directo(PANEL, "GET", f"{A}/restaurantes", headers=cabecera_operador)
    assert [r["id"] for r in lista.json()] == [str(restaurante.id)]
    # El filtro no autentica a nadie: sin credencial, el 401 de siempre.
    assert (await directo(PANEL, "GET", f"{A}/restaurantes")).status_code == 401


@pytest.mark.ac("AC-49.30")
async def test_un_chat_baja_la_imagen_de_la_vista_previa_de_la_carta(directo: Pedir) -> None:
    """Sin cookie ni nada: así la pide el programa que arma la vista previa (T-4.118)."""
    for metodo, cuerpo in (("GET", PNG), ("HEAD", b"")):
        respuesta = await directo(CARTA, metodo, "/compartir.png")
        assert (respuesta.status_code, respuesta.content) == (200, cuerpo)
        assert respuesta.headers["content-type"] == "image/png"
        # Con esta cabecera un chat en el navegador no podría enseñarla desde otro origen.
        assert "cross-origin-resource-policy" not in respuesta.headers
    assert (await directo(PANEL, "GET", "/compartir.png")).status_code == 404


@pytest.mark.ac("AC-49.30")
async def test_el_enlace_de_una_mesa_entrega_el_mismo_documento_que_la_portada(
    directo: Pedir, restaurante: Restaurante, mesa: Mesa
) -> None:
    """Un chat no corre JavaScript: lo que enseña sale del documento, y el de la mesa no dice
    de qué restaurante ni de qué mesa es porque es el de siempre."""
    portada = await directo(CARTA, "GET", "/")
    de_la_mesa = await directo(CARTA, "GET", f"/m/{mesa.codigo_publico}")
    assert portada.status_code == de_la_mesa.status_code == 200
    assert de_la_mesa.content == portada.content == INDEX_HTML.encode()
    assert restaurante.nombre not in de_la_mesa.text


@pytest.mark.ac("AC-43.1")
async def test_health_dice_a_que_direccion_llego(directo: Pedir) -> None:
    for host, sitio in (
        (CARTA, "carta"),
        (CARTA.upper() + ":8000", "carta"),
        (PANEL, "panel"),
        (PANEL + ":443", "panel"),
        (OTRO, None),
        ("healthcheck.railway.app", None),
        ("127.0.0.1:8000", None),
    ):
        respuesta = await directo(host, "GET", "/health")
        assert respuesta.status_code == 200
        assert respuesta.json() == {"status": "ok", "borde": None, "sitio": sitio}, host


# ---------------------------------------------------------------------------
# AC-43.2 · Lo de la otra dirección no existe, y no se ejecuta nada
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.2")
async def test_lo_de_la_carta_en_el_panel_es_lo_mismo_que_algo_que_no_existe(
    directo: Pedir, mesa: Mesa, restaurante: Restaurante
) -> None:
    for metodo, ruta in (
        ("GET", f"/m/{mesa.codigo_publico}"),
        ("GET", "/staff/la-ceiba"),
        ("GET", f"{P}/menu/{restaurante.slug}"),
        ("GET", f"{P}/sesion/eventos"),
        ("GET", f"{OP}/mesas"),
        ("GET", f"{OP}/eventos"),
        ("POST", f"{OP}/entrar"),
        ("DELETE", f"{P}/sesion/entrar"),  # en la carta sería un 405
        ("GET", "/index.html"),
        ("POST", "/sw.js"),
        ("GET", "/manifest.webmanifest"),
        ("GET", "/openapi.json"),
        ("GET", "/metrics"),
        ("GET", "/panel.html"),
    ):
        inventada = _sin_ids(await directo(PANEL, metodo, "/no-existe"))
        assert inventada[0] == 404
        assert _sin_ids(await directo(PANEL, metodo, ruta)) == inventada, (metodo, ruta)


@pytest.mark.ac("AC-43.2")
async def test_el_404_del_filtro_es_el_mismo_que_da_el_enrutador(directo: Pedir) -> None:
    """Quien pregunta no distingue «existe en la otra dirección» de «no existe». Los dos se
    comparan entre sí: contra una lista, un cambio en uno de los dos pasaría si se copia en ella."""
    for metodo in ("GET", "POST"):
        # Pasan el filtro y no hay ruta: los contesta el enrutador.
        enrutador = [
            _sin_ids(await directo(CARTA, metodo, f"{P}/no-existe")),
            _sin_ids(await directo(CARTA, metodo, "/m/x" if metodo == "POST" else "/assets/x.js")),
        ]
        filtro = _sin_ids(await directo(CARTA, metodo, "/no-existe"))
        assert filtro[0] == 404
        assert enrutador == [filtro, filtro]
        del_panel = _sin_ids(await directo(PANEL, metodo, f"{A}/no-existe"))
        assert del_panel == _sin_ids(await directo(PANEL, metodo, "/m/abc"))
        # Entre direcciones sólo cambian las cabeceras de seguridad.
        assert del_panel[:2] == filtro[:2]


@pytest.mark.ac("AC-43.14")
async def test_el_worker_del_panel_solo_quita_el_que_dejo_la_version_anterior(
    aplicacion: FastAPI, directo: Pedir, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """La carta entrega el del build; el panel, uno fijo que releva al viejo, se da de baja, borra
    las copias y recarga. Que baste en un navegador se comprueba aparte (T-4.41)."""
    de_la_carta = await directo(CARTA, "GET", "/sw.js")
    assert de_la_carta.text == SW
    for metodo in ("GET", "HEAD"):
        apagado = await directo(PANEL, metodo, "/sw.js")
        assert apagado.status_code == 200
        assert apagado.headers["content-type"] == de_la_carta.headers["content-type"]
        assert apagado.headers["content-type"].startswith("text/javascript")
        assert apagado.headers["cache-control"] == "no-cache"
        assert "last-modified" not in apagado.headers
        comprobar_panel(apagado)
    texto = (await directo(PANEL, "GET", "/sw.js")).text
    pasos = [
        "addEventListener('install'",
        "self.skipWaiting()",
        "addEventListener('activate'",
        "self.registration.unregister()",
        "caches.delete(",
        ".navigate(",
    ]
    assert [texto.count(p) for p in pasos] == [1] * len(pasos)
    assert [texto.index(p) for p in pasos] == sorted(texto.index(p) for p in pasos)
    # Nada que conteste por la red: mientras se va, el panel llega del servidor.
    assert "fetch" not in texto
    # No depende del build: una imagen sin él también lo quita.
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(tmp_path / "no-hay"))
    transporte = ASGITransport(app=create_app(), raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url=f"http://{PANEL}") as http:
        assert (await http.get("/sw.js")).text == texto
        assert (await http.get("/sw.js", headers={"Host": CARTA})).status_code == 404


@pytest.mark.ac("AC-43.2")
async def test_unirse_a_la_mesa_por_el_panel_no_la_toca(
    directo: Pedir, sesion: AsyncSession, mesa: Mesa
) -> None:
    """La mesa «no se entera»: la misma petición, con una llave buena, que en la carta sí une."""
    cuerpo = {"llave": (await llave_del_personal(sesion, mesa)).token}

    async def filas() -> list[int]:
        return [
            (await sesion.execute(text(f"SELECT count(*) FROM {tabla}"))).scalar_one()
            for tabla in ("sesion_grupal", "miembro_sesion", "entrada_por_red")
        ]

    antes = await filas()
    ajena = await directo(PANEL, "POST", f"{P}/sesion/entrar", json=cuerpo)
    assert (ajena.status_code, _codigo(ajena)) == (404, "RECURSO_NO_ENCONTRADO")
    assert "set-cookie" not in ajena.headers
    assert await filas() == antes
    propia = await directo(CARTA, "POST", f"{P}/sesion/entrar", json=cuerpo)
    assert propia.status_code == 200, propia.text
    assert (await filas())[:2] == [antes[0] + 1, antes[1] + 1]


@pytest.mark.ac("AC-43.2")
async def test_panel_html_no_se_entrega_por_su_nombre(directo: Pedir) -> None:
    for host in (CARTA, PANEL, OTRO):
        for ruta in ("/panel.html", "/panel.html?x=1", "/%70anel.html"):
            respuesta = await directo(host, "GET", ruta)
            assert respuesta.status_code == 404, (host, ruta)
            assert MARCA_PANEL not in respuesta.text


# ---------------------------------------------------------------------------
# AC-43.3 · Otro nombre, o más de uno
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.3")
@pytest.mark.parametrize("host", [OTRO, "", f"{CARTA}.", f"{PANEL}.", "127.0.0.1:8000"])
async def test_con_otro_nombre_solo_contestan_las_sondas(
    directo: Pedir, restaurante: Restaurante, cabecera_operador: dict[str, str], host: str
) -> None:
    for ruta in ("/", "/m/x", "/admin", ASSET, "/icono.svg", f"{P}/menu/{restaurante.slug}"):
        respuesta = await directo(host, "GET", ruta, headers={"X-Forwarded-Host": CARTA})
        assert (respuesta.status_code, _codigo(respuesta)) == (404, "RECURSO_NO_ENCONTRADO"), ruta
    admin = await directo(
        host, "GET", f"{A}/restaurantes", headers={**cabecera_operador, "X-Forwarded-Host": PANEL}
    )
    assert admin.status_code == 404
    for sonda in ("/health", "/ready"):
        assert (await directo(host, "GET", sonda)).status_code == 200, sonda


# ---------------------------------------------------------------------------
# AC-43.4 · Una ruta sin clasificar no contesta en ninguna
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.4")
@pytest.mark.parametrize("entorno", ["desarrollo", "pruebas", "staging"])
async def test_una_ruta_nueva_sin_clasificar_no_contesta_ni_en_desarrollo(
    monkeypatch: pytest.MonkeyPatch, entorno: str
) -> None:
    monkeypatch.setattr(settings, "ENTORNO", entorno)
    aplicacion = create_app()
    corridas: list[str] = []

    async def nueva() -> dict[str, bool]:
        corridas.append("nueva")
        return {"ok": True}

    aplicacion.add_api_route("/api/v1/socios", nueva)
    aplicacion.add_api_route(f"{P}/nueva", nueva)  # el control: clasificada por su prefijo
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url=f"http://{CARTA}") as http:
        for host in (CARTA, PANEL, OTRO):
            respuesta = await http.get("/api/v1/socios", headers={"Host": host})
            assert respuesta.status_code == 404, host
        assert corridas == []
        assert (await http.get(f"{P}/nueva")).status_code == 200
    assert corridas == ["nueva"]


# ---------------------------------------------------------------------------
# AC-43.7 · Las cabeceras de cada dirección, en todo tipo de respuesta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.7")
@pytest.mark.parametrize(
    ("host", "metodo", "ruta", "estado"),
    [
        (CARTA, "GET", "/", 200),
        (CARTA, "GET", "/m/abc", 200),
        (CARTA, "GET", "/staff/la-ceiba", 200),
        (CARTA, "GET", "/index.html", 200),
        (CARTA, "GET", "/sw.js", 200),
        (CARTA, "GET", ASSET, 200),
        (CARTA, "GET", "/assets/no-existe.js", 404),
        (CARTA, "GET", "/health", 200),
        (CARTA, "GET", f"{P}/menu/no-existe", 404),
        (CARTA, "GET", "/no-existe", 404),  # el 404 del filtro
        (CARTA, "GET", "/admin/personal", 302),
        (CARTA, "GET", f"{A}/restaurantes", 410),
        (CARTA, "GET", f"{P}/explota", 500),
        (PANEL, "GET", "/", 302),
        (PANEL, "GET", ASSET, 200),
        (PANEL, "GET", DEL_PANEL, 200),
        (CARTA, "GET", DEL_PANEL, 404),
        (OTRO, "GET", DEL_PANEL, 404),
        (PANEL, "GET", "/icono.svg", 200),
        (PANEL, "GET", "/sw.js", 200),
        (PANEL, "GET", "/assets/no-existe.js", 404),
        (PANEL, "GET", "/health", 200),
        (PANEL, "GET", f"{A}/restaurantes", 401),
        (PANEL, "GET", f"{A}/no-existe", 404),
        (PANEL, "GET", "/m/abc", 404),
        (PANEL, "POST", "/admin", 404),
        (PANEL, "GET", f"{A}/explota", 500),
        # Cualquier otro nombre, con la política más estrecha; también en el 500.
        (OTRO, "GET", "/health", 200),
        (OTRO, "GET", "/admin", 404),
        (OTRO, "GET", "/ready", 500),
        ("", "GET", "/health", 200),
    ],
)
async def test_cada_respuesta_lleva_las_cabeceras_de_su_direccion(
    aplicacion: FastAPI, directo: Pedir, host: str, metodo: str, ruta: str, estado: int
) -> None:
    async def explota(_: Any = None) -> None:
        raise RuntimeError("detalle interno")

    aplicacion.add_api_route(f"{P}/explota", explota)
    aplicacion.add_api_route(f"{A}/explota", explota)
    if (host, ruta) == (OTRO, "/ready"):
        aplicacion.router.routes.insert(0, Route("/ready", explota))
    respuesta = await directo(host, metodo, ruta)
    assert respuesta.status_code == estado, respuesta.text
    (comprobar_panel if host == PANEL else comprobar_carta)(respuesta)
    if host != PANEL:
        assert "google" not in str(respuesta.headers) and "firebase" not in str(respuesta.headers)
    if estado >= 300:
        assert respuesta.headers["cache-control"] == "no-store"


@pytest.mark.ac("AC-43.7")
async def test_la_camara_solo_en_el_documento_del_panel(directo: Pedir) -> None:
    for ruta in ("/admin", "/admin/personal"):
        primera = await directo(PANEL, "GET", ruta)
        comprobar_panel(primera, camara=True)
        # Al recargar, el 304 también la lleva: el navegador usa sus cabeceras.
        otra = await directo(PANEL, "GET", ruta, headers={"If-None-Match": primera.headers["etag"]})
        assert otra.status_code == 304
        comprobar_panel(otra, camara=True)


# ---------------------------------------------------------------------------
# AC-43.10 y AC-43.11 · La mudanza
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.10")
async def test_un_enlace_de_acceso_ya_enviado_llega_al_panel_entero(
    directo: Pedir, caplog: pytest.LogCaptureFixture
) -> None:
    enlace = (
        "/admin/acceso?apiKey=AIza-x&mode=signIn&oobCode=Zz%2B9_codigo-secreto&"
        "continueUrl=http%3A%2F%2Fpruebas%2Fadmin%3Fa%3D1%23b&lang=es"
    )
    with caplog.at_level(logging.INFO):
        for metodo in ("GET", "HEAD"):
            respuesta = await directo(CARTA, metodo, enlace)
            assert respuesta.status_code == 302
            assert respuesta.headers["location"] == f"http://{PANEL}{enlace}"
            assert respuesta.headers["cache-control"] == "no-store"
            assert respuesta.content == b""
    # El código del enlace abre el panel: no se queda en nuestro registro.
    propios = [r.getMessage() for r in caplog.records if r.name.startswith("carta")]
    assert propios and not [m for m in propios if "codigo-secreto" in m]
    llegada = await directo(PANEL, "GET", enlace)
    assert llegada.status_code == 200 and MARCA_PANEL in llegada.text


@pytest.mark.ac("AC-43.11")
@pytest.mark.parametrize("metodo", ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])
async def test_la_api_del_panel_en_la_carta_dice_la_direccion_nueva(
    directo: Pedir,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    metodo: str,
) -> None:
    """Con el token bueno de una pestaña vieja: no se opera, y el mensaje dice a dónde ir."""
    nombre = restaurante.nombre
    ruta = f"{A}/restaurantes/{restaurante.id}"
    con_cuerpo = {} if metodo in ("GET", "HEAD") else {"json": {"nombre": "Otro nombre"}}
    respuesta = await directo(CARTA, metodo, ruta, headers=cabecera_operador, **con_cuerpo)
    assert respuesta.status_code == 410
    assert respuesta.headers["cache-control"] == "no-store"
    if metodo != "HEAD":
        error = respuesta.json()["error"]
        assert error == {
            "codigo": "PANEL_EN_OTRA_DIRECCION",
            "mensaje": "Tu panel de Carta ahora está en panel.pruebas. Ábrelo ahí para seguir.",
            "detalles": {},
            "request_id": respuesta.headers["x-request-id"],
        }
    await sesion.refresh(restaurante)
    assert restaurante.nombre == nombre


@pytest.mark.ac("AC-43.11")
async def test_el_410_es_del_filtro_y_no_del_contrato(directo: Pedir) -> None:
    for ruta in (A, f"{A}/", f"{A}/lo-que-sea", f"{A}/eventos/{'0' * 8}"):
        assert (await directo(CARTA, "GET", ruta)).status_code == 410, ruta
    contrato = await directo(CARTA, "GET", "/openapi.json")
    assert "PANEL_EN_OTRA_DIRECCION" not in contrato.text


@pytest.mark.ac("AC-43.2")
@pytest.mark.ac("AC-43.11")
async def test_lo_de_la_otra_direccion_no_gasta_los_limites_ni_mira_el_cuerpo(
    directo: Pedir, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El filtro va por fuera de los límites y del tope del cuerpo: una pestaña vieja que insiste
    en la carta no deja sin cupo al dueño en su panel, ni recibe un 413 en vez del aviso."""
    monkeypatch.setattr(limites_admin, "por_ip", VentanaMovil(2))
    grande = b"x" * (64 * 1024 + 1)
    ruta = f"{A}/restaurantes"
    for _ in range(3):
        assert (await directo(CARTA, "POST", ruta, content=grande)).status_code == 410
        assert (await directo("otro.ejemplo", "POST", ruta, content=grande)).status_code == 404
    # En el panel el cupo sigue entero, y ahí sí se cuenta y se mide.
    assert (await directo(PANEL, "POST", ruta, content=grande)).status_code != 429
    assert (await directo(PANEL, "POST", ruta, content=b"{}")).status_code == 401
    assert (await directo(PANEL, "POST", ruta, content=b"{}")).status_code == 429


# ---------------------------------------------------------------------------
# Con uvicorn de verdad: lo que httpx no deja mandar
# ---------------------------------------------------------------------------


@pytest.fixture(params=["httptools", "h11"])
async def puerto(request: pytest.FixtureRequest, aplicacion: FastAPI) -> AsyncIterator[int]:
    """uvicorn en este proceso con sus dos lectores de HTTP (producción usa `httptools`)."""
    config = uvicorn.Config(
        aplicacion,
        host="127.0.0.1",
        port=0,
        log_level="warning",
        lifespan="off",
        http=request.param,
    )
    servidor = uvicorn.Server(config)
    tarea = asyncio.create_task(servidor.serve())
    while not servidor.started:
        await asyncio.sleep(0.01)
    yield servidor.servers[0].sockets[0].getsockname()[1]
    servidor.should_exit = True
    with contextlib.suppress(asyncio.CancelledError):
        await tarea


async def _crudo(puerto: int, primera_linea: bytes, *hosts: bytes) -> tuple[int, str, str]:
    lector, escritor = await asyncio.open_connection("127.0.0.1", puerto)
    escritor.write(
        primera_linea
        + b"\r\n"
        + b"".join(b"Host: " + h + b"\r\n" for h in hosts)
        + b"Connection: close\r\n\r\n"
    )
    await escritor.drain()
    todo = await asyncio.wait_for(lector.read(), timeout=10)
    escritor.close()
    cabeza, _, cuerpo = todo.decode("latin-1").partition("\r\n\r\n")
    return int(cabeza.split(" ")[1]), cabeza, cuerpo


def _destino(cabeza: str) -> str:
    (valor,) = [
        linea.split(": ", 1)[1]
        for linea in cabeza.split("\r\n")
        if linea.lower().startswith("location: ")
    ]
    return valor


@pytest.mark.ac("AC-43.3")
async def test_dos_nombres_a_la_vez_no_abren_ninguna(puerto: int) -> None:
    """uvicorn deja pasar una petición con dos `Host` (h11 la rechaza antes)."""
    for ruta in (b"/", b"/admin", b"/m/abc"):
        for par in ((b"pruebas", b"panel.pruebas"), (b"panel.pruebas", b"pruebas")):
            estado, _, cuerpo = await _crudo(puerto, b"GET " + ruta + b" HTTP/1.1", *par)
            assert estado in (400, 404), (ruta, par)
            assert "<div" not in cuerpo


@pytest.mark.ac("AC-43.3")
async def test_sin_nombre_solo_contestan_las_sondas(puerto: int) -> None:
    """HTTP/1.0 no exige `Host`: así preguntan algunos vigías."""
    assert (await _crudo(puerto, b"GET / HTTP/1.0"))[0] == 404
    estado, _, cuerpo = await _crudo(puerto, b"GET /health HTTP/1.0")
    assert estado == 200 and '"sitio":null' in cuerpo


@pytest.mark.ac("AC-43.10")
@pytest.mark.parametrize(
    "objetivo",
    [
        b"/admin",
        b"/admin/a%3Fb%23c?oobCode=Zz%2B9",
        b"/admin/x%0d%0aSet-Cookie:%20robada=1",
        b"/admin?next=%0d%0aLocation:%20https://evil.mx",
        b"/admin/%2e%2e/%2Fevil.mx",
        b"/%61dmin/personal",
    ],
)
async def test_la_redireccion_no_decodifica_nada(puerto: int, objetivo: bytes) -> None:
    """Con la ruta decodificada, `%0d%0a` hacía fallar a uvicorn con un 500 y `%3F` y `%23` movían
    el código del enlace al fragmento (ADR-023 §6)."""
    estado, cabeza, _ = await _crudo(puerto, b"GET " + objetivo + b" HTTP/1.1", b"pruebas")
    assert estado == 302, cabeza
    assert _destino(cabeza) == f"http://panel.pruebas{objetivo.decode()}"
    nombres = [linea.split(":", 1)[0].lower() for linea in cabeza.split("\r\n")[1:]]
    assert nombres.count("location") == 1 and "set-cookie" not in nombres
    assert "cache-control: no-store" in cabeza.lower()


@pytest.mark.ac("AC-43.10")
async def test_el_destino_no_lo_elige_quien_pide(puerto: int) -> None:
    """Ni una dirección completa en la primera línea ni una doble barra sacan del panel."""
    for objetivo in (
        b"http://evil.mx/admin",
        b"//evil.mx/admin",
        b"/admin//evil.mx",
        b"/admin/@evil.mx",
        b"/admin\\evil.mx",
    ):
        estado, cabeza, _ = await _crudo(puerto, b"GET " + objetivo + b" HTTP/1.1", b"pruebas")
        if estado == 302:
            assert _destino(cabeza).startswith("http://panel.pruebas/"), objetivo
        else:
            assert estado in (400, 404), (objetivo, cabeza)


# ---------------------------------------------------------------------------
# AC-43.9 · Los enlaces de la carta que enseña el panel
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.9")
async def test_el_enlace_del_personal_lleva_la_direccion_de_la_carta(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    """Lo da el servidor en las cuatro respuestas que el panel usa: con el origen de la página
    saldría la dirección del panel, donde `/staff` no existe."""
    cliente.headers.update(cabecera_operador)
    ruta = f"{A}/restaurantes/{restaurante.id}"
    esperado = f"https://{settings.DOMINIO}/staff/{restaurante.slug}"

    assert (await cliente.get(ruta)).json()["enlace_personal"] == esperado
    lista = (await cliente.get(f"{A}/restaurantes")).json()
    assert [r["enlace_personal"] for r in lista] == [esperado]
    cambiado = await cliente.patch(ruta, json={"slug": "la-ceiba-centro"})
    assert cambiado.json()["enlace_personal"] == f"https://{settings.DOMINIO}/staff/la-ceiba-centro"
    creado = await cliente.post(f"{A}/restaurantes", json={"nombre": "El Mango"})
    assert creado.status_code == 201, creado.text
    assert creado.json()["enlace_personal"] == (
        f"https://{settings.DOMINIO}/staff/{creado.json()['slug']}"
    )
    # Es de sólo lectura: mandarlo es un campo desconocido.
    assert (await cliente.patch(ruta, json={"enlace_personal": "https://x.mx"})).status_code == 422
