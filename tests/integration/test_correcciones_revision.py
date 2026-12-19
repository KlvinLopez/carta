"""T-3.11 · adenda de la ronda de revisión: lo que una mutación rompía sin que ninguna prueba
lo notara (memoria de estados, ítem de otra sesión, estados límite, carreras reales, datos del
piso, el avance de la mesa, la huella de la cuenta, `aprobar` por HTTP y liberar con cargos).
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.db import async_session
from app.db.models import (
    Comanda,
    ItemOrden,
    MovimientoCargo,
    OrdenPersonal,
    RepartoCargo,
    Restaurante,
)
from app.services import ciclo, comanda, correcciones
from app.services import orden as orden_servicio
from app.services import sesion as servicio_sesion
from app.services.entrada import AutorPersonal
from tests import fabricas
from tests.avisos_pruebas import MesaConfirmada
from tests.comanda_pruebas import agregar
from tests.conftest import Fabrica
from tests.entrada_pruebas import pedir_entrar
from tests.invitado_pruebas import P, con_token, entrar
from tests.llave_pruebas import entrar_con_llave
from tests.op_mesa_pruebas import Ceiba, ceiba, codigo
from tests.orden_pruebas import poner_miembro
from tests.personal_pruebas import alguien_espera_un_candado

__all__ = ["ceiba"]


def _cuenta(detalle: dict[str, Any], miembro_id: str) -> dict[str, Any]:
    [m] = [m for m in detalle["miembros"] if m["id"] == miembro_id]
    return dict(m)


# ---------------------------------------------------------------------------
# B1 · cada corrección invalida la memoria de estados
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.1", "AC-31.3", "AC-31.5", "AC-31.7", "AC-31.8")
async def test_cada_correccion_invalida_la_memoria_de_estados(
    ceiba: Ceiba, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con la memoria llena (60 s, como con la escucha sana), el siguiente `GET /p/sesion` con
    `If-None-Match` tras cada corrección da 200 con un `ETag` nuevo, no 304."""
    monkeypatch.setattr(servicio_sesion.cache_estados, "vida", 60.0)
    ana, flota, pasa = await ceiba.comensales(3)
    await ceiba.ronda([ana, flota, pasa], cocina="servida")
    sobra = await ceiba.comensal()
    de_la_ronda_1 = {i.id for i in await ceiba.items_de(ana)}
    await ceiba.agrega(ana)
    assert (await ceiba.confirma(ana)).status_code == 200  # ronda 2, abierta
    [del_postre] = [i for i in await ceiba.items_de(ana) if i.id not in de_la_ronda_1]

    async def sin_304(accion: Callable[[], Awaitable[Any]]) -> None:
        antes = await ceiba.etag_comensal(ana, vaciar=False)  # la memoria queda llena
        respuesta = await accion()
        assert respuesta.status_code == 200, respuesta.text
        despues = await ceiba.cliente.get(
            f"{P}/sesion", headers={**con_token(ana), "If-None-Match": antes}
        )
        assert despues.status_code == 200
        assert despues.headers["etag"] != antes

    sesion_id = {"sesion_id": ceiba.sesion_id(ana)}
    await sin_304(lambda: ceiba.en_miembro("quitar", sobra))
    await sin_304(lambda: ceiba.en_miembro("flotante", flota))
    await sin_304(
        lambda: ceiba.en_miembro("pasar-cuenta", pasa, destino_miembro_id=ceiba.miembro(ana))
    )
    await sin_304(lambda: ceiba.accion(f"/items/{del_postre.id}/cancelar", sesion_id))
    await sin_304(lambda: ceiba.en_miembro("cuenta/cerrar", ana))


