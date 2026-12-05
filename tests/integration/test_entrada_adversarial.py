"""T-3.10, ronda de revisión (A2–A5): reproducciones de la maestra. En `ff7bc34` fallaban las
cuatro; pasan con el comportamiento correcto. La fixture `luis` es la de `test_solicitud.py`."""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import COOKIE_INVITADO, COOKIE_SOLICITUD, verificar_token_invitado
from app.db.models import SolicitudEntrada
from app.services import entrada
from tests.entrada_pruebas import (
    autor_personal,
    cookies,
    escanear,
    miembros_en_lugar,
    solicitudes_de,
    valor_de,
)
from tests.invitado_pruebas import P


@pytest.fixture
async def luis(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_personal: Any,
) -> dict[str, Any]:
    """Ana abrió la mesa 7, la entrada está cerrada y Luis pidió entrar."""
    restaurante = await fabrica_restaurante(nombre="La Ceiba")
    mesa = await fabrica_mesa(restaurante, numero=7)
    otra = await fabrica_mesa(restaurante, numero=8)
    persona = await fabrica_personal(restaurante)
    ana = await escanear(cliente, mesa.codigo_publico)
    token_ana = valor_de(ana, COOKIE_INVITADO)
    assert token_ana
    sesion_id = verificar_token_invitado(token_ana).sesion_id
    datos: dict[str, Any] = {
        "restaurante_id": restaurante.id,
        "mesa_id": mesa.id,
        "codigo": mesa.codigo_publico,
        "otra_mesa_id": otra.id,
        "otra": otra.codigo_publico,
        "personal_id": persona.id,
        "sesion_id": sesion_id,
        "ana": token_ana,
    }
    await entrada.cambiar_entrada(
        sesion, restaurante.id, sesion_id, True, autor_personal(persona.id)
    )
    respuesta = await escanear(cliente, datos["codigo"], alias="Luis")
    assert respuesta.status_code == 202
    datos["cookie"] = valor_de(respuesta, COOKIE_SOLICITUD)
    [solicitud] = await solicitudes_de(sesion, datos["mesa_id"])
    datos["solicitud_id"] = solicitud.id
    return datos


async def _aprobar_y_leer(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> str | None:
    await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    g = await cliente.get(f"{P}/solicitud", headers=cookies(None, luis["cookie"]))
    return valor_de(g, COOKIE_INVITADO)


async def _cerrar_sesion(sesion: AsyncSession, sesion_id: Any) -> None:
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado='cerrada', fin=now() WHERE id=:i"), {"i": sesion_id}
    )
    await sesion.commit()


@pytest.mark.ac("AC-33.3")
async def test_hallazgo_1_get_solicitud_no_remite_pase_de_retirado(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    pase = await _aprobar_y_leer(cliente, sesion, luis)
    assert pase
    assert (await cliente.post(f"{P}/mesa/salir", headers=cookies(pase))).status_code == 204
    g = await cliente.get(f"{P}/solicitud", headers=cookies(None, luis["cookie"]))
    assert g.json()["estado"] == "aprobada"
    assert valor_de(g, COOKIE_INVITADO) is None, "un retirado recibe otro pase"


@pytest.mark.ac("AC-33.3")
async def test_hallazgo_1b_con_la_sesion_cerrada_tampoco_hay_pase(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    assert await _aprobar_y_leer(cliente, sesion, luis)
    await _cerrar_sesion(sesion, luis["sesion_id"])
    g = await cliente.get(f"{P}/solicitud", headers=cookies(None, luis["cookie"]))
    assert valor_de(g, COOKIE_INVITADO) is None


@pytest.mark.ac("AC-01.4", "AC-33.3")
async def test_hallazgo_2_recarga_no_crea_miembros_con_solicitud_aprobada_vieja(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    pase = await _aprobar_y_leer(cliente, sesion, luis)
    await _cerrar_sesion(sesion, luis["sesion_id"])
    r = await escanear(cliente, luis["codigo"], invitado=pase, solicitud=luis["cookie"])
    t2 = valor_de(r, COOKIE_INVITADO)
    assert t2
    ids = set()
    for _ in range(3):
        r = await escanear(cliente, luis["codigo"], invitado=t2, solicitud=luis["cookie"])
        ids.add(r.json()["miembro"]["id"])
    assert len(ids) == 1, "cada recarga crea un miembro nuevo"


@pytest.mark.ac("AC-33.3")
async def test_hallazgo_3_solicitud_de_sesion_cerrada_no_entra_a_la_siguiente(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    await _cerrar_sesion(sesion, luis["sesion_id"])
    r = await escanear(cliente, luis["codigo"])
    nueva = verificar_token_invitado(valor_de(r, COOKIE_INVITADO) or "").sesion_id
    with pytest.raises(ErrorCarta) as error:
        await entrada.aprobar(
            sesion,
            luis["restaurante_id"],
            luis["solicitud_id"],
            autor_personal(luis["personal_id"]),
        )
    assert (error.value.http, error.value.codigo) == (409, "SOLICITUD_VENCIDA")
    assert await miembros_en_lugar(sesion, nueva) == 1, "el desconocido entró a la sesión nueva"
    vieja = await sesion.get(SolicitudEntrada, luis["solicitud_id"], populate_existing=True)
    assert vieja is not None and vieja.estado == "vencida" and vieja.miembro_id is None


@pytest.mark.ac("AC-34.1")
async def test_hallazgo_4_aprobar_no_deja_a_luis_en_dos_mesas(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """Luis tiene una solicitud pendiente en la mesa 7 y entra a la mesa 8 con su cookie de
    solicitud: la de la 7 queda vencida y aprobarla da 409; Luis sólo está en la 8."""
    r8 = await escanear(cliente, luis["otra"], solicitud=luis["cookie"])
    t8 = valor_de(r8, COOKIE_INVITADO)
    assert t8
    # La `sesion` de la prueba comparte conexión con las peticiones (savepoints): se cierra su
    # transacción antes de que el servicio haga `rollback()`, o desharía lo de la petición.
    await sesion.commit()
    with pytest.raises(ErrorCarta) as error:
        await entrada.aprobar(
            sesion,
            luis["restaurante_id"],
            luis["solicitud_id"],
            autor_personal(luis["personal_id"]),
        )
    assert error.value.codigo == "SOLICITUD_VENCIDA"
    g = await cliente.get(f"{P}/solicitud", headers=cookies(t8, luis["cookie"]))
    assert g.json()["estado"] == "vencida"
    assert valor_de(g, COOKIE_INVITADO) is None
    sid8 = verificar_token_invitado(t8).sesion_id
    assert await miembros_en_lugar(sesion, sid8) == 1
    assert await miembros_en_lugar(sesion, luis["sesion_id"]) == 1  # sólo Ana


@pytest.mark.ac("AC-34.1")
async def test_hallazgo_4b_aprobada_antes_no_entra_a_la_otra_mesa(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """Orden inverso: se aprueba la 7 y, sin haber recogido su pase, Luis escanea la 8 con la
    cookie de la solicitud: ya es miembro en lugar de la 7, así que «ya estás en la mesa 7»."""
    await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    r8 = await escanear(cliente, luis["otra"], solicitud=luis["cookie"])
    assert r8.status_code == 409
    assert r8.json()["error"]["codigo"] == "YA_EN_OTRA_MESA"
    assert r8.json()["error"]["detalles"]["mesa_numero"] == 7
    # Y volviendo a la 7 con esa cookie entra como el miembro aprobado.
    r7 = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert r7.status_code == 200 and r7.json()["miembro"]["alias"] == "Luis"
