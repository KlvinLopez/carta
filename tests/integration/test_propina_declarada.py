"""T-3.8: la propina declarada (Spec 001 US-37): un dato, no dinero que Carta reciba.

Se guarda al cerrar la cuenta (AC-37.5), el personal ve consumo, propina y total a cobrar, que
nunca baja del consumo (AC-37.6), queda anotada a quien valida el pago (AC-37.7) y el comensal la
cambia hasta esa validación (AC-37.8).
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import Mesa, OperadorRestaurante, Platillo, Restaurante
from app.services import ciclo
from tests.ciclo_pruebas import de_operador, de_personal, mesa_con_ronda, miembro
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, entrar


async def _beto_con_480(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
    categoria: Any,
) -> tuple[str, dict[str, Any]]:
    """Beto en la mesa con $480 confirmados; regresa su token y su `entrar`."""
    platillo = await fabrica_platillo(restaurante, categoria, precio="480.00")
    respuesta, token = await entrar(cliente, mesa.codigo_publico)
    assert token is not None
    await cliente.post(
        f"{P}/orden/items",
        json={"platillo_id": str(platillo.id), "cantidad": 1},
        headers=con_token(token),
    )
    assert (await cliente.post(f"{P}/orden/confirmar", headers=con_token(token))).status_code == 200
    return token, respuesta.json()


@pytest.mark.ac("AC-37.5", "AC-37.6")
async def test_beto_cierra_con_72_y_el_total_a_cobrar_es_552(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
    categoria: Any,
) -> None:
    token, yo = await _beto_con_480(cliente, sesion, mesa, fabrica_platillo, restaurante, categoria)
    respuesta = await cliente.post(
        f"{P}/cuenta/cerrar", json={"propina_centavos": 7200}, headers=con_token(token)
    )
    assert respuesta.status_code == 200, respuesta.text
    cuenta = respuesta.json()
    assert (
        cuenta["consumo_centavos"],
        cuenta["propina_centavos"],
        cuenta["total_a_cobrar_centavos"],
    ) == (48000, 7200, 55200)
    # Lo guardado es sólo el dato en centavos de esa cuenta: ni alias ni identificadores.
    from uuid import UUID

    fila = await miembro(sesion, UUID(yo["miembro"]["id"]))
    assert fila.propina_centavos == 7200
    del cuenta["miembro_id"]
    assert "alias" not in str(cuenta) and yo["miembro"]["alias"] not in str(cuenta)


@pytest.mark.ac("AC-37.6")
async def test_sin_propina_el_total_es_el_consumo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
    categoria: Any,
) -> None:
    token, _ = await _beto_con_480(cliente, sesion, mesa, fabrica_platillo, restaurante, categoria)
    # Antes de cerrar: nadie ve propina y el total es el consumo.
    abierta = (await cliente.get(f"{P}/cuenta", headers=con_token(token))).json()
    assert (abierta["estado"], abierta["propina_centavos"], abierta["total_a_cobrar_centavos"]) == (
        "pidiendo",
        None,
        48000,
    )
    cerrada = (await cliente.post(f"{P}/cuenta/cerrar", json={}, headers=con_token(token))).json()
    assert (cerrada["propina_centavos"], cerrada["total_a_cobrar_centavos"]) == (None, 48000)


@pytest.mark.ac("AC-37.6")
@pytest.mark.parametrize("ruta,metodo", [("/cuenta/cerrar", "post"), ("/cuenta/propina", "put")])
async def test_una_propina_negativa_es_422(
    cliente: AsyncClient, mesa: Mesa, ruta: str, metodo: str
) -> None:
    _, token = await entrar(cliente, mesa.codigo_publico)
    respuesta = await cliente.request(
        metodo, f"{P}{ruta}", json={"propina_centavos": -1}, headers=con_token(token)
    )
    assert respuesta.status_code == 422


@pytest.mark.ac("AC-37.6")
async def test_consumo_mas_propina_que_pasa_del_tope_es_422_y_no_500(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nota (a) de T-3.0: el total a cobrar no pasa del tope de `Centavos` (2 000 000 000); con
    un tope de $100 y un consumo de $100, un centavo de propina ya lo pasa."""
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    ana = m7.comensales[0]
    monkeypatch.setattr(ciclo, "TOPE_TOTAL_CENTAVOS", 10_000)
    with pytest.raises(ErrorCarta) as error:
        await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=1)
    assert (error.value.http, error.value.codigo) == (422, "TOTAL_FUERA_DE_RANGO")
    cuenta = await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=0)
    assert cuenta.total_a_cobrar_centavos == 10_000
    with pytest.raises(ErrorCarta) as error:
        await ciclo.cambiar_mi_propina(sesion, ana, 1)
    assert error.value.codigo == "TOTAL_FUERA_DE_RANGO"


