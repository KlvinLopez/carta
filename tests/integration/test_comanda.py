"""T-3.2: la comanda de la mesa (US-12: AC-12.1, AC-12.5).

Cuando todos los activos de la ronda confirmaron, sale **una** comanda con su `secuencia`, sus
órdenes (`comanda_orden`), `total_estimado`, `num_comensales` y la mesa de la sesión; la sesión
pasa a `lista_para_enviar` y las órdenes a `enviada`. «Activos» excluye retirados, flotantes y
cuentas cerradas (enmienda de AC-12.1). Las carreras usan **dos conexiones reales** con datos
confirmados (skill /pruebas §3) y su propia limpieza.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from decimal import Decimal
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import (
    Comanda,
    ComandaOrden,
    EstadoComanda,
    Mesa,
    OrdenPersonal,
    Platillo,
    SesionGrupal,
)
from app.services import orden
from app.services import sesion as servicio_sesion
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import (
    MesaReal,
    agregar,
    comandas_de,
    comensales,
    confirmar,
    mesa_confirmada,
    pedir_y_confirmar,
)
from tests.invitado_pruebas import P, con_token


async def _yo(cliente: AsyncClient, token: str) -> dict[str, str]:
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(token))).json()
    return {"miembro": estado["yo"], "sesion": estado["id"]}


@pytest.mark.ac("AC-12.1")
async def test_con_todos_listos_sale_una_comanda_completa(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id, 2)
    await agregar(cliente, beto, platillo.id)
    primera = await confirmar(cliente, ana)
    assert primera.json()["estado"] == "confirmada"
    sesion_id = (await _yo(cliente, ana))["sesion"]
    assert await comandas_de(sesion, sesion_id) == []

    segunda = await confirmar(cliente, beto)
    assert segunda.json()["estado"] == "enviada"
    (comanda,) = await comandas_de(sesion, sesion_id)
    assert (comanda.secuencia, comanda.estado) == (1, EstadoComanda.abierta)
    assert comanda.total_estimado == Decimal("300.00")
    assert comanda.num_comensales == 2
    assert comanda.mesa_id == mesa.id
    assert comanda.restaurante_id == mesa.restaurante_id
    ordenes = set(
        (
            await sesion.scalars(
                select(ComandaOrden.orden_id).where(ComandaOrden.comanda_id == comanda.id)
            )
        ).all()
    )
    assert ordenes == {UUID(primera.json()["id"]), UUID(segunda.json()["id"])}
    grupal = await sesion.get(SesionGrupal, UUID(sesion_id), populate_existing=True)
    assert grupal is not None and grupal.estado == "lista_para_enviar"
    for orden_id in ordenes:
        o = await sesion.get(OrdenPersonal, orden_id, populate_existing=True)
        assert o is not None and (o.estado, o.bloqueada) == ("enviada", True)

    estado = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()
    assert estado["estado"] == "lista_para_enviar"
    assert [(c["secuencia"], c["estado"]) for c in estado["comandas"]] == [(1, "abierta")]
    assert estado["comandas"][0]["id"] == str(comanda.id)
    # Lo enviado ya no sale como «armando»: los ítems de cada miembro son de la ronda en curso.
    assert all(m["items"] is None and m["estado"] == "armando" for m in estado["miembros"])
    assert estado["mi_orden"] is None


@pytest.mark.ac("AC-12.1")
@pytest.mark.parametrize(
    "cambio",
    [
        "estado = 'retirado', retirado_en = now()",
        "estado = 'flotante'",
        "estado = 'cuenta_cerrada', cuenta_cerrada_en = now()",
    ],
)
async def test_retirados_flotantes_y_cuentas_cerradas_no_detienen_la_ronda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo, cambio: str
) -> None:
    ana, beto, caro = await comensales(cliente, mesa.codigo_publico, 3)
    await agregar(cliente, caro, platillo.id)  # Caro tenía algo a medias
    yo_caro = await _yo(cliente, caro)
    await sesion.execute(
        text(f"UPDATE miembro_sesion SET {cambio} WHERE id = :m"), {"m": yo_caro["miembro"]}
    )
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(UUID(yo_caro["sesion"]))
    await pedir_y_confirmar(cliente, ana, platillo.id)
    assert await comandas_de(sesion, yo_caro["sesion"]) == []
    assert (await pedir_y_confirmar(cliente, beto, platillo.id)).json()["estado"] == "enviada"
    (comanda,) = await comandas_de(sesion, yo_caro["sesion"])
    assert comanda.num_comensales == 2  # la orden a medias de Caro no entra


@pytest.mark.ac("AC-12.1")
async def test_quien_no_ha_pedido_detiene_la_primera_ronda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Ronda 1: «3 de 4 listos». Un comensal que entró y no pidió nada aún cuenta."""
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    assert await comandas_de(sesion, (await _yo(cliente, beto))["sesion"]) == []
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(beto))).json()
    assert (estado["listos"], estado["total_miembros"]) == (1, 2)


