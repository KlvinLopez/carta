"""T-4.108 (AC-48.6, ADR-026): las notas para la cocina se vacían solas 30 días después de confirmar.

El paso de fondo encuentra lo atrasado de golpe, corre en dos workers a la vez, no espera a nadie, no
despierta pantallas por mesas terminadas y no recorre los 24 meses de pedidos en cada vuelta.
"""

from __future__ import annotations

import asyncio
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.models import ESTADOS_SESION
from app.services import comanda as servicio_comanda
from app.services import correcciones, derechos
from app.services.entrada import AutorPersonal
from app.services.sesion import TrabajoPeriodico
from tests.bd_pruebas import alembic, base_desechable
from tests.carreras_pruebas import conexion, corre, espera_a, terminan
from tests.derechos_pruebas import (
    ABRIR,
    Escena,
    abrir_mesa,
    ejecutar,
    escena,
    hace,
    local,
    pagar_y_liberar,
    sentar,
)
from tests.planes_pruebas import explicar

FILA = (
    "SELECT jsonb_build_object('item', (SELECT to_jsonb(i) - 'notas' FROM item_orden i WHERE id = :i), "
    "'comanda', (SELECT to_jsonb(c) FROM comanda c WHERE id = :c))"
)


@pytest.fixture
async def sala(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    async with escena(motor_pruebas) as e:
        while await _pasar(e):  # lo atrasado que dejó otra prueba no entra en la cuenta de ésta
            pass
        yield e


async def _pasar(sala: Escena, *, lote: int = 500) -> int:
    return await derechos.vaciar_notas_viejas(sala.fabrica, lote=lote, ahora=datetime.now(UTC))


@pytest.mark.ac("AC-48.6")
async def test_a_los_31_dias_se_vacia_y_a_los_29_no(sala: Escena) -> None:
    """Por el trabajo de fondo entero, como corre en cada worker."""
    vieja, c_vieja = await sala.mesa_vieja(31, "soy alérgica al cacahuate", None)
    nueva, _ = await sala.mesa_vieja(29, "sin gluten")
    antes = await sala.leer(FILA, i=vieja.items[0], c=c_vieja)
    assert antes["item"]["precio_unitario"] == 385

    await TrabajoPeriodico(sala.fabrica).ciclo()

    assert await sala.notas(vieja) == [None, None]
    assert await sala.notas(nueva) == ["sin gluten"]
    assert await sala.leer(FILA, i=vieja.items[0], c=c_vieja) == antes


@pytest.mark.ac("AC-48.6")
async def test_cuentan_desde_la_confirmacion_aunque_nadie_libere_la_mesa(sala: Escena) -> None:
    v, _ = await sala.mesa_vieja(31, "sin cacahuate", cerrada=False)
    assert await _pasar(sala) == 1
    assert await sala.notas(v) == [None]


@pytest.mark.ac("AC-48.6")
async def test_el_plazo_es_de_treinta_dias_desde_que_se_confirmo_y_no_desde_que_cerro(
    sala: Escena,
) -> None:
    """La mesa se liberó ayer y la nota es de hace 30 días y un minuto: ya no hace falta."""
    minuto = 1 / 1440
    notas = {}
    for dias in (30 + minuto, 30 - minuto):
        v, _ = await sala.mesa_vieja(dias, "sin gluten", cerrada=False)
        async with sala.fabrica() as s:
            await pagar_y_liberar(s, v.sesion_id, fin=hace(1))
            await s.commit()
        notas[dias] = v
    await _pasar(sala)
    assert await sala.notas(notas[30 + minuto]) == [None]
    assert await sala.notas(notas[30 - minuto]) == ["sin gluten"]


@pytest.mark.ac("AC-48.6")
async def test_de_quien_se_fue_antes_cuenta_desde_que_se_fue(sala: Escena) -> None:
    """Se fue hace 31 días y los demás siguieron en la mesa hasta ayer."""
    async with sala.fabrica() as s:
        mesa = await abrir_mesa(s, sala.local, hace(40))
        v = await sentar(s, sala.local, mesa, "Ana", ("sin sal",), llego=hace(40), estado="armando")
        await ejecutar(
            s,
            "UPDATE miembro_sesion SET estado = 'retirado', retirado_en = :t WHERE id = :m",
            t=hace(31),
            m=v.miembro_id,
        )
        await ejecutar(
            s,
            "UPDATE sesion_grupal SET estado = 'cerrada', fin = :t WHERE id = :s",
            t=hace(1),
            s=mesa,
        )
        await s.commit()
    await _pasar(sala)
    assert await sala.notas(v) == [None]


@pytest.mark.ac("AC-48.6")
@pytest.mark.parametrize(
    ("dias", "estado", "queda"),
    [(31, "flotante", None), (29, "flotante", "sin sal"), (31, "activo", "sin sal")],
)
async def test_la_que_no_confirmo_quien_dejo_su_cuenta_en_la_mesa_cuenta_desde_entonces(
    sala: Escena, dias: float, estado: str, queda: str | None
) -> None:
    """Nadie libera la mesa y esa persona ya no vuelve. Si volvió, la está escribiendo ahora. La hora de
    la marca la pone la base, así que aquí el que se adelanta es el reloj del trabajo."""
    async with sala.fabrica() as s:
        mesa = await abrir_mesa(s, sala.local, hace(40))
        v = await sentar(s, sala.local, mesa, "Ana", ("sin sal",), llego=hace(40), estado="armando")
        await ejecutar(
            s, "UPDATE miembro_sesion SET estado = :e WHERE id = :m", e=estado, m=v.miembro_id
        )
        await ejecutar(
            s,
            "INSERT INTO marca_ciclo (restaurante_id, sesion_id, miembro_id, paso, autor) "
            "VALUES (:r, :s, :m, 'comensal_flotante', 'sistema')",
            r=sala.local.id,
            s=mesa,
            m=v.miembro_id,
        )
        await s.commit()
    await derechos.vaciar_notas_viejas(sala.fabrica, lote=500, ahora=hace(-dias))
    assert await sala.notas(v) == [queda]


@pytest.mark.ac("AC-48.6")
async def test_tambien_la_de_un_platillo_cancelado_y_nunca_la_de_uno_sin_confirmar(
    sala: Escena,
) -> None:
    v, _ = await sala.mesa_vieja(31, "sin cacahuate", "sin sal", cerrada=False)
    async with sala.fabrica() as s:
        await s.execute(
            text(
                "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
                "cancelado_por_usuario_id = :u WHERE id = :i"
            ),
            {"u": sala.local.dueno_id, "i": v.items[0]},
        )
        otra = await s.scalar(
            text(
                "INSERT INTO orden_personal (sesion_id, miembro_id, creada_en) "
                "VALUES (:s, :m, now() - interval '31 days') RETURNING id"
            ),
            {"s": v.sesion_id, "m": v.miembro_id},
        )
        await s.execute(
            text(
                "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, notas) "
                "VALUES (:o, :p, 385, 385, 'la escribe ahora')"
            ),
            {"o": otra, "p": sala.local.platillo_id},
        )
        await s.commit()
    assert await _pasar(sala) == 2
    assert await sala.notas(v) == [None, None]
    assert (
        await sala.leer("SELECT notas FROM item_orden WHERE orden_id = :o", o=otra)
        == "la escribe ahora"
    )


@pytest.mark.ac("AC-48.6")
@pytest.mark.parametrize("quien", ["la mesa cerró", "se fue"])
@pytest.mark.parametrize(("dias", "queda"), [(31, None), (29, "sin gluten")])
async def test_la_que_nadie_confirmo_cuenta_desde_que_termino(
    sala: Escena, quien: str, dias: float, queda: str | None
) -> None:
    """Al liberar la mesa se borra con su platillo, pero puede quedar: `deploy/rollback/v0.1.0.sql`
    cierra mesas sin tocar lo que se armaba, y quien se va de una mesa abierta deja lo suyo."""
    async with sala.fabrica() as s:
        mesa = await abrir_mesa(s, sala.local, hace(40))
        v = await sentar(
            s, sala.local, mesa, "Ana", ("sin gluten",), llego=hace(40), estado="armando"
        )
        if quien == "se fue":
            sql = "UPDATE miembro_sesion SET estado = 'retirado', retirado_en = :t WHERE sesion_id = :s"
        else:
            sql = "UPDATE sesion_grupal SET estado = 'cerrada', fin = :t WHERE id = :s"
        await s.execute(text(sql), {"t": hace(dias), "s": mesa})
        await s.commit()
    await _pasar(sala)
    assert await sala.notas(v) == [queda]


@pytest.mark.ac("AC-48.6")
async def test_la_primera_vez_encuentra_todo_lo_atrasado_y_dos_workers_se_lo_reparten(
    sala: Escena,
) -> None:
    viejas = [(await sala.mesa_vieja(31 + n, *["sin sal"] * 7))[0] for n in range(5)]
    a, b = await asyncio.gather(_pasar(sala, lote=3), _pasar(sala, lote=3))
    # Un worker para cuando su tanda sale corta porque el otro tenía tomado lo demás: ninguna se vacía
    # dos veces, y lo que quede sale en la vuelta siguiente.
    resto = await _pasar(sala, lote=3)
    assert a + b + resto == 35
    assert [await sala.notas(v) for v in viejas] == [[None] * 7] * 5
    assert await _pasar(sala) == 0


async def test_una_vuelta_no_pasa_de_su_plazo_y_la_siguiente_sigue(
    sala: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    await sala.mesa_vieja(31, *["sin sal"] * 4)
    reloj = iter([0.0, 0.0, 9.9, 10.1])
    monkeypatch.setattr(derechos, "monotonic", lambda: next(reloj))
    assert await _pasar(sala, lote=1) == 2
    monkeypatch.setattr(derechos, "monotonic", time.monotonic)
    assert await _pasar(sala, lote=1) == 2


# ---------------------------------------------------------------------------
# A la vez que alguien cancela o sirve
# ---------------------------------------------------------------------------


def _dueno(sala: Escena) -> AutorPersonal:
    return AutorPersonal(usuario_id=sala.local.dueno_id)


@pytest.mark.ac("AC-48.6")
async def test_una_tanda_atorada_se_corta_a_su_plazo(
    sala: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Va antes que G1 en el mismo trabajo: atorada, no puede callar una comanda sin atender."""
    assert derechos.PLAZO_TANDA_MS / 1000 + derechos.PLAZO_VUELTA_S == 15
    monkeypatch.setattr(derechos, "PLAZO_TANDA_MS", 200)
    lenta = (
        "SELECT pg_sleep(20) WHERE CAST(:corte AS timestamptz) < now() AND CAST(:lote AS int) > 0"
    )
    monkeypatch.setattr(derechos, "_SQL_TANDA", text(lenta))
    empezo = time.monotonic()
    with pytest.raises(DBAPIError, match="statement timeout"):
        await _pasar(sala)
    assert time.monotonic() - empezo < 10


async def test_no_espera_a_quien_tiene_tomado_el_platillo(sala: Escena) -> None:
    """Se salta lo tomado, vacía lo demás y vuelve por ello: la cancelación queda como se hizo."""
    v, _ = await sala.mesa_vieja(31, "sin cacahuate", "sin sal", cerrada=False)
    async with conexion(sala) as quien_cancela:
        await quien_cancela.s.execute(
            text(
                "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
                "cancelado_por_usuario_id = :u WHERE id = :i"
            ),
            {"u": sala.local.dueno_id, "i": v.items[0]},
        )
        assert await asyncio.wait_for(_pasar(sala), 3) == 1
        assert await sala.notas(v) == ["sin cacahuate", None]
        await quien_cancela.s.commit()
    assert await _pasar(sala) == 1
    assert await sala.notas(v) == [None, None]
    assert (
        await sala.leer("SELECT estado FROM item_orden WHERE id = :i", i=v.items[0])
        == "cancelado_personal"
    )


@pytest.mark.ac("AC-48.6")
async def test_quien_cancela_espera_a_la_tanda_y_quedan_las_dos_cosas(sala: Escena) -> None:
    """Al revés: la tanda ya vació el platillo y no ha confirmado. Cancelar espera ese instante, y con
    la mesa y la comanda en la mano no se abraza con ella, que no pide nada."""
    v, comanda = await sala.mesa_vieja(31, "sin cacahuate", "sin sal", cerrada=False)
    async with conexion(sala) as tanda:
        await tanda.s.execute(text(ABRIR))
        await tanda.s.execute(text("UPDATE item_orden SET notas = NULL WHERE notas IS NOT NULL"))

        async def cancelar(s: AsyncSession) -> None:
            await correcciones.cancelar_item(
                s, sala.local.id, v.sesion_id, v.items[0], _dueno(sala)
            )

        async with corre(sala, cancelar) as cancela:
            await espera_a(sala, cancela.c, tanda)
            await tanda.s.commit()
            assert await terminan(cancela) == [None]
    assert await sala.notas(v) == [None, None]
    estado = await sala.leer("SELECT estado FROM item_orden WHERE id = :i", i=v.items[0])
    assert estado == "cancelado_personal"
    async with sala.fabrica() as s:
        servida = await servicio_comanda.servir(
            s, sala.local.id, comanda, None, usuario_id=sala.local.dueno_id
        )
    assert servida.estado == "servida"


# ---------------------------------------------------------------------------
# No despierta pantallas
# ---------------------------------------------------------------------------


@asynccontextmanager
async def _oyendo(url: str) -> AsyncIterator[Callable[[], Awaitable[set[tuple[str, str]]]]]:
    """Lo que se avisó desde la última vez que se preguntó. PostgreSQL entrega en el orden en que se
    confirmó, así que al llegar el centinela ya llegó todo lo de antes."""
    recibidos: set[tuple[str, str]] = set()
    llego = asyncio.Event()

    def al_recibir(_c: object, _pid: int, canal: str, carga: str) -> None:
        if canal == "carta_prueba_centinela":
            llego.set()
        else:
            recibidos.add((canal, carga))

    async def hasta_aqui() -> set[tuple[str, str]]:
        llego.clear()
        await c.execute("NOTIFY carta_prueba_centinela")
        await asyncio.wait_for(llego.wait(), 5)
        juntos = set(recibidos)
        recibidos.clear()
        return juntos

    c = await asyncpg.connect(url.replace("+asyncpg", ""))
    try:
        for canal in ("carta_mesa", "carta_restaurante", "carta_prueba_centinela"):
            await c.add_listener(canal, al_recibir)
        yield hasta_aqui
    finally:
        await c.close()


@pytest.mark.ac("AC-48.6")
async def test_vaciar_las_de_mesas_terminadas_no_avisa_a_nadie(
    sala: Escena, esquema_migrado: str
) -> None:
    await sala.mesa_vieja(31, "sin sal", "sin cacahuate")
    await sala.mesa_vieja(45, "sin gluten")
    async with _oyendo(esquema_migrado) as avisos:
        assert await _pasar(sala) == 3
        assert await avisos() == set()


@pytest.mark.ac("AC-48.6")
async def test_en_una_mesa_que_sigue_abierta_si_avisa(sala: Escena, esquema_migrado: str) -> None:
    """La pantalla la enseña todavía, y los demás workers la tienen en memoria."""
    v, _ = await sala.mesa_vieja(31, "sin sal", cerrada=False)
    async with _oyendo(esquema_migrado) as avisos:
        assert await _pasar(sala) == 1
        assert await avisos() == {
            ("carta_mesa", str(v.sesion_id)),
            ("carta_restaurante", str(sala.local.id)),
        }


# Lo que cada estado exige además de llamarse así (`ck_sesion_grupal_marcas_ciclo`).
ADEMAS = {"cuenta_cerrada": ", cuenta_cerrada_en = now()", "pagada": ", pagada_en = now()"}


@pytest.mark.ac("AC-40.1")
@pytest.mark.parametrize("estado", ESTADOS_SESION)
async def test_un_platillo_que_cambia_avisa_en_todo_estado_menos_cerrada(
    sala: Escena, esquema_migrado: str, estado: str
) -> None:
    """Un aviso que falta es una comanda que no suena. Recorre **todos** los estados que admite la base,
    así que uno nuevo entra solo y tiene que avisar."""
    async with sala.fabrica() as s:
        mesa = await abrir_mesa(s, sala.local, hace(0))
        v = await sentar(s, sala.local, mesa, "Ana", (None,), estado="armando")
        await s.execute(
            text(
                f"UPDATE sesion_grupal SET estado = :e, fin = now() {ADEMAS.get(estado, '')} "
                "WHERE id = :s"
            ),
            {"e": estado, "s": mesa},
        )
        await s.commit()
    esperado = (
        set()
        if estado == "cerrada"
        else {("carta_mesa", str(mesa)), ("carta_restaurante", str(sala.local.id))}
    )
    cambios = {
        "INSERT": (
            "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
            f"VALUES ('{v.orden_id}', '{sala.local.platillo_id}', 385, 385)"
        ),
        "UPDATE": f"UPDATE item_orden SET cantidad = 2 WHERE id = '{v.items[0]}'",
        "UPDATE de la nota": f"UPDATE item_orden SET notas = 'x' WHERE id = '{v.items[0]}'",
        # Sin su cargo: borrarlo avisaría por su cuenta y taparía el del ítem.
        "sin su cargo": f"DELETE FROM reparto_cargo WHERE item_id = '{v.items[0]}'",
        "DELETE": f"DELETE FROM item_orden WHERE id = '{v.items[0]}'",
    }
    async with _oyendo(esquema_migrado) as avisos:
        for que, sql in cambios.items():
            async with sala.fabrica() as s:
                await s.execute(text(sql))
                await s.commit()
            llegaron = await avisos()
            if que != "sin su cargo":
                assert llegaron == esperado, que


# ---------------------------------------------------------------------------
# El plan: lo que cuesta una vuelta cada cinco minutos
# ---------------------------------------------------------------------------

ORDENES = 30_000  # una sala con 40 órdenes al día, dos años
CON_NOTA = 60  # las de los últimos 30 días que traen nota

LLENAR = """
CREATE TEMP TABLE s AS SELECT gen_random_uuid() AS id, k, now() - k * interval '700 days' / {sesiones} AS t
  FROM generate_series(1, {sesiones}) k;
INSERT INTO sesion_grupal (id, mesa_id, restaurante_id, estado, inicio, fin, ultima_actividad_en)
  SELECT s.id, m.id, m.restaurante_id, 'cerrada', t, t, t FROM s, mesa m;
CREATE TEMP TABLE o AS SELECT gen_random_uuid() AS id, gen_random_uuid() AS miembro_id, id AS sesion_id, t,
  row_number() OVER (ORDER BY k) AS n FROM s, generate_series(1, 3);
INSERT INTO miembro_sesion (id, sesion_id, unido_en) SELECT miembro_id, sesion_id, t FROM o;
INSERT INTO orden_personal (id, sesion_id, miembro_id) SELECT id, sesion_id, miembro_id FROM o;
INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, notas)
  SELECT o.id, p.id, 60, 60, CASE WHEN n <= {con_nota} THEN 'sin sal' END
  FROM o, platillo p ORDER BY n DESC;
UPDATE orden_personal p SET estado = 'enviada', bloqueada = true, confirmada_en = t FROM o WHERE o.id = p.id;
"""


async def _base_del_plan(url_bd: str, nombre: str, sesiones: int, analizada: bool) -> Any:
    async with base_desechable(url_bd, nombre) as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool, isolation_level="AUTOCOMMIT")
        async with motor.connect() as c:
            await local(c)
            cruda: Any = (await c.get_raw_connection()).driver_connection
            await cruda.execute(LLENAR.format(sesiones=sesiones, con_nota=CON_NOTA))
            if analizada:
                for tabla in ("orden_personal", "item_orden"):
                    await cruda.execute(f"VACUUM FULL {tabla}")
                    await cruda.execute(f"VACUUM ANALYZE {tabla}")
            yield cruda
        await motor.dispose()


@pytest.fixture(scope="module")
async def base_llena(url_bd: str) -> AsyncIterator[Any]:
    async for cruda in _base_del_plan(url_bd, "notas_llena", ORDENES // 3, True):
        yield cruda


@pytest.fixture(scope="module", params=[True, False], ids=["analizada", "sin-analizar"])
async def base_casi_vacia(url_bd: str, request: pytest.FixtureRequest) -> AsyncIterator[Any]:
    """La primera semana: veinte mesas, y las tablas quizá sin analizar todavía."""
    async for cruda in _base_del_plan(url_bd, "notas_vacia", 20, request.param):
        yield cruda


def _numerada(sql: str, nombres: Sequence[str]) -> str:
    for n, nombre in enumerate(nombres, start=1):
        sql = re.sub(rf":{nombre}\b", f"${n}", sql)
    return sql.replace("$1", "$1::timestamptz")


async def _plan(cruda: Any, sql: str, dias: int, modo: str) -> dict[str, Any]:
    corte = hace(dias)
    async with cruda.transaction():
        await cruda.execute(ABRIR)
        return await explicar(cruda, _numerada(sql, ("corte", "lote")), [corte, 500], modo)


MODOS = ("force_generic_plan", "force_custom_plan")


@pytest.mark.ac("AC-48.6")
@pytest.mark.parametrize("modo", MODOS)
async def test_con_dos_anios_de_pedidos_lee_solo_los_que_tienen_nota(
    base_llena: Any, modo: str
) -> None:
    """Sin nada que vaciar, que es lo normal cada cinco minutos: las notas que hay y sus órdenes. Se
    cuentan las filas leídas y no las tablas del plan: el `UPDATE` de fuera no llega a correr."""
    plan = await _plan(base_llena, derechos._SQL_TANDA.text, 30, modo)
    assert "idx_item_con_nota" in plan["indices"], plan
    assert plan["filas"] <= 2 * CON_NOTA + 5, plan


@pytest.mark.ac("AC-48.6")
@pytest.mark.parametrize("modo", MODOS)
async def test_el_arnes_si_ve_que_se_recorra_todo(base_llena: Any, modo: str) -> None:
    """El control: buscar por la fecha de la orden, por el mismo camino, lee los dos años."""
    sql = (
        "UPDATE item_orden i SET notas = NULL FROM orden_personal o WHERE o.id = i.orden_id "
        "AND o.confirmada_en < :corte AND coalesce(i.notas, '') <> '' AND i.id IS NOT NULL "
        "AND :lote > 0"
    )
    plan = await _plan(base_llena, sql.replace(":lote", ":lote::int"), 30, modo)
    assert plan["enteras"], plan
    assert plan["filas"] >= ORDENES, plan


@pytest.mark.ac("AC-48.6")
@pytest.mark.parametrize("modo", MODOS)
async def test_con_la_base_casi_vacia_no_cruza_nada(base_casi_vacia: Any, modo: str) -> None:
    """Una base chica no es una grande con menos filas: aquí puede leer las dos tablas enteras, que son
    dos páginas, pero una vez, y nunca todas las órdenes por cada nota."""
    plan = await _plan(base_casi_vacia, derechos._SQL_TANDA.text, 30, modo)
    assert plan["filas"] <= 4 * 60, plan


def test_el_plazo_es_el_de_la_spec() -> None:
    assert derechos.DIAS_DE_NOTAS == 30
