"""T-0.7 (revisión): `scripts/predespliegue.py`, el comando previo al despliegue.

`alembic upgrade head` a secas falla cuando la base tiene una revisión que el código no
conoce: es lo que pasa al volver por etiqueta a una versión anterior a una migración nueva
(rollback). Railway no despliega si el comando previo falla, así que el rollback quedaría
imposible. El script migra como siempre y, sólo en ese caso, avisa y sale con 0.

Cada prueba corre en su propia base desechable (`bd_pruebas.base_desechable`).
"""

from __future__ import annotations

import os
import subprocess
import sys

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from tests.bd_pruebas import RAIZ, alembic, base_desechable

SCRIPT = RAIZ / "scripts" / "predespliegue.py"
AVISO = "la base va por delante del código"


def _correr(*orden: str, url: str) -> subprocess.CompletedProcess[str]:
    entorno = {**os.environ, "DATABASE_URL": url, "ENTORNO": "pruebas"}
    entorno.pop("TEST_DATABASE_URL", None)
    return subprocess.run(
        list(orden), cwd=RAIZ, env=entorno, capture_output=True, text=True, timeout=120
    )


def _predespliegue(url: str) -> subprocess.CompletedProcess[str]:
    return _correr(sys.executable, str(SCRIPT), url=url)


async def _consulta(url: str, sql: str) -> list[tuple[object, ...]]:
    motor = create_async_engine(url, poolclass=NullPool)
    try:
        async with motor.connect() as conexion:
            return [tuple(fila) for fila in await conexion.execute(text(sql))]
    finally:
        await motor.dispose()


async def _ejecutar(url: str, sql: str) -> None:
    motor = create_async_engine(url, poolclass=NullPool)
    try:
        async with motor.begin() as conexion:
            await conexion.execute(text(sql))
    finally:
        await motor.dispose()


def _head() -> str:
    salida = alembic("heads", url="postgresql+asyncpg://sin:uso@localhost/nada").stdout
    return salida.split()[0]


TABLAS = (
    "SELECT table_name FROM information_schema.tables "
    "WHERE table_schema = 'public' ORDER BY table_name"
)


async def test_base_vacia_queda_en_head(url_bd: str) -> None:
    async with base_desechable(url_bd, "pre_vacia") as url:
        resultado = _predespliegue(url)
        assert resultado.returncode == 0, resultado.stderr
        assert await _consulta(url, "SELECT version_num FROM alembic_version") == [(_head(),)]
        assert ("restaurante",) in await _consulta(url, TABLAS)


async def test_base_en_head_sale_0_sin_cambios(url_bd: str) -> None:
    async with base_desechable(url_bd, "pre_head") as url:
        alembic("upgrade", "head", url=url)
        antes = await _consulta(url, TABLAS)
        resultado = _predespliegue(url)
        assert resultado.returncode == 0, resultado.stderr
        assert await _consulta(url, TABLAS) == antes
        assert await _consulta(url, "SELECT version_num FROM alembic_version") == [(_head(),)]
        assert AVISO not in resultado.stdout + resultado.stderr


async def test_base_por_delante_del_codigo_avisa_y_no_migra(url_bd: str) -> None:
    async with base_desechable(url_bd, "pre_futura") as url:
        alembic("upgrade", "head", url=url)
        await _ejecutar(url, "UPDATE alembic_version SET version_num = '0002_futura'")
        antes = await _consulta(url, TABLAS)

        resultado = _predespliegue(url)

        assert resultado.returncode == 0, resultado.stderr
        assert await _consulta(url, "SELECT version_num FROM alembic_version") == [("0002_futura",)]
        assert await _consulta(url, TABLAS) == antes
        lineas = [linea for linea in resultado.stdout.splitlines() if AVISO in linea]
        assert lineas, resultado.stdout + resultado.stderr
        assert lineas[0].startswith('{"ts"'), "el aviso sale en JSON por línea"
        assert "0002_futura" in lineas[0]


async def test_alembic_a_secas_falla_con_la_base_por_delante(url_bd: str) -> None:
    """Por qué existe el script: sin él, el rollback por etiqueta muere en el comando previo."""
    async with base_desechable(url_bd, "pre_alembic") as url:
        alembic("upgrade", "head", url=url)
        await _ejecutar(url, "UPDATE alembic_version SET version_num = '0002_futura'")
        resultado = _correr(sys.executable, "-m", "alembic", "upgrade", "head", url=url)
        assert resultado.returncode != 0
        assert "0002_futura" in resultado.stdout + resultado.stderr


def test_base_inalcanzable_sale_con_error() -> None:
    """El nombre pasa la guarda de `pruebas` (lleva `test`): el fallo es de conexión de verdad,
    no el 2 de la guarda. Si el script tragara el error, Railway desplegaría sin migrar."""
    resultado = _correr(
        sys.executable,
        str(SCRIPT),
        url="postgresql+asyncpg://carta:x@127.0.0.1:1/carta_test_inalcanzable",
    )
    assert resultado.returncode not in (0, 2), resultado.stdout + resultado.stderr
    assert "sólo corre con ENTORNO" not in resultado.stdout + resultado.stderr


