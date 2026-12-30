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
from app.services import orden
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
async def test_la_repeticion_vale_con_la_cuenta_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Un 409 diría que no se agregó, y sí: está en su cuenta."""
    pid = platillo.id
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await con_clave(cliente, ana, pid)
    yo = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["yo"]
    await _cerrar_cuenta(sesion, yo)
    repetida = await con_clave(cliente, ana, pid)
    assert (repetida.status_code, len(repetida.json()["items"])) == (201, 1)
    assert codigo(await con_clave(cliente, ana, pid, "otro-toque")) == (409, "CUENTA_CERRADA")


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
async def test_si_la_cuenta_se_cierra_entre_las_dos_copias_no_dice_que_no(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Agrega una copia, se cierra la cuenta y la otra consigue la mesa: el candado ya la rechaza,
    pero el platillo está. Con otra clave, en el mismo sitio, sí es un rechazo."""
    ana = await escena.mesa.comensal()

    async def cierra(s: AsyncSession) -> None:
        await s.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": ana.sesion_id}
        )
        await _cerrar_cuenta(s, ana.miembro_id)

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
    assert repetida.repetida is True
    assert isinstance(rechazado, ErrorCarta)
    assert rechazado.codigo == "CUENTA_CERRADA"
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


# ── Escrituras directas ──────────────────────────────────────────────────────────────────────────


async def _cerrar_cuenta(sesion: AsyncSession, miembro_id: UUID | str) -> None:
    await sesion.execute(
        text(
            "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
            "WHERE id = :m"
        ),
        {"m": str(miembro_id)},
    )
    await sesion.commit()


async def _disponible(sesion: AsyncSession, platillo_id: UUID, disponible: bool) -> None:
    await sesion.execute(
        text("UPDATE platillo SET disponible = :d WHERE id = :p"),
        {"d": disponible, "p": platillo_id},
    )
    await sesion.commit()
