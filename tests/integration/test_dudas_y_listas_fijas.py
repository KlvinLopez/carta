"""T-4.93: leer una mesa no se hace lento con la base casi vacía (AC-02.3).

Una lista de valores fijos (`estado NOT IN ('retirado', 'flotante')`) mandada como parámetros deja a
PostgreSQL sin saber qué valores son cuando pasa al plan genérico (desde la sexta vez que una conexión
repite la sentencia). Con uno o dos estados distintos en la tabla cree que no pasa nadie, y cruzaba a cada
comensal con todos los demás; y sin los valores no puede usar un índice parcial que los nombra. Con los
valores escritos en el SQL (`app/services/listas_fijas.py`) no pasa ninguna de las dos.

Se mira **el plan** (qué tablas recorre enteras, cuántas filas lee, qué índice usa), nunca el tiempo, sobre
bases propias llenas por SQL (`tests/planes_pruebas.py`), con la sentencia que manda el servicio de verdad.
Los tiempos están en `docs/plan/perf/2026-12-25-plan-con-la-base-chica.md`.
"""

from __future__ import annotations

import asyncio
import itertools
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.orm import aliased
from sqlalchemy.pool import NullPool

from app.core.errores import ErrorCarta
from app.db import models
from app.services import ciclo, comanda, entrada, llaves, orden
from app.services import sesion as servicio_sesion
from tests.bd_pruebas import alembic, base_desechable
from tests.planes_pruebas import explicar, preparar

COMENSALES = 300
CON_HISTORIAL = 3000  # 18 mesas ocupadas y mil sesiones de otras noches


@pytest.fixture(scope="module", params=["uno", "dos"])
async def base_chica(url_bd: str, request: pytest.FixtureRequest) -> AsyncIterator[AsyncEngine]:
    """300 comensales con uno o dos estados distintos: la primera noche."""
    async for motor in _base(url_bd, request.param):
        yield motor


@pytest.fixture(scope="module")
async def base_con_historial(url_bd: str) -> AsyncIterator[AsyncEngine]:
    """3,000 comensales de los que 54 siguen en su mesa: cada mesa tiene sesiones de otras noches."""
    async for motor in _base(url_bd, "historial"):
        yield motor


async def _base(url_bd: str, mezcla: str) -> AsyncIterator[AsyncEngine]:
    async with base_desechable(url_bd, f"dudas_{mezcla}") as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        await preparar(url, COMENSALES if mezcla != "historial" else CON_HISTORIAL, mezcla)
        motor = create_async_engine(url, poolclass=NullPool)
        yield motor
        await motor.dispose()


Mandada = tuple[str, Sequence[Any]]


async def _mandadas(
    motor: AsyncEngine, hacer: Callable[[AsyncSession], Awaitable[Any]]
) -> list[Mandada]:
    """Las sentencias que manda `hacer`, tal como le llegan a asyncpg. No deja nada escrito."""
    mandadas: list[Mandada] = []

    def anotar(_c: Any, _cur: Any, sql: str, parametros: Any, _x: Any, _m: bool) -> None:
        if "SAVEPOINT" not in sql:  # los pone la sesión de la prueba
            mandadas.append((sql, parametros))

    async with motor.connect() as conexion:
        exterior = await conexion.begin()
        event.listen(motor.sync_engine, "before_cursor_execute", anotar)
        try:
            async with AsyncSession(
                conexion, expire_on_commit=False, join_transaction_mode="create_savepoint"
            ) as s:
                await hacer(s)
        finally:
            event.remove(motor.sync_engine, "before_cursor_execute", anotar)
            await exterior.rollback()
    return mandadas


async def _con_el_generico(
    motor: AsyncEngine, sql: str, parametros: Sequence[Any], *, sin: Sequence[str] = ()
) -> dict[str, Any]:
    """El plan genérico de la sentencia; `sin` son los caminos que se le quitan a PostgreSQL."""
    async with motor.connect() as conexion, conexion.begin():
        await conexion.execute(text("SELECT 1"))  # la transacción empieza con la primera sentencia
        cruda: Any = (await conexion.get_raw_connection()).driver_connection
        for camino in sin:
            await cruda.execute(f"SET LOCAL enable_{camino} = off")
        return await explicar(cruda, sql, parametros, "force_generic_plan")


