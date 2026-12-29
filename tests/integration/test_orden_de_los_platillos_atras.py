"""T-4.132 · la hora de cada platillo cuando la base y el código no van a la par (`0029`).

Un Rollback de Railway deja la base como está: el código de antes agrega platillos sin saber de
`agregado_en`, y sus altas tienen que llevar hora para salir en su lugar al volver a avanzar. Aquí corre
**el código de `v0.2.0`** en otro proceso (`tests/rollback_pruebas.py`; `v0.1.0` no agrega platillos) y
después el de hoy en dos, con un teléfono que se quedó con la versión de antes en la mano. `v0.3.0` entra en
`ANTERIORES` cuando exista su etiqueta (se probó a mano con su código: 04 §11, fila T-4.132).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.services import orden
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.derechos_pruebas import Local, abrir_mesa, ejecutar, local, uno
from tests.fabricas import crear_categoria, crear_mesa, crear_platillo, crear_restaurante
from tests.llave_pruebas import llaves_de_prueba
from tests.orden_pruebas import comensal
from tests.rollback_pruebas import V020, Telefono, codigo_de, servidor

ANTERIOR, ESTA = "0027_vaciar_notas", "0029_hora_de_cada_platillo"
ANTERIORES = (V020,)


# ---------------------------------------------------------------------------
# La migración
# ---------------------------------------------------------------------------


async def _item(conexion: AsyncConnection, donde: Local) -> Any:
    """Un platillo en la orden que se arma, como lo escribe cualquier versión: sin nombrar la hora."""
    sesion_id = await uno(
        conexion, "SELECT id FROM sesion_grupal WHERE mesa_id = :m", m=donde.mesa_id
    )
    orden_id = await uno(
        conexion,
        "WITH m AS (INSERT INTO miembro_sesion (sesion_id, color_avatar) VALUES (:s, '#B8860B') "
        "RETURNING id) INSERT INTO orden_personal (sesion_id, miembro_id) SELECT :s, m.id FROM m "
        "RETURNING id",
        s=sesion_id,
    )
    return await uno(
        conexion,
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:o, :p, 385, 385) RETURNING id",
        o=orden_id,
        p=donde.platillo_id,
    )


async def test_0029_no_reescribe_la_tabla_ni_le_inventa_hora_a_lo_de_antes(url_bd: str) -> None:
    en_disco = "SELECT pg_relation_filenode('item_orden')"
    fila = "SELECT xmin::text FROM item_orden WHERE id = :i"
    hora = "SELECT agregado_en FROM item_orden WHERE id = :i"
    async with base_desechable(url_bd, "hora") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", ANTERIOR, url=url)
            async with motor.begin() as c:
                donde = await local(c)
                await abrir_mesa(c, donde, await uno(c, "SELECT now()"))
                viejo = await _item(c, donde)
            async with motor.connect() as c:
                antes = (await uno(c, en_disco), await uno(c, fila, i=viejo))

            alembic("upgrade", ESTA, url=url)
            async with motor.begin() as c:
                assert (await uno(c, en_disco), await uno(c, fila, i=viejo)) == antes
                assert await uno(c, hora, i=viejo) is None
                desde = await uno(c, "SELECT clock_timestamp()")
                nuevos = [await _item(c, donde) for _ in range(3)]
                horas = [await uno(c, hora, i=i) for i in nuevos]
                # La misma transacción, y cada uno con la suya.
                assert [desde, *horas] == sorted({desde, *horas})

            # El control: con el valor en el mismo `ADD COLUMN` la tabla sí se reescribe.
            async with motor.begin() as c:
                await ejecutar(
                    c,
                    "ALTER TABLE item_orden ADD COLUMN x TIMESTAMPTZ DEFAULT clock_timestamp()",
                )
                assert await uno(c, en_disco) != antes[0]
                await c.rollback()

            alembic("downgrade", ANTERIOR, url=url)
            alembic("upgrade", ESTA, url=url)
            async with motor.connect() as c:
                quedan = "SELECT count(*) FILTER (WHERE agregado_en IS NULL) FROM item_orden"
                assert await uno(c, quedan) == 4
        finally:
            await motor.dispose()


# ---------------------------------------------------------------------------
# Atrás y adelante otra vez
# ---------------------------------------------------------------------------


@pytest.fixture
def registro(tmp_path: Path) -> Path:
    archivo = tmp_path / "servidor.log"
    archivo.touch()
    return archivo


def _platillos(lectura: dict[str, Any]) -> list[str]:
    return [i["nombre"] for i in lectura["mi_orden"]["items"]]


async def ida_y_vuelta(url_bd: str, anterior: Path, registro: Path) -> None:
    """Una mesa que empieza hoy, sigue con el código `anterior` y termina con el de hoy en dos workers."""
    async with base_desechable(url_bd, "hora_atras") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            async with async_sessionmaker(motor, expire_on_commit=False)() as s:
                restaurante = await crear_restaurante(s, nombre="La Ceiba", slug="la-ceiba")
                categoria = await crear_categoria(s, restaurante)
                carta = {
                    nombre: (await crear_platillo(s, restaurante, categoria, nombre=nombre)).id
                    for nombre in (f"Platillo {n:02}" for n in range(40, 0, -1))
                }
                mesa = await crear_mesa(s, restaurante, numero=7)
                ana, beto = await comensal(s, mesa), await comensal(s, mesa)
                pedidos = list(carta)[:2]
                for nombre in pedidos:
                    await orden.agregar(s, ana, carta[nombre])

            async def horas() -> list[Any]:
                async with motor.connect() as c:
                    filas = await c.execute(text("SELECT agregado_en FROM item_orden"))
                    return list(filas.scalars())

            def agrega(telefono: Telefono, nombre: str) -> None:
                r = telefono.pedir("POST", "/orden/items", {"platillo_id": str(carta[nombre])})
                assert r.status_code == 201, r.text
                pedidos.append(nombre)

            with servidor(anterior, url, registro) as api:
                de_ana, de_beto = Telefono.de(api, ana), Telefono.de(api, beto)
                # Sus `id` son al azar: sigue hasta que por `id` salgan en otro orden que el de alta.
                for nombre in list(carta)[2:]:
                    agrega(de_ana, nombre)
                    de_antes = de_ana.pedir("GET", "/sesion")
                    if len(pedidos) >= 5 and _platillos(de_antes.json()) != pedidos:
                        break
                assert _platillos(de_antes.json()) != pedidos, "la prueba no distingue nada"
                assert None not in await horas()

            with (
                servidor(RAIZ, url, registro) as este,
                servidor(RAIZ, url, registro) as otro,
            ):
                en_este, en_otro = (Telefono(api, de_ana.cookie) for api in (este, otro))
                # El teléfono manda la versión que tenía: se entera del orden bueno, una sola vez.
                r = en_este.pedir("GET", "/sesion", if_none_match=de_antes.headers["etag"])
                assert (r.status_code, _platillos(r.json())) == (200, pedidos)
                version = r.headers["etag"]
                for telefono in (en_otro, en_este, en_otro):
                    r = telefono.pedir("GET", "/sesion", if_none_match=version)
                    assert (r.status_code, r.headers["etag"]) == (304, version)
                # Lo que agrega ahora va detrás de lo que agregó el código de antes.
                agrega(en_otro, next(n for n in carta if n not in pedidos))
                assert _platillos(en_otro.pedir("GET", "/sesion").json()) == pedidos
                # Beto no pide nada y la ronda sale: la cuenta lleva el mismo orden.
                Telefono(este, de_beto.cookie).pedir("POST", "/orden/no-voy-a-pedir")
                r = en_este.pedir("POST", "/orden/confirmar", idempotency_key="una")
                assert r.status_code == 200, r.text
                partidas = en_otro.pedir("GET", "/cuenta").json()["partidas"]
                assert [p["nombre"] for p in partidas] == pedidos
                assert {p["ronda"] for p in partidas} == {1}
        finally:
            llaves_de_prueba.vaciar()  # quien daba la llave vivía en esta base, que se borra
            await motor.dispose()
    assert "Traceback" not in registro.read_text(encoding="utf-8")


@pytest.mark.timeout(120)
@pytest.mark.parametrize("etiqueta", ANTERIORES, ids=lambda e: e.nombre)
async def test_lo_que_agrega_la_version_de_antes_sale_en_su_lugar_al_avanzar(
    url_bd: str, tmp_path: Path, registro: Path, etiqueta: Any
) -> None:
    await ida_y_vuelta(url_bd, codigo_de(etiqueta, tmp_path / "codigo"), registro)
