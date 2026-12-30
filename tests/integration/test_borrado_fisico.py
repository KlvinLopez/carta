"""T-4.38: la base no deja borrar historial (INV-4, regla dura 9; migración `0015`).

Sin criterio EARS en 01_PRD §7 (es una invariante de datos, 03 §5): ninguna prueba lleva `ac`.

Seis cosas, en este orden: que toda tabla esté clasificada y lleve sus disparadores; que cada una
rechace `DELETE` y `TRUNCATE` diciendo cuál es; que la cascada se detenga; que con la puerta salga
una sesión con todo su historial y sin ella no se borre ni un ítem que ya fue a la cocina (INV-3);
que la puerta valga para una transacción y no se quede en la conexión del pool; y que la migración
suba, baje y no estorbe a quien está pidiendo.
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
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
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
from app.db.models import Mesa, OperadorRestaurante, PersonalRestaurante, Platillo
from app.services import assets, ciclo, comanda, correcciones, orden
from app.services.entrada import AutorPersonal
from scripts import seed
from tests import fabricas
from tests.aparato_pruebas import autorizar
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.borrado_pruebas import (
    ABRIR,
    CON_CANDADO,
    SE_DAN_DE_BAJA,
    SIN_CANDADO,
    SIN_VACIADO,
    SOLO_EL_VACIADO,
    SON_HISTORIAL,
    borrado_fisico,
    en_su_lugar,
)
from tests.ciclo_pruebas import comensal, mesa_con_ronda
from tests.comanda_pruebas import comandas_de
from tests.llave_pruebas import llaves_de_prueba

SQLSTATE = "R9001"
PIN_HASH = "$argon2id$v=19$m=65536,t=3,p=4$abc$def"
REVISION = "0015_sin_borrado_fisico"
ANTERIOR = "0014_analitica_en_dos_tablas"
# Con candado, pero nacidas después: sus disparadores los pone la migración que las crea.
DESPUES = {"baja_restaurante", "aceptacion_terminos"}
# Lo que no hay que escribir: `SET` a secas dura lo que la conexión.
ABRIR_MAL = "SET carta.borrado_fisico = 'si'"


# ---------------------------------------------------------------------------
# Ayudas
# ---------------------------------------------------------------------------


async def _uno(sesion: AsyncSession | AsyncConnection, sql: str, **p: object) -> Any:
    return (await sesion.execute(text(sql), p)).scalar_one()


async def _poblar(
    sesion: AsyncSession | AsyncConnection, *, sin: frozenset[str] | set[str] = frozenset()
) -> dict[str, UUID]:
    """Un restaurante con al menos una fila en cada tabla con candado y una mesa viva. Lo que se
    arma (`orden`, `item`) no ha ido en ninguna comanda; lo de Beto (`enviado`), sí. `sin`: las
    tablas que todavía no existen, en una base a medio migrar."""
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
    ob = await _uno(
        sesion,
        "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :m) RETURNING id",
        s=s,
        m=beto,
    )
    i, ib = [
        await _uno(
            sesion,
            "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
            "VALUES (:o, :p, 60, 60) RETURNING id",
            o=de,
            p=pl,
        )
        for de in (o, ob)
    ]
    co = await _uno(
        sesion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s) RETURNING id",
        r=r,
        m=m,
        s=s,
    )
    p = {"r": r, "m": m, "s": s, "a": ana, "b": beto, "ob": ob, "i": i, "co": co, "u": u}
    for sql in (
        "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:co, :ob)",
        "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id) VALUES (:i, :s, :a)",
        "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor) "
        "VALUES (:r, :s, 'pago_avisado', 'comensal')",
        "INSERT INTO movimiento_cargo (sesion_id, item_id, tipo, de_miembro_id) "
        "VALUES (:s, :i, 'pasar_cuenta', :a)",
        "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s)",
        "INSERT INTO duda_mesa (sesion_id, sobre_miembro_id, por_miembro_id) VALUES (:s, :b, :a)",
        "INSERT INTO baja_restaurante (restaurante_id) VALUES (:r)",
        "INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) "
        "VALUES (:r, :u, 1, repeat('a', 64))",
    ):
        if sql.split()[2] not in sin:
            await sesion.execute(text(sql), p)
    return {
        "restaurante": r,
        "usuario": u,
        "mesa": m,
        "sesion": s,
        "orden": o,
        "item": i,
        "enviado": ib,
    }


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
    assert causa.message == (
        f'la tabla "{tabla}" no se vacía: sus filas {en_su_lugar(tabla)}'
        if sql.startswith("TRUNCATE")
        else f'las filas de "{tabla}" no se borran: {en_su_lugar(tabla)}'
    )
    assert "03_Datos_v1.md" in causa.hint and "carta." not in causa.hint
    return tabla


async def _filas(
    sesion: AsyncSession | AsyncConnection, *, sin: frozenset[str] | set[str] = frozenset()
) -> dict[str, int]:
    return {
        tabla: await _uno(sesion, f"SELECT count(*) FROM {tabla}")
        for tabla in sorted(SIN_VACIADO - sin)
    }


CONFIRMAR = (
    "UPDATE orden_personal SET estado = 'confirmada', bloqueada = true, confirmada_en = now() "
    "WHERE id = :o"
)


async def _otra_invariante(sesion: AsyncSession, sql: str, dice: str, **p: object) -> None:
    """Corre `sql` y comprueba que lo rechaza una invariante de las de antes (clase 23)."""
    with pytest.raises(IntegrityError, match=dice):
        async with sesion.begin_nested():
            await sesion.execute(text(sql), p)


# ---------------------------------------------------------------------------
# 1 · Toda tabla está clasificada, y las que llevan candado lo tienen
# ---------------------------------------------------------------------------


async def test_toda_tabla_esta_clasificada(sesion: AsyncSession) -> None:
    """Una tabla nueva rompe esto hasta que alguien decide si guarda historial. `compare_metadata`
    no ve los disparadores: sin esta prueba, olvidarlos no se notaría."""
    en_la_base = set(
        await sesion.scalars(
            text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"),
        )
    ) - {"alembic_version"}
    clasificadas = [*SE_DAN_DE_BAJA, *SON_HISTORIAL, *SOLO_EL_VACIADO, *SIN_CANDADO]
    assert len(clasificadas) == len(set(clasificadas))  # cada una en una sola lista
    assert set(clasificadas) == en_la_base == set(Base.metadata.tables)
    assert all(motivo.strip() for motivo in (SOLO_EL_VACIADO | SIN_CANDADO).values())
    # «Se dan de baja» sólo si de verdad tienen con qué.
    for tabla in CON_CANDADO:
        con_baja = {"activo", "activa"} & set(Base.metadata.tables[tabla].columns.keys())
        assert bool(con_baja) == (tabla in SE_DAN_DE_BAJA), tabla


async def test_cada_tabla_tiene_encendidos_los_disparadores_que_le_tocan(
    sesion: AsyncSession,
) -> None:
    filas = await sesion.execute(
        text(
            "SELECT c.relname, t.tgname, t.tgenabled::text FROM pg_trigger t "
            "JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid "
            "WHERE NOT t.tgisinternal AND p.proname = 'fn_sin_borrado_fisico'"
        )
    )
    assert {tuple(f) for f in filas} == (
        {(tabla, f"tr_borrado_{tabla}", "O") for tabla in CON_CANDADO}
        | {(tabla, f"tr_vaciado_{tabla}", "O") for tabla in SIN_VACIADO}
    )


def test_la_lista_de_tablas_esta_en_el_plan() -> None:
    """03 §5 dice de cada tabla si lleva candado y por qué: que no se quede atrás."""
    plan = (RAIZ / "docs" / "plan" / "03_Datos_v1.md").read_text("utf-8")
    seccion = plan.split("### 5.1 ", 1)[1].split("\n---\n", 1)[0]
    con, resto = seccion.split("**Sólo contra el vaciado**", 1)
    vaciado, sin = resto.split("**Sin candado**", 1)
    assert set(re.findall(r"^\| `(\w+)`", con, re.M)) == CON_CANDADO
    assert set(re.findall(r"^\| `(\w+)`", vaciado, re.M)) == set(SOLO_EL_VACIADO)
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
    for tabla in sorted(SIN_VACIADO):
        if tabla in CON_CANDADO:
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
    primero el de INV-4 (orden alfabético), que dice qué hacer. Y una marca borrada a mano se
    rechaza también con la puerta abierta: sólo se va con su sesión (ADR-017 punto 11)."""
    ids = await _poblar(sesion)
    await sesion.execute(text(CONFIRMAR), {"o": ids["orden"]})
    for tabla in ("orden_personal", "marca_ciclo"):
        assert await _rechazo(sesion, f"DELETE FROM {tabla}") == tabla
    async with borrado_fisico(sesion):
        await _otra_invariante(sesion, "DELETE FROM marca_ciclo", "marca")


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


