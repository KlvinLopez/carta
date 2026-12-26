"""`app.core.errores.manejar_base` (T-4.4) atiende todo `DBAPIError` que llega a la ruta: el plazo
de un candado (55P03) y el de una sentencia (57014) son 503 `SERVICIO_OCUPADO`, la conexión perdida es 503
`BASE_NO_DISPONIBLE` (T-4.94) y **cualquier otro** es un 500 `ERROR_INTERNO` con la envoltura única. Como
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

    @app.get("/con-la-base")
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


def test_el_plazo_de_un_candado_es_503_y_no_es_un_evento(
    sentry: TransporteEnMemoria,  # noqa: F811
) -> None:
    respuesta = _app("55P03").get("/con-la-base")
    assert respuesta.status_code == 503
    assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "2"
    assert enviados(sentry) == []
