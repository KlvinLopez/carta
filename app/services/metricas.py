"""Métricas del piloto por restaurante (T-4.6, AC-24.3, 01 §1). Sin FastAPI.

Tres lectores: `GET /admin/restaurantes/{rid}/resumen` (`resumen`: las tres cuentas de hoy y de la
semana, y M1–M4 y G1 de un rango), `GET /admin/restaurantes/{rid}/liberadas-sin-pago`
(`liberadas_sin_pago`, sólo del dueño, T-4.54) y `scripts/reporte_semanal.py` (`reporte`: lo del
resumen más los platillos y las horas). `app/core/metricas.py` es otra cosa: la salud del proceso
(T-4.2).

**El día es el del restaurante.** Un rango va de la medianoche local de `desde` a la medianoche
local que sigue a `hasta` (los dos inclusive), y esas dos medianoches se pasan a UTC en Python con
su zona (`limites`): un día de 23 o de 25 horas se cuenta entero, y la hora de la base nunca decide.
Es la misma regla con la que `analitica.dia_del_restaurante` fecha cada visita y cada conteo.

**Qué día le toca a cada cosa**, para una mesa que cruza la medianoche:

- Las cuentas (`Cuentas`) y G1: cada hecho, en el día en que pasó. La mesa, cuando nació
  (`sesion_grupal.inicio`); el comensal, cuando entró (`miembro_sesion.unido_en`); la comanda,
  cuando se mandó (`comanda.creada_en`).
- M1–M4 son de la **mesa**: el rango elige las mesas que nacieron en él y de cada una se mira toda
  su comida, también lo que hizo ya pasada la medianoche. Con el día de la visita, una mesa que
  abrió dos platillos antes de las doce y uno después no contaría en ninguno de los dos días.

**Las lecturas que se tomaron** donde la definición admite dos:

- *Mesas* son sesiones, no mesas físicas: la mesa 4 con tres grupos en la noche cuenta tres (01 §1).
- *Comensales que entraron* son entradas. Quien sale de la mesa y vuelve cuenta dos veces: el
  comensal es anónimo y su segunda entrada es otra fila, sin nada que la una a la primera.
- *Comandas* cuenta todas, también las canceladas, como el resumen del turno del capitán.
- *M2* suma aperturas de platillo de toda la mesa: la visita no guarda cuáles (ADR-022), así que
  abrir tres veces el mismo cuenta tres. Sin ninguna visita registrada en el rango es `None`: no se
  sabe si exploraron. Lo que alguien miró **antes** de unirse a la mesa no llega al servidor. En la
  semana en que se desplegó T-4.28, las mesas de antes no tienen visita y cuentan como que no
  exploraron.
- *M1* puede pasar de 1 sin que el dato del restaurante esté mal: quien se cambia de mesa deja dos
  sesiones. Una mesa liberada con «No había nadie» también es una sesión.
- *M3* y *M4* cuentan la comanda que después se canceló: la mesa sí mandó su orden.
- *G1* cuenta la comanda que estuvo más de `Settings.G1_UMBRAL_MINUTOS` sin que nadie la atendiera,
  aunque se atendiera después. La que el personal canceló antes de ese plazo no cuenta (alguien la
  vio); la que canceló después, sí. Una que sigue abierta cuenta desde que pasa el plazo.

**Sin datos es `None`, nunca 0**: sin `mesas_servidas` no hay M1; sin mesas en el rango, no hay M2 ni
M3; sin comandas, no hay M4 ni G1 (cero perdidas de cero comandas no dice nada). Con el denominador
puesto, un 0 es un 0: el restaurante sirvió 40 mesas y ninguna usó Carta.

**Que no estorbe al servicio** lo cuidan cuatro cosas. Todo corre en una transacción de sólo lectura
(la base rechaza una escritura), sin candados y con plazo por sentencia. La ruta, además, lee de a
`LECTURAS_A_LA_VEZ` por worker (`_turno`): los demás esperan **sin conexión tomada**, porque un rango
largo pedido muchas veces a la vez se quedaba con todas las del worker y las demás rutas daban 503. Y
un operador tiene su propio límite por minuto (`app.api.admin.limites.contar_resumen`), para que quien
abusa no llene esa fila. Pasado el plazo o la espera, 503 `SERVICIO_OCUPADO`. Lo que se midió, antes y
después: docs/plan/perf/2026-12-22-metricas-del-restaurante.md.

**Nada de un comensal:** el resumen y el reporte sólo dan cuentas y nombres de platillos. Con pocas
mesas, hasta una cuenta señala a alguien, y por eso el reporte calla lo que se miró
(`scripts/reporte_semanal.py`). La ruta no tiene ese mínimo: no nombra platillos, y uno por rango se
saltaría restando dos rangos.

**Las liberadas sin cobrar** (AC-29.18) son de una mesa: cuál, cuándo, quién del restaurante la
liberó y cuánto quedó. El monto no se guarda: se calcula de los cargos y del reparto, que desde que
la mesa se cierra ya no cambian, con la regla de `ciclo.liberar` (todo lo vigente y confirmado menos
la parte de quien ya había pagado).
"""

