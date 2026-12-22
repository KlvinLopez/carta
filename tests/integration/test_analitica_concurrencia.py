"""T-4.28 (ADR-022): la analítica a la vez, con datos confirmados y conexiones propias.

Receta de carreras de `/pruebas` §3: el restaurante, sus mesas, dos platillos y un comensal por
mesa se confirman de verdad (`MesaConfirmada`) y cada lote corre en su propia sesión de la
aplicación (otra conexión, como otro worker). Una tercera conexión toma la fila que los dos
lotes quieren y la suelta cuando los dos esperan (`pg_locks`): así las dos órdenes se cruzan
siempre, sin `sleep`.

Lo que se comprueba (prioridades de la revisión de la maestra):
- dos lotes a la vez del mismo comensal suman bien y no se bloquean entre sí;
- el mismo platillo desde dos mesas suma bien, y el orden de las filas no da un interbloqueo;
- un lote repetido cuenta una vez aunque llegue a dos workers a la vez, y si el primero falla
  a medias, el segundo cuenta.
"""

from __future__ import annotations

import asyncio
import random
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import async_session
from app.db.models import ConteoPlatilloDia, Restaurante, VisitaAnalitica
from app.services import analitica, entrada, mesas
from app.services.analitica import EventoCliente
from tests import fabricas
from tests.avisos_pruebas import MesaConfirmada
from tests.llave_pruebas import llaves_confirmadas

Veces = tuple[int, int, int, int]


@dataclass
class Sala:
    confirmada: MesaConfirmada
    platillos: list[UUID]
    miembros: list[tuple[UUID, UUID]]  # (sesion_id, miembro_id), uno por mesa

    @property
    def restaurante(self) -> UUID:
        return self.confirmada.restaurante


@pytest.fixture
async def sala(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Sala]:
    # Con la espera de 1 s de producción, una corrida lenta de la CI convertiría la espera
    # forzada en un `lock_timeout` (el lote se descarta, que es lo correcto pero no lo que se
    # prueba aquí). Cinco segundos: más que el `deadlock_timeout` (1 s), así que un
    # interbloqueo sí se ve.
    monkeypatch.setattr(analitica, "LOCK_TIMEOUT", "5s")
    monkeypatch.setattr(analitica, "STATEMENT_TIMEOUT", "10s")
    confirmada = await MesaConfirmada.crear(2)
    try:
        async with async_session() as s:
            restaurante = await s.get(Restaurante, confirmada.restaurante)
            assert restaurante is not None
            platillos = [(await fabricas.crear_platillo(s, restaurante)).id for _ in range(2)]
            miembros = []
            for _, codigo in confirmada.mesas:
                mesa = await mesas.mesa_por_codigo(s, codigo)
                assert mesa is not None
                token = await llaves_confirmadas.token(s, mesa)
                unido = await entrada.entrar(s, codigo, None, llave=token)
                miembros.append((unido.sesion.id, unido.miembro.id))
        yield Sala(confirmada, platillos, miembros)
    finally:
        await confirmada.borrar()


async def _mandar(
    sala: Sala,
    quien: int,
    eventos: Sequence[EventoCliente],
    *,
    lote_id: UUID | None = None,
) -> int:
    sesion_id, miembro_id = sala.miembros[quien]
    async with async_session() as s:
        return await analitica.registrar_lote(
            s,
            restaurante_id=sala.restaurante,
            sesion_id=sesion_id,
            miembro_id=miembro_id,
            eventos=eventos,
            user_agent=None,
            lote_id=lote_id,
        )


async def _veces(miembro: UUID) -> Veces:
    async with async_session() as s:
        fila = (
            await s.execute(
                select(
                    func.coalesce(func.sum(VisitaAnalitica.veces_menu), 0),
                    func.coalesce(func.sum(VisitaAnalitica.veces_platillo), 0),
                    func.coalesce(func.sum(VisitaAnalitica.veces_busqueda), 0),
                    func.coalesce(func.sum(VisitaAnalitica.veces_filtro), 0),
                ).where(VisitaAnalitica.miembro_id == miembro)
            )
        ).one()
    return (int(fila[0]), int(fila[1]), int(fila[2]), int(fila[3]))


async def _vistas(sala: Sala) -> dict[UUID, int]:
    async with async_session() as s:
        filas = await s.execute(
            select(ConteoPlatilloDia.platillo_id, func.sum(ConteoPlatilloDia.vistas))
            .where(ConteoPlatilloDia.restaurante_id == sala.restaurante)
            .group_by(ConteoPlatilloDia.platillo_id)
        )
    return {platillo: int(n) for platillo, n in filas}