async def test_un_item_no_se_lleva_el_rastro_de_quien_paso_la_cuenta(sesion: AsyncSession) -> None:
    """`item_orden` se borra fila por fila, y su cascada se detiene en `movimiento_cargo`."""
    ids = await _poblar(sesion)
    borrar = "DELETE FROM item_orden WHERE id = :i"
    assert await _rechazo(sesion, borrar, i=ids["item"]) == "movimiento_cargo"


async def test_un_usuario_que_ya_no_opera_nada_tampoco_se_borra(sesion: AsyncSession) -> None:
    """Sin su puesto (pasó a otra cuenta) ninguna cascada lo detendría, y quedarían sin firma la
    comanda que atendió y la marca que dejó. Con la puerta sale, y lo que firmó se queda."""
    ids = await _poblar(sesion)
    otra = await fabricas.crear_usuario(sesion)
    await sesion.flush()
    p = {"u": ids["usuario"], "o": otra.id, "s": ids["sesion"], "r": ids["restaurante"]}
    for sql in (
        "UPDATE comanda SET estado = 'atendida', atendida_en = now(), "
        "atendida_por_usuario_id = :u WHERE sesion_id = :s",
        "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor, autor_usuario_id) "
        "VALUES (:r, :s, 'todo_bien', 'operador', :u)",
        "UPDATE operador_restaurante SET usuario_id = :o WHERE usuario_id = :u",
    ):
        await sesion.execute(text(sql), p)
    borrar = "DELETE FROM usuario WHERE id = :u"
    firmadas = (
        "SELECT (SELECT count(*) FROM comanda WHERE atendida_por_usuario_id IS NOT NULL) "
        "+ (SELECT count(*) FROM marca_ciclo WHERE autor_usuario_id IS NOT NULL)"
    )
    antes = await _filas(sesion)
    assert await _rechazo(sesion, borrar, u=ids["usuario"]) == "usuario"
    assert await _uno(sesion, firmadas) == 2
    async with borrado_fisico(sesion):
        # Retiene a su cuenta (`RESTRICT`, T-4.116): quien la borre borra antes lo que aceptó.
        await sesion.execute(
            text("DELETE FROM aceptacion_terminos WHERE usuario_id = :u"), {"u": ids["usuario"]}
        )
        await sesion.execute(text(borrar), {"u": ids["usuario"]})
    assert await _uno(sesion, firmadas) == 0
    menos_una = {tabla: antes[tabla] - 1 for tabla in ("usuario", "aceptacion_terminos")}
    assert await _filas(sesion) == antes | menos_una


