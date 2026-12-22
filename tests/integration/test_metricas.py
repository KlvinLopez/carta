"""T-4.2: `GET /metrics`, la prueba de error de Sentry y la línea de acceso con plantilla.

Contra la aplicación real. `/metrics` no está en `/openapi.json` (por eso no entra en el
recorrido de `test_aislamiento.py`): su protección es un token y se prueba aquí."""

from __future__ import annotations

import json
import logging
import secrets
from collections.abc import Iterator
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.metricas import metricas
from app.db.models import Mesa, Restaurante
from app.main import app

TOKEN = secrets.token_hex(32)


@pytest.fixture
def con_token(monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, str]]:
    monkeypatch.setattr(settings, "METRICAS_TOKEN", SecretStr(TOKEN))
    yield {"Authorization": f"Bearer {TOKEN}"}


def test_metrics_no_esta_en_el_contrato() -> None:
    rutas = set(app.openapi()["paths"])
    assert "/metrics" not in rutas
    assert "/metrics/prueba-de-error" not in rutas


async def test_sin_token_configurado_la_ruta_no_existe(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "METRICAS_TOKEN", None)
    inventada = await cliente.get("/no-existe-de-verdad")
    for cabecera in ({}, {"Authorization": f"Bearer {TOKEN}"}, {"Authorization": "Bearer "}):
        respuesta = await cliente.get("/metrics", headers=cabecera)
        assert respuesta.status_code == 404
        assert respuesta.json()["error"]["codigo"] == inventada.json()["error"]["codigo"]


@pytest.mark.parametrize(
    "autorizacion",
    [None, "", "Bearer", "Bearer ", "Basic abc", "Bearer otro-token", f"Token {TOKEN}", TOKEN],
    # Fijos: `TOKEN` es al azar y la suite en grupos compara ids entre recogidas (T-4.35).
    ids=[
        "ausente",
        "vacia",
        "sin_token",
        "sin_token_con_espacio",
        "basic",
        "otro_token",
        "otro_esquema",
        "sin_esquema",
    ],
)
async def test_con_token_malo_o_ausente_es_un_404_igual_al_de_una_ruta_inventada(
    cliente: AsyncClient, con_token: dict[str, str], autorizacion: str | None
) -> None:
    cabeceras = {} if autorizacion is None else {"Authorization": autorizacion}
    respuesta = await cliente.get("/metrics", headers=cabeceras)
    inventada = await cliente.get("/no-existe-de-verdad")
    assert respuesta.status_code == 404
    assert respuesta.json()["error"]["codigo"] == inventada.json()["error"]["codigo"]
    assert respuesta.json()["error"]["mensaje"] == inventada.json()["error"]["mensaje"]


async def test_con_el_token_da_las_cifras_de_la_ventana(
    cliente: AsyncClient, con_token: dict[str, str]
) -> None:
    await cliente.get("/health")
    await cliente.get("/health")
    respuesta = await cliente.get("/metrics", headers=con_token)
    assert respuesta.status_code == 200
    assert respuesta.headers["Cache-Control"] == "no-store"
    cuerpo = respuesta.json()
    assert cuerpo["ventana_s"] == 300
    assert isinstance(cuerpo["worker"], int)
    cuentas = {(p["metodo"], p["ruta"], p["estado"]): p["n"] for p in cuerpo["peticiones"]}
    assert cuentas[("GET", "/health", 200)] >= 2
    [lat] = [x for x in cuerpo["latencias"] if (x["metodo"], x["ruta"]) == ("GET", "/health")]
    assert 0 < lat["p50_ms"] <= lat["p95_ms"] <= lat["p99_ms"]
    # nada del comensal: sólo plantillas, nunca un id, un código ni una IP
    assert "pruebas" not in json.dumps(cuerpo)


async def test_la_ruta_se_agrupa_por_plantilla_no_por_valor(
    cliente: AsyncClient, con_token: dict[str, str]
) -> None:
    for slug in ("uno", "dos", "tres"):
        await cliente.get(f"/api/v1/p/menu/{slug}")
    cuerpo = (await cliente.get("/metrics", headers=con_token)).json()
    rutas = {p["ruta"] for p in cuerpo["peticiones"]}
    assert "/api/v1/p/menu/{slug}" in rutas
    assert not any(r.endswith(("/uno", "/dos", "/tres")) for r in rutas)


async def test_el_token_de_metricas_no_se_registra_en_el_log(
    cliente: AsyncClient, con_token: dict[str, str], capfd: pytest.CaptureFixture[str]
) -> None:
    await cliente.get("/metrics", headers=con_token)
    salida = capfd.readouterr()
    assert TOKEN not in salida.out + salida.err


