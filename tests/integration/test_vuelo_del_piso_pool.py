"""T-4.30, ronda 1 de revisión (punto 1): la lectura compartida de la foto del piso no agota el
pool. Con el código de la primera versión, quien iba a leer se anunciaba en `comanda._vuelo`
**antes** de tener conexión: el canal (`lector_de_restaurante`, una sesión sin conexión) quedaba
como líder en la cola del pool y las peticiones que ya tenían la suya (`aparato_autorizado`,
`personal_actual`) lo esperaban sin soltarla. Nadie avanzaba hasta el plazo del pool.

Aquí, con un motor de una sola conexión (1 + 0), la petición tiene la única conexión y el canal
ninguna: la petición tiene que leer sin esperar al canal, y el canal, al salir de la cola, toma
la foto de la memoria.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator

import pytest
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.services import avisos
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from tests.comanda_pruebas import mesa_confirmada
from tests.conftest import AJUSTES_DE_SESION_PG

PLAZO_DEL_POOL_S = 3.0  # el de la aplicación es 5 s (`app.db.database.POOL_TIMEOUT_SEGUNDOS`)


@pytest.fixture
async def motor_de_una_conexion(esquema_migrado: str) -> AsyncIterator[AsyncEngine]:
    motor = create_async_engine(
        esquema_migrado,
        pool_size=1,
        max_overflow=0,
        pool_timeout=PLAZO_DEL_POOL_S,
        connect_args={"server_settings": AJUSTES_DE_SESION_PG},
    )
    try:
        yield motor
    finally:
        await motor.dispose()


@pytest.fixture
def memoria_sana() -> Iterator[None]:
    """La memoria del piso con la vida de la escucha sana: sólo así se comparte una lectura."""
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    servicio_comanda._vuelo.en_curso.clear()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()
    servicio_comanda._vuelo.en_curso.clear()


async def test_quien_ya_tiene_conexion_no_espera_al_canal_que_hace_cola_en_el_pool(
    motor_pruebas: AsyncEngine,
    motor_de_una_conexion: AsyncEngine,
    memoria_sana: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lecturas = 0
    leer_foto = servicio_comanda.leer_foto

    async def contar(sesion: AsyncSession, rid: object) -> servicio_comanda.FotoRestaurante:
        nonlocal lecturas
        lecturas += 1
        return await leer_foto(sesion, rid)  # type: ignore[arg-type]

    monkeypatch.setattr(servicio_comanda, "leer_foto", contar)
    fabrica = async_sessionmaker(motor_de_una_conexion, expire_on_commit=False)
    lector = servicio_comanda.lector_de_restaurante(fabrica)
    async with mesa_confirmada(motor_pruebas) as real:
        async with fabrica() as peticion:
            await peticion.connection()  # la única conexión, como tras `aparato_autorizado`
            canal = asyncio.create_task(lector(real.restaurante_id))
            # El canal llega primero y queda en la cola del pool (o, con el código de antes,
            # anunciado en `_vuelo`).
            for _ in range(50):
                if real.restaurante_id in servicio_comanda._vuelo.en_curso:
                    break
                await asyncio.sleep(0.01)
            foto = await asyncio.wait_for(
                servicio_comanda.foto_del_piso(peticion, real.restaurante_id), timeout=1.5
            )
            assert foto.restaurante_id == real.restaurante_id
        # La petición soltó su conexión: el canal sale de la cola y toma la foto de la memoria.
        del_canal = await asyncio.wait_for(canal, timeout=PLAZO_DEL_POOL_S)
        assert del_canal is foto
        assert lecturas == 1
