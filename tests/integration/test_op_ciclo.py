"""T-3.11 · el ciclo de la mesa por las rutas del personal (Spec 001 US-29, US-30; AC-12.6).

La Ceiba, mesa 7: los comensales entran y piden por HTTP; Marisol (mesera) y Ernesto (capitán)
llevan la mesa por `/op`. La cocina se simula con SQL (`Ceiba.cocina`). Cada acción lleva la
sesión que se ve y responde el detalle de la mesa al día.
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, Restaurante
from tests.comanda_pruebas import comandas_de, no_voy_a_pedir
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo
from tests.personal_pruebas import cabecera_de

__all__ = ["ceiba"]


async def _cerrar_y_pagar(ceiba: Ceiba, tokens: list[str]) -> None:
    respuesta = await ceiba.en_mesa("cuentas/cerrar", tokens[0])
    assert respuesta.status_code == 200, respuesta.text
    for token in tokens:
        respuesta = await ceiba.en_miembro("pago/validar", token)
        assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# AC-29.4, AC-29.8, AC-29.9 · de la apertura a «mesa limpia» por HTTP
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.4", "AC-29.8", "AC-29.9")
async def test_marisol_lleva_la_mesa_7_de_cuenta_cerrada_a_mesa_limpia(ceiba: Ceiba) -> None:
    ana, beto, carla = await ceiba.comensales(3)
    await ceiba.ronda([ana, beto, carla], cocina="servida")
    # Ana y Beto cierran su cuenta; Marisol cierra la de Carla (teléfono apagado).
    for token in (ana, beto):
        respuesta = await ceiba.cliente.post(
            f"{P}/cuenta/cerrar", json={}, headers=con_token(token)
        )
        assert respuesta.status_code == 200, respuesta.text
    respuesta = await ceiba.en_miembro("cuenta/cerrar", carla)
    assert respuesta.status_code == 200, respuesta.text
    detalle = respuesta.json()
    assert detalle["mesa"]["estado"] == "cuenta_cerrada"
    assert respuesta.headers["cache-control"] == "private, no-store"
    for token in (ana, beto):
        assert (await ceiba.en_miembro("pago/validar", token)).json()["mesa"]["estado"] == (
            "cuenta_cerrada"
        )
    respuesta = await ceiba.en_miembro("pago/validar", carla)
    detalle = respuesta.json()
    assert detalle["mesa"]["estado"] == "pagada"
    validada = {m["id"]: m["cuenta"] for m in detalle["miembros"]}[ceiba.miembro(carla)]
    assert validada["estado"] == "pagada"
    assert validada["pago_validado"]["por"] == {"tipo": "personal", "nombre": "Marisol"}
    sesion_vieja = ceiba.sesion_id(ana)
    respuesta = await ceiba.en_mesa("limpia", ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["estado"] == "libre"
    assert respuesta.json()["miembros"] == []
    # Ana queda libre para otra mesa; el grupo siguiente abre otra sesión y no ve nada.
    nuevo = await ceiba.comensal()
    assert ceiba.sesion_id(nuevo) != sesion_vieja
    estado = await ceiba.cliente.get(f"{P}/sesion", headers=con_token(nuevo))
    assert estado.json()["comandas"] == [] and estado.json()["total_miembros"] == 1


@pytest.mark.ac("AC-29.4")
async def test_el_atajo_cierra_todas_las_cuentas_de_una_vez(ceiba: Ceiba) -> None:
    tokens = await ceiba.comensales(3)
    await ceiba.ronda(tokens)
    respuesta = await ceiba.en_mesa("cuentas/cerrar", tokens[0])
    assert respuesta.status_code == 200, respuesta.text
    detalle = respuesta.json()
    assert detalle["mesa"]["estado"] == "cuenta_cerrada"
    cerradas = [m["cuenta"]["cerrada"]["por"]["nombre"] for m in detalle["miembros"]]
    assert cerradas == ["Marisol"] * 3
    assert "cuenta_cerrada_mesa" in [h["paso"] for h in detalle["historial"]]


@pytest.mark.ac("AC-29.8")
async def test_validar_dos_veces_es_409_y_sin_cerrar_tambien(ceiba: Ceiba) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    assert codigo(await ceiba.en_miembro("pago/validar", ana)) == (409, "CUENTA_ABIERTA")
    await ceiba.en_miembro("cuenta/cerrar", ana)
    assert (await ceiba.en_miembro("pago/validar", ana)).status_code == 200
    assert codigo(await ceiba.en_miembro("pago/validar", ana)) == (409, "PAGO_YA_VALIDADO")


# ---------------------------------------------------------------------------
# AC-29.9, AC-29.10 · «mesa limpia» con la sesión anterior o con pendientes
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.9")
async def test_mesa_limpia_con_la_sesion_anterior_es_409(ceiba: Ceiba) -> None:
    """Un mesero con la pantalla vieja no limpia la mesa del grupo siguiente (ADR-017 p. 11)."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    await _cerrar_y_pagar(ceiba, [ana, beto])
    assert (await ceiba.en_mesa("limpia", ana)).status_code == 200
    dani = await ceiba.comensal()  # el grupo siguiente
    assert ceiba.sesion_id(dani) != ceiba.sesion_id(ana)
    assert codigo(await ceiba.en_mesa("limpia", ana)) == (409, "SESION_NO_VIGENTE")
    assert (await ceiba.detalle())["mesa"]["comensales"] == 1