async def _unas_sesiones(motor: AsyncEngine, cuantas: int) -> list[UUID]:
    async with motor.connect() as conexion:
        ids = await conexion.scalars(
            text("SELECT id FROM sesion_grupal ORDER BY id LIMIT :n"), {"n": cuantas}
        )
        return list(ids)


@pytest.mark.ac("AC-02.3")
@pytest.mark.parametrize("sesiones", [1, 20], ids=["el-comensal", "el-piso"])
async def test_las_dudas_no_cruzan_a_todos_los_comensales(
    base_chica: AsyncEngine, sesiones: int
) -> None:
    """La consulta de «No lo conozco» con el plan genérico, para una mesa (el estado del comensal) y para
    las de un restaurante (el piso). Con los estados como parámetros leía 300 × 300 filas."""
    ids = await _unas_sesiones(base_chica, sesiones)
    [(sql, parametros)] = await _mandadas(
        base_chica, lambda s: servicio_sesion.dudas_pendientes(s, ids)
    )

    plan = await _con_el_generico(base_chica, sql, parametros)

    assert "miembro_sesion" not in plan["enteras"], plan
    assert plan["filas"] == 0, plan  # no hay ninguna duda guardada: no hay a quién buscar


@pytest.mark.ac("AC-02.3")
async def test_el_arnes_si_ve_el_cruce_de_la_forma_de_antes(base_chica: AsyncEngine) -> None:
    """El control de la prueba de arriba: los estados como parámetros, por el mismo camino, sí cruzan. Si la
    siembra deja de provocarlo, o el plan deja de ser el genérico, lo dice ésta."""
    miembro, duda = models.MiembroSesion, models.DudaMesa
    sobre, por = aliased(miembro), aliased(miembro)
    ids = await _unas_sesiones(base_chica, 20)

    async def de_antes(s: AsyncSession) -> None:
        await s.execute(
            select(duda.id)
            .join(sobre, sobre.id == duda.sobre_miembro_id)
            .join(por, por.id == duda.por_miembro_id)
            .where(
                duda.sesion_id.in_(ids),
                duda.resuelta_en.is_(None),
                sobre.estado.not_in(("retirado", "flotante")),
                por.estado.not_in(("retirado", "flotante")),
                por.unido_en < sobre.unido_en,
            )
        )

    [(sql, parametros)] = await _mandadas(base_chica, de_antes)
    plan = await _con_el_generico(base_chica, sql, parametros)

    assert "miembro_sesion" in plan["enteras"], plan
    assert plan["filas"] >= COMENSALES * COMENSALES, plan


# ---------------------------------------------------------------------------
# Un índice parcial que nombra los estados
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Mesa:
    """Una mesa de la base con historial y su dueño: ocupada (con su sesión) o libre."""

    restaurante_id: UUID
    mesa_id: UUID
    usuario_id: UUID
    sesion_id: UUID | None


async def _mesa(motor: AsyncEngine, *, ocupada: bool) -> Mesa:
    async with motor.connect() as conexion:
        fila = (
            await conexion.execute(
                text(
                    "SELECT m.restaurante_id, m.id, o.usuario_id, g.id FROM mesa m "
                    "JOIN operador_restaurante o ON o.restaurante_id = m.restaurante_id "
                    "LEFT JOIN sesion_grupal g ON g.mesa_id = m.id AND g.estado = 'activa' "
                    "WHERE (g.id IS NOT NULL) = :ocupada ORDER BY m.id LIMIT 1"
                ),
                {"ocupada": ocupada},
            )
        ).one()
    return Mesa(*fila)


def _dar(s: AsyncSession, m: Mesa) -> Awaitable[Any]:
    autor = entrada.AutorPersonal(usuario_id=m.usuario_id)
    return llaves.dar_del_personal(s, m.restaurante_id, m.mesa_id, autor, sesion_vista=m.sesion_id)


