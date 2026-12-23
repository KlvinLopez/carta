"""T-4.38: la base no deja borrar historial (INV-4, regla dura 9; migración `0015`).

Sin criterio EARS en 01_PRD §7 (es una invariante de datos, 03 §5): ninguna prueba lleva `ac`.

Cinco cosas, en este orden: que toda tabla esté clasificada y lleve sus dos disparadores; que cada
una rechace `DELETE` y `TRUNCATE` diciendo cuál es; que la cascada se detenga; que la puerta valga
para una transacción y no se quede en la conexión del pool; y que la migración suba, baje y no
estorbe a quien está pidiendo.
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import os
import re
import subprocess
import sys
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.core.errores import registrar_manejadores, sqlstate_de
from app.db import models
from app.db.database import Base
from app.services import assets
from scripts import seed
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.borrado_pruebas import (
    ABRIR,
    CON_CANDADO,
    SE_DAN_DE_BAJA,
    SIN_CANDADO,
    SON_HISTORIAL,
    borrado_fisico,
    en_su_lugar,
)

SQLSTATE = "R9001"
PIN_HASH = "$argon2id$v=19$m=65536,t=3,p=4$abc$def"
REVISION = "0015_sin_borrado_fisico"
ANTERIOR = "0014_analitica_en_dos_tablas"
# Lo que no hay que escribir: `SET` a secas dura lo que la conexión.
ABRIR_MAL = "SET carta.borrado_fisico = 'si'"


# ---------------------------------------------------------------------------
# Ayudas
# ---------------------------------------------------------------------------


async def _uno(sesion: AsyncSession | AsyncConnection, sql: str, **p: object) -> Any:
    return (await sesion.execute(text(sql), p)).scalar_one()


async def _poblar(sesion: AsyncSession | AsyncConnection) -> dict[str, UUID]:
    """Un restaurante con al menos una fila en cada tabla con candado y una mesa viva."""
    marca = uuid4().hex
    r = await _uno(
        sesion,
        "INSERT INTO restaurante (nombre, slug) VALUES ('Candado', :s) RETURNING id",
        s=f"candado-{marca[:12]}",
    )
    u = await _uno(
        sesion,
        "INSERT INTO usuario (firebase_uid, provider) VALUES (:f, 'google') RETURNING id",
        f=f"candado-{marca}",
    )
    p = {"r": r, "u": u, "h": PIN_HASH, "c": f"candado-{marca}"[:40]}
    await sesion.execute(
        text(
            "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
            "VALUES (:u, :r, 'propietario')"
        ),
        p,
    )
    await sesion.execute(
        text(
            "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
            "VALUES (:r, 'Marisol', :h)"
        ),
        p,
    )
    await sesion.execute(
        text(
            "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
            "VALUES (:r, 'Tablet', repeat('a', 64))"
        ),
        p,
    )
    cat = await _uno(
        sesion,
        "INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'Postres') RETURNING id",
        r=r,
    )
    pl = await _uno(
        sesion,
        "INSERT INTO platillo (restaurante_id, categoria_id, nombre, precio) "
        "VALUES (:r, :c, 'Flan', 60) RETURNING id",
        r=r,
        c=cat,
    )
    m = await _uno(
        sesion,
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:r, 7, :c) RETURNING id",
        r=r,
        c=p["c"],
    )
    s = await _uno(
        sesion,
        "INSERT INTO sesion_grupal (mesa_id, restaurante_id) VALUES (:m, :r) RETURNING id",
        m=m,
        r=r,
    )
    ana, beto = [
        await _uno(sesion, "INSERT INTO miembro_sesion (sesion_id) VALUES (:s) RETURNING id", s=s)
        for _ in range(2)
    ]
    o = await _uno(
        sesion,
        "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :m) RETURNING id",
        s=s,
        m=ana,
    )
    i = await _uno(
        sesion,
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:o, :p, 60, 60) RETURNING id",
        o=o,
        p=pl,
    )
    co = await _uno(
        sesion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s) RETURNING id",
        r=r,
        m=m,
        s=s,
    )
    p = {"r": r, "m": m, "s": s, "a": ana, "b": beto, "o": o, "i": i, "co": co}
    for sql in (
        "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:co, :o)",
        "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor) "
        "VALUES (:r, :s, 'pago_avisado', 'comensal')",
        "INSERT INTO movimiento_cargo (sesion_id, item_id, tipo, de_miembro_id) "
        "VALUES (:s, :i, 'pasar_cuenta', :a)",
        "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s)",
        "INSERT INTO duda_mesa (sesion_id, sobre_miembro_id, por_miembro_id) VALUES (:s, :b, :a)",
    ):
        await sesion.execute(text(sql), p)
    return {"restaurante": r, "usuario": u, "mesa": m, "sesion": s, "orden": o, "platillo": pl}


async def _rechazo(sesion: AsyncSession | AsyncConnection, sql: str, **p: object) -> str:
    """Corre `sql`, comprueba que lo detuvo el candado y devuelve la tabla que lo dijo."""
    with pytest.raises(DBAPIError) as fallo:
        async with sesion.begin_nested():
            await sesion.execute(text(sql), p)
    # `IntegrityError` lo volvería un 422 que nadie mira (`manejar_integridad`).
    assert not isinstance(fallo.value, IntegrityError)
    assert sqlstate_de(fallo.value) == SQLSTATE, fallo.value
    causa: Any = fallo.value.orig.__cause__  # type: ignore[union-attr]
    tabla = str(causa.table_name)
    assert causa.message == f'las filas de "{tabla}" no se borran: {en_su_lugar(tabla)}'
    assert "03_Datos_v1.md" in causa.hint and "carta." not in causa.hint
    return tabla


async def _filas(sesion: AsyncSession | AsyncConnection) -> dict[str, int]:
    return {
        tabla: await _uno(sesion, f"SELECT count(*) FROM {tabla}") for tabla in sorted(CON_CANDADO)
    }


# ---------------------------------------------------------------------------
# 1 · Toda tabla está clasificada, y las que llevan candado lo tienen
# ---------------------------------------------------------------------------


def _clasificadas() -> set[str]:
    return SE_DAN_DE_BAJA | SON_HISTORIAL | set(SIN_CANDADO)


async def test_toda_tabla_esta_clasificada(sesion: AsyncSession) -> None:
    """Una tabla nueva rompe esto hasta que alguien decide si guarda historial. `compare_metadata`
    no ve los disparadores: sin esta prueba, olvidarlos no se notaría."""
    en_la_base = set(
        await sesion.scalars(
            text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"),
        )
    ) - {"alembic_version"}
    assert not SE_DAN_DE_BAJA & SON_HISTORIAL
    assert not CON_CANDADO & set(SIN_CANDADO)
    assert _clasificadas() == en_la_base == set(Base.metadata.tables)
    assert all(motivo.strip() for motivo in SIN_CANDADO.values())
    # «Se dan de baja» sólo si de verdad tienen con qué.
    for tabla in CON_CANDADO:
        con_baja = {"activo", "activa"} & set(Base.metadata.tables[tabla].columns.keys())
        assert bool(con_baja) == (tabla in SE_DAN_DE_BAJA), tabla


async def test_cada_tabla_con_candado_tiene_sus_dos_disparadores_encendidos(
    sesion: AsyncSession,
) -> None:
    filas = await sesion.execute(
        text(
            "SELECT c.relname, t.tgname, t.tgenabled::text FROM pg_trigger t "
            "JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid "
            "WHERE NOT t.tgisinternal AND p.proname = 'fn_sin_borrado_fisico'"
        )
    )
    assert {tuple(f) for f in filas} == {
        (tabla, f"tr_{que}_{tabla}", "O") for tabla in CON_CANDADO for que in ("borrado", "vaciado")
    }


def test_la_lista_de_tablas_esta_en_el_plan() -> None:
    """03 §5 dice de cada tabla si lleva candado y por qué: que no se quede atrás."""
    plan = (RAIZ / "docs" / "plan" / "03_Datos_v1.md").read_text("utf-8")
    seccion = plan.split("### 5.1 ", 1)[1].split("\n---\n", 1)[0]
    con, sin = seccion.split("**Sin candado**", 1)
    assert set(re.findall(r"^\| `(\w+)`", con, re.M)) == CON_CANDADO
    assert set(re.findall(r"^\| `(\w+)`", sin, re.M)) == set(SIN_CANDADO)


# ---------------------------------------------------------------------------
# 2 · Cada tabla rechaza DELETE y TRUNCATE, y dice cuál es
# ---------------------------------------------------------------------------


async def test_cada_tabla_rechaza_delete_y_truncate(sesion: AsyncSession) -> None:
    """Con filas en todas: si a una le falta su disparador, el borrado pasa o lo detiene otra más
    abajo en la cascada, y el mensaje no la nombra a ella."""
    await _poblar(sesion)
    antes = await _filas(sesion)
    assert all(antes.values()), antes
    for tabla in sorted(CON_CANDADO):
        assert await _rechazo(sesion, f"DELETE FROM {tabla}") == tabla
        # CASCADE: sin él, a una tabla con hijas la detiene PostgreSQL antes que el candado.
        assert await _rechazo(sesion, f"TRUNCATE {tabla} CASCADE") == tabla
    assert await _filas(sesion) == antes


async def test_un_descuido_en_una_ruta_es_un_500_y_no_un_422(sesion: AsyncSession) -> None:
    """Un servicio que borra historial es un error del programa: con el rechazo de verdad, el
    manejador responde 500 (que es un evento de Sentry, `tests/unit/test_errores_de_la_base.py`),
    sin decir la tabla a quien llama, y la mesa sigue ahí."""
    ids = await _poblar(sesion)
    ruta = FastAPI()
    registrar_manejadores(ruta)

    @ruta.delete("/mesa")
    async def descuido() -> None:
        async with sesion.begin_nested():
            await sesion.execute(text("DELETE FROM mesa WHERE id = :m"), {"m": ids["mesa"]})

    transporte = ASGITransport(app=ruta, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url="http://pruebas") as c:
        respuesta = await c.delete("/mesa")
    assert respuesta.status_code == 500, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "ERROR_INTERNO"
    assert "mesa" not in respuesta.text
    assert await _uno(sesion, "SELECT count(*) FROM mesa WHERE id = :m", m=ids["mesa"]) == 1


async def test_un_delete_que_no_encuentra_filas_no_falla(sesion: AsyncSession) -> None:
    """El candado es por fila: una sentencia que no borra nada no es un borrado."""
    await sesion.execute(text("DELETE FROM mesa WHERE id = gen_random_uuid()"))


async def test_el_mensaje_claro_sale_antes_que_el_de_otras_invariantes(
    sesion: AsyncSession,
) -> None:
    """`orden_personal` y `marca_ciclo` ya tenían un disparador que mira los borrados: salta
    primero el de INV-4 (orden alfabético), que dice qué hacer. Y con la puerta abierta el otro
    sigue ahí: abrirla no deja borrar una orden confirmada (INV-3)."""
    ids = await _poblar(sesion)
    await sesion.execute(
        text(
            "UPDATE orden_personal SET estado = 'confirmada', bloqueada = true, "
            "confirmada_en = now() WHERE id = :o"
        ),
        {"o": ids["orden"]},
    )
    for tabla in ("orden_personal", "marca_ciclo"):
        assert await _rechazo(sesion, f"DELETE FROM {tabla}") == tabla
    async with borrado_fisico(sesion):
        for tabla, invariante in (("orden_personal", "INV-3"), ("marca_ciclo", "marca")):
            with pytest.raises(IntegrityError, match=invariante):
                async with sesion.begin_nested():
                    await sesion.execute(text(f"DELETE FROM {tabla}"))


# ---------------------------------------------------------------------------
# 3 · La cascada también se detiene
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("padre", ["restaurante", "mesa", "sesion_grupal"])
async def test_la_cascada_se_detiene_en_el_padre_y_sin_el_en_un_hijo(
    sesion: AsyncSession, padre: str
) -> None:
    """Salta primero el disparador del padre. Y si no lo tuviera, el de un hijo: la FK borra a
    los hijos con un `DELETE` de verdad y la sentencia entera se deshace."""
    ids = await _poblar(sesion)
    antes = await _filas(sesion)
    ident = ids["sesion" if padre == "sesion_grupal" else padre]
    borrar = f"DELETE FROM {padre} WHERE id = :x"
    assert await _rechazo(sesion, borrar, x=ident) == padre
    await sesion.execute(text(f"ALTER TABLE {padre} DISABLE TRIGGER tr_borrado_{padre}"))
    hijo = await _rechazo(sesion, borrar, x=ident)
    assert hijo in CON_CANDADO - {padre}
    assert await _filas(sesion) == antes


@pytest.mark.parametrize("padre", ["usuario", "item_orden"])
async def test_un_padre_sin_candado_no_se_lleva_a_sus_hijos_con_candado(
    sesion: AsyncSession, padre: str
) -> None:
    """Quien fue operador de un restaurante no se borra (lo detiene `operador_restaurante`), ni un
    ítem que ya cambió de cuenta (`movimiento_cargo`); vaciar cualquiera de las dos, tampoco."""
    hijos = {"usuario": "operador_restaurante", "item_orden": "movimiento_cargo"}
    ids = await _poblar(sesion)
    antes = await _filas(sesion)
    assert await _rechazo(sesion, f"DELETE FROM {padre}") == hijos[padre]
    assert await _rechazo(sesion, f"TRUNCATE {padre} CASCADE") in CON_CANDADO
    assert await _filas(sesion) == antes
    assert await _uno(sesion, "SELECT count(*) FROM usuario WHERE id = :u", u=ids["usuario"]) == 1


async def test_con_la_puerta_la_cascada_se_lleva_todo_lo_suyo(sesion: AsyncSession) -> None:
    ids = await _poblar(sesion)
    otro = await _poblar(sesion)
    async with borrado_fisico(sesion):
        # `item_orden.platillo_id` es RESTRICT: primero sus sesiones, como la semilla.
        for sql in (
            "DELETE FROM sesion_grupal WHERE restaurante_id = :r",
            "DELETE FROM restaurante WHERE id = :r",
        ):
            await sesion.execute(text(sql), {"r": ids["restaurante"]})
    for tabla in ("mesa", "platillo", "operador_restaurante", "comanda", "marca_ciclo"):
        quedan = await sesion.scalars(text(f"SELECT DISTINCT restaurante_id FROM {tabla}"))
        assert ids["restaurante"] not in set(quedan), tabla
    # El otro restaurante sigue entero, y la puerta ya se cerró en la misma transacción.
    assert await _rechazo(sesion, "DELETE FROM mesa WHERE id = :m", m=otro["mesa"]) == "mesa"


# ---------------------------------------------------------------------------
# 4 · La puerta vale para una transacción y no se queda en la conexión
# ---------------------------------------------------------------------------


@pytest.fixture
async def pool(esquema_migrado: str) -> AsyncIterator[AsyncEngine]:
    """El motor de la aplicación (`app/db/database.py`: `QueuePool`, `pool_pre_ping`) con **una**
    conexión: quien la pide después recibe la misma, con lo que el anterior le dejó puesto."""
    motor = create_async_engine(esquema_migrado, pool_pre_ping=True, pool_size=1, max_overflow=0)
    try:
        yield motor
    finally:
        await motor.dispose()


async def _nuevo(fabrica: async_sessionmaker[AsyncSession]) -> UUID:
    """Un restaurante confirmado, sin nada colgando salvo su siembra."""
    async with fabrica() as s:
        r = await _uno(
            s,
            "INSERT INTO restaurante (nombre, slug) VALUES ('Puerta', :s) RETURNING id",
            s=f"puerta-{uuid4().hex[:12]}",
        )
        await s.commit()
    return UUID(str(r))


BORRAR = "DELETE FROM restaurante WHERE id = :x"


async def _existe(fabrica: async_sessionmaker[AsyncSession], rid: UUID) -> bool:
    async with fabrica() as s:
        return bool(await _uno(s, "SELECT count(*) FROM restaurante WHERE id = :x", x=rid))


@pytest.fixture
async def restaurantes(
    pool: AsyncEngine,
) -> AsyncIterator[tuple[async_sessionmaker[AsyncSession], list[UUID]]]:
    fabrica = async_sessionmaker(pool, expire_on_commit=False)
    creados = [await _nuevo(fabrica) for _ in range(2)]
    try:
        yield fabrica, creados
    finally:
        async with fabrica() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM restaurante WHERE id = ANY(:x)"), {"x": creados})
            await s.commit()


Restaurantes = tuple[async_sessionmaker[AsyncSession], list[UUID]]


@pytest.mark.parametrize("abrir", [ABRIR, ABRIR_MAL], ids=["set-local", "set-a-secas"])
async def test_tras_borrar_y_confirmar_la_siguiente_peticion_la_ve_cerrada(
    restaurantes: Restaurantes, abrir: str
) -> None:
    """También si alguien la abrió con `SET` a secas, que en PostgreSQL dura lo que la conexión:
    la función cierra el valor de la sesión al dejar pasar el primer borrado."""
    fabrica, (uno, dos) = restaurantes
    async with fabrica() as s:
        pid = await _uno(s, "SELECT pg_backend_pid()")
        await s.execute(text(abrir))
        await s.execute(text(BORRAR), {"x": uno})
        await s.commit()
    assert not await _existe(fabrica, uno)
    async with fabrica() as s:
        assert await _uno(s, "SELECT pg_backend_pid()") == pid  # la misma conexión
        assert await _rechazo(s, BORRAR, x=dos) == "restaurante"
    assert await _existe(fabrica, dos)


async def test_set_local_y_deshacer_no_deja_nada_abierto(restaurantes: Restaurantes) -> None:
    fabrica, (uno, _) = restaurantes
    async with fabrica() as s:
        await s.execute(text(ABRIR))
        await s.execute(text(BORRAR), {"x": uno})
        await s.rollback()
    async with fabrica() as s:
        assert await _rechazo(s, BORRAR, x=uno) == "restaurante"


async def test_set_local_fuera_de_una_transaccion_no_abre_nada(
    pool: AsyncEngine, restaurantes: Restaurantes
) -> None:
    _, (uno, _) = restaurantes
    autocommit = pool.execution_options(isolation_level="AUTOCOMMIT")
    async with autocommit.connect() as c:
        await c.execute(text(ABRIR))
        with pytest.raises(DBAPIError) as fallo:
            await c.execute(text(BORRAR), {"x": uno})
        assert sqlstate_de(fallo.value) == SQLSTATE
        # El ayudante de las pruebas lo dice antes de que alguien crea que limpió.
        with pytest.raises(RuntimeError, match="transacción abierta"):
            async with borrado_fisico(c):
                raise AssertionError("no debía entrar")


async def test_un_set_a_secas_sin_borrar_deja_abierta_una_sola_transaccion(
    restaurantes: Restaurantes,
) -> None:
    """Lo que la base **no** puede ver (03 §5.1): un `SET` a secas que no borra nada, o que borra y
    se deshace. La siguiente transacción que borre pasa, y al confirmar se cierra. Está aquí para
    que el límite conste, y para que se note si algún día deja de ser sólo una."""
    fabrica, (uno, dos) = restaurantes
    async with fabrica() as s:
        await s.execute(text(ABRIR_MAL))
        await s.commit()
    async with fabrica() as s:
        await s.execute(text(BORRAR), {"x": uno})
        await s.commit()
    async with fabrica() as s:
        assert await _rechazo(s, BORRAR, x=dos) == "restaurante"


async def test_un_savepoint_deshecho_cierra_la_puerta_que_abrio(sesion: AsyncSession) -> None:
    ids = await _poblar(sesion)
    anidada = await sesion.begin_nested()
    await sesion.execute(text(ABRIR))
    await sesion.execute(text("DELETE FROM llamada_mesero"))
    await anidada.rollback()
    assert await _rechazo(sesion, "DELETE FROM mesa WHERE id = :m", m=ids["mesa"]) == "mesa"


@pytest.mark.parametrize("valor", ["SI", "true", "on", "1", "no", ""])
async def test_solo_el_valor_exacto_abre(sesion: AsyncSession, valor: str) -> None:
    ids = await _poblar(sesion)
    await sesion.execute(text("SELECT set_config('carta.borrado_fisico', :v, true)"), {"v": valor})
    assert await _rechazo(sesion, "DELETE FROM mesa WHERE id = :m", m=ids["mesa"]) == "mesa"


# ---------------------------------------------------------------------------
# Quién puede abrirla, y quién borra qué
# ---------------------------------------------------------------------------

# Archivo → por qué escribe la llave. Todo lo demás de estas carpetas, ninguno.
ABREN_LA_PUERTA = {
    "migrations/versions/0015_sin_borrado_fisico.py": "define la puerta",
    "scripts/seed.py": "borra y recrea «La Ceiba», sólo con ENTORNO=desarrollo",
    "tests/borrado_pruebas.py": "el único ayudante de las pruebas",
    "tests/integration/test_borrado_fisico.py": "prueba la puerta misma",
}
CARPETAS = ("app", "migrations", "scripts", "deploy", "pruebas", "frontend/scripts", "tests")
RODEOS = re.compile(
    r"carta\.borrado_fisico|session_replication_role|DISABLE\s+TRIGGER", re.IGNORECASE
)


def _archivos(carpeta: str) -> list[Path]:
    return [
        ruta
        for ruta in sorted((RAIZ / carpeta).rglob("*"))
        if ruta.suffix in {".py", ".sql", ".sh", ".mjs"} and "node_modules" not in ruta.parts
    ]


def test_nadie_mas_abre_la_puerta_ni_apaga_los_disparadores() -> None:
    """`app/` no la abre nunca. La purga de 24 meses y la baja de un restaurante, cuando existan,
    entran aquí con su motivo."""
    vistos = {
        str(ruta.relative_to(RAIZ))
        for carpeta in CARPETAS
        for ruta in _archivos(carpeta)
        if RODEOS.search(ruta.read_text("utf-8"))
    }
    assert vistos == set(ABREN_LA_PUERTA)
    assert not [archivo for archivo in ABREN_LA_PUERTA if archivo.startswith("app/")]


# `sesion.delete(objeto)`: la tabla no se lee en el código, así que se dice aquí.
OBJETOS_BORRADOS = {
    ("app/services/orden.py", "item"): "item_orden",
    ("app/services/correcciones.py", "fila"): "reparto_cargo",
}


def _borrados(ruta: Path) -> list[str]:
    """Las tablas que un archivo borra: `delete(Modelo)`, `sesion.delete(objeto)` y SQL a mano."""
    archivo = str(ruta.relative_to(RAIZ))
    codigo = ruta.read_text("utf-8")
    tablas = re.findall(r"(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+([a-z_]+)", codigo)
    for nodo in ast.walk(ast.parse(codigo)):
        if (
            not isinstance(nodo, ast.Call)
            or not nodo.args
            or not isinstance(nodo.args[0], ast.Name)
        ):
            continue
        argumento = nodo.args[0].id
        if isinstance(nodo.func, ast.Name) and nodo.func.id == "delete":
            tablas.append(getattr(models, argumento).__tablename__)
        elif (
            isinstance(nodo.func, ast.Attribute)
            and nodo.func.attr == "delete"
            and isinstance(nodo.func.value, ast.Name)
            and nodo.func.value.id in {"sesion", "s"}
        ):
            tablas.append(OBJETOS_BORRADOS[(archivo, argumento)])
    return tablas


def test_la_aplicacion_solo_borra_de_tablas_sin_candado() -> None:
    """El inventario de los borrados de `app/`: los que ya había siguen igual, y uno nuevo sobre
    una tabla con historial falla aquí antes que en producción con un 500."""
    borradas: dict[str, set[str]] = {}
    for ruta in _archivos("app"):
        if ruta.suffix == ".py" and (tablas := _borrados(ruta)):
            borradas[str(ruta.relative_to(RAIZ))] = set(tablas)
    assert borradas == {
        "app/core/idempotencia.py": {"clave_idempotencia"},
        "app/services/analitica.py": {"visita_analitica", "conteo_platillo_dia", "lote_analitica"},
        "app/services/aparatos.py": {"codigo_aparato"},
        "app/services/ciclo.py": {"item_orden"},
        "app/services/correcciones.py": {"item_orden", "reparto_cargo"},
        "app/services/entrada.py": {"solicitud_entrada"},
        "app/services/orden.py": {"item_orden"},
    }
    assert set().union(*borradas.values()) <= set(SIN_CANDADO)
    con_candado = {
        str(ruta.relative_to(RAIZ))
        for ruta in _archivos("scripts")
        if ruta.suffix == ".py" and set(_borrados(ruta)) & CON_CANDADO
    }
    assert con_candado == {"scripts/seed.py"}


# ---------------------------------------------------------------------------
# 5 · La migración: con datos, en los dos sentidos y sin estorbar
# ---------------------------------------------------------------------------


async def _revision(conexion: AsyncConnection) -> str:
    return str(await _uno(conexion, "SELECT version_num FROM alembic_version"))


@pytest.mark.timeout(180)  # siembra dos veces y corre Alembic cuatro
async def test_sube_y_baja_sobre_la_semilla_y_la_semilla_se_repite(
    url_bd: str, almacen: assets.AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`upgrade` y `downgrade` sobre una base con la semilla no tocan una fila, y volver a sembrar
    ya con el candado borra y recrea todo, también una mesa donde alguien pidió (dos corridas
    seguidas con el candado puesto: `test_seed.py`)."""
    monkeypatch.setattr(settings, "ENTORNO", "desarrollo")  # la CI corre con otro
    async with base_desechable(url_bd, "borrado") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)
        try:
            alembic("upgrade", ANTERIOR, url=url)
            async with fabrica() as s:
                await seed.sembrar(s, almacen)
            async with motor.connect() as c:
                antes = await _filas(c)
            assert antes["restaurante"] == 1 and antes["platillo"] == 22
            alembic("upgrade", REVISION, url=url)
            async with motor.connect() as c:
                assert await _filas(c) == antes
                assert await _rechazo(c, "DELETE FROM restaurante") == "restaurante"
            async with fabrica() as s:
                await _mesa_con_historia(s)
                await seed.sembrar(s, almacen)
            async with motor.connect() as c:
                assert await _filas(c) == antes
            alembic("downgrade", ANTERIOR, url=url)
            async with motor.connect() as c:
                assert await _filas(c) == antes
                await c.execute(text("DELETE FROM restaurante"))  # como antes de 0015
                await c.rollback()
            alembic("upgrade", REVISION, url=url)
            async with motor.connect() as c:
                assert await _rechazo(c, "DELETE FROM restaurante") == "restaurante"
        finally:
            await motor.dispose()


