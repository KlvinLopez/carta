"""T-3.2: rondas sucesivas de la mesa (AC-29.2) y el comensal tardío (AC-12.4).

Tras una comanda, quien pide de nuevo abre otra ronda (`uq_orden_viva_por_miembro` sólo cubre
`armando` y `confirmada`, así que la orden `enviada` no estorba) y su confirmación genera su
propia comanda, con la `secuencia` siguiente y de la misma mesa. Desde la segunda ronda sólo
cuentan los que abrieron una orden: quien no pide nada no detiene a los demás.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ComandaOrden, Mesa, OrdenPersonal, Platillo
from app.services import orden
from tests.comanda_pruebas import (
    agregar,
    comandas_de,
    comensales,
    confirmar,
    pedir_y_confirmar,
)
from tests.invitado_pruebas import P, con_token
from tests.orden_pruebas import comensal


@pytest.mark.ac("AC-29.2")
async def test_entradas_a_las_21_05_y_postres_a_las_22_30_son_dos_comandas(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Spec 001 §4: dos rondas de Ana y Beto llegan como dos comandas de la mesa."""
    pid, mesa_id = platillo.id, mesa.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    entradas = datetime(2026, 11, 20, 21, 5, tzinfo=UTC)
    postres = datetime(2026, 11, 20, 22, 30, tzinfo=UTC)
    for momento, cantidad in ((entradas, 1), (postres, 2)):
        for invitado in (ana, beto):  # los dos piden y después los dos confirman
            await orden.agregar(sesion, invitado, pid, cantidad, ahora=momento)
        for invitado in (ana, beto):
            await orden.confirmar(sesion, invitado, ahora=momento)
    primera, segunda = await comandas_de(sesion, ana.sesion_id)
    assert (primera.secuencia, primera.creada_en, primera.num_comensales) == (1, entradas, 2)
    assert (segunda.secuencia, segunda.creada_en, segunda.num_comensales) == (2, postres, 2)
    assert {primera.mesa_id, segunda.mesa_id} == {mesa_id}
    assert segunda.total_estimado == 2 * primera.total_estimado
    enviadas = await sesion.scalar(
        select(func.count())
        .select_from(OrdenPersonal)
        .where(OrdenPersonal.sesion_id == ana.sesion_id, OrdenPersonal.estado == "enviada")
    )
    assert enviadas == 4  # dos órdenes por comensal: una por ronda (INV-2 sólo cuenta las vivas)


@pytest.mark.ac("AC-29.2")
async def test_en_la_segunda_ronda_quien_no_pide_no_detiene_a_los_demas(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto, caro = await comensales(cliente, mesa.codigo_publico, 3)
    for token in (ana, beto, caro):
        await pedir_y_confirmar(cliente, token, platillo.id)
    sesion_id = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["id"]
    assert len(await comandas_de(sesion, sesion_id)) == 1

    # Ronda 2: Ana y Beto piden postre; Caro no pide nada.
    await agregar(cliente, ana, platillo.id)
    await agregar(cliente, beto, platillo.id)
    assert (await confirmar(cliente, ana)).json()["estado"] == "confirmada"  # espera a Beto
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(caro))).json()
    armando = [m for m in estado["miembros"] if m["estado"] == "armando" and m["items"]]
    assert len(armando) == 1  # Beto, con su postre a medias; Caro sin ítems
    assert (await confirmar(cliente, beto)).json()["estado"] == "enviada"
    comandas = await comandas_de(sesion, sesion_id)
    assert [(c.secuencia, c.num_comensales) for c in comandas] == [(1, 3), (2, 2)]
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(caro))).json()
    assert [c["secuencia"] for c in estado["comandas"]] == [1, 2]


@pytest.mark.ac("AC-12.4")
async def test_quien_llega_tarde_pide_aparte_en_su_propia_comanda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    await pedir_y_confirmar(cliente, beto, platillo.id)
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()
    assert estado["estado"] == "lista_para_enviar"

    (dani,) = await comensales(cliente, mesa.codigo_publico, 1)
    tarde = await pedir_y_confirmar(cliente, dani, platillo.id)
    assert tarde.json()["estado"] == "enviada"
    primera, segunda = await comandas_de(sesion, estado["id"])
    assert (segunda.secuencia, segunda.num_comensales, segunda.mesa_id) == (2, 1, mesa.id)
    assert primera.sesion_id == segunda.sesion_id == UUID(estado["id"])


