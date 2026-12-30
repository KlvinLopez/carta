"""T-4.2: Sentry sin datos personales y las etiquetas de cada petición.

Corre el SDK de verdad con un transporte en memoria: lo que se comprueba es el sobre que saldría
hacia Sentry, no una llamada a una función propia."""

from __future__ import annotations

import ast
import importlib
import json
import logging
import socket
import time
import uuid
from collections.abc import Iterator
from datetime import datetime
from decimal import Decimal
from operator import getitem, setitem
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
import sentry_sdk
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sentry_sdk.transport import Transport
from sentry_sdk.utils import event_from_exception

from app.core import observabilidad
from app.core.cabeceras import cabeceras_seguridad
from app.core.config import Settings
from app.core.errores import ErrorCarta, registrar_manejadores, servicio_ocupado
from app.core.peticion import MiddlewareRequestId
from app.core.registro import etiquetas_actuales
from tests.cabeceras_pruebas import CSP_CARTA
from tests.push_pruebas import Navegador

DSN = "https://llavepublica@o4500000.ingest.us.sentry.io/4500001"
# Armada de mitades: ninguna cadena completa con forma de llave entra al repositorio.
CODIGO_MESA = "Ab3dEf6hIj9lMn" + "0pQr2tUv"
# Un dato de una persona que el código fuente de una traza (`context_line`) no repite junto.
VALOR_DE_LA_PERSONA = "-".join(("zeta", "quimera"))
SECRETO_LLAVE = "Zx8cVb5nMq1wEr" + "4tYu7iOp0aSd3fGh6jKl9zXc2vB" + "q1"


class TransporteEnMemoria(Transport):
    def __init__(self, options: Any = None) -> None:
        super().__init__(options)
        self.sobres: list[Any] = []  # todos los sobres que llegarían a Sentry, con sus ítems

    @property
    def eventos(self) -> list[dict[str, Any]]:
        return [e for e in (s.get_event() for s in self.sobres) if e]

    def capture_envelope(self, envelope: Any) -> None:
        self.sobres.append(envelope)

    def flush(self, *args: Any, **kwargs: Any) -> None:
        return None

    def kill(self) -> None:
        return None


@pytest.fixture
def sentry() -> Iterator[TransporteEnMemoria]:
    observabilidad.limitador = (
        observabilidad.LimitadorDeEventos()
    )  # el tope por minuto es del proceso
    assert observabilidad.iniciar(Settings(SENTRY_DSN=DSN), transporte=TransporteEnMemoria)
    transporte = sentry_sdk.get_client().transport
    assert isinstance(transporte, TransporteEnMemoria)
    yield transporte
    sentry_sdk.init()  # el cliente apagado: ninguna prueba deja Sentry encendido a las demás


def test_la_conexion_con_sentry_lleva_sondas_antes_de_que_la_red_la_olvide() -> None:
    """T-4.138: sin ellas, el primer aviso tras unos minutos de calma se pierde (la red olvida la
    conexión sin avisar y un `POST` no se reintenta)."""
    assert observabilidad.iniciar(Settings(SENTRY_DSN=DSN))  # con el transporte de verdad
    try:
        transporte: Any = sentry_sdk.get_client().transport
        opciones = transporte._pool.connection_pool_kw["socket_options"]
    finally:
        sentry_sdk.init()
    assert (socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1) in opciones
    espera = {o: v for nivel, o, v in opciones if nivel == socket.IPPROTO_TCP}
    assert espera[socket.TCP_KEEPIDLE] < 240  # s; la red todavía contestaba a los 4 min


def construir_app() -> TestClient:
    app = FastAPI()
    registrar_manejadores(app)

    @app.get("/ruta/{numero}")
    async def con_error(numero: int) -> None:
        observabilidad.etiquetar_restaurante("11111111-2222-3333-4444-555555555555")
        raise ValueError(f"fallo con la mesa {CODIGO_MESA}")

    @app.get("/servicio-ocupado")
    async def ocupado() -> None:
        raise servicio_ocupado("Ocupado.", 1)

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
    assert con.replace(" https://o4500000.ingest.us.sentry.io", "") == CSP_CARTA