async def _mesa_con_historia(sesion: AsyncSession) -> None:
    """Una mesa de La Ceiba con un comensal que pidió: lo que la semilla tiene que llevarse."""
    fila = (
        await sesion.execute(
            text(
                "SELECT m.id AS m, m.restaurante_id AS r, "
                "(SELECT p.id FROM platillo p WHERE p.restaurante_id = m.restaurante_id LIMIT 1) "
                "AS p FROM mesa m ORDER BY m.numero LIMIT 1"
            )
        )
    ).one()
    s = await _uno(
        sesion,
        "INSERT INTO sesion_grupal (mesa_id, restaurante_id) VALUES (:m, :r) RETURNING id",
        m=fila.m,
        r=fila.r,
    )
    mb = await _uno(sesion, "INSERT INTO miembro_sesion (sesion_id) VALUES (:s) RETURNING id", s=s)
    o = await _uno(
        sesion,
        "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :m) RETURNING id",
        s=s,
        m=mb,
    )
    await sesion.execute(
        text(
            "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
            "VALUES (:o, :p, 60, 60)"
        ),
        {"o": o, "p": fila.p},
    )
    await sesion.commit()


def _migrar(url: str, plazo: str, *orden: str) -> subprocess.CompletedProcess[str]:
    """`alembic <orden>` con el `lock_timeout` de `plazo`, sin tratar el fallo como error."""
    entorno = {**os.environ, "DATABASE_URL": url, "MIGRACION_LOCK_TIMEOUT": plazo}
    entorno.pop("TEST_DATABASE_URL", None)
    return subprocess.run(
        [sys.executable, "-m", "alembic", *orden],
        cwd=RAIZ,
        env=entorno,
        capture_output=True,
        text=True,
        timeout=40,
    )


