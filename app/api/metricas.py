"""`GET /metrics` y la prueba de error de Sentry (T-4.2), fuera de `/api/v1` y del contrato.

**Quién lo lee y cómo se protege.** Las cifras de uso de un servicio no son públicas: `/metrics`
exige `Authorization: Bearer <METRICAS_TOKEN>` (un secreto de 32 a 256 caracteres que pone
Calvin como variable sellada; `app.core.config`). **Sin `METRICAS_TOKEN` en el entorno, o con un
token que no casa, la ruta no existe**: el mismo 404 que cualquier ruta inventada, sin pista de
que haya algo (la comparación es de tiempo constante). No lleva ningún dato de ningún comensal:
sólo plantillas de ruta, estados y latencias. No va en `/openapi.json` (no es API de producto), así
que ni el contrato ni las pruebas de aislamiento la recorren; la cubre `tests/integration/test_metricas.py`.

**Por worker.** Cada worker cuenta lo suyo (`app.core.metricas`): la respuesta dice su `worker`.

**Una sola ruta.** Cualquier otro método o variante (`POST /metrics`, `HEAD /metrics`, `GET /metrics/`,
`GET /metrics/prueba-de-error`) responde el mismo 404 que una ruta inventada: ni 405 con `Allow` ni
307 delatan que haya algo.

**La prueba de error.** `POST /metrics/prueba-de-error` (mismo token) lanza una excepción sin
atrapar: la respuesta es el 500 de siempre y el evento llega a Sentry con su `request_id`. Es la
forma de «forzar un error en staging y verlo en Sentry» (guía de despliegue) sin una ruta que
cualquiera pueda llamar.
"""

from __future__ import annotations

import hmac
import logging
from typing import Annotated

from fastapi import APIRouter, Header, Request
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

from app.core.config import settings
from app.core.metricas import metricas

log = logging.getLogger("carta.metricas")

router = APIRouter(include_in_schema=False)

ESQUEMA = "bearer "
TODOS_LOS_METODOS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
# Las dos únicas combinaciones de método y ruta que existen (con token). Todo lo demás, también
# `HEAD /metrics`, `GET /metrics/prueba-de-error` o `GET /metrics/`, es el 404 de una ruta
# inventada: sin un 405 con `Allow` ni un 307 que delaten que hay algo.
EXISTEN = {("GET", "/metrics"), ("POST", "/metrics/prueba-de-error")}


def _no_existe() -> HTTPException:
    return HTTPException(status_code=404)


def _exigir_token(autorizacion: str | None) -> None:
    """404 (no 401 ni 403) si no hay token configurado o no casa: la ruta no existe."""
    esperado = settings.METRICAS_TOKEN
    if esperado is None or not autorizacion or autorizacion[: len(ESQUEMA)].lower() != ESQUEMA:
        raise _no_existe()
    recibido = autorizacion[len(ESQUEMA) :].strip().encode()
    if not hmac.compare_digest(recibido, esperado.get_secret_value().encode()):
        raise _no_existe()


async def atender(
    request: Request, authorization: Annotated[str | None, Header()] = None
) -> JSONResponse:
    """Una sola función para todos los métodos y las dos rutas (con y sin barra final)."""
    ruta = request.url.path
    existe = (request.method, ruta) in EXISTEN
    _exigir_token(authorization)  # siempre: el tiempo no dice si la combinación existe
    if not existe:
        raise _no_existe()
    if ruta == "/metrics":
        return JSONResponse(metricas.instantanea(), headers={"Cache-Control": "no-store"})
    log.warning("prueba de error de Sentry pedida con el token de métricas")
    raise RuntimeError("Prueba de error de Carta (T-4.2): no es una falla real.")


for _ruta in ("/metrics", "/metrics/", "/metrics/prueba-de-error", "/metrics/prueba-de-error/"):
    router.add_api_route(_ruta, atender, methods=TODOS_LOS_METODOS, include_in_schema=False)
