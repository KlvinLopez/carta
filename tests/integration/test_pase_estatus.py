"""T-3.12: pase, estatus y recordatorio (Spec 001, US-30; ADR-017 punto 4; ADR-018).

- El pase del comensal no tiene vigencia fija: caduca tras 24 h **sin usarse** y cada uso lo
  renueva (AC-30.1, AC-30.5); la mesa limpia lo deja sin efecto (AC-30.4); quien vuelve con el
  pase caducado entra como persona nueva y su cuenta anterior queda flotante (AC-30.5).
- La hora de la **última acción** la pone el servidor y la entregan `GET /p/sesion` y
  `GET /op/mesas` (AC-30.6, AC-40.9); reanudar no es una acción. Los minutos, el color y el
  recordatorio los calcula el teléfono (T-3.16): ningún reloj del servidor avisa ni cambia nada.
- «Todo bien con la mesa» cuenta como acción (AC-30.7; sólo el servicio, la ruta es de T-3.11).
- Con la mesa 2 h en rojo quien no es miembro deja solicitud; la mesa no cambia (AC-30.9).
- El cierre de 3 h ya no existe (T-3.18): `tests/integration/test_sin_cierre_inactividad.py`.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import (
    RENOVAR_PASE_TRAS,
    Invitado,
    emitir_token_invitado,
    verificar_token_invitado,
)
from app.db.models import (
    AjusteRestaurante,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Platillo,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
)
from app.services import ciclo, entrada, orden
from app.services import sesion as servicio_sesion
from tests.ciclo_pruebas import de_personal, mesa_con_ronda, servir_comandas
from tests.conftest import Fabrica
from tests.entrada_pruebas import escanear, valor_de
from tests.invitado_pruebas import P, con_token, estado
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"


def _invitado(cuerpo: dict[str, Any]) -> Invitado:
    return Invitado(
        UUID(cuerpo["miembro"]["id"]),
        UUID(cuerpo["sesion"]["id"]),
        UUID(cuerpo["sesion"]["restaurante"]["id"]),
    )


async def _entrar(cliente: AsyncClient, mesa: Mesa, token: str | None = None) -> dict[str, Any]:
    respuesta = await escanear(cliente, mesa.codigo_publico, invitado=token)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo: dict[str, Any] = respuesta.json()
    cuerpo["token"] = valor_de(respuesta, "carta_invitado")
    return cuerpo


def _pase_de_hace(invitado: Invitado, antiguedad: timedelta) -> str:
    return emitir_token_invitado(invitado, ahora=datetime.now(UTC) - antiguedad)


async def _ultima_accion(sesion: AsyncSession, sesion_id: UUID) -> datetime:
    return (await servicio_sesion.ultimas_acciones(sesion, [sesion_id]))[sesion_id]


async def _sin_acciones_desde(sesion: AsyncSession, sesion_id: UUID, hace: timedelta) -> None:
    """La mesa lleva `hace` sin acciones (la actividad también, como si nadie hubiera tocado nada)."""
    momento = datetime.now(UTC) - hace
    await sesion.execute(
        update(SesionGrupal)
        .where(SesionGrupal.id == sesion_id)
        .values(ultima_actividad_en=momento, ultima_accion_en=momento)
    )
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)


async def _miembro(sesion: AsyncSession, miembro_id: UUID) -> MiembroSesion:
    fila = await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == miembro_id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


# ---------------------------------------------------------------------------
# AC-30.1 · sin vigencia fija: usarlo lo renueva
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.1")
async def test_un_pase_usado_a_las_21_sigue_valiendo_a_las_00_45(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """Ana entró a las 21:00 y vuelve a las 00:45 (3 h 45 después; el pase viejo de 6 h también
    valía, pero ya no hay tope fijo): es la misma Ana con su cuenta intacta. La mesa siguió con
    actividad de los demás (ningún reloj cierra la mesa, T-3.18)."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    pase_de_las_21 = _pase_de_hace(yo, timedelta(hours=3, minutes=45))
    otra_vez = await _entrar(cliente, mesa, pase_de_las_21)
    assert otra_vez["miembro"]["id"] == ana["miembro"]["id"]
    leida = await estado(cliente, pase_de_las_21)
    assert leida.status_code == 200
    assert leida.json()["yo"] == ana["miembro"]["id"]


@pytest.mark.ac("AC-30.1", "AC-01.2")
async def test_usar_el_pase_lo_renueva_y_vuelve_a_aguantar_24_horas(
    cliente: AsyncClient, mesa: Mesa
) -> None:
    """Un pase de hace 20 h se usa (una lectura del sondeo, incluso un 304) y recibe uno nuevo
    con la hora de ahora: 24 h sin usarse cuentan desde el último uso, no desde la entrada."""
    ana = await _entrar(cliente, mesa)
    viejo = _pase_de_hace(_invitado(ana), timedelta(hours=20))
    primera = await estado(cliente, viejo)
    assert primera.status_code == 200
    renovado = valor_de(primera, "carta_invitado")
    assert renovado is not None
    nuevo = verificar_token_invitado(renovado)
    assert nuevo == _invitado(ana)
    assert nuevo.usado_en is not None
    assert datetime.now(UTC) - nuevo.usado_en < timedelta(minutes=1)
    # También el 304: usar el pase es usarlo aunque no cambie nada.
    etag = primera.headers["etag"]
    sin_cambios = await estado(cliente, viejo, **{"If-None-Match": etag})
    assert sin_cambios.status_code == 304
    assert valor_de(sin_cambios, "carta_invitado") is not None


