"""T-4.54 (AC-29.18): las mesas liberadas sin cobrar, a la vista del dueño.

El monto se compara siempre con `sin_pagar_centavos` del 409 que da liberar sin permiso: es lo que
vio quien después la liberó, calculado aquí de lo que quedó guardado. Ese número además va escrito a
mano en cada caso, para que un fallo compartido por los dos no pase por bueno.
"""

from __future__ import annotations

import json
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import delete, event, text, update

from app.db.models import (
    OperadorRestaurante,
    PersonalRestaurante,
    RepartoCargo,
    RolOperador,
    SesionGrupal,
)
from app.services import metricas
from tests.auth_pruebas import cabecera_de as cabecera_del_operador
from tests.conftest import Fabrica
from tests.fabricas import crear_operador, crear_usuario
from tests.integration.test_cuenta_en_la_mesa import Mesa7, mesa7
from tests.invitado_pruebas import con_token
from tests.op_mesa_pruebas import Ceiba, ceiba, codigo
from tests.personal_pruebas import fijar_permiso

__all__ = ["ceiba", "mesa7"]

pytestmark = pytest.mark.ac("AC-29.18")

ADMIN = "/api/v1/admin/restaurantes"
TIJUANA = "America/Tijuana"


def _ruta(restaurante_id: Any) -> str:
    return f"{ADMIN}/{restaurante_id}/liberadas-sin-pago"


async def _operador(
    c: Ceiba, rol: RolOperador = RolOperador.propietario, nombre: str | None = None
) -> dict[str, str]:
    usuario = await crear_usuario(c.sesion, nombre_display=nombre)
    uid = usuario.firebase_uid
    await crear_operador(c.sesion, c.restaurante, usuario, rol=rol)
    return cabecera_del_operador(uid)


@pytest.fixture
async def duena(ceiba: Ceiba) -> dict[str, str]:
    """La cabecera de Doña Lupe, propietaria de La Ceiba, con Ernesto autorizado a liberar."""
    await fijar_permiso(ceiba.sesion, ceiba.restaurante.id, "capitan", "liberar_con_cargos", True)
    return await _operador(ceiba, nombre="Lupe")


async def _lee(c: Ceiba, quien: dict[str, str]) -> dict[str, Any]:
    r = await c.cliente.get(_ruta(c.restaurante.id), headers=quien)
    assert r.status_code == 200, r.text
    cuerpo: dict[str, Any] = r.json()
    return cuerpo


async def _montos(c: Ceiba, quien: dict[str, str]) -> list[int]:
    return [m["sin_pagar_centavos"] for m in (await _lee(c, quien))["mesas"]]


async def _libera(c: Ceiba, token: str) -> int:
    """Marisol intenta liberar (409: ve cuánto falta), Ernesto libera así. Da lo que vio Marisol."""
    r = await c.en_mesa("liberar", token)
    assert codigo(r) == (409, "CARGOS_SIN_PAGAR"), r.text
    debe: int = r.json()["error"]["detalles"]["sin_pagar_centavos"]
    r = await c.en_mesa("liberar", token, quien=c.ernesto, con_cargos=True)
    assert r.status_code == 200, r.text
    return debe


async def _paga(m: Mesa7, token: str) -> None:
    await m.cierra(token)
    await m.valida(token)


# ---------------------------------------------------------------------------
# El monto es el que vio quien la liberó
# ---------------------------------------------------------------------------
# `mesa7`: Ana $130, Beto $480 y Carla $200, confirmado, con la ronda enviada.


async def test_el_monto_es_el_del_409_de_antes(mesa7: Mesa7, duena: dict[str, str]) -> None:
    assert await _libera(mesa7.c, mesa7.beto) == 81_000
    assert await _montos(mesa7.c, duena) == [81_000]


async def test_quien_ya_habia_pagado_no_cuenta(mesa7: Mesa7, duena: dict[str, str]) -> None:
    await _paga(mesa7, mesa7.beto)
    assert await _libera(mesa7.c, mesa7.ana) == 33_000
    assert await _montos(mesa7.c, duena) == [33_000]


async def test_la_cuenta_cerrada_sin_validar_si_cuenta_y_sin_propina(
    mesa7: Mesa7, duena: dict[str, str]
) -> None:
    await mesa7.cierra(mesa7.beto, propina=5_000)
    assert await _libera(mesa7.c, mesa7.ana) == 81_000
    assert await _montos(mesa7.c, duena) == [81_000]