async def test_con_la_puerta_la_cascada_se_lleva_todo_lo_suyo(sesion: AsyncSession) -> None:
    ids = await _poblar(sesion)
    otro = await _poblar(sesion)
    async with borrado_fisico(sesion):
        # `item_orden.platillo_id` y la aceptación son RESTRICT: primero sus sesiones y lo que
        # aceptó, como la semilla.
        for sql in (
            "DELETE FROM sesion_grupal WHERE restaurante_id = :r",
            "DELETE FROM aceptacion_terminos WHERE restaurante_id = :r",
            "DELETE FROM restaurante WHERE id = :r",
        ):
            await sesion.execute(text(sql), {"r": ids["restaurante"]})
    for tabla in ("mesa", "platillo", "operador_restaurante", "comanda", "marca_ciclo"):
        quedan = await sesion.scalars(text(f"SELECT DISTINCT restaurante_id FROM {tabla}"))
        assert ids["restaurante"] not in set(quedan), tabla
    # El otro restaurante sigue entero, y la puerta ya se cerró en la misma transacción.
    assert await _rechazo(sesion, "DELETE FROM mesa WHERE id = :m", m=otro["mesa"]) == "mesa"


# ---------------------------------------------------------------------------
# 4 · INV-3: con la puerta sale lo confirmado; sin ella, ni un ítem que ya fue a la cocina
# ---------------------------------------------------------------------------


async def _mesa_vivida(sesion: AsyncSession, mesa: Mesa, platillo_id: UUID) -> UUID:
    """Una mesa con todo lo que puede llevar, hecha con los servicios de verdad: dos rondas (una
    servida; la otra atendida y con un ítem cancelado), una cuenta que pasó a otra persona, otra
    cerrada con su pago validado, una orden confirmada que espera a los demás y una que se arma.
    Regresa la sesión."""
    rid = mesa.restaurante_id
    dueno_id = await sesion.scalar(
        select(OperadorRestaurante.usuario_id).where(OperadorRestaurante.restaurante_id == rid)
    )
    persona_id = await sesion.scalar(
        select(PersonalRestaurante.id).where(PersonalRestaurante.restaurante_id == rid).limit(1)
    )
    assert dueno_id is not None and persona_id is not None
    dueno = AutorPersonal(usuario_id=dueno_id)
    llaves_de_prueba.duenos[rid] = dueno  # si no, la llave la daría un dueño creado para eso
    aparato_id = (await autorizar(sesion, rid))[0].id
    grupo = await mesa_con_ronda(sesion, mesa, platillo_id, 3, servir=False)
    s = grupo.sesion_id
    ana, beto, caro = grupo.comensales
    primera = (await comandas_de(sesion, s))[0].id
    await comanda.atender(sesion, rid, primera, persona_id, aparato_id=aparato_id)
    await comanda.servir(sesion, rid, primera, None, usuario_id=dueno_id)
    for quien in (ana, beto):
        await orden.agregar(sesion, quien, platillo_id)
        await orden.agregar(sesion, quien, platillo_id)
    for quien in (ana, beto):
        await orden.confirmar(sesion, quien)
    segunda = (await comandas_de(sesion, s))[1].id
    item = await _uno(
        sesion,
        "SELECT i.id FROM item_orden i JOIN comanda_orden co ON co.orden_id = i.orden_id "
        "WHERE co.comanda_id = :c LIMIT 1",
        c=segunda,
    )
    await correcciones.cancelar_item(sesion, rid, s, item, dueno)
    await comanda.atender(sesion, rid, segunda, persona_id, aparato_id=aparato_id)
    await correcciones.pasar_cuenta(sesion, rid, s, beto.miembro_id, ana.miembro_id, dueno)
    await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=1000)
    await ciclo.validar_pago(sesion, rid, s, ana.miembro_id, dueno)
    dani = await comensal(sesion, mesa)
    for quien in (caro, dani):
        await orden.agregar(sesion, quien, platillo_id)
    await orden.confirmar(sesion, dani)
    return s


ESTADOS = (
    "SELECT array_agg(o.estado || CASE WHEN co.orden_id IS NULL THEN '' ELSE '+comanda' END "
    "ORDER BY o.estado) FROM orden_personal o "
    "LEFT JOIN comanda_orden co ON co.orden_id = o.id WHERE o.sesion_id = :s"
)


async def _vivida(sesion: AsyncSession) -> tuple[UUID, UUID]:
    """`_mesa_vivida` en un restaurante propio, comprobada: si un día deja de llevar algo de lo que
    dice, las pruebas que la usan no lo callan. Regresa el restaurante y la sesión."""
    r = await fabricas.crear_restaurante(sesion)
    await fabricas.crear_operador(sesion, r)
    await fabricas.crear_personal(sesion, r)
    mesa = await fabricas.crear_mesa(sesion, r)
    platillo = await fabricas.crear_platillo(sesion, r, await fabricas.crear_categoria(sesion, r))
    await sesion.commit()
    s = await _mesa_vivida(sesion, mesa, platillo.id)
    assert await _uno(sesion, ESTADOS, s=s) == ["armando", "confirmada"] + ["enviada+comanda"] * 5
    for de_donde, cuantos in (
        ("comanda WHERE estado = 'atendida'", 1),
        ("comanda WHERE estado = 'servida'", 1),
        ("miembro_sesion WHERE pago_validado_en IS NOT NULL", 1),
        ("movimiento_cargo WHERE tipo = 'pasar_cuenta'", 1),
    ):
        hay = await _uno(sesion, f"SELECT count(*) FROM {de_donde} AND sesion_id = :s", s=s)
        assert hay >= cuantos, de_donde
    return r.id, s