from __future__ import annotations

import asyncio
import weakref
from collections import Counter
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import Select, and_, case, func, or_, select, text, true
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.errores import ErrorCarta, sqlstate_de
from app.db.models import (
    CategoriaMenu,
    Comanda,
    ComandaOrden,
    ConteoPlatilloDia,
    EstadoComanda,
    ItemOrden,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Platillo,
    RepartoCargo,
    SesionGrupal,
    VisitaAnalitica,
)
from app.services.analitica import dia_del_restaurante

# La misma zona, con el mismo respaldo, que fecha las visitas y los conteos: con otra, un conteo y
# su rango podrían quedar en días distintos.
from app.services.analitica import zona_de as zona_del_restaurante

# La regla de qué se debe y quién firma cada paso son del ciclo de la mesa; aquí sólo se leen.
from app.services.ciclo import ESTADOS_ORDEN_CON_CARGOS, _nombres
from app.services.orden import a_centavos, repartir

# Un trimestre completo [supuesto, 04 §8 T-4.6].
MAX_DIAS_RANGO = 92
# M2 (01 §1): desde cuántos platillos abiertos «exploró» una mesa.
PLATILLOS_PARA_EXPLORAR = 3
# Plazo de cada sentencia. [Supuesto: el panel espera como mucho eso.] La más lenta que se midió, con
# 40 mesas, 24 meses de historial y 92 días de rango, queda muy por debajo:
# docs/plan/perf/2026-12-22-metricas-del-restaurante.md.
PLAZO_SENTENCIA_MS = 2_000
RETRY_AFTER_S = 5
# Cuántos resúmenes lee a la vez cada worker y cuánto espera el siguiente [supuestos].
LECTURAS_A_LA_VEZ = 2
ESPERA_TURNO_S = 2.0
_SENTENCIA_CANCELADA = "57014"  # `statement_timeout`
# Las liberadas sin cobrar: cuántos días se miran (AC-29.18), contando hoy, y cuántas como mucho.
DIAS_LIBERADAS = 30
MAX_LIBERADAS = 20  # [supuesto: una lista de panel; si hay más, se dice]
# Toda zona vigente dista de UTC un múltiplo de 15 minutos: con esa rejilla la hora local se calcula
# en Python, con las mismas zonas que el resto del módulo.
_REJILLA = timedelta(minutes=15)


@dataclass(frozen=True)
class Cuentas:
    """Las tres cuentas de unos días: mesas, comensales que entraron y comandas."""

    desde: date
    hasta: date
    mesas: int
    comensales: int
    comandas: int


@dataclass(frozen=True)
class Metricas:
    """M1–M4 y G1 de un rango, con las cuentas de las que salen. `None` es «sin datos»."""

    desde: date
    hasta: date
    mesas: int
    mesas_servidas: int | None
    mesas_con_visita: int
    mesas_que_exploraron: int
    mesas_que_ordenaron: int
    comandas: int
    m1_tasa_de_escaneo: float | None
    m2_exploracion: float | None
    m3_tasa_de_orden: float | None
    m4_segundos_hasta_comanda: float | None
    g1_comandas_sin_atender: int | None
    g1_umbral_minutos: int


@dataclass(frozen=True)
class Resumen:
    zona_horaria: str
    hoy: Cuentas
    semana: Cuentas
    metricas: Metricas | None


@dataclass(frozen=True)
class LiberadaSinPago:
    """Una mesa que se liberó con consumo sin cobrar. `dia` y `hora` son los del restaurante;
    `quien` es `None` si es la cuenta de un dueño sin nombre."""

    mesa: int
    dia: date
    hora: str
    quien: str | None
    fuiste_tu: bool
    sin_pagar_centavos: int


@dataclass(frozen=True)
class LiberadasSinPago:
    hoy: date
    desde: date
    mesas: tuple[LiberadaSinPago, ...]
    hay_mas: bool