@pytest.mark.parametrize(("paga_beto", "debe"), [(False, 81_000), (True, 20_000)])
async def test_yo_pago_la_de_ana(
    mesa7: Mesa7, duena: dict[str, str], paga_beto: bool, debe: int
) -> None:
    """La cuenta que quedó en la mesa y Beto se quedó con ella: una sola vez, y nada si la pagó."""
    await mesa7.se_va(mesa7.ana)
    r = await mesa7.tomar(mesa7.beto, mesa7.ana)
    assert r.status_code == 200, r.text
    if paga_beto:
        await _paga(mesa7, mesa7.beto)
    assert await _libera(mesa7.c, mesa7.carla) == debe
    assert await _montos(mesa7.c, duena) == [debe]


async def test_una_cuenta_que_quedo_en_la_mesa_sin_que_nadie_la_tome(
    mesa7: Mesa7, duena: dict[str, str]
) -> None:
    await _paga(mesa7, mesa7.beto)  # antes: con una cuenta en la mesa nadie puede cerrar la suya
    await mesa7.se_va(mesa7.ana)
    assert await _libera(mesa7.c, mesa7.carla) == 33_000
    assert await _montos(mesa7.c, duena) == [33_000]


async def test_un_platillo_cancelado_antes_de_liberar_no_cuenta(
    mesa7: Mesa7, duena: dict[str, str]
) -> None:
    (cabrito,) = await mesa7.c.items_de(mesa7.beto)
    r = await mesa7.c.accion(
        f"/items/{cabrito.id}/cancelar",
        {"sesion_id": mesa7.c.sesion_id(mesa7.beto)},
        quien=mesa7.c.ernesto,
    )
    assert r.status_code == 200, r.text
    assert await _libera(mesa7.c, mesa7.ana) == 33_000
    assert await _montos(mesa7.c, duena) == [33_000]


async def test_lo_que_quedo_sin_responsable_cuenta(mesa7: Mesa7, duena: dict[str, str]) -> None:
    """Sin filas de reparto nadie responde por el cargo, y la mesa lo debe igual."""
    (cabrito,) = await mesa7.c.items_de(mesa7.beto)
    await mesa7.c.sesion.execute(delete(RepartoCargo).where(RepartoCargo.item_id == cabrito.id))
    await mesa7.c.sesion.commit()
    await _paga(mesa7, mesa7.ana)
    await _paga(mesa7, mesa7.carla)
    assert await _libera(mesa7.c, mesa7.beto) == 48_000
    assert await _montos(mesa7.c, duena) == [48_000]


async def test_un_cargo_repartido_con_centavos_que_sobran(
    mesa7: Mesa7, duena: dict[str, str]
) -> None:
    """El cabrito de $480.00 entre tres a 33.33 %: a Beto, que paga, le toca su parte; el centavo
    que sobra va con la última parte, y el 0.01 % que falta queda sin responsable."""
    c = mesa7.c
    (cabrito,) = await c.items_de(mesa7.beto)
    await c.sesion.execute(delete(RepartoCargo).where(RepartoCargo.item_id == cabrito.id))
    sesion_id = UUID(c.sesion_id(mesa7.beto))
    for posicion, token in enumerate((mesa7.beto, mesa7.ana, mesa7.carla), start=1):
        c.sesion.add(
            RepartoCargo(
                item_id=cabrito.id,
                sesion_id=sesion_id,
                miembro_id=UUID(c.miembro(token)),
                parte_pb=3333,
                posicion=posicion,
            )
        )
    await c.sesion.commit()
    await _paga(mesa7, mesa7.carla)  # la última parte: se lleva el resto
    debe = await _libera(c, mesa7.ana)
    # Total $810.00 menos los $200.00 de Carla y su parte del cabrito (15998 + 1 de resto).
    assert debe == 81_000 - 20_000 - 15_999
    assert await _montos(c, duena) == [debe]