async def _espera_un_candado(mira: AsyncConnection) -> None:
    """Hasta que la migración esté esperando una tabla que tiene otra transacción."""
    for _ in range(800):
        esperando = await mira.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND wait_event_type = 'Lock' AND query LIKE '%LOCK TABLE%' "
                "AND pid <> pg_backend_pid()"
            )
        )
        await mira.rollback()
        if esperando:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("la migración no llegó a esperar ninguna tabla")


async def _espera_sin_llevar_nada(mira: AsyncConnection, tabla: str) -> bool:
    """Si la migración llega a esperar `tabla` sin tener tomada ninguna otra con candado."""
    for _ in range(250):
        fila = (
            await mira.execute(
                text(
                    "SELECT count(*) FILTER (WHERE NOT granted AND relation = to_regclass(:t)), "
                    "count(*) FILTER (WHERE granted) FROM pg_locks WHERE mode = "
                    "'ShareRowExclusiveLock' AND relation = ANY(CAST(:x AS regclass[]))"
                ),
                {"t": tabla, "x": sorted(CON_CANDADO)},
            )
        ).one()
        await mira.rollback()
        if tuple(fila) == (1, 0):
            return True
        await asyncio.sleep(0.01)
    return False


@pytest.mark.parametrize(
    ("desde", "orden", "hasta"),
    [(ANTERIOR, "upgrade", REVISION), (REVISION, "downgrade", ANTERIOR)],
    ids=["sube", "baja"],
)
async def test_la_migracion_cede_el_paso_a_quien_ya_escribio(
    url_bd: str, desde: str, orden: str, hasta: str
) -> None:
    """El abrazo mortal que habría pidiendo los candados tabla por tabla: una petición ya escribió
    en `comanda` y va por `sesion_grupal`, que la migración ya tiene mientras espera `comanda`.
    PostgreSQL mataría a una de las dos al segundo (`deadlock_timeout`). Aquí la migración suelta
    lo suyo a los 200 ms: la petición termina sin error y la migración entra después."""
    async with base_desechable(url_bd, "cede") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", desde, url=url)
            async with motor.begin() as c:
                ids = await _poblar(c)
            async with motor.connect() as peticion, motor.connect() as mira:
                await peticion.execute(text("UPDATE comanda SET total_estimado = 1"))
                migracion = asyncio.create_task(
                    asyncio.to_thread(_migrar, url, "10s", orden, hasta)
                )
                await _espera_un_candado(mira)
                inicio = time.monotonic()
                await peticion.execute(
                    text("UPDATE sesion_grupal SET estado = 'lista_para_enviar' WHERE id = :s"),
                    {"s": ids["sesion"]},
                )
                espera = time.monotonic() - inicio
                await peticion.commit()
                resultado = await migracion
            assert resultado.returncode == 0, resultado.stderr
            assert espera < 1.5, espera  # lo que quede de un intento (800 ms como mucho)
            async with motor.connect() as c:
                assert await _revision(c) == hasta
        finally:
            await motor.dispose()