# Lo que hace el servicio, si la mesa está ocupada, cómo empieza la sentencia que se mira (y qué número es
# entre las que empiezan así), y el índice parcial que nombra los estados que pide.
CON_INDICE_PARCIAL: dict[
    str, tuple[Callable[[AsyncSession, Mesa], Awaitable[Any]], bool, str, int, str]
] = {
    "escanear": (
        lambda s, m: entrada._id_sesion_viva(s, m.mesa_id),
        True,
        "SELECT sesion_grupal.id",
        0,
        "uq_sesion_viva_por_mesa",
    ),
    "dar-entrada-la-sesion": (_dar, True, "SELECT sesion_grupal.id", 0, "uq_sesion_viva_por_mesa"),
    "dar-entrada-la-mesa-libre": (
        _dar,
        False,
        "SELECT sesion_grupal.id",
        1,
        "uq_sesion_viva_por_mesa",
    ),
    "dar-entrada-la-llave-de-antes": (
        _dar,
        True,
        "UPDATE llave_mesa",
        0,
        "uq_llave_mesa_del_personal",
    ),
    "el-piso-las-llaves": (
        lambda s, m: comanda.leer_foto(s, m.restaurante_id),
        True,
        "SELECT llave_mesa.mesa_id",
        0,
        "uq_llave_mesa_del_personal",
    ),
    "las-comandas": (
        lambda s, m: comanda.comandas_pendientes(s, m.restaurante_id),
        True,
        "SELECT comanda.id",
        0,
        "idx_comanda_abierta",
    ),
    "los-telefonos": (
        lambda s, m: comanda.comandas_pendientes(s, m.restaurante_id),
        True,
        "SELECT miembro_sesion.sesion_id, count",
        0,
        "uq_sesion_viva_por_mesa",
    ),
    "los-telefonos-sin-nadie": (
        lambda s, m: comanda.comandas_pendientes(s, m.restaurante_id),
        True,
        "SELECT sesion_grupal.id",
        0,
        "uq_sesion_viva_por_mesa",
    ),
    "las-huerfanas": (
        lambda s, m: servicio_sesion.cerrar_huerfanas(s),
        True,
        "WITH candidatas",
        0,
        "uq_sesion_viva_por_mesa",
    ),
}


@pytest.mark.ac("AC-02.3")
@pytest.mark.parametrize("caso", CON_INDICE_PARCIAL)
async def test_el_plan_generico_usa_el_indice_que_nombra_los_estados(
    base_con_historial: AsyncEngine, caso: str
) -> None:
    """Con los estados como parámetros, PostgreSQL no puede saber que el índice parcial le sirve: planea la
    sentencia cada vez o lee el historial entero de la mesa."""
    hacer, ocupada, empieza, cual, indice = CON_INDICE_PARCIAL[caso]
    m = await _mesa(base_con_historial, ocupada=ocupada)
    mandadas = await _mandadas(base_con_historial, lambda s: hacer(s, m))
    sql, parametros = [x for x in mandadas if " ".join(x[0].split()).startswith(empieza)][cual]

    # Con el tope de filas (`LIMIT $n`) también desconocido, en una base de este tamaño lee por orden de
    # `id` hasta juntarlas; con 30,000 comensales ya no (lo dice el informe). Aquí se mira si *puede*.
    sin = ("seqscan", "indexscan") if caso == "las-huerfanas" else ()
    plan = await _con_el_generico(base_con_historial, sql, parametros, sin=sin)

    assert indice in plan["indices"], (plan, sql)


@pytest.mark.ac("AC-02.3")
async def test_el_arnes_si_ve_el_indice_perdido_de_la_forma_de_antes(
    base_con_historial: AsyncEngine,
) -> None:
    """El control de la prueba de arriba, con «escanear»: los estados como parámetros, por el mismo camino,
    no usan el índice."""
    m = await _mesa(base_con_historial, ocupada=True)
    grupal = models.SesionGrupal

    async def de_antes(s: AsyncSession) -> None:
        await s.scalar(
            select(grupal.id).where(
                grupal.mesa_id == m.mesa_id, grupal.estado.in_(models.ESTADOS_SESION_VIVA)
            )
        )

    [(sql, parametros)] = await _mandadas(base_con_historial, de_antes)
    plan = await _con_el_generico(base_con_historial, sql, parametros)

    assert "uq_sesion_viva_por_mesa" not in plan["indices"], plan
    assert plan["filas"] > 1, plan  # las sesiones de otras noches de esa mesa