@pytest.mark.ac("AC-29.9")
async def test_mesa_limpia_sin_pagar_dice_lo_que_falta(ceiba: Ceiba) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])
    respuesta = await ceiba.en_mesa("limpia", ana)
    assert codigo(respuesta) == (409, "MESA_CON_PENDIENTES")
    detalles = respuesta.json()["error"]["detalles"]
    assert [c["secuencia"] for c in detalles["comandas"]] == [1]
    assert len(detalles["cuentas_sin_pagar"]) == 2


@pytest.mark.ac("AC-29.9")
async def test_una_sesion_de_otra_mesa_o_de_otro_restaurante_es_404(
    ceiba: Ceiba, fabrica_mesa: Fabrica, fabrica_restaurante: Fabrica
) -> None:
    ana = await ceiba.comensal()
    otra = await fabrica_mesa(ceiba.restaurante)
    cuerpo = {"sesion_id": ceiba.sesion_id(ana)}
    respuesta = await ceiba.accion(f"/mesas/{otra.id}/limpia", cuerpo)
    assert codigo(respuesta) == (404, "SESION_NO_ENCONTRADA")
    respuesta = await ceiba.accion(f"/mesas/{ceiba.mesa_id}/limpia", {"sesion_id": str(uuid4())})
    assert codigo(respuesta) == (404, "SESION_NO_ENCONTRADA")


# ---------------------------------------------------------------------------
# AC-29.11 · reabrir antes de «pagada»
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.11")
async def test_reabrir_la_cuenta_de_carla_vuelve_a_abrir_la_mesa(ceiba: Ceiba) -> None:
    ana, carla = await ceiba.comensales(2)
    await ceiba.ronda([ana, carla], cocina="servida")
    await ceiba.en_mesa("cuentas/cerrar", ana)
    respuesta = await ceiba.en_miembro("cuenta/reabrir", carla)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["estado"] == "abierta"
    # Con la mesa pagada ya no se reabre.
    await ceiba.en_miembro("cuenta/cerrar", carla)
    for token in (ana, carla):
        await ceiba.en_miembro("pago/validar", token)
    assert codigo(await ceiba.en_mesa("reabrir", ana)) == (409, "MESA_PAGADA")
    assert codigo(await ceiba.en_miembro("cuenta/reabrir", ana)) == (409, "MESA_PAGADA")