async def test_lo_que_se_estaba_armando_no_cuenta_y_lo_confirmado_sin_enviar_si(
    ceiba: Ceiba, duena: dict[str, str]
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.agrega(ana)
    await ceiba.agrega(beto)
    assert (await ceiba.confirma(ana)).status_code == 200  # Beto sigue armando: sin comanda
    precio = await ceiba.sesion.scalar(
        text("SELECT (precio * 100)::int FROM platillo WHERE id = :p"), {"p": ceiba.platillo_id}
    )
    assert await _libera(ceiba, ana) == precio
    assert await _montos(ceiba, duena) == [precio]


async def test_sin_nada_por_cobrar_no_sale(ceiba: Ceiba, duena: dict[str, str]) -> None:
    c = ceiba
    # Liberada sin que nadie confirmara nada.
    solo = await c.comensal()
    await c.agrega(solo)
    r = await c.en_mesa("liberar", solo)
    assert r.status_code == 200, r.text
    # Pagada y limpia.
    otra = await c.comensal()
    await c.ronda([otra], cocina="servida")
    r = await c.cliente.post("/api/v1/p/cuenta/cerrar", headers=con_token(otra), json={})
    assert r.status_code == 200, r.text
    r = await c.en_miembro("pago/validar", otra)
    assert r.status_code == 200, r.text
    r = await c.en_mesa("limpia", otra)
    assert r.status_code == 200, r.text
    assert await _montos(c, duena) == []


# ---------------------------------------------------------------------------
# Lo que dice y lo que no
# ---------------------------------------------------------------------------


async def test_la_respuesta_no_lleva_nada_del_comensal(mesa7: Mesa7, duena: dict[str, str]) -> None:
    await _libera(mesa7.c, mesa7.beto)
    r = await mesa7.c.cliente.get(_ruta(mesa7.c.restaurante.id), headers=duena)
    cuerpo = r.json()
    assert set(cuerpo) == {"hoy", "desde", "mesas", "hay_mas"}
    (fila,) = cuerpo["mesas"]
    assert set(fila) == {"mesa", "dia", "hora", "quien", "fuiste_tu", "sin_pagar_centavos"}
    assert (fila["mesa"], fila["quien"], fila["fuiste_tu"]) == (7, "Ernesto", False)
    for de_un_comensal in ("Ana", "Beto", "Carla", "Cerveza", "Cabrito", "limón"):
        assert de_un_comensal not in json.dumps(cuerpo, ensure_ascii=False)
    assert r.headers["cache-control"] == "private, no-store"


async def test_quien_ya_no_trabaja_ahi_sigue_con_su_nombre(
    mesa7: Mesa7, duena: dict[str, str]
) -> None:
    await _libera(mesa7.c, mesa7.beto)
    await mesa7.c.sesion.execute(
        update(PersonalRestaurante)
        .where(PersonalRestaurante.restaurante_id == mesa7.c.restaurante.id)
        .values(activo=False)
    )
    await mesa7.c.sesion.commit()
    assert [m["quien"] for m in (await _lee(mesa7.c, duena))["mesas"]] == ["Ernesto"]


@pytest.mark.parametrize("nombre", ["Lupe", None])
async def test_tu_es_solo_quien_mira(ceiba: Ceiba, nombre: str | None) -> None:
    c = ceiba
    lupe = await _operador(c, nombre=nombre)
    socio = await _operador(c, nombre="Toño")
    token = await c.comensal()
    await c.ronda([token], cocina="servida")
    r = await c.cliente.post(
        f"{ADMIN}/{c.restaurante.id}/pedidos/mesas/{c.mesa_id}/liberar",
        headers=lupe,
        json={"sesion_id": c.sesion_id(token), "con_cargos": True},
    )
    assert r.status_code == 200, r.text
    (suya,) = (await _lee(c, lupe))["mesas"]
    assert (suya["fuiste_tu"], suya["quien"]) == (True, nombre)
    (ajena,) = (await _lee(c, socio))["mesas"]
    assert (ajena["fuiste_tu"], ajena["quien"]) == (False, nombre)


# ---------------------------------------------------------------------------
# Quién lo ve
# ---------------------------------------------------------------------------


async def test_solo_el_propietario(
    ceiba: Ceiba, duena: dict[str, str], fabrica_restaurante: Fabrica
) -> None:
    c = ceiba
    token = await c.comensal()
    await c.ronda([token], cocina="servida")
    await _libera(c, token)

    gerente = await _operador(c, rol=RolOperador.gerente)
    otro = await fabrica_restaurante(nombre="El Otro")
    usuario = await crear_usuario(c.sesion)
    uid = usuario.firebase_uid
    await crear_operador(c.sesion, otro, usuario)
    ajeno = cabecera_del_operador(uid)

    inventado = await c.cliente.get(_ruta(uuid4()), headers=duena)
    assert codigo(inventado) == (404, "RECURSO_NO_ENCONTRADO")
    for quien in (gerente, ajeno):
        r = await c.cliente.get(_ruta(c.restaurante.id), headers=quien)
        assert _sin_id(r) == _sin_id(inventado)
    assert (await c.cliente.get(_ruta(c.restaurante.id))).status_code == 401

    # Con otro restaurante propio, el dueño de al lado no ve las mesas de La Ceiba.
    r = await c.cliente.get(_ruta(otro.id), headers=ajeno)
    assert r.json()["mesas"] == []

    # Dado de baja: el 404 de siempre, también a su dueña.
    await c.sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": c.restaurante.id}
    )
    await c.sesion.commit()
    r = await c.cliente.get(_ruta(c.restaurante.id), headers=duena)
    assert _sin_id(r) == _sin_id(inventado)