@dataclass(frozen=True)
class PlatilloDelRango:
    """Un nombre de la carta con movimiento en el rango (`_por_nombre`). `piezas` son las vigentes;
    `pedido` dice si salió en alguna comanda, en esta o en otra categoría y aunque después se
    cancelara (alguien lo quiso)."""

    nombre: str
    categoria: str | None
    vistas: int
    piezas: int
    pedido: bool


@dataclass(frozen=True)
class Reporte:
    zona_horaria: str
    hoy: date
    cuentas: Cuentas
    metricas: Metricas
    platillos: tuple[PlatilloDelRango, ...]
    entradas_por_hora: tuple[tuple[int, int], ...]  # (hora local 0–23, comensales que entraron)


# ---------------------------------------------------------------------------
# Los días del restaurante
# ---------------------------------------------------------------------------


def _rango_invalido(mensaje: str) -> ErrorCarta:
    return ErrorCarta("PAYLOAD_INVALIDO", mensaje, 422, {"errores": []})


def limites(zona: str | None, desde: date, hasta: date) -> tuple[datetime, datetime]:
    """[medianoche local de `desde`, medianoche local que sigue a `hasta`) en UTC. Donde esa
    medianoche no existe (el reloj salta a la 1:00) es el instante del salto; donde pasa dos veces,
    la primera."""
    tz = zona_del_restaurante(zona)
    try:
        inicio = datetime.combine(desde, time.min, tzinfo=tz).astimezone(UTC)
        fin = datetime.combine(hasta + timedelta(days=1), time.min, tzinfo=tz).astimezone(UTC)
    except OverflowError:
        raise _rango_invalido("Esas fechas están fuera del calendario.") from None
    return inicio, fin


def comprobar_rango(desde: date | None, hasta: date | None) -> tuple[date, date] | None:
    """Los dos días o ninguno, en orden y hasta `MAX_DIAS_RANGO`; si no, 422."""
    if desde is None and hasta is None:
        return None
    if desde is None or hasta is None:
        raise _rango_invalido("Manda `desde` y `hasta`, o ninguno de los dos.")
    if hasta < desde:
        raise _rango_invalido("`hasta` no puede ser anterior a `desde`.")
    if (hasta - desde).days + 1 > MAX_DIAS_RANGO:
        raise _rango_invalido(f"El rango es de {MAX_DIAS_RANGO} días como mucho.")
    return desde, hasta


def lunes_de(dia: date) -> date:
    """El lunes de la semana ISO de `dia`, la misma del reporte (`2026-W47`)."""
    return dia - timedelta(days=dia.weekday())


# ---------------------------------------------------------------------------
# Por turnos, sólo lectura y con plazo
# ---------------------------------------------------------------------------

_turnos: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    weakref.WeakKeyDictionary()
)


def _ocupado() -> ErrorCarta:
    return ErrorCarta(
        "SERVICIO_OCUPADO",
        "No pudimos calcular el resumen a tiempo; inténtalo en un momento.",
        503,
        cabeceras={"Retry-After": str(RETRY_AFTER_S)},
    )


@asynccontextmanager
async def _turno(sesion: AsyncSession) -> AsyncIterator[None]:
    """Uno de los `LECTURAS_A_LA_VEZ` turnos del worker. La conexión de `sesion` se devuelve **antes**
    de esperar, y otra vez antes de soltar el turno: así, entre los que leen y los que esperan nunca
    hay más conexiones tomadas que turnos. Deshace la transacción de quien llama."""
    await sesion.rollback()
    turnos = _turnos.setdefault(asyncio.get_running_loop(), asyncio.Semaphore(LECTURAS_A_LA_VEZ))
    try:
        async with asyncio.timeout(ESPERA_TURNO_S):
            await turnos.acquire()
    except TimeoutError:
        raise _ocupado() from None
    try:
        yield
    finally:
        try:
            await sesion.rollback()
        finally:
            turnos.release()


@asynccontextmanager
async def _lectura(sesion: AsyncSession, plazo_ms: int) -> AsyncIterator[datetime]:
    """Deja la transacción en sólo lectura y con plazo por sentencia, y da la hora de la base (la que
    fecha las comandas). Vale hasta el final de la transacción: quien llama no escribe después."""
    try:
        ahora = await sesion.scalar(
            text(
                "SELECT clock_timestamp() FROM (SELECT "
                "set_config('transaction_read_only', 'on', true), "
                "set_config('statement_timeout', :plazo, true), "
                # Con dos años de historial, compilarlas tardaba tanto como correrlas.
                "set_config('jit', 'off', true)) AS ajustes"
            ),
            {"plazo": f"{plazo_ms}ms"},
        )
        assert isinstance(ahora, datetime)
        yield ahora
    except DBAPIError as error:
        if sqlstate_de(error) != _SENTENCIA_CANCELADA:
            raise
        raise _ocupado() from error


