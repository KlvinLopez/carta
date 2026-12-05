"""T-3.2: confirmar y deshacer mi orden (`POST /p/orden/confirmar`, `/p/orden/deshacer`; US-11).

AC-11.1 confirmar congela y marca `listo`; AC-11.2 orden vacía → 409; AC-11.3 deshacer mientras
no haya comanda; AC-11.4 el «listo» llega a los demás en su `GET /p/sesion` (cambia su ETag);
AC-10.4 el precio que cambió se advierte. INV-3: con la orden confirmada, la base rechaza tocar
sus ítems (`IntegrityError` del trigger `tr_item_orden_inmutable`).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CategoriaMenu, Mesa, OrdenPersonal, Platillo, Restaurante
from app.services import sesion as servicio_sesion
from tests.comanda_pruebas import agregar, codigo, comandas_de, comensales, confirmar, deshacer
from tests.invitado_pruebas import P, con_token


async def _orden(sesion: AsyncSession, orden_id: str) -> OrdenPersonal:
    orden = await sesion.get(OrdenPersonal, UUID(orden_id), populate_existing=True)
    assert orden is not None
    return orden


@pytest.mark.ac("AC-11.1")
async def test_confirmar_congela_la_orden_y_marca_al_miembro_listo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id, 2)
    respuesta = await confirmar(cliente, ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    assert "idempotent-replay" not in respuesta.headers
    cuerpo = respuesta.json()
    assert cuerpo["estado"] == "confirmada"  # Beto no ha confirmado: no hay comanda
    assert cuerpo["subtotal"] == 200.0
    assert cuerpo["cambios_de_precio"] == []
    orden = await _orden(sesion, cuerpo["id"])
    assert (orden.estado, orden.bloqueada) == ("confirmada", True)
    assert orden.confirmada_en is not None

    estado = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()
    assert estado["listos"] == 1
    yo = next(m for m in estado["miembros"] if m["id"] == estado["yo"])
    assert yo["estado"] == "listo"
    assert estado["mi_orden"]["estado"] == "confirmada"
    assert estado["comandas"] == []
    # Confirmar otra vez no cambia nada (200, la misma orden).
    otra = await confirmar(cliente, ana)
    assert otra.status_code == 200
    assert otra.json()["id"] == cuerpo["id"]
    assert await comandas_de(sesion, orden.sesion_id) == []
    assert beto  # sigue armando


@pytest.mark.ac("AC-11.1")
async def test_con_la_orden_confirmada_la_base_rechaza_tocar_sus_items(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    item_id = (await agregar(cliente, ana, platillo.id)).json()["items"][0]["id"]
    assert (await confirmar(cliente, ana)).status_code == 200
    with pytest.raises(IntegrityError):
        async with sesion.begin_nested():
            await sesion.execute(
                text("UPDATE item_orden SET cantidad = 5 WHERE id = :i"), {"i": item_id}
            )
    # Y la ruta lo dice antes que el trigger: 403 `ORDEN_BLOQUEADA`.
    cambio = await cliente.patch(
        f"{P}/orden/items/{item_id}", json={"cantidad": 5}, headers=con_token(ana)
    )
    assert codigo(cambio) == (403, "ORDEN_BLOQUEADA")


@pytest.mark.ac("AC-11.2")
async def test_orden_vacia_o_inexistente_no_se_confirma(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert codigo(await confirmar(cliente, ana)) == (409, "ORDEN_VACIA")
    item_id = (await agregar(cliente, ana, platillo.id)).json()["items"][0]["id"]
    await cliente.delete(f"{P}/orden/items/{item_id}", headers=con_token(ana))
    vacia = await confirmar(cliente, ana)
    assert codigo(vacia) == (409, "ORDEN_VACIA")
    assert "platillo" in vacia.json()["error"]["mensaje"]


@pytest.mark.ac("AC-11.3")
async def test_deshacer_vuelve_a_armar_mientras_no_hay_comanda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    assert codigo(await deshacer(cliente, ana)) == (409, "ORDEN_VACIA")
    await agregar(cliente, ana, platillo.id)
    orden_id = (await confirmar(cliente, ana)).json()["id"]
    deshecha = await deshacer(cliente, ana)
    assert deshecha.status_code == 200, deshecha.text
    assert deshecha.json()["estado"] == "armando"
    orden = await _orden(sesion, orden_id)
    assert (orden.estado, orden.bloqueada, orden.confirmada_en) == ("armando", False, None)
    # Ya se puede cambiar; deshacer otra vez no hace nada.
    assert (await agregar(cliente, ana, platillo.id)).status_code == 201
    assert (await deshacer(cliente, ana)).json()["estado"] == "armando"

    # Con la comanda enviada, ya no se deshace.
    await confirmar(cliente, ana)
    await agregar(cliente, beto, platillo.id)
    assert (await confirmar(cliente, beto)).json()["estado"] == "enviada"
    assert codigo(await deshacer(cliente, ana)) == (409, "SESION_YA_ENVIADA")
    assert codigo(await deshacer(cliente, beto)) == (409, "SESION_YA_ENVIADA")


@pytest.mark.ac("AC-11.4")
async def test_el_listo_llega_a_los_demas_y_cambia_su_etag(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id, notas="Sin sal")
    antes = await cliente.get(f"{P}/sesion", headers=con_token(beto))
    de_ana = next(m for m in antes.json()["miembros"] if m["id"] != antes.json()["yo"])
    assert (de_ana["estado"], de_ana["items"]) == (
        "armando",
        [
            {
                "platillo_id": str(platillo.id),
                "nombre": platillo.nombre,
                "cantidad": 1,
                "notas": "Sin sal",
            }
        ],
    )
    await confirmar(cliente, ana)
    despues = await cliente.get(
        f"{P}/sesion", headers={**con_token(beto), "If-None-Match": antes.headers["etag"]}
    )
    assert despues.status_code == 200  # el ETag de Beto cambió con el «listo» de Ana
    assert despues.json()["listos"] == 1
    de_ana = next(m for m in despues.json()["miembros"] if m["id"] != despues.json()["yo"])
    assert de_ana["estado"] == "listo"
    assert de_ana["items"] == [
        {
            "platillo_id": str(platillo.id),
            "nombre": platillo.nombre,
            "cantidad": 1,
            "notas": "Sin sal",
        }
    ]
    assert "mi_orden" in despues.json() and despues.json()["mi_orden"] is None


@pytest.mark.ac("AC-11.4")
async def test_mi_orden_es_de_cada_miembro_y_solo_cambia_su_etag(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """Nota de T-3.0: A nunca ve el `mi_orden` de B, y un cambio que sólo toca la orden de A
    (su precio, que no está en la foto compartida) cambia el ETag de A y no el de B."""
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id)
    await agregar(cliente, beto, platillo.id, 3)
    de_ana = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    de_beto = await cliente.get(f"{P}/sesion", headers=con_token(beto))
    assert de_ana.json()["mi_orden"]["subtotal"] == 100.0
    assert de_beto.json()["mi_orden"]["subtotal"] == 300.0
    assert de_ana.json()["mi_orden"]["id"] != de_beto.json()["mi_orden"]["id"]
    assert de_ana.json()["miembros"] == de_beto.json()["miembros"]

    # Mismo contenido compartido, otra `mi_orden`: sólo cambia el ETag de Ana.
    ana_id = UUID(de_ana.json()["yo"])
    foto = servicio_sesion.cache_estados.obtener(UUID(de_ana.json()["id"]))
    assert foto is not None
    json_ana, _ = foto.ordenes[ana_id]
    otra = {**json_ana, "subtotal": "1.00"}
    cambiada = type(foto)(
        **{**vars(foto), "ordenes": {**foto.ordenes, ana_id: (otra, "otra-huella")}}
    )
    beto_id = UUID(de_beto.json()["yo"])
    assert servicio_sesion.etag_del_miembro(cambiada, ana_id) != de_ana.headers["etag"]
    assert servicio_sesion.etag_del_miembro(cambiada, beto_id) == de_beto.headers["etag"]
    assert cambiada.cuerpo(beto_id)["mi_orden"] == foto.ordenes[beto_id][0]


@pytest.mark.ac("AC-10.4")
async def test_el_precio_que_cambio_se_advierte_y_se_congela_el_vigente(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    item_id = (await agregar(cliente, ana, platillo.id, 2)).json()["items"][0]["id"]
    platillo.precio = Decimal("120.50")
    await sesion.commit()
    respuesta = await confirmar(cliente, ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["cambios_de_precio"] == [
        {
            "item_id": item_id,
            "platillo_id": str(platillo.id),
            "nombre": platillo.nombre,
            "anterior": 100.0,
            "nuevo": 120.5,
        }
    ]
    assert respuesta.json()["subtotal"] == 241.0


@pytest.mark.ac("AC-11.2")
@pytest.mark.parametrize(
    "cambio",
    [
        "UPDATE platillo SET disponible = false WHERE id = :p",
        "UPDATE platillo SET activo = false WHERE id = :p",
        "UPDATE categoria_menu SET activa = false WHERE id = "
        "(SELECT categoria_id FROM platillo WHERE id = :p)",
    ],
)
async def test_un_platillo_que_salio_del_menu_no_se_confirma(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo, cambio: str
) -> None:
    """Nota 2 de la revisión de T-3.1: antes de congelar, cada platillo sigue en el menú."""
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    agregado = (await agregar(cliente, ana, pid)).json()
    item_id = agregado["items"][0]["id"]
    await sesion.execute(text(cambio), {"p": pid})
    await sesion.commit()
    respuesta = await confirmar(cliente, ana)
    assert codigo(respuesta) == (409, "PLATILLO_NO_DISPONIBLE")
    assert respuesta.json()["error"]["detalles"] == {"item_ids": [item_id]}
    assert (await _orden(sesion, agregado["id"])).estado == "armando"


@pytest.mark.ac("AC-11.1")
async def test_quien_ya_no_esta_en_la_mesa_recibe_403_y_con_cuenta_cerrada_409(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id)
    await agregar(cliente, beto, platillo.id)
    yo_ana = UUID((await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["yo"])
    yo_beto = UUID((await cliente.get(f"{P}/sesion", headers=con_token(beto))).json()["yo"])
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() WHERE id = :m"),
        {"m": yo_ana},
    )
    await sesion.execute(
        text(
            "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
            "WHERE id = :m"
        ),
        {"m": yo_beto},
    )
    await sesion.commit()
    assert codigo(await confirmar(cliente, ana)) == (403, "FUERA_DE_LA_MESA")
    assert codigo(await deshacer(cliente, ana)) == (403, "FUERA_DE_LA_MESA")
    assert codigo(await confirmar(cliente, beto)) == (409, "CUENTA_CERRADA")


@pytest.mark.ac("AC-11.4")
async def test_items_de_cada_miembro_solo_de_su_orden_viva(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    restaurante: Restaurante,
    categoria: CategoriaMenu,
    fabrica_platillo: Any,
) -> None:
    """Nota de la maestra (5 de diciembre): A arma con dos ítems, B confirmó y está `listo` con
    uno, C ya tiene una comanda enviada y ninguna orden viva. A ve los ítems de B con su
    `platillo_id` (AC-09.1: tocar abre el detalle); C sale con `items: null`."""
    flan = await fabrica_platillo(restaurante, categoria, nombre="Flan")
    pid, flan_id = platillo.id, flan.id
    a, b, c = await comensales(cliente, mesa.codigo_publico, 3)
    # Ronda 1 entre los tres (sale la comanda de C); en la ronda 2, C no pide nada.
    for token in (a, b, c):
        await agregar(cliente, token, pid)
        await confirmar(cliente, token)
    await agregar(cliente, a, pid)
    await agregar(cliente, a, flan_id, 2, notas="Con cajeta")
    await agregar(cliente, b, flan_id)
    assert (await confirmar(cliente, b)).json()["estado"] == "confirmada"  # espera a A

    estado = (await cliente.get(f"{P}/sesion", headers=con_token(a))).json()
    yo_a, yo_b, yo_c = [
        (await cliente.get(f"{P}/sesion", headers=con_token(t))).json()["yo"] for t in (a, b, c)
    ]
    por_id = {m["id"]: m for m in estado["miembros"]}
    assert por_id[yo_a]["estado"] == "armando"
    assert sorted((i["platillo_id"], i["cantidad"]) for i in por_id[yo_a]["items"]) == sorted(
        [(str(pid), 1), (str(flan_id), 2)]
    )
    assert por_id[yo_b] == {
        **por_id[yo_b],
        "estado": "listo",
        "items": [{"platillo_id": str(flan_id), "nombre": "Flan", "cantidad": 1, "notas": None}],
    }
    assert (por_id[yo_c]["estado"], por_id[yo_c]["items"]) == ("armando", None)
