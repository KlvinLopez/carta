"""T-3.23: «No voy a pedir» en la primera ronda (`POST /p/orden/no-voy-a-pedir`; AC-11.5 y la
enmienda de AC-11.2, decisión de Calvin del 6 de diciembre).

Se guarda como una orden **confirmada vacía**: cuenta como lista en «N de M listos» y para la
ronda 1, `deshacer` la revierte como a una confirmación, no entra en la comanda (pasa a
`enviada` sin fila en `comanda_orden`) y, si nadie pidió nada, no sale ninguna comanda. Con dos
conexiones reales, «No voy a pedir» y la última confirmación a la vez dejan una sola comanda.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import Comanda, ComandaOrden, Mesa, OrdenPersonal, Platillo
from app.services import comanda as servicio_comanda
from app.services import orden
from tests.comanda_pruebas import (
    MesaReal,
    agregar,
    codigo,
    comandas_de,
    comensales,
    confirmar,
    deshacer,
    mesa_confirmada,
    no_voy_a_pedir,
    pedir_y_confirmar,
)
from tests.invitado_pruebas import P, con_token


async def _estado(cliente: AsyncClient, token: str) -> dict[str, object]:
    respuesta = await cliente.get(f"{P}/sesion", headers=con_token(token))
    assert respuesta.status_code == 200, respuesta.text
    return dict(respuesta.json())


def _yo(estado: dict[str, object]) -> dict[str, object]:
    miembros = estado["miembros"]
    assert isinstance(miembros, list)
    return dict(next(m for m in miembros if m["id"] == estado["yo"]))


@pytest.mark.ac("AC-11.5")
async def test_ana_y_beto_piden_y_carla_no_la_comanda_sale_con_dos_ordenes(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto, carla = await comensales(cliente, mesa.codigo_publico, 3)
    respuesta = await no_voy_a_pedir(cliente, carla)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    cuerpo = respuesta.json()
    assert (cuerpo["estado"], cuerpo["items"], cuerpo["subtotal"]) == ("confirmada", [], 0.0)

    # Carla cuenta como lista, sin ítems: «1 de 3 listos».
    estado = await _estado(cliente, carla)
    assert (estado["listos"], estado["total_miembros"]) == (1, 3)
    assert (_yo(estado)["estado"], _yo(estado)["items"]) == ("listo", [])
    assert estado["comandas"] == []

    await pedir_y_confirmar(cliente, ana, platillo.id)
    estado = await _estado(cliente, ana)
    assert (estado["listos"], estado["total_miembros"]) == (2, 3)
    ultima = await pedir_y_confirmar(cliente, beto, platillo.id)
    assert ultima.json()["estado"] == "enviada"  # Beto completó la ronda: «3 de 3 listos»

    (comanda,) = await comandas_de(sesion, estado["id"])  # type: ignore[arg-type]
    assert (comanda.secuencia, comanda.num_comensales) == (1, 2)
    en_la_comanda = (
        await sesion.scalars(
            select(OrdenPersonal.miembro_id)
            .join(ComandaOrden, ComandaOrden.orden_id == OrdenPersonal.id)
            .where(ComandaOrden.comanda_id == comanda.id)
        )
    ).all()
    assert len(en_la_comanda) == 2
    # La orden vacía de Carla terminó su ronda sin entrar en la comanda.
    vacia = await sesion.get(OrdenPersonal, UUID(cuerpo["id"]), populate_existing=True)
    assert vacia is not None
    assert (vacia.estado, vacia.bloqueada, vacia.miembro_id) == ("enviada", True, vacia.miembro_id)
    assert vacia.miembro_id not in en_la_comanda
    # Tras la comanda Carla puede pedir en la ronda 2, como cualquiera.
    assert (await agregar(cliente, carla, platillo.id)).status_code == 201


@pytest.mark.ac("AC-11.5")
async def test_cuando_carla_dice_que_no_la_ronda_se_completa_con_ella(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """La comanda la completa «No voy a pedir» de la última: la respuesta dice `enviada`."""
    ana, beto, carla = await comensales(cliente, mesa.codigo_publico, 3)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    await pedir_y_confirmar(cliente, beto, platillo.id)
    estado = await _estado(cliente, carla)
    assert (estado["listos"], estado["comandas"]) == (2, [])
    respuesta = await no_voy_a_pedir(cliente, carla)
    assert respuesta.status_code == 200, respuesta.text
    assert (respuesta.json()["estado"], respuesta.json()["items"]) == ("enviada", [])
    (comanda,) = await comandas_de(sesion, estado["id"])  # type: ignore[arg-type]
    assert comanda.num_comensales == 2


@pytest.mark.ac("AC-11.3", "AC-11.5")
async def test_carla_deshace_y_agrega_un_platillo_la_ronda_la_espera(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, carla = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await no_voy_a_pedir(cliente, carla)).status_code == 200
    vuelta = await deshacer(cliente, carla)
    assert vuelta.status_code == 200, vuelta.text
    assert (vuelta.json()["estado"], vuelta.json()["items"]) == ("armando", [])
    estado = await _estado(cliente, carla)
    assert (estado["listos"], _yo(estado)["estado"]) == (0, "armando")

    assert (await agregar(cliente, carla, platillo.id)).status_code == 201
    # Ana confirma: Carla tiene un platillo sin confirmar, la ronda la espera.
    assert (await pedir_y_confirmar(cliente, ana, platillo.id)).json()["estado"] == "confirmada"
    assert await comandas_de(sesion, estado["id"]) == []  # type: ignore[arg-type]
    # Con platillos ya no puede decir que no va a pedir.
    assert codigo(await no_voy_a_pedir(cliente, carla)) == (409, "ORDEN_CON_PLATILLOS")
    assert (await confirmar(cliente, carla)).json()["estado"] == "enviada"
    (comanda,) = await comandas_de(sesion, estado["id"])  # type: ignore[arg-type]
    assert comanda.num_comensales == 2


@pytest.mark.ac("AC-11.5")
async def test_con_la_ronda_1_enviada_no_voy_a_pedir_es_409(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    await pedir_y_confirmar(cliente, beto, platillo.id)
    for token in (ana, beto):
        assert codigo(await no_voy_a_pedir(cliente, token)) == (409, "RONDA_YA_ENVIADA")
    # También quien llega tarde, sin orden: la ronda 2 no espera a nadie que no pida.
    (tarde,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert codigo(await no_voy_a_pedir(cliente, tarde)) == (409, "RONDA_YA_ENVIADA")
    estado = await _estado(cliente, ana)
    assert len(await comandas_de(sesion, estado["id"])) == 1  # type: ignore[arg-type]


@pytest.mark.ac("AC-11.5")
async def test_si_los_tres_dicen_que_no_no_hay_comanda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    tokens = await comensales(cliente, mesa.codigo_publico, 3)
    for token in tokens:
        respuesta = await no_voy_a_pedir(cliente, token)
        assert respuesta.status_code == 200, respuesta.text
        assert respuesta.json()["estado"] == "confirmada"
    estado = await _estado(cliente, tokens[0])
    assert (estado["listos"], estado["total_miembros"], estado["comandas"]) == (3, 3, [])
    assert estado["estado"] == "activa"
    assert (
        await sesion.scalar(
            select(func.count())
            .select_from(Comanda)
            .where(Comanda.sesion_id == UUID(str(estado["id"])))
        )
        == 0
    )
    # Repetirlo no cambia nada.
    otra = await no_voy_a_pedir(cliente, tokens[0])
    assert (otra.status_code, otra.json()["estado"]) == (200, "confirmada")


@pytest.mark.ac("AC-11.2")
async def test_confirmar_una_orden_vacia_sigue_siendo_409(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """La enmienda de AC-11.2: la orden vacía no se confirma; para eso está «No voy a pedir»."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert codigo(await confirmar(cliente, ana)) == (409, "ORDEN_VACIA")
    agregado = await agregar(cliente, ana, platillo.id)
    item_id = agregado.json()["items"][0]["id"]
    await cliente.delete(f"{P}/orden/items/{item_id}", headers=con_token(ana))
    assert codigo(await confirmar(cliente, ana)) == (409, "ORDEN_VACIA")
    # Con la orden vaciada, «No voy a pedir» sí vale.
    assert (await no_voy_a_pedir(cliente, ana)).json()["estado"] == "confirmada"