def test_sin_dsn_de_la_pwa_o_con_uno_roto_la_csp_es_la_de_02_12() -> None:
    assert cabeceras_seguridad(Settings())["Content-Security-Policy"] == CSP_CARTA
    roto = cabeceras_seguridad(Settings(SENTRY_DSN_PWA="http://x@evil.test/1"))
    assert roto["Content-Security-Policy"] == CSP_CARTA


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
        "/ruta/7?alias=Ana&pin=el-pin-de-la-consulta",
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
    # Nada que pueda salir al azar en los identificadores y las horas del evento (T-4.74).
    for secreto in (
        "jwt-secreto",
        "otro-secreto",
        "token-secreto",
        "203.0.113.9",
        "Ana",
        "el-pin-de-la-consulta",
    ):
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


# ---------------------------------------------------------------------------------------------
# Ronda 1 de revisión (T-4.2): lo que sale del sobre además del evento


def aplicacion_con_spa_que_falla() -> TestClient:
    """Una petición que ninguna ruta reclamó (la SPA de `/m/<codigo>/menu`) que además falla."""
    app = FastAPI()
    registrar_manejadores(app)

    async def spa(scope: Any, receive: Any, send: Any) -> None:
        raise RuntimeError("falla en la SPA")

    app.router.default = spa
    app.add_middleware(MiddlewareRequestId)
    return TestClient(app, raise_server_exceptions=False)


CABECERAS_DE_TRAZA = {
    "sentry-trace": "771a43a4192642f0b136d5159a501700-1234567890abcdef-1",
    "baggage": (
        "sentry-trace_id=771a43a4192642f0b136d5159a501700,sentry-sampled=true,"
        f"sentry-sample_rate=1.0,sentry-sample_rand=0.1,sentry-transaction=/m/{CODIGO_MESA}/menu"
    ),
}


def test_un_sentry_trace_del_cliente_no_fuerza_spans(sentry: TransporteEnMemoria) -> None:
    """Con sólo `traces_sample_rate=0.0` el SDK 3.x continúa la decisión del padre (`…-1`) y manda
    un `span` con la URL cruda sin pasar por `before_send`."""
    sentry_sdk.traces.continue_trace(CABECERAS_DE_TRAZA)
    with sentry_sdk.traces.start_span(
        name=f"/m/{CODIGO_MESA}/menu", attributes={"url.path": f"/m/{CODIGO_MESA}/menu"}
    ):
        pass
    construir_app().get("/ruta/7", headers=CABECERAS_DE_TRAZA)
    sentry_sdk.flush()
    tipos = [i.type for s in sentry.sobres for i in s.items]
    assert "span" not in tipos and "transaction" not in tipos
    assert CODIGO_MESA not in repr([s.headers for s in sentry.sobres])


def test_el_sobre_de_un_error_sin_ruta_no_lleva_la_cabecera_de_traza(
    sentry: TransporteEnMemoria,
) -> None:
    """`trace.transaction` del DSC es la URL cruda con el código de mesa cuando ninguna ruta la
    reclamó."""
    respuesta = aplicacion_con_spa_que_falla().get(
        f"/m/{CODIGO_MESA}/menu?a=1", headers=CABECERAS_DE_TRAZA
    )
    assert respuesta.status_code == 500
    sentry_sdk.flush()
    [sobre] = sentry.sobres
    assert [i.type for i in sobre.items] == ["event"]
    assert "trace" not in sobre.headers
    assert CODIGO_MESA not in repr((sobre.headers, sobre.get_event()))


def test_del_sobre_sólo_sale_el_evento(sentry: TransporteEnMemoria) -> None:
    from sentry_sdk.envelope import Envelope

    cliente = sentry_sdk.get_client()
    sobre = Envelope(headers={"trace": {"transaction": f"/m/{CODIGO_MESA}"}})
    sobre.add_item(sentry_sdk.envelope.Item(payload=b"{}", type="span"))
    sobre.add_item(sentry_sdk.envelope.Item(payload=b"{}", type="client_report"))
    cliente.transport.capture_envelope(sobre)  # type: ignore[union-attr]
    assert sentry.sobres == []  # sin evento no sale nada