async def test_la_prueba_de_error_exige_el_token_y_da_el_500_de_siempre(
    cliente: AsyncClient, con_token: dict[str, str]
) -> None:
    assert (await cliente.post("/metrics/prueba-de-error")).status_code == 404
    assert (
        await cliente.post("/metrics/prueba-de-error", headers={"Authorization": "Bearer x"})
    ).status_code == 404
    assert (await cliente.get("/metrics/prueba-de-error", headers=con_token)).status_code == 404
    respuesta = await cliente.post("/metrics/prueba-de-error", headers=con_token)
    assert respuesta.status_code == 500
    assert respuesta.json()["error"]["codigo"] == "ERROR_INTERNO"
    assert "Prueba de error" not in respuesta.text  # el mensaje no sale al cliente


def test_el_token_de_metricas_debe_parecer_un_secreto(monkeypatch: pytest.MonkeyPatch) -> None:
    from pydantic import ValidationError

    from app.core.config import Settings

    for malo in ("corto", "a" * 40, "con espacios " * 4):
        with pytest.raises(ValidationError) as error:
            Settings(METRICAS_TOKEN=malo)
        assert malo not in str(error.value)
    assert Settings(METRICAS_TOKEN=TOKEN).METRICAS_TOKEN is not None
    assert Settings(METRICAS_TOKEN="").METRICAS_TOKEN is None


def test_el_contador_arranca_limpio_por_proceso() -> None:
    assert metricas.instantanea()["ventana_s"] == 300


async def test_las_rutas_de_op_y_admin_tambien_salen_con_su_plantilla_completa(
    cliente: AsyncClient, con_token: dict[str, str]
) -> None:
    await cliente.get("/api/v1/admin/restaurantes/4d8ac1f0-0000-4000-8000-000000000001/mesas")
    await cliente.get("/api/v1/op/mesas")
    cuerpo = (await cliente.get("/metrics", headers=con_token)).json()
    rutas = {p["ruta"] for p in cuerpo["peticiones"]}
    assert "/api/v1/admin/restaurantes/{rid}/mesas" in rutas
    assert "/api/v1/op/mesas" in rutas
    assert not any("4d8ac1f0" in r for r in rutas)


# ---------------------------------------------------------------------------------------------
# `restaurante_id` en la línea de acceso: lo anota la dependencia que lo saca del token (regla 5)


def _lineas_con_restaurante(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        r.restaurante_id
        for r in caplog.records
        if r.name == "carta.peticion" and getattr(r, "restaurante_id", None)
    ]


async def test_la_linea_de_acceso_del_comensal_lleva_el_restaurante_del_token(
    cliente: AsyncClient,
    mesa: Mesa,
    restaurante: Restaurante,
    caplog: pytest.LogCaptureFixture,
) -> None:
    from tests.invitado_pruebas import entrar, estado

    _, token = await entrar(cliente, mesa.codigo_publico)
    assert token is not None
    caplog.clear()
    with caplog.at_level(logging.INFO, logger="carta.peticion"):
        respuesta = await estado(cliente, token)
    assert respuesta.status_code == 200
    assert _lineas_con_restaurante(caplog) == [str(restaurante.id)]


async def test_la_linea_de_acceso_del_panel_lleva_el_restaurante_de_la_ruta_ya_comprobado(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.INFO, logger="carta.peticion"):
        respuesta = await cliente.get(
            f"/api/v1/admin/restaurantes/{restaurante.id}/mesas", headers=cabecera_operador
        )
    assert respuesta.status_code == 200
    assert _lineas_con_restaurante(caplog) == [str(restaurante.id)]


