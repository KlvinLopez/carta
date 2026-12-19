"""T-3.10: el horario al escanear (Spec 001, US-38; AC-38.1–AC-38.6).

El horario se evalúa en la zona del restaurante y sólo para quien no es miembro; una mesa ya
abierta sigue igual cuando termina (AC-38.6). Lo configura T-3.19; aquí se escribe directo en
`restaurante.horarios` con la forma de `app.schemas.horario.Horario`.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import Restaurante
from app.services import entrada, orden
from tests.entrada_pruebas import escanear, solicitudes_de, valor_de
from tests.invitado_pruebas import P
from tests.llave_pruebas import entrar_con_llave

CDMX = ZoneInfo("America/Mexico_City")
TODOS = ("lun", "mar", "mie", "jue", "vie", "sab", "dom")


def horario(abre: str, cierra: str, dias: tuple[str, ...] = TODOS) -> dict[str, Any]:
    return {"version": 1, "dias": {d: [{"abre": abre, "cierra": cierra}] for d in dias}}


def en_cdmx(dia: int, hora: str) -> datetime:
    """Una hora de Ciudad de México en la semana del lunes 30 de noviembre de 2026."""
    h, m = (int(x) for x in hora.split(":"))
    fecha = datetime(2026, 11, 30) + timedelta(days=dia)
    return fecha.replace(hour=h, minute=m, tzinfo=CDMX).astimezone(UTC)


# ---------------------------------------------------------------------------
# La evaluación (AC-38.5)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-38.5")
@pytest.mark.parametrize(
    ("dia", "hora", "abierto"),
    [
        (0, "17:59", False),
        (0, "18:00", True),
        (0, "23:59", True),
        (1, "01:30", True),  # la madrugada del tramo del lunes
        (1, "02:00", False),
        (1, "03:00", False),
    ],
)
def test_un_cierre_antes_de_la_apertura_es_la_madrugada_siguiente(
    dia: int, hora: str, abierto: bool
) -> None:
    solo_lunes = horario("18:00", "02:00", ("lun",))
    assert entrada.en_horario(solo_lunes, "America/Mexico_City", en_cdmx(dia, hora)) is abierto


@pytest.mark.ac("AC-38.5")
def test_la_hora_es_la_de_la_zona_del_restaurante() -> None:
    """Las 01:30 en Ciudad de México son las 07:30 UTC (y las 23:30 del día antes en Tijuana)."""
    madrugada = en_cdmx(1, "01:30")
    assert madrugada.hour == 7
    diario = horario("18:00", "02:00")
    assert entrada.en_horario(diario, "America/Mexico_City", madrugada)
    assert entrada.en_horario(horario("13:00", "23:45"), "America/Tijuana", madrugada)
    assert not entrada.en_horario(horario("13:00", "23:45"), "America/Mexico_City", madrugada)


@pytest.mark.ac("AC-38.4")
def test_sin_horario_o_con_uno_ilegible_se_admite_siempre() -> None:
    tres = en_cdmx(2, "03:00")
    assert entrada.en_horario({}, "America/Mexico_City", tres)
    assert entrada.en_horario({"dias": "roto"}, "America/Mexico_City", tres)
    assert entrada.en_horario(horario("13:00", "23:00"), "Zona/Inexistente", tres)


# ---------------------------------------------------------------------------
# Al escanear (por el servicio, con la hora inyectada)
# ---------------------------------------------------------------------------


@pytest.fixture
async def ceiba(
    sesion: AsyncSession, fabrica_restaurante: Any, fabrica_mesa: Any, fabrica_personal: Any
) -> dict[str, Any]:
    restaurante = await fabrica_restaurante(
        nombre="La Ceiba", horarios=horario("13:00", "23:00"), zona_horaria="America/Mexico_City"
    )
    tres = await fabrica_mesa(restaurante, numero=3)
    siete = await fabrica_mesa(restaurante, numero=7)
    persona = await fabrica_personal(restaurante)
    return {
        "id": restaurante.id,
        "slug": restaurante.slug,
        "tres": tres.codigo_publico,
        "tres_id": tres.id,
        "siete": siete.codigo_publico,
        "personal_id": persona.id,
    }


async def _ajuste(sesion: AsyncSession, restaurante_id: Any, **valores: Any) -> None:
    await sesion.execute(
        update(Restaurante).where(Restaurante.id == restaurante_id).values(**valores)
    )
    await sesion.commit()


@pytest.mark.ac("AC-38.1")
async def test_dentro_del_horario_ana_entra_normal(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    resultado = await entrar_con_llave(sesion, ceiba["siete"], ahora=en_cdmx(4, "20:58"))
    assert isinstance(resultado, entrada.Entrada)
    assert resultado.miembro.rol == "host"


@pytest.mark.ac("AC-38.4")
async def test_un_restaurante_sin_horario_admite_a_las_tres(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    await _ajuste(sesion, ceiba["id"], horarios={})
    resultado = await entrar_con_llave(sesion, ceiba["siete"], ahora=en_cdmx(5, "03:00"))
    assert isinstance(resultado, entrada.Entrada)


@pytest.mark.ac("AC-38.2", "AC-42.26")
@pytest.mark.parametrize("ajuste", ["pedir_aprobacion", "rechazar"])
async def test_fuera_de_horario_escanear_no_mete_a_nadie_y_la_llave_si(
    sesion: AsyncSession, ceiba: dict[str, Any], ajuste: str
) -> None:
    """AC-38.2 en su sentido nuevo (Spec 004, A14 y A15): a las 02:10 Luis escanea la mesa 3 y
    sin llave no entra ni deja solicitud, diga lo que diga la columna del ajuste «fuera de
    horario» (ya no decide nada y T-4.26 lo retiró de la API y del panel: la columna se queda);
    el `slug` sigue para enseñar el menú. Con la llave del personal, sí entra."""
    await _ajuste(sesion, ceiba["id"], fuera_de_horario=ajuste)
    dos_diez = en_cdmx(5, "02:10")
    with pytest.raises(ErrorCarta) as sin_llave:
        await entrada.entrar(sesion, ceiba["tres"], ahora=dos_diez)
    assert sin_llave.value.codigo == "LLAVE_NECESARIA"
    assert sin_llave.value.detalles["restaurante"]["slug"] == ceiba["slug"]
    assert await solicitudes_de(sesion, ceiba["tres_id"]) == []
    con_llave = await entrar_con_llave(sesion, ceiba["tres"], ahora=dos_diez)
    assert isinstance(con_llave, entrada.Entrada) and con_llave.miembro.rol == "host"


@pytest.mark.ac("AC-38.6")
async def test_cuando_termina_el_horario_la_mesa_abierta_sigue_igual(
    sesion: AsyncSession, ceiba: dict[str, Any], fabrica_categoria: Any, fabrica_platillo: Any
) -> None:
    restaurante = await sesion.get(Restaurante, ceiba["id"])
    categoria = await fabrica_categoria(restaurante)
    platillo_id = (await fabrica_platillo(restaurante, categoria)).id
    diez = en_cdmx(4, "22:00")
    ana = await entrar_con_llave(sesion, ceiba["siete"], ahora=diez)
    beto = await entrar_con_llave(sesion, ceiba["siete"], ahora=diez)
    assert isinstance(ana, entrada.Entrada) and isinstance(beto, entrada.Entrada)
    invitados = (ana.invitado, beto.invitado)
    once = en_cdmx(4, "23:05")
    for invitado in invitados:
        vuelve = await entrar_con_llave(sesion, ceiba["siete"], invitado, ahora=once)
        assert isinstance(vuelve, entrada.Entrada) and vuelve.reanudada
        await orden.agregar(sesion, invitado, platillo_id, ahora=once)
    # Un no miembro, en cambio, sólo ve el menú sin llave (AC-42.26); con ella entra.
    with pytest.raises(ErrorCarta) as nuevo:
        await entrada.entrar(sesion, ceiba["siete"], ahora=once)
    assert nuevo.value.codigo == "LLAVE_NECESARIA"
    con_llave = await entrar_con_llave(sesion, ceiba["siete"], ahora=once)
    assert isinstance(con_llave, entrada.Entrada) and not con_llave.reanudada


# ---------------------------------------------------------------------------
# Por HTTP con la hora real: el menú sigue visible
# ---------------------------------------------------------------------------


def _cerrado_ahora() -> dict[str, Any]:
    """Un horario que abre dentro de 2 h y cierra dentro de 3 h, todos los días: ahora está
    cerrado sea la hora que sea."""
    local = datetime.now(CDMX)
    abre, cierra = local + timedelta(hours=2), local + timedelta(hours=3)
    return horario(abre.strftime("%H:%M"), cierra.strftime("%H:%M"))


@pytest.mark.ac("AC-38.2", "AC-42.26")
@pytest.mark.parametrize("ajuste", ["pedir_aprobacion", "rechazar"])
async def test_por_http_fuera_de_horario_ve_estamos_cerrados_y_el_menu(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], ajuste: str
) -> None:
    await _ajuste(sesion, ceiba["id"], horarios=_cerrado_ahora(), fuera_de_horario=ajuste)
    vista = await cliente.post(f"{P}/mesa/ver", json={"codigo_mesa": ceiba["tres"]})
    assert vista.status_code == 200 and vista.json()["abierto"] is False
    respuesta = await escanear(cliente, ceiba["tres"], sin_llave=True)
    assert respuesta.status_code == 409
    error = respuesta.json()["error"]
    assert error["codigo"] == "LLAVE_NECESARIA"
    assert valor_de(respuesta, "carta_solicitud") is None  # la cookie que retiró T-4.26
    assert await solicitudes_de(sesion, ceiba["tres_id"]) == []
    menu = await cliente.get(f"{P}/menu/{error['detalles']['restaurante']['slug']}")
    assert menu.status_code == 200


@pytest.mark.ac("AC-38.5")
@pytest.mark.parametrize(
    ("hora", "abierto"),
    [("08:59", False), ("09:00", True), ("21:59", True), ("22:00", False)],
)
def test_un_tramo_del_mismo_dia_abre_en_la_apertura_y_cierra_en_el_cierre(
    hora: str, abierto: bool
) -> None:
    h = horario("09:00", "22:00")
    assert entrada.en_horario(h, "America/Mexico_City", en_cdmx(2, hora)) is abierto
