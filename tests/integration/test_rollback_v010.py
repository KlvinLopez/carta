"""T-3.22: paso previo al rollback a `v0.1.0` (`deploy/rollback/v0.1.0.sql`, deploy/README.md §4).

Calvin decidió el 6 de diciembre conservar el rollback a `v0.1.0`. El esquema de `0004` es
compatible con ese código, pero algunas filas de la Fase 3 no: una sesión `cuenta_cerrada` o
`pagada` deja la mesa en 410 para `v0.1.0`. El archivo SQL deja los **datos** en estados que
`v0.1.0` entiende, sin bajar el esquema.

Todo corre en una base desechable con datos **confirmados**: el SQL se aplica como lo haría
Calvin (el archivo tal cual, desde otra conexión) y el código de `v0.1.0` se ejecuta en otro
proceso. Qué estados admite `v0.1.0` no se escribe a mano: se lee de los CHECK de la base en
`0003` (la última migración que conoce `v0.1.0`), en la misma base antes de subirla a `head`.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.core.seguridad import Invitado
from app.db.models import (
    Mesa,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import assets, bajas, fotos_sin_uso, orden
from tests import imagenes_pruebas as img
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.llave_pruebas import entrar_con_llave

ARCHIVO_SQL = RAIZ / "deploy" / "rollback" / "v0.1.0.sql"
ETIQUETA = "v0.1.0"
MIGRACION_DE_V010 = "0003_personal_sesiones_desde"
PIN_HASH = "$argon2id$v=19$m=65536,t=3,p=4$abc$def"
# Los CHECK de 0003 que 0004 amplió y que el archivo SQL corrige. Si una migración nueva
# amplía otro, `test_solo_cambiaron_los_check_que_el_archivo_corrige` falla: hay que ampliar
# el archivo y esta prueba.
CHECKS_CORREGIDOS = {
    ("sesion_grupal", "ck_sesion_grupal_estado"),
    ("miembro_sesion", "ck_miembro_sesion_estado"),
}


# ---------------------------------------------------------------------------
# Lectura del catálogo
# ---------------------------------------------------------------------------


async def _checks(conexion: AsyncConnection) -> dict[tuple[str, str], str]:
    """(tabla, restricción) → expresión del CHECK, tal como la guarda PostgreSQL."""
    filas = (
        await conexion.execute(
            text(
                "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) "
                "FROM pg_constraint WHERE contype = 'c' "
                "AND connamespace = 'public'::regnamespace"
            )
        )
    ).all()
    salida = {}
    for tabla, nombre, definicion in filas:
        expresion = re.fullmatch(r"CHECK \((.*)\)( NOT VALID)?", definicion, re.DOTALL)
        assert expresion, definicion
        salida[(tabla, nombre)] = expresion.group(1)
    return salida


async def _predicado_sesion_viva(conexion: AsyncConnection) -> str:
    """El `WHERE` del índice INV-1 (`uq_sesion_viva_por_mesa`): qué es «viva» para esa versión."""
    definicion = (
        await conexion.execute(
            text("SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_sesion_viva_por_mesa'")
        )
    ).scalar_one()
    predicado = re.search(r" WHERE (.*)$", definicion)
    assert predicado, definicion
    return predicado.group(1)


def _valores(expresion: str) -> set[str]:
    """Los literales de una lista `estado IN (...)` (PostgreSQL la guarda como `= ANY (ARRAY[...])`)."""
    return set(re.findall(r"'([^']*)'::", expresion))


@dataclass
class Escenario:
    url: str
    motor: AsyncEngine
    checks_0003: dict[tuple[str, str], str]
    checks_head: dict[tuple[str, str], str]
    viva_0003: str
    ids: dict[str, Any]
    codigos: dict[str, str]


async def _insertar(conexion: AsyncConnection, sql: str, **p: object) -> Any:
    return (await conexion.execute(text(sql + " RETURNING id"), p)).scalar_one()


async def _datos_fase_3(conexion: AsyncConnection) -> tuple[dict[str, Any], dict[str, str]]:
    """Filas en cada estado que `v0.1.0` no conoce, como las escriben T-3.8, T-3.10 y T-3.11.

    - Mesa A: sesión `cuenta_cerrada` con una persona en cada estado nuevo y una que pide; la
      orden de Ana lleva un platillo que el personal canceló.
    - Mesa B: sesión `pagada`.
    - Mesa C: sesión ya `cerrada` con un comensal `retirado` (también se corrige: el CHECK de
      0003 abarca todas las filas).
    - Mesa C: además, un platillo cancelado por el personal en esa sesión cerrada (no cuenta
      en el aviso: la mesa ya no está viva).
    - Mesa D: sesión `activa` con 11 comensales que ya se fueron y 1 en la mesa (12 filas):
      `v0.1.0` la verá llena.
    - Lo que el archivo **no** debe tocar: mesa E `cancelada` y mesa F `lista_para_enviar`,
      cada una con un comensal `desconectado`; F tiene 12 filas (también llena para `v0.1.0`)
      y la mesa G, `activa`, exactamente 11 (aún no llena: borde del aviso).
    """
    ids: dict[str, Any] = {}
    codigos: dict[str, str] = {}
    r = await _insertar(
        conexion, "INSERT INTO restaurante (nombre, slug) VALUES ('La Ceiba', 'la-ceiba')"
    )
    ids["restaurante"] = r
    platillo = await _insertar(
        conexion,
        "INSERT INTO platillo (restaurante_id, nombre, precio) VALUES (:r, 'Flan', 60)",
        r=r,
    )
    persona = await _insertar(
        conexion,
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:r, 'Marisol', :h)",
        r=r,
        h=PIN_HASH,
    )
    for numero, letra in enumerate("ABCDEFG", start=1):
        codigos[letra] = secrets.token_urlsafe(16)
        ids[f"mesa_{letra}"] = await _insertar(
            conexion,
            "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:r, :n, :c)",
            r=r,
            n=numero,
            c=codigos[letra],
        )

    async def sesion(letra: str, estado: str, extra: str = "") -> Any:
        columnas = f", {extra}" if extra else ""
        valores = ", now()" * len([c for c in extra.split(",") if c.strip()])
        return await _insertar(
            conexion,
            f"INSERT INTO sesion_grupal (mesa_id, restaurante_id, estado{columnas}) "
            f"VALUES (:m, :r, :e{valores})",
            m=ids[f"mesa_{letra}"],
            r=r,
            e=estado,
        )

    async def miembro(sesion_id: Any, alias: str, estado: str, extra: str = "") -> Any:
        columnas = f", {extra}" if extra else ""
        valores = ", now()" * len([c for c in extra.split(",") if c.strip()])
        return await _insertar(
            conexion,
            f"INSERT INTO miembro_sesion (sesion_id, alias, estado{columnas}) "
            f"VALUES (:s, :a, :e{valores})",
            s=sesion_id,
            a=alias,
            e=estado,
        )

    async def platillo_cancelado(sesion_id: Any, miembro_id: Any) -> None:
        """Una orden confirmada con un platillo que el personal canceló (como T-3.11)."""
        orden = await _insertar(
            conexion,
            "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :m)",
            s=sesion_id,
            m=miembro_id,
        )
        item = await _insertar(
            conexion,
            "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, "
            "pedido_por_miembro_id) VALUES (:o, :p, 60, 60, :m)",
            o=orden,
            p=platillo,
            m=miembro_id,
        )
        await conexion.execute(
            text(
                "UPDATE orden_personal SET estado = 'confirmada', bloqueada = true, "
                "confirmada_en = now() WHERE id = :o"
            ),
            {"o": orden},
        )
        await conexion.execute(
            text(
                "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
                "cancelado_por_personal_id = :p WHERE id = :i"
            ),
            {"p": persona, "i": item},
        )

    a = ids["sesion_A"] = await sesion("A", "cuenta_cerrada", "cuenta_cerrada_en")
    ids["ana"] = await miembro(a, "Ana", "cuenta_cerrada", "cuenta_cerrada_en")
    ids["beto"] = await miembro(a, "Beto", "pagada", "cuenta_cerrada_en, pago_validado_en")
    await conexion.execute(
        text(
            "UPDATE miembro_sesion SET propina_centavos = 7200, pago_validado_por_personal_id = :p "
            "WHERE id = :m"
        ),
        {"p": persona, "m": ids["beto"]},
    )
    ids["caro"] = await miembro(a, "Caro", "retirado", "retirado_en")
    ids["dani"] = await miembro(a, "Dani", "flotante")
    ids["eli"] = await miembro(a, "Eli", "activo")
    await platillo_cancelado(a, ids["ana"])

    b = ids["sesion_B"] = await sesion("B", "pagada", "cuenta_cerrada_en, pagada_en")
    ids["fer"] = await miembro(b, "Fer", "pagada", "cuenta_cerrada_en, pago_validado_en")
    await conexion.execute(
        text("UPDATE miembro_sesion SET pago_validado_por_personal_id = :p WHERE id = :m"),
        {"p": persona, "m": ids["fer"]},
    )

    c = ids["sesion_C"] = await sesion("C", "cerrada", "fin")
    ids["gil"] = await miembro(c, "Gil", "retirado", "retirado_en")
    # Historial: una cuenta pagada de una mesa que ya terminó (conserva sus marcas, B2).
    ids["hana"] = await miembro(c, "Hana", "pagada", "cuenta_cerrada_en, pago_validado_en")
    await conexion.execute(
        text("UPDATE miembro_sesion SET pago_validado_por_personal_id = :p WHERE id = :m"),
        {"p": persona, "m": ids["hana"]},
    )
    await platillo_cancelado(c, ids["gil"])

    d = ids["sesion_D"] = await sesion("D", "activa")
    for n in range(11):
        await miembro(d, f"Se fue {n}", "retirado", "retirado_en")
    ids["hugo"] = await miembro(d, "Hugo", "activo")

    e = ids["sesion_E"] = await sesion("E", "cancelada", "fin")
    ids["ivan"] = await miembro(e, "Iván", "desconectado")

    f = ids["sesion_F"] = await sesion("F", "lista_para_enviar")
    ids["juan"] = await miembro(f, "Juan", "desconectado")
    for n in range(11):
        await miembro(f, f"Pide {n}", "activo")

    g = ids["sesion_G"] = await sesion("G", "activa")
    for n in range(10):
        await miembro(g, f"Se fue {n}", "retirado", "retirado_en")
    ids["kari"] = await miembro(g, "Kari", "activo")
    return ids, codigos


@asynccontextmanager
async def _escenario(url_bd: str, sufijo: str) -> AsyncIterator[Escenario]:
    """Base propia: sube a `0003` (lee sus CHECK), sube a `head`, siembra la Fase 3 y confirma."""
    async with base_desechable(url_bd, sufijo) as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", MIGRACION_DE_V010, url=url)
            async with motor.connect() as conexion:
                checks_0003 = await _checks(conexion)
                viva_0003 = await _predicado_sesion_viva(conexion)
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                checks_head = await _checks(conexion)
                ids, codigos = await _datos_fase_3(conexion)
            yield Escenario(url, motor, checks_0003, checks_head, viva_0003, ids, codigos)
        finally:
            await motor.dispose()


async def _correr_sql(motor: AsyncEngine) -> dict[str, int]:
    """El archivo tal cual, en su propia conexión y transacción, como lo pegaría Calvin."""
    sql = ARCHIVO_SQL.read_text(encoding="utf-8")
    async with motor.begin() as conexion:
        fila = (await conexion.exec_driver_sql(sql)).mappings().one()
    return {clave: int(valor) for clave, valor in fila.items()}


async def _violaciones_de_0003(
    conexion: AsyncConnection, checks_0003: dict[tuple[str, str], str]
) -> dict[str, int]:
    """Cuántas filas de hoy rechazaría cada CHECK de `0003`."""
    salida = {}
    for (tabla, nombre), expresion in checks_0003.items():
        n = (
            await conexion.execute(text(f"SELECT count(*) FROM {tabla} WHERE NOT ({expresion})"))
        ).scalar_one()
        if n:
            salida[nombre] = n
    return salida


async def _foto(conexion: AsyncConnection) -> set[tuple[str, ...]]:
    """Cada fila de las dos tablas con su `xmin`: si el SQL reescribe una fila, cambia."""
    filas = (
        await conexion.execute(
            text(
                "SELECT 's', id::text, estado, xmin::text FROM sesion_grupal "
                "UNION ALL SELECT 'm', id::text, estado, xmin::text FROM miembro_sesion"
            )
        )
    ).all()
    return {tuple(f) for f in filas}


# ---------------------------------------------------------------------------
# Pruebas
# ---------------------------------------------------------------------------


async def test_solo_cambiaron_los_check_que_el_archivo_corrige(url_bd: str) -> None:
    """Guarda para el futuro: un CHECK de 0003 que una migración nueva amplíe (o un tipo
    enumerado con un valor nuevo) es un estado que `v0.1.0` no conoce y que este archivo no
    corrige todavía."""
    async with _escenario(url_bd, "rb_guarda") as e:
        cambiados = {
            clave
            for clave, expresion in e.checks_0003.items()
            if e.checks_head.get(clave) != expresion
        }
        assert cambiados == CHECKS_CORREGIDOS
        # Los datos de la prueba usan cada estado nuevo de cada CHECK corregido.
        async with e.motor.connect() as conexion:
            for tabla, nombre in CHECKS_CORREGIDOS:
                nuevos = _valores(e.checks_head[(tabla, nombre)]) - _valores(
                    e.checks_0003[(tabla, nombre)]
                )
                assert nuevos, nombre
                usados = set(
                    (await conexion.execute(text(f"SELECT DISTINCT estado FROM {tabla}")))
                    .scalars()
                    .all()
                )
                assert nuevos <= usados, f"{nombre}: falta un escenario con {nuevos - usados}"


async def _enumerados(conexion: AsyncConnection) -> dict[str, list[str]]:
    filas = (
        await conexion.execute(
            text(
                "SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid "
                "ORDER BY t.typname, e.enumsortorder"
            )
        )
    ).all()
    salida: dict[str, list[str]] = {}
    for tipo, valor in filas:
        salida.setdefault(tipo, []).append(valor)
    return salida


async def test_ningun_tipo_enumerado_gano_valores_despues_de_0003(url_bd: str) -> None:
    async with base_desechable(url_bd, "rb_enum") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", MIGRACION_DE_V010, url=url)
            async with motor.connect() as conexion:
                antes = await _enumerados(conexion)
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                despues = await _enumerados(conexion)
            for tipo, valores in antes.items():
                assert despues[tipo] == valores, tipo
        finally:
            await motor.dispose()


async def test_deja_solo_estados_de_0003_sin_chocar_y_la_segunda_corrida_no_cambia_nada(
    url_bd: str,
) -> None:
    async with _escenario(url_bd, "rb_datos") as e:
        async with e.motor.connect() as conexion:
            antes = await _violaciones_de_0003(conexion, e.checks_0003)
            miembros_antes = await _estados(conexion, "miembro_sesion")
            sesiones_antes = await _estados(conexion, "sesion_grupal")
        assert set(antes) == {nombre for _, nombre in CHECKS_CORREGIDOS}
        conocidos_miembro = _valores(e.checks_0003[("miembro_sesion", "ck_miembro_sesion_estado")])
        conocidos_sesion = _valores(e.checks_0003[("sesion_grupal", "ck_sesion_grupal_estado")])
        # Hay de lo que el archivo no debe tocar.
        assert {"activo", "desconectado"} <= set(miembros_antes.values())
        assert conocidos_sesion <= set(sesiones_antes.values())

        resumen = await _correr_sql(e.motor)
        assert resumen == {
            "sesiones_reabiertas": 1,  # A
            "mesas_pagadas_cerradas": 1,  # B, como «mesa limpia»
            # Ana, Beto, Caro, Dani, Fer, Gil, Hana, los 11 que se fueron de D y los 10 de G.
            "comensales_a_activo": 28,
            # D (12 filas, activa) y F (12, lista_para_enviar); G con 11 todavía no.
            "mesas_que_v010_vera_llenas": 2,
            # El de Ana; el de la mesa C, ya cerrada, no cuenta.
            "platillos_cancelados_que_v010_cuenta": 1,
        }

        async with e.motor.connect() as conexion:
            # Todo CHECK de 0003 acepta cada fila.
            assert await _violaciones_de_0003(conexion, e.checks_0003) == {}
            # INV-1 con la definición de «viva» de 0003: a lo sumo una por mesa.
            repetidas = (
                await conexion.execute(
                    text(
                        f"SELECT mesa_id FROM sesion_grupal WHERE {e.viva_0003} "
                        "GROUP BY mesa_id HAVING count(*) > 1"
                    )
                )
            ).all()
            assert repetidas == []
            # Cada sesión que v0.1.0 ya entendía queda igual; `pagada` pasa a `cerrada` (como
            # «mesa limpia», enmienda de la ronda de T-3.8) y las demás, exactamente a `activa`.
            assert await _estados(conexion, "sesion_grupal") == {
                sid: (
                    estado
                    if estado in conocidos_sesion
                    else "cerrada"
                    if estado == "pagada"
                    else "activa"
                )
                for sid, estado in sesiones_antes.items()
            }
            esperado = dict(
                zip(
                    "ABCDEFG",
                    ("activa", "cerrada", "cerrada", "activa", "cancelada", "lista_para_enviar")
                    + ("activa",),
                    strict=True,
                )
            )
            despues = await _estados(conexion, "sesion_grupal")
            assert {letra: despues[e.ids[f"sesion_{letra}"]] for letra in "ABCDEFG"} == esperado
            # Cada comensal tocado queda exactamente en `activo`; `activo` y `desconectado`
            # no se tocan.
            assert await _estados(conexion, "miembro_sesion") == {
                mid: (estado if estado in conocidos_miembro else "activo")
                for mid, estado in miembros_antes.items()
            }
            # Ninguna fila se borró.
            assert len(await _estados(conexion, "miembro_sesion")) == len(miembros_antes) == 44
            # Las marcas de la cuenta de Beto (pagada) y de la mesa B (pagada) se vacían, como
            # «reabrir cuenta» (nota (a) del code-review de T-3.22, decidida en T-3.8): con
            # ellas, la versión nueva le respondería «cuenta cerrada» a quien con v0.1.0 volvió
            # a pedir. La historia queda en `marca_ciclo`; la propina declarada se conserva.
            marcas = (
                await conexion.execute(
                    text(
                        "SELECT cuenta_cerrada_en IS NULL, pago_validado_en IS NULL, "
                        "pago_validado_por_personal_id IS NULL, propina_centavos "
                        "FROM miembro_sesion WHERE id = :m"
                    ),
                    {"m": e.ids["beto"]},
                )
            ).one()
            assert tuple(marcas) == (True, True, True, 7200)
            # La mesa B (pagada) quedó cerrada como «mesa limpia»: con su `fin` y la marca del
            # sistema; conserva la hora en que se pagó.
            mesa_b = (
                await conexion.execute(
                    text(
                        "SELECT fin IS NOT NULL, pagada_en IS NOT NULL, (SELECT count(*) "
                        "FROM marca_ciclo WHERE sesion_id = :s AND paso = 'mesa_limpia' "
                        "AND autor = 'sistema') FROM sesion_grupal WHERE id = :s"
                    ),
                    {"s": e.ids["sesion_B"]},
                )
            ).one()
            assert tuple(mesa_b) == (True, True, 1)
            # B2: quien pagó en una mesa que ya no está viva (Fer en B, Hana en C) conserva su
            # pago y quién lo validó: es historial.
            for nombre in ("fer", "hana"):
                conserva = (
                    await conexion.execute(
                        text(
                            "SELECT estado, pago_validado_en IS NOT NULL, "
                            "pago_validado_por_personal_id IS NOT NULL, "
                            "cuenta_cerrada_en IS NOT NULL FROM miembro_sesion WHERE id = :m"
                        ),
                        {"m": e.ids[nombre]},
                    )
                ).one()
                assert tuple(conserva) == ("activo", True, True, True), nombre
            foto = await _foto(conexion)

        segunda = await _correr_sql(e.motor)
        # Sólo las dos primeras columnas dan 0; los avisos repiten lo que sigue igual.
        assert segunda == {
            **resumen,
            "sesiones_reabiertas": 0,
            "mesas_pagadas_cerradas": 0,
            "comensales_a_activo": 0,
        }
        async with e.motor.connect() as conexion:
            assert await _foto(conexion) == foto  # ni una fila reescrita (mismo xmin)
            marcas_b = (
                await conexion.execute(
                    text("SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s"),
                    {"s": e.ids["sesion_B"]},
                )
            ).scalar_one()
            assert marcas_b == 1  # la segunda corrida no deja otra marca


async def _estados(conexion: AsyncConnection, tabla: str) -> dict[Any, str]:
    filas = (await conexion.execute(text(f"SELECT id, estado FROM {tabla}"))).all()
    return {fila[0]: fila[1] for fila in filas}


async def test_el_codigo_de_hoy_reanuda_la_mesa_despues_del_paso_previo(url_bd: str) -> None:
    """Si después del rollback se vuelve a subir la versión nueva, la mesa sigue sirviendo."""
    async with _escenario(url_bd, "rb_hoy") as e:
        await _correr_sql(e.motor)
        async with AsyncSession(e.motor, expire_on_commit=False) as sesion:
            ana = Invitado(
                miembro_id=e.ids["ana"],
                sesion_id=e.ids["sesion_A"],
                restaurante_id=e.ids["restaurante"],
            )
            vuelve = await entrar_con_llave(sesion, e.codigos["A"], ana)
            assert (vuelve.sesion.id, vuelve.miembro.id) == (e.ids["sesion_A"], e.ids["ana"])
        async with AsyncSession(e.motor, expire_on_commit=False) as sesion:
            nuevo = await entrar_con_llave(sesion, e.codigos["A"])
            assert nuevo.sesion.id == e.ids["sesion_A"]
            assert nuevo.miembro.id not in {e.ids[n] for n in ("ana", "beto", "caro", "dani")}
            e.ids["nuevo"] = nuevo.miembro.id
        # Y piden (nota (a) del code-review de T-3.22): en la mesa A, reabierta, Beto (que tenía la
        # cuenta pagada), Caro, Dani, Eli y quien acaba de entrar piden y confirman; con la orden de Ana, que ya estaba
        # confirmada, sale la comanda de la ronda (`enviar_si_todos_listos`).
        async with e.motor.begin() as conexion:
            r = e.ids["restaurante"]
            categoria = await _insertar(
                conexion,
                "INSERT INTO categoria_menu (restaurante_id, nombre, orden) VALUES (:r, 'Postres', 1)",
                r=r,
            )
            platillo = await _insertar(
                conexion,
                "INSERT INTO platillo (restaurante_id, categoria_id, nombre, precio) "
                "VALUES (:r, :c, 'Pay', 70)",
                r=r,
                c=categoria,
            )
        comanda = None
        for nombre in ("beto", "caro", "dani", "eli", "nuevo"):
            quien = Invitado(
                miembro_id=e.ids[nombre], sesion_id=e.ids["sesion_A"], restaurante_id=r
            )
            async with AsyncSession(e.motor, expire_on_commit=False) as sesion:
                await orden.agregar(sesion, quien, platillo)
                comanda = (await orden.confirmar(sesion, quien)).comanda_id
        assert comanda is not None
        # La mesa B, pagada y ya cerrada por el paso previo: quien escanea abre una mesa nueva.
        async with AsyncSession(e.motor, expire_on_commit=False) as sesion:
            otra = await entrar_con_llave(sesion, e.codigos["B"])
            assert otra.sesion.id != e.ids["sesion_B"]


# ---------------------------------------------------------------------------
# El código de la etiqueta v0.1.0, en otro proceso
# ---------------------------------------------------------------------------

GUION_V010 = """
import asyncio, json, os, sys

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

