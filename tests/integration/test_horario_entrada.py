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
from app.core.seguridad import COOKIE_SOLICITUD
from app.db.models import Restaurante, SesionGrupal, SolicitudEntrada
from app.services import entrada, orden
from tests.entrada_pruebas import autor_personal, escanear, solicitudes_de, valor_de
from tests.invitado_pruebas import P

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
    resultado = await entrada.entrar(sesion, ceiba["siete"], ahora=en_cdmx(4, "20:58"))
    assert isinstance(resultado, entrada.Entrada)
    assert resultado.miembro.rol == "host"


@pytest.mark.ac("AC-38.4")
async def test_un_restaurante_sin_horario_admite_a_las_tres(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    await _ajuste(sesion, ceiba["id"], horarios={})
    resultado = await entrada.entrar(sesion, ceiba["siete"], ahora=en_cdmx(5, "03:00"))
    assert isinstance(resultado, entrada.Entrada)


@pytest.mark.ac("AC-38.2", "AC-38.3")
async def test_fuera_de_horario_con_pedir_aprobacion_luis_deja_solicitud(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    dos_diez = en_cdmx(5, "02:10")
    with pytest.raises(ErrorCarta) as pide:
        await entrada.entrar(sesion, ceiba["tres"], ahora=dos_diez)
    assert pide.value.codigo == "SOLICITUD_NECESARIA"
    assert pide.value.detalles["motivo"] == "fuera_de_horario"
    assert pide.value.detalles["restaurante"]["slug"] == ceiba["slug"]

    luis = await entrada.entrar(sesion, ceiba["tres"], alias="Luis", ahora=dos_diez)
    assert isinstance(luis, entrada.Pendiente)
    assert luis.solicitud.motivo == "fuera_de_horario"
    assert luis.solicitud.sesion_id is None  # la mesa sigue libre: no se abre nada
    solicitud_id = luis.solicitud.id
    # Doña Lupe la ve y, si la aprueba, abre la mesa con Luis dentro.
    [(vista, numero)] = await entrada.pendientes(sesion, ceiba["id"], ahora=dos_diez)
    assert (vista.alias, numero) == ("Luis", 3)
    aprobada = await entrada.aprobar(
        sesion, ceiba["id"], solicitud_id, autor_personal(ceiba["personal_id"]), ahora=dos_diez
    )
    assert aprobada.sesion_id is not None and aprobada.miembro_id is not None


@pytest.mark.ac("AC-38.3")
async def test_con_veinte_pendientes_en_el_restaurante_la_siguiente_ve_mesa_ocupada(
    sesion: AsyncSession, ceiba: dict[str, Any], fabrica_mesa: Any
) -> None:
    restaurante = await sesion.get(Restaurante, ceiba["id"])
    codigos = [(await fabrica_mesa(restaurante)).codigo_publico for _ in range(5)]
    dos = en_cdmx(5, "02:00")
    for codigo in codigos[:4]:
        for n in range(5):
            resultado = await entrada.entrar(sesion, codigo, alias=f"V{n}", ahora=dos)
            assert isinstance(resultado, entrada.Pendiente)
    with pytest.raises(ErrorCarta) as ocupada:
        await entrada.entrar(sesion, codigos[4], alias="Veintiuno", ahora=dos)
    assert ocupada.value.codigo == "MESA_OCUPADA"
    assert len(await entrada.pendientes(sesion, ceiba["id"], ahora=dos)) == 20


@pytest.mark.ac("AC-38.2")
async def test_fuera_de_horario_con_rechazar_no_queda_solicitud(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    await _ajuste(sesion, ceiba["id"], fuera_de_horario="rechazar")
    for alias in (None, "Luis"):
        with pytest.raises(ErrorCarta) as cerrado:
            await entrada.entrar(sesion, ceiba["tres"], alias=alias, ahora=en_cdmx(5, "02:10"))
        assert (cerrado.value.http, cerrado.value.codigo) == (403, "RESTAURANTE_CERRADO")
    assert await solicitudes_de(sesion, ceiba["tres_id"]) == []


@pytest.mark.ac("AC-38.6")
async def test_cuando_termina_el_horario_la_mesa_abierta_sigue_igual(
    sesion: AsyncSession, ceiba: dict[str, Any], fabrica_categoria: Any, fabrica_platillo: Any
) -> None:
    restaurante = await sesion.get(Restaurante, ceiba["id"])
    categoria = await fabrica_categoria(restaurante)
    platillo_id = (await fabrica_platillo(restaurante, categoria)).id
    diez = en_cdmx(4, "22:00")
    ana = await entrada.entrar(sesion, ceiba["siete"], ahora=diez)
    beto = await entrada.entrar(sesion, ceiba["siete"], ahora=diez)
    assert isinstance(ana, entrada.Entrada) and isinstance(beto, entrada.Entrada)
    invitados = (ana.invitado, beto.invitado)
    once = en_cdmx(4, "23:05")
    for invitado in invitados:
        vuelve = await entrada.entrar(sesion, ceiba["siete"], invitado, ahora=once)
        assert isinstance(vuelve, entrada.Entrada) and vuelve.reanudada
        await orden.agregar(sesion, invitado, platillo_id, ahora=once)
    # Un no miembro, en cambio, sí ve el horario.
    with pytest.raises(ErrorCarta) as nuevo:
        await entrada.entrar(sesion, ceiba["siete"], ahora=once)
    assert nuevo.value.detalles["motivo"] == "fuera_de_horario"


# ---------------------------------------------------------------------------
# Por HTTP con la hora real: el menú sigue visible
# ---------------------------------------------------------------------------


def _cerrado_ahora() -> dict[str, Any]:
    """Un horario que abre dentro de 2 h y cierra dentro de 3 h, todos los días: ahora está
    cerrado sea la hora que sea."""
    local = datetime.now(CDMX)
    abre, cierra = local + timedelta(hours=2), local + timedelta(hours=3)
    return horario(abre.strftime("%H:%M"), cierra.strftime("%H:%M"))


@pytest.mark.ac("AC-38.2")
async def test_por_http_rechazado_ve_estamos_cerrados_y_el_menu(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    await _ajuste(sesion, ceiba["id"], horarios=_cerrado_ahora(), fuera_de_horario="rechazar")
    respuesta = await escanear(cliente, ceiba["tres"], alias="Luis")
    assert respuesta.status_code == 403
    error = respuesta.json()["error"]
    assert error["codigo"] == "RESTAURANTE_CERRADO"
    assert "cerrados" in error["mensaje"]
    assert valor_de(respuesta, COOKIE_SOLICITUD) is None
    assert await solicitudes_de(sesion, ceiba["tres_id"]) == []
    menu = await cliente.get(f"{P}/menu/{error['detalles']['restaurante']['slug']}")
    assert menu.status_code == 200


@pytest.mark.ac("AC-38.2")
async def test_por_http_con_pedir_aprobacion_queda_la_solicitud_y_el_menu(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    await _ajuste(sesion, ceiba["id"], horarios=_cerrado_ahora())
    respuesta = await escanear(cliente, ceiba["tres"], alias="Luis")
    assert respuesta.status_code == 202
    assert respuesta.json()["motivo"] == "fuera_de_horario"
    assert (
        await cliente.get(f"{P}/menu/{respuesta.json()['restaurante_slug']}")
    ).status_code == 200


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


@pytest.mark.ac("AC-38.2", "AC-33.5")
async def test_si_otro_abre_la_mesa_libre_la_solicitud_de_luis_pasa_a_la_sesion_viva(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Nano-ronda, B3: Luis pidió fuera de horario con la mesa libre (sin sesión). Otra persona
    la abre; Luis vuelve a escanear, todavía fuera de horario: una solicitud **nueva** de la
    sesión viva, y la vieja ya no está pendiente."""
    dos_diez = en_cdmx(5, "02:10")
    primera = await entrada.entrar(sesion, ceiba["tres"], alias="Luis", ahora=dos_diez)
    assert isinstance(primera, entrada.Pendiente) and primera.solicitud.sesion_id is None
    pase, vieja_id = primera.pase, primera.solicitud.id
    viva = SesionGrupal(
        mesa_id=ceiba["tres_id"],
        restaurante_id=ceiba["id"],
        inicio=dos_diez,
        ultima_actividad_en=dos_diez,
    )
    sesion.add(viva)
    await sesion.commit()
    viva_id = viva.id
    otra_vez = await entrada.entrar(
        sesion, ceiba["tres"], alias="Luis", pase=pase, ahora=en_cdmx(5, "02:12")
    )
    assert isinstance(otra_vez, entrada.Pendiente)
    assert otra_vez.solicitud.id != vieja_id and otra_vez.solicitud.sesion_id == viva_id
    vieja = await sesion.get(SolicitudEntrada, vieja_id, populate_existing=True)
    assert vieja is not None and vieja.vence_en <= en_cdmx(5, "02:12")
