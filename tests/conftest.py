"""Fixtures compartidas: base PostgreSQL real migrada, transacción por prueba y cliente HTTP.

Cómo se apunta la aplicación a la base de pruebas
-------------------------------------------------
`app.db.database` crea el motor con `settings.DATABASE_URL` **al importarse**. Este archivo se
importa antes que cualquier módulo de pruebas, así que aquí, antes de tocar `app.db` o
`app.main`, se fija `DATABASE_URL` (variable de entorno y `settings`) a la URL de pruebas que
devuelve `tests.bd_pruebas.url_de_pruebas()` (`TEST_DATABASE_URL`, o `carta_test` junto a
`DATABASE_URL` local). Así todo lo que la aplicación conecte en una prueba —aunque esquive la
dependencia `get_db_session`— cae en la base de pruebas, nunca en la de desarrollo.
`uv run pytest` sin variables funciona: el valor por defecto de `Settings` apunta a
`carta_db` local y de ahí se deriva `carta_test`.

Transacción por prueba
----------------------
Un solo motor (`motor_pruebas`) y un solo bucle de eventos para toda la sesión de pruebas
(`asyncio_default_fixture_loop_scope = "session"` y `asyncio_default_test_loop_scope =
"session"` en `pyproject.toml`): una conexión asyncpg sólo sirve en el bucle donde nació. Cada
prueba toma una conexión, abre una transacción y la revierte al terminar. `sesion` es una
`AsyncSession` sobre esa conexión con `join_transaction_mode="create_savepoint"`: sus
`commit()` sólo liberan un *savepoint* y sus `rollback()` vuelven al último, así que lo que
las fábricas ya confirmaron sobrevive a un `rollback()` del código bajo prueba. `cliente`
sustituye `get_db_session` por **una sesión nueva por petición** sobre la misma conexión
(como en producción: una petición que revienta no contamina a la siguiente); lo que crean las
fábricas lo ve la petición y nada sobrevive a la prueba.

Esquema
-------
Lo crea la CLI de Alembic, como en el despliegue; nunca los modelos (regla dura 3). La base
compartida sólo recibe `upgrade head` (idempotente y serializado por un candado en
`migrations/env.py`); las pruebas que destruyen el esquema usan `bd_pruebas.base_desechable`.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient, Request
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.core.config import settings
from tests.bd_pruebas import alembic, url_de_pruebas
from tests.sitios_pruebas import BASE_DEL_CLIENTE, SITIO_CARTA, SITIO_PANEL, por_su_direccion

URL_PRUEBAS = url_de_pruebas()
os.environ["DATABASE_URL"] = URL_PRUEBAS
settings.DATABASE_URL = URL_PRUEBAS
# Las dos direcciones (T-4.39): `create_app` las lee al crearse.
settings.DOMINIO = SITIO_CARTA
settings.DOMINIO_PANEL = SITIO_PANEL

# Sólo después de fijar la URL: importar cualquier `app.db.*` crea el motor global de la
# aplicación, que así nace ya sobre la base de pruebas.
from app.api.admin import limites as limites_admin  # noqa: E402
from app.api.operacion import limites as limites_op  # noqa: E402
from app.api.publico import limites  # noqa: E402
from app.core.firebase import obtener_verificador  # noqa: E402
from app.db.database import close_db, get_db_session  # noqa: E402
from app.db.models import (  # noqa: E402
    CategoriaMenu,
    Mesa,
    OperadorRestaurante,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    Usuario,
)
from app.main import app  # noqa: E402
from app.services import analitica, avisos, orden, tope_entradas  # noqa: E402
from app.services.assets import AlmacenLocal, obtener_almacen  # noqa: E402
from tests import fabricas  # noqa: E402
from tests.aparato_pruebas import aparatos_de_prueba, poner_aparato  # noqa: E402
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de  # noqa: E402
from tests.llave_pruebas import (  # noqa: E402
    borrar_duenos_creados,
    llaves_de_prueba,
    poner_llave,
)

# Una segunda conexión que choque con una fila sin confirmar de la prueba no debe esperar
# hasta el final de la transacción (cuelgue sin diagnóstico): mejor un error pronto.
URL_FOTOS_PRUEBAS = "https://img.pruebas.carta"

AJUSTES_DE_SESION_PG = {"lock_timeout": "5s", "statement_timeout": "30s"}

# ---------------------------------------------------------------------------
# Base de pruebas y migración
# ---------------------------------------------------------------------------


@pytest.fixture(scope="session")
def url_bd() -> str:
    return URL_PRUEBAS


@pytest.fixture(scope="session")
def esquema_migrado(url_bd: str) -> str:
    """Base de pruebas en `head`. Idempotente; si falla, termina la sesión de pruebas entera
    en lugar de repetir el mismo error en cada prueba que dependa de la base."""
    alembic("upgrade", "head", url=url_bd, fatal=True)
    return url_bd


@pytest.fixture(scope="session")
async def motor_pruebas(esquema_migrado: str) -> AsyncIterator[AsyncEngine]:
    """Motor de la sesión de pruebas. `NullPool`: cada prueba abre y cierra su conexión."""
    motor = create_async_engine(
        esquema_migrado,
        poolclass=NullPool,
        connect_args={"server_settings": AJUSTES_DE_SESION_PG},
    )
    try:
        yield motor
    finally:
        await motor.dispose()
        # El motor global de la aplicación (mismo bucle) se cierra con la sesión de pruebas.
        await close_db()


# ---------------------------------------------------------------------------
# Transacción por prueba
# ---------------------------------------------------------------------------


@pytest.fixture
async def conexion_pruebas(motor_pruebas: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    """Conexión con una transacción exterior que siempre se revierte."""
    async with motor_pruebas.connect() as conexion:
        transaccion = await conexion.begin()
        try:
            yield conexion
        finally:
            await transaccion.rollback()


@pytest.fixture
def fabrica_sesion(conexion_pruebas: AsyncConnection) -> async_sessionmaker[AsyncSession]:
    """Sesiones sobre la transacción de la prueba; `commit()` y `rollback()` son *savepoints*."""
    return async_sessionmaker(
        bind=conexion_pruebas,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )


@pytest.fixture
async def sesion(fabrica_sesion: async_sessionmaker[AsyncSession]) -> AsyncIterator[AsyncSession]:
    """La sesión de la prueba: para las fábricas y para mirar lo que hizo el código."""
    async with fabrica_sesion() as sesion:
        yield sesion


@pytest.fixture
def almacen(tmp_path: Path) -> AlmacenLocal:
    """Almacén de fotos de la prueba (T-1.4): una carpeta temporal, nunca `./datos`.
    `cliente` lo instala; mira lo subido en `almacen.raiz / "publico" | "privado"`."""
    return AlmacenLocal(tmp_path / "almacen", URL_FOTOS_PRUEBAS)


@pytest.fixture(autouse=True)
def limites_en_cero() -> Iterator[None]:
    """Los límites de tasa del comensal (T-2.3) cuentan en memoria del proceso: cada prueba
    empieza y termina con las cuentas en cero (si no, la suite entera agota el cubo de
    127.0.0.1), también las que arman su propia app. Igual el tope de entradas por red
    (T-4.13) y la ventana de un `dish_view` por minuto de la analítica (T-4.28)."""
    limites.vaciar()
    limites_op.vaciar()
    limites_admin.vaciar()
    tope_entradas.vaciar()
    llaves_de_prueba.vaciar()
    analitica.vistas_recientes.vaciar()
    yield
    limites.vaciar()
    limites_op.vaciar()
    limites_admin.vaciar()
    tope_entradas.vaciar()
    analitica.vistas_recientes.vaciar()


@pytest.fixture(autouse=True)
def memoria_del_piso_sin_vida() -> Iterator[None]:
    """La memoria del piso (T-4.4, `avisos.memoria_piso`) sin vida: las pruebas que cambian la
    base directo (fábricas, servicios, SQL) y después leen `GET /op/mesas` ven siempre lo de la
    base, como antes de T-4.4. Las pruebas de la memoria le dan vida
    (`tests/integration/test_ajustes_de_carga.py`)."""
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()


# Más que cualquier parada vista de la base de la CI (3.4 s el 30 de diciembre de 2026) y menos que
# `carreras_pruebas.PLAZO`: un cuelgue de verdad sale con el error de la base y no como «se agotó».
PLAZO_DEL_COMENSAL_EN_PRUEBAS_MS = 12_000


@pytest.fixture(autouse=True)
def plazo_del_comensal_holgado() -> Iterator[None]:
    """El plazo de candado del comensal (T-4.4, 3 s en el producto) no decide una carrera: si la
    base se para más que eso, la escritura que espera se rinde, que es lo correcto en la mesa, y
    una prueba de quién gana salía en rojo sin que nadie se hubiera equivocado. Las que prueban el
    plazo ponen el suyo; `test_el_plazo_del_candado_del_comensal_es_el_medido` lee el del producto,
    y las que levantan uvicorn aparte corren con él."""
    del_producto = orden.PLAZO_CANDADO_COMENSAL_MS
    orden.PLAZO_CANDADO_COMENSAL_MS = PLAZO_DEL_COMENSAL_EN_PRUEBAS_MS
    yield
    orden.PLAZO_CANDADO_COMENSAL_MS = del_producto


@pytest.fixture(autouse=True)
async def duenos_de_llave_fuera() -> AsyncIterator[None]:
    """T-4.22: los dueños de pruebas que dan la llave (`tests/llave_pruebas.py`) no dejan
    usuarios confirmados al final de una carrera con conexiones reales."""
    yield
    await borrar_duenos_creados()


@pytest.fixture
def vistas_espaciadas(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cada `dish_view` llega un minuto y un segundo después del anterior en el reloj de la
    ventana de la analítica (T-4.28, `analitica.vistas_recientes`): para las pruebas que suman
    aperturas repetidas del mismo platillo (como las haría un comensal a lo largo de la comida) y
    no prueban la ventana. Las que la prueban usan su propio reloj."""
    marca = [0.0]

    def reloj() -> float:
        marca[0] += analitica.VENTANA_VISTA_S + 1
        return marca[0]

    monkeypatch.setattr(analitica.vistas_recientes, "reloj", reloj)