import app
from app.core.errores import ErrorCarta
from app.services import sesion as servicio


async def principal():
    motor = create_async_engine(os.environ["CARTA_URL_ROLLBACK"], poolclass=NullPool)
    salida = {"app": app.__file__}
    try:
        for codigo in sys.argv[1:]:
            async with AsyncSession(motor, expire_on_commit=False) as sesion:
                try:
                    entrada = await servicio.entrar(sesion, codigo)
                    salida[codigo] = {"sesion": str(entrada.sesion.id)}
                except ErrorCarta as error:
                    salida[codigo] = {"error": error.codigo, "http": error.http}
    finally:
        await motor.dispose()
    print(json.dumps(salida))


asyncio.run(principal())
"""


def _codigo_v010(destino: Path) -> Path:
    """Extrae `app/` de la etiqueta (sin red: la etiqueta ya debe estar en el clon)."""
    hay = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", f"{ETIQUETA}^{{commit}}"],
        cwd=RAIZ,
        capture_output=True,
    )
    if hay.returncode != 0:
        pytest.fail(
            f"Falta la etiqueta {ETIQUETA} en el clon: `git fetch --no-tags origin tag {ETIQUETA}`. "
            "La CI y el hook de sesión la traen.",
            pytrace=False,
        )
    archivo = subprocess.run(
        ["git", "archive", "--format=tar", ETIQUETA, "app"],
        cwd=RAIZ,
        capture_output=True,
        check=True,
    ).stdout
    destino.mkdir()
    subprocess.run(["tar", "-x", "-C", str(destino)], input=archivo, check=True)
    return destino


def _entrar_con_v010(raiz_v010: Path, url: str, *codigos: str) -> dict[str, Any]:
    guion = raiz_v010.parent / "entrar_v010.py"
    guion.write_text(GUION_V010, encoding="utf-8")
    entorno = {**os.environ, "PYTHONPATH": str(raiz_v010), "CARTA_URL_ROLLBACK": url}
    resultado = subprocess.run(
        [sys.executable, str(guion), *codigos],
        cwd=raiz_v010,
        env=entorno,
        capture_output=True,
        text=True,
        timeout=40,
    )
    assert resultado.returncode == 0, resultado.stderr
    salida: dict[str, Any] = json.loads(resultado.stdout.strip().splitlines()[-1])
    # De verdad corrió el código de la etiqueta, no el de hoy.
    assert Path(salida.pop("app")).resolve().is_relative_to(raiz_v010.resolve())
    return salida


async def test_v010_vuelve_a_entrar_a_la_mesa_solo_despues_del_paso_previo(
    url_bd: str, tmp_path: Path
) -> None:
    raiz_v010 = _codigo_v010(tmp_path / "v010")
    async with _escenario(url_bd, "rb_v010") as e:
        a, b, d = e.codigos["A"], e.codigos["B"], e.codigos["D"]
        # Sin el paso previo, v0.1.0 no ve viva la mesa en `cuenta_cerrada` o `pagada`, no puede
        # abrir otra (INV-1) y responde 410: el problema que resuelve el archivo.
        antes = _entrar_con_v010(raiz_v010, e.url, a, b)
        assert antes[a]["http"] == 410
        assert antes[b]["http"] == 410

        await _correr_sql(e.motor)

        despues = _entrar_con_v010(raiz_v010, e.url, a, b, d)
        assert despues[a] == {"sesion": str(e.ids["sesion_A"])}
        # La mesa B estaba pagada: el paso previo la cerró y v0.1.0 abre una sesión nueva.
        assert "sesion" in despues[b] and despues[b]["sesion"] != str(e.ids["sesion_B"])
        # Lo que el resumen avisa como `mesas_que_v010_vera_llenas`.
        assert despues[d] == {"error": "SESION_LLENA", "http": 409}
        async with e.motor.connect() as conexion:
            assert await _violaciones_de_0003(conexion, e.checks_0003) == {}


GUION_FOTO_V010 = """
import asyncio, os, sys
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

