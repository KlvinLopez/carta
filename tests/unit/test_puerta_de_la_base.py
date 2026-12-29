"""T-4.94: tras un silencio de la base, quién abre una conexión y quién espera (`Puerta`).

Abrir una es aquí una espera que cada prueba termina cuando quiere: importa el orden, no la velocidad de
la máquina. Con la base parada de verdad: `tests/integration/test_conexion_muerta.py`.
"""

from __future__ import annotations

import asyncio
import socket
from typing import Any

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.core.errores import se_perdio_la_base
from app.db.conexion import Puerta
from app.db.database import crear_motor


class _Puerta(Puerta):
    def __init__(self) -> None:
        super().__init__()
        self.abren: list[asyncio.Future[Any]] = []

    async def _abrir(self, *_: Any, **__: Any) -> Any:
        self.abren.append(asyncio.get_running_loop().create_future())
        return await self.abren[-1]


async def _llegan(puerta: Puerta, cuantos: int) -> list[asyncio.Task[Any]]:
    tareas = [asyncio.create_task(puerta.conectar()) for _ in range(cuantos)]
    await _unas_vueltas()
    return tareas


async def _unas_vueltas() -> None:
    for _ in range(10):
        await asyncio.sleep(0)


@pytest.fixture
async def puerta() -> _Puerta:
    puerta = _Puerta()
    puerta.callo()
    return puerta


async def test_quien_se_cansa_de_esperar_no_arrastra_a_los_demas(puerta: _Puerta) -> None:
    """`/ready` se va a los 3 s, y conectar puede tardar 5."""
    prueba, se_va, espera = await _llegan(puerta, 3)
    assert len(puerta.abren) == 1
    se_va.cancel()
    await _unas_vueltas()
    assert se_va.cancelled() and not espera.done()
    puerta.abren[0].set_result("la de quien probaba")
    await _unas_vueltas()
    puerta.abren[1].set_result("la de quien esperaba")
    assert await asyncio.gather(prueba, espera) == ["la de quien probaba", "la de quien esperaba"]


async def test_si_quien_prueba_se_va_prueba_uno_y_no_todos(puerta: _Puerta) -> None:
    prueba, *esperan = await _llegan(puerta, 6)
    prueba.cancel()
    await _unas_vueltas()
    assert len(puerta.abren) == 2
    for tarea in esperan:
        tarea.cancel()
    await asyncio.gather(*esperan, return_exceptions=True)


@pytest.mark.parametrize("rechaza", [False, True], ids=["conecta", "dice-que-no"])
async def test_cuando_la_base_contesta_cada_quien_abre_la_suya(
    puerta: _Puerta, rechaza: bool
) -> None:
    [prueba] = await _llegan(puerta, 1)
    if rechaza:
        puerta.abren[0].set_exception(asyncpg.TooManyConnectionsError("no caben más"))
        with pytest.raises(asyncpg.TooManyConnectionsError):
            await prueba
    else:
        puerta.abren[0].set_result("una")
        assert await prueba == "una"
    cuatro = await _llegan(puerta, 4)
    assert len(puerta.abren) == 1 + 4
    for abre in puerta.abren[1:]:
        abre.set_result("otra")
    assert await asyncio.gather(*cuatro) == ["otra"] * 4


async def test_un_puerto_en_el_que_no_hay_nadie_es_una_base_que_no_esta() -> None:
    """Sin traducir, `ConnectionRefusedError` no pasa por `manejar_base`: 500 sin decir qué pasó."""
    with socket.socket() as reservado:  # se queda con el puerto sin escuchar: nadie más lo toma
        reservado.bind(("127.0.0.1", 0))
        puerto = reservado.getsockname()[1]
        motor = crear_motor(f"postgresql+asyncpg://nadie@127.0.0.1:{puerto}/nada", pool=1, de_mas=0)
        with pytest.raises(DBAPIError) as error:
            async with motor.connect() as conexion:
                await conexion.execute(text("SELECT 1"))
    assert se_perdio_la_base(error.value)