@pytest.mark.ac("AC-37.7")
async def test_la_propina_queda_anotada_a_quien_valida(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    restaurante: Restaurante,
    operador: OperadorRestaurante,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    beto, carla = m7.comensales
    usuario_id = operador.usuario_id
    for invitado in (beto, carla):
        await ciclo.cerrar_mi_cuenta(sesion, invitado, propina_centavos=7200)
    await ciclo.validar_pago(
        sesion, m7.restaurante_id, m7.sesion_id, beto.miembro_id, de_personal(marisol.id)
    )
    await ciclo.validar_pago(
        sesion, m7.restaurante_id, m7.sesion_id, carla.miembro_id, de_operador(usuario_id)
    )
    de_beto, de_carla = (
        await miembro(sesion, beto.miembro_id),
        await miembro(sesion, carla.miembro_id),
    )
    assert (de_beto.propina_centavos, de_beto.pago_validado_por_personal_id) == (7200, marisol.id)
    assert de_beto.pago_validado_por_usuario_id is None
    assert (de_carla.propina_centavos, de_carla.pago_validado_por_usuario_id) == (7200, usuario_id)
    cuentas = await ciclo.cuentas_de_la_sesion(
        sesion, m7.sesion_id, restaurante_id=m7.restaurante_id
    )
    assert cuentas[beto.miembro_id].pago_validado is not None
    assert cuentas[beto.miembro_id].pago_validado.por.nombre == "Marisol"
    assert cuentas[carla.miembro_id].pago_validado.por.tipo == "operador"  # type: ignore[union-attr]


@pytest.mark.ac("AC-37.8")
async def test_beto_cambia_a_100_antes_de_validar_y_despues_ya_no(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
    categoria: Any,
    fabrica_personal: Fabrica,
) -> None:
    from uuid import UUID

    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    token, yo = await _beto_con_480(cliente, sesion, mesa, fabrica_platillo, restaurante, categoria)
    antes = await cliente.put(
        f"{P}/cuenta/propina", json={"propina_centavos": 10000}, headers=con_token(token)
    )
    assert (antes.status_code, antes.json()["error"]["codigo"]) == (409, "CUENTA_ABIERTA")
    await cliente.post(
        f"{P}/cuenta/cerrar", json={"propina_centavos": 7200}, headers=con_token(token)
    )
    cambio = await cliente.put(
        f"{P}/cuenta/propina", json={"propina_centavos": 10000}, headers=con_token(token)
    )
    assert cambio.status_code == 200, cambio.text
    assert cambio.json()["total_a_cobrar_centavos"] == 58000
    # El personal ve el total al día.
    sid, mid = UUID(yo["sesion"]["id"]), UUID(yo["miembro"]["id"])
    vista = (await ciclo.cuentas_de_la_sesion(sesion, sid, restaurante_id=restaurante.id))[mid]
    assert vista.total_a_cobrar_centavos == 58000
    await ciclo.validar_pago(sesion, restaurante.id, sid, mid, de_personal(marisol.id))
    despues = await cliente.put(
        f"{P}/cuenta/propina", json={"propina_centavos": 0}, headers=con_token(token)
    )
    assert (despues.status_code, despues.json()["error"]["codigo"]) == (409, "PAGO_YA_VALIDADO")
    assert (await miembro(sesion, mid)).propina_centavos == 10000