# ---------------------------------------------------------------------------
# Los platillos como se agregaron (T-4.132): el mismo camino que por `id`
# ---------------------------------------------------------------------------

COMO_SE_AGREGARON = "item_orden.agregado_en ASC NULLS FIRST, item_orden.id ASC"


async def _leer_la_mesa(s: AsyncSession, m: Mesa) -> None:
    """Todo lo que enseña platillos de esa mesa: el teléfono, la cuenta, la cocina y el detalle."""
    assert m.sesion_id is not None
    servicio_sesion.cache_estados.vaciar()  # que lea la base
    await servicio_sesion.foto_de_sesion(s, m.sesion_id)
    await ciclo.cuentas_de_la_sesion(s, m.sesion_id, restaurante_id=m.restaurante_id)
    await comanda.comandas_pendientes(s, m.restaurante_id)
    quien = select(models.OrdenPersonal).where(
        models.OrdenPersonal.sesion_id == m.sesion_id, models.OrdenPersonal.estado == "armando"
    )
    suya = (await s.scalars(quien.order_by(models.OrdenPersonal.id).limit(1))).one()
    await orden._orden_de_miembro(s, suya)
    await orden._items_que_ya_no_se_piden(s, suya)
    await s.execute(
        text("UPDATE miembro_sesion SET estado = 'flotante' WHERE sesion_id = :s"),
        {"s": m.sesion_id},
    )
    await ciclo.cuentas_en_la_mesa(s, m.sesion_id)


@pytest.mark.parametrize("modo", ["force_generic_plan", "force_custom_plan"])
async def test_ordenar_como_se_agregaron_no_cambia_el_camino(
    base_con_historial: AsyncEngine, modo: str
) -> None:
    """Ningún índice trae ese orden: se acomoda lo que ya se leyó. Cada lectura usa los índices que usaba
    ordenando por `id`, y no lee ni una fila más."""
    async with base_con_historial.connect() as conexion:
        # Una mesa donde alguien arma y alguien ya tiene platillos en la cocina.
        fila = await conexion.execute(
            text(
                "SELECT g.restaurante_id, g.mesa_id, o.usuario_id, g.id FROM sesion_grupal g "
                "JOIN operador_restaurante o ON o.restaurante_id = g.restaurante_id "
                "WHERE g.estado = 'activa' AND EXISTS (SELECT FROM orden_personal p "
                "WHERE p.sesion_id = g.id AND p.estado = 'armando') AND EXISTS (SELECT FROM comanda c "
                "WHERE c.sesion_id = g.id AND c.estado = 'abierta') ORDER BY g.id LIMIT 1"
            )
        )
        m = Mesa(*fila.one())
    mandadas = await _mandadas(base_con_historial, lambda s: _leer_la_mesa(s, m))
    lecturas = [x for x in mandadas if COMO_SE_AGREGARON in x[0]]
    # La orden que se arma, la huella de la cuenta, las cuentas, la cocina, mi orden, lo que ya no hay y
    # lo que quedó en la mesa.
    assert len(lecturas) == 7, [" ".join(sql.split())[:90] for sql, _ in lecturas]

    async with base_con_historial.connect() as conexion, conexion.begin():
        await conexion.execute(text("SELECT 1"))
        cruda: Any = (await conexion.get_raw_connection()).driver_connection
        for sql, parametros in lecturas:
            ahora = await explicar(cruda, sql, parametros, modo)
            por_id = sql.replace(COMO_SE_AGREGARON, "item_orden.id")
            antes = await explicar(cruda, por_id, parametros, modo)
            for que in ("indices", "enteras", "filas"):
                assert ahora[que] == antes[que], (que, sql, ahora, antes)