def _sin_id(r: Response) -> tuple[int, dict[str, Any]]:
    error = {k: v for k, v in r.json()["error"].items() if k != "request_id"}
    return r.status_code, error


async def test_quien_dejo_de_ser_dueno_ya_no_lo_ve(ceiba: Ceiba, duena: dict[str, str]) -> None:
    await ceiba.sesion.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.restaurante_id == ceiba.restaurante.id)
        .values(rol=RolOperador.gerente)
    )
    await ceiba.sesion.commit()
    r = await ceiba.cliente.get(_ruta(ceiba.restaurante.id), headers=duena)
    assert codigo(r) == (404, "RECURSO_NO_ENCONTRADO")


# ---------------------------------------------------------------------------
# El día y la hora, en la zona del restaurante
# ---------------------------------------------------------------------------


async def _liberada_a_las(c: Ceiba, momento: datetime) -> None:
    """Una mesa liberada sin cobrar por el camino real, fechada después a `momento` (la hora de
    verdad es la de ahora, y aquí se prueba en qué día cae)."""
    token = await c.comensal()
    await c.ronda([token], cocina="servida")
    await _libera(c, token)
    await c.sesion.execute(
        update(SesionGrupal).where(SesionGrupal.id == UUID(c.sesion_id(token))).values(fin=momento)
    )
    await c.sesion.commit()


def _en_tijuana(dia: date, hora: str) -> datetime:
    reloj = datetime.strptime(hora, "%H:%M:%S.%f").time()
    return datetime.combine(dia, reloj, tzinfo=ZoneInfo(TIJUANA)).astimezone(UTC)


async def _desde_el_servicio(c: Ceiba, ahora: datetime) -> metricas.LiberadasSinPago:
    r = await metricas.liberadas_sin_pago(c.sesion, c.restaurante.id, TIJUANA, uuid4(), ahora=ahora)
    await c.sesion.rollback()  # suelta el modo de sólo lectura
    await c.sesion.refresh(c.restaurante)  # el `rollback` caduca lo que la prueba tenía cargado
    return r


async def test_los_dias_son_los_del_restaurante_con_el_cambio_de_horario(
    ceiba: Ceiba, duena: dict[str, str]
) -> None:
    """Tijuana, el 20 de noviembre: los 30 días empiezan el 22 de octubre, todavía con horario de
    verano (UTC−7), y terminan ya sin él (UTC−8)."""
    ahora = _en_tijuana(date(2026, 11, 20), "20:00:00.0")
    primero = _en_tijuana(date(2026, 10, 22), "00:00:00.0")
    antes = primero - timedelta(microseconds=1)
    de_noche = _en_tijuana(date(2026, 11, 14), "22:10:59.0")  # en UTC ya es día 15
    for momento in (antes, primero, de_noche):
        await _liberada_a_las(ceiba, momento)

    r = await _desde_el_servicio(ceiba, ahora)
    assert (r.hoy, r.desde) == (date(2026, 11, 20), date(2026, 10, 22))
    assert [(m.dia, m.hora) for m in r.mesas] == [
        (date(2026, 11, 14), "22:10"),
        (date(2026, 10, 22), "00:00"),
    ]


