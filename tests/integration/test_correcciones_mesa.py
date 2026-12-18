"""T-3.11 · el personal corrige la mesa (Spec 001 US-31) por `/op`, sobre
`app.services.correcciones`.

Quitar a un comensal (y su línea se cierra con `fin`), «perdió su lugar», cerrar la cuenta por
él, cancelar lo que la cocina no empezó y pasar la cuenta. Un cambio que sólo toca la cuenta de
un comensal cambia su `ETag` (`sesion.etag_del_miembro`) y la versión del piso.
"""

from __future__ import annotations

import asyncio
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import verificar_token_invitado
from app.db import async_session
from app.db.models import (
    Comanda,
    ItemOrden,
    MarcaCiclo,
    MiembroSesion,
    MovimientoCargo,
    OrdenPersonal,
    RepartoCargo,
    Restaurante,
)
from app.services import avisos, correcciones
from app.services import orden as orden_servicio
from app.services import sesion as servicio_sesion
from app.services.entrada import AutorPersonal
from tests import fabricas
from tests.avisos_pruebas import (
    LineaCruda,
    MesaConfirmada,
    cliente_confirmado,
    entrar,
    escucha_en_proceso,
)
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token
from tests.llave_pruebas import entrar_con_llave
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo
from tests.personal_pruebas import (
    alguien_espera_un_candado,
    cabecera_de,
    con_cookie_personal,
    token_de,
)

__all__ = ["ceiba"]


async def _miembro(sesion: AsyncSession, miembro_id: str) -> MiembroSesion:
    fila = await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == UUID(miembro_id))
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


def _de(detalle: dict[str, object], ceiba: Ceiba, token: str) -> dict[str, object]:
    miembros = detalle["miembros"]
    assert isinstance(miembros, list)
    [miembro] = [m for m in miembros if m["id"] == ceiba.miembro(token)]
    assert isinstance(miembro, dict)
    return miembro