@pytest.fixture
def sin_tope_de_entradas(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sube el tope de personas nuevas por red y mesa (T-4.13) a su cota: para las pruebas que
    llenan una mesa desde la misma IP y prueban otra cosa (mesa llena, límites de tasa, filas
    por sesión). El tope tiene las suyas en `tests/integration/test_tope_entradas.py`."""
    monkeypatch.setattr(settings, "TOPE_ENTRADAS_POR_RED", 50)


@pytest.fixture
async def cliente(
    fabrica_sesion: async_sessionmaker[AsyncSession], sesion: AsyncSession, almacen: AlmacenLocal
) -> AsyncIterator[AsyncClient]:
    """Cliente httpx sobre la aplicación real. Cada petición recibe su propia sesión sobre la
    transacción de la prueba: una petición que falla en la base no contamina a la siguiente,
    y comparte con `sesion` todo lo que las fábricas crearon. Las fotos van a `almacen`. Cada
    petición va a la dirección de su ruta (`tests/sitios_pruebas.py`, T-4.39)."""

    async def sesion_por_peticion() -> AsyncIterator[AsyncSession]:
        async with fabrica_sesion() as sesion_peticion:
            yield sesion_peticion

    app.dependency_overrides[get_db_session] = sesion_por_peticion
    # El token del operador lo verifica `VerificadorDePrueba` (`tests/auth_pruebas.py`):
    # `cabecera_operador` o `cabecera_de(uid)` dan la cabecera `Authorization`.
    app.dependency_overrides[obtener_verificador] = lambda: VERIFICADOR_DE_PRUEBA
    app.dependency_overrides[obtener_almacen] = lambda: almacen
    transporte = ASGITransport(app=app, raise_app_exceptions=False)
    aparatos_de_prueba.valores.clear()

    async def con_aparato(request: Request) -> None:
        # T-3.27: toda petición a `/op` lleva la cookie de un aparato autorizado de su
        # restaurante salvo que la prueba diga otra cosa (`tests/aparato_pruebas.py`).
        await poner_aparato(request, sesion)
        # T-4.22: `POST /p/sesion/entrar` con el código de la mesa entra con la llave del dueño
        # de pruebas de esa mesa salvo que la prueba diga otra cosa (`tests/llave_pruebas.py`).
        await poner_llave(request, sesion)

    try:
        async with AsyncClient(
            transport=transporte,
            base_url=BASE_DEL_CLIENTE,
            event_hooks={"request": [por_su_direccion, con_aparato]},
        ) as c:
            yield c
    finally:
        app.dependency_overrides.pop(get_db_session, None)
        app.dependency_overrides.pop(obtener_verificador, None)
        app.dependency_overrides.pop(obtener_almacen, None)


# ---------------------------------------------------------------------------
# Fábricas
# ---------------------------------------------------------------------------

Fabrica = Callable[..., Awaitable[Any]]


@pytest.fixture
def fabrica_restaurante(sesion: AsyncSession) -> Fabrica:
    async def _crear(**valores: Any) -> Restaurante:
        return await fabricas.crear_restaurante(sesion, **valores)

    return _crear


@pytest.fixture
def fabrica_operador(sesion: AsyncSession) -> Fabrica:
    async def _crear(restaurante: Restaurante, **valores: Any) -> OperadorRestaurante:
        return await fabricas.crear_operador(sesion, restaurante, **valores)

    return _crear


@pytest.fixture
def fabrica_mesa(sesion: AsyncSession) -> Fabrica:
    async def _crear(restaurante: Restaurante, **valores: Any) -> Mesa:
        return await fabricas.crear_mesa(sesion, restaurante, **valores)

    return _crear


@pytest.fixture
def fabrica_categoria(sesion: AsyncSession) -> Fabrica:
    async def _crear(restaurante: Restaurante, **valores: Any) -> CategoriaMenu:
        return await fabricas.crear_categoria(sesion, restaurante, **valores)

    return _crear


@pytest.fixture
def fabrica_platillo(sesion: AsyncSession) -> Fabrica:
    async def _crear(
        restaurante: Restaurante, categoria: CategoriaMenu | None = None, **valores: Any
    ) -> Platillo:
        return await fabricas.crear_platillo(sesion, restaurante, categoria, **valores)

    return _crear


@pytest.fixture
def fabrica_personal(sesion: AsyncSession) -> Fabrica:
    async def _crear(restaurante: Restaurante, **valores: Any) -> PersonalRestaurante:
        return await fabricas.crear_personal(sesion, restaurante, **valores)

    return _crear


@pytest.fixture
async def restaurante(fabrica_restaurante: Fabrica) -> Restaurante:
    restaurante: Restaurante = await fabrica_restaurante()
    return restaurante


@pytest.fixture
async def operador(fabrica_operador: Fabrica, restaurante: Restaurante) -> OperadorRestaurante:
    """Dueño (`propietario`) del `restaurante`, con su `usuario`."""
    operador: OperadorRestaurante = await fabrica_operador(restaurante)
    return operador


@pytest.fixture
async def cabecera_operador(sesion: AsyncSession, operador: OperadorRestaurante) -> dict[str, str]:
    """`Authorization` del dueño del `restaurante` (con el `cliente` de esta prueba)."""
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return cabecera_de(usuario.firebase_uid)


@pytest.fixture
async def mesa(fabrica_mesa: Fabrica, restaurante: Restaurante) -> Mesa:
    mesa: Mesa = await fabrica_mesa(restaurante)
    return mesa


@pytest.fixture
async def categoria(fabrica_categoria: Fabrica, restaurante: Restaurante) -> CategoriaMenu:
    categoria: CategoriaMenu = await fabrica_categoria(restaurante)
    return categoria


@pytest.fixture
async def platillo(
    fabrica_platillo: Fabrica, restaurante: Restaurante, categoria: CategoriaMenu
) -> Platillo:
    """Platillo activo del `restaurante`, en `categoria`."""
    platillo: Platillo = await fabrica_platillo(restaurante, categoria)
    return platillo


@pytest.fixture
def fabrica_importacion(sesion: AsyncSession) -> Fabrica:
    """`await fabrica_importacion(restaurante, usuario, estado=..., resultado=...)` (T-1.9)."""

    async def _crear(restaurante: Restaurante, solicitado_por: Usuario, **valores: Any) -> Any:
        return await fabricas.crear_importacion(sesion, restaurante, solicitado_por, **valores)

    return _crear