@pytest.mark.ac("AC-12.5")
async def test_la_comanda_no_se_pierde(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Regla dura 8: la comanda persiste hasta un estado terminal. Deshacer, una ronda nueva o
    cambiar la orden siguiente no la tocan, y la base no deja borrar sus órdenes."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    enviada = await pedir_y_confirmar(cliente, ana, platillo.id)
    sesion_id = (await _yo(cliente, ana))["sesion"]
    (comanda,) = await comandas_de(sesion, sesion_id)
    assert (await cliente.post(f"{P}/orden/deshacer", headers=con_token(ana))).status_code == 409
    await agregar(cliente, ana, platillo.id, 3)
    (igual,) = await comandas_de(sesion, sesion_id)
    assert (igual.id, igual.estado, igual.total_estimado) == (
        comanda.id,
        EstadoComanda.abierta,
        Decimal("100.00"),
    )
    with pytest.raises(Exception, match="bloqueada|INV-3"):
        async with sesion.begin_nested():
            async with borrado_fisico(sesion):
                await sesion.execute(
                    text("DELETE FROM orden_personal WHERE id = :o"), {"o": enviada.json()["id"]}
                )


@pytest.mark.ac("AC-12.1")
async def test_la_orden_confirmada_de_un_retirado_no_entra_en_la_comanda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """B4: Caro confirma, el personal la retira; Ana y Beto confirman. La comanda lleva sus dos
    órdenes y la de Caro se queda `confirmada` (la resuelve T-3.11)."""
    ana, beto, caro = await comensales(cliente, mesa.codigo_publico, 3)
    orden_caro = (await pedir_y_confirmar(cliente, caro, platillo.id)).json()["id"]
    yo_caro = await _yo(cliente, caro)
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() WHERE id = :m"),
        {"m": yo_caro["miembro"]},
    )
    await sesion.commit()
    await pedir_y_confirmar(cliente, ana, platillo.id)
    assert (await pedir_y_confirmar(cliente, beto, platillo.id)).json()["estado"] == "enviada"
    (comanda,) = await comandas_de(sesion, yo_caro["sesion"])
    assert comanda.num_comensales == 2
    ordenes = (
        await sesion.scalars(
            select(ComandaOrden.orden_id).where(ComandaOrden.comanda_id == comanda.id)
        )
    ).all()
    assert len(ordenes) == 2 and UUID(orden_caro) not in ordenes
    de_caro = await sesion.get(OrdenPersonal, UUID(orden_caro), populate_existing=True)
    assert de_caro is not None and de_caro.estado == "confirmada"