async def test_con_la_puerta_sale_una_sesion_con_todo_su_historial(sesion: AsyncSession) -> None:
    """Lo que necesitan la semilla, la purga de 24 meses y la baja de un restaurante: una sesión
    con órdenes confirmadas, comandas, movimientos y pagos. Sin la puerta no se mueve una fila."""
    r, s = await _vivida(sesion)
    otra = await _poblar(sesion)
    antes = await _filas(sesion)
    borrar = "DELETE FROM sesion_grupal WHERE id = :s"
    assert await _rechazo(sesion, borrar, s=s) == "sesion_grupal"
    assert await _filas(sesion) == antes
    async with borrado_fisico(sesion):
        await sesion.execute(text(borrar), {"s": s})
        await sesion.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": r})
    for tabla in ("miembro_sesion", "orden_personal", "comanda", "marca_ciclo", "movimiento_cargo"):
        quedan = await sesion.scalars(text(f"SELECT DISTINCT sesion_id FROM {tabla}"))
        assert set(quedan) == {otra["sesion"]}, tabla
    assert await _uno(sesion, "SELECT count(*) FROM item_orden") == 2  # los del otro


async def test_la_puerta_abre_los_borrados_de_inv_3_y_nada_mas(sesion: AsyncSession) -> None:
    """Con la puerta, una orden confirmada y sus ítems se borran también uno a uno; meterle un
    ítem, cambiarlo o deshacer una cancelación se rechaza igual que sin ella."""
    _, s = await _vivida(sesion)
    confirmado = "orden_id IN (SELECT id FROM orden_personal WHERE sesion_id = :s AND bloqueada)"
    async with borrado_fisico(sesion):
        for sql in (
            f"UPDATE item_orden SET cantidad = 2 WHERE {confirmado}",
            "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
            f"SELECT orden_id, platillo_id, 1, 1 FROM item_orden WHERE {confirmado}",
            "UPDATE item_orden SET estado = 'vigente', cancelado_en = NULL, "
            f"cancelado_por_usuario_id = NULL WHERE estado <> 'vigente' AND {confirmado}",
        ):
            await _otra_invariante(sesion, sql, "INV-3", s=s)
        await sesion.execute(text(f"DELETE FROM item_orden WHERE {confirmado}"), {"s": s})
        await sesion.execute(
            text("DELETE FROM orden_personal WHERE sesion_id = :s AND bloqueada"), {"s": s}
        )
    assert await _uno(sesion, ESTADOS, s=s) == ["armando"]


async def test_sin_la_puerta_no_se_borra_un_item_confirmado(sesion: AsyncSession) -> None:
    """INV-3 sigue como estaba para quien no la abre, también antes de que salga la comanda. A la
    orden la detiene antes INV-4; si alguien apagara ese candado, quedaría el de INV-3."""
    ids = await _poblar(sesion)
    await sesion.execute(text(CONFIRMAR), {"o": ids["orden"]})
    borrar = "DELETE FROM item_orden WHERE id = :i"
    await _otra_invariante(sesion, borrar, "La orden está confirmada", i=ids["item"])
    await sesion.execute(
        text("ALTER TABLE orden_personal DISABLE TRIGGER tr_borrado_orden_personal")
    )
    borrar = "DELETE FROM orden_personal WHERE id = :o"
    await _otra_invariante(sesion, borrar, "La orden está confirmada", o=ids["orden"])


async def test_lo_que_ya_fue_en_una_comanda_no_se_borra_aunque_se_desbloquee_su_orden(
    sesion: AsyncSession,
) -> None:
    """Dos sentencias a mano (devolver la orden a `armando` y borrar) se llevaban lo servido. La
    aplicación no pasa por ahí: sólo vuelve a `armando` una orden que todavía no tiene comanda."""
    ids = await _poblar(sesion)
    borrar = "DELETE FROM item_orden WHERE id = :i"
    # La orden de Beto está en `armando`, sin bloquear, y su comanda ya salió.
    await _otra_invariante(sesion, borrar, "ya fue en una comanda", i=ids["enviado"])
    async with borrado_fisico(sesion):
        await sesion.execute(text(borrar), {"i": ids["enviado"]})
        await sesion.execute(text("DELETE FROM movimiento_cargo"))
    # Lo que de verdad se arma se quita como siempre, y su reparto se va con él.
    await sesion.execute(text(borrar), {"i": ids["item"]})
    assert await _uno(sesion, "SELECT count(*) FROM reparto_cargo") == 0


# ---------------------------------------------------------------------------
# 5 · La puerta vale para una transacción y no se queda en la conexión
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


async def test_un_item_confirmado_tambien_cierra_el_set_a_secas(pool: AsyncEngine) -> None:
    """`item_orden` no lleva el candado de INV-4: a él lo deja pasar INV-3, que cierra igual."""
    fabrica = async_sessionmaker(pool, expire_on_commit=False)
    async with fabrica() as s:
        ids = await _poblar(s)
        await s.commit()
    try:
        async with fabrica() as s:
            await s.execute(text(ABRIR_MAL))
            await s.execute(text("DELETE FROM item_orden WHERE id = :i"), {"i": ids["enviado"]})
            await s.commit()
        async with fabrica() as s:
            assert await _rechazo(s, "DELETE FROM mesa WHERE id = :m", m=ids["mesa"]) == "mesa"
    finally:
        async with fabrica() as s:
            async with borrado_fisico(s):
                await s.execute(  # retiene a su restaurante y a su cuenta
                    text("DELETE FROM aceptacion_terminos WHERE restaurante_id = :x"),
                    {"x": ids["restaurante"]},
                )
                for tabla, cual in (
                    ("sesion_grupal", "sesion"),
                    ("restaurante", "restaurante"),
                    ("usuario", "usuario"),
                ):
                    await s.execute(text(f"DELETE FROM {tabla} WHERE id = :x"), {"x": ids[cual]})
                await s.execute(  # sin llave foránea: no cae con su restaurante
                    text("DELETE FROM baja_restaurante WHERE restaurante_id = :x"),
                    {"x": ids["restaurante"]},
                )
            await s.commit()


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

# Son vigilancias de texto (03 §5.1): contra un descuido, no contra quien arma el nombre a trozos.

