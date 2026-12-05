"""T-3.2: rutas de los ítems de mi orden (`POST/PATCH/DELETE /p/orden/items`, AC-10.1, AC-10.2).

El servicio lo prueba T-3.1 (`tests/unit/test_servicio_orden.py`); aquí la ruta: cookie, esquema
de entrada (el precio del cliente no entra), respuesta `MiOrden` y errores con la envoltura.
"""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, Platillo
from tests.comanda_pruebas import agregar, codigo, comensales
from tests.invitado_pruebas import P, con_token

UUID_X = "00000000-0000-4000-8000-0000000000aa"


@pytest.mark.ac("AC-10.1")
async def test_agregar_responde_mi_orden_con_el_precio_de_la_base(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    respuesta = await agregar(cliente, token, platillo.id, 2, notas="  Sin cebolla ")
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    cuerpo = respuesta.json()
    assert cuerpo["estado"] == "armando"
    assert cuerpo["subtotal"] == 200.0
    (item,) = cuerpo["items"]
    assert item["platillo_id"] == str(platillo.id)
    assert (item["cantidad"], item["notas"], item["precio_unitario"]) == (2, "Sin cebolla", 100.0)
    assert item["nombre"] == platillo.nombre
    assert cuerpo["cambios_de_precio"] is None


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("campo", ["precio_unitario", "precio", "precio_centavos", "subtotal"])
async def test_un_precio_en_el_cuerpo_es_422(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo, campo: str
) -> None:
    """Regla dura 4: el esquema no tiene precio y un campo de más es 422, nunca se usa."""
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    respuesta = await agregar(cliente, token, platillo.id, **{campo: 1})
    assert respuesta.status_code == 422


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("notas", ["con\x00nul", "x" * 141])
async def test_una_nota_con_nul_o_de_141_es_422(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo, notas: str
) -> None:
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    respuesta = await agregar(cliente, token, platillo.id, notas=notas)
    assert respuesta.status_code == 422
    assert respuesta.json()["error"]["codigo"] == "PAYLOAD_INVALIDO"


@pytest.mark.ac("AC-10.2")
async def test_cambiar_y_quitar_recalculan_el_subtotal(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    item_id = (await agregar(cliente, token, platillo.id, notas="Tibio")).json()["items"][0]["id"]
    otro = await agregar(cliente, token, platillo.id)
    assert otro.json()["subtotal"] == 200.0

    cambiado = await cliente.patch(
        f"{P}/orden/items/{item_id}", json={"cantidad": 3}, headers=con_token(token)
    )
    assert cambiado.status_code == 200, cambiado.text
    assert cambiado.json()["subtotal"] == 400.0
    nota = next(i for i in cambiado.json()["items"] if i["id"] == item_id)["notas"]
    assert nota == "Tibio"  # sin la llave `notas`, la nota no cambia

    sin_nota = await cliente.patch(
        f"{P}/orden/items/{item_id}", json={"notas": None}, headers=con_token(token)
    )
    assert next(i for i in sin_nota.json()["items"] if i["id"] == item_id)["notas"] is None

    quitado = await cliente.delete(f"{P}/orden/items/{item_id}", headers=con_token(token))
    assert quitado.status_code == 200, quitado.text
    assert quitado.json()["subtotal"] == 100.0
    assert [i["id"] for i in quitado.json()["items"]] != [item_id]


@pytest.mark.ac("AC-10.1")
async def test_sin_cookie_es_401_y_un_item_ajeno_404(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await agregar(cliente, "", platillo.id)).status_code == 401
    item_id = (await agregar(cliente, ana, platillo.id)).json()["items"][0]["id"]
    for ruta, metodo in (
        (f"{P}/orden/items/{item_id}", "patch"),
        (f"{P}/orden/items/{item_id}", "delete"),
    ):
        ajeno = await cliente.request(
            metodo,
            ruta,
            json={"cantidad": 2} if metodo == "patch" else None,
            headers=con_token(beto),
        )
        assert codigo(ajeno) == (404, "RECURSO_NO_ENCONTRADO")
    assert codigo(await agregar(cliente, ana, UUID(UUID_X))) == (404, "RECURSO_NO_ENCONTRADO")


@pytest.mark.ac("AC-10.1")
async def test_platillo_agotado_es_409(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    platillo.disponible = False
    await sesion.commit()
    assert codigo(await agregar(cliente, token, platillo.id)) == (409, "PLATILLO_NO_DISPONIBLE")


@pytest.mark.ac("AC-10.2")
async def test_la_orden_que_se_arma_sale_en_mi_orden_de_get_sesion(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    respuesta = await agregar(cliente, token, platillo.id, 2)
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(token))).json()
    assert estado["mi_orden"]["id"] == respuesta.json()["id"]
    assert estado["mi_orden"]["subtotal"] == float(Decimal("200.00"))
    assert estado["mi_orden"]["items"] == respuesta.json()["items"]