# ---------------------------------------------------------------------------
# B2 · un ítem de otra sesión
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.5", "AC-31.10")
async def test_cancelar_un_item_de_otra_sesion_es_404(ceiba: Ceiba, fabrica_mesa: Fabrica) -> None:
    ana = await ceiba.comensal()
    otra = await fabrica_mesa(ceiba.restaurante, numero=9)
    respuesta, luis = await entrar(ceiba.cliente, otra.codigo_publico)
    assert luis is not None, respuesta.text
    await ceiba.pide_y_confirma(luis)  # sale su comanda, abierta
    [item] = await ceiba.items_de(luis)
    respuesta = await ceiba.accion(
        f"/items/{item.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert codigo(respuesta) == (404, "ITEM_NO_ENCONTRADO")
    assert (await ceiba.items_de(luis))[0].estado == "vigente"


# ---------------------------------------------------------------------------
# B5 · estados límite de las correcciones
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.7")
async def test_pasar_la_cuenta_de_quien_ya_pago_es_409(ceiba: Ceiba, sesion: AsyncSession) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    await ceiba.en_miembro("cuenta/cerrar", ana)
    assert (await ceiba.en_miembro("pago/validar", ana)).status_code == 200
    respuesta = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert codigo(respuesta) == (409, "PAGO_YA_VALIDADO")
    movimientos = (await sesion.scalars(select(MovimientoCargo.id))).all()
    assert movimientos == []


@pytest.mark.ac("AC-31.1", "AC-31.8")
async def test_quitar_o_flotar_a_quien_cerro_su_cuenta_es_409(ceiba: Ceiba) -> None:
    ana, beto, carla = await ceiba.comensales(3)
    await ceiba.ronda([ana, beto], cocina="servida")  # Carla no pidió
    del carla
    carla = await ceiba.comensal()  # entra después: sin nada en la cocina
    cerrar = await ceiba.cliente.post(f"{P}/cuenta/cerrar", json={}, headers=con_token(carla))
    assert cerrar.status_code == 200, cerrar.text
    assert codigo(await ceiba.en_miembro("quitar", carla)) == (409, "CUENTA_CERRADA")
    await ceiba.en_miembro("cuenta/cerrar", ana)
    assert codigo(await ceiba.en_miembro("flotante", ana)) == (409, "CUENTA_CERRADA")
    estados = {m["id"]: m["cuenta"]["estado"] for m in (await ceiba.detalle())["miembros"]}
    assert estados[ceiba.miembro(carla)] == estados[ceiba.miembro(ana)] == "cuenta_cerrada"


@pytest.mark.ac("AC-31.7")
async def test_pasar_la_cuenta_a_un_desconectado_funciona(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    await poner_miembro(sesion, UUID(ceiba.miembro(beto)), "desconectado")
    respuesta = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert respuesta.status_code == 200, respuesta.text
    assert _cuenta(respuesta.json(), ceiba.miembro(beto))["cuenta"]["consumo_centavos"] == 20000


# ---------------------------------------------------------------------------
# C5 · pasar la cuenta suma partes y descarta lo no enviado del origen
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.7")
async def test_pasar_la_cuenta_suma_partes_y_descarta_lo_no_enviado(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    [del_plato] = await ceiba.items_de(ana)
    # Beto ya respondía por la mitad del platillo de Ana (un reparto que la v1 no crea).
    await sesion.execute(
        text("UPDATE reparto_cargo SET parte_pb = 5000 WHERE item_id = :i"), {"i": del_plato.id}
    )
    sesion.add(
        RepartoCargo(
            item_id=del_plato.id,
            sesion_id=UUID(ceiba.sesion_id(ana)),
            miembro_id=UUID(ceiba.miembro(beto)),
            parte_pb=5000,
            posicion=2,
        )
    )
    await sesion.commit()
    await ceiba.agrega(ana)  # sin confirmar: se descarta
    respuesta = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert respuesta.status_code == 200, respuesta.text
    filas = (
        await sesion.execute(
            select(RepartoCargo.miembro_id, RepartoCargo.parte_pb)
            .where(RepartoCargo.item_id == del_plato.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    assert [(str(m), p) for m, p in filas] == [(ceiba.miembro(beto), 10000)]
    assert [i.id for i in await ceiba.items_de(ana)] == [del_plato.id]  # el no enviado se fue
    assert _cuenta(respuesta.json(), ceiba.miembro(beto))["cuenta"]["consumo_centavos"] == 20000


# ---------------------------------------------------------------------------
# B6 · carreras con dos conexiones reales
# ---------------------------------------------------------------------------


async def _mesa_con_comanda(mesa: MesaConfirmada) -> tuple[Any, Any, UUID, UUID, UUID]:
    """Ana y Beto en la mesa; Ana con un platillo en una comanda abierta (Beto ya pidió en la
    ronda 1, servida). Regresa (ana, persona, item de Ana, comanda de Ana, restaurante)."""
    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        categoria = await fabricas.crear_categoria(s, restaurante)
        platillo = await fabricas.crear_platillo(s, restaurante, categoria)
        persona = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
        ana = (await entrar_con_llave(s, mesa.codigo)).invitado
        await s.commit()
        await orden_servicio.agregar(s, ana, platillo.id)
        await orden_servicio.confirmar(s, ana)
        fila = (
            await s.execute(
                select(ItemOrden.id, Comanda.id)
                .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
                .join(Comanda, Comanda.sesion_id == OrdenPersonal.sesion_id)
                .where(OrdenPersonal.miembro_id == ana.miembro_id)
            )
        ).one()
        return ana, persona, fila[0], fila[1], mesa.restaurante


async def _a_la_vez(
    sesion_id: UUID, *acciones: Callable[[AsyncSession], Awaitable[Any]]
) -> list[str]:
    """Con la sesión `FOR UPDATE` en otra conexión, lanza las acciones (cada una en su
    conexión), espera a que alguna espere el candado y lo suelta. Regresa «200» o el código."""
    async with async_session() as candado:
        await candado.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": sesion_id}
        )

        async def correr(accion: Callable[[AsyncSession], Awaitable[Any]]) -> str:
            async with async_session() as s:
                try:
                    await accion(s)
                except ErrorCarta as error:
                    return f"{error.http} {error.codigo}"
                return "200"

        tareas = [asyncio.create_task(correr(a)) for a in acciones]
        await alguien_espera_un_candado()
        await candado.commit()
        return list(await asyncio.gather(*tareas))


@pytest.mark.ac("AC-31.5")
async def test_cancelar_y_atender_la_comanda_a_la_vez(esquema_migrado: str) -> None:
    mesa = await MesaConfirmada.crear()
    try:
        ana, persona, item_id, comanda_id, rid = await _mesa_con_comanda(mesa)
        autor = AutorPersonal(personal_id=persona.id)
        resultados = await _a_la_vez(
            ana.sesion_id,
            lambda s: correcciones.cancelar_item(s, rid, ana.sesion_id, item_id, autor),
            lambda s: comanda.atender(s, rid, comanda_id, persona.id),
        )
        async with async_session() as s:
            estado_item = await s.scalar(select(ItemOrden.estado).where(ItemOrden.id == item_id))
            estado_comanda = await s.scalar(select(Comanda.estado).where(Comanda.id == comanda_id))
        final = (estado_item, str(getattr(estado_comanda, "value", estado_comanda)))
        # Una sola gana: o se canceló (y la ronda, que era sólo eso, quedó cancelada) o la
        # cocina la atendió y la cancelación llegó tarde. Nunca un ítem cancelado en una
        # comanda atendida.
        assert final in {("cancelado_personal", "cancelada"), ("vigente", "atendida")}
        if final[0] == "vigente":
            assert sorted(resultados) == ["200", "409 COCINA_YA_EMPEZO"]
        else:
            assert sorted(resultados) == ["200", "409 COMANDA_CANCELADA"]
    finally:
        await mesa.borrar()


@pytest.mark.ac("AC-31.2")
async def test_quitar_y_atender_a_la_vez(esquema_migrado: str) -> None:
    mesa = await MesaConfirmada.crear()
    try:
        ana, persona, _item, comanda_id, rid = await _mesa_con_comanda(mesa)
        autor = AutorPersonal(personal_id=persona.id)
        resultados = await _a_la_vez(
            ana.sesion_id,
            lambda s: correcciones.quitar(s, rid, ana.sesion_id, ana.miembro_id, autor),
            lambda s: comanda.atender(s, rid, comanda_id, persona.id),
        )
        assert "200" in resultados  # atender siempre se hace
        assert {r for r in resultados if r != "200"} <= {
            "409 CARGOS_POR_CANCELAR",
            "409 CARGOS_VALIDADOS",
        }
        async with async_session() as s:
            estado = await s.scalar(
                text("SELECT estado FROM miembro_sesion WHERE id = :m"), {"m": ana.miembro_id}
            )
        assert estado == "activo"  # nunca retirado con un platillo en la cocina
    finally:
        await mesa.borrar()


# ---------------------------------------------------------------------------
# B7 · los dos datos nuevos del piso
# ---------------------------------------------------------------------------


async def test_una_orden_vacia_no_cuenta_como_platillos_sin_confirmar(ceiba: Ceiba) -> None:
    """Decisión de Calvin del 13 de diciembre: quien sólo mira el menú no cuenta."""
    ana = await ceiba.comensal()
    agregado = await ceiba.agrega(ana)
    item_id = agregado.json()["items"][0]["id"]
    quitado = await ceiba.cliente.delete(f"{P}/orden/items/{item_id}", headers=con_token(ana))
    assert quitado.status_code == 200, quitado.text
    detalle = await ceiba.detalle()
    assert detalle["mesa"]["platillos_sin_confirmar"] is False
    assert _cuenta(detalle, ceiba.miembro(ana))["orden"] == "armando"


async def test_un_flotante_no_tiene_orden_en_el_piso(ceiba: Ceiba) -> None:
    ana, dani = await ceiba.comensales(2)
    await ceiba.ronda([ana, dani], cocina="servida")
    await ceiba.agrega(dani)
    assert (await ceiba.en_miembro("flotante", dani)).status_code == 200
    detalle = await ceiba.detalle()
    assert _cuenta(detalle, ceiba.miembro(dani))["orden"] is None
    assert detalle["mesa"]["platillos_sin_confirmar"] is False


async def test_un_desconectado_sigue_contando_en_el_piso(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    await ceiba.agrega(ana)
    await poner_miembro(sesion, UUID(ceiba.miembro(ana)), "desconectado")
    detalle = await ceiba.detalle()
    assert detalle["mesa"]["platillos_sin_confirmar"] is True
    assert _cuenta(detalle, ceiba.miembro(ana))["orden"] == "armando"


async def test_solo_el_estado_de_la_orden_mueve_la_version_del_piso(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    """C7: la clave `o` de la huella. Con Beto ya armando con platillos, que Ana pase de una
    orden vacía a una con platillos (escrito con SQL, sin mover la última acción) no cambia
    `listos` ni `platillos_sin_confirmar`, y aun así mueve la versión de `GET /op/mesas`."""
    ana, beto = await ceiba.comensales(2)
    agregado = await ceiba.agrega(ana)
    item_ana = agregado.json()["items"][0]["id"]
    await ceiba.cliente.delete(f"{P}/orden/items/{item_ana}", headers=con_token(ana))
    await ceiba.agrega(beto)
    antes = await comanda.leer_foto(sesion, ceiba.restaurante.id)
    [de_beto] = await ceiba.items_de(beto)
    orden_ana = await sesion.scalar(
        select(OrdenPersonal.id).where(OrdenPersonal.miembro_id == UUID(ceiba.miembro(ana)))
    )
    await sesion.execute(
        text(
            "INSERT INTO item_orden (orden_id, platillo_id, cantidad, precio_unitario, subtotal) "
            "SELECT :o, platillo_id, 1, precio_unitario, subtotal FROM item_orden WHERE id = :i"
        ),
        {"o": orden_ana, "i": de_beto.id},
    )
    await sesion.commit()
    despues = await comanda.leer_foto(sesion, ceiba.restaurante.id)
    assert despues.contenido == antes.contenido  # mesas iguales: `listos` y la marca
    assert despues.huella != antes.huella


# ---------------------------------------------------------------------------
# B8 · después de corregir: el avance de la mesa y la última actividad
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.4", "AC-31.1")
async def test_quitar_al_ultimo_sin_cerrar_deja_la_mesa_en_cuenta_cerrada(ceiba: Ceiba) -> None:
    ana, beto = await ceiba.comensales(2)
    cerrar = await ceiba.cliente.post(f"{P}/cuenta/cerrar", json={}, headers=con_token(ana))
    assert cerrar.status_code == 200, cerrar.text
    respuesta = await ceiba.en_miembro("quitar", beto)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["estado"] == "cuenta_cerrada"


@pytest.mark.ac("AC-31.1")
async def test_corregir_la_mesa_mueve_la_ultima_actividad(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto = await ceiba.comensales(2)
    await sesion.execute(
        text(
            "UPDATE sesion_grupal SET ultima_actividad_en = now() - interval '45 minutes', "
            "ultima_accion_en = now() - interval '45 minutes' WHERE id = :s"
        ),
        {"s": ceiba.sesion_id(ana)},
    )
    await sesion.commit()
    antes = (await ceiba.detalle())["mesa"]["ultima_accion_en"]
    respuesta = await ceiba.en_miembro("quitar", beto)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["ultima_accion_en"] > antes


# ---------------------------------------------------------------------------
# C4 · cada dato de la cuenta cambia sólo el ETag de su dueño
# ---------------------------------------------------------------------------


CAMBIOS_DE_CUENTA = {
    "propina": "UPDATE miembro_sesion SET propina_centavos = 700 WHERE id = :m",
    "ya_pague": "UPDATE miembro_sesion SET aviso_pagado_en = now() WHERE id = :m",
    "quien_cerro": (
        "UPDATE miembro_sesion SET cuenta_cerrada_en = now(), cuenta_cerrada_por_personal_id = :p "
        "WHERE id = :m"
    ),
    "quien_valido": (
        "UPDATE miembro_sesion SET pago_validado_en = now(), pago_validado_por_personal_id = :p "
        "WHERE id = :m"
    ),
    "parte": "UPDATE reparto_cargo SET parte_pb = 5000 WHERE miembro_id = :m",
    "item": (
        "UPDATE reparto_cargo SET item_id = (SELECT r.item_id FROM reparto_cargo r "
        "WHERE r.miembro_id = :otro) WHERE miembro_id = :m"
    ),
}


@pytest.mark.ac("AC-31.7")
@pytest.mark.parametrize("cambio", list(CAMBIOS_DE_CUENTA))
async def test_cada_dato_de_la_cuenta_cambia_solo_el_etag_de_su_dueno(
    ceiba: Ceiba, sesion: AsyncSession, fabrica_personal: Fabrica, cambio: str
) -> None:
    ana, beto, carla = await ceiba.comensales(3)
    await ceiba.ronda([ana, beto, carla])
    persona = await fabrica_personal(ceiba.restaurante)
    sesion_id = UUID(ceiba.sesion_id(ana))
    antes = await servicio_sesion.leer_estado(sesion, sesion_id)
    await sesion.execute(
        text(CAMBIOS_DE_CUENTA[cambio]),
        {"m": ceiba.miembro(ana), "p": persona.id, "otro": ceiba.miembro(carla)},
    )
    await sesion.commit()
    despues = await servicio_sesion.leer_estado(sesion, sesion_id)
    assert despues.huella == antes.huella
    a, b = UUID(ceiba.miembro(ana)), UUID(ceiba.miembro(beto))
    etag = servicio_sesion.etag_del_miembro
    assert etag(despues, a) != etag(antes, a)
    assert etag(despues, b) == etag(antes, b)


# ---------------------------------------------------------------------------
# C6 · aprobar por HTTP con sus 409
# ---------------------------------------------------------------------------


async def _con_luis(ceiba: Ceiba, sesion: AsyncSession, token: str) -> str:
    await ceiba.en_mesa("entrada", token, quien=ceiba.ernesto, cerrada=True)
    # Desde T-4.22 la solicitud la escribe la fábrica (`entrar` ya no las crea, A14).
    solicitud, _ = await pedir_entrar(sesion, ceiba.mesa_id, ceiba.restaurante.id, "Luis")
    return str(solicitud.id)


async def _estado_solicitud(sesion: AsyncSession, solicitud_id: str) -> str:
    estado = await sesion.scalar(
        text("SELECT estado FROM solicitud_entrada WHERE id = :s"), {"s": solicitud_id}
    )
    return str(estado)


@pytest.mark.ac("AC-33.3", "AC-33.7")
async def test_aprobar_con_la_mesa_llena_es_409_y_la_solicitud_sigue(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    await sesion.execute(
        text("UPDATE ajuste_restaurante SET max_comensales = 2 WHERE restaurante_id = :r"),
        {"r": ceiba.restaurante.id},
    )
    await sesion.commit()
    ana = await ceiba.comensal()
    solicitud = await _con_luis(ceiba, sesion, ana)
    otra, _ = await pedir_entrar(sesion, ceiba.mesa_id, ceiba.restaurante.id, "Sofía")
    assert (await ceiba.accion(f"/solicitudes/{otra.id}/aprobar")).status_code == 200  # llena
    respuesta = await ceiba.accion(f"/solicitudes/{solicitud}/aprobar")
    assert codigo(respuesta) == (409, "SESION_LLENA")
    assert await _estado_solicitud(sesion, solicitud) == "pendiente"


@pytest.mark.ac("AC-33.3", "AC-29.5")
async def test_aprobar_con_la_mesa_cerrando_su_cuenta_es_409(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    solicitud = await _con_luis(ceiba, sesion, ana)
    await ceiba.en_mesa("cuentas/cerrar", ana)
    respuesta = await ceiba.accion(f"/solicitudes/{solicitud}/aprobar")
    assert codigo(respuesta) == (409, "MESA_CERRANDO_CUENTA")
    assert await _estado_solicitud(sesion, solicitud) == "pendiente"


@pytest.mark.ac("AC-33.3")
async def test_aprobar_una_solicitud_de_una_sesion_que_ya_cerro_es_409_vencida(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    solicitud = await _con_luis(ceiba, sesion, ana)
    assert (await ceiba.en_mesa("liberar", ana)).status_code == 200
    respuesta = await ceiba.accion(f"/solicitudes/{solicitud}/aprobar")
    assert codigo(respuesta) == (409, "SOLICITUD_VENCIDA")
    assert await _estado_solicitud(sesion, solicitud) == "vencida"


# ---------------------------------------------------------------------------
# C8 · liberar con cargos deja como está una orden confirmada sin enviar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.12")
async def test_liberar_con_cargos_deja_confirmada_la_orden_sin_enviar(
    ceiba: Ceiba, sesion: AsyncSession, fabrica_personal: Fabrica
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    await ceiba.agrega(beto)  # Beto arma: la ronda 2 de Ana espera
    await ceiba.agrega(ana)
    await ceiba.confirma(ana)
    persona = await fabrica_personal(ceiba.restaurante)
    await ciclo.liberar(
        sesion,
        ceiba.restaurante.id,
        UUID(ceiba.sesion_id(ana)),
        AutorPersonal(personal_id=persona.id),
        con_cargos=True,
    )
    estados = (
        await sesion.execute(
            select(OrdenPersonal.miembro_id, OrdenPersonal.estado)
            .where(OrdenPersonal.sesion_id == UUID(ceiba.sesion_id(ana)))
            .execution_options(populate_existing=True)
        )
    ).all()
    por_miembro = {(str(m), e) for m, e in estados}
    assert (ceiba.miembro(ana), "confirmada") in por_miembro  # decisión C2 (04 §11)
    assert (ceiba.miembro(beto), "cerrada") in por_miembro  # la que se armaba se cierra


# ---------------------------------------------------------------------------
# Microrronda del code-review
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.7")
async def test_pasar_la_cuenta_que_pasaria_del_tope_es_422_sin_cambiar_nada(
    ceiba: Ceiba, sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """B1: Ana y Beto deben 1 250 000 000 centavos cada uno (cabe); juntos pasarían del tope de
    una cuenta. Pasar la cuenta da 422 y nada cambia."""
    # El tope de piezas por orden (AC-42.22, 40 [supuesto], T-4.23) es otro control y saltaría
    # antes: aquí se aísla el tope de la cuenta.
    monkeypatch.setattr(orden_servicio, "TOPE_PIEZAS", 10_000)
    await sesion.execute(
        text("UPDATE platillo SET precio = 250000 WHERE id = :p"), {"p": ceiba.platillo_id}
    )
    await sesion.commit()
    ana, beto = await ceiba.comensales(2)
    for token in (ana, beto):
        agregado = await agregar(ceiba.cliente, token, ceiba.platillo_id, 50)
        assert agregado.status_code == 201, agregado.text
    for token in (ana, beto):
        assert (await ceiba.confirma(token)).status_code == 200
    await ceiba.cocina("servida")
    etag_piso = await ceiba.etag_mesas()
    marcas_antes = (await ceiba.detalle())["historial"]
    respuesta = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert codigo(respuesta) == (422, "TOTAL_FUERA_DE_RANGO")
    detalle = await ceiba.detalle()
    consumos = {m["id"]: m["cuenta"]["consumo_centavos"] for m in detalle["miembros"]}
    assert consumos == {ceiba.miembro(ana): 1_250_000_000, ceiba.miembro(beto): 1_250_000_000}
    assert detalle["historial"] == marcas_antes
    assert (await sesion.scalars(select(MovimientoCargo.id))).all() == []
    assert await ceiba.etag_mesas() == etag_piso


@pytest.mark.ac("AC-31.1", "AC-31.8", "AC-29.11")
async def test_quitar_o_flotar_a_quien_ya_pago_es_409_pago_ya_validado(ceiba: Ceiba) -> None:
    """C1: una cuenta pagada no se reabre, así que no se pide reabrirla."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    await ceiba.en_miembro("cuenta/cerrar", ana)
    assert (await ceiba.en_miembro("pago/validar", ana)).status_code == 200
    assert codigo(await ceiba.en_miembro("quitar", ana)) == (409, "PAGO_YA_VALIDADO")
    assert codigo(await ceiba.en_miembro("flotante", ana)) == (409, "PAGO_YA_VALIDADO")


@pytest.mark.ac("AC-31.5")
async def test_cancelar_el_platillo_de_uno_baja_los_comensales_de_la_comanda(
    ceiba: Ceiba,
) -> None:
    """C2: `num_comensales` cuenta las órdenes con algo vigente, como al crear la comanda."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])
    assert [c["num_comensales"] for c in (await ceiba.detalle())["comandas"]] == [2]
    [item] = await ceiba.items_de(ana)
    respuesta = await ceiba.accion(
        f"/items/{item.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert respuesta.status_code == 200, respuesta.text
    [comanda_op] = respuesta.json()["comandas"]
    assert (comanda_op["estado"], comanda_op["num_comensales"]) == ("abierta", 1)