@pytest.mark.ac("AC-30.1")
async def test_un_pase_reciente_no_se_reemite_en_cada_peticion(
    cliente: AsyncClient, mesa: Mesa
) -> None:
    ana = await _entrar(cliente, mesa)
    respuesta = await estado(cliente, ana["token"])
    assert respuesta.status_code == 200
    assert valor_de(respuesta, "carta_invitado") is None
    casi = _pase_de_hace(_invitado(ana), RENOVAR_PASE_TRAS + timedelta(seconds=5))
    assert valor_de(await estado(cliente, casi), "carta_invitado") is not None


@pytest.mark.ac("AC-30.4")
async def test_un_error_no_renueva_el_pase(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, fabrica_personal: Fabrica
) -> None:
    """Con la mesa cerrada `GET /p/sesion` da 410 y no hay pase nuevo: lo que no vale no se
    alarga."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    await ciclo.liberar(sesion, yo.restaurante_id, yo.sesion_id, de_personal(persona.id))
    viejo = _pase_de_hace(yo, timedelta(hours=2))
    respuesta = await estado(cliente, viejo)
    assert respuesta.status_code == 410
    assert valor_de(respuesta, "carta_invitado") is None


# ---------------------------------------------------------------------------
# AC-30.3 · el teléfono bloqueado no es una salida
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.3")
async def test_el_telefono_bloqueado_no_saca_a_beto_de_la_mesa(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """Beto no usa su pase desde hace 23 h (teléfono bloqueado o app cerrada): sigue en la lista
    con su cuenta y, al volver, es el mismo Beto. Nada en el servidor lo vigila."""
    beto = await _entrar(cliente, mesa)
    marisol = await _entrar(cliente, mesa)
    beto_yo = _invitado(beto)
    lista = (await estado(cliente, marisol["token"])).json()
    assert beto["miembro"]["id"] in {m["id"] for m in lista["miembros"]}
    assert lista["total_miembros"] == 2
    bloqueado = _pase_de_hace(beto_yo, timedelta(hours=23))
    vuelve = await _entrar(cliente, mesa, bloqueado)
    assert vuelve["miembro"]["id"] == beto["miembro"]["id"]
    assert (await _miembro(sesion, beto_yo.miembro_id)).estado == "activo"


# ---------------------------------------------------------------------------
# AC-30.4 · la mesa limpia deja sin efecto los pases
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.4")
async def test_con_la_mesa_limpia_el_pase_viejo_entra_a_una_sesion_nueva(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """La mesa 7 se limpia a las 23:50; Ana abre su QR con su teléfono viejo (el pase todavía
    no caduca): entra como comensal nuevo en una sesión nueva y su pase viejo ya no lee nada."""
    restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
    persona = await fabrica_personal(restaurante)
    autor = de_personal(persona.id)
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await orden.agregar(sesion, yo, platillo.id)
    await orden.confirmar(sesion, yo)
    await servir_comandas(sesion, yo.sesion_id)
    await ciclo.cerrar_cuentas_de_la_mesa(sesion, mesa.restaurante_id, yo.sesion_id, autor)
    await ciclo.validar_pago(sesion, mesa.restaurante_id, yo.sesion_id, yo.miembro_id, autor)
    await ciclo.mesa_limpia(sesion, mesa.restaurante_id, yo.sesion_id, autor)

    viejo = ana["token"]
    assert verificar_token_invitado(viejo) == yo  # la firma y la vigencia siguen bien
    assert (await estado(cliente, viejo)).status_code == 410
    nueva = await _entrar(cliente, mesa, viejo)
    assert nueva["sesion"]["id"] != ana["sesion"]["id"]
    assert nueva["miembro"]["id"] != ana["miembro"]["id"]
    assert nueva["miembro"]["alias"] == "Comensal 1"


# ---------------------------------------------------------------------------
# AC-30.5 · 24 h sin usarse: persona nueva y la cuenta anterior flotante
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.5")
async def test_un_pase_sin_usar_25_horas_entra_como_comensal_3_y_su_cuenta_queda_flotante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    ana = await _entrar(cliente, mesa)
    beto = await _entrar(cliente, mesa)
    ana_yo = _invitado(ana)
    for invitado in (ana_yo, _invitado(beto)):
        await orden.agregar(sesion, invitado, platillo.id)
        await orden.confirmar(sesion, invitado)
    await servir_comandas(sesion, ana_yo.sesion_id)  # Ana responde por un platillo servido

    caducado = _pase_de_hace(ana_yo, timedelta(hours=25))
    vuelve = await _entrar(cliente, mesa, caducado)
    assert vuelve["sesion"]["id"] == ana["sesion"]["id"]
    assert vuelve["miembro"]["id"] != ana["miembro"]["id"]
    assert vuelve["miembro"]["alias"] == "Comensal 3"
    assert verificar_token_invitado(vuelve["token"]).miembro_id != ana_yo.miembro_id

    anterior = await _miembro(sesion, ana_yo.miembro_id)
    assert anterior.estado == "flotante"
    marca = await sesion.scalar(
        select(MarcaCiclo).where(
            MarcaCiclo.miembro_id == ana_yo.miembro_id, MarcaCiclo.paso == "comensal_flotante"
        )
    )
    assert marca is not None and marca.autor == "sistema"
    # El personal ve la cuenta anterior flotante: «mesa limpia» y «cuenta cerrada» la esperan.
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    cuentas = await ciclo.cuentas_de_la_sesion(
        sesion, ana_yo.sesion_id, restaurante_id=mesa.restaurante_id
    )
    assert cuentas[ana_yo.miembro_id].estado == "flotante"
    cabecera = await cabecera_de(sesion, persona)
    piso = await cliente.get(f"{OP}/mesas/{mesa.id}", headers=cabecera)
    assert piso.status_code == 200, piso.text
    # Y la mesa lo pinta sin ítems, fuera de «N de M listos».
    mesa_vista = (await estado(cliente, beto["token"])).json()
    flotante = next(m for m in mesa_vista["miembros"] if m["id"] == ana["miembro"]["id"])
    assert flotante["estado"] == "flotante" and flotante["items"] is None
    assert mesa_vista["total_miembros"] == 2  # Beto y la «Comensal 3»


@pytest.mark.ac("AC-30.5")
async def test_el_pase_caducado_ya_no_lee_la_mesa_y_no_se_renueva(
    cliente: AsyncClient, mesa: Mesa
) -> None:
    ana = await _entrar(cliente, mesa)
    caducado = _pase_de_hace(_invitado(ana), timedelta(hours=25))
    respuesta = await estado(cliente, caducado)
    assert respuesta.status_code == 401
    assert respuesta.json()["error"]["codigo"] == "TOKEN_EXPIRADO"
    assert valor_de(respuesta, "carta_invitado") is None


@pytest.mark.ac("AC-30.5")
async def test_al_quedar_flotante_su_orden_confirmada_no_detiene_la_ronda_de_los_demas(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Ana (ya con una comanda servida) confirmó la segunda ronda; Beto no. Su pase caduca y
    vuelve: su orden confirmada vuelve a `armando` (como al salir) y en cuanto Beto confirme,
    sale la comanda sin la de Ana."""
    ana = await _entrar(cliente, mesa)
    beto = await _entrar(cliente, mesa)
    ana_yo, beto_yo = _invitado(ana), _invitado(beto)
    for invitado in (ana_yo, beto_yo):
        await orden.agregar(sesion, invitado, platillo.id)
        await orden.confirmar(sesion, invitado)
    await servir_comandas(sesion, ana_yo.sesion_id)
    # Desde la 2.ª ronda sólo esperan las órdenes con algo: Beto pide antes de que Ana confirme.
    await orden.agregar(sesion, beto_yo, platillo.id)
    await orden.agregar(sesion, ana_yo, platillo.id)
    await orden.confirmar(sesion, ana_yo)

    await _entrar(cliente, mesa, _pase_de_hace(ana_yo, timedelta(hours=25)))
    viva = await sesion.scalar(
        select(OrdenPersonal)
        .where(
            OrdenPersonal.miembro_id == ana_yo.miembro_id,
            OrdenPersonal.estado.in_(("armando", "confirmada")),
        )
        .execution_options(populate_existing=True)
    )
    assert viva is not None and viva.estado == "armando"
    await orden.confirmar(sesion, beto_yo)
    rondas = (await estado(cliente, beto["token"])).json()["comandas"]
    assert len(rondas) == 2


