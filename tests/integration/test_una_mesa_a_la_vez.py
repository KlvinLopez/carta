"""T-3.10: una mesa a la vez (Spec 001, US-34; AC-34.1–AC-34.5, parte del servidor).

Ana está en la mesa 7 de La Ceiba. Mientras su cuenta no esté pagada, escanear otra mesa (de
La Ceiba o de otro restaurante) no la mueve ni la agrega: ve «ya estás en la mesa 7 de La
Ceiba». Queda libre con el pago validado, la mesa limpia o liberada, si el personal la quita o
si ella misma sale sin cargos validados. Sólo se conoce la cookie: no es seguridad (AC-34.5).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import Invitado, emitir_token_invitado, verificar_token_invitado
from app.db.models import (
    Comanda,
    ComandaOrden,
    EstadoComanda,
    ItemOrden,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Restaurante,
    SesionGrupal,
)
from app.services import mesas, orden
from app.services import sesion as servicio_sesion
from tests.entrada_pruebas import escanear, poner_estado_miembro, poner_estado_sesion, valor_de
from tests.invitado_pruebas import P, con_token


@pytest.fixture
async def ana(
    cliente: AsyncClient,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> dict[str, Any]:
    """Ana en la mesa 7 de La Ceiba; la mesa 8 de La Ceiba y la 1 de El Faro, libres."""
    ceiba = await fabrica_restaurante(nombre="La Ceiba")
    faro = await fabrica_restaurante(nombre="El Faro")
    siete = await fabrica_mesa(ceiba, numero=7)
    ocho = await fabrica_mesa(ceiba, numero=8)
    uno = await fabrica_mesa(faro, numero=1)
    categoria = await fabrica_categoria(ceiba)
    platillo = await fabrica_platillo(ceiba, categoria, nombre="Hamburguesa")
    respuesta = await escanear(cliente, siete.codigo_publico)
    token = valor_de(respuesta, "carta_invitado")
    assert token
    return {
        "token": token,
        "invitado": verificar_token_invitado(token),
        "siete": siete.codigo_publico,
        "ocho": ocho.codigo_publico,
        "ocho_id": ocho.id,
        "otro_restaurante": uno.codigo_publico,
        "platillo_id": platillo.id,
        "restaurante_id": ceiba.id,
    }


async def _sesiones_de_mesa(sesion: AsyncSession, mesa_id: UUID) -> int:
    return int(
        await sesion.scalar(
            select(func.count()).select_from(SesionGrupal).where(SesionGrupal.mesa_id == mesa_id)
        )
        or 0
    )


@pytest.mark.ac("AC-34.1")
@pytest.mark.parametrize("destino", ["ocho", "otro_restaurante"])
async def test_ana_escanea_otra_mesa_y_no_se_mueve(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any], destino: str
) -> None:
    respuesta = await escanear(cliente, ana[destino], invitado=ana["token"], alias="Ana")
    assert respuesta.status_code == 409
    error = respuesta.json()["error"]
    assert error["codigo"] == "YA_EN_OTRA_MESA"
    assert error["mensaje"] == "Ya estás en la mesa 7 de La Ceiba."
    # La salida de regreso: su mesa y su restaurante (el `slug` para el menú).
    assert error["detalles"]["mesa_numero"] == 7
    assert error["detalles"]["restaurante"]["nombre"] == "La Ceiba"
    assert valor_de(respuesta, "carta_invitado") is None
    assert valor_de(respuesta, "carta_solicitud") is None
    # No se creó nada en la mesa destino ni se tocó a Ana.
    assert await _sesiones_de_mesa(sesion, ana["ocho_id"]) == 0
    miembro = await sesion.get(MiembroSesion, ana["invitado"].miembro_id, populate_existing=True)
    assert miembro is not None and miembro.estado == "activo"
    assert miembro.sesion_id == ana["invitado"].sesion_id
    # Volver a la suya sigue funcionando.
    vuelve = await escanear(cliente, ana["siete"], invitado=ana["token"])
    assert vuelve.status_code == 200
    assert vuelve.json()["miembro"]["id"] == str(ana["invitado"].miembro_id)


@pytest.mark.ac("AC-34.1")
async def test_sin_cargos_el_409_dice_que_puede_cambiarse_y_trae_el_codigo_de_su_mesa(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """T-4.16: «Seguir en la mesa 7» (el código de **su** mesa) y «Cambiarme a esta mesa»."""
    await orden.agregar(sesion, ana["invitado"], ana["platillo_id"])  # armando: no es un cargo
    respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    detalles = respuesta.json()["error"]["detalles"]
    assert detalles["puede_cambiarse"] is True
    assert detalles["codigo_mesa"] == ana["siete"]
    assert detalles["codigo_mesa"] != ana["ocho"]


@pytest.mark.ac("AC-34.1")
@pytest.mark.parametrize(
    "estado", [EstadoComanda.abierta, EstadoComanda.atendida, EstadoComanda.servida]
)
async def test_con_cargos_el_409_dice_que_no_puede_cambiarse(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any], estado: EstadoComanda
) -> None:
    await _comanda_de(sesion, ana, estado)
    respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    detalles = respuesta.json()["error"]["detalles"]
    assert detalles["puede_cambiarse"] is False
    assert detalles["codigo_mesa"] == ana["siete"]


@pytest.mark.ac("AC-34.1")
async def test_puede_cambiarse_coincide_con_lo_que_salir_decide(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """Quien puede cambiarse sale con 204 (y queda libre para la 8)."""
    antes = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert antes.json()["error"]["detalles"]["puede_cambiarse"] is True
    assert (
        await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    ).status_code == 204
    await _libre(cliente, ana)


@pytest.mark.ac("AC-34.1")
@pytest.mark.parametrize("estado", [EstadoComanda.abierta, EstadoComanda.atendida])
async def test_quien_no_puede_cambiarse_recibe_el_409_de_salir(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any], estado: EstadoComanda
) -> None:
    """Lado negativo (T-4.16, G7b): la pista y `salir` dicen lo mismo."""
    await _comanda_de(sesion, ana, estado)
    antes = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert antes.json()["error"]["detalles"]["puede_cambiarse"] is False
    salir = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert salir.status_code == 409
    assert salir.json()["error"]["codigo"] == "CARGOS_SIN_PAGAR"


@pytest.mark.ac("AC-34.1")
async def test_la_pista_de_puede_cambiarse_no_toma_candados_sobre_la_comanda(
    cliente: AsyncClient,
    sesion: AsyncSession,
    conexion_pruebas: Any,
    ana: dict[str, Any],
) -> None:
    """G7c: el escaneo que da el 409 no lleva `FOR SHARE` ni `FOR UPDATE` sobre `comanda`
    (un candado nuevo sobre la otra sesión abriría un orden de candados nuevo)."""
    await _comanda_de(sesion, ana, EstadoComanda.atendida)
    sentencias: list[str] = []

    def _anotar(conn: Any, cursor: Any, statement: str, *resto: Any) -> None:
        sentencias.append(statement)

    event.listen(conexion_pruebas.sync_connection, "before_cursor_execute", _anotar)
    try:
        respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    finally:
        event.remove(conexion_pruebas.sync_connection, "before_cursor_execute", _anotar)
    assert respuesta.json()["error"]["codigo"] == "YA_EN_OTRA_MESA"
    sobre_comanda = [q for q in sentencias if "FROM comanda" in q or "JOIN comanda" in q]
    assert sobre_comanda, "la pista debe leer las comandas"
    assert not [q for q in sobre_comanda if " FOR SHARE" in q or " FOR UPDATE" in q]


@pytest.mark.ac("AC-34.1")
async def test_si_el_codigo_se_regenero_despues_de_entrar_el_409_no_lo_trae(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """G1: Ana entró con el código viejo; el dueño regenera el de la 7. El vigente no es el que
    ella escaneó (y daría una identidad nueva a quien lo reciba): el 409 no lo trae."""
    mesa_id = await sesion.scalar(
        select(SesionGrupal.mesa_id).where(SesionGrupal.id == ana["invitado"].sesion_id)
    )
    assert mesa_id is not None
    await mesas.regenerar_codigo(sesion, mesa_id, ana["restaurante_id"])
    respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    detalles = respuesta.json()["error"]["detalles"]
    assert detalles["codigo_mesa"] is None
    assert detalles["puede_cambiarse"] is True
    assert detalles["mesa_numero"] == 7


@pytest.mark.ac("AC-34.1")
async def test_quien_entro_despues_de_regenerar_recibe_el_codigo_nuevo(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    mesa_id = await sesion.scalar(
        select(SesionGrupal.mesa_id).where(SesionGrupal.id == ana["invitado"].sesion_id)
    )
    assert mesa_id is not None
    nueva = await mesas.regenerar_codigo(sesion, mesa_id, ana["restaurante_id"])
    beto = valor_de(await escanear(cliente, nueva.codigo_publico), "carta_invitado")
    assert beto
    respuesta = await escanear(cliente, ana["ocho"], invitado=beto)
    assert respuesta.json()["error"]["detalles"]["codigo_mesa"] == nueva.codigo_publico


@pytest.mark.ac("AC-34.1")
async def test_el_retirado_y_el_pase_caducado_entran_sin_ver_el_codigo_de_la_otra_mesa(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """G7f: ninguno recibe un 409, así que el código de la 7 no aparece en el cuerpo."""
    caducado = emitir_token_invitado(
        Invitado(
            ana["invitado"].miembro_id, ana["invitado"].sesion_id, ana["invitado"].restaurante_id
        ),
        ahora=datetime.now(UTC) - timedelta(hours=25),
    )
    con_pase_caducado = await escanear(cliente, ana["ocho"], invitado=caducado)
    assert con_pase_caducado.status_code == 200
    assert ana["siete"] not in con_pase_caducado.text
    assert (
        await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    ).status_code == 204
    retirado = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert retirado.status_code == 200
    assert ana["siete"] not in retirado.text


@pytest.mark.ac("AC-34.1")
async def test_sin_cookie_de_esa_mesa_el_codigo_de_la_otra_no_sale(
    cliente: AsyncClient, ana: dict[str, Any]
) -> None:
    """La pista nunca llega a quien no es miembro: una persona nueva entra y no ve el código."""
    privada = await escanear(cliente, ana["ocho"])
    assert privada.status_code == 200
    assert ana["siete"] not in privada.text


@pytest.mark.ac("AC-34.2")
async def test_con_la_cuenta_cerrada_sin_pagar_sigue_el_aviso(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    await poner_estado_miembro(sesion, ana["invitado"].miembro_id, "cuenta_cerrada")
    respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert respuesta.json()["error"]["codigo"] == "YA_EN_OTRA_MESA"
    await poner_estado_sesion(sesion, ana["invitado"].sesion_id, "cuenta_cerrada")
    respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert respuesta.json()["error"]["codigo"] == "YA_EN_OTRA_MESA"


async def _libre(cliente: AsyncClient, ana: dict[str, Any]) -> None:
    respuesta = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert respuesta.status_code == 200, respuesta.json()
    assert respuesta.json()["miembro"]["rol"] == "host"


@pytest.mark.ac("AC-34.3")
@pytest.mark.parametrize("estado", ["pagada", "retirado", "flotante"])
async def test_con_el_pago_validado_o_quitada_por_el_personal_entra_normal(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any], estado: str
) -> None:
    await poner_estado_miembro(sesion, ana["invitado"].miembro_id, estado)
    await _libre(cliente, ana)


@pytest.mark.ac("AC-34.3")
@pytest.mark.parametrize("liberada_sin_pago", [False, True])
async def test_con_la_mesa_limpia_o_liberada_entra_normal(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any], liberada_sin_pago: bool
) -> None:
    await sesion.execute(
        update(SesionGrupal)
        .where(SesionGrupal.id == ana["invitado"].sesion_id)
        .values(estado="cerrada", fin=datetime.now(UTC), liberada_sin_pago=liberada_sin_pago)
    )
    await sesion.commit()
    await _libre(cliente, ana)


@pytest.mark.ac("AC-34.4")
async def test_sin_pedidos_ana_sale_de_la_mesa_y_queda_libre(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    # Algo en armando no es un cargo validado.
    await orden.agregar(sesion, ana["invitado"], ana["platillo_id"])
    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert respuesta.status_code == 204
    assert respuesta.headers["cache-control"] == "private, no-store"
    miembro = await sesion.get(MiembroSesion, ana["invitado"].miembro_id, populate_existing=True)
    assert miembro is not None and miembro.estado == "retirado"
    assert miembro.retirado_en is not None
    pasos = (
        await sesion.scalars(
            select(MarcaCiclo.paso).where(
                MarcaCiclo.miembro_id == miembro.id, MarcaCiclo.autor == "comensal"
            )
        )
    ).all()
    assert sorted(pasos) == ["comensal_retirado", "primer_escaneo"]
    # Repetirlo no cambia nada; ya está libre para la mesa 8.
    otra_vez = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert otra_vez.status_code == 204
    await _libre(cliente, ana)


async def _comanda_de(
    sesion: AsyncSession,
    ana: dict[str, Any],
    estado: EstadoComanda,
    *,
    secuencia: int = 1,
    invitado: Any = None,
) -> None:
    """La orden de Ana (o de `invitado`) enviada en una comanda en `estado` (lo hará T-3.2 al
    confirmar)."""
    invitado = invitado or ana["invitado"]
    await orden.agregar(sesion, invitado, ana["platillo_id"])
    orden_id = await sesion.scalar(
        select(OrdenPersonal.id).where(
            OrdenPersonal.miembro_id == invitado.miembro_id, OrdenPersonal.estado == "armando"
        )
    )
    await sesion.execute(
        update(OrdenPersonal)
        .where(OrdenPersonal.id == orden_id)
        .values(estado="enviada", bloqueada=True, total=Decimal("100.00"))
    )
    grupal = await sesion.get(SesionGrupal, invitado.sesion_id)
    assert grupal is not None
    ahora = datetime.now(UTC)
    comanda = Comanda(
        restaurante_id=invitado.restaurante_id,
        mesa_id=grupal.mesa_id,
        sesion_id=invitado.sesion_id,
        secuencia=secuencia,
        estado=estado,
        atendida_en=ahora if estado != EstadoComanda.abierta else None,
        servida_en=ahora if estado == EstadoComanda.servida else None,
    )
    sesion.add(comanda)
    await sesion.flush()
    sesion.add(ComandaOrden(comanda_id=comanda.id, orden_id=orden_id))
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(invitado.sesion_id)


@pytest.mark.ac("AC-34.4")
@pytest.mark.parametrize("estado", [EstadoComanda.atendida, EstadoComanda.servida])
async def test_con_una_hamburguesa_validada_sin_pagar_ve_habla_con_la_ceiba(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any], estado: EstadoComanda
) -> None:
    await _comanda_de(sesion, ana, estado)
    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert respuesta.status_code == 409
    error = respuesta.json()["error"]
    assert error["codigo"] == "CARGOS_SIN_PAGAR"
    assert "habla con La Ceiba" in error["mensaje"]
    assert error["detalles"]["restaurante"]["nombre"] == "La Ceiba"
    miembro = await sesion.get(MiembroSesion, ana["invitado"].miembro_id, populate_existing=True)
    assert miembro is not None and miembro.estado == "activo"
    # Con el pago validado ya no hay nada que pagar: queda libre sin salir.
    await poner_estado_miembro(sesion, ana["invitado"].miembro_id, "pagada")
    await _libre(cliente, ana)


@pytest.mark.ac("AC-34.4")
async def test_con_unos_tacos_en_una_ronda_que_nadie_atiende_no_sale(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """T-3.24 (enmienda del 6 de diciembre): un platillo enviado a cocina y sin servir también
    la detiene; si no, quedaba sin nadie que respondiera por él. Reescribe la prueba de T-3.10
    que la dejaba salir con la comanda `abierta`."""
    await _comanda_de(sesion, ana, EstadoComanda.abierta)
    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert respuesta.status_code == 409
    error = respuesta.json()["error"]
    assert error["codigo"] == "CARGOS_SIN_PAGAR"
    assert error["mensaje"] == "Tienes platillos por servir; habla con La Ceiba."
    assert error["detalles"]["restaurante"]["nombre"] == "La Ceiba"
    miembro = await sesion.get(MiembroSesion, ana["invitado"].miembro_id, populate_existing=True)
    assert miembro is not None and miembro.estado == "activo"
    assert miembro.retirado_en is None


@pytest.mark.ac("AC-34.4")
@pytest.mark.parametrize("estado", [EstadoComanda.abierta, EstadoComanda.atendida])
@pytest.mark.parametrize("ana_arma", [False, True])
async def test_los_platillos_de_beto_no_detienen_a_ana(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ana: dict[str, Any],
    estado: EstadoComanda,
    ana_arma: bool,
) -> None:
    """Ronda de revisión, B1: sólo cuenta lo que Ana responde (`reparto_cargo`). Beto tiene
    platillos vigentes en una comanda sin servir; Ana no tiene ninguno en ella (sin orden o con
    la suya en `armando`) y sale."""
    beto_token = valor_de(await escanear(cliente, ana["siete"]), "carta_invitado")
    assert beto_token
    beto = verificar_token_invitado(beto_token)
    await _comanda_de(sesion, ana, estado, invitado=beto)
    if ana_arma:
        await orden.agregar(sesion, ana["invitado"], ana["platillo_id"])
    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert respuesta.status_code == 204, respuesta.json()
    miembro = await sesion.get(MiembroSesion, ana["invitado"].miembro_id, populate_existing=True)
    assert miembro is not None and miembro.estado == "retirado"
    # Beto, en cambio, no sale.
    de_beto = await cliente.post(f"{P}/mesa/salir", headers=con_token(beto_token))
    assert de_beto.status_code == 409


@pytest.mark.ac("AC-34.4")
async def test_con_lo_validado_y_lo_sin_empezar_el_mensaje_dice_por_pagar(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    await _comanda_de(sesion, ana, EstadoComanda.servida)
    await _comanda_de(sesion, ana, EstadoComanda.abierta, secuencia=2)
    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert respuesta.status_code == 409
    assert respuesta.json()["error"]["mensaje"] == "Tienes consumo por pagar; habla con La Ceiba."


@pytest.mark.ac("AC-34.4")
async def test_una_comanda_cancelada_no_la_detiene(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    await _comanda_de(sesion, ana, EstadoComanda.cancelada)
    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert respuesta.status_code == 204, respuesta.json()


@pytest.mark.ac("AC-34.4")
async def test_salir_sin_cookie_es_401_y_de_una_mesa_cerrada_410(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    assert (await cliente.post(f"{P}/mesa/salir")).status_code == 401
    await sesion.execute(
        update(SesionGrupal)
        .where(SesionGrupal.id == ana["invitado"].sesion_id)
        .values(estado="cerrada", fin=datetime.now(UTC))
    )
    await sesion.commit()
    cerrada = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert cerrada.status_code == 410


@pytest.mark.ac("AC-34.5")
async def test_beto_en_una_pestana_privada_entra_como_persona_nueva(
    cliente: AsyncClient, ana: dict[str, Any]
) -> None:
    """El control real son los cargos sin validar, no la cookie: sin ella, persona nueva. Y
    el aviso no se presenta como seguridad."""
    bloqueada = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    texto = bloqueada.json()["error"]["mensaje"].lower()
    assert "segur" not in texto and "bloque" not in texto
    privada = await escanear(cliente, ana["ocho"])
    assert privada.status_code == 200
    assert privada.json()["miembro"]["id"] != str(ana["invitado"].miembro_id)


@pytest.mark.ac("AC-34.4")
async def test_si_beto_era_el_ultimo_que_faltaba_al_salir_sale_la_comanda_de_ana(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """Ronda 1 (AC-12.1): Ana confirmó y sólo faltaba Beto, que armaba algo y sale de la mesa.
    La comanda sale con la orden de Ana y nunca con la de Beto, que no estaba confirmada."""
    beto_resp = await escanear(cliente, ana["siete"])
    beto_token = valor_de(beto_resp, "carta_invitado")
    assert beto_token
    beto = verificar_token_invitado(beto_token)
    await orden.agregar(sesion, ana["invitado"], ana["platillo_id"])
    await orden.agregar(sesion, beto, ana["platillo_id"])
    confirmacion = await orden.confirmar(sesion, ana["invitado"])
    assert confirmacion.comanda_id is None  # falta Beto
    sesion_id = ana["invitado"].sesion_id

    respuesta = await cliente.post(f"{P}/mesa/salir", headers=con_token(beto_token))
    assert respuesta.status_code == 204
    comandas = (
        await sesion.scalars(
            select(Comanda)
            .where(Comanda.sesion_id == sesion_id)
            .execution_options(populate_existing=True)
        )
    ).all()
    assert len(comandas) == 1
    enviadas = (
        await sesion.execute(
            select(OrdenPersonal.miembro_id, OrdenPersonal.estado)
            .join(ComandaOrden, ComandaOrden.orden_id == OrdenPersonal.id)
            .where(ComandaOrden.comanda_id == comandas[0].id)
            .execution_options(populate_existing=True)
        )
    ).all()
    assert [tuple(f) for f in enviadas] == [(ana["invitado"].miembro_id, "enviada")]
    de_beto = await sesion.scalar(
        select(OrdenPersonal.estado)
        .where(OrdenPersonal.miembro_id == beto.miembro_id)
        .execution_options(populate_existing=True)
    )
    assert de_beto == "armando"


# ---------------------------------------------------------------------------
# Ronda de revisión (C5, C7)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.1")
async def test_si_la_mesa_de_ana_se_da_de_baja_puede_escanear_otra(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    await sesion.execute(
        update(Mesa).where(Mesa.codigo_publico == ana["siete"]).values(activa=False)
    )
    await sesion.commit()
    r = await escanear(cliente, ana["ocho"], invitado=ana["token"])
    assert r.status_code == 200, r.json()


@pytest.mark.ac("AC-34.4")
@pytest.mark.parametrize("atendida", [False, True])
async def test_un_item_cancelado_por_el_personal_no_impide_salir(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ana: dict[str, Any],
    fabrica_personal: Any,
    atendida: bool,
) -> None:
    """Con la comanda sin servir (T-3.24) o ya atendida, un ítem cancelado no la detiene."""
    restaurante = await sesion.get(Restaurante, ana["restaurante_id"])
    persona_id = (await fabrica_personal(restaurante)).id
    await _comanda_de(sesion, ana, EstadoComanda.abierta)
    await sesion.execute(
        update(ItemOrden).values(
            estado="cancelado_personal",
            cancelado_en=datetime.now(UTC),
            cancelado_por_personal_id=persona_id,
        )
    )
    if atendida:
        await sesion.execute(
            update(Comanda).values(estado=EstadoComanda.atendida, atendida_en=datetime.now(UTC))
        )
    await sesion.commit()
    servicio_sesion.cache_estados.vaciar()
    r = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana["token"]))
    assert r.status_code == 204, r.json()


@pytest.mark.ac("AC-34.4")
async def test_salir_con_la_orden_confirmada_no_deja_cargos_sin_responsable(
    cliente: AsyncClient, sesion: AsyncSession, ana: dict[str, Any]
) -> None:
    """Micro-ronda, A2: Luis confirma, sale antes que Ana y su orden vuelve a `armando`, como
    «Deshacer confirmación»: la comanda de la ronda 1 lleva sólo lo de Ana y nada queda sin
    responsable en la cuenta de la mesa."""
    luis_resp = await escanear(cliente, ana["siete"])
    luis_token = valor_de(luis_resp, "carta_invitado")
    assert luis_token
    luis = verificar_token_invitado(luis_token)
    await orden.agregar(sesion, ana["invitado"], ana["platillo_id"])
    await orden.agregar(sesion, luis, ana["platillo_id"])
    assert (await orden.confirmar(sesion, luis)).comanda_id is None  # falta Ana
    salir = await cliente.post(f"{P}/mesa/salir", headers=con_token(luis_token))
    assert salir.status_code == 204
    comanda_id = (await orden.confirmar(sesion, ana["invitado"])).comanda_id
    assert comanda_id is not None
    enviadas = (
        await sesion.scalars(
            select(OrdenPersonal.miembro_id)
            .join(ComandaOrden, ComandaOrden.orden_id == OrdenPersonal.id)
            .where(ComandaOrden.comanda_id == comanda_id)
        )
    ).all()
    assert list(enviadas) == [ana["invitado"].miembro_id]
    de_luis = await sesion.scalar(
        select(OrdenPersonal)
        .where(OrdenPersonal.miembro_id == luis.miembro_id)
        .execution_options(populate_existing=True)
    )
    assert de_luis is not None
    assert (de_luis.estado, de_luis.bloqueada, de_luis.confirmada_en) == ("armando", False, None)
    consumo = await orden.consumo_por_miembro(sesion, ana["invitado"].sesion_id)
    assert consumo.sin_responsable_centavos == 0, consumo