async def test_pasada_la_medianoche_la_ventana_se_recorre(
    ceiba: Ceiba, duena: dict[str, str]
) -> None:
    await _liberada_a_las(ceiba, _en_tijuana(date(2026, 10, 22), "12:00:00.0"))
    antes = await _desde_el_servicio(ceiba, _en_tijuana(date(2026, 11, 20), "23:59:00.0"))
    despues = await _desde_el_servicio(ceiba, _en_tijuana(date(2026, 11, 21), "00:00:00.0"))
    assert (len(antes.mesas), len(despues.mesas)) == (1, 0)


# ---------------------------------------------------------------------------
# El tope, y lo que cuesta
# ---------------------------------------------------------------------------


async def test_con_mas_del_tope_salen_las_ultimas_y_lo_dice(
    ceiba: Ceiba, duena: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(metricas, "MAX_LIBERADAS", 2)
    ahora = datetime.now(UTC)
    for hace in (3, 1):
        await _liberada_a_las(ceiba, ahora - timedelta(days=hace))
    justas = await _lee(ceiba, duena)
    assert (len(justas["mesas"]), justas["hay_mas"]) == (2, False)

    await _liberada_a_las(ceiba, ahora - timedelta(days=2))
    pasadas = await _lee(ceiba, duena)
    assert pasadas["hay_mas"] is True
    dias = [m["dia"] for m in pasadas["mesas"]]
    assert len(dias) == 2 and dias == sorted(dias, reverse=True)
    assert (
        dias[1]
        == metricas.dia_del_restaurante(
            ahora - timedelta(days=2), ceiba.restaurante.zona_horaria
        ).isoformat()
    )


async def _sentencias_de_una_lectura(c: Ceiba) -> list[str]:
    motor = (await c.sesion.connection()).engine.sync_engine
    sentencias: list[str] = []

    def anotar(*args: Any) -> None:
        if not args[2].lstrip().upper().startswith(("SAVEPOINT", "RELEASE", "ROLLBACK")):
            sentencias.append(args[2])

    rid = c.restaurante.id
    event.listen(motor, "before_cursor_execute", anotar)
    try:
        await metricas.liberadas_sin_pago(c.sesion, rid, TIJUANA, uuid4())
    finally:
        event.remove(motor, "before_cursor_execute", anotar)
    await c.sesion.rollback()
    await c.sesion.refresh(c.restaurante)
    return sentencias


async def test_las_mismas_sentencias_con_una_mesa_que_con_varias(
    ceiba: Ceiba, duena: dict[str, str]
) -> None:
    # Sin ninguna: la hora y las mesas. Nada de cargos ni de nombres.
    assert len(await _sentencias_de_una_lectura(ceiba)) == 2
    await _liberada_a_las(ceiba, datetime.now(UTC))
    con_una = await _sentencias_de_una_lectura(ceiba)
    for _ in range(3):
        await _liberada_a_las(ceiba, datetime.now(UTC))
    assert len(await _sentencias_de_una_lectura(ceiba)) == len(con_una)
    # La hora, las mesas, sus cargos y los nombres de quien liberó (aquí, sólo personal).
    assert len(con_una) == 4, con_una


async def test_va_por_turnos(
    cliente: AsyncClient,
    ceiba: Ceiba,
    duena: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(metricas, "ESPERA_TURNO_S", 0.05)
    async with metricas._turno(ceiba.sesion), metricas._turno(ceiba.sesion):
        r = await cliente.get(_ruta(ceiba.restaurante.id), headers=duena)
    assert codigo(r) == (503, "SERVICIO_OCUPADO")
    assert r.headers["retry-after"] == "5"


async def test_comparte_el_limite_del_resumen(ceiba: Ceiba, duena: dict[str, str]) -> None:
    c = ceiba
    resumen = f"{ADMIN}/{c.restaurante.id}/resumen"
    for _ in range(29):
        assert (await c.cliente.get(resumen, headers=duena)).status_code == 200
    await _lee(c, duena)
    r = await c.cliente.get(_ruta(c.restaurante.id), headers=duena)
    assert codigo(r) == (429, "DEMASIADAS_PETICIONES")


async def test_lo_que_se_abre_despues_no_se_suma(mesa7: Mesa7, duena: dict[str, str]) -> None:
    """Lo que se pide después en la misma mesa es otra sesión."""
    assert await _libera(mesa7.c, mesa7.beto) == 81_000
    nuevo = await mesa7.c.comensal()
    await mesa7.c.ronda([nuevo])
    assert await _montos(mesa7.c, duena) == [81_000]