# ---------------------------------------------------------------------------
# Lo que contesta cada consulta cambiada: lo mismo que antes
# ---------------------------------------------------------------------------

# Escritos aquí a propósito, no leídos del código: si una lista cambia, estas pruebas lo dicen.
VIVOS = {"activa", "lista_para_enviar", "cuenta_cerrada", "pagada"}
SIN_LUGAR = {"retirado", "flotante"}
AHORA = datetime(2026, 12, 25, 20, 0, tzinfo=UTC)

Fabrica = Callable[..., Awaitable[Any]]


async def _guardar(s: AsyncSession, *filas: Any) -> None:
    s.add_all(filas)
    await s.flush()


async def _grupal(s: AsyncSession, mesa: models.Mesa, estado: str = "activa") -> Any:
    grupal = models.SesionGrupal(
        mesa_id=mesa.id,
        restaurante_id=mesa.restaurante_id,
        estado=estado,
        fin=None if estado in VIVOS else AHORA,
        cuenta_cerrada_en=AHORA if estado in ("cuenta_cerrada", "pagada") else None,
        pagada_en=AHORA if estado == "pagada" else None,
    )
    await _guardar(s, grupal)
    return grupal


def _miembro(grupal: Any, estado: str = "activo", unido_en: datetime = AHORA) -> Any:
    return models.MiembroSesion(
        sesion_id=grupal.id,
        alias="Ana",
        color_avatar="#B8860B",
        estado=estado,
        unido_en=unido_en,
        retirado_en=AHORA if estado == "retirado" else None,
        cuenta_cerrada_en=AHORA if estado in ("cuenta_cerrada", "pagada") else None,
        pago_validado_en=AHORA if estado == "pagada" else None,
    )


@pytest.mark.ac("AC-02.3")
async def test_que_duda_sigue_saliendo_no_cambia(
    sesion: AsyncSession, fabrica_restaurante: Fabrica, fabrica_mesa: Fabrica
) -> None:
    """Todos los estados de los dos comensales, resuelta o no, y quién entró antes; con las mismas dudas
    en otro restaurante, que sólo salen si se piden sus mesas."""
    esperadas: dict[UUID, set[UUID]] = {}
    for _ in range(2):
        mesa = await fabrica_mesa(await fabrica_restaurante())
        grupal = await _grupal(sesion, mesa)
        esperadas[grupal.id] = set()
        for sobre, por, resuelta, minutos in itertools.product(
            models.ESTADOS_MIEMBRO, models.ESTADOS_MIEMBRO, (False, True), (-1, 0, 1)
        ):
            quien = _miembro(grupal, sobre)
            dice = _miembro(grupal, por, AHORA + timedelta(minutes=minutos))
            await _guardar(sesion, quien, dice)
            duda = models.DudaMesa(
                sesion_id=grupal.id,
                sobre_miembro_id=quien.id,
                por_miembro_id=dice.id,
                creada_en=AHORA,
                resuelta_en=AHORA if resuelta else None,
            )
            await _guardar(sesion, duda)
            if not resuelta and minutos < 0 and not {sobre, por} & SIN_LUGAR:
                esperadas[grupal.id].add(quien.id)
    una, otra = esperadas

    for pedidas in ([una], [otra], [una, otra]):
        salen = await servicio_sesion.dudas_pendientes(sesion, pedidas)
        assert len(salen) == 16 * len(pedidas)  # 4 estados con lugar de cada lado
        for sid in pedidas:
            assert {d.sobre_miembro_id for d in salen if d.sesion_id == sid} == esperadas[sid]


