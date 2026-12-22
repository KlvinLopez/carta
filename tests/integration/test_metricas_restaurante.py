"""T-4.6 (AC-24.3): M1–M4, G1 y las cuentas del panel, por restaurante y rango de días.

Cada número está calculado a mano en la tabla de `tests/metricas_pruebas.py` (`sembrar_semana`) o en
la propia prueba. Hay siempre dos restaurantes: lo del otro nunca cambia un número.
`tests/integration/test_metricas.py` es de `/metrics` (T-4.2): otra cosa.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import QueuePool

from app.core.errores import ErrorCarta
from app.db.models import Restaurante, RolOperador
from app.services import metricas
from app.services.analitica import dia_del_restaurante
from app.services.metricas import Cuentas, Metricas
from tests.auth_pruebas import cabecera_de
from tests.avisos_pruebas import esperar
from tests.conftest import Fabrica
from tests.fabricas import (
    crear_categoria,
    crear_operador,
    crear_personal,
    crear_platillo,
    crear_usuario,
)
from tests.metricas_pruebas import (
    DOMINGO,
    JUEVES,
    LUNES,
    MIERCOLES,
    VIERNES,
    Sala,
    minutos,
    sembrar_semana,
)

pytestmark = pytest.mark.ac("AC-24.3")

TIJUANA = "America/Tijuana"
AHORA = datetime(2026, 11, 21, 4, 0, tzinfo=UTC)  # el viernes 20 a las 20:00 en Tijuana

ESPERADO = Metricas(
    desde=LUNES,
    hasta=DOMINGO,
    mesas=5,
    mesas_servidas=20,
    mesas_con_visita=4,
    mesas_que_exploraron=2,
    mesas_que_ordenaron=4,
    comandas=7,
    m1_tasa_de_escaneo=0.25,
    m2_exploracion=0.4,
    m3_tasa_de_orden=0.8,
    m4_segundos_hasta_comanda=1500.0,
    g1_comandas_sin_atender=3,
    g1_umbral_minutos=10,
)


@dataclass
class DosSalas:
    una: Sala
    otra: Sala
    platillos: list[UUID]
    platillos_de_la_otra: list[UUID]


@pytest.fixture
async def salas(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
) -> DosSalas:
    creadas: list[tuple[Sala, list[UUID]]] = []
    for zona in (TIJUANA, "America/Mexico_City"):
        restaurante: Restaurante = await fabrica_restaurante(zona_horaria=zona)
        categoria = await fabrica_categoria(restaurante)
        platillos = [
            (await fabrica_platillo(restaurante, categoria, nombre=n)).id
            for n in ("Tacos", "Sopa", "Flan")
        ]
        persona = await crear_personal(sesion, restaurante)
        creadas.append((Sala.de(sesion, restaurante, persona.id), platillos))
    (una, suyos), (otra, ajenos) = creadas
    return DosSalas(una, otra, suyos, ajenos)


async def _de(sala: Sala, desde: date, hasta: date, **mas: Any) -> Metricas:
    r = await metricas.resumen(
        sala.sesion,
        sala.restaurante_id,
        sala.zona,
        desde=desde,
        hasta=hasta,
        **{"ahora": AHORA} | mas,
    )
    await sala.sesion.rollback()  # suelta el modo de sólo lectura: la prueba sigue sembrando
    assert r.metricas is not None
    return r.metricas


async def _cuentas(sala: Sala, ahora: datetime) -> tuple[Cuentas, Cuentas]:
    r = await metricas.resumen(sala.sesion, sala.restaurante_id, sala.zona, ahora=ahora)
    await sala.sesion.rollback()
    assert r.metricas is None
    return r.hoy, r.semana


async def _ruido_en_la_otra(salas: DosSalas) -> None:
    """La otra sala, a las mismas horas, con otros números: una mesa que exploró, pidió dos veces y
    esperó 15 y 20 minutos."""
    otra = salas.otra
    for dia in (LUNES, VIERNES):
        mesa = await otra.mesa(otra.hora(dia, "19:00"), viva=dia == VIERNES)
        quien = await otra.comensal(mesa, otra.hora(dia, "19:00"), {dia: 7})
        for reloj, espera in (("19:05", 15), ("20:05", 20)):
            await otra.comanda(
                mesa,
                quien,
                otra.hora(dia, reloj),
                [(salas.platillos_de_la_otra[0], 9)],
                atendida_a_los=minutos(espera),
            )


# ---------------------------------------------------------------------------
# La semana a mano, con el otro restaurante al lado
# ---------------------------------------------------------------------------


async def test_la_semana_a_mano_y_el_otro_restaurante_no_la_cambia(salas: DosSalas) -> None:
    await sembrar_semana(salas.una, *salas.platillos)
    antes = await _de(salas.una, LUNES, DOMINGO, mesas_servidas=20)
    vacia = await _de(salas.otra, LUNES, DOMINGO)
    assert antes == ESPERADO
    assert (vacia.mesas, vacia.comandas, vacia.m2_exploracion) == (0, 0, None)

    await _ruido_en_la_otra(salas)
    assert await _de(salas.una, LUNES, DOMINGO, mesas_servidas=20) == antes
    de_la_otra = await _de(salas.otra, LUNES, DOMINGO, mesas_servidas=4)
    assert (de_la_otra.mesas, de_la_otra.comandas) == (2, 4)
    assert de_la_otra.m1_tasa_de_escaneo == 0.5
    assert (de_la_otra.m2_exploracion, de_la_otra.m3_tasa_de_orden) == (1.0, 1.0)
    assert de_la_otra.m4_segundos_hasta_comanda == 300.0
    assert de_la_otra.g1_comandas_sin_atender == 4


async def test_las_cuentas_de_hoy_y_de_la_semana(salas: DosSalas) -> None:
    await sembrar_semana(salas.una, *salas.platillos)
    await _ruido_en_la_otra(salas)
    hoy, semana = await _cuentas(salas.una, AHORA)
    assert hoy == Cuentas(VIERNES, VIERNES, mesas=2, comensales=3, comandas=1)
    assert semana == Cuentas(LUNES, VIERNES, mesas=5, comensales=8, comandas=7)
    # El domingo 15 a las 23:59:59.999999 la semana es la anterior y la mesa A es de hoy.
    hoy, semana = await _cuentas(
        salas.una, salas.una.hora(LUNES, "00:00") - timedelta(microseconds=1)
    )
    assert hoy == Cuentas(date(2026, 11, 15), date(2026, 11, 15), mesas=1, comensales=1, comandas=0)
    assert semana == Cuentas(date(2026, 11, 9), date(2026, 11, 15), 1, 1, 0)
    # Un microsegundo después ya es lunes: semana nueva, y hoy y la semana son lo mismo.
    hoy, semana = await _cuentas(salas.una, salas.una.hora(LUNES, "00:00"))
    assert hoy == semana == Cuentas(LUNES, LUNES, mesas=1, comensales=3, comandas=4)


async def test_una_mesa_que_cruza_la_medianoche(salas: DosSalas) -> None:
    """La mesa C nace el miércoles a las 23:50: sus platillos (2 y 1) y su comanda del jueves cuentan
    con ella el miércoles, y la comanda se suma a las del jueves, que es cuando salió."""
    await sembrar_semana(salas.una, *salas.platillos)
    miercoles = await _de(salas.una, MIERCOLES, MIERCOLES)
    assert (miercoles.mesas, miercoles.mesas_que_exploraron, miercoles.mesas_que_ordenaron) == (
        1,
    ) * 3
    assert miercoles.m4_segundos_hasta_comanda == 1200.0
    assert (miercoles.comandas, miercoles.g1_comandas_sin_atender) == (0, None)
    jueves = await _de(salas.una, JUEVES, JUEVES)  # la D, y la comanda de la C
    assert (jueves.mesas, jueves.mesas_que_exploraron, jueves.comandas) == (1, 0, 2)
    assert jueves.g1_comandas_sin_atender == 0


async def test_varias_visitas_y_varias_comandas_no_se_multiplican(salas: DosSalas) -> None:
    """Dos platillos en toda la mesa y tres comandas: una unión directa sumaría 2 × 3 = 6 y diría
    que exploró."""
    sala = salas.una
    mesa = await sala.mesa(sala.hora(LUNES, "14:00"))
    uno = await sala.comensal(mesa, sala.hora(LUNES, "14:00"), {LUNES: 1})
    await sala.comensal(mesa, sala.hora(LUNES, "14:01"), {LUNES: 1})
    for reloj in ("14:10", "14:20", "14:30"):
        await sala.comanda(
            mesa,
            uno,
            sala.hora(LUNES, reloj),
            [(p, 1) for p in salas.platillos],
            atendida_a_los=minutos(1),
        )
    m = await _de(sala, LUNES, LUNES)
    assert (m.mesas, m.mesas_con_visita, m.mesas_que_exploraron, m.mesas_que_ordenaron) == (
        1,
        1,
        0,
        1,
    )
    assert (m.comandas, m.m4_segundos_hasta_comanda) == (3, 600.0)
    assert (await _cuentas(sala, sala.hora(LUNES, "20:00")))[0] == Cuentas(LUNES, LUNES, 1, 2, 3)


async def test_quien_sale_y_vuelve_son_dos_entradas_de_la_misma_mesa(salas: DosSalas) -> None:
    sala = salas.una
    mesa = await sala.mesa(sala.hora(LUNES, "14:00"))
    await sala.comensal(mesa, sala.hora(LUNES, "14:00"), {LUNES: 2}, se_fue=True)
    await sala.comensal(mesa, sala.hora(LUNES, "14:10"), {LUNES: 1})
    hoy, _ = await _cuentas(sala, sala.hora(LUNES, "20:00"))
    assert (hoy.mesas, hoy.comensales) == (1, 2)
    # Lo que abrió antes de salir también es de la mesa: 2 + 1 = 3.
    assert (await _de(sala, LUNES, LUNES)).mesas_que_exploraron == 1


# ---------------------------------------------------------------------------
# G1: el plazo exacto
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("atendida", "cancelada", "abierta", "cuenta"),
    [
        (600, None, None, 0),  # «> 10 min»: a los 10 exactos, no
        (601, None, None, 1),  # tarde también cuenta
        (None, 600, None, 0),  # el personal la vio y la canceló a tiempo
        (None, 601, None, 1),
        (None, None, 600, 0),  # sigue abierta y todavía no pasa el plazo
        (None, None, 601, 1),
    ],
)
async def test_g1_en_el_borde_del_plazo(
    salas: DosSalas, atendida: int | None, cancelada: int | None, abierta: int | None, cuenta: int
) -> None:
    sala = salas.una
    salio = sala.hora(LUNES, "14:00")
    mesa = await sala.mesa(sala.hora(LUNES, "13:50"), viva=True)
    quien = await sala.comensal(mesa, sala.hora(LUNES, "13:50"))
    await sala.comanda(
        mesa,
        quien,
        salio,
        [(salas.platillos[0], 1), (salas.platillos[1], 1)],
        atendida_a_los=None if atendida is None else timedelta(seconds=atendida),
        cancela=() if cancelada is None else [timedelta(seconds=cancelada)] * 2,
    )
    ahora = salio + (timedelta(hours=5) if abierta is None else timedelta(seconds=abierta))
    m = await _de(sala, LUNES, LUNES, ahora=ahora)
    assert (m.comandas, m.g1_comandas_sin_atender) == (1, cuenta)
    # Cancelada o no, la mesa mandó su orden: M3 y M4 la cuentan.
    assert (m.m3_tasa_de_orden, m.m4_segundos_hasta_comanda) == (1.0, 600.0)


async def _g1_de(salas: DosSalas, cancela: list[timedelta | None], ahora: timedelta) -> int | None:
    """G1 de una comanda de dos platillos que nadie atendió, `ahora` después de que salió."""
    sala = salas.una
    salio = sala.hora(LUNES, "14:00")
    mesa = await sala.mesa(salio, viva=True)
    quien = await sala.comensal(mesa, salio)
    tacos, sopa, _ = salas.platillos
    await sala.comanda(mesa, quien, salio, [(tacos, 1), (sopa, 1)], cancela=cancela)
    return (await _de(sala, LUNES, LUNES, ahora=salio + ahora)).g1_comandas_sin_atender


async def test_g1_un_item_cancelado_no_es_que_vieran_la_comanda(salas: DosSalas) -> None:
    """Sigue abierta: el otro platillo lleva media hora esperando."""
    assert await _g1_de(salas, [minutos(1), None], minutos(30)) == 1


async def test_g1_la_hora_de_una_cancelada_es_la_del_ultimo_item(salas: DosSalas) -> None:
    """Quedó cancelada al minuto 30, no al 1."""
    assert await _g1_de(salas, [minutos(1), minutos(30)], minutos(40)) == 1


async def test_g1_usa_el_umbral_configurado(
    salas: DosSalas, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(metricas.settings, "G1_UMBRAL_MINUTOS", 45)
    assert await _g1_de(salas, [], minutos(40)) == 0
    m = await _de(salas.una, LUNES, LUNES, ahora=salas.una.hora(LUNES, "14:46"))
    assert (m.g1_comandas_sin_atender, m.g1_umbral_minutos) == (1, 45)


# ---------------------------------------------------------------------------
# Sin datos es null, y un 0 cierto es 0
# ---------------------------------------------------------------------------


async def test_un_rango_vacio_no_tiene_metricas(salas: DosSalas) -> None:
    await _ruido_en_la_otra(salas)
    m = await _de(salas.una, LUNES, DOMINGO)
    assert m == Metricas(LUNES, DOMINGO, 0, None, 0, 0, 0, 0, None, None, None, None, None, 10)
    hoy, semana = await _cuentas(salas.una, AHORA)
    assert (hoy.mesas, hoy.comensales, hoy.comandas) == (0, 0, 0)
    assert (semana.mesas, semana.comensales, semana.comandas) == (0, 0, 0)
    # Sirvieron 40 mesas y ninguna usó Carta: ese 0 sí es un dato.
    assert (await _de(salas.una, LUNES, DOMINGO, mesas_servidas=40)).m1_tasa_de_escaneo == 0.0


async def test_mesas_sin_visitas_ni_comandas(salas: DosSalas) -> None:
    """Sin ninguna visita registrada no se sabe si exploraron (`None`); que nadie pidió sí se sabe
    (M3 es 0). Con una visita que sólo vio el menú, M2 ya es un 0 cierto."""
    sala = salas.una
    mesa = await sala.mesa(sala.hora(LUNES, "14:00"))
    await sala.comensal(mesa, sala.hora(LUNES, "14:00"))
    m = await _de(sala, LUNES, LUNES)
    assert (m.mesas, m.mesas_con_visita) == (1, 0)
    assert (m.m1_tasa_de_escaneo, m.m2_exploracion, m.m3_tasa_de_orden) == (None, None, 0.0)
    assert (m.m4_segundos_hasta_comanda, m.g1_comandas_sin_atender) == (None, None)
    await sala.comensal(mesa, sala.hora(LUNES, "14:05"), {LUNES: 0})
    assert (await _de(sala, LUNES, LUNES)).m2_exploracion == 0.0


# ---------------------------------------------------------------------------
# Los bordes del día en la zona del restaurante
# ---------------------------------------------------------------------------

UNO = timedelta(microseconds=1)


@pytest.mark.parametrize(
    ("zona", "dia", "inicio", "horas"),
    [
        (TIJUANA, LUNES, "2026-11-16T08:00", 24),
        ("America/Mexico_City", LUNES, "2026-11-16T06:00", 24),
        ("Pacific/Kiritimati", LUNES, "2026-11-15T10:00", 24),  # UTC+14: el día empieza la víspera
        ("Asia/Kathmandu", LUNES, "2026-11-15T18:15", 24),  # UTC+5:45
        (TIJUANA, date(2026, 11, 1), "2026-11-01T07:00", 25),  # termina el horario de verano
        (TIJUANA, date(2026, 3, 8), "2026-03-08T08:00", 23),  # empieza
        # Los cambios a medianoche, en años ya pasados: la base de zonas no los vuelve a mover.
        ("America/Santiago", date(2024, 9, 8), "2024-09-08T04:00", 23),  # no existen las 0:00
        ("America/Havana", date(2024, 11, 3), "2024-11-03T04:00", 25),  # las 0:00 pasan dos veces
    ],
)
async def test_los_bordes_del_dia(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    zona: str,
    dia: date,
    inicio: str,
    horas: int,
) -> None:
    """Una mesa, su comensal y su comanda en cada borde: entra el primer instante del día y el
    último, y quedan fuera el anterior al primero y el siguiente al último."""
    desde = datetime.fromisoformat(inicio).replace(tzinfo=UTC)
    fin = desde + timedelta(hours=horas)
    assert metricas.limites(zona, dia, dia) == (desde, fin)
    # La misma regla que fecha las visitas y los conteos (`analitica`).
    assert [dia_del_restaurante(t, zona) for t in (desde - UNO, desde, fin - UNO, fin)] == [
        dia - timedelta(days=1), dia, dia, dia + timedelta(days=1),
    ]  # fmt: skip

    restaurante: Restaurante = await fabrica_restaurante(zona_horaria=zona)
    persona = await crear_personal(sesion, restaurante)
    platillo = (await crear_platillo(sesion, restaurante)).id
    sala = Sala.de(sesion, restaurante, persona.id)
    for cuando in (desde - UNO, desde, fin - UNO, fin):
        mesa = await sala.mesa(cuando)
        quien = await sala.comensal(mesa, cuando)
        await sala.comanda(mesa, quien, cuando, [(platillo, 1)], atendida_a_los=minutos(1))
    m = await _de(sala, dia, dia, ahora=fin)
    assert (m.mesas, m.comandas, m.mesas_que_ordenaron) == (2, 2, 2)
    hoy, _ = await _cuentas(sala, fin - UNO)
    assert hoy == Cuentas(dia, dia, mesas=2, comensales=2, comandas=2)


# ---------------------------------------------------------------------------
# Lo que sólo sale en el reporte: platillos y horas
# ---------------------------------------------------------------------------


async def _reporte(sala: Sala) -> metricas.Reporte:
    r = await metricas.reporte(
        sala.sesion, sala.restaurante_id, sala.zona, LUNES, DOMINGO, plazo_ms=10_000, ahora=AHORA
    )
    await sala.sesion.rollback()
    return r


async def test_los_pedidos_son_los_de_las_comandas_de_la_semana(salas: DosSalas) -> None:
    """Cuenta la hora de la comanda, no la de la mesa: las cuatro son de una mesa que nació antes."""
    sala = salas.una
    tacos, sopa, flan = salas.platillos
    antes, despues = LUNES - timedelta(days=1), DOMINGO + timedelta(days=1)
    mesa = await sala.mesa(sala.hora(antes, "20:00"))
    quien = await sala.comensal(mesa, sala.hora(antes, "20:00"))
    for cuando, pide in (
        (sala.hora(LUNES, "00:00") - UNO, (flan, 7)),
        (sala.hora(LUNES, "00:00"), (tacos, 2)),
        (sala.hora(despues, "00:00") - UNO, (tacos, 1)),
        (sala.hora(despues, "00:00"), (sopa, 5)),
    ):
        await sala.comanda(mesa, quien, cuando, [pide], atendida_a_los=minutos(1))
    assert [(p.nombre, p.vistas, p.piezas) for p in (await _reporte(sala)).platillos] == [
        ("Tacos", 0, 3)
    ]


async def test_las_horas_son_las_de_quien_entro_en_la_semana(salas: DosSalas) -> None:
    """Dos mesas que cruzan la medianoche del domingo, una por cada borde: de la primera sólo cuenta
    quien entró el lunes, y de la segunda, quien entró el domingo."""
    sala = salas.una
    for domingo in (LUNES - timedelta(days=1), DOMINGO):
        mesa = await sala.mesa(sala.hora(domingo, "23:50"))
        await sala.comensal(mesa, sala.hora(domingo, "23:50"))
        await sala.comensal(mesa, sala.hora(domingo + timedelta(days=1), "00:10"))
    assert (await _reporte(sala)).entradas_por_hora == ((0, 1), (23, 1))


async def test_las_horas_en_una_zona_de_media_hora(
    sesion: AsyncSession, fabrica_restaurante: Fabrica
) -> None:
    """En Calcuta (UTC+5:30), las 13:45 y las 14:15 caen en la misma hora de UTC."""
    restaurante: Restaurante = await fabrica_restaurante(zona_horaria="Asia/Kolkata")
    sala = Sala.de(sesion, restaurante, restaurante.id)
    mesa = await sala.mesa(sala.hora(LUNES, "13:00"))
    for reloj in ("13:00", "13:45", "14:15"):
        await sala.comensal(mesa, sala.hora(LUNES, reloj))
    assert (await _reporte(sala)).entradas_por_hora == ((13, 2), (14, 1))


async def test_un_platillo_dado_de_baja_y_vuelto_a_crear_es_uno(
    sesion: AsyncSession, fabrica_restaurante: Fabrica
) -> None:
    """Dos filas de `platillo` con el mismo nombre se suman; el mismo nombre en otra categoría va
    aparte, pero ya no se puede decir que nadie lo pidió."""
    restaurante: Restaurante = await fabrica_restaurante()
    persona = await crear_personal(sesion, restaurante)
    tacos_ = await crear_categoria(sesion, restaurante, nombre="Tacos")
    especiales = await crear_categoria(sesion, restaurante, nombre="Especiales")
    viejo, nuevo, especial, flan = [
        (await crear_platillo(sesion, restaurante, categoria, nombre=nombre, activo=activo)).id
        for nombre, categoria, activo in (
            ("Tacos al pastor", tacos_, False),
            ("tacos  al Pastor", tacos_, True),
            ("Tacos al pastor", especiales, True),
            ("Flan", None, True),
        )
    ]
    sala = Sala.de(sesion, restaurante, persona.id)
    for platillo, vistas in ((viejo, 40), (nuevo, 30), (especial, 5), (flan, 3)):
        await sala.vistas(platillo, {LUNES: vistas})
    mesa = await sala.mesa(sala.hora(LUNES, "14:00"))
    quien = await sala.comensal(mesa, sala.hora(LUNES, "14:00"))
    await sala.comanda(mesa, quien, sala.hora(LUNES, "14:10"), [(viejo, 4), (nuevo, 8)])
    platillos = {
        (p.nombre.casefold().replace("  ", " "), p.categoria): (p.vistas, p.piezas, p.pedido)
        for p in (await _reporte(sala)).platillos
    }
    assert platillos == {
        ("tacos al pastor", "Tacos"): (70, 12, True),
        ("tacos al pastor", "Especiales"): (5, 0, True),
        ("flan", None): (3, 0, False),
    }


# ---------------------------------------------------------------------------
# La ruta
# ---------------------------------------------------------------------------


def _ruta(rid: UUID) -> str:
    return f"/api/v1/admin/restaurantes/{rid}/resumen"


@pytest.fixture
async def cabeceras(sesion: AsyncSession, salas: DosSalas) -> dict[str, str]:
    """Quien pregunta es un gerente: el resumen no es sólo del dueño."""
    restaurante = await sesion.get(Restaurante, salas.una.restaurante_id)
    assert restaurante is not None
    usuario = await crear_usuario(sesion)
    uid = usuario.firebase_uid
    await crear_operador(sesion, restaurante, usuario, rol=RolOperador.gerente)
    return cabecera_de(uid)


async def test_la_ruta_da_las_metricas_del_rango(
    cliente: AsyncClient, salas: DosSalas, cabeceras: dict[str, str]
) -> None:
    await sembrar_semana(salas.una, *salas.platillos)
    await _ruido_en_la_otra(salas)
    r = await cliente.get(
        _ruta(salas.una.restaurante_id),
        params={"desde": "2026-11-16", "hasta": "2026-11-22", "mesas_servidas": 20},
        headers=cabeceras,
    )
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "private, no-store"
    cuerpo = r.json()
    # El cuerpo entero: ni un campo de más (nada de una persona, ningún importe, ningún id).
    assert cuerpo["metricas"] == {
        "desde": "2026-11-16",
        "hasta": "2026-11-22",
        "mesas": 5,
        "mesas_servidas": 20,
        "mesas_con_visita": 4,
        "mesas_que_exploraron": 2,
        "mesas_que_ordenaron": 4,
        "comandas": 7,
        "m1_tasa_de_escaneo": 0.25,
        "m2_exploracion": 0.4,
        "m3_tasa_de_orden": 0.8,
        "m4_segundos_hasta_comanda": 1500.0,
        "g1_comandas_sin_atender": 3,
        "g1_umbral_minutos": 10,
    }
    assert set(cuerpo) == {"zona_horaria", "hoy", "semana", "metricas"}
    for periodo in (cuerpo["hoy"], cuerpo["semana"]):
        assert set(periodo) == {"desde", "hasta", "mesas", "comensales", "comandas"}


async def _hoy_en(sesion: AsyncSession, zona: str) -> date:
    ahora = await sesion.scalar(select(func.clock_timestamp()))
    assert ahora is not None
    return dia_del_restaurante(ahora, zona)


async def test_la_ruta_cuenta_hoy_con_la_hora_de_la_base(
    cliente: AsyncClient, sesion: AsyncSession, salas: DosSalas, cabeceras: dict[str, str]
) -> None:
    sala = salas.una
    sembrados: set[date] = set()
    while True:
        hoy = await _hoy_en(sesion, sala.zona)
        lunes = hoy - timedelta(days=hoy.weekday())
        for dia in {hoy, lunes, lunes - timedelta(days=1)} - sembrados:
            mesa = await sala.mesa(sala.hora(dia, "00:00"), viva=True)
            await sala.comensal(mesa, sala.hora(dia, "00:00"))
            sembrados.add(dia)
        r = await cliente.get(_ruta(sala.restaurante_id), headers=cabeceras)
        assert r.status_code == 200, r.text
        if await _hoy_en(sesion, sala.zona) == hoy:
            break  # si no, pasó la medianoche entre las dos lecturas: otra vuelta
    # Una mesa por día sembrado: la del domingo pasado no es de esta semana.
    semana = len({d for d in sembrados if lunes <= d <= hoy})
    assert r.json() == {
        "zona_horaria": TIJUANA,
        "hoy": {
            "desde": f"{hoy}", "hasta": f"{hoy}", "mesas": 1, "comensales": 1, "comandas": 0,
        },
        "semana": {
            "desde": f"{lunes}", "hasta": f"{hoy}", "mesas": semana, "comensales": semana,
            "comandas": 0,
        },
        "metricas": None,
    }  # fmt: skip


async def test_la_ruta_dice_null_y_no_cero(
    cliente: AsyncClient, salas: DosSalas, cabeceras: dict[str, str]
) -> None:
    r = await cliente.get(
        _ruta(salas.una.restaurante_id),
        params={"desde": "2026-11-16", "hasta": "2026-11-22"},
        headers=cabeceras,
    )
    m = r.json()["metricas"]
    sin_datos = [clave for clave, valor in m.items() if valor is None]
    assert sin_datos == [
        "mesas_servidas",
        "m1_tasa_de_escaneo",
        "m2_exploracion",
        "m3_tasa_de_orden",
        "m4_segundos_hasta_comanda",
        "g1_comandas_sin_atender",
    ]


async def test_a_quien_no_es_del_restaurante_el_404_de_siempre(
    cliente: AsyncClient, sesion: AsyncSession, salas: DosSalas, cabeceras: dict[str, str]
) -> None:
    ajeno = await cliente.get(_ruta(salas.otra.restaurante_id), headers=cabeceras)
    inventado = await cliente.get(_ruta(uuid4()), headers=cabeceras)
    assert (ajeno.status_code, inventado.status_code) == (404, 404)
    assert ajeno.json()["error"]["codigo"] == inventado.json()["error"]["codigo"]
    assert ajeno.json()["error"]["mensaje"] == inventado.json()["error"]["mensaje"]
    # Un rango que no vale no distingue uno del otro: el 404 va antes.
    mal = {"desde": "2026-11-22", "hasta": "2026-11-16"}
    assert (
        await cliente.get(_ruta(salas.otra.restaurante_id), params=mal, headers=cabeceras)
    ).status_code == 404
    assert (await cliente.get(_ruta(salas.una.restaurante_id))).status_code == 401


@pytest.mark.parametrize(
    "params",
    [
        {"desde": "2026-11-16"},
        {"hasta": "2026-11-16"},
        {"desde": "2026-11-17", "hasta": "2026-11-16"},
        {"desde": "2026-08-22", "hasta": "2026-11-22"},  # 93 días
        {"desde": "9999-12-31", "hasta": "9999-12-31"},
        {"desde": "0001-01-01", "hasta": "0001-01-01"},
        {"desde": "ayer", "hasta": "hoy"},
        {"mesas_servidas": 20},
        {"desde": "2026-11-16", "hasta": "2026-11-22", "mesas_servidas": 0},
    ],
)
async def test_un_rango_que_no_vale_es_422(
    cliente: AsyncClient,
    sesion: AsyncSession,
    salas: DosSalas,
    cabeceras: dict[str, str],
    params: dict[str, Any],
) -> None:
    # Al este de Greenwich la medianoche del año 1 cae en el año 0, y al oeste la del 9999 en el
    # 10000: las dos se salen del calendario.
    if params.get("desde") == "0001-01-01":
        await sesion.execute(
            text("UPDATE restaurante SET zona_horaria = 'Asia/Tokyo' WHERE id = :r"),
            {"r": salas.una.restaurante_id},
        )
        await sesion.commit()
    r = await cliente.get(_ruta(salas.una.restaurante_id), params=params, headers=cabeceras)
    assert (r.status_code, r.json()["error"]["codigo"]) == (422, "PAYLOAD_INVALIDO"), r.text


async def test_noventa_y_dos_dias_si_caben(
    cliente: AsyncClient, salas: DosSalas, cabeceras: dict[str, str]
) -> None:
    params = {"desde": "2026-08-23", "hasta": "2026-11-22"}
    r = await cliente.get(_ruta(salas.una.restaurante_id), params=params, headers=cabeceras)
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------------------
# Que no estorbe: sólo lectura, con plazo, por turnos y con límite
# ---------------------------------------------------------------------------


async def test_la_transaccion_del_resumen_no_puede_escribir(
    salas: DosSalas, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(metricas, "consulta_cuentas", lambda *_: text("DELETE FROM lote_analitica"))
    with pytest.raises(DBAPIError) as fallo:
        await metricas.resumen(salas.una.sesion, salas.una.restaurante_id, salas.una.zona)
    assert getattr(fallo.value.orig, "sqlstate", None) == "25006"  # read_only_sql_transaction


@pytest.fixture
async def motor_con_pool(url_bd: str, esquema_migrado: str) -> AsyncIterator[AsyncEngine]:
    """Con pool de verdad, para contar las conexiones tomadas."""
    motor = create_async_engine(url_bd, pool_size=5, max_overflow=0)
    yield motor
    await motor.dispose()


def _tomadas(motor: AsyncEngine) -> int:
    return cast(QueuePool, motor.pool).checkedout()


async def test_quien_espera_turno_no_tiene_conexion_tomada(motor_con_pool: AsyncEngine) -> None:
    async with (
        AsyncSession(motor_con_pool) as una,
        AsyncSession(motor_con_pool) as otra,
        AsyncSession(motor_con_pool) as tercera,
    ):
        async with metricas._turno(una), metricas._turno(otra):
            await tercera.execute(select(1))  # como la ruta, que ya leyó quién pregunta
            assert _tomadas(motor_con_pool) == 1
            espera = asyncio.create_task(metricas.resumen(tercera, uuid4(), TIJUANA))
            await esperar(lambda: _tomadas(motor_con_pool) == 0)
            await una.execute(select(1))
            assert (_tomadas(motor_con_pool), espera.done()) == (1, False)
        # Se soltaron los dos turnos: ahora lee, y al terminar no se queda con nada.
        assert (await espera).hoy.mesas == 0
        assert _tomadas(motor_con_pool) == 0


async def test_sin_turno_a_tiempo_es_un_503(
    cliente: AsyncClient,
    sesion: AsyncSession,
    salas: DosSalas,
    cabeceras: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(metricas, "ESPERA_TURNO_S", 0.05)
    async with metricas._turno(sesion), metricas._turno(sesion):
        r = await cliente.get(_ruta(salas.una.restaurante_id), headers=cabeceras)
    assert (r.status_code, r.json()["error"]["codigo"]) == (503, "SERVICIO_OCUPADO")
    assert r.headers["retry-after"] == "5"
    r = await cliente.get(_ruta(salas.una.restaurante_id), headers=cabeceras)
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("como", ["falla", "se cancela leyendo", "se cancela esperando"])
async def test_el_turno_se_suelta_siempre(
    motor_con_pool: AsyncEngine, monkeypatch: pytest.MonkeyPatch, como: str
) -> None:
    """Más veces que turnos: con uno solo que se perdiera por vuelta, la última no leería."""
    monkeypatch.setattr(metricas, "ESPERA_TURNO_S", 1.0)
    lenta, rota = text("SELECT pg_sleep(30)"), text("SELECT 1/0")
    async with AsyncSession(motor_con_pool) as sesion, AsyncSession(motor_con_pool) as otra:
        for _ in range(metricas.LECTURAS_A_LA_VEZ + 1):
            with monkeypatch.context() as m:
                m.setattr(
                    metricas, "consulta_cuentas", lambda *_: rota if como == "falla" else lenta
                )
                if como == "falla":
                    with pytest.raises(DBAPIError):
                        await metricas.resumen(sesion, uuid4(), TIJUANA)
                elif como == "se cancela leyendo":
                    leyendo = asyncio.create_task(metricas.resumen(sesion, uuid4(), TIJUANA))
                    await esperar(lambda: _tomadas(motor_con_pool) == 1)
                    await _cancelar(leyendo)
                else:
                    async with metricas._turno(otra), metricas._turno(otra):
                        esperando = asyncio.create_task(metricas.resumen(sesion, uuid4(), TIJUANA))
                        await asyncio.sleep(0.05)
                        await _cancelar(esperando)
        assert _tomadas(motor_con_pool) == 0
        assert (await metricas.resumen(sesion, uuid4(), TIJUANA)).hoy.mesas == 0


async def _cancelar(tarea: asyncio.Task[Any]) -> None:
    tarea.cancel()
    with pytest.raises(asyncio.CancelledError):
        await tarea


async def test_treinta_por_minuto_y_operador(
    cliente: AsyncClient, sesion: AsyncSession, salas: DosSalas, cabeceras: dict[str, str]
) -> None:
    ruta = _ruta(salas.una.restaurante_id)
    # El 404 de un restaurante ajeno también cuenta: el límite va antes de leer nada suyo.
    assert (
        await cliente.get(_ruta(salas.otra.restaurante_id), headers=cabeceras)
    ).status_code == 404
    estados = {(await cliente.get(ruta, headers=cabeceras)).status_code for _ in range(29)}
    assert estados == {200}
    r = await cliente.get(ruta, headers=cabeceras)
    assert (r.status_code, r.json()["error"]["codigo"]) == (429, "DEMASIADAS_PETICIONES")
    assert 1 <= int(r.headers["retry-after"]) <= 60
    # Es del operador: ni las demás rutas ni otro operador del mismo restaurante se quedan sin leer.
    assert (await cliente.get("/api/v1/admin/restaurantes", headers=cabeceras)).status_code == 200
    restaurante = await sesion.get(Restaurante, salas.una.restaurante_id)
    assert restaurante is not None
    usuario = await crear_usuario(sesion)
    uid = usuario.firebase_uid
    await crear_operador(sesion, restaurante, usuario, rol=RolOperador.propietario)
    assert (await cliente.get(ruta, headers=cabecera_de(uid))).status_code == 200


async def test_pasado_el_plazo_es_un_503_y_no_un_500(
    cliente: AsyncClient,
    salas: DosSalas,
    cabeceras: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(metricas, "PLAZO_SENTENCIA_MS", 50)
    monkeypatch.setattr(metricas, "consulta_cuentas", lambda *_: select(func.pg_sleep(5)))
    r = await cliente.get(_ruta(salas.una.restaurante_id), headers=cabeceras)
    assert (r.status_code, r.json()["error"]["codigo"]) == (503, "SERVICIO_OCUPADO")
    assert r.headers["retry-after"] == "5"


async def test_otro_fallo_de_la_base_no_se_disfraza_de_ocupado(
    salas: DosSalas, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(metricas, "consulta_cuentas", lambda *_: text("SELECT 1/0"))
    with pytest.raises(DBAPIError):
        await metricas.resumen(salas.una.sesion, salas.una.restaurante_id, salas.una.zona)


def test_una_zona_que_no_existe_cuenta_como_la_de_la_analitica() -> None:
    assert metricas.limites("No/Existe", LUNES, LUNES) == metricas.limites(
        "America/Mexico_City", LUNES, LUNES
    )
    with pytest.raises(ErrorCarta):
        metricas.comprobar_rango(LUNES, None)