import app
from app.services import assets


async def principal():
    raiz, dueno, platillo, restaurante, foto = sys.argv[1:]
    motor = create_async_engine(os.environ["CARTA_URL_ROLLBACK"], poolclass=NullPool)
    almacen = assets.AlmacenLocal(raiz, "https://fotos.pruebas")
    datos = open(foto, "rb").read()
    try:
        async with AsyncSession(motor, expire_on_commit=False) as sesion:
            ids = UUID(dueno), UUID(platillo), UUID(restaurante)
            await assets.poner_foto(sesion, *ids, datos, almacen)
    finally:
        await motor.dispose()
    print(app.__file__)


asyncio.run(principal())
"""


async def test_v010_vuelve_a_poner_una_foto_que_esperaba_su_borrado(
    url_bd: str, tmp_path: Path
) -> None:
    """T-4.44. Tras un rollback, `v0.1.0` corre con `foto_por_borrar` puesta y no la conoce: sube la
    foto sin sacar su fila. Al volver a avanzar, esa fila vencida no basta para borrarla."""
    raiz_v010 = _codigo_v010(tmp_path / "v010")
    almacen = assets.AlmacenLocal(tmp_path / "almacen", "https://fotos.pruebas")
    foto = tmp_path / "foto.jpg"
    foto.write_bytes(img.jpeg(800, 600))
    async with base_desechable(url_bd, "rb_fotos") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)
        try:
            async with fabrica() as s:
                restaurante = Restaurante(nombre="Fotos", slug="fotos-v010")
                dueno = Usuario(firebase_uid="uid-fotos-v010", provider="google")
                s.add_all([restaurante, dueno])
                await s.flush()
                platillo = Platillo(restaurante_id=restaurante.id, nombre="Pastor", precio=50)
                s.add_all(
                    [
                        OperadorRestaurante(usuario_id=dueno.id, restaurante_id=restaurante.id),
                        platillo,
                    ]
                )
                await s.commit()
                ids = dueno.id, platillo.id, restaurante.id
                await assets.poner_foto(s, *ids, foto.read_bytes(), almacen)
                suya = fotos_sin_uso.archivos_de(platillo)
                await assets.quitar_foto(s, platillo)
                await s.execute(
                    text("UPDATE foto_por_borrar SET desde = now() - interval '36 days'")
                )
                await s.commit()

            guion = tmp_path / "foto_v010.py"
            guion.write_text(GUION_FOTO_V010, encoding="utf-8")
            entorno = {**os.environ, "PYTHONPATH": str(raiz_v010), "CARTA_URL_ROLLBACK": url}
            resultado = subprocess.run(
                [sys.executable, str(guion), str(almacen.raiz), *map(str, ids), str(foto)],
                cwd=raiz_v010,
                env=entorno,
                capture_output=True,
                text=True,
                timeout=40,
            )
            assert resultado.returncode == 0, resultado.stderr
            corrio = Path(resultado.stdout.strip().splitlines()[-1]).resolve()
            assert corrio.is_relative_to(raiz_v010.resolve())

            # El archivo, viejo también: aquí sólo lo salva que un platillo lo nombra.
            antes = datetime.now(UTC) - timedelta(days=36)
            for archivo in suya:
                os.utime(almacen.ruta(*archivo), (antes.timestamp(),) * 2)
            async with fabrica() as s:
                assert await s.scalar(text("SELECT count(*) FROM foto_por_borrar")) == 3
            vuelta = await fotos_sin_uso.borrar_pendientes(
                fabrica, almacen, ahora=datetime.now(UTC)
            )
            assert (vuelta.borrados, vuelta.en_uso) == ([], 3)
            async with fabrica() as s:
                fila = await s.get(Platillo, ids[1])
                assert fila is not None and fotos_sin_uso.archivos_de(fila) == suya
            assert all(almacen.ruta(*archivo).is_file() for archivo in suya)
        finally:
            await motor.dispose()


GUION_ALTA_V010 = """
import asyncio, os

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