def test_una_llamada_saliente_no_lleva_sentry_trace_ni_baggage(
    sentry: TransporteEnMemoria,
) -> None:
    """Anthropic, Firebase, Cloudflare, R2 y Resend no deben recibir la traza ni el `baggage`
    (release, entorno y la decisión de muestreo de la petición)."""
    import httpx

    vistas: list[httpx.Request] = []
    app = FastAPI()

    @app.get("/saliente")
    async def saliente() -> dict[str, int]:
        transporte = httpx.MockTransport(lambda p: (vistas.append(p), httpx.Response(200))[1])
        async with httpx.AsyncClient(transport=transporte) as cliente:
            await cliente.get("https://externo.example/v1")
        return {"ok": 1}

    app.add_middleware(MiddlewareRequestId)
    assert TestClient(app).get("/saliente", headers=CABECERAS_DE_TRAZA).status_code == 200
    [peticion_saliente] = vistas
    assert "sentry-trace" not in peticion_saliente.headers
    assert "baggage" not in peticion_saliente.headers


def test_limpiar_evento_quita_todo_lo_sucio_aunque_el_sdk_no_lo_haya_recogido() -> None:
    """El SDK ya no recoge variables locales por su configuración; `limpiar_evento` es la línea
    que manda aunque una versión futura (o una integración) lo hiciera."""
    sucio = {
        "exception": {
            "values": [
                {
                    "type": "ValueError",
                    "value": "x",
                    "stacktrace": {"frames": [{"function": "f", "vars": {"alias": "Ana"}}]},
                }
            ]
        },
        "request": {
            "method": "POST",
            "url": f"https://carta.example/m/{CODIGO_MESA}/menu?alias=Ana#{SECRETO_LLAVE}",
            "cookies": {"carta_invitado": "jwt"},
            "headers": {"Authorization": "Bearer t", "User-Agent": "N/1"},
            "data": {"pin": "1234"},
            "query_string": "alias=Ana",
            "env": {"REMOTE_ADDR": "203.0.113.9"},
        },
        "user": {"ip_address": "203.0.113.9", "id": "u"},
        "breadcrumbs": {"values": [{"message": "Ana pidió"}]},
        "extra": {"alias": "Ana"},
        "server_name": "host",
    }
    limpio = observabilidad.limpiar_evento(sucio)
    assert limpio["request"] == {"method": "POST", "url": "/m/<codigo>"}
    marco = limpio["exception"]["values"][0]["stacktrace"]["frames"][0]
    assert "vars" not in marco
    for campo in ("user", "breadcrumbs", "extra", "server_name"):
        assert campo not in limpio
    texto = repr(limpio)
    for secreto in ("Ana", "jwt", "203.0.113.9", "1234", CODIGO_MESA, SECRETO_LLAVE):
        assert secreto not in texto


@pytest.mark.ac("AC-45.27")
@pytest.mark.parametrize("clase", ["android", "firefox", "iphone"])
def test_la_direccion_de_un_telefono_no_sale_en_ningun_texto_del_evento(clase: str) -> None:
    destino = Navegador.nuevo(clase).destino
    for texto in (destino, f"POST {destino!r} falló", destino.removeprefix("https://").upper()):
        limpio = observabilidad.limpiar_evento(
            {
                "exception": {"values": [{"type": "E", "value": texto}]},
                "logentry": {"message": texto, "formatted": texto},
                "message": texto,
            }
        )
        dicho = repr(limpio)
        # Tachada, o ida con todo lo que iba tras la comilla (T-4.102).
        assert dicho.count("<aviso>") + dicho.count("<valor>") == 3
        assert destino.rsplit("/", 1)[1].lower() not in dicho.lower()


def test_el_limitador_deja_pasar_el_maximo_por_minuto_y_la_ventana_se_desliza() -> None:
    reloj = {"t": 100.0}
    limitador = observabilidad.LimitadorDeEventos(maximo=3, reloj=lambda: reloj["t"])
    assert [limitador.permite() for _ in range(5)] == [True, True, True, False, False]
    reloj["t"] += observabilidad.VENTANA_DEL_LIMITE_S - 1
    assert limitador.permite() is False  # todavía dentro del minuto
    reloj["t"] += 1
    assert [limitador.permite() for _ in range(4)] == [True, True, True, False]