@pytest.mark.ac("AC-02.3")
async def test_que_sesion_esta_viva_no_cambia(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_operador: Fabrica,
) -> None:
    """Escanear, «Dar entrada» y los teléfonos en la mesa, con la sesión en cada estado posible; y lo mismo
    en el restaurante de al lado, que no se mezcla: sus sesiones no cuentan, y el dueño de uno no da la llave
    de una mesa del otro."""
    restaurantes = [await fabrica_restaurante(), await fabrica_restaurante()]
    dueno = entrada.AutorPersonal(usuario_id=(await fabrica_operador(restaurantes[0])).usuario_id)
    en_lugar = len(set(models.ESTADOS_MIEMBRO) - SIN_LUGAR)
    de_cada_uno = []
    for restaurante in restaurantes:
        grupales = {}
        for estado in models.ESTADOS_SESION:
            mesa = await fabrica_mesa(restaurante)
            grupal = grupales[estado] = await _grupal(sesion, mesa, estado)
            await _guardar(sesion, *(_miembro(grupal, e) for e in models.ESTADOS_MIEMBRO))
        de_cada_uno.append(grupales)
    for grupales in de_cada_uno:
        for estado, grupal in grupales.items():
            viva = await entrada._id_sesion_viva(sesion, grupal.mesa_id)
            assert viva == (grupal.id if estado in VIVOS else None), estado
        telefonos = await comanda._telefonos_en_la_mesa(sesion, {g.id for g in grupales.values()})
        assert telefonos == {grupales[e].id: en_lugar for e in VIVOS}

    rid = restaurantes[0].id
    mesas, ajenas = ({e: g.mesa_id for e, g in grupales.items()} for grupales in de_cada_uno)
    await sesion.commit()  # «Dar entrada» da marcha atrás al negarse
    for mesa_id in ajenas.values():
        with pytest.raises(ErrorCarta) as ajena:
            await llaves.dar_del_personal(sesion, rid, mesa_id, dueno, sesion_vista=None)
        assert ajena.value.http == 404
    for estado, mesa_id in mesas.items():
        # Quien vio la mesa libre: si hay una sesión viva, su llave no sale.
        codigo = None
        try:
            await llaves.dar_del_personal(sesion, rid, mesa_id, dueno, sesion_vista=None)
        except ErrorCarta as error:
            codigo = error.codigo
        assert codigo == (
            None
            if estado not in VIVOS
            else "CERRAR_PRIMERO"
            if estado in ("cuenta_cerrada", "pagada")
            else "SESION_NO_VIGENTE"
        ), estado


@pytest.mark.ac("AC-02.3")
@pytest.mark.parametrize("estado", sorted(VIVOS))
async def test_la_mesa_vista_libre_relee_todos_los_estados_vivos(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_operador: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
    estado: str,
) -> None:
    """Otra persona abrió la mesa entre la primera lectura de «Dar entrada» y su candado: la relectura ve esa
    sesión en cualquiera de sus estados vivos y no da la llave."""
    restaurante = await fabrica_restaurante()
    dueno = entrada.AutorPersonal(usuario_id=(await fabrica_operador(restaurante)).usuario_id)
    mesa = await fabrica_mesa(restaurante)
    await _grupal(sesion, mesa, estado)
    rid, mesa_id = restaurante.id, mesa.id
    await sesion.commit()
    original, veces = sesion.scalar, itertools.count()

    async def scalar(consulta: Any, *a: Any, **k: Any) -> Any:
        if next(veces) == 0:  # la primera lectura todavía la ve libre
            assert "sesion_grupal.estado IN" in str(consulta)
            return None
        return await original(consulta, *a, **k)

    monkeypatch.setattr(sesion, "scalar", scalar)
    with pytest.raises(ErrorCarta) as negada:
        await llaves.dar_del_personal(sesion, rid, mesa_id, dueno, sesion_vista=None)

    assert negada.value.codigo == "SESION_NO_VIGENTE"