@pytest.mark.ac("AC-12.1")
async def test_cuenta_cerrada_en_basta_aunque_el_estado_diga_activo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """B5: Caro tiene `cuenta_cerrada_en` con `estado = 'activo'` (la base lo admite) y no
    pidió nada: no es activa y no detiene la ronda 1 de Ana y Beto."""
    ana, beto, caro = await comensales(cliente, mesa.codigo_publico, 3)
    yo_caro = await _yo(cliente, caro)
    await sesion.execute(
        text("UPDATE miembro_sesion SET cuenta_cerrada_en = now() WHERE id = :m"),
        {"m": yo_caro["miembro"]},
    )
    await sesion.commit()
    await pedir_y_confirmar(cliente, ana, platillo.id)
    assert (await pedir_y_confirmar(cliente, beto, platillo.id)).json()["estado"] == "enviada"
    (comanda,) = await comandas_de(sesion, yo_caro["sesion"])
    assert comanda.num_comensales == 2


# ---------------------------------------------------------------------------
# Carreras con dos conexiones reales
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _comandas_reales(mesa_real: MesaReal, sesion_id: UUID) -> list[tuple[int, int]]:
    async with mesa_real.fabrica() as s:
        filas = (
            await s.execute(
                select(Comanda.secuencia, func.count(ComandaOrden.orden_id))
                .join(ComandaOrden, ComandaOrden.comanda_id == Comanda.id)
                .where(Comanda.sesion_id == sesion_id)
                .group_by(Comanda.secuencia)
                .order_by(Comanda.secuencia)
            )
        ).all()
    return [(int(a), int(b)) for a, b in filas]


@pytest.mark.ac("AC-12.1")
async def test_dos_confirmaciones_simultaneas_crean_una_sola_comanda(
    mesa_real: MesaReal,
) -> None:
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.agregar(beto)
    resultados = await asyncio.gather(
        mesa_real.confirmar(ana), mesa_real.confirmar(beto), return_exceptions=True
    )
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    confirmaciones = [r for r in resultados if isinstance(r, orden.Confirmacion)]
    assert sum(c.comanda_id is not None for c in confirmaciones) == 1
    assert await _comandas_reales(mesa_real, ana.sesion_id) == [(1, 2)]


@pytest.mark.ac("AC-12.1")
async def test_rondas_simultaneas_no_repiten_secuencia(mesa_real: MesaReal) -> None:
    """`comanda.secuencia` es `max + 1` bajo el `FOR UPDATE` de la sesión: con 8 comensales
    pidiendo y confirmando a la vez en rondas sueltas no hay `UniqueViolation` y cada orden
    confirmada sale en exactamente una comanda (nota del brief: con `max + 1` sin candado,
    10 inserciones simultáneas daban 4 errores)."""
    comensales_ = [await mesa_real.comensal() for _ in range(8)]
    # Ronda 1 entre todos, para que las siguientes sean sueltas.
    for invitado in comensales_:
        await mesa_real.agregar(invitado)
    for invitado in comensales_:
        await mesa_real.confirmar(invitado)

    async def ronda(invitado: Invitado) -> None:
        await mesa_real.agregar(invitado)
        await mesa_real.confirmar(invitado)

    resultados = await asyncio.gather(*(ronda(i) for i in comensales_), return_exceptions=True)
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    comandas = await _comandas_reales(mesa_real, comensales_[0].sesion_id)
    assert [s for s, _ in comandas] == list(range(1, len(comandas) + 1))
    assert sum(n for _, n in comandas) == 16
    async with mesa_real.fabrica() as s:
        pendientes = await s.scalar(
            select(func.count())
            .select_from(OrdenPersonal)
            .where(
                OrdenPersonal.sesion_id == comensales_[0].sesion_id,
                OrdenPersonal.estado != "enviada",
            )
        )
    assert pendientes == 0