def test_una_rafaga_de_un_mismo_error_no_pasa_del_tope(
    sentry: TransporteEnMemoria, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(observabilidad, "limitador", observabilidad.LimitadorDeEventos(maximo=4))
    cliente = construir_app()
    for _ in range(15):
        assert cliente.get("/ruta/7").status_code == 500
    assert len(enviados(sentry)) == 4


# ---------------------------------------------------------------------------------------------
# Ronda 2: el valor que mandó una persona no sale en el mensaje de ninguna excepción


def test_un_response_validation_error_no_saca_el_alias_ni_la_nota_de_su_input(
    sentry: TransporteEnMemoria,
) -> None:
    """Una cota `le=` de un esquema de respuesta más chica que la columna: FastAPI no puede validar
    la respuesta y su mensaje trae `'input': <valor>` en la segunda línea."""
    from pydantic import BaseModel, Field

    class Respuesta(BaseModel):
        alias: str
        nota: str
        piezas: int = Field(le=10)

    app = FastAPI()
    registrar_manejadores(app)

    @app.get("/mesa", response_model=Respuesta)
    async def mesa() -> dict[str, object]:
        return {"alias": "Ana Pérez", "nota": "sin cacahuate, soy alérgica", "piezas": 99}

    app.add_middleware(MiddlewareRequestId)
    assert TestClient(app, raise_server_exceptions=False).get("/mesa").status_code == 500
    [evento] = enviados(sentry)
    texto = repr(evento)
    assert evento["exception"]["values"][0]["type"] == "ResponseValidationError"
    for dato in ("Ana Pérez", "cacahuate", "alérgica"):
        assert dato not in texto


@pytest.mark.parametrize(
    "mensaje",
    [
        "invalid input for query argument $2: 'Ana Pérez' (expected str, got int)",
        'invalid input syntax for type uuid: "Ana Pérez"',
        "1 validation error for Orden\n  Input should be less than 10 [type=less_than, input_value='Ana Pérez', input_type=str]",
        "x: {'type': 'less_than', 'loc': ('response', 'piezas'), 'input': 'Ana Pérez'}",
        "falló con Ana Pérez\nsegunda línea con Ana Pérez",
    ],
)
def test_ninguna_primera_linea_con_el_valor_de_la_persona_sale_entera(mensaje: str) -> None:
    evento = {
        "exception": {
            "values": [{"type": "DataError", "module": "asyncpg.exceptions", "value": mensaje}]
        }
    }
    limpio = observabilidad.limpiar_evento(evento)
    valor = limpio["exception"]["values"][0]["value"]
    if mensaje.startswith("falló"):
        # un mensaje propio: la primera línea se queda, las demás no
        assert "segunda" not in valor
    else:
        assert "Ana" not in valor
    assert "\n" not in valor


def test_un_data_error_de_asyncpg_no_saca_el_valor_que_la_base_rechazo(
    sentry: TransporteEnMemoria,
) -> None:
    import asyncpg

    app = FastAPI()
    registrar_manejadores(app)

    @app.get("/base")
    async def base() -> None:
        raise asyncpg.DataError(f"invalid input for query argument $1: '{VALOR_DE_LA_PERSONA}'")

    app.add_middleware(MiddlewareRequestId)
    assert TestClient(app, raise_server_exceptions=False).get("/base").status_code == 500
    [evento] = enviados(sentry)
    assert VALOR_DE_LA_PERSONA not in repr(evento)
    assert (
        evento["exception"]["values"][0]["value"] == "invalid input for query argument $1: <valor>"
    )


# ---------------------------------------------------------------------------------------------
# T-4.102: lo que la API y el teléfono prometen los dos sobre el mensaje de una excepción

LISTA_COMUN = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "mensajes_de_error.json").read_text("utf-8")
)