import app
from app.db.models import Usuario
from app.services import operadores


async def principal():
    motor = create_async_engine(os.environ["CARTA_URL_ROLLBACK"], poolclass=NullPool)
    try:
        async with AsyncSession(motor, expire_on_commit=False) as sesion:
            dueno = Usuario(firebase_uid="uid-alta-v010", provider="google")
            sesion.add(dueno)
            await sesion.flush()
            await operadores.crear_restaurante(sesion, dueno, {"nombre": "Tras el rollback"})
    finally:
        await motor.dispose()
    print(app.__file__)


asyncio.run(principal())
"""


@pytest.mark.ac("AC-30.15")
async def test_un_restaurante_creado_por_v010_nace_con_los_tiempos_de_fabrica(
    url_bd: str, tmp_path: Path
) -> None:
    """T-4.55. Tras un rollback, `v0.1.0` da de alta un restaurante con las columnas de `0017`
    puestas y no las conoce: su fila de ajustes la siembra la base con todo de fábrica. El de antes,
    con sus tiempos cambiados, se queda como estaba, y el paso previo tampoco los toca."""
    raiz_v010 = _codigo_v010(tmp_path / "v010")
    ajustes = (
        "SELECT estatus_amarillo_min, estatus_rojo_min, revisar_min, cerrar_primero_min, "
        "sonido_amarillo, sonido_rojo, sonido_revisar, sonido_cerrar_primero "
        "FROM ajuste_restaurante a JOIN restaurante r ON r.id = a.restaurante_id WHERE r.slug = :s"
    )
    async with _escenario(url_bd, "rb_tiempos") as e:
        async with e.motor.begin() as conexion:
            await conexion.execute(
                text(
                    "UPDATE ajuste_restaurante SET estatus_rojo_min = 50, revisar_min = 60, "
                    "cerrar_primero_min = 90, sonido_rojo = true, sonido_revisar = false"
                )
            )
        guion = tmp_path / "alta_v010.py"
        guion.write_text(GUION_ALTA_V010, encoding="utf-8")
        resultado = subprocess.run(
            [sys.executable, str(guion)],
            cwd=raiz_v010,
            env={**os.environ, "PYTHONPATH": str(raiz_v010), "CARTA_URL_ROLLBACK": e.url},
            capture_output=True,
            text=True,
            timeout=40,
        )
        assert resultado.returncode == 0, resultado.stderr
        corrio = Path(resultado.stdout.strip().splitlines()[-1]).resolve()
        assert corrio.is_relative_to(raiz_v010.resolve())
        await _correr_sql(e.motor)
        async with e.motor.connect() as conexion:
            nuevo = (await conexion.execute(text(ajustes), {"s": "tras-el-rollback"})).one()
            assert tuple(nuevo) == (20, 40, 80, 120, False, False, True, False)
            suyo = (await conexion.execute(text(ajustes), {"s": "la-ceiba"})).one()
            assert tuple(suyo) == (20, 50, 60, 90, False, True, False, False)


def test_el_archivo_es_una_sola_sentencia_sin_borrar_nada() -> None:
    """Una sola sentencia corre en una sola transacción en cualquier editor de SQL (el de
    Railway incluido) y nunca borra filas (regla dura 9)."""
    sql = ARCHIVO_SQL.read_text(encoding="utf-8")
    # Crudo, con comentarios: un editor que parta por `;` sin entenderlos no lo rompe.
    assert sql.count(";") == 1
    assert sql.rstrip().endswith(";")
    sin_comentarios = re.sub(r"--[^\n]*", "", sql)
    for palabra in ("DELETE", "TRUNCATE", "DROP", "ALTER", "BEGIN", "COMMIT"):
        assert not re.search(rf"\b{palabra}\b", sin_comentarios, re.IGNORECASE), palabra
    # La única inserción es la marca `mesa_limpia` de cada mesa pagada que cierra (enmienda de
    # la ronda de T-3.8): `marca_ciclo` sólo crece, nunca se reescribe.
    inserciones = re.findall(r"\bINSERT\s+INTO\s+(\w+)", sin_comentarios, re.IGNORECASE)
    assert inserciones == ["marca_ciclo"]


GUION_APAGADO = """
import asyncio, json, sys

