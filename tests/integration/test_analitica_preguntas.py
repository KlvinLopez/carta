"""T-4.28 (ADR-022, Verificación): cada pregunta que la visita y el conteo conservan, contestada
con SQL contra las tablas nuevas y con los valores calculados a mano.

Son las de `SQL_PREGUNTAS` de `docs/research/2026-12-06-analitica-caso-real.py` que respondía la
forma `fila_por_visita_y_platillo` (directo o igual a `fila_por_visita`), salvo los segundos en
el menú (ADR-022 punto 3: no se guardan), más «navegadores» (punto 2) y M2 (`01_Alcance_v1.md`:
sesiones que abren 3 detalles de platillo o más ÷ sesiones). La visita no lleva restaurante: se
llega a él por la sesión de su miembro (punto 7), y el conteo lo lleva por su FK compuesta.

El escenario, sembrado por el camino real (`registrar_lote`) el 12 de noviembre de 2026 a las
14:00 de la Ciudad de México:

| mesa | quién | menú | platillos abiertos | busca | filtra | navegador | pide |
|---|---|---|---|---|---|---|---|
| 1 | Ana | 2 | tacos ×2, sopa | 1 | 2 | iPhone (ios-safari) | tacos |
| 1 | Beto | 1 | tacos (y flan el día anterior) | 0 | 0 | Android (android-chrome) | sopa |
| 2 | Carla | 1 | flan, sopa, tacos | 2 | 0 | iPhone | nada |
| 3 | Dani | 1 | ninguno | 0 | 1 | Android | nada |

Más un comensal de otro restaurante que abre los mismos platillos que el suyo, para que se vea
que ninguna respuesta cruza de restaurante.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import Invitado
from app.db.models import CategoriaMenu, Mesa, Platillo, Restaurante
from app.services import analitica
from app.services import orden as servicio_orden
from app.services.analitica import EventoCliente
from tests.conftest import Fabrica
from tests.llave_pruebas import entrar_con_llave

AHORA = datetime(2026, 11, 12, 20, 0, tzinfo=UTC)  # 14:00 del 12 en la Ciudad de México
AYER = datetime(2026, 11, 11, 20, 0, tzinfo=UTC)
DIA = date(2026, 11, 12)
UA_IPHONE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
)
UA_ANDROID = (
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/130.0.0.0 Mobile Safari/537.36"
)

# Aperturas repetidas del mismo platillo, a lo largo de la comida (la ventana de un minuto
# se prueba en `test_analitica.py`).
pytestmark = pytest.mark.usefixtures("vistas_espaciadas")


@dataclass
class Escenario:
    restaurante: UUID
    platillos: dict[str, UUID]
    miembros: dict[str, Invitado]


def _abre(*platillos: UUID) -> list[EventoCliente]:
    return [EventoCliente("dish_view", p) for p in platillos]


async def _lote(
    sesion: AsyncSession, quien: Invitado, eventos: list[EventoCliente], ua: str, ahora: datetime
) -> None:
    contados = await analitica.registrar_lote(
        sesion,
        restaurante_id=quien.restaurante_id,
        sesion_id=quien.sesion_id,
        miembro_id=quien.miembro_id,
        eventos=eventos,
        user_agent=ua,
        ahora=ahora,
    )
    assert contados == len(eventos)


@pytest.fixture
async def escenario(
    sesion: AsyncSession,
    restaurante: Restaurante,
    categoria: CategoriaMenu,
    fabrica_platillo: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_restaurante: Fabrica,
    fabrica_categoria: Fabrica,
) -> Escenario:
    rid = restaurante.id
    platillos: dict[str, UUID] = {}
    for nombre in ("tacos", "sopa", "flan"):
        p: Platillo = await fabrica_platillo(restaurante, categoria, nombre=nombre.title())
        platillos[nombre] = p.id
    mesas: list[Mesa] = [await fabrica_mesa(restaurante) for _ in range(3)]
    codigos = [m.codigo_publico for m in mesas]
    ajeno: Restaurante = await fabrica_restaurante()
    ajeno_id = ajeno.id
    platillo_ajeno: Platillo = await fabrica_platillo(ajeno, await fabrica_categoria(ajeno))
    ajeno_pid = platillo_ajeno.id
    codigo_ajeno = (await fabrica_mesa(ajeno)).codigo_publico

    miembros: dict[str, Invitado] = {}
    for nombre, codigo in (("ana", codigos[0]), ("beto", codigos[0]), ("carla", codigos[1])):
        unido = await entrar_con_llave(sesion, codigo, None)
        miembros[nombre] = Invitado(unido.miembro.id, unido.sesion.id, rid)
    unido = await entrar_con_llave(sesion, codigos[2], None)
    miembros["dani"] = Invitado(unido.miembro.id, unido.sesion.id, rid)
    unido = await entrar_con_llave(sesion, codigo_ajeno, None)
    miembros["otro"] = Invitado(unido.miembro.id, unido.sesion.id, ajeno_id)

    t, s, f = platillos["tacos"], platillos["sopa"], platillos["flan"]
    menu, busca, filtra = (
        EventoCliente("menu_view"),
        EventoCliente("search"),
        EventoCliente("filter"),
    )
    await _lote(
        sesion,
        miembros["ana"],
        [menu, *_abre(t, s), busca, filtra, menu, *_abre(t), filtra],
        UA_IPHONE,
        AHORA,
    )
    await _lote(sesion, miembros["beto"], _abre(f), UA_ANDROID, AYER)  # otro día
    await _lote(sesion, miembros["beto"], [menu, *_abre(t)], UA_ANDROID, AHORA)
    await _lote(sesion, miembros["carla"], [menu, *_abre(f, s), busca], UA_IPHONE, AHORA)
    await _lote(sesion, miembros["carla"], [*_abre(t), busca], UA_IPHONE, AHORA)
    await _lote(sesion, miembros["dani"], [menu, filtra], UA_ANDROID, AHORA)
    await _lote(sesion, miembros["otro"], [menu, *_abre(ajeno_pid) * 9, busca], UA_IPHONE, AHORA)

    await servicio_orden.agregar(sesion, miembros["ana"], t)
    await servicio_orden.agregar(sesion, miembros["beto"], s)
    return Escenario(rid, platillos, miembros)


async def _uno(sesion: AsyncSession, sql: str, **parametros: Any) -> Any:
    return await sesion.scalar(text(sql), parametros)


# Las visitas de un restaurante y un día: la visita llega a su restaurante por la sesión.
VISITAS = (
    "FROM visita_analitica v JOIN miembro_sesion m ON m.id = v.miembro_id "
    "JOIN sesion_grupal g ON g.id = m.sesion_id WHERE g.restaurante_id = :r AND v.dia = :d"
)


@pytest.mark.ac("AC-24.1")
async def test_platillos_mas_vistos(sesion: AsyncSession, escenario: Escenario) -> None:
    filas = (
        await sesion.execute(
            text(
                "SELECT platillo_id, vistas FROM conteo_platillo_dia "
                "WHERE restaurante_id = :r AND dia = :d ORDER BY vistas DESC"
            ),
            {"r": escenario.restaurante, "d": DIA},
        )
    ).all()
    p = escenario.platillos
    # tacos: Ana 2, Beto 1, Carla 1; sopa: Ana y Carla; flan: Carla (el de Beto es de ayer).
    assert [(platillo, vistas) for platillo, vistas in filas] == [
        (p["tacos"], 4),
        (p["sopa"], 2),
        (p["flan"], 1),
    ]
    ayer = await _uno(
        sesion,
        "SELECT vistas FROM conteo_platillo_dia WHERE platillo_id = :p AND dia = :d",
        p=p["flan"],
        d=date(2026, 11, 11),
    )
    assert ayer == 1


@pytest.mark.ac("AC-24.1")
async def test_comensales_con_visita_y_los_que_buscan(
    sesion: AsyncSession, escenario: Escenario
) -> None:
    d = {"r": escenario.restaurante, "d": DIA}
    assert await _uno(sesion, f"SELECT count(*) {VISITAS}", **d) == 4
    assert await _uno(sesion, f"SELECT count(*) {VISITAS} AND v.veces_busqueda > 0", **d) == 2


@pytest.mark.ac("AC-24.1")
async def test_veces_que_se_usaron_filtros(sesion: AsyncSession, escenario: Escenario) -> None:
    total = await _uno(
        sesion, f"SELECT sum(v.veces_filtro) {VISITAS}", r=escenario.restaurante, d=DIA
    )
    assert total == 2 + 1  # Ana y Dani


@pytest.mark.ac("AC-24.1")
async def test_platillos_vistos_por_comensal(sesion: AsyncSession, escenario: Escenario) -> None:
    promedio = await _uno(
        sesion,
        f"SELECT avg(v.veces_platillo)::float8 {VISITAS}",
        r=escenario.restaurante,
        d=DIA,
    )
    assert promedio == pytest.approx((3 + 1 + 3 + 0) / 4)


@pytest.mark.ac("AC-24.1")
async def test_comensales_que_miran_un_platillo_y_los_que_ademas_piden(
    sesion: AsyncSession, escenario: Escenario
) -> None:
    d = {"r": escenario.restaurante, "d": DIA}
    assert await _uno(sesion, f"SELECT count(*) {VISITAS} AND v.veces_platillo > 0", **d) == 3
    piden = await _uno(
        sesion,
        f"SELECT count(*) {VISITAS} AND v.veces_platillo > 0 AND EXISTS ("
        "SELECT 1 FROM orden_personal o JOIN item_orden i ON i.orden_id = o.id "
        "WHERE o.miembro_id = v.miembro_id)",
        **d,
    )
    assert piden == 2  # Ana y Beto; Carla mira y no pide


@pytest.mark.ac("AC-24.1")
async def test_navegadores(sesion: AsyncSession, escenario: Escenario) -> None:
    filas = (
        await sesion.execute(
            text(f"SELECT v.familia_navegador, count(*) {VISITAS} GROUP BY 1"),
            {"r": escenario.restaurante, "d": DIA},
        )
    ).all()
    assert dict(filas) == {"ios-safari": 2, "android-chrome": 2}


@pytest.mark.ac("AC-24.1")
async def test_m2_sesiones_que_abren_tres_detalles_o_mas(
    sesion: AsyncSession, escenario: Escenario
) -> None:
    """La mesa 1 abre 4 (Ana 3 y Beto 1) y la 2, 3 (Carla); la 3 no abre ninguno: 2 de 3."""
    m2 = await _uno(
        sesion,
        "SELECT count(*) FILTER (WHERE abiertos >= 3)::float8 / count(*) FROM ("
        " SELECT g.id, coalesce(sum(v.veces_platillo), 0) AS abiertos FROM sesion_grupal g"
        " LEFT JOIN miembro_sesion m ON m.sesion_id = g.id"
        " LEFT JOIN visita_analitica v ON v.miembro_id = m.id AND v.dia = :d"
        " WHERE g.restaurante_id = :r GROUP BY g.id) AS por_sesion",
        r=escenario.restaurante,
        d=DIA,
    )
    assert m2 == pytest.approx(2 / 3)