# ---------------------------------------------------------------------------
# Las consultas (todas llevan el restaurante)
# ---------------------------------------------------------------------------


def consulta_cuentas(
    restaurante_id: UUID, inicio: datetime, corte: datetime, fin: datetime
) -> Select[*tuple[Any, ...]]:
    """Las tres cuentas de [inicio, fin) y, de ellas, las de [corte, fin): la semana y hoy en una
    sola sentencia, así que hoy nunca suma más que la semana."""
    mesas = (
        select(
            func.count().label("mesas"),
            func.count().filter(SesionGrupal.inicio >= corte).label("mesas_corte"),
        )
        .where(
            SesionGrupal.restaurante_id == restaurante_id,
            SesionGrupal.inicio >= inicio,
            SesionGrupal.inicio < fin,
        )
        .subquery("m")
    )
    comensales = (
        select(
            func.count().label("comensales"),
            func.count().filter(MiembroSesion.unido_en >= corte).label("comensales_corte"),
        )
        .select_from(MiembroSesion)
        .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
        .where(
            SesionGrupal.restaurante_id == restaurante_id,
            # Sólo las mesas que vivieron en el rango: sin esto se leerían los comensales de todo el
            # historial para descartarlos por su hora.
            SesionGrupal.inicio < fin,
            or_(SesionGrupal.fin.is_(None), SesionGrupal.fin >= inicio),
            MiembroSesion.unido_en >= inicio,
            MiembroSesion.unido_en < fin,
        )
        .subquery("e")
    )
    comandas = (
        select(
            func.count().label("comandas"),
            func.count().filter(Comanda.creada_en >= corte).label("comandas_corte"),
        )
        .where(
            Comanda.restaurante_id == restaurante_id,
            Comanda.creada_en >= inicio,
            Comanda.creada_en < fin,
        )
        .subquery("c")
    )
    return select(mesas, comensales, comandas).select_from(
        mesas.join(comensales, true()).join(comandas, true())
    )


def consulta_mesas(
    restaurante_id: UUID, inicio: datetime, fin: datetime
) -> Select[*tuple[Any, ...]]:
    """Lo que piden M1–M4 de las mesas que nacieron en [inicio, fin). Cada mesa es **una** fila, con sus
    visitas y sus comandas sumadas aparte: unir las dos tablas a la mesa multiplicaría visitas por
    comandas. Van como subconsultas de cada mesa para que lo que se lee crezca con las mesas del
    rango; con `GROUP BY` y `JOIN` el planificador recorría los comensales y las visitas de todos los
    restaurantes."""
    platillos = (
        select(func.sum(VisitaAnalitica.veces_platillo))
        .join(MiembroSesion, MiembroSesion.id == VisitaAnalitica.miembro_id)
        .where(MiembroSesion.sesion_id == SesionGrupal.id)
        .correlate(SesionGrupal)
        .scalar_subquery()
    )
    primera = (
        select(func.min(Comanda.creada_en))
        .where(Comanda.sesion_id == SesionGrupal.id)
        .correlate(SesionGrupal)
        .scalar_subquery()
    )
    mesas = (
        select(SesionGrupal.inicio, platillos.label("platillos"), primera.label("primera"))
        .where(
            SesionGrupal.restaurante_id == restaurante_id,
            SesionGrupal.inicio >= inicio,
            SesionGrupal.inicio < fin,
        )
        .cte("m")
        # Sin esto el planificador aplana la consulta y repite cada subconsulta en cada agregado.
        .prefix_with("MATERIALIZED")
    )
    espera = func.extract("epoch", mesas.c.primera - mesas.c.inicio)
    return select(
        func.count().label("mesas"),
        # Sin ninguna visita la suma es nula, y sin ninguna comanda, su primera hora: `count` las salta.
        func.count(mesas.c.platillos).label("con_visita"),
        func.count().filter(mesas.c.platillos >= PLATILLOS_PARA_EXPLORAR).label("exploraron"),
        func.count(mesas.c.primera).label("ordenaron"),
        # La mediana también salta los nulos: sólo entran las mesas que pidieron.
        func.percentile_cont(0.5).within_group(espera).label("mediana_s"),
    )


