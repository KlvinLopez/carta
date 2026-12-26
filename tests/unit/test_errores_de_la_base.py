"""`app.core.errores.manejar_base` (T-4.4) atiende todo `DBAPIError` que llega a la ruta: el plazo
de un candado (55P03) y el de una sentencia (57014) son 503 `SERVICIO_OCUPADO`, la conexión perdida es
`BASE_NO_DISPONIBLE` (T-4.94; 503 en una lectura y 500 en una escritura) y **cualquier otro** es un 500 `ERROR_INTERNO` con la envoltura única. Como
ya no suben a `ServerErrorMiddleware` se comprueba aquí que siguen siendo **un** evento de Sentry, menos la
espera de un candado (revisión de la maestra, M6). El SDK corre de verdad con el transporte en memoria de
`tests/unit/test_observabilidad.py`.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import DBAPIError

from app.core.errores import registrar_manejadores
from app.core.peticion import MiddlewareRequestId
from tests.unit.test_observabilidad import TransporteEnMemoria, enviados
from tests.unit.test_observabilidad import sentry as sentry  # noqa: F401 — el fixture


class _ErrorDelDriver(Exception):
    def __init__(self, sqlstate: str | None) -> None:
        super().__init__("fallo del driver")
        self.sqlstate = sqlstate


def _app(sqlstate: str | None) -> TestClient:
    app = FastAPI()
    registrar_manejadores(app)

    @app.api_route(
        "/con-la-base",
        methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
        include_in_schema=False,
    )
    async def con_la_base() -> dict[str, Any]:
        raise DBAPIError("SELECT 1", None, _ErrorDelDriver(sqlstate))

    app.add_middleware(MiddlewareRequestId)
    return TestClient(app, raise_server_exceptions=False)


@pytest.mark.parametrize(
    ("sqlstate", "http", "codigo"),
    [
        (None, 500, "ERROR_INTERNO"),
        ("42P01", 500, "ERROR_INTERNO"),
        # Se perdió la conexión, la base se apaga, cortó una transacción callada o no caben más.
        ("08006", 503, "BASE_NO_DISPONIBLE"),
        ("57P01", 503, "BASE_NO_DISPONIBLE"),
        ("25P03", 503, "BASE_NO_DISPONIBLE"),
        ("53300", 503, "BASE_NO_DISPONIBLE"),
        ("57014", 503, "SERVICIO_OCUPADO"),
    ],
)
def test_un_error_de_la_base_que_no_es_un_candado_es_un_evento(
    sentry: TransporteEnMemoria,  # noqa: F811
    sqlstate: str | None,
    http: int,
    codigo: str,
) -> None:
    respuesta = _app(sqlstate).get("/con-la-base")
    assert respuesta.status_code == http
    error = respuesta.json()["error"]
    assert error["codigo"] == codigo
    assert respuesta.headers.get("retry-after") == ("2" if http == 503 else None)
    assert error["request_id"] == respuesta.headers["X-Request-ID"]
    assert respuesta.headers["cache-control"] == "no-store"
    [evento] = enviados(sentry)
    assert evento["exception"]["values"][-1]["type"] == "DBAPIError"
    assert evento["tags"]["request_id"] == respuesta.headers["X-Request-ID"]


@pytest.mark.ac("AC-40.5")
@pytest.mark.parametrize("metodo", ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])
def test_sin_la_base_solo_una_lectura_invita_a_repetirla(metodo: str) -> None:
    """De una escritura no se sabe si se hizo. El panel lee todo 503 como «no se aplicó nada»
    (`frontend/src/admin/gestion/mensajes.ts`), también una pestaña abierta con el JavaScript de antes."""
    respuesta = _app("08006").request(metodo, "/con-la-base")
    lectura = metodo in ("GET", "HEAD")
    assert respuesta.status_code == (503 if lectura else 500)
    assert respuesta.headers.get("retry-after") == ("2" if lectura else None)


@pytest.mark.parametrize(("metodo", "http"), [("GET", 503), ("POST", 500)])
def test_el_registro_dice_que_faltaba_la_base_y_que_se_contesto(
    caplog: pytest.LogCaptureFixture, metodo: str, http: int
) -> None:
    respuesta = _app("08006").request(metodo, "/con-la-base")
    [linea] = [r for r in caplog.records if r.getMessage().startswith("sin conexión con la base")]
    dice = (linea.__dict__["codigo"], linea.__dict__["http"], linea.__dict__["request_id"])
    assert dice == ("BASE_NO_DISPONIBLE", http, respuesta.headers["X-Request-ID"])


def test_el_plazo_de_un_candado_es_503_y_no_es_un_evento(
    sentry: TransporteEnMemoria,  # noqa: F811
) -> None:
    respuesta = _app("55P03").get("/con-la-base")
    assert respuesta.status_code == 503
    assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "2"
    assert enviados(sentry) == []