async def test_los_intentos_devuelven_el_plazo_de_quien_migra(sesion: AsyncSession) -> None:
    """`SQL_CANDADOS` acorta `lock_timeout` para cada tabla y al terminar lo deja como estaba: las
    revisiones que vengan después suben en la misma transacción."""
    ruta = RAIZ / "migrations" / "versions" / f"{REVISION}.py"
    especificacion = importlib.util.spec_from_file_location(REVISION, ruta)
    assert especificacion is not None and especificacion.loader is not None
    migracion = importlib.util.module_from_spec(especificacion)
    especificacion.loader.exec_module(migracion)
    await sesion.execute(text("SET LOCAL lock_timeout = '7s'"))
    candados = migracion.SQL_CANDADOS.format(tablas="'mesa', 'comanda'", modo="ACCESS SHARE")
    await (await sesion.connection()).exec_driver_sql(candados)
    assert await _uno(sesion, "SHOW lock_timeout") == "7s"


async def test_si_no_consigue_los_candados_falla_sin_cambiar_nada(url_bd: str) -> None:
    """Una transacción que no suelta `comanda`: la migración se rinde al cumplirse su
    `lock_timeout` (aquí 3 s; en despliegue, 10 s), la base sigue en `0014` y quien escribe en las
    demás tablas espera lo que dura el primer intento, no el plazo entero: desde el segundo, la
    migración espera `comanda` sin tener tomada ninguna otra."""
    async with base_desechable(url_bd, "rinde") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", ANTERIOR, url=url)
            async with motor.begin() as c:
                await _poblar(c)
            async with (
                motor.connect() as retiene,
                motor.connect() as escribe,
                motor.connect() as mira,
            ):
                await retiene.execute(text("UPDATE comanda SET total_estimado = 1"))
                migracion = asyncio.create_task(
                    asyncio.to_thread(_migrar, url, "3s", "upgrade", REVISION)
                )
                await _espera_un_candado(mira)
                inicio = time.monotonic()
                await escribe.execute(text("UPDATE mesa SET capacidad = 3"))
                espera = time.monotonic() - inicio
                await escribe.commit()
                assert await _espera_sin_llevar_nada(mira, "comanda")
                resultado = await migracion
                await retiene.rollback()
            assert resultado.returncode != 0
            assert "lock timeout" in resultado.stderr and "comanda" in resultado.stderr
            assert espera < 1.5, espera
            async with motor.connect() as c:
                assert await _revision(c) == ANTERIOR
                quedan = await _uno(
                    c, "SELECT count(*) FROM pg_proc WHERE proname = 'fn_sin_borrado_fisico'"
                )
                assert quedan == 0
                await c.execute(text("DELETE FROM llamada_mesero"))  # sigue como antes
                await c.rollback()
        finally:
            await motor.dispose()