def consulta_g1(
    restaurante_id: UUID, inicio: datetime, fin: datetime, ahora: datetime, umbral: timedelta
) -> Select[*tuple[Any, ...]]:
    """Las comandas mandadas en [inicio, fin) y cuántas pasaron el umbral sin atender."""
    # Una comanda sólo queda `cancelada` al cancelarse su último ítem (`correcciones`): esa es su
    # hora, y no hay columna que la guarde aparte.
    cancelada_en = (
        select(func.max(ItemOrden.cancelado_en))
        .join(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
        .where(ComandaOrden.comanda_id == Comanda.id)
        .correlate(Comanda)
        .scalar_subquery()
    )
    vista_en = func.coalesce(
        Comanda.atendida_en,
        case((Comanda.estado == EstadoComanda.cancelada, cancelada_en)),
        ahora,
    )
    return select(
        func.count().label("comandas"),
        func.count().filter(vista_en - Comanda.creada_en > umbral).label("sin_atender"),
    ).where(
        Comanda.restaurante_id == restaurante_id,
        Comanda.creada_en >= inicio,
        Comanda.creada_en < fin,
    )


def consulta_platillos(
    restaurante_id: UUID, desde: date, hasta: date, inicio: datetime, fin: datetime
) -> Select[*tuple[Any, ...]]:
    """Un renglón por platillo del restaurante con vistas o pedidos en el rango, también los que ya
    no están en la carta. Vistas y piezas se suman aparte, por lo mismo que en `consulta_mesas`. Las
    vistas entran por los platillos del restaurante y la llave `(platillo_id, dia)`: por el día se
    leían los conteos de todos los restaurantes."""
    vistas = (
        select(func.sum(ConteoPlatilloDia.vistas))
        .where(
            ConteoPlatilloDia.platillo_id == Platillo.id,
            ConteoPlatilloDia.dia.between(desde, hasta),
        )
        .correlate(Platillo)
        .scalar_subquery()
    )
    suyos = (
        select(
            Platillo.id,
            Platillo.nombre,
            CategoriaMenu.nombre.label("categoria"),
            vistas.label("vistas"),
        )
        .outerjoin(
            CategoriaMenu,
            and_(
                CategoriaMenu.id == Platillo.categoria_id,
                CategoriaMenu.restaurante_id == Platillo.restaurante_id,
            ),
        )
        .where(Platillo.restaurante_id == restaurante_id)
        .cte("s")
        .prefix_with("MATERIALIZED")
    )
    pedidos = (
        select(
            ItemOrden.platillo_id,
            func.coalesce(
                func.sum(ItemOrden.cantidad).filter(ItemOrden.estado == "vigente"), 0
            ).label("piezas"),
        )
        .join(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
        .join(Comanda, Comanda.id == ComandaOrden.comanda_id)
        .where(
            Comanda.restaurante_id == restaurante_id,
            Comanda.creada_en >= inicio,
            Comanda.creada_en < fin,
        )
        .group_by(ItemOrden.platillo_id)
        .subquery("p")
    )
    return (
        select(
            suyos.c.nombre,
            suyos.c.categoria,
            func.coalesce(suyos.c.vistas, 0).label("vistas"),
            func.coalesce(pedidos.c.piezas, 0).label("piezas"),
            pedidos.c.platillo_id.is_not(None).label("pedido"),
        )
        .select_from(suyos)
        .outerjoin(pedidos, pedidos.c.platillo_id == suyos.c.id)
        .where(or_(suyos.c.vistas.is_not(None), pedidos.c.platillo_id.is_not(None)))
        .order_by(suyos.c.nombre, suyos.c.id)
    )


def consulta_entradas(
    restaurante_id: UUID, inicio: datetime, fin: datetime
) -> Select[*tuple[Any, ...]]:
    """Cuántos comensales entraron en cada cuarto de hora de [inicio, fin), en UTC."""
    cuarto = func.date_bin(_REJILLA, MiembroSesion.unido_en, datetime(2000, 1, 1, tzinfo=UTC))
    return (
        select(cuarto.label("cuarto"), func.count().label("entradas"))
        .select_from(MiembroSesion)
        .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
        .where(
            SesionGrupal.restaurante_id == restaurante_id,
            SesionGrupal.inicio < fin,
            or_(SesionGrupal.fin.is_(None), SesionGrupal.fin >= inicio),
            MiembroSesion.unido_en >= inicio,
            MiembroSesion.unido_en < fin,
        )
        .group_by(text("1"))
    )


def consulta_liberadas(restaurante_id: UUID, inicio: datetime) -> Select[*tuple[Any, ...]]:
    """Las mesas liberadas sin cobrar desde `inicio`, la última primero, con su marca (quién). Una
    más de las que se enseñan, para saber si hay más."""
    return (
        select(SesionGrupal.id, SesionGrupal.fin, Mesa.numero, MarcaCiclo)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(
            MarcaCiclo,
            and_(
                MarcaCiclo.sesion_id == SesionGrupal.id,
                MarcaCiclo.paso == "liberada_con_cargos",
            ),
        )
        .where(
            SesionGrupal.restaurante_id == restaurante_id,
            SesionGrupal.liberada_sin_pago,
            SesionGrupal.fin >= inicio,
        )
        .order_by(SesionGrupal.fin.desc(), SesionGrupal.id)
        .limit(MAX_LIBERADAS + 1)
    )


def consulta_cargos(sesiones: Sequence[UUID]) -> Select[*tuple[Any, ...]]:
    """Cada cargo vigente y confirmado de esas sesiones, con quién responde y si le validaron el
    pago. Un cargo sin filas de reparto sale una vez, sin nadie."""
    return (
        select(
            OrdenPersonal.sesion_id,
            ItemOrden.id,
            ItemOrden.subtotal,
            RepartoCargo.posicion,
            RepartoCargo.parte_pb,
            MiembroSesion.pago_validado_en,
        )
        .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
        .outerjoin(RepartoCargo, RepartoCargo.item_id == ItemOrden.id)
        .outerjoin(MiembroSesion, MiembroSesion.id == RepartoCargo.miembro_id)
        .where(
            OrdenPersonal.sesion_id.in_(sesiones),
            OrdenPersonal.estado.in_(ESTADOS_ORDEN_CON_CARGOS),
            ItemOrden.estado == "vigente",
        )
        # El orden de `orden.consumo_por_miembro`: decide a quién le tocan los centavos que sobran.
        .order_by(ItemOrden.id, RepartoCargo.posicion, RepartoCargo.id)
    )


# ---------------------------------------------------------------------------
# Los números
# ---------------------------------------------------------------------------


def _tasa(parte: int, total: int | None) -> float | None:
    return parte / total if total else None


async def _metricas(
    sesion: AsyncSession,
    restaurante_id: UUID,
    zona: str | None,
    desde: date,
    hasta: date,
    mesas_servidas: int | None,
    ahora: datetime,
) -> Metricas:
    inicio, fin = limites(zona, desde, hasta)
    minutos = settings.G1_UMBRAL_MINUTOS
    m = (await sesion.execute(consulta_mesas(restaurante_id, inicio, fin))).one()
    g = (
        await sesion.execute(
            consulta_g1(restaurante_id, inicio, fin, ahora, timedelta(minutes=minutos))
        )
    ).one()
    return Metricas(
        desde=desde,
        hasta=hasta,
        mesas=m.mesas,
        mesas_servidas=mesas_servidas,
        mesas_con_visita=m.con_visita,
        mesas_que_exploraron=m.exploraron,
        mesas_que_ordenaron=m.ordenaron,
        comandas=g.comandas,
        m1_tasa_de_escaneo=_tasa(m.mesas, mesas_servidas),
        m2_exploracion=_tasa(m.exploraron, m.mesas) if m.con_visita else None,
        m3_tasa_de_orden=_tasa(m.ordenaron, m.mesas),
        m4_segundos_hasta_comanda=None if m.mediana_s is None else float(m.mediana_s),
        g1_comandas_sin_atender=g.sin_atender if g.comandas else None,
        g1_umbral_minutos=minutos,
    )


async def _cuentas(
    sesion: AsyncSession,
    restaurante_id: UUID,
    zona: str | None,
    desde: date,
    corte: date,
    hasta: date,
) -> tuple[Cuentas, Cuentas]:
    """Las cuentas de [desde, hasta] y las de [corte, hasta]."""
    inicio, fin = limites(zona, desde, hasta)
    f = (
        await sesion.execute(
            consulta_cuentas(restaurante_id, inicio, limites(zona, corte, corte)[0], fin)
        )
    ).one()
    return (
        Cuentas(desde, hasta, f.mesas, f.comensales, f.comandas),
        Cuentas(corte, hasta, f.mesas_corte, f.comensales_corte, f.comandas_corte),
    )


async def resumen(
    sesion: AsyncSession,
    restaurante_id: UUID,
    zona: str | None,
    *,
    desde: date | None = None,
    hasta: date | None = None,
    mesas_servidas: int | None = None,
    ahora: datetime | None = None,
) -> Resumen:
    """Hoy y la semana en curso (de lunes a hoy) y, con `desde` y `hasta`, las métricas de ese rango.
    422 si el rango no vale o si llegan `mesas_servidas` sin rango. **Deshace la transacción de
    `sesion`** antes y después de leer (`_turno`): lo que quien llama haya cargado con ella caduca."""
    rango = comprobar_rango(desde, hasta)
    if rango is None and mesas_servidas is not None:
        raise _rango_invalido("`mesas_servidas` son las de un rango: manda `desde` y `hasta`.")
    if rango is not None:
        limites(zona, *rango)  # fuera del calendario: 422 antes de tocar la base
    async with _turno(sesion), _lectura(sesion, PLAZO_SENTENCIA_MS) as hora:
        momento = ahora or hora
        hoy = dia_del_restaurante(momento, zona)
        semana, de_hoy = await _cuentas(sesion, restaurante_id, zona, lunes_de(hoy), hoy, hoy)
        metricas = (
            None
            if rango is None
            else await _metricas(sesion, restaurante_id, zona, *rango, mesas_servidas, momento)
        )
    return Resumen(zona_del_restaurante(zona).key, de_hoy, semana, metricas)


def _sin_pagar(filas: Sequence[Any]) -> dict[UUID, int]:
    """Por sesión, lo que se debía al liberarla: cada cargo menos la parte de quien ya había pagado.
    Lo que no tiene responsable también se debía.

    Quién pagó se lee de `pago_validado_en`, que sólo escribe `ciclo.validar_pago`, y no de
    `miembro_sesion.estado`: con la mesa viva dicen lo mismo, pero el paso previo al rollback a
    `v0.1.0` (`deploy/rollback/v0.1.0.sql`) pasa a `activo` a quien pagó también en mesas ya
    cerradas, y les deja esa marca."""
    cargos: dict[tuple[UUID, UUID], tuple[int, list[tuple[int, int, datetime | None]]]] = {}
    for sesion_id, item_id, subtotal, posicion, parte_pb, validado_en in filas:
        _, partes = cargos.setdefault((sesion_id, item_id), (a_centavos(subtotal), []))
        if parte_pb is not None:
            partes.append((posicion, parte_pb, validado_en))
    debe: Counter[UUID] = Counter()
    for (sesion_id, _), (subtotal_centavos, partes) in cargos.items():
        importes = repartir(subtotal_centavos, [(p, pb) for p, pb, _ in partes])
        pagado = sum(i for (_, _, v), i in zip(partes, importes, strict=True) if v is not None)
        debe[sesion_id] += subtotal_centavos - pagado
    return debe


async def liberadas_sin_pago(
    sesion: AsyncSession,
    restaurante_id: UUID,
    zona: str | None,
    usuario_id: UUID,
    *,
    ahora: datetime | None = None,
) -> LiberadasSinPago:
    """Las mesas que se liberaron con consumo sin cobrar en los últimos `DIAS_LIBERADAS` días del
    restaurante, hoy incluido (AC-29.18): la última primero y `MAX_LIBERADAS` como mucho. Es sólo
    del dueño: la ruta lo comprueba, y `usuario_id` es quien mira (`fuiste_tu`). Por turnos, sólo
    lectura y con plazo, como `resumen`; **deshace la transacción de `sesion`**."""
    tz = zona_del_restaurante(zona)
    async with _turno(sesion), _lectura(sesion, PLAZO_SENTENCIA_MS) as hora:
        hoy = dia_del_restaurante(ahora or hora, zona)
        desde = hoy - timedelta(days=DIAS_LIBERADAS - 1)
        inicio, _ = limites(zona, desde, hoy)
        filas = (await sesion.execute(consulta_liberadas(restaurante_id, inicio))).all()
        vistas = filas[:MAX_LIBERADAS]
        debe: dict[UUID, int] = {}
        if vistas:
            cargos = await sesion.execute(consulta_cargos([f.id for f in vistas]))
            debe = _sin_pagar(cargos.all())
        marcas = [f.MarcaCiclo for f in vistas]
        nombres = await _nombres(sesion, marcas)
        mesas = []
        for f in vistas:
            cuando = f.fin.astimezone(tz)
            mesas.append(
                LiberadaSinPago(
                    mesa=f.numero,
                    dia=cuando.date(),
                    hora=f"{cuando:%H:%M}",
                    quien=nombres.de_la_marca(f.MarcaCiclo).get("nombre"),
                    fuiste_tu=f.MarcaCiclo.autor_usuario_id == usuario_id,
                    sin_pagar_centavos=debe.get(f.id, 0),
                )
            )
    return LiberadasSinPago(hoy, desde, tuple(mesas), len(filas) > MAX_LIBERADAS)


async def reporte(
    sesion: AsyncSession,
    restaurante_id: UUID,
    zona: str | None,
    desde: date,
    hasta: date,
    *,
    plazo_ms: int,
    mesas_servidas: int | None = None,
    ahora: datetime | None = None,
) -> Reporte:
    """Todo lo del reporte de un rango, con el plazo por sentencia de quien llama. Son varias
    sentencias: quien llama abre la transacción en `REPEATABLE READ` para que todas vean la misma
    foto. Sin turno: el guion corre en su propio proceso, con una sola conexión."""
    comprobar_rango(desde, hasta)
    inicio, fin = limites(zona, desde, hasta)
    async with _lectura(sesion, plazo_ms) as hora:
        momento = ahora or hora
        cuentas, _ = await _cuentas(sesion, restaurante_id, zona, desde, hasta, hasta)
        metricas = await _metricas(
            sesion, restaurante_id, zona, desde, hasta, mesas_servidas, momento
        )
        platillos = (
            await sesion.execute(consulta_platillos(restaurante_id, desde, hasta, inicio, fin))
        ).all()
        cuartos = (await sesion.execute(consulta_entradas(restaurante_id, inicio, fin))).all()
    return Reporte(
        zona_horaria=zona_del_restaurante(zona).key,
        hoy=dia_del_restaurante(momento, zona),
        cuentas=cuentas,
        metricas=metricas,
        platillos=_por_nombre(
            [
                PlatilloDelRango(p.nombre, p.categoria, int(p.vistas), int(p.piezas), p.pedido)
                for p in platillos
            ]
        ),
        entradas_por_hora=_por_hora([(c.cuarto, c.entradas) for c in cuartos], zona),
    )


def _sin_forma(texto: str | None) -> str:
    """«Tacos  al Pastor» y «tacos al pastor» son el mismo nombre."""
    return " ".join((texto or "").split()).casefold()


def _por_nombre(filas: Sequence[PlatilloDelRango]) -> tuple[PlatilloDelRango, ...]:
    """Una sola fila por nombre y categoría, en el orden en que llegan: un platillo dado de baja y
    vuelto a crear son dos filas de `platillo`, y por separado saldría dos veces, una de ellas como
    «nadie lo pidió». `pedido` se mira por nombre en toda la carta: ante la duda es peor afirmar que
    nadie lo pidió que callarlo."""
    pedidos = {_sin_forma(f.nombre) for f in filas if f.pedido}
    juntas: dict[tuple[str, str], PlatilloDelRango] = {}
    for f in filas:
        nombre = _sin_forma(f.nombre)
        clave = (nombre, _sin_forma(f.categoria))
        antes = juntas.get(clave, PlatilloDelRango(f.nombre, f.categoria, 0, 0, nombre in pedidos))
        juntas[clave] = replace(
            antes, vistas=antes.vistas + f.vistas, piezas=antes.piezas + f.piezas
        )
    return tuple(juntas.values())


def _por_hora(
    cuartos: Sequence[tuple[datetime, int]], zona: str | None
) -> tuple[tuple[int, int], ...]:
    tz = zona_del_restaurante(zona)
    horas: Counter[int] = Counter()
    for cuarto, entradas in cuartos:
        horas[cuarto.astimezone(tz).hour] += entradas
    return tuple(sorted(horas.items()))


__all__ = [
    "DIAS_LIBERADAS",
    "MAX_DIAS_RANGO",
    "MAX_LIBERADAS",
    "PLATILLOS_PARA_EXPLORAR",
    "Cuentas",
    "LiberadaSinPago",
    "LiberadasSinPago",
    "Metricas",
    "PlatilloDelRango",
    "Reporte",
    "Resumen",
    "comprobar_rango",
    "liberadas_sin_pago",
    "limites",
    "lunes_de",
    "reporte",
    "resumen",
]