# Archivo → por qué nombra la llave. Todo lo demás de estas carpetas, ninguno.
NOMBRAN_LA_PUERTA = {
    "migrations/versions/0015_sin_borrado_fisico.py": "define la puerta",
    "migrations/versions/0018_baja_de_un_restaurante.py": "pone los disparadores de su tabla",
    "migrations/versions/0032_aceptacion_terminos.py": "pone los disparadores de su tabla",
    "scripts/seed.py": "borra y recrea «La Ceiba», sólo con ENTORNO=desarrollo",
    "tests/borrado_pruebas.py": "el único ayudante de las pruebas",
    "tests/integration/test_fotos_sin_uso.py": "borra al dueño que confirmó para sus pruebas",
    "tests/integration/test_borrado_fisico.py": "prueba la puerta misma",
    "tests/unit/test_modelos.py": "sube y baja la migración 0015",
}
CARPETAS = (
    ".github",
    "app",
    "deploy",
    "frontend/scripts",
    "frontend/src",
    "migrations",
    "pruebas",
    "scripts",
    "tests",
)
EXTENSIONES = {".py", ".sql", ".sh", ".mjs", ".js", ".ts", ".tsx", ".yml", ".yaml"}
RODEOS = re.compile(
    r"\b(?:fn_sin_)?borrado_fisico\b|session_replication_role|DISABLE\s+TRIGGER", re.IGNORECASE
)
# Las pruebas sí usan el ayudante: importarlo y abrir su bloque no es escribir la llave.
AYUDANTE = re.compile(
    r"^from tests\.borrado_pruebas import [\w, ]+$|\basync with borrado_fisico\(", re.MULTILINE
)


def _archivos(carpeta: str) -> list[Path]:
    return [
        ruta
        for ruta in sorted((RAIZ / carpeta).rglob("*"))
        if ruta.suffix in EXTENSIONES and "node_modules" not in ruta.parts
    ]


def _nombra_la_puerta(archivo: str, texto: str) -> bool:
    if archivo.startswith("tests/"):
        texto = AYUDANTE.sub("", texto)
    return RODEOS.search(texto) is not None


def test_nadie_mas_nombra_la_puerta_ni_apaga_los_disparadores() -> None:
    """`app/` no la abre nunca. La purga de 24 meses y la baja de un restaurante, cuando existan,
    entran aquí con su motivo."""
    vistos = {
        archivo
        for carpeta in CARPETAS
        for ruta in _archivos(carpeta)
        if _nombra_la_puerta(archivo := str(ruta.relative_to(RAIZ)), ruta.read_text("utf-8"))
    }
    assert vistos == set(NOMBRAN_LA_PUERTA)
    assert not [archivo for archivo in NOMBRAN_LA_PUERTA if archivo.startswith("app/")]


@pytest.mark.parametrize(
    ("archivo", "texto"),
    [
        ("app/services/ciclo.py", "PUERTA = 'borrado_fisico'\nsql = f'SET LOCAL carta.{PUERTA}'"),
        ("app/services/ciclo.py", "from tests.borrado_pruebas import borrado_fisico"),
        (".github/workflows/ci.yml", "run: psql -c \"SET carta.borrado_fisico = 'si'\""),
        ("tests/integration/test_x.py", "text(\"SET LOCAL carta.borrado_fisico = 'si'\")"),
        ("scripts/x.py", "ALTER TABLE mesa disable trigger user"),
    ],
)
def test_la_vigilancia_de_la_puerta_ve(archivo: str, texto: str) -> None:
    assert _nombra_la_puerta(archivo, texto)


# `sesion.delete(objeto)`: la tabla no se lee en el código, así que se dice aquí.
OBJETOS_BORRADOS = {
    ("app/services/orden.py", "item"): "item_orden",
    ("app/services/correcciones.py", "fila"): "reparto_cargo",
}
BORRA_EN_SQL = re.compile(
    r'(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:ONLY\s+)?(?:"?public"?\.)?"?(\w+)\b"?(?!\s*,)',
    re.IGNORECASE,
)


def _tabla_de(nodo: ast.expr) -> str | None:
    """`Modelo`, `models.Modelo` o `Modelo.__table__` → su tabla."""
    if isinstance(nodo, ast.Attribute) and nodo.attr == "__table__":
        return _tabla_de(nodo.value)
    nombre = getattr(nodo, "id", None) or getattr(nodo, "attr", None)
    tabla = getattr(getattr(models, str(nombre), None), "__tablename__", None)
    return str(tabla) if tabla else None


def _borrados_en_texto(texto: str) -> Iterator[str | None]:
    """Las tablas que borra una cadena con SQL; `None` por cada borrado que no se entiende."""
    if texto.strip().upper() == "DELETE":  # el método de HTTP
        return
    for palabra in re.finditer(r"\b(?<!ON )(?:DELETE|TRUNCATE)\b", texto, re.IGNORECASE):
        leido = BORRA_EN_SQL.match(texto, palabra.start())
        tabla = leido[1].lower() if leido else None
        yield tabla if tabla in Base.metadata.tables else None