def armar(texto: str) -> str:
    return texto.replace("{codigo}", CODIGO_MESA).replace("{secreto}", SECRETO_LLAVE)


@pytest.mark.parametrize("caso", LISTA_COMUN["casos"], ids=lambda caso: caso["nombre"])
def test_la_lista_comun_con_el_telefono(caso: dict[str, Any]) -> None:
    """La misma lista la corre `frontend/src/observabilidad/limpieza.test.ts`."""
    evento = {"exception": {"values": [{"type": "Error", "value": armar(caso["mensaje"])}]}}
    valor = observabilidad.limpiar_evento(evento)["exception"]["values"][0]["value"]
    for fuera in caso["no_salen"]:
        assert armar(fuera) not in valor
    for dentro in caso["salen"]:
        assert armar(dentro) in valor


def test_un_formato_nuevo_de_la_api_entra_en_la_lista_comun() -> None:
    """Si la API aprende a quitar un valor de otro formato, esta prueba pide añadirlo a la lista
    con su caso, y entonces el teléfono también tiene que quitarlo."""
    patrones = [patron.pattern for patron in observabilidad._VALOR_EN_LA_LINEA]
    assert patrones == LISTA_COMUN["patrones_de_la_api"]
    assert observabilidad.LARGO_MAXIMO_MENSAJE == LISTA_COMUN["largo_maximo"]
    assert observabilidad.TACHADO == LISTA_COMUN["tachado"]


# ---------------------------------------------------------------------------------------------
# T-4.102, ronda de revisión: la API cumple la misma regla de comillas que el teléfono

# De una persona. «lupita» en minúscula y sola no se distingue de un argumento (dicho en el inventario).
DE_LA_PERSONA = ("Lupit", "Doña", "cacahuat", "alérgic", "Ñandú")
NOTA = "sin cacahuate, soy alérgica"
APODO = "Doña Lupita"


def lanzada(hacer: Any) -> BaseException:
    try:
        hacer()
    except BaseException as error:  # noqa: BLE001 — se quiere justo la que lance
        return error
    raise AssertionError("no lanzó nada")


def evento_de(error: BaseException) -> dict[str, Any]:
    """El evento como lo arma el SDK (cadena de causas incluida), ya pasado por `before_send`."""
    evento, pista = event_from_exception(error)
    return observabilidad.limpiar_evento(evento, pista)


def valores_de(error: BaseException) -> list[str]:
    return [v["value"] for v in evento_de(error)["exception"]["values"]]


def con_nota_del_codigo() -> None:
    error = RuntimeError("falló al guardar")
    error.add_note(f"la nota: {NOTA}, de {APODO}")
    raise error


class ConMensaje(Exception):
    """Como las de asyncpg o Anthropic: el SDK toma `.message` antes que `str()`."""

    def __init__(self, message: str) -> None:
        super().__init__("otra cosa")
        self.message = message


def lanzar(error: BaseException) -> None:
    raise error


def atributo(objeto: Any, nombre: str) -> Any:
    return getattr(objeto, nombre)


@pytest.mark.parametrize(
    "hacer",
    [
        pytest.param(lambda: {}[APODO], id="KeyError"),
        pytest.param(lambda: {}["Lupita"], id="KeyError de una palabra"),
        pytest.param(lambda: int(NOTA), id="int"),
        pytest.param(lambda: float(f"para 'ana' y {APODO}"), id="comillas dentro"),
        pytest.param(lambda: lanzar(ValueError(f"'{APODO}' is not a valid Estado")), id="enum"),
        pytest.param(lambda: lanzar(ValueError(f"nota «{NOTA}»")), id="«»"),
        pytest.param(lambda: lanzar(ValueError(f"nota “{NOTA}”")), id="tipográficas"),
        pytest.param(lambda: datetime.fromisoformat(NOTA), id="fecha"),
        pytest.param(lambda: ZoneInfo(APODO), id="zona"),
        pytest.param(lambda: APODO.encode("ascii"), id="codec"),
        pytest.param(lambda: atributo(None, "Lupita"), id="atributo leído de un dato"),
        pytest.param(lambda: lanzar(ValueError((APODO, NOTA))), id="tupla"),
        pytest.param(lambda: lanzar(ValueError({"alias": APODO})), id="dict"),
        pytest.param(lambda: lanzar(ValueError(f"x: <class '{APODO}'>")), id="class falsa"),
        pytest.param(lambda: lanzar(ValueError(f'x constraint "{APODO}"')), id="restricción falsa"),
        pytest.param(lambda: lanzar(ValueError(f"x column 'ana' y '{APODO}'")), id="columna falsa"),
        pytest.param(lambda: lanzar(ConMensaje(f"no existe '{APODO}'")), id=".message"),
        pytest.param(con_nota_del_codigo, id="add_note"),
        pytest.param(
            lambda: lanzar(RuntimeError(f"a\r{APODO}\u2028{NOTA}")), id="otro fin de línea"
        ),
    ],
)
def test_de_una_excepcion_de_verdad_no_sale_lo_que_alguien_escribio(hacer: Any) -> None:
    for valor in valores_de(lanzada(hacer)):
        assert not [dato for dato in DE_LA_PERSONA if dato in valor], valor


