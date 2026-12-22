"""T-4.32: las tres horas del piso (`ultima_servida_en`, `cuenta_cerrada_en`, `pagada_en`) para
los relojes de la app del personal (AC-30.11), en cada transición del ciclo, con el cambio de
versión de `GET /op/mesas` y del panel. El teléfono del comensal no las recibe.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Usuario
from tests import fabricas
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import OP, Ceiba, ceiba  # noqa: F401 (la fixture)

HORAS = ("ultima_servida_en", "cuenta_cerrada_en", "pagada_en")
A = "/api/v1/admin"


class Piso:
    """La mesa 7 vista por el personal y por el dueño, con su `ETag` a cada paso."""

    def __init__(self, c: Ceiba, dueno: dict[str, str]) -> None:
        self.ceiba = c
        self.dueno = dueno
        self.etags: list[tuple[str, str]] = []

    async def mesa(self) -> dict[str, Any]:
        """La mesa 7 de `GET /op/mesas`, igual que la del panel y la del detalle."""
        del_personal = await self.ceiba.cliente.get(f"{OP}/mesas", headers=self.ceiba.marisol)
        assert del_personal.status_code == 200, del_personal.text
        (mesa,) = del_personal.json()["mesas"]
        del_dueno = await self.ceiba.cliente.get(
            f"{A}/restaurantes/{self.ceiba.restaurante.id}/mesas-vivo", headers=self.dueno
        )
        assert del_dueno.status_code == 200, del_dueno.text
        (suya,) = del_dueno.json()["mesas"]
        detalle = (await self.ceiba.detalle())["mesa"]
        for otra in (suya, detalle):
            assert {h: otra[h] for h in HORAS} == {h: mesa[h] for h in HORAS}
        self.etags.append((del_personal.headers["etag"], del_dueno.headers["etag"]))
        return mesa

    def cambio_de_version(self) -> bool:
        """Las dos versiones (la del personal y la del panel) son distintas que las de antes."""
        (antes_op, antes_dueno), (op, dueno) = self.etags[-2], self.etags[-1]
        return antes_op != op and antes_dueno != dueno


@pytest.fixture
async def piso(ceiba: Ceiba, sesion: AsyncSession) -> Piso:  # noqa: F811
    operador = await fabricas.crear_operador(sesion, ceiba.restaurante)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return Piso(ceiba, cabecera_admin(usuario.firebase_uid))


async def _comandas(ceiba: Ceiba) -> list[dict[str, Any]]:  # noqa: F811
    return sorted((await ceiba.detalle())["comandas"], key=lambda c: c["secuencia"])


async def _cocina(ceiba: Ceiba, comanda_id: str, *pasos: str) -> None:  # noqa: F811
    for paso in pasos:
        r = await ceiba.accion(f"/comandas/{comanda_id}/{paso}")
        assert r.status_code == 200, r.text


def _hora(texto: str) -> datetime:
    return datetime.fromisoformat(texto)


@pytest.mark.ac("AC-30.11")
async def test_la_sobremesa_cuenta_desde_la_ultima_comanda_servida(piso: Piso) -> None:
    c = piso.ceiba
    token = await c.comensal()
    assert {h: (await piso.mesa())[h] for h in HORAS} == dict.fromkeys(HORAS)

    await c.ronda([token])
    (primera,) = await _comandas(c)
    assert (await piso.mesa())["ultima_servida_en"] is None  # en la cocina no hay sobremesa
    await _cocina(c, primera["id"], "atender")
    assert (await piso.mesa())["ultima_servida_en"] is None
    await _cocina(c, primera["id"], "servir")
    (primera,) = await _comandas(c)
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert _hora(mesa["ultima_servida_en"]) == _hora(primera["servida_en"])

    # Piden postre: mientras no se sirva, la hora de la sobremesa es la de lo ya servido.
    await c.ronda([token])
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert _hora(mesa["ultima_servida_en"]) == _hora(primera["servida_en"])
    postre = (await _comandas(c))[1]
    await _cocina(c, postre["id"], "atender", "servir")
    postre = (await _comandas(c))[1]
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert _hora(mesa["ultima_servida_en"]) == _hora(postre["servida_en"])
    assert _hora(postre["servida_en"]) > _hora(primera["servida_en"])


@pytest.mark.ac("AC-30.11")
async def test_cancelar_una_segunda_ronda_no_borra_la_hora_de_la_primera(piso: Piso) -> None:
    c = piso.ceiba
    token = await c.comensal()
    await c.ronda([token])
    (primera,) = await _comandas(c)
    await _cocina(c, primera["id"], "atender", "servir")
    await c.ronda([token])
    (primera, segunda) = await _comandas(c)
    await piso.mesa()

    ((item,),) = [c["items"] for c in segunda["por_comensal"]]
    r = await c.accion(f"/items/{item['item_id']}/cancelar", {"sesion_id": c.sesion_id(token)})
    assert r.status_code == 200, r.text
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert mesa["ultima_comanda"]["estado"] == "cancelada"
    assert _hora(mesa["ultima_servida_en"]) == _hora(primera["servida_en"])


@pytest.mark.ac("AC-30.11")
async def test_pagando_y_por_limpiar_y_al_reabrir_o_limpiar_se_quitan(piso: Piso) -> None:
    c = piso.ceiba
    uno, dos = await c.comensales(2)
    await c.ronda([uno, dos])
    (comanda,) = await _comandas(c)
    await _cocina(c, comanda["id"], "atender", "servir")
    servida_en = (await piso.mesa())["ultima_servida_en"]

    # Cerrar todas las cuentas: empieza «Pagando».
    r = await c.en_mesa("cuentas/cerrar", uno, quien=c.ernesto)
    assert r.status_code == 200, r.text
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert mesa["estado"] == "cuenta_cerrada"
    assert mesa["cuenta_cerrada_en"] is not None and mesa["pagada_en"] is None
    assert mesa["ultima_servida_en"] == servida_en

    # Reabrir una cuenta: la mesa vuelve a pedir y la hora de «Pagando» se va.
    r = await c.en_miembro("cuenta/reabrir", uno, quien=c.ernesto)
    assert r.status_code == 200, r.text
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert mesa["estado"] == "abierta"
    assert mesa["cuenta_cerrada_en"] is None and mesa["pagada_en"] is None
    assert mesa["ultima_servida_en"] == servida_en

    # Vuelve a cerrar y se validan los dos pagos: sólo el último pone «Por limpiar».
    r = await c.en_miembro("cuenta/cerrar", uno)
    assert r.status_code == 200, r.text
    cerrada_en = (await piso.mesa())["cuenta_cerrada_en"]
    assert cerrada_en is not None
    r = await c.en_miembro("pago/validar", uno)
    assert r.status_code == 200, r.text
    mesa = await piso.mesa()
    assert mesa["pagada_en"] is None and mesa["cuenta_cerrada_en"] == cerrada_en
    r = await c.en_miembro("pago/validar", dos)
    assert r.status_code == 200, r.text
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert mesa["estado"] == "pagada" and mesa["cuenta_cerrada_en"] == cerrada_en
    assert _hora(mesa["pagada_en"]) >= _hora(cerrada_en)

    # Mesa limpia: libre, sin ninguna de las tres.
    r = await c.en_mesa("limpia", uno)
    assert r.status_code == 200, r.text
    mesa = await piso.mesa()
    assert piso.cambio_de_version()
    assert mesa["estado"] == "libre"
    assert {h: mesa[h] for h in HORAS} == dict.fromkeys(HORAS)


def _claves(valor: Any) -> set[str]:
    if isinstance(valor, dict):
        return set(valor) | {c for v in valor.values() for c in _claves(v)}
    if isinstance(valor, list):
        return {c for v in valor for c in _claves(v)}
    return set()


async def _del_telefono(cliente: AsyncClient, token: str) -> set[str]:
    r = await cliente.get(f"{P}/sesion", headers=con_token(token))
    assert r.status_code == 200, r.text
    cuenta = await cliente.get(f"{P}/cuenta", headers=con_token(token))
    assert cuenta.status_code == 200, cuenta.text
    return _claves(r.json()) | _claves(cuenta.json())


@pytest.mark.ac("AC-30.11")
async def test_el_telefono_del_comensal_no_recibe_ninguna_de_las_tres_horas(piso: Piso) -> None:
    """Los relojes son del personal: ni `GET /p/sesion` ni la cuenta propia publican estas
    horas en ninguna fase (con la comanda servida, la cuenta cerrada y la mesa pagada)."""
    c = piso.ceiba
    token = await c.comensal()
    await c.ronda([token])
    (comanda,) = await _comandas(c)
    await _cocina(c, comanda["id"], "atender", "servir")
    assert _claves(await piso.mesa()).issuperset(HORAS)  # el personal sí las tiene
    vistas = await _del_telefono(c.cliente, token)
    r = await c.en_miembro("cuenta/cerrar", token)
    assert r.status_code == 200, r.text
    vistas |= await _del_telefono(c.cliente, token)
    r = await c.en_miembro("pago/validar", token)
    assert r.status_code == 200, r.text
    vistas |= await _del_telefono(c.cliente, token)
    assert vistas.isdisjoint(HORAS), vistas & set(HORAS)


async def test_un_comensal_recien_llegado_no_deja_horas(piso: Piso) -> None:
    """Sin nada servido, cerrado ni pagado las tres van en `null`, también con la mesa pidiendo."""
    c = piso.ceiba
    token = await c.comensal()
    await c.agrega(token)
    mesa = await piso.mesa()
    assert mesa["platillos_sin_confirmar"] is True
    assert {h: mesa[h] for h in HORAS} == dict.fromkeys(HORAS)
    assert UUID(mesa["sesion_id"]) == UUID(c.sesion_id(token))
