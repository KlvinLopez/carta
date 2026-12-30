"""T-4.140: un toque en «Agregar a mi orden» agrega un platillo, no dos (AC-10.1, AC-10.2).

Chromium manda otra vez, solo, un `POST` cuya conexión se cae sin contestar. Con la misma
`Idempotency-Key`, `POST /p/orden/items` agrega una vez y la repetición devuelve la orden como está
ahora. Las carreras, con dos conexiones de verdad (`tests/carreras_pruebas.py`); la respuesta cortada
en un navegador, en `frontend/scripts/verificar-pwa.mjs`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import Mesa, Platillo
from app.services import ciclo, orden
from tests import carreras_pruebas
from tests.carreras_pruebas import corre, espera_a, sin_confirmar, terminan
from tests.comanda_pruebas import (
    MesaReal,
    agregar,
    codigo,
    comensales,
    confirmar,
    deshacer,
    mesa_confirmada,
)
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import Ceiba, ceiba

__all__ = ["ceiba"]

CLAVE = "agregar-3f1d5a70-9b2e-4c8f-a6d1-7e0b4c2f9a85"


async def con_clave(
    cliente: AsyncClient, token: str, platillo_id: UUID, clave: str = CLAVE, **cuerpo: Any
) -> Response:
    datos = {"platillo_id": str(platillo_id), "cantidad": 1, **cuerpo}
    cabeceras = {**con_token(token), "Idempotency-Key": clave}
    return await cliente.post(f"{P}/orden/items", json=datos, headers=cabeceras)


async def _items(sesion: AsyncSession, miembro_id: UUID | str | None = None) -> int:
    """Las filas de `item_orden`: lo que la cocina prepararía y la cuenta cobraría."""
    consulta = text(
        "SELECT count(*) FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
        "WHERE CAST(:m AS uuid) IS NULL OR o.miembro_id = CAST(:m AS uuid)"
    )
    return int(await sesion.scalar(consulta, {"m": str(miembro_id) if miembro_id else None}) or 0)


async def _guardadas(sesion: AsyncSession) -> list[tuple[int, dict[str, Any]]]:
    filas = await sesion.execute(
        text(
            "SELECT estado_http, respuesta FROM clave_idempotencia "
            "WHERE ambito LIKE 'orden\\_agregar:%'"
        )
    )
    return [(int(f[0]), dict(f[1])) for f in filas]


@pytest.mark.ac("AC-10.1")
async def test_repetir_la_clave_no_agrega_otro(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    primera = await con_clave(cliente, ana, pid, notas="Sin cebolla")
    assert primera.status_code == 201, primera.text
    assert "idempotent-replay" not in primera.headers

    repetida = await con_clave(cliente, ana, pid, notas="Sin cebolla")
    assert repetida.status_code == 201
    assert repetida.headers["idempotent-replay"] == "true"
    assert repetida.headers["cache-control"] == "private, no-store"
    assert repetida.json() == primera.json()
    assert await _items(sesion) == 1
    # Sólo el id de la orden: ni la nota ni los platillos se copian a otra tabla.
    assert await _guardadas(sesion) == [(201, {"orden_id": primera.json()["id"]})]


@pytest.mark.ac("AC-10.1")
async def test_dos_iguales_a_proposito_son_dos_y_sin_clave_tambien(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await con_clave(cliente, ana, pid)
    assert (await con_clave(cliente, ana, pid, "otro-toque")).status_code == 201
    assert await _items(sesion) == 2
    # Una pestaña abierta con la app de antes no manda la clave: cada petición agrega, como siempre.
    for _ in range(2):
        sin = await agregar(cliente, ana, pid)
        assert sin.status_code == 201
        assert "idempotent-replay" not in sin.headers
    assert await _items(sesion) == 4
    assert len(await _guardadas(sesion)) == 2


@pytest.mark.ac("AC-10.2")
async def test_la_repeticion_trae_la_orden_como_esta_ahora(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """El teléfono pinta lo que recibe: la de entonces borraría de la pantalla lo pedido después."""
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    item = (await con_clave(cliente, ana, pid)).json()["items"][0]["id"]
    await cliente.patch(f"{P}/orden/items/{item}", json={"cantidad": 3}, headers=con_token(ana))
    ahora = (await agregar(cliente, ana, pid)).json()
    assert ahora["subtotal"] == 400.0
    assert (await con_clave(cliente, ana, pid)).json() == ahora

    # Lo que la persona quitó no vuelve.
    for i in ahora["items"]:
        await cliente.delete(f"{P}/orden/items/{i['id']}", headers=con_token(ana))
    vacia = await con_clave(cliente, ana, pid)
    assert (vacia.status_code, vacia.json()["items"]) == (201, [])
    assert await _items(sesion) == 0


@pytest.mark.ac("AC-10.1")
async def test_tras_confirmar_o_deshacer_la_clave_no_agrega_otro(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    await con_clave(cliente, ana, pid)
    assert (await confirmar(cliente, ana)).json()["estado"] == "confirmada"
    confirmada = await con_clave(cliente, ana, pid)
    assert (confirmada.status_code, confirmada.json()["estado"]) == (201, "confirmada")
    # Con otra clave es otro platillo, y la orden confirmada no se cambia.
    assert codigo(await con_clave(cliente, ana, pid, "otro-toque")) == (403, "ORDEN_BLOQUEADA")

    await deshacer(cliente, ana)
    deshecha = await con_clave(cliente, ana, pid)
    assert deshecha.json()["estado"] == "armando"
    assert await _items(sesion) == 1


@pytest.mark.ac("AC-10.1")
async def test_con_la_ronda_enviada_y_otra_abierta_la_clave_no_agrega(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    primera = (await con_clave(cliente, ana, pid)).json()["id"]
    assert (await confirmar(cliente, ana)).json()["estado"] == "enviada"
    # Sin otra orden abierta: la que recibió el platillo, ya enviada.
    enviada = (await con_clave(cliente, ana, pid)).json()
    assert (enviada["id"], enviada["estado"], len(enviada["items"])) == (primera, "enviada", 1)
    # Con la segunda ronda abierta: la que se arma, no la de antes encima.
    segunda = (await agregar(cliente, ana, pid, 2)).json()
    assert segunda["id"] != primera
    assert (await con_clave(cliente, ana, pid)).json() == segunda
    assert await _items(sesion) == 2


@pytest.mark.ac("AC-10.1")
async def test_la_repeticion_vale_si_el_platillo_esta_en_la_cuenta(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Cerrar la cuenta con «confirmar» lo manda a la cocina y se cobra: un 409 diría que no."""
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await con_clave(cliente, ana, pid)
    await _cerrar(cliente, ana, "confirmar")
    repetida = await con_clave(cliente, ana, pid)
    assert (repetida.status_code, len(repetida.json()["items"])) == (201, 1)
    assert repetida.json()["estado"] == "enviada"
    assert codigo(await con_clave(cliente, ana, pid, "otro-toque")) == (409, "CUENTA_CERRADA")


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("con_otra_abierta", [False, True], ids=["sin-orden", "con-otra-orden"])
async def test_lo_que_se_descarto_no_es_una_repeticion(
    ceiba: Ceiba, sesion: AsyncSession, con_otra_abierta: bool
) -> None:
    """Cerrar la cuenta con «descartar» borra el platillo: un 201 diría que está. Reabierta la cuenta,
    la misma clave lo agrega, una vez, aunque ya haya otra orden abierta."""
    pid = ceiba.platillo_id
    ana = await ceiba.comensal()
    primera = (await con_clave(ceiba.cliente, ana, pid)).json()["id"]
    await _cerrar(ceiba.cliente, ana, "descartar")
    assert codigo(await con_clave(ceiba.cliente, ana, pid)) == (409, "CUENTA_CERRADA")
    assert await _items(sesion) == 0

    assert (await ceiba.en_miembro("cuenta/reabrir", ana)).status_code == 200
    antes = 0
    if con_otra_abierta:
        antes = len((await agregar(ceiba.cliente, ana, pid, 2)).json()["items"])
    vuelve = await con_clave(ceiba.cliente, ana, pid)
    assert vuelve.status_code == 201
    assert "idempotent-replay" not in vuelve.headers
    assert vuelve.json()["id"] != primera
    assert await _items(sesion) == antes + 1
    # Desde aquí la clave es de este platillo, no del que se descartó.
    otra_vez = await con_clave(ceiba.cliente, ana, pid)
    assert otra_vez.headers["idempotent-replay"] == "true"
    assert otra_vez.json() == vuelve.json()
    assert await _items(sesion) == antes + 1
    assert await _guardadas(sesion) == [(201, {"orden_id": vuelve.json()["id"]})]