async def _esperan(cuantas: int, plazo: float = 5.0) -> None:
    """Hasta que `cuantas` peticiones de candado esperen sin concederse (`pg_locks`)."""
    bucle = asyncio.get_running_loop()
    limite = bucle.time() + plazo
    while True:
        async with async_session() as s:
            esperando = await s.scalar(text("SELECT count(*) FROM pg_locks WHERE NOT granted"))
        if (esperando or 0) >= cuantas:
            return
        assert bucle.time() < limite, f"esperan {esperando} de {cuantas}"
        await asyncio.sleep(0.02)


async def _a_la_vez(
    motor: AsyncEngine, candado: str, parametros: dict[str, Any], *lotes: Any
) -> list[int]:
    """Toma `candado` (`SELECT … FOR UPDATE`) en una tercera conexión, lanza cada lote en su
    orden y espera a que espere antes de lanzar el siguiente; suelta y devuelve lo que contó
    cada uno."""
    async with motor.connect() as conexion:
        await conexion.begin()
        await conexion.execute(text(candado), parametros)
        tareas = []
        for n, lote in enumerate(lotes, start=1):
            tareas.append(asyncio.create_task(lote))
            await _esperan(n)
        await conexion.rollback()
    return list(await asyncio.wait_for(asyncio.gather(*tareas), timeout=15))


def _menu() -> EventoCliente:
    return EventoCliente("menu_view")


def _platillo(platillo: UUID) -> EventoCliente:
    return EventoCliente("dish_view", platillo)


@pytest.mark.ac("AC-24.1")
async def test_dos_lotes_a_la_vez_del_mismo_comensal_suman_bien(
    sala: Sala, motor_pruebas: AsyncEngine
) -> None:
    """Los dos tocan la misma fila de la visita (mismo miembro y día) y las mismas del conteo:
    el segundo espera al primero y suma sobre lo que el primero dejó."""
    p1, p2 = sala.platillos
    _, miembro = sala.miembros[0]
    assert await _mandar(sala, 0, [_menu(), _platillo(p1)]) == 2  # la fila del día ya existe
    contados = await _a_la_vez(
        motor_pruebas,
        "SELECT 1 FROM visita_analitica WHERE miembro_id = :m FOR UPDATE",
        {"m": miembro},
        _mandar(sala, 0, [_menu(), _platillo(p1), EventoCliente("search")], lote_id=uuid4()),
        _mandar(
            sala,
            0,
            [_platillo(p2), _platillo(p1), EventoCliente("filter"), _menu()],
            lote_id=uuid4(),
        ),
    )
    assert contados == [3, 4]
    assert await _veces(miembro) == (3, 4, 1, 1)
    assert await _vistas(sala) == {p1: 3, p2: 1}


@pytest.mark.ac("AC-24.1")
@pytest.mark.parametrize("bloqueado", [0, 1])
async def test_el_mismo_platillo_desde_dos_mesas_suma_bien_y_sin_interbloqueo(
    sala: Sala, motor_pruebas: AsyncEngine, bloqueado: int
) -> None:
    """Dos comensales de dos mesas abren los mismos dos platillos en órdenes contrarios
    mientras otra conexión retiene el conteo de uno de ellos. Si las filas se tomaran en el
    orden del lote, el primero tendría una y esperaría la otra mientras el segundo tiene la
    otra y espera la primera: PostgreSQL mata a uno (`deadlock detected`) y ese lote se pierde.
    Ordenadas por llave, uno espera al otro y los dos cuentan."""
    p1, p2 = sala.platillos
    retenido, libre = sala.platillos[bloqueado], sala.platillos[1 - bloqueado]
    assert await _mandar(sala, 0, [_platillo(p1), _platillo(p2)]) == 2  # las filas ya existen
    contados = await _a_la_vez(
        motor_pruebas,
        "SELECT 1 FROM conteo_platillo_dia WHERE platillo_id = :p FOR UPDATE",
        {"p": retenido},
        _mandar(sala, 0, [_platillo(retenido), _platillo(libre), _platillo(libre)]),
        _mandar(sala, 1, [_platillo(libre), _platillo(retenido), _platillo(retenido)]),
    )
    assert contados == [3, 3]
    assert await _vistas(sala) == {retenido: 1 + 1 + 2, libre: 1 + 2 + 1}
    assert await _veces(sala.miembros[1][1]) == (0, 3, 0, 0)


