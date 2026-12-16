"""T-4.1 (revisión A1–A3): tope y plazo del cuerpo por ruta antes de leerlo.

- A1: una ruta JSON de `/admin` no lee más de 64 KiB: con `Content-Length` mayor, 413 sin leer
  ni un trozo (también sin token: antes la API leía y analizaba 20 MB de JSON antes del 401); en
  *chunked*, 413 al pasarlo; exactamente el tope no es 413.
- A2: con `Content-Length: 100` y 2 bytes, 408 en ≤ 15 s (socket real contra uvicorn).
- A3: las subidas conservan su 413 con su mensaje y su `max_bytes` (el tope de aquí queda por
  encima del de la ruta).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
from collections.abc import AsyncIterator

import pytest
import uvicorn
from httpx import AsyncClient
from pydantic import SecretStr

from app.api import topes
from app.api.admin import importaciones as admin_importaciones
from app.core.config import settings
from app.db.models import Restaurante
from app.main import app
from tests.integration.test_cuerpo_comensal import _crudo
from tests.integration.test_fotos import Cuerpo
from tests.unit.test_importacion import LLAVE_DE_PRUEBA

A = "/api/v1/admin"
JSON = {"content-type": "application/json"}
KIB = 1024


def test_los_topes_quedan_por_encima_de_los_de_cada_ruta() -> None:
    assert topes.TOPE_JSON_ADMIN == 64 * KIB
    assert topes.TOPE_ADMIN.plazo == 10.0
    assert topes.TOPE_IMPORTAR.maximo > admin_importaciones.LIMITES.max_cuerpo
    assert topes.TOPE_CONFIRMAR.maximo > admin_importaciones.MAX_CUERPO_CONFIRMAR
    assert topes.TOPE_GLOBAL.maximo > max(
        topes.TOPE_FOTO.maximo, topes.TOPE_IMPORTAR.maximo, topes.TOPE_CONFIRMAR.maximo
    )
    assert topes.tope_de("POST", f"{A}/restaurantes") == topes.TOPE_ADMIN
    assert topes.tope_de("POST", f"{A}/restaurantes/r/importaciones") == topes.TOPE_IMPORTAR
    assert topes.tope_de("GET", f"{A}/restaurantes/r/importaciones") == topes.TOPE_ADMIN
    assert topes.tope_de("POST", f"{A}/platillos/p/foto") == topes.TOPE_FOTO
    assert topes.tope_de("POST", "/api/v1/p/eventos") == topes.TOPE_GLOBAL


async def test_sin_token_y_cuerpo_grande_413_sin_leer_ni_un_trozo() -> None:
    cuerpo = Cuerpo([b"[" + b"{}," * (300 * KIB)] * 3)
    estado, respuesta = await _crudo(
        "POST", f"{A}/restaurantes", {**JSON, "content-length": str(1024 * KIB)}, cuerpo
    )
    assert estado == 413
    assert respuesta["error"]["codigo"] == "ARCHIVO_EXCEDE_LIMITE"
    assert respuesta["error"]["detalles"] == {"max_bytes": 64 * KIB}
    assert cuerpo.pedidos == 0


async def test_sin_token_en_chunked_413_al_pasar_el_tope() -> None:
    cuerpo = Cuerpo([b"x" * (16 * KIB)] * 64)  # 1 MB en trozos de 16 KiB
    estado, respuesta = await _crudo("POST", f"{A}/restaurantes", JSON, cuerpo)
    assert estado == 413
    assert respuesta["error"]["codigo"] == "ARCHIVO_EXCEDE_LIMITE"
    assert cuerpo.pedidos <= 5  # 64 KiB son 4 trozos; el 5.º lo pasa


@pytest.mark.parametrize("por_longitud", [True, False], ids=["content-length", "chunked"])
async def test_exactamente_el_tope_no_es_413(por_longitud: bool) -> None:
    trozo = b"x" * (16 * KIB)
    cabeceras = {**JSON, "content-length": str(64 * KIB)} if por_longitud else JSON
    estado, respuesta = await _crudo("POST", f"{A}/restaurantes", cabeceras, Cuerpo([trozo] * 4))
    assert estado != 413, respuesta
    assert estado in (400, 401, 422), respuesta


async def test_una_ruta_json_de_admin_con_65_kib_es_413(
    cliente: AsyncClient, cabecera_operador: dict[str, str], restaurante: Restaurante
) -> None:
    cuerpo = json.dumps({"nombre": "x" * (65 * KIB)}).encode()
    respuesta = await cliente.patch(
        f"{A}/restaurantes/{restaurante.id}",
        content=cuerpo,
        headers={**cabecera_operador, **JSON},
    )
    assert respuesta.status_code == 413
    assert respuesta.json()["error"]["detalles"] == {"max_bytes": 64 * KIB}


async def test_la_importacion_conserva_su_413_y_su_mensaje(
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    cliente: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A3: 21 MB a la importación dan el 413 de la ruta («Tu carta pasa de 20 MB…»)."""
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", SecretStr(LLAVE_DE_PRUEBA))
    cuerpo = Cuerpo([b"x" * KIB])
    estado, respuesta = await _crudo(
        "POST",
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        {
            **cabecera_operador,
            "content-type": "multipart/form-data; boundary=limite",
            "content-length": str(21 * 1024 * KIB),
        },
        cuerpo,
    )
    assert estado == 413
    assert respuesta["error"]["mensaje"] == admin_importaciones.LIMITES.mensaje_tamano
    assert respuesta["error"]["detalles"] == {"max_bytes": admin_importaciones.LIMITES.max_archivo}
    assert cuerpo.pedidos == 0


# ---------------------------------------------------------------------------
# A2: plazo con un socket real
# ---------------------------------------------------------------------------


@pytest.fixture
async def puerto() -> AsyncIterator[int]:
    """uvicorn en este proceso, sin lifespan: el plazo corre antes de tocar la base."""
    config = uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning", lifespan="off")
    servidor = uvicorn.Server(config)
    tarea = asyncio.create_task(servidor.serve())
    while not servidor.started:
        await asyncio.sleep(0.01)
    yield servidor.servers[0].sockets[0].getsockname()[1]
    servidor.should_exit = True
    with contextlib.suppress(asyncio.CancelledError):
        await tarea


async def test_cuerpo_que_no_llega_es_408(puerto: int) -> None:
    lector, escritor = await asyncio.open_connection("127.0.0.1", puerto)
    escritor.write(
        b"POST /api/v1/admin/restaurantes HTTP/1.1\r\nHost: pruebas\r\n"
        b"Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{}"
    )
    await escritor.drain()
    inicio = time.monotonic()
    linea = await asyncio.wait_for(lector.readline(), timeout=15)
    transcurrido = time.monotonic() - inicio
    escritor.close()
    assert b" 408 " in linea, linea
    assert transcurrido <= 15
    cabeceras = await asyncio.wait_for(lector.readuntil(b"\r\n\r\n"), timeout=5)
    assert b"no-store" in cabeceras.lower()