@pytest.mark.parametrize(
    ("mensaje", "queda"),
    [
        # La línea entera entre comillas sólo es un nombre nuestro en un `KeyError`.
        ("'lupita'", "<valor>"),
        # Y en minúscula, sin decir de qué es, tampoco pasa.
        ('no encontré a "lupita"', "no encontré a <valor>"),
        ("la nota de 'lupita'", "la nota de <valor>"),
    ],
)
def test_un_nombre_entre_comillas_sin_decir_que_es_no_pasa(mensaje: str, queda: str) -> None:
    assert valores_de(ValueError(mensaje)) == [queda]


def test_un_detail_largo_tampoco_sale_con_el_cliente_de_verdad(
    sentry: TransporteEnMemoria,
) -> None:
    """El cliente serializa **antes** de `before_send`: si algún día recorta los textos, el valor ya
    no sería el `.detail` que se busca en la cadena."""

    class DeLaBase(Exception):
        detail = f"Failing row contains ({APODO}, {'x' * 3000})."

    try:
        raise DeLaBase('new row violates check constraint "ck_prueba"')
    except DeLaBase:
        logging.getLogger("carta.prueba").exception("falló al guardar")
    [evento] = enviados(sentry)
    [excepcion] = evento["exception"]["values"]
    assert excepcion["value"] == 'new row violates check constraint "ck_prueba"'
    assert "Lupita" not in repr(evento["exception"])


def llamar(funcion: Any, *args: Any, **kwargs: Any) -> Any:
    return funcion(*args, **kwargs)


def pide_dos(a: int, b: int) -> None: ...