@pytest.mark.ac("AC-24.1")
async def test_un_lote_repetido_en_dos_workers_a_la_vez_cuenta_una_vez(
    sala: Sala, motor_pruebas: AsyncEngine
) -> None:
    """El primero apunta el lote y espera la visita; el segundo choca con ese lote sin
    confirmar y espera a que el primero termine; al confirmar el primero, el segundo ve el
    lote reciente y se descarta con el mismo 202 (ADR-022 punto 5)."""
    p1, _ = sala.platillos
    _, miembro = sala.miembros[0]
    assert await _mandar(sala, 0, [_menu()]) == 1
    lote_id = uuid4()
    lote = [_menu(), _platillo(p1), EventoCliente("search")]
    contados = await _a_la_vez(
        motor_pruebas,
        "SELECT 1 FROM visita_analitica WHERE miembro_id = :m FOR UPDATE",
        {"m": miembro},
        _mandar(sala, 0, lote, lote_id=lote_id),
        _mandar(sala, 0, lote, lote_id=lote_id),
    )
    assert contados == [3, 0]
    assert await _veces(miembro) == (2, 1, 1, 0)
    assert await _vistas(sala) == {p1: 1}


@pytest.mark.ac("AC-24.1")
async def test_si_el_primero_de_un_lote_repetido_falla_el_segundo_cuenta(
    sala: Sala, motor_pruebas: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El primero cae a medias (después de apuntar el lote y de sumar la visita): su
    transacción se deshace entera, el lote apuntado también, y el segundo, que lo esperaba,
    cuenta. Nada queda contado dos veces ni a medias."""
    p1, _ = sala.platillos
    _, miembro = sala.miembros[0]
    assert await _mandar(sala, 0, [_menu()]) == 1
    original = analitica._sumar_vistas
    llamadas = 0

    async def la_primera_falla(*args: Any, **kwargs: Any) -> None:
        nonlocal llamadas
        llamadas += 1
        if llamadas == 1:
            raise RuntimeError("se cayó a medias")
        await original(*args, **kwargs)

    monkeypatch.setattr(analitica, "_sumar_vistas", la_primera_falla)
    lote_id = uuid4()
    lote = [_menu(), _platillo(p1)]
    contados = await _a_la_vez(
        motor_pruebas,
        "SELECT 1 FROM visita_analitica WHERE miembro_id = :m FOR UPDATE",
        {"m": miembro},
        _mandar(sala, 0, lote, lote_id=lote_id),
        _mandar(sala, 0, lote, lote_id=lote_id),
    )
    assert contados == [0, 2]
    assert llamadas == 2
    assert await _veces(miembro) == (2, 1, 0, 0)
    assert await _vistas(sala) == {p1: 1}
    assert analitica.turnos.en_curso == 0


@pytest.mark.ac("AC-24.1")
async def test_muchos_lotes_a_la_vez_suman_exacto(
    sala: Sala, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Varios workers a la vez (el cupo de 2 es por worker: aquí 10 a la vez), dos comensales y
    los mismos platillos en órdenes al azar: ninguno se pierde y la suma es exacta."""
    monkeypatch.setattr(analitica.turnos, "maximo", 10)
    p1, p2 = sala.platillos
    azar = random.Random(4028)
    esperado = {0: [0, 0], 1: [0, 0]}  # menú y platillo por comensal
    vistas = {p1: 0, p2: 0}
    lotes = []
    for n in range(10):
        quien = n % 2
        eventos = [_menu()] * azar.randint(0, 3) + [
            _platillo(azar.choice((p1, p2))) for _ in range(azar.randint(1, 4))
        ]
        azar.shuffle(eventos)
        esperado[quien][0] += sum(e.tipo == "menu_view" for e in eventos)
        esperado[quien][1] += sum(e.tipo == "dish_view" for e in eventos)
        for e in eventos:
            if e.platillo_id is not None:
                vistas[e.platillo_id] += 1
        lotes.append(_mandar(sala, quien, eventos, lote_id=uuid4()))
    contados = await asyncio.wait_for(asyncio.gather(*lotes), timeout=15)
    assert sum(contados) == sum(m + p for m, p in esperado.values())
    for quien, (menu, platillo) in esperado.items():
        assert await _veces(sala.miembros[quien][1]) == (menu, platillo, 0, 0)
    assert await _vistas(sala) == {p: n for p, n in vistas.items() if n}
    assert analitica.turnos.en_curso == 0