def _borrados(archivo: str, codigo: str) -> tuple[set[str], list[str]]:
    """Las tablas de las que un archivo borra filas, y los borrados cuya tabla no se puede leer.

    Mira el árbol del código, sin comentarios ni docstrings: toda llamada a `delete`
    (`delete(Modelo)`, `sesion.delete(objeto)`, `Modelo.__table__.delete()`), el nombre `delete`
    pasado de mano en mano y toda cadena con `DELETE` o `TRUNCATE`."""
    nodos = list(ast.walk(ast.parse(codigo)))
    llamadas = {id(n.func): n for n in nodos if isinstance(n, ast.Call)}
    sueltas = {id(n.value) for n in nodos if isinstance(n, ast.Expr)}  # docstrings
    en_f = {id(v) for n in nodos if isinstance(n, ast.JoinedStr) for v in n.values}
    tablas: set[str] = set()
    sin_leer: list[str] = []

    def anotar(nodo: ast.AST, tabla: str | None) -> None:
        if tabla is None:
            sin_leer.append(f"{archivo}:{getattr(nodo, 'lineno', '?')}: {ast.unparse(nodo)[:80]}")
        else:
            tablas.add(tabla)

    for n in nodos:
        if isinstance(n, ast.ImportFrom):
            if any(alias.name == "delete" and alias.asname for alias in n.names):
                anotar(n, None)
        elif isinstance(n, ast.Constant) and isinstance(n.value, str):
            if id(n) not in sueltas and id(n) not in en_f:
                for tabla in _borrados_en_texto(n.value):
                    anotar(n, tabla)
        elif isinstance(n, ast.JoinedStr):
            partes = [str(v.value) if isinstance(v, ast.Constant) else "{}" for v in n.values]
            for tabla in _borrados_en_texto("".join(partes)):
                anotar(n, tabla)
        elif getattr(n, "id", getattr(n, "attr", None)) in {"delete", "delete_all"}:
            de = n.value if isinstance(n, ast.Attribute) else None
            if isinstance(de, ast.Name) and de.id == "router":
                continue  # `@router.delete("/…")`: el método de HTTP
            llamada = llamadas.get(id(n))
            que = (llamada.args[0] if llamada.args else de) if llamada else None
            conocido = OBJETOS_BORRADOS.get((archivo, ast.unparse(que))) if que else None
            anotar(llamada or n, conocido or (_tabla_de(que) if que else None))
    return tablas, sin_leer


def test_la_aplicacion_solo_borra_de_tablas_sin_candado() -> None:
    """El inventario de los borrados de `app/` y `scripts/`: uno nuevo sobre una tabla con historial
    falla aquí antes que en producción con un 500. También uno cuya tabla no se pueda leer: se
    escribe de otra forma o se dice en `OBJETOS_BORRADOS`."""
    borradas: dict[str, set[str]] = {}
    sin_leer: list[str] = []
    for ruta in [*_archivos("app"), *_archivos("scripts")]:
        if ruta.suffix == ".py":
            archivo = str(ruta.relative_to(RAIZ))
            tablas, dudas = _borrados(archivo, ruta.read_text("utf-8"))
            sin_leer += dudas
            if tablas:
                borradas[archivo] = tablas
    assert sin_leer == []
    assert {archivo: t for archivo, t in borradas.items() if archivo.startswith("app/")} == {
        "app/core/idempotencia.py": {"clave_idempotencia"},
        "app/services/alertas.py": {"aviso_comanda"},
        "app/services/analitica.py": {"visita_analitica", "conteo_platillo_dia", "lote_analitica"},
        "app/services/aparatos.py": {"codigo_aparato", "pase_aparato"},
        "app/services/ciclo.py": {"item_orden"},
        "app/services/correo_comprobado.py": {"comprobacion_correo"},
        "app/services/correcciones.py": {"item_orden", "reparto_cargo"},
        "app/services/derechos.py": {  # lo de una persona que lo pide (T-4.108)
            "clave_idempotencia",
            "comprobacion_correo",
            "evento_analitica",
            "lote_analitica",
            "solicitud_entrada",
            "suscripcion_aviso",
            "visita_analitica",
        },
        "app/services/entrada.py": {"solicitud_entrada"},
        "app/services/fotos_sin_uso.py": {"foto_por_borrar"},
        "app/services/orden.py": {"item_orden"},
        "app/services/purga_importaciones.py": {"importacion_menu"},
        "app/services/telefonos_dueno.py": {"suscripcion_aviso", "intento_aviso"},
        "app/services/telefonos_personal.py": {"suscripcion_personal"},
    }
    assert {a for a, tablas in borradas.items() if tablas & CON_CANDADO} == {"scripts/seed.py"}


@pytest.mark.parametrize(
    ("codigo", "tabla"),
    [
        ("await s.execute(delete(Mesa).where(Mesa.id == x))", "mesa"),
        ("await s.execute(sa.delete(models.Mesa))", "mesa"),
        ("await s.execute(Mesa.__table__.delete())", "mesa"),
        ("await s.execute(delete(Mesa.__table__))", "mesa"),
        ("await s.execute(text('delete from mesa'))", "mesa"),
        ("await s.execute(text('DELETE FROM \"sesion_grupal\" WHERE id = :x'))", "sesion_grupal"),
        ("await s.execute(text('DELETE FROM ONLY comanda'))", "comanda"),
        ("await s.execute(text('DELETE FROM public.comanda'))", "comanda"),
        ("await s.execute(text('truncate table comanda cascade'))", "comanda"),
        ("await s.execute(text(f'DELETE FROM mesa WHERE id IN ({ids})'))", "mesa"),
        # Los que no se pueden leer: fallan en vez de pasar en silencio.
        ("await s.execute(text(f'DELETE FROM {tabla}'))", None),
        ("await s.execute(text('DELETE FROM ' + tabla))", None),
        ("await s.execute(text('TRUNCATE item_orden, comanda'))", None),
        ("await s.execute(text('MERGE INTO mesa USING x ON y WHEN MATCHED THEN DELETE'))", None),
        ("await s.execute(delete(modelo))", None),
        ("await db.delete(mesa)", None),
        ("await db.delete_all([mesa])", None),
        ("db.query(Mesa).delete()", None),
        ("borrar = partial(delete, Mesa)", None),
        ("from sqlalchemy import delete as quitar", None),
        ("mesas = relationship(cascade='all, delete-orphan')", None),
    ],
)
def test_el_inventario_ve(codigo: str, tabla: str | None) -> None:
    tablas, sin_leer = _borrados("app/services/nuevo.py", codigo)
    assert (tablas, len(sin_leer)) == (({tabla}, 0) if tabla else (set(), 1))