@pytest.mark.ac("AC-29.2")
async def test_tras_una_comanda_el_miembro_abre_otra_orden(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """`uq_orden_viva_por_miembro` permite otra ronda: la orden enviada no es viva."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    primera = await pedir_y_confirmar(cliente, ana, platillo.id)
    nueva = await agregar(cliente, ana, platillo.id, 3)
    assert nueva.status_code == 201
    assert nueva.json()["id"] != primera.json()["id"]
    assert (nueva.json()["estado"], nueva.json()["subtotal"]) == ("armando", 300.0)
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()
    assert estado["mi_orden"]["id"] == nueva.json()["id"]
    yo = next(m for m in estado["miembros"] if m["id"] == estado["yo"])
    assert [i["cantidad"] for i in yo["items"]] == [3]  # sólo la ronda en curso


@pytest.mark.ac("AC-29.2")
async def test_desde_la_segunda_ronda_confirmar_sin_nadie_armando_sale_solo(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Regla de la ronda: cuentan los que abrieron una orden. Si Ana confirma su postre antes
    de que Beto agregue el suyo, el de Ana sale en su comanda y el de Beto en la siguiente."""
    pid = platillo.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    for invitado in (ana, beto):
        await orden.agregar(sesion, invitado, pid)
    for invitado in (ana, beto):
        await orden.confirmar(sesion, invitado)
    await orden.agregar(sesion, ana, pid)
    assert (await orden.confirmar(sesion, ana)).comanda_id is not None
    await orden.agregar(sesion, beto, pid)
    assert (await orden.confirmar(sesion, beto)).comanda_id is not None
    comandas = await comandas_de(sesion, ana.sesion_id)
    assert [(c.secuencia, c.num_comensales) for c in comandas] == [(1, 2), (2, 1), (3, 1)]


@pytest.mark.ac("AC-29.2")
async def test_una_orden_vacia_no_detiene_la_ronda_siguiente(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """A3: en la ronda 2 Beto agrega y quita su ítem (queda una orden `armando` vacía); Ana
    confirma y su ronda sale. Quien no pide no detiene a los demás."""
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    for token in (ana, beto):
        await agregar(cliente, token, platillo.id)
    for token in (ana, beto):
        await confirmar(cliente, token)
    item_beto = (await agregar(cliente, beto, platillo.id)).json()["items"][0]["id"]
    await cliente.delete(f"{P}/orden/items/{item_beto}", headers=con_token(beto))
    await agregar(cliente, ana, platillo.id)
    assert (await confirmar(cliente, ana)).json()["estado"] == "enviada"
    sesion_id = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["id"]
    assert [c.secuencia for c in await comandas_de(sesion, sesion_id)] == [1, 2]


@pytest.mark.ac("AC-29.2")
async def test_vaciar_la_orden_tras_la_confirmacion_de_otro_saca_la_ronda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Code-review del PR 61: en la ronda 2 Beto agrega, Ana agrega y confirma (espera a Beto) y
    Beto quita su único ítem. Quitar vuelve a evaluar la ronda: sale la comanda 2 con la orden
    de Ana, y la orden vacía de Beto se queda armando, fuera de la comanda."""
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    for token in (ana, beto):
        await agregar(cliente, token, platillo.id)
    for token in (ana, beto):
        await confirmar(cliente, token)
    agregado_beto = (await agregar(cliente, beto, platillo.id)).json()
    await agregar(cliente, ana, platillo.id)
    assert (await confirmar(cliente, ana)).json()["estado"] == "confirmada"  # espera a Beto
    quitado = await cliente.delete(
        f"{P}/orden/items/{agregado_beto['items'][0]['id']}", headers=con_token(beto)
    )
    assert quitado.status_code == 200
    assert (quitado.json()["estado"], quitado.json()["items"]) == ("armando", [])
    sesion_id = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["id"]
    comandas = await comandas_de(sesion, sesion_id)
    assert [c.secuencia for c in comandas] == [1, 2]
    ordenes = (
        await sesion.scalars(
            select(ComandaOrden.orden_id).where(ComandaOrden.comanda_id == comandas[1].id)
        )
    ).all()
    assert UUID(agregado_beto["id"]) not in ordenes and len(ordenes) == 1
    mia = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()
    assert mia["mi_orden"] is None  # la de Ana ya salió