@pytest.mark.ac("AC-30.5")
async def test_un_pase_caducado_de_otra_mesa_no_toca_esa_cuenta(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, fabrica_mesa: Fabrica
) -> None:
    """El pase caducado sólo suelta a su dueño en **su** mesa: escanear otra entra como nuevo y
    deja la cuenta de la primera como estaba (el personal la ve en su mesa).

    **Aceptado por escrito (T-3.18, decisión de la maestra a confirmar por Calvin):** Ana queda
    como miembro `activo` de la mesa A. Sólo ocurre si la sesión de A sigue viva más de 24 h
    después (el pase caduca a las 24 h sin uso), una mesa que el personal ve en rojo desde los
    40 min (AC-30.6) y donde, tras 2 h en rojo, el escaneo deja solicitud (AC-30.9), y el personal tiene «quitar» y «mandar la ronda» para que no detenga a nadie. Ningún
    reloj la limpia."""
    ana = await _entrar(cliente, mesa)
    otra = await fabrica_mesa(await sesion.get(Restaurante, mesa.restaurante_id))
    caducado = _pase_de_hace(_invitado(ana), timedelta(hours=25))
    await _entrar(cliente, otra, caducado)
    assert (await _miembro(sesion, UUID(ana["miembro"]["id"]))).estado == "activo"


@pytest.mark.ac("AC-30.5")
async def test_una_cuenta_cerrada_o_pagada_no_queda_flotante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """Si el personal ya cerró la cuenta de Ana, la lleva el personal: su pase caducado no la
    cambia (la mesa con la cuenta cerrada tampoco admite a una persona nueva, AC-29.5)."""
    ana = await _entrar(cliente, mesa)
    ana_yo = _invitado(ana)
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    await orden.agregar(sesion, ana_yo, platillo.id)
    await orden.confirmar(sesion, ana_yo)
    await servir_comandas(sesion, ana_yo.sesion_id)
    await ciclo.cerrar_cuentas_de_la_mesa(
        sesion, mesa.restaurante_id, ana_yo.sesion_id, de_personal(persona.id)
    )
    respuesta = await escanear(
        cliente, mesa.codigo_publico, invitado=_pase_de_hace(ana_yo, timedelta(hours=25))
    )
    assert respuesta.status_code == 409
    assert respuesta.json()["error"]["codigo"] == "MESA_CERRANDO_CUENTA"
    assert (await _miembro(sesion, ana_yo.miembro_id)).estado == "cuenta_cerrada"