@pytest.mark.ac("AC-29.11")
async def test_reabrir_la_mesa_levanta_el_candado(ceiba: Ceiba) -> None:
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    await ceiba.en_mesa("cuentas/cerrar", ana)
    respuesta = await ceiba.en_mesa("reabrir", ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["estado"] == "abierta"
    await ceiba.comensal()  # ya entra alguien más


# ---------------------------------------------------------------------------
# AC-29.12 · liberar con cargos, sólo con permiso; sin cargos, cualquiera
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.12", "AC-36.3")
async def test_beto_se_fue_sin_pagar_y_solo_quien_tiene_permiso_libera(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    # Marisol: sin `con_cargos`, 409; con `con_cargos`, el 404 de una ruta inexistente.
    assert codigo(await ceiba.en_mesa("liberar", beto, con_cargos=False)) == (
        409,
        "CARGOS_SIN_PAGAR",
    )
    respuesta = await ceiba.en_mesa("liberar", beto, con_cargos=True)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    # Ernesto (capitán) tampoco lo tiene en la v1 (Spec 001 §5).
    respuesta = await ceiba.en_mesa("liberar", beto, quien=ceiba.ernesto, con_cargos=True)
    assert respuesta.status_code == 404
    # Con la fila invertida en la base, la mesera llega al servicio con el mismo `con_cargos`.
    await sesion.execute(
        text(
            "UPDATE permiso_rol SET permitido = true WHERE restaurante_id = :r "
            "AND rol = 'mesero' AND permiso = 'liberar_con_cargos'"
        ),
        {"r": ceiba.restaurante.id},
    )
    await sesion.commit()
    respuesta = await ceiba.en_mesa("liberar", beto, con_cargos=True)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["estado"] == "libre"
    liberada = await sesion.execute(
        text("SELECT liberada_sin_pago FROM sesion_grupal WHERE id = :s"),
        {"s": ceiba.sesion_id(beto)},
    )
    assert liberada.scalar_one() is True


@pytest.mark.ac("AC-29.12")
async def test_una_mesa_sin_cargos_la_libera_cualquier_mesero(ceiba: Ceiba) -> None:
    ana = await ceiba.comensal()
    respuesta = await ceiba.en_mesa("liberar", ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["estado"] == "libre"


# ---------------------------------------------------------------------------
# AC-30.7 · «todo bien con la mesa»
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.7")
async def test_todo_bien_cuenta_como_accion(ceiba: Ceiba, sesion: AsyncSession) -> None:
    ana = await ceiba.comensal()
    await sesion.execute(
        text(
            "UPDATE sesion_grupal SET ultima_accion_en = now() - interval '45 minutes' "
            "WHERE id = :s"
        ),
        {"s": ceiba.sesion_id(ana)},
    )
    await sesion.commit()
    antes = (await ceiba.detalle())["mesa"]["ultima_accion_en"]
    respuesta = await ceiba.en_mesa("todo-bien", ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["ultima_accion_en"] > antes
    assert "todo_bien" in [h["paso"] for h in respuesta.json()["historial"]]


# ---------------------------------------------------------------------------
# AC-12.6 · el personal manda la ronda
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-12.6")
async def test_marisol_manda_la_ronda_sin_esperar_a_quien_arma(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto, carla = await ceiba.comensales(3)
    await ceiba.agrega(ana)
    assert (await ceiba.confirma(ana)).status_code == 200
    await ceiba.agrega(beto)  # Beto sigue armando; Carla no ha pedido nada
    respuesta = await ceiba.en_mesa("mandar-ronda", ana)
    assert respuesta.status_code == 200, respuesta.text
    [comanda] = respuesta.json()["comandas"]
    assert [c["miembro_id"] for c in comanda["por_comensal"]] == [ceiba.miembro(ana)]
    assert len(await comandas_de(sesion, ceiba.sesion_id(ana))) == 1
    # Sin ninguna confirmada con platillos, no hay comanda vacía.
    assert codigo(await ceiba.en_mesa("mandar-ronda", ana)) == (409, "SIN_ORDENES_CONFIRMADAS")
    assert len(await comandas_de(sesion, ceiba.sesion_id(ana))) == 1
    # Beto sigue armando para la ronda siguiente.
    assert {m["id"]: m["orden"] for m in (await ceiba.detalle())["miembros"]}[
        ceiba.miembro(beto)
    ] == "armando"
    del carla


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_de_otro_restaurante_es_404(
    ceiba: Ceiba,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.agrega(ana)
    await ceiba.confirma(ana)
    await ceiba.agrega(beto)  # Beto sigue armando: la ronda no sale sola
    otro: Restaurante = await fabrica_restaurante()
    ajena: Mesa = await fabrica_mesa(otro)
    intrusa = await cabecera_de(sesion, await fabrica_personal(otro))
    for mesa_id in (ceiba.mesa_id, ajena.id):
        respuesta = await ceiba.accion(
            f"/mesas/{mesa_id}/mandar-ronda", {"sesion_id": ceiba.sesion_id(ana)}, quien=intrusa
        )
        assert respuesta.status_code == 404
    assert await comandas_de(sesion, ceiba.sesion_id(ana)) == []


# ---------------------------------------------------------------------------
# Decisión de Calvin del 13 de diciembre: dos datos nuevos del piso
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-12.6")
async def test_el_piso_ve_platillos_sin_confirmar_y_la_orden_de_cada_uno(
    ceiba: Ceiba, cliente: AsyncClient
) -> None:
    """Agregar el primer platillo de una ronda nueva, confirmar y «No voy a pedir» cambian la
    versión de `GET /op/mesas`; mirar el menú no."""
    ana, beto = await ceiba.comensales(2)
    vacia = await ceiba.etag_mesas()
    mesa = (await ceiba.detalle())["mesa"]
    assert mesa["platillos_sin_confirmar"] is False
    await ceiba.agrega(ana)
    primera = await ceiba.etag_mesas()
    assert primera != vacia
    detalle = await ceiba.detalle()
    assert detalle["mesa"]["platillos_sin_confirmar"] is True
    ordenes = {m["id"]: m["orden"] for m in detalle["miembros"]}
    assert ordenes == {ceiba.miembro(ana): "armando", ceiba.miembro(beto): None}
    await ceiba.confirma(ana)
    confirmada = await ceiba.etag_mesas()
    assert confirmada != primera
    detalle = await ceiba.detalle()
    assert detalle["mesa"]["platillos_sin_confirmar"] is False
    assert {m["id"]: m["orden"] for m in detalle["miembros"]}[ceiba.miembro(ana)] == "lista"
    assert (await no_voy_a_pedir(cliente, beto)).status_code == 200
    assert await ceiba.etag_mesas() != confirmada
    detalle = await ceiba.detalle()
    ordenes = {m["id"]: m["orden"] for m in detalle["miembros"]}
    # Con Beto listo sale la ronda: Ana ya está en la cocina y Beto «no va a pedir».
    assert ordenes == {ceiba.miembro(ana): "enviada", ceiba.miembro(beto): "no_va_a_pedir"}
    # La ronda 2: el primer platillo vuelve a encender la marca de la mesa.
    antes = await ceiba.etag_mesas()
    await ceiba.agrega(beto)
    assert await ceiba.etag_mesas() != antes
    assert (await ceiba.detalle())["mesa"]["platillos_sin_confirmar"] is True
    mesas = await cliente.get(f"{OP}/mesas", headers=ceiba.marisol)
    [vista] = [m for m in mesas.json()["mesas"] if m["id"] == str(ceiba.mesa_id)]
    assert vista["platillos_sin_confirmar"] is True