@pytest.mark.ac("AC-11.3")
async def test_deshacer_y_la_confirmacion_que_cierra_la_ronda_no_se_cruzan(
    mesa_real: MesaReal,
) -> None:
    """B2: Ana ya confirmó; Beto confirma mientras Ana deshace (dos conexiones). Gane quien
    gane, nunca sale una comanda con la orden de Ana en `armando`: o Ana deshizo antes (no hay
    comanda) o la comanda salió con las dos y Ana recibe `SESION_YA_ENVIADA`."""
    for _ in range(5):
        ana = await mesa_real.comensal()
        beto = await mesa_real.comensal()
        await mesa_real.agregar(ana)
        await mesa_real.agregar(beto)
        await mesa_real.confirmar(ana)

        async def deshacer_ana(invitado: Invitado = ana) -> object:
            async with mesa_real.fabrica() as s:
                return await orden.deshacer(s, invitado)

        resultados = await asyncio.gather(
            mesa_real.confirmar(beto), deshacer_ana(), return_exceptions=True
        )
        confirmacion, deshecha = resultados
        assert isinstance(confirmacion, orden.Confirmacion), confirmacion
        async with mesa_real.fabrica() as s:
            filas = (
                await s.execute(
                    select(OrdenPersonal.miembro_id, OrdenPersonal.estado)
                    .join(ComandaOrden, ComandaOrden.orden_id == OrdenPersonal.id)
                    .where(OrdenPersonal.sesion_id == ana.sesion_id)
                )
            ).all()
        assert all(estado == "enviada" for _, estado in filas), filas
        if confirmacion.comanda_id is None:  # Ana deshizo primero
            assert isinstance(deshecha, orden.OrdenDeMiembro) and deshecha.estado == "armando"
        else:  # la comanda salió primero, con las dos órdenes
            assert {m for m, _ in filas} >= {ana.miembro_id, beto.miembro_id}
            assert isinstance(deshecha, ErrorCarta) and deshecha.codigo == "SESION_YA_ENVIADA"
        # Mesa nueva para la siguiente vuelta: se cierra la sesión.
        async with mesa_real.fabrica() as s:
            await s.execute(
                text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
                {"s": ana.sesion_id},
            )
            await s.commit()
        servicio_sesion.cache_estados.vaciar()


@pytest.mark.ac("AC-29.2")
async def test_quitar_el_ultimo_item_mientras_otro_confirma_saca_una_ronda(
    mesa_real: MesaReal,
) -> None:
    """Code-review del PR 61, con dos conexiones: en la ronda 2 Beto quita su último ítem
    mientras Ana confirma. Gane quien gane el candado, sale exactamente una comanda de la ronda
    2 (la de Ana), nunca la orden vacía de Beto, y sin 40P01."""
    for _ in range(5):
        ana = await mesa_real.comensal()
        beto = await mesa_real.comensal()
        for invitado in (ana, beto):
            await mesa_real.agregar(invitado)
        for invitado in (ana, beto):
            await mesa_real.confirmar(invitado)
        async with mesa_real.fabrica() as s:
            item_beto = (await orden.agregar(s, beto, mesa_real.platillo_id)).id
        await mesa_real.agregar(ana)

        async def quitar_beto(invitado: Invitado = beto, item_id: UUID = item_beto) -> object:
            async with mesa_real.fabrica() as s:
                return await orden.quitar(s, invitado, item_id)

        resultados = await asyncio.gather(
            mesa_real.confirmar(ana), quitar_beto(), return_exceptions=True
        )
        assert not [r for r in resultados if isinstance(r, BaseException)], resultados
        assert await _comandas_reales(mesa_real, ana.sesion_id) == [(1, 2), (2, 1)]
        async with mesa_real.fabrica() as s:
            de_beto = await s.scalar(
                select(OrdenPersonal.estado).where(
                    OrdenPersonal.miembro_id == beto.miembro_id,
                    OrdenPersonal.estado.in_(("armando", "confirmada")),
                )
            )
            assert de_beto == "armando"
            await s.execute(
                text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
                {"s": ana.sesion_id},
            )
            await s.commit()
        servicio_sesion.cache_estados.vaciar()
