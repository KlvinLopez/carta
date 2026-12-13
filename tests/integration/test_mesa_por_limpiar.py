"""T-3.25: la mesa pagada que nadie marcó limpia (Spec 001, enmienda del 13 de diciembre:
AC-29.13–AC-29.15 y AC-29.5).

La Ceiba, mesa 7: Ana pidió, pagó y se fue; Marisol olvidó marcar la mesa limpia. Dani y Eva
llegan y escanean. Por HTTP con la transacción de la prueba (`tests/op_mesa_pruebas.py`); la
carrera de «mesa limpia» con la pregunta de la espera va con conexiones reales en
`test_mesa_por_limpiar_carreras.py`.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import jwt
import pytest
from httpx import Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import (
    COOKIE_ESPERA,
    COOKIE_INVITADO,
    COOKIE_SOLICITUD,
    PaseEspera,
    emitir_token_espera,
    verificar_token_invitado,
)
from app.db.models import LlamadaMesero, MiembroSesion, SesionGrupal, SolicitudEntrada
from app.services import entrada
from tests.conftest import Fabrica
from tests.entrada_pruebas import galleta, poner_estado_sesion, valor_de
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo

__all__ = ["ceiba"]


async def _pagada(ceiba: Ceiba) -> str:
    """Ana pide, le sirven, cierra y paga: la mesa 7 queda `pagada` sin «mesa limpia»."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    assert (await ceiba.en_mesa("cuentas/cerrar", ana)).status_code == 200
    respuesta = await ceiba.en_miembro("pago/validar", ana)
    assert respuesta.json()["mesa"]["estado"] == "pagada", respuesta.text
    return ana


async def _escanea(ceiba: Ceiba, espera: str | None = None) -> Response:
    """Un escaneo (sin cookies) o, con `espera`, la pregunta del teléfono que espera."""
    cabeceras = {"Cookie": f"{COOKIE_ESPERA}={espera}"} if espera else {}
    return await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo}, headers=cabeceras
    )


async def _mesa_7(ceiba: Ceiba) -> tuple[dict[str, Any], str]:
    respuesta = await ceiba.cliente.get(f"{OP}/mesas", headers=ceiba.marisol)
    assert respuesta.status_code == 200, respuesta.text
    [mesa] = [m for m in respuesta.json()["mesas"] if m["id"] == str(ceiba.mesa_id)]
    return mesa, respuesta.headers["etag"]


