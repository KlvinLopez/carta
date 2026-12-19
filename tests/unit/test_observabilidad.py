"""T-4.2: Sentry sin datos personales y las etiquetas de cada petición.

Corre el SDK de verdad con un transporte en memoria: lo que se comprueba es el sobre que saldría
hacia Sentry, no una llamada a una función propia."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import pytest
import sentry_sdk
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sentry_sdk.transport import Transport

from app.core import observabilidad
from app.core.cabeceras import CSP_SIN_IMAGENES_EXTERNAS, cabeceras_seguridad
from app.core.config import Settings
from app.core.errores import ErrorCarta, registrar_manejadores
from app.core.peticion import MiddlewareRequestId
from app.core.registro import etiquetas_actuales

DSN = "https://llavepublica@o4500000.ingest.us.sentry.io/4500001"
# Armada de mitades: ninguna cadena completa con forma de llave entra al repositorio.
CODIGO_MESA = "Ab3dEf6hIj9lMn" + "0pQr2tUv"
SECRETO_LLAVE = "Zx8cVb5nMq1wEr" + "4tYu7iOp0aSd3fGh6jKl9zXc2vB" + "q1"


class TransporteEnMemoria(Transport):
    def __init__(self, options: Any = None) -> None:
        super().__init__(options)
        self.eventos: list[dict[str, Any]] = []

    def capture_envelope(self, envelope: Any) -> None:
        evento = envelope.get_event()
        if evento:
            self.eventos.append(evento)

    def flush(self, *args: Any, **kwargs: Any) -> None:
        return None

    def kill(self) -> None:
        return None


@pytest.fixture
def sentry() -> Iterator[TransporteEnMemoria]:
    transporte = TransporteEnMemoria()
    assert observabilidad.iniciar(Settings(SENTRY_DSN=DSN), transporte=transporte)
    yield transporte
    sentry_sdk.init()  # el cliente apagado: ninguna prueba deja Sentry encendido a las demás


def construir_app() -> TestClient:
    app = FastAPI()
    registrar_manejadores(app)

    @app.get("/ruta/{numero}")
    async def con_error(numero: int) -> None:
        observabilidad.etiquetar_restaurante("11111111-2222-3333-4444-555555555555")
        raise ValueError(f"fallo con la mesa {CODIGO_MESA}")

    @app.get("/servicio-ocupado")
    async def ocupado() -> None:
        raise ErrorCarta("SERVICIO_OCUPADO", "Ocupado.", 503)

    @app.get("/error-registrado")
    async def registrado() -> dict[str, str]:
        logging.getLogger("carta.prueba").error("un error sin traza, p. ej. el 503 de /ready")
        return {"ok": "ok"}

    @app.get("/m/{codigo}/error")
    async def en_la_mesa(codigo: str) -> None:
        raise RuntimeError("falla en la mesa")

    app.add_middleware(MiddlewareRequestId)
    return TestClient(app, raise_server_exceptions=False)


def enviados(transporte: TransporteEnMemoria) -> list[dict[str, Any]]:
    sentry_sdk.flush()
    return transporte.eventos


@pytest.mark.parametrize(
    ("dsn", "esperado"),
    [
        (DSN, "https://o4500000.ingest.us.sentry.io"),
        ("https://llave@o1.ingest.sentry.io/2", "https://o1.ingest.sentry.io"),
        ("https://llave@sentry.carta.example:443/3", "https://sentry.carta.example"),
        ("http://llave@o1.ingest.sentry.io/2", None),  # sin https
        ("https://o1.ingest.sentry.io/2", None),  # sin llave pública
        ("https://llave@o1.ingest.sentry.io:8443/2", None),  # otro puerto
        ("https://llave@localhost/2", None),  # sin punto
        ("https://llave@o1.ingest.sentry.io;evil.com/2", None),
        ("https://llave@/2", None),
        ("no es un dsn", None),
        ("", None),
        (None, None),
    ],
)
def test_host_de_ingesta(dsn: str | None, esperado: str | None) -> None:
    assert observabilidad.host_de_ingesta(dsn) == esperado


def test_la_csp_abre_connect_src_sólo_al_host_de_ingesta_de_la_pwa() -> None:
    con = cabeceras_seguridad(Settings(SENTRY_DSN_PWA=DSN))["Content-Security-Policy"]
    assert "connect-src 'self' https://o4500000.ingest.us.sentry.io;" in con
    # lo demás de la política no cambia
    assert con.replace(" https://o4500000.ingest.us.sentry.io", "") == CSP_SIN_IMAGENES_EXTERNAS


def test_sin_dsn_de_la_pwa_o_con_uno_roto_la_csp_es_la_de_02_12() -> None:
    assert cabeceras_seguridad(Settings())["Content-Security-Policy"] == CSP_SIN_IMAGENES_EXTERNAS
    roto = cabeceras_seguridad(Settings(SENTRY_DSN_PWA="http://x@evil.test/1"))
    assert roto["Content-Security-Policy"] == CSP_SIN_IMAGENES_EXTERNAS


def test_el_dsn_de_la_pwa_se_lee_tambien_de_la_variable_de_la_construccion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("VITE_SENTRY_DSN", DSN)
    assert Settings().SENTRY_DSN_PWA == DSN


def test_sin_dsn_sentry_queda_apagado() -> None:
    assert observabilidad.iniciar(Settings()) is False
    assert observabilidad.iniciar(Settings(SENTRY_DSN="")) is False


def test_una_excepcion_sin_atrapar_llega_con_las_dos_etiquetas(
    sentry: TransporteEnMemoria,
) -> None:
    respuesta = construir_app().get("/ruta/7")
    assert respuesta.status_code == 500
    [evento] = enviados(sentry)
    assert evento["tags"]["request_id"] == respuesta.headers["X-Request-ID"]
    assert evento["tags"]["restaurante_id"] == "11111111-2222-3333-4444-555555555555"
    assert evento["exception"]["values"][0]["type"] == "ValueError"
    assert evento["transaction"] == "/ruta/{numero}"
    assert evento["release"].startswith("carta@")


def test_el_evento_no_lleva_ip_cookies_cabeceras_cuerpo_consulta_ni_usuario(
    sentry: TransporteEnMemoria,
) -> None:
    construir_app().get(
        "/ruta/7?alias=Ana&pin=1234",
        headers={
            "Cookie": "carta_invitado=jwt-secreto; carta_personal=otro-secreto",
            "Authorization": "Bearer token-secreto",
            "X-Forwarded-For": "203.0.113.9",
            "CF-Connecting-IP": "203.0.113.9",
            "User-Agent": "Navegador/1.0",
        },
    )
    [evento] = enviados(sentry)
    assert evento["request"] == {"method": "GET", "url": "/ruta/7"}
    texto = repr(evento)
    for secreto in ("jwt-secreto", "otro-secreto", "token-secreto", "203.0.113.9", "Ana", "1234"):
        assert secreto not in texto
    for campo in ("user", "breadcrumbs", "extra", "server_name", "modules"):
        assert campo not in evento
    for excepcion in evento["exception"]["values"]:
        assert all("vars" not in marco for marco in excepcion["stacktrace"]["frames"])


def test_el_codigo_de_la_mesa_no_sale_ni_de_la_url_ni_del_mensaje(
    sentry: TransporteEnMemoria,
) -> None:
    construir_app().get(f"/m/{CODIGO_MESA}/error")
    construir_app().get("/ruta/1")
    eventos = enviados(sentry)
    assert len(eventos) == 2
    for evento in eventos:
        assert CODIGO_MESA not in repr(evento)
    por_ruta = {e["request"]["url"]: e for e in eventos}
    assert por_ruta["/m/<codigo>"]["request"]["url"] == "/m/<codigo>"
    assert "<tachado>" in por_ruta["/ruta/1"]["exception"]["values"][0]["value"]


def test_el_secreto_de_la_llave_no_sale_de_la_url_ni_del_mensaje() -> None:
    assert len(SECRETO_LLAVE) == 43
    evento = {
        "exception": {"values": [{"type": "X", "value": f"llave {SECRETO_LLAVE}"}]},
        "request": {"method": "GET", "url": f"https://carta.example/m/llave/{SECRETO_LLAVE}?k=1"},
    }
    limpio = observabilidad.limpiar_evento(evento)
    assert SECRETO_LLAVE not in repr(limpio)
    assert limpio["request"]["url"] == "/m/<codigo>"


def test_un_error_atendido_o_un_log_sin_traza_no_es_un_evento(
    sentry: TransporteEnMemoria,
) -> None:
    cliente = construir_app()
    assert cliente.get("/servicio-ocupado").status_code == 503
    assert cliente.get("/error-registrado").status_code == 200
    assert cliente.get("/no-existe").status_code == 404
    assert enviados(sentry) == []


def test_un_log_exception_de_una_tarea_de_fondo_es_un_evento(
    sentry: TransporteEnMemoria,
) -> None:
    try:
        raise RuntimeError("el procesador murió")
    except RuntimeError:
        logging.getLogger("carta.procesador").exception("el procesador murió")
    [evento] = enviados(sentry)
    assert evento["exception"]["values"][0]["value"] == "el procesador murió"


@pytest.mark.parametrize("modulo", ["sqlalchemy.exc", "asyncpg.exceptions", "pydantic_core"])
def test_los_errores_de_la_base_y_de_pydantic_pierden_los_parametros(modulo: str) -> None:
    valor = (
        'duplicate key value violates unique constraint "uq_alias"\n'
        "[SQL: INSERT INTO miembro_sesion (alias) VALUES ($1)]\n"
        "[parameters: ('Ana Pérez',)]\nDETAIL: Key (alias)=(Ana Pérez) already exists."
    )
    evento = {
        "exception": {"values": [{"type": "IntegrityError", "module": modulo, "value": valor}]}
    }
    limpio = observabilidad.limpiar_evento(evento)
    assert limpio["exception"]["values"][0]["value"] == (
        'duplicate key value violates unique constraint "uq_alias"'
    )
    assert "Ana" not in repr(limpio)


def test_un_mensaje_largo_se_corta() -> None:
    evento = {"exception": {"values": [{"type": "X", "value": "a " * 2000}]}}
    limpio = observabilidad.limpiar_evento(evento)
    assert len(limpio["exception"]["values"][0]["value"]) <= observabilidad.LARGO_MAXIMO_MENSAJE


def test_sin_excepcion_no_hay_evento() -> None:
    assert observabilidad.limpiar_evento({"message": "algo"}) is None
    assert observabilidad.limpiar_evento({"exception": {"values": []}}) is None


def test_etiquetar_escribe_en_las_etiquetas_de_la_peticion_en_curso() -> None:
    etiquetas: dict[str, str] = {"request_id": "abc"}
    token = etiquetas_actuales.set(etiquetas)
    try:
        observabilidad.etiquetar_restaurante("rid-1")
    finally:
        etiquetas_actuales.reset(token)
    assert etiquetas == {"request_id": "abc", "restaurante_id": "rid-1"}


def test_etiquetar_fuera_de_una_peticion_no_falla() -> None:
    observabilidad.etiquetar_restaurante("rid-1")


@pytest.mark.parametrize(
    "nombre", ["ROLLBACK;", "INSERT INTO miembro_sesion (alias) VALUES ($1)", ""]
)
def test_el_nombre_de_la_transaccion_que_no_es_una_ruta_no_sale(nombre: str) -> None:
    """En una tarea de fondo el SDK nombra la transacción con la última sentencia SQL."""
    evento = {"exception": {"values": [{"type": "X", "value": "x"}]}, "transaction": nombre}
    assert "transaction" not in observabilidad.limpiar_evento(evento)