@pytest.mark.ac("AC-11.5")
async def test_con_platillos_confirmados_tampoco_vale(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    assert codigo(await no_voy_a_pedir(cliente, ana)) == (409, "ORDEN_CON_PLATILLOS")


@pytest.mark.ac("AC-11.4", "AC-11.5")
async def test_no_voy_a_pedir_cambia_el_etag_de_los_demas_y_el_piso(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """El «listo» de Carla llega a Ana (cambia su ETag) y al piso del personal: los `listos` de
    `MesaOp` y la versión de la línea `/op/eventos` (la huella de la foto)."""
    restaurante_id, mesa_id = mesa.restaurante_id, mesa.id
    ana, carla = await comensales(cliente, mesa.codigo_publico, 2)
    antes = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    piso_antes = await servicio_comanda.leer_foto(sesion, restaurante_id)
    assert (await no_voy_a_pedir(cliente, carla)).status_code == 200
    despues = await cliente.get(
        f"{P}/sesion", headers={**con_token(ana), "If-None-Match": antes.headers["etag"]}
    )
    assert despues.status_code == 200
    assert despues.json()["listos"] == 1
    piso = await servicio_comanda.leer_foto(sesion, restaurante_id)
    assert piso.huella != piso_antes.huella
    (de_la_mesa,) = [m for m in piso.contenido["mesas"] if m["id"] == str(mesa_id)]
    assert (de_la_mesa["listos"], de_la_mesa["comensales"]) == (1, 2)


@pytest.mark.ac("AC-11.5")
async def test_la_clave_de_idempotencia_recupera_la_respuesta_tras_la_comanda(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """Carla completa la ronda y pierde la respuesta: con la misma clave la recupera (sin la
    clave, ya sería 409 `RONDA_YA_ENVIADA`)."""
    ana, carla = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    primera = await no_voy_a_pedir(cliente, carla, clave="intento-1")
    assert primera.json()["estado"] == "enviada"
    otra = await no_voy_a_pedir(cliente, carla, clave="intento-1")
    assert (otra.status_code, otra.headers.get("idempotent-replay")) == (200, "true")
    assert otra.json() == primera.json()
    assert codigo(await no_voy_a_pedir(cliente, carla)) == (409, "RONDA_YA_ENVIADA")


# ---------------------------------------------------------------------------
# Dos conexiones reales
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


@pytest.mark.ac("AC-11.5")
async def test_no_voy_a_pedir_y_la_ultima_confirmacion_a_la_vez_dejan_una_comanda(
    mesa_real: MesaReal,
) -> None:
    """Ana ya confirmó; Beto confirma y Carla dice que no a la vez, cada uno en su conexión. Los
    dos toman el `FOR UPDATE` de la sesión: sale una sola comanda, con `secuencia` 1 y las dos
    órdenes con platillos."""
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    carla = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.confirmar(ana)
    await mesa_real.agregar(beto)
    resultados = await asyncio.gather(
        mesa_real.confirmar(beto), mesa_real.no_voy_a_pedir(carla), return_exceptions=True
    )
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    confirmaciones = [r for r in resultados if isinstance(r, orden.Confirmacion)]
    assert sum(c.comanda_id is not None for c in confirmaciones) == 1
    async with mesa_real.fabrica() as s:
        comandas = (
            await s.execute(
                select(Comanda.secuencia, Comanda.num_comensales).where(
                    Comanda.sesion_id == ana.sesion_id
                )
            )
        ).all()
    assert [tuple(c) for c in comandas] == [(1, 2)]