# ---------------------------------------------------------------------------
# AC-31.1, AC-31.2 · quitar a un comensal
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.1")
async def test_quitar_al_comensal_5_recalcula_los_listos_y_conserva_su_registro(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto, cinco = await ceiba.comensales(3)
    await ceiba.agrega(ana)
    await ceiba.confirma(ana)
    await ceiba.agrega(beto)
    await ceiba.confirma(beto)
    await ceiba.agrega(cinco)  # lo que no confirmó se descarta
    assert (await ceiba.detalle())["mesa"]["listos"] == 2
    respuesta = await ceiba.en_miembro("quitar", cinco)
    assert respuesta.status_code == 200, respuesta.text
    detalle = respuesta.json()
    # «2 de 2»: con él fuera, la ronda sale sola (todos los que quedan estaban listos).
    assert detalle["mesa"]["comensales"] == 2
    assert [c["secuencia"] for c in detalle["comandas"]] == [1]
    assert ceiba.miembro(cinco) not in [m["id"] for m in detalle["miembros"]]
    fila = await _miembro(sesion, ceiba.miembro(cinco))
    assert fila.estado == "retirado" and fila.retirado_en is not None  # queda su registro
    assert [i for i in await ceiba.items_de(cinco) if i.estado == "vigente"] == []
    # Pierde el acceso: «te quitaron de la mesa».
    estado = await ceiba.cliente.get(f"{P}/sesion", headers=con_token(cinco))
    assert codigo(estado) == (403, "FUERA_DE_LA_MESA")
    marca = await sesion.scalar(
        select(MarcaCiclo).where(
            MarcaCiclo.miembro_id == UUID(ceiba.miembro(cinco)),
            MarcaCiclo.paso == "comensal_retirado",
        )
    )
    assert marca is not None and marca.autor == "personal"
    # Quitarlo otra vez no hace nada.
    assert (await ceiba.en_miembro("quitar", cinco, sesion_de=ana)).status_code == 200


@pytest.mark.ac("AC-31.1")
async def test_quitar_a_quien_confirmo_sin_enviar_descarta_su_orden(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    """Nota de la integración de T-3.2: su orden confirmada vuelve a `armando` y se descarta,
    y la ronda se reevalúa bajo el mismo candado."""
    ana, cinco = await ceiba.comensales(2)
    await ceiba.agrega(cinco)
    await ceiba.confirma(cinco)
    await ceiba.agrega(ana)
    respuesta = await ceiba.en_miembro("quitar", cinco)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["comandas"] == []
    assert [i.estado for i in await ceiba.items_de(cinco)] == []


@pytest.mark.ac("AC-31.2")
async def test_con_una_hamburguesa_sin_empezar_se_ofrece_cancelarla_y_luego_quitarlo(
    ceiba: Ceiba,
) -> None:
    ana, cinco = await ceiba.comensales(2)
    await ceiba.ronda([ana, cinco])
    respuesta = await ceiba.en_miembro("quitar", cinco)
    assert codigo(respuesta) == (409, "CARGOS_POR_CANCELAR")
    detalles = respuesta.json()["error"]["detalles"]
    assert detalles["opciones"] == ["cancelar"]
    [item_id] = detalles["items"]
    cancelado = await ceiba.accion(
        f"/items/{item_id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert cancelado.status_code == 200, cancelado.text
    assert (await ceiba.en_miembro("quitar", cinco)).status_code == 200


@pytest.mark.ac("AC-31.2")
async def test_si_la_cocina_ya_la_hizo_se_ofrece_pasar_la_cuenta(ceiba: Ceiba) -> None:
    ana, cinco = await ceiba.comensales(2)
    await ceiba.ronda([ana, cinco], cocina="atendida")
    respuesta = await ceiba.en_miembro("quitar", cinco)
    assert codigo(respuesta) == (409, "CARGOS_VALIDADOS")
    assert respuesta.json()["error"]["detalles"]["opciones"] == ["pasar_cuenta", "flotante"]
    assert ceiba.miembro(cinco) in [m["id"] for m in (await ceiba.detalle())["miembros"]]


@pytest.mark.ac("AC-31.1", "AC-40.11")
async def test_quitar_a_un_comensal_cierra_su_linea_con_fin(esquema_migrado: str) -> None:
    """Con datos confirmados y la escucha de avisos: Marisol quita a Beto por `/op` y su línea
    recibe `fin` con `retirado`; la de Ana sigue."""
    mesa = await MesaConfirmada.crear()
    try:
        async with async_session() as s:
            restaurante = await s.get(Restaurante, mesa.restaurante)
            assert restaurante is not None
            marisol = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
            cabecera = con_cookie_personal(await token_de(s, marisol))
        async for _escucha in escucha_en_proceso():
            async with await cliente_confirmado() as http:
                ana = await entrar(http, mesa.codigo)
                beto = await entrar(http, mesa.codigo)
                linea_ana = await LineaCruda(ana).abrir()
                linea_beto = await LineaCruda(beto).abrir()
                try:
                    await linea_ana.siguiente()
                    await linea_beto.siguiente()
                    invitado = verificar_token_invitado(beto)
                    respuesta = await http.post(
                        f"{OP}/miembros/{invitado.miembro_id}/quitar",
                        headers=cabecera,
                        json={"sesion_id": str(invitado.sesion_id)},
                    )
                    assert respuesta.status_code == 200, respuesta.text
                    fin = await linea_beto.siguiente()
                    assert fin.datos == {"evento": "fin", "motivo": "retirado"}
                    await linea_beto.esperar_fin()
                    assert (await linea_ana.siguiente()).evento == "cambio"
                    assert not linea_ana.terminada
                finally:
                    await linea_ana.cerrar()
                    await linea_beto.cerrar()
            break
    finally:
        await mesa.borrar()
    assert avisos.registro.total == 0


# ---------------------------------------------------------------------------
# AC-31.3 · cerrar la cuenta de un comensal por él
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.3")
async def test_carla_al_volver_ve_que_marisol_cerro_su_cuenta(ceiba: Ceiba) -> None:
    ana, carla = await ceiba.comensales(2)
    await ceiba.ronda([ana, carla], cocina="servida")
    antes = await ceiba.etag_comensal(carla)
    respuesta = await ceiba.en_miembro("cuenta/cerrar", carla)
    assert respuesta.status_code == 200, respuesta.text
    assert await ceiba.etag_comensal(carla) != antes
    cuenta = await ceiba.cliente.get(f"{P}/cuenta", headers=con_token(carla))
    assert cuenta.status_code == 200, cuenta.text
    assert cuenta.json()["estado"] == "cuenta_cerrada"
    assert cuenta.json()["cerrada"]["por"] == {"tipo": "personal", "nombre": "Marisol"}


# ---------------------------------------------------------------------------
# AC-31.5 · cancelar lo que la cocina no empezó
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.5")
async def test_la_ensalada_cancelada_baja_la_cuenta_y_queda_en_el_historial(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.agrega(ana)
    await ceiba.agrega(ana)  # dos platillos: la comanda sigue viva tras cancelar uno
    await ceiba.confirma(ana)
    await ceiba.agrega(beto)
    await ceiba.confirma(beto)
    [ensalada, _] = await ceiba.items_de(ana)
    etag_ana = await ceiba.etag_comensal(ana)
    etag_beto = await ceiba.etag_comensal(beto)
    etag_piso = await ceiba.etag_mesas()
    respuesta = await ceiba.accion(
        f"/items/{ensalada.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert respuesta.status_code == 200, respuesta.text
    cuenta = _de(respuesta.json(), ceiba, ana)["cuenta"]
    assert isinstance(cuenta, dict)
    assert cuenta["consumo_centavos"] == 10000
    [partida] = [p for p in cuenta["partidas"] if p["item_id"] == str(ensalada.id)]
    assert partida["estado"] == "cancelado_personal"
    assert partida["cancelada"]["por"] == {"tipo": "personal", "nombre": "Marisol"}
    # La cuenta cambió: el teléfono de Ana y el piso se enteran; la de Beto no se tocó... pero
    # la última acción de la mesa sí cambió para todos.
    assert await ceiba.etag_comensal(ana) != etag_ana
    assert await ceiba.etag_comensal(beto) != etag_beto
    assert await ceiba.etag_mesas() != etag_piso
    [comanda] = respuesta.json()["comandas"]
    assert comanda["estado"] == "abierta"
    assert comanda["total_estimado"] == 200  # bajó lo de la ensalada (de 300)
    canceladas = [h for h in respuesta.json()["historial"] if h["paso"] == "item_cancelado"]
    assert [(h["miembro_id"], h["autor"]["nombre"]) for h in canceladas] == [
        (ceiba.miembro(ana), "Marisol")
    ]
    item = await sesion.get(ItemOrden, ensalada.id, populate_existing=True)
    assert item is not None and item.cancelado_en is not None
    # Cancelarla otra vez no hace nada.
    otra = await ceiba.accion(f"/items/{ensalada.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)})
    assert otra.status_code == 200


@pytest.mark.ac("AC-31.5")
async def test_con_la_comanda_ya_atendida_cancelar_es_409(ceiba: Ceiba) -> None:
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="atendida")
    [item] = await ceiba.items_de(ana)
    respuesta = await ceiba.accion(
        f"/items/{item.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert codigo(respuesta) == (409, "COCINA_YA_EMPEZO")
    assert (await ceiba.items_de(ana))[0].estado == "vigente"


@pytest.mark.ac("AC-31.5")
async def test_un_item_que_no_llego_a_la_cocina_no_se_cancela(ceiba: Ceiba) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.agrega(ana)
    await ceiba.confirma(ana)
    await ceiba.agrega(beto)
    [item] = await ceiba.items_de(ana)
    respuesta = await ceiba.accion(
        f"/items/{item.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert codigo(respuesta) == (409, "ITEM_SIN_COMANDA")


@pytest.mark.ac("AC-31.5")
async def test_cancelar_toda_la_ronda_la_deja_cancelada_y_la_mesa_se_puede_limpiar(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    await ceiba.ronda([ana])
    [item] = await ceiba.items_de(ana)
    respuesta = await ceiba.accion(
        f"/items/{item.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)}
    )
    assert respuesta.status_code == 200, respuesta.text
    assert [c["estado"] for c in respuesta.json()["comandas"]] == ["cancelada"]
    # Sin consumo: la mesa se libera sin cargos (regla dura 8: la comanda es terminal).
    assert (await ceiba.en_mesa("liberar", ana)).status_code == 200
    comanda = await sesion.scalar(select(Comanda).where(Comanda.mesa_id == ceiba.mesa_id))
    assert comanda is not None


@pytest.mark.ac("AC-31.5")
async def test_un_item_cancelado_no_se_borra(ceiba: Ceiba, sesion: AsyncSession) -> None:
    """La justificación de no escribir la migración de la nota de T-3.1: su orden está
    `enviada` (bloqueada) y la base ya rechaza borrarlo (INV-3)."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana])
    [item] = await ceiba.items_de(ana)
    await ceiba.accion(f"/items/{item.id}/cancelar", {"sesion_id": ceiba.sesion_id(ana)})
    with pytest.raises(DBAPIError, match="INV-3"):
        await sesion.execute(text("DELETE FROM item_orden WHERE id = :i"), {"i": item.id})
    await sesion.rollback()


# ---------------------------------------------------------------------------
# AC-31.7 · pasar la cuenta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.7")
async def test_pasar_la_cuenta_del_comensal_2_al_6(ceiba: Ceiba, sesion: AsyncSession) -> None:
    uno, dos, tres, cuatro, cinco = await ceiba.comensales(5)
    await ceiba.ronda([uno, dos, tres, cuatro, cinco], cocina="servida")
    seis = await ceiba.comensal()  # Beto cambió de teléfono y entró como «Comensal 6»
    etag_seis = await ceiba.etag_comensal(seis)
    etag_piso = await ceiba.etag_mesas()
    respuesta = await ceiba.en_miembro("pasar-cuenta", dos, destino_miembro_id=ceiba.miembro(seis))
    assert respuesta.status_code == 200, respuesta.text
    detalle = respuesta.json()
    assert ceiba.miembro(dos) not in [m["id"] for m in detalle["miembros"]]
    cuenta = _de(detalle, ceiba, seis)["cuenta"]
    assert isinstance(cuenta, dict)
    assert cuenta["consumo_centavos"] == 10000
    assert [p["responde"][0]["miembro_id"] for p in cuenta["partidas"]] == [ceiba.miembro(seis)]
    assert [p["pidio"] for p in cuenta["partidas"]] == [ceiba.miembro(dos)]  # la cocina igual
    assert (await _miembro(sesion, ceiba.miembro(dos))).estado == "retirado"
    # «Comensal 6» recibe el aviso: su versión cambió.
    assert await ceiba.etag_comensal(seis) != etag_seis
    assert await ceiba.etag_mesas() != etag_piso
    [movimiento] = (
        await sesion.scalars(
            select(MovimientoCargo).where(MovimientoCargo.de_miembro_id == UUID(ceiba.miembro(dos)))
        )
    ).all()
    assert (movimiento.tipo, str(movimiento.a_miembro_id)) == ("pasar_cuenta", ceiba.miembro(seis))
    assert movimiento.propuesto_por_personal_id is not None
    reparto = await sesion.scalar(
        select(RepartoCargo).where(RepartoCargo.miembro_id == UUID(ceiba.miembro(dos)))
    )
    assert reparto is None
    pasos = [h["paso"] for h in detalle["historial"]]
    assert "cuenta_pasada" in pasos


@pytest.mark.ac("AC-31.7", "AC-37.5")
async def test_la_propina_declarada_del_origen_no_pasa_al_destino(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    """Ronda de revisión, C3: la propina la declara quien paga (AC-37.5). Ana cerró con 5000 y
    se pasa su cuenta a Beto: Beto responde por los dos platillos sin propina; la de Ana se
    queda en su fila (retirada) y no cuenta."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    cerrada = await ceiba.cliente.post(
        f"{P}/cuenta/cerrar", json={"propina_centavos": 5000}, headers=con_token(ana)
    )
    assert cerrada.status_code == 200, cerrada.text
    respuesta = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert respuesta.status_code == 200, respuesta.text
    cuenta = _de(respuesta.json(), ceiba, beto)["cuenta"]
    assert isinstance(cuenta, dict)
    assert (cuenta["consumo_centavos"], cuenta["propina_centavos"]) == (20000, None)
    assert cuenta["total_a_cobrar_centavos"] == 20000
    origen = await _miembro(sesion, ceiba.miembro(ana))
    assert (origen.estado, origen.propina_centavos) == ("retirado", 5000)


@pytest.mark.ac("AC-31.7")
async def test_pasar_la_cuenta_a_quien_ya_cerro_o_a_si_mismo_se_rechaza(ceiba: Ceiba) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    assert codigo(
        await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(ana))
    ) == (422, "MISMO_COMENSAL")
    await ceiba.en_miembro("cuenta/cerrar", beto)
    assert codigo(
        await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    ) == (409, "DESTINO_NO_DISPONIBLE")


# ---------------------------------------------------------------------------
# AC-31.8 · perdió su lugar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.8")
async def test_dani_perdio_su_lugar_y_la_mesa_no_cierra_hasta_pasar_su_cuenta(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, dani = await ceiba.comensales(2)
    await ceiba.ronda([ana, dani], cocina="servida")
    respuesta = await ceiba.en_miembro("flotante", dani)
    assert respuesta.status_code == 200, respuesta.text
    flotantes = [h for h in respuesta.json()["historial"] if h["paso"] == "comensal_flotante"]
    assert [(h["miembro_id"], h["autor"]["tipo"]) for h in flotantes] == [
        (ceiba.miembro(dani), "personal")
    ]
    assert _de(respuesta.json(), ceiba, dani)["cuenta"]["estado"] == "flotante"  # type: ignore[index]
    # Con la cuenta flotante, ni «cuenta cerrada» ni «mesa limpia».
    respuesta = await ceiba.en_mesa("cuentas/cerrar", ana)
    assert codigo(respuesta) == (409, "MESA_CON_PENDIENTES")
    assert respuesta.json()["error"]["detalles"]["flotantes"] == [ceiba.miembro(dani)]
    assert codigo(await ceiba.en_mesa("limpia", ana)) == (409, "MESA_CON_PENDIENTES")
    # Al pasar su cuenta a Ana, la mesa sigue su ciclo.
    respuesta = await ceiba.en_miembro("pasar-cuenta", dani, destino_miembro_id=ceiba.miembro(ana))
    assert respuesta.status_code == 200, respuesta.text
    assert (await ceiba.en_mesa("cuentas/cerrar", ana)).json()["mesa"]["estado"] == (
        "cuenta_cerrada"
    )
    movimientos = (
        await sesion.scalars(
            select(MovimientoCargo.tipo).where(
                MovimientoCargo.de_miembro_id == UUID(ceiba.miembro(dani))
            )
        )
    ).all()
    assert sorted(movimientos) == ["flotante", "pasar_cuenta"]


@pytest.mark.ac("AC-31.8")
async def test_sin_platillos_en_la_cocina_no_se_marca_flotante(ceiba: Ceiba) -> None:
    ana = await ceiba.comensal()
    assert codigo(await ceiba.en_miembro("flotante", ana)) == (409, "SIN_CARGOS")


# ---------------------------------------------------------------------------
# AC-31.9 · dos «Ana»
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.9")
async def test_dos_ana_se_ven_como_ana_1_y_ana_2(ceiba: Ceiba) -> None:
    tokens = await ceiba.comensales(3)
    for token in tokens[:2]:
        respuesta = await ceiba.cliente.patch(
            f"{P}/miembro", json={"alias": "Ana"}, headers=con_token(token)
        )
        assert respuesta.status_code == 200, respuesta.text
    miembros = (await ceiba.detalle())["miembros"]
    vistos = [(m["alias"], m["numero_alias"]) for m in miembros]
    assert vistos[:2] == [("Ana", 1), ("Ana", 2)]
    assert vistos[2][1] is None
    assert miembros[0]["color_avatar"] != miembros[1]["color_avatar"]


# ---------------------------------------------------------------------------
# AC-31.10 · otro restaurante: 404, con el permiso exigido en el servidor
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.10")
async def test_marisol_corrige_una_mesa_de_otro_restaurante_y_recibe_404(
    ceiba: Ceiba,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])
    [item] = await ceiba.items_de(ana)
    otro: Restaurante = await fabrica_restaurante()
    intrusa = await cabecera_de(sesion, await fabrica_personal(otro, nombre="Marisol"))
    sesion_id = ceiba.sesion_id(ana)
    pedidos = [
        (f"/miembros/{ceiba.miembro(ana)}/quitar", {"sesion_id": sesion_id}),
        (f"/miembros/{ceiba.miembro(ana)}/flotante", {"sesion_id": sesion_id}),
        (f"/miembros/{ceiba.miembro(ana)}/cuenta/cerrar", {"sesion_id": sesion_id}),
        (
            f"/miembros/{ceiba.miembro(ana)}/pasar-cuenta",
            {"sesion_id": sesion_id, "destino_miembro_id": ceiba.miembro(beto)},
        ),
        (f"/items/{item.id}/cancelar", {"sesion_id": sesion_id}),
    ]
    for ruta, cuerpo in pedidos:
        respuesta = await ceiba.accion(ruta, cuerpo, quien=intrusa)
        assert respuesta.status_code == 404, (ruta, respuesta.text)
    assert (await ceiba.items_de(ana))[0].estado == "vigente"
    assert len((await ceiba.detalle())["miembros"]) == 2


@pytest.mark.ac("AC-31.10", "AC-36.3")
async def test_sin_el_permiso_de_cancelar_es_404_y_con_la_fila_invertida_llega(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    await ceiba.ronda([ana])
    [item] = await ceiba.items_de(ana)
    await sesion.execute(
        text(
            "UPDATE permiso_rol SET permitido = false WHERE restaurante_id = :r "
            "AND rol = 'mesero' AND permiso = 'cancelar_item'"
        ),
        {"r": ceiba.restaurante.id},
    )
    await sesion.commit()
    cuerpo = {"sesion_id": ceiba.sesion_id(ana)}
    respuesta = await ceiba.accion(f"/items/{item.id}/cancelar", cuerpo)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    assert (
        await ceiba.accion(f"/items/{item.id}/cancelar", cuerpo, quien=ceiba.ernesto)
    ).status_code == 200


# ---------------------------------------------------------------------------
# Nota de T-3.8: un cambio que sólo toca la cuenta cambia `etag_del_miembro`
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.5", "AC-31.7")
async def test_un_cambio_solo_de_la_cuenta_cambia_el_etag_de_su_dueno(
    ceiba: Ceiba, sesion: AsyncSession, fabrica_personal: Fabrica
) -> None:
    """Sin mover la última acción ni nada de lo que ve la mesa: una partida cancelada (escrita
    con SQL) sólo cambia la versión de quien responde por ella."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])
    [item] = await ceiba.items_de(ana)
    sesion_id = UUID(ceiba.sesion_id(ana))
    antes = await servicio_sesion.leer_estado(sesion, sesion_id)
    persona = await fabrica_personal(ceiba.restaurante)
    await sesion.execute(
        text(
            "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
            "cancelado_por_personal_id = :p WHERE id = :i"
        ),
        {"p": persona.id, "i": item.id},
    )
    await sesion.commit()
    despues = await servicio_sesion.leer_estado(sesion, sesion_id)
    assert despues.huella == antes.huella  # la mesa se ve igual
    a, b = UUID(ceiba.miembro(ana)), UUID(ceiba.miembro(beto))
    assert servicio_sesion.etag_del_miembro(despues, a) != servicio_sesion.etag_del_miembro(
        antes, a
    )
    assert servicio_sesion.etag_del_miembro(despues, b) == servicio_sesion.etag_del_miembro(
        antes, b
    )


# ---------------------------------------------------------------------------
# Ronda de revisión, A1: cancelar no toca una cuenta pagada ni una cerrada
# ---------------------------------------------------------------------------


async def _nada_cambio(sesion: AsyncSession, ceiba: Ceiba, token: str, total: object) -> None:
    [item] = await ceiba.items_de(token)
    assert (item.estado, item.cancelado_en) == ("vigente", None)
    comanda = await sesion.scalar(
        select(Comanda)
        .where(Comanda.mesa_id == ceiba.mesa_id)
        .execution_options(populate_existing=True)
    )
    assert comanda is not None and comanda.total_estimado == total
    canceladas = await sesion.scalar(
        select(MarcaCiclo).where(
            MarcaCiclo.sesion_id == UUID(ceiba.sesion_id(token)),
            MarcaCiclo.paso == "item_cancelado",
        )
    )
    assert canceladas is None


@pytest.mark.ac("AC-31.5", "AC-29.11")
async def test_no_se_cancela_un_platillo_de_una_cuenta_pagada_ni_de_una_cerrada(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])  # la comanda sigue `abierta`
    [item] = await ceiba.items_de(ana)
    comanda = await sesion.scalar(select(Comanda).where(Comanda.mesa_id == ceiba.mesa_id))
    assert comanda is not None
    total = comanda.total_estimado
    cuerpo = {"sesion_id": ceiba.sesion_id(ana)}
    assert (await ceiba.en_miembro("cuenta/cerrar", ana)).status_code == 200
    respuesta = await ceiba.accion(f"/items/{item.id}/cancelar", cuerpo)
    assert codigo(respuesta) == (409, "CUENTA_CERRADA")
    await _nada_cambio(sesion, ceiba, ana, total)
    assert (await ceiba.en_miembro("pago/validar", ana)).status_code == 200
    respuesta = await ceiba.accion(f"/items/{item.id}/cancelar", cuerpo)
    assert codigo(respuesta) == (409, "PAGO_YA_VALIDADO")
    await _nada_cambio(sesion, ceiba, ana, total)
    # Con la cuenta de Beto: cerrar, reabrir y entonces sí se cancela.
    [de_beto] = await ceiba.items_de(beto)
    await ceiba.en_miembro("cuenta/cerrar", beto)
    assert codigo(await ceiba.accion(f"/items/{de_beto.id}/cancelar", cuerpo)) == (
        409,
        "CUENTA_CERRADA",
    )
    assert (await ceiba.en_miembro("cuenta/reabrir", beto)).status_code == 200
    respuesta = await ceiba.accion(f"/items/{de_beto.id}/cancelar", cuerpo)
    assert respuesta.status_code == 200, respuesta.text


@pytest.mark.ac("AC-31.5", "AC-31.7")
async def test_tras_pasar_la_cuenta_manda_el_estado_del_destino(ceiba: Ceiba) -> None:
    """El ítem lo pidió Ana, pero tras pasar su cuenta responde Beto: si Beto ya cerró, no se
    cancela; con Beto pidiendo, sí."""
    ana, beto, carla = await ceiba.comensales(3)
    await ceiba.ronda([ana, beto, carla])
    [item] = await ceiba.items_de(ana)
    cuerpo = {"sesion_id": ceiba.sesion_id(ana)}
    pasada = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert pasada.status_code == 200, pasada.text
    assert (await ceiba.en_miembro("cuenta/cerrar", beto)).status_code == 200
    assert codigo(await ceiba.accion(f"/items/{item.id}/cancelar", cuerpo)) == (
        409,
        "CUENTA_CERRADA",
    )
    await ceiba.en_miembro("cuenta/reabrir", beto)
    respuesta = await ceiba.accion(f"/items/{item.id}/cancelar", cuerpo)
    assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# Ronda de revisión, C1: dada de baja mientras espera el candado
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.10")
async def test_dada_de_baja_mientras_espera_el_candado_no_cancela_a_su_nombre(
    esquema_migrado: str,
) -> None:
    """Con conexiones reales: una tiene la sesión `FOR UPDATE`; Marisol espera para cancelar;
    otra la da de baja y confirma. Al soltar el candado, la cancelación da 404 y el ítem sigue
    vigente."""
    mesa = await MesaConfirmada.crear()
    try:
        async with async_session() as s:
            restaurante = await s.get(Restaurante, mesa.restaurante)
            assert restaurante is not None
            categoria = await fabricas.crear_categoria(s, restaurante)
            platillo = await fabricas.crear_platillo(s, restaurante, categoria)
            marisol = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
            otro = await fabricas.crear_personal(s, restaurante)
            ana = (await entrar_con_llave(s, mesa.codigo)).invitado
            beto = (await entrar_con_llave(s, mesa.codigo)).invitado
            await s.commit()
            for invitado in (ana, beto):
                await orden_servicio.agregar(s, invitado, platillo.id)
            for invitado in (ana, beto):
                await orden_servicio.confirmar(s, invitado)
            item_id = await s.scalar(
                select(ItemOrden.id)
                .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
                .where(OrdenPersonal.miembro_id == ana.miembro_id)
            )
            assert item_id is not None
        async with async_session() as candado:
            await candado.execute(
                text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"),
                {"s": ana.sesion_id},
            )

            async def cancelar() -> str:
                async with async_session() as s:
                    try:
                        await correcciones.cancelar_item(
                            s,
                            mesa.restaurante,
                            ana.sesion_id,
                            item_id,
                            AutorPersonal(personal_id=marisol.id),
                        )
                    except ErrorCarta as error:
                        return f"{error.http} {error.codigo}"
                    return "200"

            tarea = asyncio.create_task(cancelar())
            await alguien_espera_un_candado()
            async with async_session() as baja:
                await baja.execute(
                    text("UPDATE personal_restaurante SET activo = false WHERE id = :p"),
                    {"p": marisol.id},
                )
                await baja.commit()
            await candado.commit()
            assert await tarea == "404 SESION_NO_ENCONTRADA"
        async with async_session() as s:
            estado = await s.scalar(select(ItemOrden.estado).where(ItemOrden.id == item_id))
            assert estado == "vigente"
        del otro
    finally:
        await mesa.borrar()