async def _avisos(ceiba: Ceiba) -> list[LlamadaMesero]:
    return list(
        (
            await ceiba.sesion.scalars(
                select(LlamadaMesero)
                .where(
                    LlamadaMesero.mesa_id == ceiba.mesa_id,
                    LlamadaMesero.motivo == "mesa_por_limpiar",
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def _cuantos(ceiba: Ceiba, modelo: Any, columna: Any) -> int:
    return int(
        await ceiba.sesion.scalar(
            select(func.count()).select_from(modelo).where(columna == ceiba.mesa_id)
        )
        or 0
    )


async def _cuantos_miembros(ceiba: Ceiba) -> int:
    return int(
        await ceiba.sesion.scalar(
            select(func.count())
            .select_from(MiembroSesion)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .where(SesionGrupal.mesa_id == ceiba.mesa_id)
        )
        or 0
    )


def _espera_de(respuesta: Response) -> str:
    assert codigo(respuesta) == (409, "MESA_POR_LIMPIAR"), respuesta.text
    token = valor_de(respuesta, COOKIE_ESPERA)
    assert token
    return token


# ---------------------------------------------------------------------------
# AC-29.13 · quien llega avisa al personal y espera, sin sesión, miembro ni solicitud
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.13", "AC-29.5")
async def test_dani_escanea_la_mesa_pagada_y_marisol_ve_el_aviso(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    antes, version_antes = await _mesa_7(ceiba)
    assert antes["estado"] == "pagada" and antes["aviso_por_limpiar"] is None
    sesiones, miembros = (
        await _cuantos(ceiba, SesionGrupal, SesionGrupal.mesa_id),
        await _cuantos_miembros(ceiba),
    )

    dani = await _escanea(ceiba)
    assert codigo(dani) == (409, "MESA_POR_LIMPIAR")
    error = dani.json()["error"]
    assert "Ya le avisamos a tu mesero" in error["mensaje"]
    detalles = error["detalles"]
    assert detalles["mesa_numero"] == 7
    assert detalles["restaurante"]["nombre"] == "La Ceiba"
    assert detalles["preguntar_cada_s"] == 5
    vence = datetime.fromisoformat(detalles["espera_vence_en"])
    assert timedelta(minutes=9) < vence - datetime.now(UTC) <= timedelta(minutes=10)
    # Sólo la cookie de la espera: ni pase de invitado ni solicitud.
    assert valor_de(dani, COOKIE_INVITADO) is None and valor_de(dani, COOKIE_SOLICITUD) is None
    cookie = galleta(dani, COOKIE_ESPERA)
    assert cookie is not None
    assert cookie[COOKIE_ESPERA]["httponly"] and cookie[COOKIE_ESPERA]["secure"]
    assert cookie[COOKIE_ESPERA]["path"] == "/api/v1/p"
    assert dani.headers["cache-control"] == "no-store"

    # Marisol ve el aviso en la mesa 7, con una versión nueva (sólo cambió el aviso).
    despues, version_despues = await _mesa_7(ceiba)
    [aviso] = await _avisos(ceiba)
    assert aviso.miembro_id is None and aviso.atendida_en is None
    assert despues["aviso_por_limpiar"]["llamada_id"] == str(aviso.id)
    assert despues["estado"] == "pagada"
    assert version_despues != version_antes
    # También es una llamada (la app del personal de hoy ya la muestra arriba).
    assert despues["llamadas_pendientes"] == 1
    comandas = await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)
    assert [(ll["mesa_numero"], ll["motivo"]) for ll in comandas.json()["llamadas"]] == [
        (7, "mesa_por_limpiar")
    ]
    # Ni sesión, ni miembro, ni solicitud nuevos.
    assert await _cuantos(ceiba, SesionGrupal, SesionGrupal.mesa_id) == sesiones
    assert await _cuantos_miembros(ceiba) == miembros
    assert await _cuantos(ceiba, SolicitudEntrada, SolicitudEntrada.mesa_id) == 0


@pytest.mark.ac("AC-29.13")
async def test_con_alias_tampoco_deja_solicitud(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    dani = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo, "alias": "Dani"}
    )
    _espera_de(dani)
    assert await _cuantos(ceiba, SolicitudEntrada, SolicitudEntrada.mesa_id) == 0


@pytest.mark.ac("AC-29.13")
async def test_el_aviso_no_cuenta_como_llamada_reciente_de_la_mesa(ceiba: Ceiba) -> None:
    """El enfriamiento de un minuto de «Llamar al mesero» (AC-12.3) es de las llamadas de la
    mesa: el aviso que dejó Dani no le impide a Ana, que sigue en la mesa pagada, llamar."""
    ana = await _pagada(ceiba)
    _espera_de(await _escanea(ceiba))
    llamada = await ceiba.cliente.post(f"{P}/llamar-mesero", headers=con_token(ana))
    assert llamada.status_code == 201, llamada.text


# ---------------------------------------------------------------------------
# AC-29.15 · un solo aviso por mesa mientras nadie lo atienda
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.15")
async def test_dani_y_eva_escanean_tres_veces_y_hay_un_solo_aviso(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    dani = _espera_de(await _escanea(ceiba))
    eva = _espera_de(await _escanea(ceiba))
    _espera_de(await _escanea(ceiba))  # Dani vuelve a escanear sin cookie (otro navegador)
    # Y sus teléfonos preguntan.
    _espera_de(await _escanea(ceiba, dani))
    _espera_de(await _escanea(ceiba, eva))
    assert len(await _avisos(ceiba)) == 1
    mesa, _ = await _mesa_7(ceiba)
    assert mesa["llamadas_pendientes"] == 1


@pytest.mark.ac("AC-29.15")
async def test_atendido_el_aviso_desaparece_y_la_pregunta_no_lo_repite(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    dani = _espera_de(await _escanea(ceiba))
    [aviso] = await _avisos(ceiba)
    _, version = await _mesa_7(ceiba)
    atendida = await ceiba.accion(f"/llamadas/{aviso.id}/atender")
    assert atendida.status_code == 200, atendida.text
    mesa, version_atendida = await _mesa_7(ceiba)
    assert mesa["aviso_por_limpiar"] is None and version_atendida != version
    # El teléfono de Dani sigue preguntando: espera, sin otro aviso.
    _espera_de(await _escanea(ceiba, dani))
    assert [a.atendida_en is not None for a in await _avisos(ceiba)] == [True]
    # Quien escanea de nuevo (sin la cookie) sí vuelve a avisar: Marisol lo atendió y la
    # mesa sigue sin limpiar.
    _espera_de(await _escanea(ceiba))
    assert sorted(a.atendida_en is None for a in await _avisos(ceiba)) == [False, True]


# ---------------------------------------------------------------------------
# AC-29.14 · tras «mesa limpia», la siguiente pregunta entra como un escaneo normal
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.14", "AC-29.15")
async def test_marisol_marca_la_mesa_limpia_y_dani_entra_como_primer_comensal(
    ceiba: Ceiba,
) -> None:
    ana = await _pagada(ceiba)
    sesion_vieja = ceiba.sesion_id(ana)
    dani = _espera_de(await _escanea(ceiba))
    eva = _espera_de(await _escanea(ceiba))
    limpia = await ceiba.en_mesa("limpia", ana)
    assert limpia.status_code == 200, limpia.text
    mesa, _ = await _mesa_7(ceiba)
    assert mesa["estado"] == "libre" and mesa["aviso_por_limpiar"] is None
    assert mesa["llamadas_pendientes"] == 0

    entra = await _escanea(ceiba, dani)
    assert entra.status_code == 200, entra.text
    cuerpo = entra.json()
    assert cuerpo["sesion"]["id"] != sesion_vieja
    assert cuerpo["miembro"]["rol"] == "host"
    token = valor_de(entra, COOKIE_INVITADO)
    assert token and str(verificar_token_invitado(token).sesion_id) == cuerpo["sesion"]["id"]
    # La espera terminó: la cookie se borra.
    borrada = galleta(entra, COOKIE_ESPERA)
    assert borrada is not None and borrada[COOKIE_ESPERA]["max-age"] == "0"
    # Nada del grupo anterior: Dani es el único de su mesa.
    estado = await ceiba.cliente.get(f"{P}/sesion", headers=con_token(token))
    assert [m["id"] for m in estado.json()["miembros"]] == [cuerpo["miembro"]["id"]]
    # Eva entra después como segunda comensal de la misma sesión nueva.
    eva_entra = await _escanea(ceiba, eva)
    assert eva_entra.status_code == 200, eva_entra.text
    assert eva_entra.json()["sesion"]["id"] == cuerpo["sesion"]["id"]
    assert eva_entra.json()["miembro"]["rol"] != "host"


@pytest.mark.ac("AC-29.14")
async def test_tras_mesa_limpia_la_pregunta_sigue_las_reglas_de_un_escaneo(
    ceiba: Ceiba,
) -> None:
    """Con el restaurante fuera de horario y «rechazar», la pregunta de la espera recibe el 403
    de un escaneo normal (AC-38.2), no entra."""
    ana = await _pagada(ceiba)
    dani = _espera_de(await _escanea(ceiba))
    assert (await ceiba.en_mesa("limpia", ana)).status_code == 200
    ceiba.restaurante.horarios = {"version": 1, "dias": {}}
    ceiba.restaurante.fuera_de_horario = "rechazar"
    await ceiba.sesion.commit()
    assert codigo(await _escanea(ceiba, dani)) == (403, "RESTAURANTE_CERRADO")


# ---------------------------------------------------------------------------
# AC-29.15 · a los 10 min sin «mesa limpia», «habla con tu mesero»
# ---------------------------------------------------------------------------


def _espera_desde(ceiba: Ceiba, sesion_id: str, hace: timedelta) -> str:
    desde = datetime.now(UTC) - hace
    pase = PaseEspera(ceiba.mesa_id, UUID(sesion_id), desde)
    return emitir_token_espera(pase, desde + timedelta(minutes=10))


@pytest.mark.ac("AC-29.15")
async def test_a_los_10_minutos_la_espera_pide_hablar_con_el_mesero(ceiba: Ceiba) -> None:
    ana = await _pagada(ceiba)
    sesion_id = ceiba.sesion_id(ana)
    nueve = await _escanea(ceiba, _espera_desde(ceiba, sesion_id, timedelta(minutes=9)))
    _espera_de(nueve)
    vence = datetime.fromisoformat(nueve.json()["error"]["detalles"]["espera_vence_en"])
    assert vence - datetime.now(UTC) <= timedelta(minutes=1)
    diez = await _escanea(ceiba, _espera_desde(ceiba, sesion_id, timedelta(minutes=10, seconds=1)))
    assert codigo(diez) == (409, "ESPERA_VENCIDA")
    assert "habla con tu mesero" in diez.json()["error"]["mensaje"]
    assert diez.json()["error"]["detalles"]["restaurante"]["nombre"] == "La Ceiba"
    assert valor_de(diez, COOKIE_INVITADO) is None
    # Ni la pregunta a tiempo ni la vencida dejaron otro aviso (el de Ana no existe: nadie
    # escaneó sin cookie).
    assert await _avisos(ceiba) == []


@pytest.mark.ac("AC-29.15")
async def test_la_espera_de_otra_mesa_o_de_otra_sesion_cuenta_como_escaneo(
    ceiba: Ceiba,
) -> None:
    """Una cookie de espera de una sesión pagada anterior (o manipulada) no es la pregunta de
    esta espera: el escaneo avisa y empieza su propio plazo."""
    await _pagada(ceiba)
    vieja = emitir_token_espera(
        PaseEspera(ceiba.mesa_id, UUID(int=1), datetime.now(UTC) - timedelta(hours=1)),
        datetime.now(UTC) + timedelta(minutes=5),
    )
    _espera_de(await _escanea(ceiba, vieja))
    _espera_de(await _escanea(ceiba, "no-es-un-token"))
    assert len(await _avisos(ceiba)) == 1


# ---------------------------------------------------------------------------
# AC-29.5 · con «cuenta cerrada» sigue el 409 sin aviso; los miembros conservan su acceso
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.5")
async def test_con_la_cuenta_cerrada_sigue_el_409_sin_aviso(ceiba: Ceiba) -> None:
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    assert (await ceiba.en_mesa("cuentas/cerrar", ana)).status_code == 200
    _, version = await _mesa_7(ceiba)
    dani = await _escanea(ceiba)
    assert codigo(dani) == (409, "MESA_CERRANDO_CUENTA")
    assert valor_de(dani, COOKIE_ESPERA) is None
    assert await _avisos(ceiba) == []
    _, version_despues = await _mesa_7(ceiba)
    assert version_despues == version


@pytest.mark.ac("AC-29.5")
async def test_un_miembro_de_la_mesa_pagada_sigue_viendo_su_cuenta(ceiba: Ceiba) -> None:
    ana = await _pagada(ceiba)
    vuelve = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo}, headers=con_token(ana)
    )
    assert vuelve.status_code == 200, vuelve.text
    assert vuelve.json()["miembro"]["id"] == ceiba.miembro(ana)
    cuenta = await ceiba.cliente.get(f"{P}/cuenta", headers=con_token(ana))
    assert cuenta.status_code == 200 and cuenta.json()["estado"] == "pagada"
    assert await _avisos(ceiba) == []


@pytest.mark.ac("AC-29.13")
async def test_la_mesa_pagada_escrita_a_mano_tambien_avisa(ceiba: Ceiba) -> None:
    """Lo decide el estado de la sesión, no el camino que la llevó ahí."""
    ana = await ceiba.comensal()
    await poner_estado_sesion(ceiba.sesion, UUID(ceiba.sesion_id(ana)), "pagada")
    _espera_de(await _escanea(ceiba))
    assert len(await _avisos(ceiba)) == 1


# ---------------------------------------------------------------------------
# Ronda de la maestra (13 de diciembre)
# ---------------------------------------------------------------------------


def _fuera_de_horario(ceiba: Ceiba, ajuste: str) -> None:
    """Un horario activo con un solo tramo de un minuto, doce horas lejos de ahora: cerrado."""
    local = datetime.now(ZoneInfo(ceiba.restaurante.zona_horaria))
    hora = f"{(local.hour + 12) % 24:02d}"
    tramo = {"abre": f"{hora}:00", "cierra": f"{hora}:01"}
    ceiba.restaurante.horarios = {"version": 1, "dias": {entrada.DIAS[local.weekday()]: [tramo]}}
    ceiba.restaurante.fuera_de_horario = ajuste


@pytest.mark.ac("AC-29.14", "AC-38.2")
async def test_b3_fuera_de_horario_con_rechazar_la_mesa_pagada_dice_cerrado_sin_aviso(
    ceiba: Ceiba,
) -> None:
    await _pagada(ceiba)
    _fuera_de_horario(ceiba, "rechazar")
    await ceiba.sesion.commit()
    dani = await _escanea(ceiba)
    assert codigo(dani) == (403, "RESTAURANTE_CERRADO"), dani.text
    assert valor_de(dani, COOKIE_ESPERA) is None
    assert await _avisos(ceiba) == []


@pytest.mark.ac("AC-29.13")
async def test_b3_dentro_de_horario_con_rechazar_la_mesa_pagada_avisa_y_espera(
    ceiba: Ceiba,
) -> None:
    """Con «rechazar» configurado pero en pleno servicio, la mesa pagada sigue avisando."""
    await _pagada(ceiba)
    local = datetime.now(ZoneInfo(ceiba.restaurante.zona_horaria))
    # Abre al inicio de esta hora y cierra dos horas después (de madrugada si cruza la medianoche).
    tramo = {"abre": f"{local.hour:02d}:00", "cierra": f"{(local.hour + 2) % 24:02d}:00"}
    ceiba.restaurante.horarios = {"version": 1, "dias": {entrada.DIAS[local.weekday()]: [tramo]}}
    ceiba.restaurante.fuera_de_horario = "rechazar"
    await ceiba.sesion.commit()
    _espera_de(await _escanea(ceiba))
    assert len(await _avisos(ceiba)) == 1


@pytest.mark.ac("AC-29.13")
async def test_b3_fuera_de_horario_con_pedir_aprobacion_la_espera_sigue(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    _fuera_de_horario(ceiba, "pedir_aprobacion")
    await ceiba.sesion.commit()
    _espera_de(await _escanea(ceiba))
    assert len(await _avisos(ceiba)) == 1


@pytest.mark.ac("AC-29.14", "AC-38.2")
async def test_b3_una_espera_que_cruza_la_hora_de_cierre_termina_en_cerrado(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    dani = _espera_de(await _escanea(ceiba))
    _fuera_de_horario(ceiba, "rechazar")
    await ceiba.sesion.commit()
    assert codigo(await _escanea(ceiba, dani)) == (403, "RESTAURANTE_CERRADO")


@pytest.mark.ac("AC-29.15")
async def test_b4_espera_vencida_borra_la_cookie_y_lo_siguiente_es_un_escaneo(
    ceiba: Ceiba,
) -> None:
    ana = await _pagada(ceiba)
    sesion_id = ceiba.sesion_id(ana)
    _espera_de(await _escanea(ceiba))  # Eva deja el aviso, sin atender
    vieja = _espera_desde(ceiba, sesion_id, timedelta(minutes=11))
    vencida = await _escanea(ceiba, vieja)
    assert codigo(vencida) == (409, "ESPERA_VENCIDA")
    borrada = galleta(vencida, COOKIE_ESPERA)
    assert borrada is not None
    assert borrada[COOKIE_ESPERA]["max-age"] == "0"
    assert borrada[COOKIE_ESPERA]["path"] == "/api/v1/p"
    assert borrada[COOKIE_ESPERA]["httponly"] and borrada[COOKIE_ESPERA]["secure"]
    # Con el aviso de Eva sin atender, la siguiente llamada (ya sin cookie) no lo duplica.
    otra = await _escanea(ceiba)
    _espera_de(otra)
    assert len(await _avisos(ceiba)) == 1
    # Atendido, la siguiente deja un aviso nuevo con una espera nueva de 10 min.
    [aviso] = await _avisos(ceiba)
    assert (await ceiba.accion(f"/llamadas/{aviso.id}/atender")).status_code == 200
    nueva = await _escanea(ceiba)
    _espera_de(nueva)
    vence = datetime.fromisoformat(nueva.json()["error"]["detalles"]["espera_vence_en"])
    assert vence - datetime.now(UTC) > timedelta(minutes=9)
    assert sorted(a.atendida_en is None for a in await _avisos(ceiba)) == [False, True]


@pytest.mark.ac("AC-29.15")
async def test_c2_espera_vence_en_es_el_mismo_en_la_primera_respuesta_y_en_la_pregunta(
    ceiba: Ceiba,
) -> None:
    await _pagada(ceiba)
    primera = await _escanea(ceiba)
    pregunta = await _escanea(ceiba, _espera_de(primera))
    _espera_de(pregunta)
    assert (
        primera.json()["error"]["detalles"]["espera_vence_en"]
        == pregunta.json()["error"]["detalles"]["espera_vence_en"]
    )


@pytest.mark.ac("AC-29.13")
async def test_b1_el_aviso_no_cuenta_en_las_llamadas_del_resumen_del_turno(ceiba: Ceiba) -> None:
    ana = await _pagada(ceiba)

    async def llamadas() -> int:
        respuesta = await ceiba.cliente.get(f"{OP}/resumen", headers=ceiba.ernesto)
        assert respuesta.status_code == 200, respuesta.text
        return int(respuesta.json()["llamadas"])

    antes = await llamadas()
    _espera_de(await _escanea(ceiba))
    assert await llamadas() == antes
    assert (
        await ceiba.cliente.post(f"{P}/llamar-mesero", headers=con_token(ana))
    ).status_code == 201
    assert await llamadas() == antes + 1


@pytest.mark.ac("AC-29.15")
async def test_b5_la_cookie_de_espera_no_vale_como_pase_ni_al_reves(ceiba: Ceiba) -> None:
    ana = await _pagada(ceiba)
    espera = _espera_de(await _escanea(ceiba))
    [aviso] = await _avisos(ceiba)
    assert (await ceiba.accion(f"/llamadas/{aviso.id}/atender")).status_code == 200
    # La espera como pase de invitado: 401.
    sesion = await ceiba.cliente.get(
        f"{P}/sesion", headers={"Cookie": f"{COOKIE_INVITADO}={espera}"}
    )
    assert sesion.status_code == 401
    # El pase de Ana como cookie de espera: no es una pregunta, es un escaneo (avisa otra vez).
    _espera_de(await _escanea(ceiba, ana))
    assert sorted(a.atendida_en is None for a in await _avisos(ceiba)) == [False, True]


@pytest.mark.ac("AC-29.15")
@pytest.mark.parametrize("cual", ["basura", "otra_llave", "caducada"])
async def test_b5_una_cookie_de_espera_que_no_vale_es_un_escaneo(ceiba: Ceiba, cual: str) -> None:
    ana = await _pagada(ceiba)
    ahora = datetime.now(UTC)
    if cual == "basura":
        token = "a.b.c"
    elif cual == "otra_llave":
        token = jwt.encode(
            {
                "iss": "carta",
                "aud": "carta:espera",
                "sub": ceiba.sesion_id(ana),
                "mid": str(ceiba.mesa_id),
                "iat": int(ahora.timestamp()),
                "exp": int((ahora + timedelta(minutes=10)).timestamp()),
            },
            "otra-llave-de-prueba-" + "x" * 20,
            algorithm="HS256",
        )
    else:
        desde = ahora - timedelta(hours=1)
        token = emitir_token_espera(
            PaseEspera(ceiba.mesa_id, UUID(ceiba.sesion_id(ana)), desde),
            desde + timedelta(minutes=10),
        )
    _espera_de(await _escanea(ceiba, token))
    assert len(await _avisos(ceiba)) == 1


@pytest.mark.ac("AC-29.15")
async def test_b5_get_op_mesas_publica_el_aviso_sin_atender_mas_reciente(ceiba: Ceiba) -> None:
    await _pagada(ceiba)
    _espera_de(await _escanea(ceiba))
    [viejo] = await _avisos(ceiba)
    assert (await ceiba.accion(f"/llamadas/{viejo.id}/atender")).status_code == 200
    mesa, _ = await _mesa_7(ceiba)
    assert mesa["aviso_por_limpiar"] is None  # el único, atendido
    _espera_de(await _escanea(ceiba))
    [nuevo] = [a for a in await _avisos(ceiba) if a.id != viejo.id]
    mesa, _ = await _mesa_7(ceiba)
    assert mesa["aviso_por_limpiar"]["llamada_id"] == str(nuevo.id)


@pytest.mark.ac("AC-29.13")
@pytest.mark.parametrize(
    "caso, esperado",
    [
        ("personal_activo", True),
        ("operador_activo", True),
        ("operador_de_baja", False),
        ("personal_de_otro_restaurante", False),
        ("operador_de_otro_restaurante", False),
    ],
)
async def test_b5_autor_activo(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
    caso: str,
    esperado: bool,
) -> None:
    propio, otro = await fabrica_restaurante(), await fabrica_restaurante()
    donde = otro if caso.endswith("otro_restaurante") else propio
    if caso.startswith("personal"):
        persona = await fabrica_personal(donde)
        autor = entrada.AutorPersonal(personal_id=persona.id)
    else:
        operador = await fabrica_operador(donde)
        if caso == "operador_de_baja":
            operador.activo = False
            await sesion.commit()
        autor = entrada.AutorPersonal(usuario_id=operador.usuario_id)
    assert await entrada.autor_activo(sesion, propio.id, autor) is esperado
