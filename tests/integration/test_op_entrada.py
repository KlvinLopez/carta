"""T-3.11 · la entrada de la mesa por las rutas del personal (Spec 001 US-33).

Ernesto (capitán) cierra y abre la entrada; Marisol (mesera) no tiene ese permiso y recibe el
404 de una ruta inexistente. Las solicitudes se aprueban o rechazan por `/op` y la persona lo ve
en su espera (`GET /p/solicitud`).
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_SOLICITUD
from app.db.models import Mesa, Restaurante
from tests.conftest import Fabrica
from tests.entrada_pruebas import cookies, escanear, solicitudes_de, valor_de
from tests.invitado_pruebas import P
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo
from tests.personal_pruebas import cabecera_de

__all__ = ["ceiba"]


async def _pide_entrar(ceiba: Ceiba, alias: str) -> str:
    """Escanea con la entrada cerrada y deja una solicitud; regresa su cookie."""
    respuesta = await escanear(ceiba.cliente, ceiba.codigo, alias=alias)
    assert respuesta.status_code == 202, respuesta.text
    cookie = valor_de(respuesta, COOKIE_SOLICITUD)
    assert cookie
    return cookie


async def _solicitud_id(ceiba: Ceiba, sesion: AsyncSession, alias: str) -> str:
    [solicitud] = [s for s in await solicitudes_de(sesion, ceiba.mesa_id) if s.alias == alias]
    return str(solicitud.id)


async def _espera(ceiba: Ceiba, cookie: str) -> dict[str, Any]:
    respuesta = await ceiba.cliente.get(f"{P}/solicitud", headers=cookies(solicitud=cookie))
    assert respuesta.status_code == 200, respuesta.text
    cuerpo: dict[str, Any] = respuesta.json()
    return cuerpo


# ---------------------------------------------------------------------------
# AC-33.1, AC-33.5 · cerrar y abrir la entrada, con permiso
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.1", "AC-36.3")
async def test_ernesto_cierra_la_entrada_y_marisol_recibe_404(ceiba: Ceiba) -> None:
    seis = await ceiba.comensales(6)
    respuesta = await ceiba.en_mesa("entrada", seis[0], cerrada=True)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    respuesta = await ceiba.en_mesa("entrada", seis[0], quien=ceiba.ernesto, cerrada=True)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["entrada_cerrada"] is True
    # Los seis siguen pidiendo normal.
    for token in seis:
        await ceiba.agrega(token)
    # Un desconocido deja solicitud y no ocupa lugar.
    await _pide_entrar(ceiba, "Luis")
    assert (await ceiba.detalle())["mesa"]["comensales"] == 6


@pytest.mark.ac("AC-33.5")
async def test_ernesto_reabre_la_entrada_y_escanear_vuelve_a_admitir_directo(
    ceiba: Ceiba,
) -> None:
    ana = await ceiba.comensal()
    await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    await _pide_entrar(ceiba, "Luis")
    respuesta = await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=False)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["entrada_cerrada"] is False
    directo = await escanear(ceiba.cliente, ceiba.codigo)
    assert directo.status_code == 200, directo.text
    pasos = [h["paso"] for h in respuesta.json()["historial"]]
    assert pasos.count("entrada_cerrada") == 1 and pasos.count("entrada_abierta") == 1


# ---------------------------------------------------------------------------
# AC-33.3 · aprobar y rechazar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.3")
async def test_aprobar_a_luis_lo_vuelve_el_septimo_miembro(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    seis = await ceiba.comensales(6)
    await ceiba.en_mesa("entrada", seis[0], quien=ceiba.ernesto, cerrada=True)
    cookie = await _pide_entrar(ceiba, "Luis")
    solicitud = await _solicitud_id(ceiba, sesion, "Luis")
    respuesta = await ceiba.accion(f"/solicitudes/{solicitud}/aprobar")
    assert respuesta.status_code == 200, respuesta.text
    detalle = respuesta.json()
    assert detalle["mesa"]["comensales"] == 7
    assert detalle["solicitudes"] == []
    assert "Luis" in [m["alias"] for m in detalle["miembros"]]
    espera = await _espera(ceiba, cookie)
    assert espera["estado"] == "aprobada"
    # Aprobar otra vez: ya está resuelta.
    assert codigo(await ceiba.accion(f"/solicitudes/{solicitud}/aprobar")) == (
        409,
        "SOLICITUD_RESUELTA",
    )


@pytest.mark.ac("AC-33.3")
async def test_rechazar_a_luis_le_muestra_el_mensaje_neutro(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    cookie = await _pide_entrar(ceiba, "Luis")
    solicitud = await _solicitud_id(ceiba, sesion, "Luis")
    respuesta = await ceiba.accion(f"/solicitudes/{solicitud}/rechazar")
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["solicitudes"] == []
    assert respuesta.json()["mesa"]["comensales"] == 1
    espera = await _espera(ceiba, cookie)
    assert espera["estado"] == "rechazada"
    assert "carta_invitado" not in str(
        (
            await ceiba.cliente.get(f"{P}/solicitud", headers=cookies(solicitud=cookie))
        ).headers.get_list("set-cookie")
    )


@pytest.mark.ac("AC-33.3", "AC-31.10")
async def test_una_solicitud_de_otro_restaurante_es_404(
    ceiba: Ceiba,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    ana = await ceiba.comensal()
    await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    await _pide_entrar(ceiba, "Luis")
    solicitud = await _solicitud_id(ceiba, sesion, "Luis")
    otro: Restaurante = await fabrica_restaurante()
    intrusa = await cabecera_de(sesion, await fabrica_personal(otro))
    for accion in ("aprobar", "rechazar"):
        respuesta = await ceiba.accion(f"/solicitudes/{solicitud}/{accion}", quien=intrusa)
        assert respuesta.status_code == 404
    assert len((await ceiba.detalle())["solicitudes"]) == 1


# ---------------------------------------------------------------------------
# AC-33.8 · cuántas solicitudes tiene cada mesa y quién las pidió
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.8")
async def test_marisol_ve_mesa_7_con_dos_solicitudes_y_quien_las_pidio(
    ceiba: Ceiba, fabrica_mesa: Fabrica
) -> None:
    ana = await ceiba.comensal()
    await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    otra: Mesa = await fabrica_mesa(ceiba.restaurante, numero=9)
    await _pide_entrar(ceiba, "Luis")
    await _pide_entrar(ceiba, "Sofía")
    mesas = await ceiba.cliente.get(f"{OP}/mesas", headers=ceiba.marisol)
    por_mesa = {m["id"]: m for m in mesas.json()["mesas"]}
    assert por_mesa[str(ceiba.mesa_id)]["solicitudes_pendientes"] == 2
    assert por_mesa[str(otra.id)]["solicitudes_pendientes"] == 0
    detalle = await ceiba.detalle()
    assert [s["alias"] for s in detalle["solicitudes"]] == ["Luis", "Sofía"]
    assert {s["mesa_numero"] for s in detalle["solicitudes"]} == {7}