@pytest.mark.parametrize(
    "hacer",
    [
        pytest.param(lambda: atributo(None, "platillo"), id="None.x"),
        pytest.param(lambda: atributo(1, "nombre"), id="int.x"),
        pytest.param(lambda: atributo(dict, "nombre"), id="type.x"),
        pytest.param(lambda: atributo(json, "nombre"), id="module.x"),
        pytest.param(lambda: Decimal("x y"), id="clase"),
        pytest.param(lambda: range("a"), id="no es entero"),  # type: ignore[call-overload]
        pytest.param(lambda: setitem(1, 0, 0), id="no admite asignar"),  # type: ignore[call-overload]
        pytest.param(lambda: llamar(None), id="not callable"),
        pytest.param(lambda: getitem(None, 0), id="not subscriptable"),
        pytest.param(lambda: list(1), id="not iterable"),  # type: ignore[call-overload]
        pytest.param(lambda: 1 in 2, id="in"),  # type: ignore[operator]
        pytest.param(lambda: len(None), id="len"),  # type: ignore[arg-type]
        pytest.param(lambda: int(None), id="int(None)"),  # type: ignore[arg-type]
        pytest.param(lambda: hash([]), id="unhashable"),
        pytest.param(lambda: 1 + "a", id="operand"),  # type: ignore[operator]
        pytest.param(lambda: "a" + 1, id="concatenate"),  # type: ignore[operator]
        pytest.param(lambda: 1 < "a", id="comparar"),  # type: ignore[operator]
        pytest.param(lambda: llamar(pide_dos), id="faltan argumentos"),
        pytest.param(lambda: llamar(pide_dos, 1, 2, c=3), id="argumento de más"),
        pytest.param(lambda: llamar(pide_dos, 1, a=2), id="argumento repetido"),
        pytest.param(lambda: importlib.import_module("modulo_que_no_esta"), id="sin módulo"),
        pytest.param(lambda: exec("from os import nada"), id="sin nombre"),
        pytest.param(lambda: {}["nombre"], id="KeyError de un campo"),
        pytest.param(lambda: json.loads("{a"), id="JSON sin comillas"),
        pytest.param(lambda: json.loads("[1 2]"), id="JSON sin coma"),
        pytest.param(lambda: json.loads('{"a" 1}'), id="JSON sin dos puntos"),
        pytest.param(lambda: b"\xff".decode(), id="utf-8"),
        pytest.param(
            lambda: lanzar(RuntimeError("can't decode, it doesn't fit")), id="contracción"
        ),
        pytest.param(lambda: lanzar(ValueError("falta `codigo_mesa` o `llave`")), id="de app/"),
        pytest.param(lambda: lanzar(ValueError("prefijo de almacén sin `/` final")), id="barra"),
    ],
)
def test_lo_que_solo_nombra_codigo_se_queda_entero(hacer: Any) -> None:
    error = lanzada(hacer)
    assert valores_de(error)[-1] == str(error).split("\n")[0]


def test_de_un_error_de_negocio_no_sale_su_mensaje_aunque_venga_encadenado() -> None:
    """Se le redacta a la persona, con apodos sin comillas (`correcciones.py`)."""

    def falla_mientras_se_responde() -> None:
        try:
            raise ErrorCarta("CUENTA_YA_TOMADA", f"{APODO} ya paga la cuenta de Ñandú.", 409)
        except ErrorCarta:
            raise RuntimeError("falló el rollback") from None

    def tal_cual() -> None:
        try:
            raise ErrorCarta("CUENTA_YA_TOMADA", f"{APODO} ya paga la cuenta de Ñandú.", 409)
        except ErrorCarta as error:
            raise RuntimeError("falló el rollback") from error

    for hacer in (falla_mientras_se_responde, tal_cual):
        valores = valores_de(lanzada(hacer))
        assert not [v for v in valores if "Lupita" in v or "Ñandú" in v]
    assert valores_de(lanzada(tal_cual))[0] == "<valor>"


@pytest.mark.parametrize("plantilla", ["falló con %s", "falló con %r"])
def test_de_un_log_exception_no_sale_un_argumento_de_texto(
    sentry: TransporteEnMemoria, plantilla: str
) -> None:
    try:
        raise RuntimeError("no se pudo")
    except RuntimeError:
        logging.getLogger("carta.prueba").exception(plantilla, VALOR_DE_LA_PERSONA)
    [evento] = enviados(sentry)
    assert VALOR_DE_LA_PERSONA not in repr(evento)
    assert evento["logentry"] == {"message": plantilla, "params": ["<valor>"]}


def test_de_un_log_exception_salen_la_plantilla_los_ids_y_los_numeros(
    sentry: TransporteEnMemoria,
) -> None:
    restaurante = uuid.uuid4()
    try:
        raise RuntimeError("no se pudo")
    except RuntimeError:
        logging.getLogger("carta.prueba").exception(
            "restaurante %s (%s), mesa %d: %s", restaurante, str(restaurante), 7, APODO
        )
    [evento] = enviados(sentry)
    assert evento["logentry"]["message"] == "restaurante %s (%s), mesa %d: %s"
    primero, segundo, mesa, resto = evento["logentry"]["params"]
    assert str(restaurante) in primero and segundo == str(restaurante)
    assert (mesa, resto) == (7, "<valor>")
    assert "Lupita" not in repr(evento["logentry"])