@pytest.mark.ac("AC-30.5")
async def test_un_pase_manipulado_o_de_hace_mas_de_una_semana_no_suelta_a_nadie(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await _entrar(cliente, mesa)
    ana_yo = _invitado(ana)
    viejisimo = _pase_de_hace(ana_yo, timedelta(days=9))
    cabecera, carga, firma = _pase_de_hace(ana_yo, timedelta(hours=25)).split(".")
    manipulado = f"{cabecera}.{carga}.{firma[::-1]}"
    for pase in (viejisimo, manipulado):
        await _entrar(cliente, mesa, pase)
        assert (await _miembro(sesion, ana_yo.miembro_id)).estado == "activo"


# ---------------------------------------------------------------------------
# AC-30.6, AC-40.9 · la hora de la última acción la pone el servidor
# ---------------------------------------------------------------------------


async def _mesa_op(cliente: AsyncClient, cabecera: dict[str, str], mesa: Mesa) -> Any:
    respuesta = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    return cuerpo, next(m for m in cuerpo["mesas"] if m["id"] == str(mesa.id))


@pytest.mark.ac("AC-30.6", "AC-40.9")
async def test_el_personal_recibe_la_hora_de_la_ultima_accion_y_los_umbrales(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """Ultima acción a las 21:00 → el teléfono pinta amarillo a las 21:25 y rojo a las 21:45 con
    los umbrales que entrega el servidor (20 y 40 min en el piloto, por restaurante)."""
    restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=25))
    cuerpo, vista = await _mesa_op(cliente, cabecera, mesa)
    assert cuerpo["ajustes"] == {"amarillo_min": 20, "rojo_min": 40, "recordatorio_min": 30}
    hora = datetime.fromisoformat(vista["ultima_accion_en"])
    assert timedelta(minutes=24) < datetime.now(UTC) - hora < timedelta(minutes=26)
    # El comensal ve la misma hora.
    comensal = (await estado(cliente, ana["token"])).json()
    assert datetime.fromisoformat(comensal["ultima_accion_en"]) == hora
    # Un ajuste del restaurante cambia los umbrales que recibe el teléfono.
    await sesion.execute(
        update(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id == restaurante.id)
        .values(estatus_amarillo_min=15, estatus_rojo_min=30)
    )
    await sesion.commit()
    cuerpo, _ = await _mesa_op(cliente, cabecera, mesa)
    assert (cuerpo["ajustes"]["amarillo_min"], cuerpo["ajustes"]["rojo_min"]) == (15, 30)


@pytest.mark.ac("AC-30.6", "AC-40.9")
async def test_pedir_y_servir_son_acciones_y_reanudar_no(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
) -> None:
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=50))
    antes = await _ultima_accion(sesion, yo.sesion_id)
    etag = (await estado(cliente, ana["token"])).headers["etag"]

    # Reanudar (volver a abrir la app) mueve la actividad, no la acción, y
    # no cambia lo que ve la mesa (no despierta a nadie).
    await _entrar(cliente, mesa, ana["token"])
    assert await _ultima_accion(sesion, yo.sesion_id) == antes
    actividad = await sesion.scalar(
        select(SesionGrupal.ultima_actividad_en)
        .where(SesionGrupal.id == yo.sesion_id)
        .execution_options(populate_existing=True)
    )
    assert actividad is not None and actividad > antes + timedelta(minutes=40)
    servicio_sesion.cache_estados.invalidar(yo.sesion_id)
    assert (await estado(cliente, ana["token"])).headers["etag"] == etag

    # Pedir sí es una acción (en la misma transacción que el reanudar, también: el ajuste de
    # reanudar no se queda encendido).
    await orden.agregar(sesion, yo, platillo.id)
    despues_de_pedir = await _ultima_accion(sesion, yo.sesion_id)
    assert despues_de_pedir > antes + timedelta(minutes=40)

    # Servir es una acción del personal aunque no toque la sesión.
    await orden.confirmar(sesion, yo)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=50))
    servida = await _ultima_accion(sesion, yo.sesion_id)
    await servir_comandas(sesion, yo.sesion_id)
    assert await _ultima_accion(sesion, yo.sesion_id) > servida + timedelta(minutes=40)


@pytest.mark.ac("AC-40.9")
async def test_el_servidor_no_calcula_colores_y_su_version_no_depende_de_la_hora(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    """Ningún reloj del servidor avisa por tiempo: la versión de la línea (`ETag`) no cambia
    porque pasen minutos, y el cuerpo no trae estatus ni recordatorio, sólo la hora."""
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    cabecera = await cabecera_de(sesion, persona)
    ana = await _entrar(cliente, mesa)
    await _sin_acciones_desde(sesion, _invitado(ana).sesion_id, timedelta(minutes=45))
    primera = await cliente.get(f"{OP}/mesas", headers=cabecera)
    segunda = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert primera.headers["etag"] == segunda.headers["etag"]
    vista = next(m for m in primera.json()["mesas"] if m["id"] == str(mesa.id))
    assert not {"estatus", "color", "recordatorio", "minutos"} & set(vista)
    comensal = (await estado(cliente, ana["token"])).json()
    assert not {"estatus", "color", "recordatorio", "minutos"} & set(comensal)


# ---------------------------------------------------------------------------
# AC-30.7 · «todo bien con la mesa» cuenta como acción
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.7")
async def test_todo_bien_mueve_la_ultima_accion_y_cambia_la_version_del_piso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=31))
    antes = await cliente.get(f"{OP}/mesas", headers=cabecera)

    hora = await entrada.todo_bien(sesion, restaurante.id, yo.sesion_id, de_personal(persona.id))
    assert datetime.now(UTC) - hora < timedelta(minutes=1)
    assert await _ultima_accion(sesion, yo.sesion_id) == hora
    marca = await sesion.scalar(
        select(MarcaCiclo).where(
            MarcaCiclo.sesion_id == yo.sesion_id, MarcaCiclo.paso == "todo_bien"
        )
    )
    assert marca is not None
    assert (marca.autor, marca.autor_personal_id) == ("personal", persona.id)
    despues = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert despues.headers["etag"] != antes.headers["etag"]
    vista = next(m for m in despues.json()["mesas"] if m["id"] == str(mesa.id))
    assert datetime.fromisoformat(vista["ultima_accion_en"]) == hora
    # Sigue siendo la misma mesa: nada más cambió.
    grupal = await sesion.get(SesionGrupal, yo.sesion_id)
    assert grupal is not None and grupal.estado == "activa"