async def test_en_desarrollo_se_niega_sin_tocar_la_base(url_bd: str) -> None:
    """T-4.10: con `ENTORNO=desarrollo` sale con 2 y la base queda sin esquema (ni se conecta)."""
    async with base_desechable(url_bd, "pre_desarrollo") as url:
        entorno = {**os.environ, "DATABASE_URL": url, "ENTORNO": "desarrollo"}
        entorno.pop("TEST_DATABASE_URL", None)
        resultado = subprocess.run(
            [sys.executable, str(SCRIPT)],
            cwd=RAIZ,
            env=entorno,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert resultado.returncode == 2, resultado.stderr
        assert "sólo corre con ENTORNO" in resultado.stderr + resultado.stdout
        assert await _consulta(url, TABLAS) == []


def test_con_pruebas_y_una_base_que_no_es_de_pruebas_se_niega_sin_conectarse() -> None:
    """T-4.10 (revisión): `ENTORNO=pruebas` en un Railway con la base de verdad no migra.

    El servidor no existe: si el script intentara conectarse tardaría o fallaría con otro código.
    """
    url = "postgresql+asyncpg://carta:clave-que-no-debe-verse@127.0.0.1:1/railway"
    resultado = _predespliegue(url)
    assert resultado.returncode == 2, resultado.stderr
    salida = resultado.stdout + resultado.stderr
    assert "debe llevar `test` en el nombre" in salida
    assert "clave-que-no-debe-verse" not in salida


def test_la_regla_de_la_base_de_pruebas_es_la_de_bd_pruebas() -> None:
    from scripts.predespliegue import PATRON_NOMBRE_DE_PRUEBAS as DEL_SCRIPT
    from tests.bd_pruebas import PATRON_NOMBRE_DE_PRUEBAS as DE_LAS_PRUEBAS

    assert DEL_SCRIPT.pattern == DE_LAS_PRUEBAS.pattern
    for nombre in ("carta_test", "test_carta", "carta_test_pre_vacia_42"):
        assert DEL_SCRIPT.search(nombre)
    for nombre in ("railway", "carta_latest", "carta_db", "contest"):
        assert not DEL_SCRIPT.search(nombre)


def _entorno_de_servicio(entorno: str, url: str) -> dict[str, str]:
    """Las variables que `Settings` exige en staging y producción, con valores de mentira."""
    import secrets

    base = {k: v for k, v in os.environ.items() if k not in {"TEST_DATABASE_URL", "ENTORNO"}}
    return {
        **base,
        "ENTORNO": entorno,
        "DATABASE_URL": url,
        "DOMINIO": "staging.carta.cooking",
        "DOMINIO_PANEL": "panel-staging.carta.cooking",
        "SECRET_KEY": secrets.token_urlsafe(48),
        "SECRETO_DEL_BORDE": secrets.token_hex(32),
        "R2_ENDPOINT": "https://cuenta.r2.cloudflarestorage.com",
        "R2_ACCESS_KEY_ID": secrets.token_hex(16),
        "R2_SECRET_ACCESS_KEY": secrets.token_hex(32),
        "R2_BUCKET_PUBLICO": "publico",
        "R2_BUCKET_PRIVADO": "privado",
        "R2_URL_PUBLICA": "https://fotos.carta.cooking",
    }


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
async def test_acepta_staging_y_produccion(url_bd: str, entorno: str) -> None:
    """T-4.10: los dos valores que el brief permite migran (con la base desechable)."""
    async with base_desechable(url_bd, f"pre_{entorno[:4]}") as url:
        resultado = subprocess.run(
            [sys.executable, str(SCRIPT)],
            cwd=RAIZ,
            env=_entorno_de_servicio(entorno, url),
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert resultado.returncode == 0, resultado.stdout + resultado.stderr
        assert await _consulta(url, "SELECT version_num FROM alembic_version") == [(_head(),)]


def test_no_abre_conexion_en_desarrollo() -> None:
    """P3: la guarda va antes de leer la base. Con el servidor inalcanzable el código es 2, no el
    de un fallo de conexión: el script no intentó conectarse."""
    url = "postgresql+asyncpg://carta:x@127.0.0.1:1/carta_test"
    entorno = {**os.environ, "DATABASE_URL": url, "ENTORNO": "desarrollo"}
    entorno.pop("TEST_DATABASE_URL", None)
    resultado = subprocess.run(
        [sys.executable, str(SCRIPT)],
        cwd=RAIZ,
        env=entorno,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert resultado.returncode == 2, resultado.stdout + resultado.stderr
    assert "no se toca la base" in resultado.stdout + resultado.stderr