def test_un_id_con_algo_pegado_no_es_un_id(sentry: TransporteEnMemoria) -> None:
    un_id = str(uuid.uuid4())
    try:
        raise RuntimeError("no se pudo")
    except RuntimeError:
        logging.getLogger("carta.prueba").exception(
            "%s %s %s", un_id, f"{un_id} Lupita", f"Lupita {un_id}"
        )
    [evento] = enviados(sentry)
    assert evento["logentry"]["params"] == [un_id, "<valor>", "<valor>"]


def test_de_unos_argumentos_con_nombre_no_sale_ninguno(sentry: TransporteEnMemoria) -> None:
    try:
        raise RuntimeError("no se pudo")
    except RuntimeError:
        logging.getLogger("carta.prueba").exception("cuentas: %s", {APODO: 1})
    [evento] = enviados(sentry)
    assert "params" not in evento["logentry"]
    assert "Lupita" not in repr(evento["logentry"])


def test_una_plantilla_ya_formateada_por_otro_pasa_por_la_misma_regla(
    sentry: TransporteEnMemoria,
) -> None:
    """Una librería que arma el texto ella (f-string) no tiene plantilla aparte."""
    try:
        raise RuntimeError("no se pudo")
    except RuntimeError:
        logging.getLogger("carta.prueba").exception(f"falló con '{APODO}'")
    [evento] = enviados(sentry)
    assert evento["logentry"] == {"message": "falló con <valor>"}
    assert "Lupita" not in repr(evento["logentry"])


def _literales_de_app() -> list[tuple[str, str]]:
    """Los textos fijos que `app/` lanza o registra con traza. Un `ErrorCarta` sale tachado entero, y
    los de `config.py` sólo salen dentro de un `ValidationError`, cuya primera línea es su cabecera. Un
    `Rechazo` (T-4.108) lo imprime `scripts/derechos.py` en la terminal de quien lo corre."""
    redactan_para_la_persona = {
        "ErrorCarta",
        "Rechazo",
        "campo_invalido",
        "_invalido",
        "_rango_invalido",
    }
    salida: list[tuple[str, str]] = []
    raiz = Path(__file__).parents[2] / "app"
    for archivo in sorted(raiz.rglob("*.py")):
        if archivo == raiz / "core" / "config.py":
            continue
        for nodo in ast.walk(ast.parse(archivo.read_text("utf-8"))):
            if isinstance(nodo, ast.Raise) and isinstance(nodo.exc, ast.Call):
                if ast.unparse(nodo.exc.func) in redactan_para_la_persona:
                    continue
                args = nodo.exc.args[:1]
            elif (
                isinstance(nodo, ast.Call)
                and isinstance(nodo.func, ast.Attribute)
                and ast.unparse(nodo.func.value) == "log"
                and (
                    nodo.func.attr == "exception"
                    or (
                        nodo.func.attr == "error"
                        and any(k.arg == "exc_info" for k in nodo.keywords)
                    )
                )
            ):
                args = nodo.args[:1]
            else:
                continue
            for arg in args:
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    salida.append((f"{archivo.relative_to(raiz)}:{arg.lineno}", arg.value))
    return salida


def test_ningun_mensaje_fijo_de_app_pierde_su_texto() -> None:
    literales = _literales_de_app()
    assert len(literales) > 40  # el recorrido encuentra los mensajes
    cambiados = {
        donde: observabilidad._limpiar_mensaje(texto)
        for donde, texto in literales
        if observabilidad._limpiar_mensaje(texto) != texto.split("\n")[0][:500]
    }
    assert cambiados == {}


@pytest.mark.parametrize(
    "trozo",
    [
        "'",
        "`a`",
        "` ",
        "<class 'a.",
        'constraint "a',
        "' object has no attribute ",
        "a.",
        "required positional arguments: 'a' and ",
        "argument $1",
        "invalid input syntax",
        "https://fcm.googleapis.com/",
        "A" * 22 + " ",
    ],
)
def test_un_texto_hostil_y_largo_no_tarda(trozo: str) -> None:
    for principio in ("", "'a' object is not callable ", "No module named '"):
        texto = principio + trozo * (2_000_000 // len(trozo))
        antes = time.perf_counter()
        observabilidad._limpiar_mensaje(texto)
        assert time.perf_counter() - antes < 0.5