@pytest.mark.ac("AC-02.3")
async def test_la_llave_que_sustituye_dar_entrada_no_cambia(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_operador: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    """«Dar entrada» sustituye la llave del personal o del dueño de esa mesa, y ninguna otra, tampoco la del
    restaurante de al lado; y el piso enseña la del personal, nunca la de un comensal."""
    restaurante = await fabrica_restaurante()
    usuario_id = (await fabrica_operador(restaurante)).usuario_id
    mesero = await fabrica_personal(restaurante)
    dueno = entrada.AutorPersonal(usuario_id=usuario_id)
    mesa, vecina, de_comensal = [await fabrica_mesa(restaurante) for _ in range(3)]
    grupal, solo_comensales = await _grupal(sesion, mesa), await _grupal(sesion, de_comensal)
    ana, beto = _miembro(grupal), _miembro(solo_comensales)
    await _guardar(sesion, ana, beto)
    al_lado = await fabrica_restaurante()
    otro_dueno = (await fabrica_operador(al_lado)).usuario_id
    mesa_ajena = await fabrica_mesa(al_lado)

    def llave(en: models.Mesa, dada_por: str, **quien: Any) -> models.LlaveMesa:
        return models.LlaveMesa(
            restaurante_id=en.restaurante_id,
            mesa_id=en.id,
            dada_por=dada_por,
            cifras_hash="0" * 64,
            token_hash=next(huellas),
            cupo=4,
            creada_en=datetime.now(UTC),
            vence_en=datetime.now(UTC) + timedelta(minutes=5),
            **quien,
        )

    huellas = (f"{n:064x}" for n in itertools.count(1))
    de_ana = llave(mesa, "comensal", sesion_id=grupal.id, miembro_id=ana.id)
    # La única de su mesa: en `mesa` la del personal taparía a la de Ana, y en qué orden salgan no se sabe.
    de_beto = llave(de_comensal, "comensal", sesion_id=solo_comensales.id, miembro_id=beto.id)
    de_la_vecina = llave(vecina, "operador", usuario_id=usuario_id)
    ajena = llave(mesa_ajena, "operador", usuario_id=otro_dueno)
    await _guardar(sesion, de_ana, de_beto, de_la_vecina, ajena)

    for dador, quien in (
        ("personal", {"personal_id": mesero.id}),
        ("operador", {"usuario_id": usuario_id}),
    ):
        await sesion.execute(
            text(
                "UPDATE llave_mesa SET sustituida_en = clock_timestamp() + interval '1 s' "
                "WHERE mesa_id = :m AND dada_por <> 'comensal' AND sustituida_en IS NULL"
            ),
            {"m": mesa.id},
        )
        anterior = llave(mesa, dador, sesion_id=grupal.id, **quien)
        await _guardar(sesion, anterior)
        dada = await llaves.dar_del_personal(
            sesion, restaurante.id, mesa.id, dueno, sesion_vista=grupal.id
        )
        vigentes = await sesion.scalars(
            text(
                "SELECT id FROM llave_mesa WHERE sustituida_en IS NULL AND restaurante_id IN (:r, :o)"
            ),
            {"r": restaurante.id, "o": al_lado.id},
        )
        siguen = {de_ana.id, de_beto.id, de_la_vecina.id, ajena.id}
        assert set(vigentes) == {dada.id, *siguen}, dador

    vivas = {
        g.mesa_id: comanda._Viva(g.id, g.mesa_id, g.estado, g.inicio, False)
        for g in (grupal, solo_comensales)
    }
    todas = [mesa.id, vecina.id, de_comensal.id, mesa_ajena.id]
    en_curso = await comanda._llaves_en_curso(sesion, restaurante.id, todas, vivas)
    assert {m: datos["dada_por"] for m, datos in en_curso.items()} == {
        mesa.id: "operador",
        vecina.id: "operador",
    }


@pytest.mark.ac("AC-02.3")
async def test_que_comandas_salen_no_cambia(
    sesion: AsyncSession, fabrica_restaurante: Fabrica, fabrica_mesa: Fabrica
) -> None:
    """Cada estado de una comanda con cada estado de su sesión, y las del restaurante de al lado."""
    guardadas: dict[UUID, tuple[UUID, str, str]] = {}
    restaurantes = [await fabrica_restaurante(), await fabrica_restaurante()]
    for restaurante, de_la_sesion in itertools.product(restaurantes, models.ESTADOS_SESION):
        grupal = await _grupal(sesion, await fabrica_mesa(restaurante), de_la_sesion)
        for numero, estado in enumerate(models.EstadoComanda, start=1):
            fila = models.Comanda(
                restaurante_id=restaurante.id,
                mesa_id=grupal.mesa_id,
                sesion_id=grupal.id,
                secuencia=numero,
                estado=estado,
                creada_en=AHORA,
                atendida_en=AHORA if estado in ("atendida", "servida") else None,
                servida_en=AHORA if estado == "servida" else None,
            )
            await _guardar(sesion, fila)
            guardadas[fila.id] = (restaurante.id, de_la_sesion, estado.value)

    rid = restaurantes[0].id
    for filtro in (None, *(e.value for e in models.EstadoComanda)):
        pedidos = {filtro} if filtro else {"abierta", "atendida"}
        historial = filtro in ("servida", "cancelada")
        esperadas = {
            str(i)
            for i, (de, de_la_sesion, estado) in guardadas.items()
            if de == rid and estado in pedidos and (historial or de_la_sesion in VIVOS)
        }
        salen = await comanda.comandas_pendientes(sesion, rid, filtro)
        assert {str(c.id) for c in salen.comandas} == esperadas, filtro


@pytest.mark.ac("AC-02.3")
async def test_que_sesiones_huerfanas_se_cierran_no_cambia(
    sesion: AsyncSession, fabrica_restaurante: Fabrica, fabrica_mesa: Fabrica
) -> None:
    """Una sesión en cada estado, con su mesa de baja y con su mesa en uso, en un restaurante abierto y en uno
    apagado: se cierran las vivas de una mesa de baja o de un restaurante apagado, y las demás se quedan como
    estaban."""
    abierto, apagado = await fabrica_restaurante(), await fabrica_restaurante(activo=False)
    guardadas = [
        (
            await _grupal(sesion, await fabrica_mesa(restaurante, activa=activa), estado),
            estado,
            not (activa and restaurante is abierto) and estado in VIVOS,
        )
        for restaurante, activa, estado in itertools.product(
            (abierto, apagado), (False, True), models.ESTADOS_SESION
        )
    ]

    cerradas = await servicio_sesion.cerrar_huerfanas(sesion)

    assert set(cerradas) == {grupal.id for grupal, _, se_cierra in guardadas if se_cierra}
    for grupal, estado, se_cierra in guardadas:
        await sesion.refresh(grupal)
        assert grupal.estado == ("cerrada" if se_cierra else estado)


# ---------------------------------------------------------------------------
# Los candados: los mismos, y en el mismo orden
# ---------------------------------------------------------------------------


def _candados(mandadas: Sequence[Mandada]) -> list[str]:
    """De cada sentencia que toma una fila, su tabla y con qué candado."""
    tomados = []
    for sql, _ in mandadas:
        junta = " ".join(sql.split())
        if (
            candado := re.search(r"FOR (?:NO KEY |KEY )?(?:UPDATE|SHARE).*?(?=\)|$)", junta)
        ) is not None:
            tabla = re.search(r"FROM (\w+)", junta)
            assert tabla is not None
            tomados.append(f"{tabla[1]} {candado[0]}")
        elif junta.startswith(("UPDATE", "WITH")):
            tomados.append(junta.split()[1])
    return tomados


@pytest.mark.ac("AC-02.3")
async def test_los_candados_son_los_mismos(base_con_historial: AsyncEngine) -> None:
    """Los que tomaba el código de antes (el informe compara además cada sentencia entera)."""
    ocupada = await _mesa(base_con_historial, ocupada=True)
    libre = await _mesa(base_con_historial, ocupada=False)

    async def candados(hacer: Callable[[AsyncSession], Awaitable[Any]]) -> list[str]:
        return _candados(await _mandadas(base_con_historial, hacer))

    assert await candados(servicio_sesion.cerrar_huerfanas) == [
        "sesion_grupal FOR NO KEY UPDATE SKIP LOCKED"
    ]
    assert await candados(lambda s: _dar(s, ocupada)) == [
        "sesion_grupal FOR NO KEY UPDATE",
        "mesa FOR NO KEY UPDATE OF mesa",
        "llave_mesa",
    ]
    assert await candados(lambda s: _dar(s, libre)) == [
        "mesa FOR UPDATE OF mesa",
        "llave_mesa",
    ]