def test_el_inventario_no_confunde_lo_que_no_borra() -> None:
    codigo = '''
"""Quitar es `activo = false`, nunca `DELETE`."""
METODOS = ("GET", "DELETE")
@router.delete("/platillos/{platillo_id}")
async def baja() -> None:
    """Aquí no se hace `DELETE FROM mesa`."""
    fk = "FOREIGN KEY (mesa_id) REFERENCES mesa ON DELETE CASCADE"
    respuesta.delete_cookie("carta_personal")
'''
    assert _borrados("app/api/x.py", codigo) == (set(), [])


# ---------------------------------------------------------------------------
# 6 · La migración: con datos, en los dos sentidos y sin estorbar
# ---------------------------------------------------------------------------


async def _revision(conexion: AsyncConnection) -> str:
    return str(await _uno(conexion, "SELECT version_num FROM alembic_version"))


@pytest.mark.timeout(180)  # siembra tres veces y corre Alembic cuatro
async def test_sube_y_baja_sobre_la_semilla_y_la_semilla_se_repite(
    url_bd: str, almacen: assets.AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`upgrade` y `downgrade` sobre una base con la semilla no tocan una fila, y volver a sembrar
    ya con el candado borra y recrea todo, dos veces, también lo que se confirmó, se cocinó y se
    pagó en medio."""
    monkeypatch.setattr(settings, "ENTORNO", "desarrollo")  # la CI corre con otro
    async with base_desechable(url_bd, "borrado") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)
        try:
            # La semilla de hoy pide el esquema de hoy (`foto_por_borrar`, 0016): se siembra en
            # `head` y se baja, como quedaría una base de antes con esos datos.
            alembic("upgrade", "head", url=url)
            async with fabrica() as s:
                await seed.sembrar(s, almacen)
            alembic("downgrade", ANTERIOR, url=url)
            async with motor.connect() as c:
                antes = await _filas(c, sin=DESPUES)
            assert antes["restaurante"] == 1 and antes["platillo"] == 22
            alembic("upgrade", "head", url=url)
            async with motor.connect() as c:
                assert await _filas(c, sin=DESPUES) == antes
                assert await _rechazo(c, "DELETE FROM restaurante") == "restaurante"
            for _ in range(2):
                async with fabrica() as s:
                    await _alguien_cena_en_la_ceiba(s)
                    await seed.sembrar(s, almacen)
                async with motor.connect() as c:
                    assert await _filas(c, sin=DESPUES) == antes
            alembic("downgrade", ANTERIOR, url=url)
            async with motor.connect() as c:
                assert await _filas(c, sin=DESPUES) == antes
                await c.execute(text("DELETE FROM restaurante"))  # como antes de 0015
                await c.rollback()
            alembic("upgrade", "head", url=url)
            async with motor.connect() as c:
                assert await _rechazo(c, "DELETE FROM restaurante") == "restaurante"
        finally:
            await motor.dispose()


async def _alguien_cena_en_la_ceiba(sesion: AsyncSession) -> None:
    """Lo que la semilla tiene que llevarse: `_mesa_vivida` en la primera mesa de «La Ceiba»."""
    mesa = await sesion.scalar(select(Mesa).order_by(Mesa.numero).limit(1))
    platillo_id = await sesion.scalar(select(Platillo.id).where(Platillo.disponible).limit(1))
    assert mesa is not None and platillo_id is not None
    s = await _mesa_vivida(sesion, mesa, platillo_id)
    assert "confirmada" in await _uno(sesion, ESTADOS, s=s)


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
                "SELECT count(*) FROM pg_locks WHERE NOT granted "
                "AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) "
                "AND mode IN ('ShareRowExclusiveLock', 'AccessExclusiveLock')"
            )
        )
        await mira.rollback()
        if esperando:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("la migración no llegó a esperar ninguna tabla")


async def _espera_sin_llevar_nada(mira: AsyncConnection, tabla: str, modo: str) -> bool:
    """Si la migración llega a esperar `tabla` en `modo` sin tener tomada ninguna otra con candado
    (en ninguno de los dos modos que usa)."""
    for _ in range(600):
        fila = (
            await mira.execute(
                text(
                    "SELECT count(*) FILTER (WHERE NOT granted AND mode = :modo "
                    "AND relation = to_regclass(:t)), count(*) FILTER (WHERE granted) "
                    "FROM pg_locks WHERE mode IN ('ShareRowExclusiveLock', 'AccessExclusiveLock') "
                    "AND relation = ANY(CAST(:x AS regclass[]))"
                ),
                {"t": tabla, "x": sorted(SIN_VACIADO - DESPUES), "modo": modo},
            )
        ).one()
        await mira.rollback()
        if tuple(fila) == (1, 0):
            return True
        await asyncio.sleep(0.01)
    return False


async def test_la_bajada_espera_a_quien_lee_sin_llevar_nada(url_bd: str) -> None:
    """Quitar un disparador pide `ACCESS EXCLUSIVE`, que espera también a quien sólo lee. Con los
    candados de la subida, la bajada llegaría a `comanda` con media base ya tomada y nadie podría
    ni leer el menú hasta que esa consulta acabara."""
    async with base_desechable(url_bd, "lector") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", REVISION, url=url)
            async with motor.connect() as lee, motor.connect() as mira:
                await lee.execute(text("SELECT count(*) FROM comanda"))
                migracion = asyncio.create_task(
                    asyncio.to_thread(_migrar, url, "10s", "downgrade", ANTERIOR)
                )
                espera_sola = await _espera_sin_llevar_nada(mira, "comanda", "AccessExclusiveLock")
                await lee.rollback()
                resultado = await migracion
            assert espera_sola
            assert resultado.returncode == 0, resultado.stderr
            async with motor.connect() as c:
                assert await _revision(c) == ANTERIOR
        finally:
            await motor.dispose()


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
                ids = await _poblar(c, sin=DESPUES)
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


def _candados(modo: str) -> str:
    """El `SQL_CANDADOS` de la migración, para dos tablas: primero `comanda`, después `mesa`."""
    ruta = RAIZ / "migrations" / "versions" / f"{REVISION}.py"
    especificacion = importlib.util.spec_from_file_location(REVISION, ruta)
    assert especificacion is not None and especificacion.loader is not None
    migracion = importlib.util.module_from_spec(especificacion)
    especificacion.loader.exec_module(migracion)
    return str(migracion.SQL_CANDADOS.format(tablas="'comanda', 'mesa'", modo=modo))


@pytest.fixture
async def sin_autovacuum(url_bd: str) -> AsyncIterator[AsyncEngine]:
    """Una `comanda` y una `mesa` que el autovacuum no visita. En la base común pasa varias veces por
    `comanda` en cada corrida, y a quien está midiendo cuánto espera la migración le alarga la espera
    de 0.8 a 1.5 s, que es justo lo que la migración tiene que hacer (salió en la CI, T-4.47)."""
    async with base_desechable(url_bd, "quieta") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            async with motor.begin() as c:
                for tabla in ("comanda", "mesa"):
                    await c.execute(
                        text(f"CREATE TABLE {tabla} (id int) WITH (autovacuum_enabled = false)")
                    )
            yield motor
        finally:
            await motor.dispose()


async def test_los_intentos_devuelven_el_plazo_de_quien_migra(sesion: AsyncSession) -> None:
    """`SQL_CANDADOS` acorta `lock_timeout` para cada tabla y al terminar lo deja como estaba: las
    revisiones que vengan después suben en la misma transacción."""
    await sesion.execute(text("SET LOCAL lock_timeout = '7s'"))
    await (await sesion.connection()).exec_driver_sql(_candados("ACCESS SHARE"))
    assert await _uno(sesion, "SHOW lock_timeout") == "7s"


async def _espera_en(mira: AsyncConnection, tabla: str, segundos: float) -> bool:
    """Si una sola espera por `tabla` llega a durar eso, mirando 3 s como mucho."""
    for _ in range(300):
        larga = await mira.scalar(
            text(
                "SELECT bool_or(clock_timestamp() - waitstart > make_interval(secs => :s)) "
                "FROM pg_locks WHERE NOT granted AND relation = to_regclass(:t) AND database = "
                "(SELECT oid FROM pg_database WHERE datname = current_database())"
            ),
            {"t": tabla, "s": segundos},
        )
        await mira.rollback()
        if larga:
            return True
        await asyncio.sleep(0.01)
    return False


async def test_a_un_autovacuum_se_le_espera_mas_de_un_segundo(sin_autovacuum: AsyncEngine) -> None:
    """PostgreSQL cancela al autovacuum que estorba cuando la espera pasa de `deadlock_timeout`
    (1 s): con intentos de 800 ms no lo cancelaría nunca. Aquí su candado lo tiene otra conexión.
    A una petición cualquiera no se le espera así: quien escribe se formaría detrás."""
    for modo, espera_larga in (("SHARE UPDATE EXCLUSIVE", True), ("ROW EXCLUSIVE", False)):
        async with (
            sin_autovacuum.connect() as retiene,
            sin_autovacuum.connect() as migra,
            sin_autovacuum.connect() as mira,
        ):
            await retiene.execute(text(f"LOCK TABLE comanda IN {modo} MODE"))
            migracion = asyncio.create_task(migra.exec_driver_sql(_candados("ACCESS EXCLUSIVE")))
            larga = await _espera_en(mira, "comanda", 1.1)
            await retiene.rollback()
            await migracion
            await migra.rollback()
        assert larga is espera_larga, modo


async def test_tras_esperar_a_un_autovacuum_nadie_muere(sin_autovacuum: AsyncEngine) -> None:
    """Quien se formó detrás de la espera larga ya lleva casi su segundo. Si al conseguir la tabla
    la migración fuera por `mesa`, que esa petición tiene, PostgreSQL la mataría (salió con la API
    y los robots: nueve 500). Por eso la suelta, y vuelve a los intentos cortos."""
    async with (
        sin_autovacuum.connect() as vacia,
        sin_autovacuum.connect() as migra,
        sin_autovacuum.connect() as peticion,
        sin_autovacuum.connect() as mira,
    ):
        await vacia.execute(text("LOCK TABLE comanda IN SHARE UPDATE EXCLUSIVE MODE"))
        await peticion.execute(text("LOCK TABLE mesa IN ROW EXCLUSIVE MODE"))
        migracion = asyncio.create_task(migra.exec_driver_sql(_candados("SHARE ROW EXCLUSIVE")))
        assert await _espera_en(mira, "comanda", 0.25)  # el primer intento dura 200 ms
        pide = asyncio.create_task(
            peticion.execute(text("LOCK TABLE comanda IN ROW EXCLUSIVE MODE"))
        )
        await asyncio.sleep(0.75)
        await vacia.rollback()
        await asyncio.sleep(0.6)  # aquí se cumple el segundo de la petición
        await asyncio.wait_for(pide, 1)
        await peticion.rollback()
        await migracion
        await migra.rollback()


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
                await _poblar(c, sin=DESPUES)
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
                assert await _espera_sin_llevar_nada(mira, "comanda", "ShareRowExclusiveLock")
                resultado = await migracion
                await retiene.rollback()
            assert resultado.returncode != 0
            assert "lock timeout" in resultado.stderr and "comanda" in resultado.stderr
            assert espera < 1.5, espera
            async with motor.connect() as c:
                assert await _revision(c) == ANTERIOR
                quedan = await _uno(
                    c,
                    "SELECT count(*) FROM pg_proc "
                    "WHERE proname IN ('fn_sin_borrado_fisico', 'fn_puerta_de_borrado')",
                )
                assert quedan == 0
                await c.execute(text("DELETE FROM llamada_mesero"))  # sigue como antes
                await c.rollback()
        finally:
            await motor.dispose()