@pytest.mark.ac("AC-30.7")
async def test_todo_bien_de_otro_restaurante_es_404_y_de_una_mesa_cerrada_409(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    restaurante_id = mesa.restaurante_id
    ajeno = await fabrica_restaurante()
    intruso = await fabrica_personal(ajeno)
    ajeno_id, intruso_id = ajeno.id, intruso.id  # el `rollback()` del error expira las filas
    persona = await fabrica_personal(await sesion.get(Restaurante, restaurante_id))
    persona_id = persona.id
    for sesion_id in (yo.sesion_id, uuid4()):
        with pytest.raises(ErrorCarta) as error:
            await entrada.todo_bien(sesion, ajeno_id, sesion_id, de_personal(intruso_id))
        assert error.value.http == 404
    await ciclo.liberar(sesion, restaurante_id, yo.sesion_id, de_personal(persona_id))
    with pytest.raises(ErrorCarta) as error:
        await entrada.todo_bien(sesion, restaurante_id, yo.sesion_id, de_personal(persona_id))
    assert (error.value.http, error.value.codigo) == (409, "SESION_NO_VIGENTE")


# ---------------------------------------------------------------------------
# AC-30.9, AC-30.8 · 2 h en rojo: solicitud, y la mesa no cambia
# ---------------------------------------------------------------------------


async def _foto_de_la_mesa(sesion: AsyncSession, sesion_id: UUID) -> tuple[Any, ...]:
    grupal = await sesion.scalar(
        select(SesionGrupal)
        .where(SesionGrupal.id == sesion_id)
        .execution_options(populate_existing=True)
    )
    assert grupal is not None
    miembros = (
        await sesion.execute(
            select(MiembroSesion.id, MiembroSesion.estado).where(
                MiembroSesion.sesion_id == sesion_id
            )
        )
    ).all()
    return grupal.estado, grupal.ultima_accion_en, grupal.entrada_cerrada, sorted(miembros)


@pytest.mark.ac("AC-30.9", "AC-30.8")
async def test_con_dos_horas_en_rojo_un_no_miembro_deja_solicitud_y_la_mesa_sigue_igual(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """El mesero olvidó limpiar la mesa 7: lleva 40 min para entrar en rojo y 2 h más (2 h 41
    min sin acciones; ningún reloj cierra la mesa). Dos clientes escanean: no entran a la
    sesión de ayer, dejan una solicitud; nada de la mesa cambia."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(hours=2, minutes=41))
    antes = await _foto_de_la_mesa(sesion, yo.sesion_id)

    sin_alias = await escanear(cliente, mesa.codigo_publico)
    assert sin_alias.status_code == 409
    error = sin_alias.json()["error"]
    assert error["codigo"] == "SOLICITUD_NECESARIA"
    assert error["detalles"]["motivo"] == "rojo"
    con_alias = await escanear(cliente, mesa.codigo_publico, alias="Luis")
    assert con_alias.status_code == 202, con_alias.text
    assert con_alias.json()["motivo"] == "rojo"
    otro = await escanear(cliente, mesa.codigo_publico, alias="Sara")
    assert otro.status_code == 202
    solicitudes = (
        await sesion.scalars(select(SolicitudEntrada).where(SolicitudEntrada.mesa_id == mesa.id))
    ).all()
    assert {s.alias for s in solicitudes} == {"Luis", "Sara"}
    assert {s.sesion_id for s in solicitudes} == {yo.sesion_id}

    assert await _foto_de_la_mesa(sesion, yo.sesion_id) == antes
    # Un miembro sigue entrando directo (AC-01.4), sin mover la última acción.
    vuelve = await _entrar(cliente, mesa, ana["token"])
    assert vuelve["miembro"]["id"] == ana["miembro"]["id"]
    assert (await _foto_de_la_mesa(sesion, yo.sesion_id))[1] == antes[1]


@pytest.mark.ac("AC-30.9")
async def test_antes_de_las_dos_horas_en_rojo_se_entra_directo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await _entrar(cliente, mesa)
    await _sin_acciones_desde(sesion, _invitado(ana).sesion_id, timedelta(hours=2, minutes=39))
    nuevo = await _entrar(cliente, mesa)
    assert nuevo["sesion"]["id"] == ana["sesion"]["id"]


@pytest.mark.ac("AC-30.9")
async def test_las_dos_horas_en_rojo_son_un_ajuste_y_todo_bien_las_reinicia(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, fabrica_personal: Fabrica
) -> None:
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await sesion.execute(
        update(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id == mesa.restaurante_id)
        .values(rojo_aprobacion_min=30)
    )
    await sesion.commit()
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=75))  # 40 + 30 + 5
    rojo = await escanear(cliente, mesa.codigo_publico)
    assert rojo.json()["error"]["detalles"]["motivo"] == "rojo"
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    await entrada.todo_bien(sesion, mesa.restaurante_id, yo.sesion_id, de_personal(persona.id))
    assert (await _entrar(cliente, mesa))["sesion"]["id"] == ana["sesion"]["id"]


@pytest.mark.ac("AC-30.9")
async def test_una_solicitud_por_rojo_vence_si_la_mesa_deja_de_estar_en_rojo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, fabrica_personal: Fabrica
) -> None:
    """Luis dejó solicitud con la mesa en rojo; el mesero toca «todo bien» y Luis vuelve a
    escanear: ya no hace falta la solicitud, entra directo (AC-33.5)."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(hours=3) - timedelta(minutes=5))
    pendiente = await escanear(cliente, mesa.codigo_publico, alias="Luis")
    assert pendiente.status_code == 202
    pase = valor_de(pendiente, "carta_solicitud")
    otra_vez = await escanear(cliente, mesa.codigo_publico, alias="Luis", solicitud=pase)
    assert otra_vez.status_code == 202  # sigue en rojo: la misma solicitud
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    await entrada.todo_bien(sesion, mesa.restaurante_id, yo.sesion_id, de_personal(persona.id))
    entra = await escanear(cliente, mesa.codigo_publico, alias="Luis", solicitud=pase)
    assert entra.status_code == 200, entra.text


@pytest.mark.ac("AC-30.2", "AC-30.8")
async def test_el_reloj_no_cierra_una_mesa_con_la_cuenta_cerrada_ni_cambia_su_contenido(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """Sin reloj (T-3.18): una mesa con la cuenta cerrada 5 h sin acciones sigue igual, con todo
    en su lugar, después de una vuelta del trabajo periódico."""
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    tres = await mesa_con_ronda(sesion, mesa, platillo.id)
    await ciclo.cerrar_cuentas_de_la_mesa(
        sesion, mesa.restaurante_id, tres.sesion_id, de_personal(persona.id)
    )
    await _sin_acciones_desde(sesion, tres.sesion_id, timedelta(hours=5))
    antes = await _foto_de_la_mesa(sesion, tres.sesion_id)
    await servicio_sesion.cerrar_huerfanas(sesion)
    assert await _foto_de_la_mesa(sesion, tres.sesion_id) == antes


# ---------------------------------------------------------------------------
# Migración 0006 y su aviso
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.9")
async def test_toda_escritura_que_mueve_la_actividad_mueve_la_accion_salvo_con_el_ajuste(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    """El trigger de `0006`: mover `ultima_actividad_en` mueve `ultima_accion_en`; con
    `carta.sin_accion = 'si'` (reanudar) no; fijarla a mano gana."""
    await escanear_servicio(sesion, mesa)
    sesion_id = await sesion.scalar(select(SesionGrupal.id).where(SesionGrupal.mesa_id == mesa.id))
    tres = datetime.now(UTC) - timedelta(hours=3)
    await sesion.execute(
        text("UPDATE sesion_grupal SET ultima_accion_en = :t WHERE id = :s"),
        {"t": tres, "s": sesion_id},
    )
    assert await _accion_cruda(sesion, sesion_id) == tres  # fijarla a mano gana
    hace = datetime.now(UTC) - timedelta(hours=1)
    await sesion.execute(
        text("UPDATE sesion_grupal SET ultima_actividad_en = :h WHERE id = :s"),
        {"h": hace, "s": sesion_id},
    )
    assert await _accion_cruda(sesion, sesion_id) == hace
    await sesion.execute(text("SELECT set_config('carta.sin_accion', 'si', true)"))
    await sesion.execute(
        text("UPDATE sesion_grupal SET ultima_actividad_en = now() WHERE id = :s"),
        {"s": sesion_id},
    )
    assert await _accion_cruda(sesion, sesion_id) == hace
    await sesion.execute(text("SELECT set_config('carta.sin_accion', '', true)"))
    otra = datetime.now(UTC) - timedelta(hours=2)
    await sesion.execute(
        text(
            "UPDATE sesion_grupal SET ultima_actividad_en = now(), ultima_accion_en = :o "
            "WHERE id = :s"
        ),
        {"o": otra, "s": sesion_id},
    )
    assert await _accion_cruda(sesion, sesion_id) == otra
    await sesion.rollback()


async def escanear_servicio(sesion: AsyncSession, mesa: Mesa) -> None:
    await servicio_sesion.entrar(sesion, mesa.codigo_publico)


async def _accion_cruda(sesion: AsyncSession, sesion_id: UUID | None) -> datetime:
    valor = await sesion.scalar(
        text("SELECT ultima_accion_en FROM sesion_grupal WHERE id = :s"), {"s": sesion_id}
    )
    assert isinstance(valor, datetime)
    return valor


def test_las_cookies_del_comensal_van_en_la_cabecera() -> None:
    """Contraprueba del ayudante: sin token no manda cookie."""
    assert con_token(None) == {}
    assert P == "/api/v1/p"


# ---------------------------------------------------------------------------
# Ronda de revisión de la maestra
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.9", "AC-30.5")
@pytest.mark.parametrize("motivo", ["rojo", "entrada_cerrada"])
async def test_pase_caducado_que_deja_solicitud_no_saca_la_mesa_del_rojo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_personal: Fabrica,
    motivo: str,
) -> None:
    """A1: si la entrada de quien trae el pase caducado termina en solicitud, ni su cuenta ni la
    última acción se tocan: la mesa sigue en rojo y un extraño sigue dejando solicitud."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    if motivo == "entrada_cerrada":
        persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
        await entrada.cambiar_entrada(
            sesion, mesa.restaurante_id, yo.sesion_id, True, de_personal(persona.id)
        )
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(hours=2, minutes=50))
    antes = await _foto_de_la_mesa(sesion, yo.sesion_id)
    caducado = _pase_de_hace(yo, timedelta(hours=25))
    r = await escanear(cliente, mesa.codigo_publico, invitado=caducado, alias="Ana")
    assert r.status_code == 202, r.text
    assert r.json()["motivo"] == motivo
    assert await _foto_de_la_mesa(sesion, yo.sesion_id) == antes
    assert (await _miembro(sesion, yo.miembro_id)).estado == "activo"
    extrano = await escanear(cliente, mesa.codigo_publico)
    assert extrano.status_code == 409
    assert extrano.json()["error"]["codigo"] == "SOLICITUD_NECESARIA"


@pytest.mark.ac("AC-30.6")
async def test_la_ultima_accion_nunca_retrocede_al_mover_la_actividad(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    """B1: una escritura con una hora atrasada (otro worker, `entrar` que esperó el candado) no
    baja la última acción; fijarla a mano sí gana."""
    await escanear_servicio(sesion, mesa)
    sesion_id = await sesion.scalar(select(SesionGrupal.id).where(SesionGrupal.mesa_id == mesa.id))
    antes = await _accion_cruda(sesion, sesion_id)
    await sesion.execute(
        text(
            "UPDATE sesion_grupal SET ultima_actividad_en = now() - interval '2 hours' "
            "WHERE id = :s"
        ),
        {"s": sesion_id},
    )
    assert await _accion_cruda(sesion, sesion_id) == antes
    await sesion.rollback()


@pytest.mark.ac("AC-30.1")
async def test_lo_que_no_confirma_la_identidad_no_renueva_el_pase(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    """B2: `POST /p/eventos` (202), `salir` (204) y la línea de un retirado (200 con sólo `fin`)
    no alargan el pase."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    viejo = _pase_de_hace(yo, timedelta(hours=2))
    eventos = await cliente.post(
        f"{P}/eventos",
        json={"eventos": [{"tipo": "menu_view", "ocurrido_en": datetime.now(UTC).isoformat()}]},
        headers=con_token(viejo),
    )
    assert eventos.status_code == 202, eventos.text
    assert valor_de(eventos, "carta_invitado") is None
    sale = await cliente.post(f"{P}/mesa/salir", headers=con_token(viejo))
    assert sale.status_code == 204, sale.text
    assert valor_de(sale, "carta_invitado") is None
    linea = await cliente.get(f"{P}/sesion/eventos", headers=con_token(viejo))
    assert linea.status_code == 200
    assert "event: fin" in linea.text
    assert valor_de(linea, "carta_invitado") is None
    alias = await cliente.patch(f"{P}/miembro", json={"alias": "Ana"}, headers=con_token(viejo))
    assert alias.status_code == 200
    assert valor_de(alias, "carta_invitado") is None


@pytest.mark.parametrize("horas", [0, -1, 73, 10**9])
def test_las_horas_sin_uso_tienen_cotas(horas: int) -> None:
    """C3: 0 o negativo mataba el pase al instante; uno enorme desbordaba `datetime`."""
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError, match="INVITADO_SIN_USO_HORAS"):
        Settings(ENTORNO="pruebas", INVITADO_SIN_USO_HORAS=horas)


def test_fuera_de_pruebas_rige_el_del_adr() -> None:
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError, match="INVITADO_SIN_USO_HORAS"):
        Settings(ENTORNO="desarrollo", INVITADO_SIN_USO_HORAS=12)
    assert Settings(ENTORNO="desarrollo").INVITADO_SIN_USO_HORAS == 24


# ---------------------------------------------------------------------------
# Ronda de la maestra, parte 3 (lente de mutaciones)
# ---------------------------------------------------------------------------


async def _comandas_de(sesion: AsyncSession, sesion_id: UUID) -> list[Any]:
    return list(
        (
            await sesion.execute(
                text("SELECT id, secuencia FROM comanda WHERE sesion_id = :s ORDER BY secuencia"),
                {"s": sesion_id},
            )
        ).all()
    )


@pytest.mark.ac("AC-30.5")
async def test_al_soltar_el_pase_caducado_sale_la_ronda_que_lo_esperaba(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """B1 (mutación: soltar sin `enviar_si_todos_listos`). Ronda 1: Beto confirmó y la mesa
    espera a Ana, que no confirmó. Ana vuelve con su pase caducado y entra directo: al soltar
    su cuenta vieja la ronda sale en ese momento, con la orden de Beto, antes de que la «Comensal
    3» haga nada."""
    ana = await _entrar(cliente, mesa)
    beto = await _entrar(cliente, mesa)
    beto_yo = _invitado(beto)
    await orden.agregar(sesion, beto_yo, platillo.id)
    await orden.confirmar(sesion, beto_yo)
    assert await _comandas_de(sesion, beto_yo.sesion_id) == []  # espera a Ana

    vuelve = await _entrar(cliente, mesa, _pase_de_hace(_invitado(ana), timedelta(hours=25)))
    assert vuelve["miembro"]["alias"] == "Comensal 3"
    comandas = await _comandas_de(sesion, beto_yo.sesion_id)
    assert len(comandas) == 1
    ordenes = (
        (
            await sesion.execute(
                text(
                    "SELECT o.miembro_id FROM comanda_orden co JOIN orden_personal o ON o.id = co.orden_id WHERE co.comanda_id = :c"
                ),
                {"c": comandas[0][0]},
            )
        )
        .scalars()
        .all()
    )
    assert list(ordenes) == [beto_yo.miembro_id]


@pytest.mark.ac("AC-30.5", "AC-29.5")
async def test_si_soltar_el_pase_cierra_la_mesa_el_candado_deshace_todo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """B2 (mutación: soltar sin `evaluar_mesa`). Beto ya tiene la cuenta cerrada y Ana, sin
    consumo, es la única abierta. Ana vuelve con el pase caducado: soltarla dejaría a todos con
    la cuenta cerrada, la mesa avanzaría y el candado responde; nada cambia."""
    ana = await _entrar(cliente, mesa)
    beto = await _entrar(cliente, mesa)
    ana_yo, beto_yo = _invitado(ana), _invitado(beto)
    await sesion.execute(
        text(
            "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() WHERE id = :m"
        ),
        {"m": beto_yo.miembro_id},
    )
    await sesion.commit()
    antes = await _foto_de_la_mesa(sesion, ana_yo.sesion_id)
    marcas_antes = await sesion.scalar(
        text("SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s"), {"s": ana_yo.sesion_id}
    )
    r = await escanear(
        cliente, mesa.codigo_publico, invitado=_pase_de_hace(ana_yo, timedelta(hours=25))
    )
    assert r.status_code == 409, r.text
    assert r.json()["error"]["codigo"] == "MESA_CERRANDO_CUENTA"
    assert await _foto_de_la_mesa(sesion, ana_yo.sesion_id) == antes
    assert (await _miembro(sesion, ana_yo.miembro_id)).estado == "activo"
    marcas = await sesion.scalar(
        text("SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s"), {"s": ana_yo.sesion_id}
    )
    assert marcas == marcas_antes


@pytest.mark.ac("AC-30.6")
async def test_una_comanda_atendida_sin_servir_mueve_la_ultima_accion(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """B3 (mutación: `ultimas_acciones` sólo con `servida_en`)."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await orden.agregar(sesion, yo, platillo.id)
    await orden.confirmar(sesion, yo)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=50))
    vieja = await _ultima_accion(sesion, yo.sesion_id)
    await servir_comandas(sesion, yo.sesion_id, estado="atendida")
    assert await _ultima_accion(sesion, yo.sesion_id) > vieja + timedelta(minutes=40)


@pytest.mark.ac("AC-30.6", "AC-40.9")
async def test_el_piso_recibe_la_ultima_accion_y_no_la_actividad(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    """B4 (mutación: `/op/mesas` con `ultima_actividad_en`). Reanudar mueve la actividad y no
    la acción: el piso sigue viendo la acción de hace 50 min."""
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    cabecera = await cabecera_de(sesion, persona)
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=50))
    await _entrar(cliente, mesa, ana["token"])  # reanudar
    _, vista = await _mesa_op(cliente, cabecera, mesa)
    hora = datetime.fromisoformat(vista["ultima_accion_en"])
    assert datetime.now(UTC) - hora > timedelta(minutes=45)


@pytest.mark.ac("AC-30.9", "AC-33.5")
async def test_volver_a_escanear_en_rojo_devuelve_la_misma_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """B5 (mutación: `_sigue_haciendo_falta` sin `en_rojo`)."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(hours=2, minutes=45))
    primera = await escanear(cliente, mesa.codigo_publico, alias="Luis")
    assert primera.status_code == 202
    pase = valor_de(primera, "carta_solicitud")
    solicitud = await sesion.scalar(
        select(SolicitudEntrada).where(SolicitudEntrada.mesa_id == mesa.id)
    )
    assert solicitud is not None
    vence_antes = solicitud.vence_en
    otra_vez = await escanear(cliente, mesa.codigo_publico, alias="Luis", solicitud=pase)
    assert otra_vez.status_code == 202
    filas = (
        await sesion.scalars(
            select(SolicitudEntrada)
            .where(SolicitudEntrada.mesa_id == mesa.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    assert [s.id for s in filas] == [solicitud.id]
    assert filas[0].estado == "pendiente" and filas[0].vence_en == vence_antes


@pytest.mark.ac("AC-30.7")
async def test_todo_bien_cambia_el_etag_del_comensal(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, fabrica_personal: Fabrica
) -> None:
    """B6 (mutación: `todo_bien` sin invalidar la memoria de estados)."""
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=35))
    primera = await estado(cliente, ana["token"])
    etag = primera.headers["etag"]
    hora = await entrada.todo_bien(
        sesion, mesa.restaurante_id, yo.sesion_id, de_personal(persona.id)
    )
    segunda = await estado(cliente, ana["token"], **{"If-None-Match": etag})
    assert segunda.status_code == 200
    assert datetime.fromisoformat(segunda.json()["ultima_accion_en"]) == hora


@pytest.mark.ac("AC-30.9")
async def test_la_frontera_de_las_dos_horas_en_rojo_es_exacta(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """B8 (mutación: `>` por `>=` en `_dos_horas_en_rojo`): justo en el umbral todavía no es
    rojo; un microsegundo después, sí."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    grupal = await sesion.get(SesionGrupal, yo.sesion_id)
    ajustes = await sesion.get(AjusteRestaurante, mesa.restaurante_id)
    assert grupal is not None and ajustes is not None
    ultima = await _ultima_accion(sesion, yo.sesion_id)
    umbral = timedelta(minutes=ajustes.estatus_rojo_min + ajustes.rojo_aprobacion_min)
    en_rojo = entrada._dos_horas_en_rojo
    assert await en_rojo(sesion, grupal, ajustes, ultima + umbral) is False
    assert await en_rojo(sesion, grupal, ajustes, ultima + umbral + timedelta(microseconds=1))


@pytest.mark.ac("AC-30.5")
async def test_un_desconectado_con_pase_caducado_se_suelta_igual(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """C1: el CHECK admite `desconectado` (Fase 1) y la orden lo cuenta como quien pide."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'desconectado' WHERE id = :m"),
        {"m": yo.miembro_id},
    )
    await sesion.commit()
    vuelve = await _entrar(cliente, mesa, _pase_de_hace(yo, timedelta(hours=25)))
    assert vuelve["miembro"]["id"] != ana["miembro"]["id"]
    assert (await _miembro(sesion, yo.miembro_id)).estado == "retirado"


@pytest.mark.ac("AC-30.6")
async def test_atender_una_llamada_mueve_la_ultima_accion(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """C3: llamar mueve la actividad (y la acción), pero atender la llamada es del personal y no
    toca la sesión: lo cuenta el término de la llamada en `ultimas_acciones`."""
    ana = await _entrar(cliente, mesa)
    yo = _invitado(ana)
    await sesion.execute(
        text(
            "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, miembro_id, motivo) "
            "SELECT restaurante_id, mesa_id, id, :m, 'atencion' FROM sesion_grupal WHERE id = :s"
        ),
        {"m": yo.miembro_id, "s": yo.sesion_id},
    )
    await sesion.commit()
    await _sin_acciones_desde(sesion, yo.sesion_id, timedelta(minutes=50))
    vieja = await _ultima_accion(sesion, yo.sesion_id)
    await sesion.execute(
        text("UPDATE llamada_mesero SET atendida_en = now() WHERE sesion_id = :s"),
        {"s": yo.sesion_id},
    )
    await sesion.commit()
    assert await _ultima_accion(sesion, yo.sesion_id) > vieja + timedelta(minutes=40)