from httpx import ASGITransport, AsyncClient

import app as paquete
from app.core.firebase import IdentidadFirebase, obtener_verificador
from app.main import app

API = "/api/v1"


class Verificador:
    async def verificar(self, token):
        return IdentidadFirebase(uid=token, proveedor="google")


async def principal():
    uid, rid, slug, codigo = sys.argv[1:]
    app.dependency_overrides[obtener_verificador] = Verificador
    suya = {"Authorization": f"Bearer {uid}"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="https://pruebas") as c:
        lista = await c.get(f"{API}/admin/restaurantes", headers=suya)
        salida = {
            "app": paquete.__file__,
            "menu": (await c.get(f"{API}/p/menu/{slug}")).status_code,
            "entrar": (
                await c.post(f"{API}/p/sesion/entrar", json={"codigo_mesa": codigo})
            ).status_code,
            "lista": [lista.status_code, rid in lista.text],
            "panel": (await c.get(f"{API}/admin/restaurantes/{rid}", headers=suya)).status_code,
            "mesas": (await c.get(f"{API}/admin/restaurantes/{rid}/mesas", headers=suya)).status_code,
        }
    print(json.dumps(salida))


asyncio.run(principal())
"""


@pytest.mark.ac("AC-44.1", "AC-44.10")
async def test_con_v010_uno_dado_de_baja_sigue_apagado_y_despues_se_vuelve_a_abrir(
    url_bd: str, tmp_path: Path
) -> None:
    """T-4.47. `v0.1.0` no conoce `baja_restaurante`: le basta con `activo`. Su dueño ve un panel sin
    restaurantes hasta que se vuelve a avanzar y lo abre, o se abre a mano (`deploy/README.md`)."""
    raiz = _codigo_v010(tmp_path / "v010")
    guion = tmp_path / "apagado.py"
    guion.write_text(GUION_APAGADO, encoding="utf-8")
    async with base_desechable(url_bd, "rb_baja") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)
        try:
            async with fabrica() as s:
                restaurante = Restaurante(nombre="La Ceiba", slug="la-ceiba-v010")
                dueno = Usuario(firebase_uid="uid-baja-v010", provider="google")
                s.add_all([restaurante, dueno])
                await s.flush()
                codigo = secrets.token_urlsafe(16)
                s.add_all(
                    [
                        OperadorRestaurante(
                            usuario_id=dueno.id,
                            restaurante_id=restaurante.id,
                            rol=RolOperador.propietario,
                        ),
                        Mesa(restaurante_id=restaurante.id, numero=1, codigo_publico=codigo),
                    ]
                )
                await s.commit()

            def con_la_de_antes() -> dict[str, Any]:
                resultado = subprocess.run(
                    [
                        sys.executable,
                        str(guion),
                        dueno.firebase_uid,
                        str(restaurante.id),
                        restaurante.slug,
                        codigo,
                    ],
                    cwd=raiz,
                    env={**os.environ, "PYTHONPATH": str(raiz), "DATABASE_URL": url},
                    capture_output=True,
                    text=True,
                    timeout=40,
                )
                assert resultado.returncode == 0, resultado.stderr
                salida: dict[str, Any] = json.loads(resultado.stdout.strip().splitlines()[-1])
                assert Path(salida.pop("app")).resolve().is_relative_to(raiz.resolve())
                return salida

            async with fabrica() as s:
                baja, _ = await bajas.dar_de_baja(
                    s, dueno.id, restaurante.id, nombre="la ceiba", entro_en=datetime.now(UTC)
                )
            assert con_la_de_antes() == {
                "menu": 404,
                "entrar": 404,
                "lista": [200, False],
                "panel": 404,
                "mesas": 404,
            }
            async with fabrica() as s:
                assert [b.id for b in await bajas.listar(s, dueno.id)] == [baja.id]
                await bajas.reabrir(s, dueno.id, baja.id)
            abierto = con_la_de_antes()
            assert abierto["menu"] == 200 and abierto["lista"] == [200, True]
            assert (abierto["panel"], abierto["mesas"]) == (200, 200)
            assert abierto["entrar"] in (200, 201, 409)  # 409: desde T-4.22 hace falta la llave
        finally:
            await motor.dispose()