@pytest.mark.ac("AC-10.1")
async def test_con_la_mesa_liberada_la_clave_recibe_el_410(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    ana = await ceiba.comensal()
    await con_clave(ceiba.cliente, ana, ceiba.platillo_id)
    assert (await ceiba.en_mesa("liberar", ana)).status_code == 200
    assert await _items(sesion) == 0
    repetida = await con_clave(ceiba.cliente, ana, ceiba.platillo_id)
    assert codigo(repetida) == (410, "SESION_CERRADA")


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("como", ["sale", "lo-quitan", "perdio-su-lugar"])
async def test_quien_ya_no_esta_en_la_mesa_recibe_su_403(ceiba: Ceiba, como: str) -> None:
    """«Agregado a tu orden» a quien ya no está en la mesa sería falso. Decide la persona, no la
    orden: la de quien sale se queda abierta en la base, y la de quien perdió su lugar, enviada."""
    ana = await ceiba.comensal()
    await con_clave(ceiba.cliente, ana, ceiba.platillo_id)
    if como == "sale":
        fuera = await ceiba.cliente.post(f"{P}/mesa/salir", headers=con_token(ana))
    elif como == "lo-quitan":
        fuera = await ceiba.en_miembro("quitar", ana)
    else:
        await ceiba.confirma(ana)
        await ceiba.cocina("servida")
        fuera = await ceiba.en_miembro("flotante", ana)
    assert fuera.status_code in (200, 204), fuera.text
    repetida = await con_clave(ceiba.cliente, ana, ceiba.platillo_id)
    assert codigo(repetida) == (403, "FUERA_DE_LA_MESA")


@pytest.mark.ac("AC-10.1")
async def test_la_clave_es_de_cada_comensal(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    de_ana = await con_clave(cliente, ana, pid)
    de_beto = await con_clave(cliente, beto, pid)
    assert de_beto.status_code == 201
    assert "idempotent-replay" not in de_beto.headers
    assert de_beto.json()["id"] != de_ana.json()["id"]
    assert await _items(sesion) == 2


@pytest.mark.ac("AC-10.1")
async def test_la_clave_de_agregar_no_es_la_de_confirmar(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Cada operación, su ámbito: agregar tampoco le recorta a confirmar sus claves guardadas."""
    pid = platillo.id
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    await con_clave(cliente, ana, pid)
    confirmada = await confirmar(cliente, ana, CLAVE)
    assert "idempotent-replay" not in confirmada.headers
    await deshacer(cliente, ana)
    for i in range(4):
        await con_clave(cliente, ana, pid, f"toque-{i}")
    assert (await confirmar(cliente, ana, CLAVE)).headers["idempotent-replay"] == "true"
    # Y a él le quedan las tres últimas, como a toda operación.
    assert len(await _guardadas(sesion)) == 3


@pytest.mark.ac("AC-10.1")
async def test_el_limite_solo_las_tres_ultimas_se_recuerdan(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """El precio del recorte, escrito en `idempotencia.py`: con cuatro respuestas perdidas, repetir el
    primero agrega otro. Los tres últimos no."""
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    for i in range(4):
        await con_clave(cliente, ana, pid, f"toque-{i}")
    for i in (1, 2, 3):
        repetida = await con_clave(cliente, ana, pid, f"toque-{i}")
        assert repetida.headers["idempotent-replay"] == "true"
    assert await _items(sesion) == 4
    assert "idempotent-replay" not in (await con_clave(cliente, ana, pid, "toque-0")).headers
    assert await _items(sesion) == 5


@pytest.mark.ac("AC-10.1")
async def test_un_rechazo_no_se_guarda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await _disponible(sesion, pid, False)
    assert codigo(await con_clave(cliente, ana, pid)) == (409, "PLATILLO_NO_DISPONIBLE")
    assert await _guardadas(sesion) == []
    await _disponible(sesion, pid, True)
    vuelve = await con_clave(cliente, ana, pid)
    assert vuelve.status_code == 201
    assert "idempotent-replay" not in vuelve.headers
    assert await _items(sesion) == 1


@pytest.mark.ac("AC-10.1")
async def test_repetir_el_que_lleno_el_tope_no_es_un_rechazo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await con_clave(cliente, ana, pid, cantidad=orden.TOPE_PIEZAS)
    assert codigo(await con_clave(cliente, ana, pid, "otro")) == (409, "TOPE_DE_PIEZAS")
    repetida = await con_clave(cliente, ana, pid, cantidad=orden.TOPE_PIEZAS)
    assert repetida.status_code == 201
    assert await _items(sesion) == 1


@pytest.mark.ac("AC-10.1")
async def test_una_clave_larga_es_422_y_una_vacia_es_no_mandarla(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await con_clave(cliente, ana, pid, "k" * 201)).status_code == 422
    assert (await con_clave(cliente, ana, pid, "k" * 200)).status_code == 201
    for _ in range(2):
        assert (await con_clave(cliente, ana, pid, "")).status_code == 201
    assert await _items(sesion) == 3


# ── Dos conexiones de verdad ─────────────────────────────────────────────────────────────────────


@dataclass
class Escena:
    mesa: MesaReal
    motor: AsyncEngine

    async def items(self, quien: Invitado) -> int:
        async with self.mesa.fabrica() as s:
            return await _items(s, quien.miembro_id)

    def agrega(
        self, quien: Invitado, clave: str | None = CLAVE, cantidad: int = 1
    ) -> Callable[[AsyncSession], Coroutine[Any, Any, orden.Agregado]]:
        return lambda s: orden.agregar_y_leer(
            s, quien, self.mesa.platillo_id, cantidad, clave=clave
        )


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield Escena(mesa, motor_pruebas)


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("cantidad", [1, orden.TOPE_PIEZAS], ids=["uno", "llena-el-tope"])
async def test_dos_copias_a_la_vez_dejan_un_platillo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, cantidad: int
) -> None:
    """La segunda llega antes de que la primera confirme: no ve su clave y espera la mesa. Con el
    candado la busca otra vez, y antes de contar el tope."""
    ana = await escena.mesa.comensal()
    agrega = escena.agrega(ana, cantidad=cantidad)
    async with sin_confirmar(escena, monkeypatch, agrega) as una, corre(escena, agrega) as otra:
        await espera_a(escena, otra.c, una.c)
        una.seguir.set()
        primera, segunda = await terminan(una, otra)
    assert (primera.repetida, segunda.repetida) == (False, True)
    assert primera.orden == segunda.orden
    assert await escena.items(ana) == 1


@pytest.mark.ac("AC-10.1")
async def test_dos_claves_a_la_vez_dejan_dos(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = await escena.mesa.comensal()
    async with (
        sin_confirmar(escena, monkeypatch, escena.agrega(ana)) as una,
        corre(escena, escena.agrega(ana, "otro-toque")) as otra,
    ):
        await espera_a(escena, otra.c, una.c)
        una.seguir.set()
        await terminan(una, otra)
    assert await escena.items(ana) == 2


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("pendientes", ["confirmar", "descartar"])
async def test_si_la_cuenta_se_cierra_entre_las_dos_copias_dice_lo_que_paso(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, pendientes: ciclo.Pendientes
) -> None:
    """Agrega una copia, se cierra la cuenta y la otra consigue la mesa: el candado ya la rechaza. Si
    el platillo quedó en la cuenta, ese rechazo sería falso; si se descartó, es la verdad. Con otra
    clave, en el mismo sitio, siempre es un rechazo."""
    ana = await escena.mesa.comensal()

    async def cierra(s: AsyncSession) -> None:
        await ciclo.cerrar_mi_cuenta(s, ana, pendientes=pendientes)

    async with (
        sin_confirmar(escena, monkeypatch, escena.agrega(ana)) as una,
        corre(escena, cierra) as cierre,
    ):
        await espera_a(escena, cierre.c, una.c)
        async with (
            corre(escena, escena.agrega(ana)) as copia,
            corre(escena, escena.agrega(ana, "otro-toque")) as otro,
        ):
            await espera_a(escena, copia.c, una.c, cierre.c, otro.c)
            await espera_a(escena, otro.c, una.c, cierre.c, copia.c)
            una.seguir.set()
            _, _, repetida, rechazado = await terminan(una, cierre, copia, otro)
    assert isinstance(rechazado, ErrorCarta)
    assert rechazado.codigo == "CUENTA_CERRADA"
    if pendientes == "confirmar":
        assert repetida.repetida is True
        assert await escena.items(ana) == 1
    else:
        assert isinstance(repetida, ErrorCarta)
        assert repetida.codigo == "CUENTA_CERRADA"
        assert await escena.items(ana) == 0


@pytest.mark.ac("AC-10.1")
async def test_dos_copias_tras_reabrir_la_cuenta_dejan_un_platillo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La clave apunta a la orden que se descartó: la primera copia la vuelve a guardar, y la segunda,
    que esperaba la mesa, la encuentra."""
    ana = await escena.mesa.comensal()
    async with escena.mesa.fabrica() as s:
        await escena.agrega(ana)(s)
        await ciclo.cerrar_mi_cuenta(s, ana, pendientes="descartar")
        await _reabrir(s, ana)
    agrega = escena.agrega(ana)
    async with sin_confirmar(escena, monkeypatch, agrega) as una, corre(escena, agrega) as otra:
        await espera_a(escena, otra.c, una.c)
        una.seguir.set()
        primera, segunda = await terminan(una, otra)
    assert (primera.repetida, segunda.repetida) == (False, True)
    assert await escena.items(ana) == 1


@pytest.mark.ac("AC-10.2")
async def test_la_repeticion_no_espera_a_la_mesa(escena: Escena) -> None:
    ana = await escena.mesa.comensal()
    async with escena.mesa.fabrica() as s:
        await escena.agrega(ana)(s)
    candado = "SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"
    async with (
        carreras_pruebas.testigo(escena, candado, s=ana.sesion_id) as t,
        corre(escena, escena.agrega(ana)) as copia,
    ):
        (repetida,) = await terminan(copia)
        await t.s.rollback()
    assert repetida.repetida is True


# ── Ayudantes ──────────────────────────────────────────────────────────────────────────


async def _cerrar(cliente: AsyncClient, token: str, pendientes: str) -> None:
    respuesta = await cliente.post(
        f"{P}/cuenta/cerrar", json={"pendientes": pendientes}, headers=con_token(token)
    )
    assert respuesta.status_code == 200, respuesta.text


async def _reabrir(sesion: AsyncSession, quien: Invitado) -> None:
    """Lo que deja «Reabrir», sin una persona del personal en la escena (la ruta, en las de arriba)."""
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'activo', cuenta_cerrada_en = NULL WHERE id = :m"),
        {"m": quien.miembro_id},
    )
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'activa' WHERE id = :s"), {"s": quien.sesion_id}
    )
    await sesion.commit()


async def _disponible(sesion: AsyncSession, platillo_id: UUID, disponible: bool) -> None:
    await sesion.execute(
        text("UPDATE platillo SET disponible = :d WHERE id = :p"),
        {"d": disponible, "p": platillo_id},
    )
    await sesion.commit()
