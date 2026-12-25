"""T-3.4: comandas y llamadas del personal (US-13, US-14): listarlas, atender, servir y atender
una llamada creada con `fabricas.crear_llamada`.
"""

from __future__ import annotations

import asyncio
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import Comanda, LlamadaMesero, Mesa, Platillo, Restaurante
from app.services import comanda as servicio
from app.services import entrada
from app.services import sesion as servicio_sesion
from tests import fabricas
from tests.ciclo_pruebas import mesa_con_ronda
from tests.comanda_pruebas import mesa_confirmada
from tests.conftest import Fabrica
from tests.orden_pruebas import comensal
from tests.personal_pruebas import alguien_espera_un_candado, cabecera_de

OP = "/api/v1/op"


async def _comanda(sesion: AsyncSession, sesion_id: UUID) -> Comanda:
    fila = await sesion.scalar(
        select(Comanda)
        .where(Comanda.sesion_id == sesion_id)
        .order_by(Comanda.secuencia.desc())
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


@pytest.mark.ac("AC-13.1")
async def test_las_comandas_abiertas_por_antiguedad_con_items_por_comensal(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    siete = await fabrica_mesa(restaurante, numero=7)
    tres = await fabrica_mesa(restaurante, numero=3)
    primera = await mesa_con_ronda(sesion, siete, platillo.id, cuantos=2, servir=False)
    segunda = await mesa_con_ronda(sesion, tres, platillo.id, cuantos=1, servir=False)
    respuesta = await cliente.get(f"{OP}/comandas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    comandas = respuesta.json()["comandas"]
    assert [c["mesa_numero"] for c in comandas] == [7, 3]  # la más antigua primero
    assert [c["sesion_id"] for c in comandas] == [
        str(primera.sesion_id),
        str(segunda.sesion_id),
    ]
    siete_c = comandas[0]
    assert siete_c["estado"] == "abierta" and siete_c["creada_en"]
    assert siete_c["num_comensales"] == 2
    assert siete_c["total_estimado"] == float(platillo.precio * 2)
    assert len(siete_c["por_comensal"]) == 2
    for por in siete_c["por_comensal"]:
        assert [(i["nombre"], i["cantidad"], i["estado"]) for i in por["items"]] == [
            (platillo.nombre, 1, "vigente")
        ]
    assert respuesta.json()["llamadas"] == []


@pytest.mark.ac("AC-13.3")
async def test_atender_con_un_toque_registra_quien_y_cuando(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    ernesto = await fabrica_personal(restaurante, nombre="Ernesto")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    respuesta = await cliente.post(
        f"{OP}/comandas/{comanda.id}/atender", headers=await cabecera_de(sesion, marisol)
    )
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    assert (cuerpo["estado"], cuerpo["atendida_por"]) == ("atendida", "Marisol")
    assert cuerpo["atendida_en"] is not None
    fila = await _comanda(sesion, ronda.sesion_id)
    assert fila.atendida_por_personal_id == marisol.id and fila.atendida_en is not None
    # Un segundo toque (u otro mesero a la vez) responde lo que hay, sin cambiar el autor.
    otra = await cliente.post(
        f"{OP}/comandas/{comanda.id}/atender", headers=await cabecera_de(sesion, ernesto)
    )
    assert otra.status_code == 200
    assert otra.json()["atendida_por"] == "Marisol"
    assert otra.json()["atendida_en"] == cuerpo["atendida_en"]
    # Ya no está entre las abiertas, sí entre las atendidas.
    abiertas = await cliente.get(
        f"{OP}/comandas?estado=abierta", headers=await cabecera_de(sesion, marisol)
    )
    assert abiertas.json()["comandas"] == []
    pendientes = await cliente.get(f"{OP}/comandas", headers=await cabecera_de(sesion, marisol))
    assert [c["estado"] for c in pendientes.json()["comandas"]] == ["atendida"]


@pytest.mark.ac("AC-13.3")
async def test_servir_deja_la_comanda_terminal_y_la_mesa_libre_de_pendientes(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    cabecera = await cabecera_de(sesion, persona)
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    # Servir una abierta: queda atendida y servida por quien sirve, a la misma hora.
    respuesta = await cliente.post(f"{OP}/comandas/{comanda.id}/servir", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    assert cuerpo["estado"] == "servida" and cuerpo["atendida_por"] == "Marisol"
    assert cuerpo["servida_en"] == cuerpo["atendida_en"]
    otra_vez = await cliente.post(f"{OP}/comandas/{comanda.id}/servir", headers=cabecera)
    assert otra_vez.status_code == 200 and otra_vez.json() == cuerpo
    # Atender una servida no la regresa.
    atender = await cliente.post(f"{OP}/comandas/{comanda.id}/atender", headers=cabecera)
    assert atender.json()["estado"] == "servida"
    servidas = await cliente.get(f"{OP}/comandas?estado=servida", headers=cabecera)
    assert [c["id"] for c in servidas.json()["comandas"]] == [str(comanda.id)]
    assert (await cliente.get(f"{OP}/comandas", headers=cabecera)).json()["comandas"] == []


@pytest.mark.ac("AC-13.3")
async def test_atender_y_luego_servir_respeta_el_orden_de_las_horas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    await cliente.post(f"{OP}/comandas/{comanda.id}/atender", headers=cabecera)
    servida = (await cliente.post(f"{OP}/comandas/{comanda.id}/servir", headers=cabecera)).json()
    assert servida["servida_en"] > servida["atendida_en"]


async def test_una_comanda_cancelada_es_409(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    await sesion.execute(
        text("UPDATE comanda SET estado = 'cancelada' WHERE id = :c"), {"c": comanda.id}
    )
    await sesion.commit()
    for accion in ("atender", "servir"):
        respuesta = await cliente.post(f"{OP}/comandas/{comanda.id}/{accion}", headers=cabecera)
        assert respuesta.status_code == 409, respuesta.text
        assert respuesta.json()["error"]["codigo"] == "COMANDA_CANCELADA"


@pytest.mark.ac("AC-13.3")
async def test_una_comanda_de_una_mesa_ya_cerrada_se_puede_servir(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """Regla dura 8: la comanda sigue hasta su estado terminal aunque la mesa se cierre. Deja de
    listarse entre las pendientes (T-4.78) y por id se sirve como siempre."""
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": ronda.sesion_id},
    )
    await sesion.commit()
    pendientes = await cliente.get(f"{OP}/comandas", headers=cabecera)
    assert pendientes.json()["comandas"] == []
    respuesta = await cliente.post(f"{OP}/comandas/{comanda.id}/servir", headers=cabecera)
    assert respuesta.status_code == 200 and respuesta.json()["estado"] == "servida"
    servidas = await cliente.get(f"{OP}/comandas?estado=servida", headers=cabecera)
    assert [c["id"] for c in servidas.json()["comandas"]] == [str(comanda.id)]


@pytest.mark.ac("AC-13.3")
async def test_atender_invalida_la_memoria_de_la_mesa(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    antes = await servicio_sesion.estado(sesion, ronda.comensales[0])
    await cliente.post(f"{OP}/comandas/{comanda.id}/atender", headers=cabecera)
    despues = await servicio_sesion.estado(sesion, ronda.comensales[0])
    assert [c["estado"] for c in antes.contenido["comandas"]] == ["abierta"]
    assert [c["estado"] for c in despues.contenido["comandas"]] == ["atendida"]


# ---------------------------------------------------------------------------
# Llamadas (US-14)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-14.1")
async def test_una_llamada_sale_aparte_con_mesa_y_hora_y_se_atiende(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    cabecera = await cabecera_de(sesion, persona)
    mesa = await fabrica_mesa(restaurante, numero=9)
    invitado = await comensal(sesion, mesa)
    llamada = await fabricas.crear_llamada(sesion, invitado.sesion_id)
    lista = await cliente.get(f"{OP}/comandas", headers=cabecera)
    assert lista.json()["comandas"] == []
    llamadas = lista.json()["llamadas"]
    assert [(ll["id"], ll["mesa_numero"], ll["motivo"]) for ll in llamadas] == [
        (str(llamada.id), 9, "atencion")
    ]
    assert llamadas[0]["creada_en"] and llamadas[0]["atendida_en"] is None
    respuesta = await cliente.post(f"{OP}/llamadas/{llamada.id}/atender", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["atendida_en"] is not None
    fila = await sesion.get(LlamadaMesero, llamada.id, populate_existing=True)
    assert fila is not None and fila.atendida_por_personal_id == persona.id
    de_nuevo = await cliente.post(f"{OP}/llamadas/{llamada.id}/atender", headers=cabecera)
    assert de_nuevo.json() == respuesta.json()
    assert (await cliente.get(f"{OP}/comandas", headers=cabecera)).json()["llamadas"] == []


@pytest.mark.ac("AC-14.1")
async def test_la_llamada_de_una_mesa_cerrada_no_se_lista(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    invitado = await comensal(sesion, mesa)
    await fabricas.crear_llamada(sesion, invitado.sesion_id)
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": invitado.sesion_id},
    )
    await sesion.commit()
    assert (await cliente.get(f"{OP}/comandas", headers=cabecera)).json()["llamadas"] == []


@pytest.mark.ac("AC-13.1")
async def test_el_etag_de_las_comandas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    primera = await cliente.get(f"{OP}/comandas", headers=cabecera)
    etag = primera.headers["etag"]
    igual = await cliente.get(f"{OP}/comandas", headers={**cabecera, "If-None-Match": etag})
    assert igual.status_code == 304
    await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    nueva = await cliente.get(f"{OP}/comandas", headers={**cabecera, "If-None-Match": etag})
    assert nueva.status_code == 200 and len(nueva.json()["comandas"]) == 1


# ---------------------------------------------------------------------------
# Candados: la sesión antes que la comanda (nota de la revisión de T-3.10)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-13.3")
async def test_atender_espera_el_candado_de_la_sesion(motor_pruebas: AsyncEngine) -> None:
    """Con `salir` (o el ciclo) dentro de la sesión `FOR UPDATE`, atender espera: un comensal
    no sale con un cargo que se valida a la vez (protocolo de `app.services.orden`)."""
    async with mesa_confirmada(motor_pruebas) as real:
        invitado = await real.comensal()
        await real.agregar(invitado)
        await real.confirmar(invitado)
        async with real.fabrica() as s:
            persona = await fabricas.crear_personal(
                s, await s.get(Restaurante, real.restaurante_id)
            )
            comanda_id = await s.scalar(
                select(Comanda.id).where(Comanda.sesion_id == invitado.sesion_id)
            )
        assert comanda_id is not None
        async with real.fabrica() as candado:
            await candado.execute(
                text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"),
                {"s": invitado.sesion_id},
            )

            async def atender() -> str:
                async with real.fabrica() as s:
                    hecho = await servicio.atender(s, real.restaurante_id, comanda_id, persona.id)
                    return hecho.estado

            tarea = asyncio.create_task(atender())
            await alguien_espera_un_candado()
            assert not tarea.done(), "atender no esperó el candado de la sesión"
            await candado.rollback()
        assert await asyncio.wait_for(tarea, 5) == "atendida"
        # Ya validado, el comensal no sale sin pagar (AC-34.4).
        async with real.fabrica() as s:
            with pytest.raises(Exception) as error:
                await entrada.salir(s, invitado)
            assert getattr(error.value, "codigo", "") == "CARGOS_SIN_PAGAR"