async def test_un_restaurante_ajeno_no_deja_etiqueta(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """El id de la ruta sólo se anota después de comprobar que es del operador (404 si no)."""
    with caplog.at_level(logging.INFO, logger="carta.peticion"):
        respuesta = await cliente.get(
            "/api/v1/admin/restaurantes/4d8ac1f0-0000-4000-8000-000000000001/mesas",
            headers=cabecera_operador,
        )
    assert respuesta.status_code == 404
    assert _lineas_con_restaurante(caplog) == []


async def test_la_linea_de_acceso_del_personal_lleva_el_restaurante_del_token(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    from tests.personal_pruebas import cabecera_de as cabecera_del_personal

    persona = await fabrica_personal(restaurante, nombre="Marisol")
    cabecera = await cabecera_del_personal(sesion, persona)
    with caplog.at_level(logging.INFO, logger="carta.peticion"):
        respuesta = await cliente.get("/api/v1/op/mesas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    assert _lineas_con_restaurante(caplog) == [str(restaurante.id)]


async def test_la_purga_del_menu_no_hereda_el_contexto_de_la_peticion() -> None:
    """Una tarea compartida que nace en una petición no se lleva sus variables de contexto."""
    import asyncio

    from app.core.registro import etiquetas_actuales
    from app.services.cache_menu import CacheMenu

    vistas: list[dict[str, str] | None] = []

    class Espia(CacheMenu):
        async def _purgar_pendientes(self) -> None:
            vistas.append(etiquetas_actuales.get())

    cache = Espia()
    token = etiquetas_actuales.set({"request_id": "de-la-peticion", "restaurante_id": "rid"})
    try:
        cache.invalidar("la-ceiba")
        await asyncio.sleep(0)
        assert cache._tarea is not None
        await cache._tarea
    finally:
        etiquetas_actuales.reset(token)
    assert vistas == [None]


@pytest.mark.parametrize(
    ("metodo", "ruta"),
    [
        ("POST", "/metrics"),
        ("PUT", "/metrics"),
        ("PATCH", "/metrics"),
        ("DELETE", "/metrics"),
        ("OPTIONS", "/metrics"),
        ("GET", "/metrics/"),
        ("GET", "/metrics/prueba-de-error"),
        ("HEAD", "/metrics"),
        ("POST", "/metrics/"),
        ("PUT", "/metrics/prueba-de-error"),
    ],
)
async def test_ninguna_otra_combinacion_se_delata_ni_con_el_token(
    cliente: AsyncClient, con_token: dict[str, str], metodo: str, ruta: str
) -> None:
    """Sin 405 con `Allow` ni 307: el mismo 404 que una ruta inventada con ese método."""
    inventada = await cliente.request(
        metodo, "/inventada-de-verdad" + ("/" if ruta.endswith("/") else "")
    )
    for cabeceras in ({}, con_token):
        respuesta = await cliente.request(metodo, ruta, headers=cabeceras)
        assert respuesta.status_code == inventada.status_code == 404
        assert "allow" not in respuesta.headers and "location" not in respuesta.headers
        if metodo != "HEAD":
            assert respuesta.json()["error"]["codigo"] == inventada.json()["error"]["codigo"]
            assert respuesta.json()["error"]["mensaje"] == inventada.json()["error"]["mensaje"]


async def test_una_linea_de_avisos_deja_su_duracion_en_su_propio_renglon() -> None:
    from fastapi import FastAPI
    from fastapi.responses import StreamingResponse
    from httpx import ASGITransport

    from app.core.metricas import Metricas
    from app.core.peticion import MiddlewareRequestId

    propia = Metricas()
    app_ = FastAPI()

    @app_.get("/linea")
    async def linea() -> StreamingResponse:
        async def cuerpo() -> Any:
            yield b"event: hola\ndata: {}\n\n"

        return StreamingResponse(cuerpo(), media_type="text/event-stream")

    app_.add_middleware(MiddlewareRequestId)
    import app.core.peticion as peticion

    original = peticion.metricas
    peticion.metricas = propia
    try:
        async with AsyncClient(transport=ASGITransport(app=app_), base_url="http://x") as c:
            assert (await c.get("/linea")).status_code == 200
    finally:
        peticion.metricas = original
    latencias = {(x["metodo"], x["ruta"]) for x in propia.instantanea()["latencias"]}
    assert latencias == {("SSE", "/linea")}


# ---------------------------------------------------------------------------------------------
# Ronda 2: toda dependencia que saca el restaurante del token lo anota


async def test_las_dependencias_del_panel_que_resuelven_un_recurso_anotan_su_restaurante(
    cliente: AsyncClient,
    restaurante: Restaurante,
    categoria: Any,
    platillo: Any,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    A = "/api/v1/admin"
    casos = [
        # `dueno_del_restaurante`: todo `/admin/restaurantes/{rid}/pedidos/*` y el pase de la línea
        ("GET", f"{A}/restaurantes/{restaurante.id}/mesas-vivo", None),
        # `platillo_del_operador` y `categoria_del_operador`
        ("PATCH", f"{A}/platillos/{platillo.id}", {"nombre": "Sopa nueva"}),
        ("PATCH", f"{A}/categorias/{categoria.id}", {"nombre": "Entradas nuevas"}),
    ]
    for metodo, ruta, cuerpo in casos:
        caplog.clear()
        with caplog.at_level(logging.INFO, logger="carta.peticion"):
            respuesta = await cliente.request(metodo, ruta, json=cuerpo, headers=cabecera_operador)
        assert respuesta.status_code == 200, (ruta, respuesta.text)
        assert _lineas_con_restaurante(caplog) == [str(restaurante.id)], ruta


async def test_el_aparato_autorizado_anota_el_restaurante_de_su_autorizacion(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """`POST /op/salir` sólo pasa por `aparato_autorizado`: no resuelve a la persona."""
    from tests.personal_pruebas import cabecera_de as cabecera_del_personal

    persona = await fabrica_personal(restaurante, nombre="Marisol")
    cabecera = await cabecera_del_personal(sesion, persona)
    with caplog.at_level(logging.INFO, logger="carta.peticion"):
        respuesta = await cliente.post("/api/v1/op/salir", headers=cabecera)
    assert respuesta.status_code == 204
    assert _lineas_con_restaurante(caplog) == [str(restaurante.id)]
