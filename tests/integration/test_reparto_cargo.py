"""T-3.1: la cuenta de un comensal sobre el reparto del cargo, en centavos (Spec 001 §7).

Un cargo nuevo tiene exactamente una fila al 100 %; la suma de las partes de un cargo es
exactamente su subtotal en centavos (ni se pierde ni se crea un centavo) con el resto en la
última fila por `posicion`; se excluyen los ítems cancelados por el personal y los comensales
retirados. Propiedad de `repartir` con casos aleatorios de semilla fija (no hay `hypothesis`).
"""

from __future__ import annotations

import random
from decimal import Decimal
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import Invitado
from app.db.models import CategoriaMenu, ItemOrden, Mesa, Platillo, RepartoCargo, Restaurante
from app.services import orden
from app.services import sesion as servicio_sesion
from tests.fabricas import crear_personal, crear_platillo
from tests.orden_pruebas import comensal, poner_miembro, poner_orden


@pytest.fixture(autouse=True)
def _cache_limpia() -> None:
    servicio_sesion.cache_estados.vaciar()


async def _confirmar(sesion: AsyncSession, invitado: Invitado) -> UUID:
    """Confirma la orden viva del comensal como lo hará T-3.2 (estado y `bloqueada`)."""
    viva = await orden.orden_viva(sesion, invitado.miembro_id)
    assert viva is not None
    orden_id = viva.id
    await poner_orden(sesion, orden_id, "confirmada")
    return orden_id


# ---------------------------------------------------------------------------
# Propiedad de `repartir`
# ---------------------------------------------------------------------------


def _partes_al_100(azar: random.Random) -> list[tuple[int, int]]:
    cuantas = azar.randint(1, 12)
    cortes = sorted(azar.sample(range(1, 10000), cuantas - 1))
    tramos = [b - a for a, b in zip([0, *cortes], [*cortes, 10000], strict=True)]
    posiciones = azar.sample(range(1, 50), cuantas)
    return list(zip(posiciones, tramos, strict=True))


@pytest.mark.ac("AC-10.2")
def test_repartir_no_pierde_ni_crea_un_centavo() -> None:
    azar = random.Random(20261130)
    for _ in range(5000):
        subtotal = azar.choice([0, 1, 2, 3, 99, 3333, 9999, 10001, azar.randint(0, 10**12)])
        partes = _partes_al_100(azar)
        importes = orden.repartir(subtotal, partes)

        assert sum(importes) == subtotal
        ultima = max(range(len(partes)), key=lambda i: partes[i][0])
        for i, ((_, pb), importe) in enumerate(zip(partes, importes, strict=True)):
            piso = subtotal * pb // 10000
            if i == ultima:
                assert piso <= importe < piso + len(partes)
            else:
                assert importe == piso
        # Determinista: no depende del orden en que llegan las filas.
        revueltas = list(range(len(partes)))
        azar.shuffle(revueltas)
        otra = orden.repartir(subtotal, [partes[i] for i in revueltas])
        assert [otra[revueltas.index(i)] for i in range(len(partes))] == importes


@pytest.mark.ac("AC-10.2")
def test_repartir_casos_fijos() -> None:
    assert orden.repartir(3333, [(1, 10000)]) == [3333]
    # 33.33 entre tres a partes casi iguales: el resto (2 centavos) a la última posición.
    assert orden.repartir(3333, [(1, 3333), (2, 3333), (3, 3334)]) == [1110, 1110, 1113]
    assert orden.repartir(3333, [(3, 3334), (1, 3333), (2, 3333)]) == [1113, 1110, 1110]
    assert orden.repartir(1, [(1, 5000), (2, 5000)]) == [0, 1]
    assert orden.repartir(0, [(1, 10000)]) == [0]
    assert orden.repartir(100, []) == []
    # Un reparto incompleto (50 %) reparte la mitad, sin inventar el resto.
    assert orden.repartir(101, [(1, 2500), (2, 2500)]) == [25, 25]
    for malas in ([(1, 0)], [(1, 10001)], [(1, 6000), (2, 6000)]):
        with pytest.raises(ValueError):
            orden.repartir(100, malas)
    with pytest.raises(ValueError):
        orden.repartir(-1, [(1, 10000)])


def test_a_centavos_es_exacto() -> None:
    assert orden.a_centavos(Decimal("33.33")) == 3333
    assert orden.a_centavos(Decimal("99999999.99")) == 9999999999
    assert orden.a_centavos(Decimal("0")) == 0
    with pytest.raises(ValueError):
        orden.a_centavos(Decimal("0.001"))


# ---------------------------------------------------------------------------
# Sobre la base
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-10.1")
async def test_cada_cargo_nuevo_tiene_una_sola_fila_al_100(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    items = [
        (await orden.agregar(sesion, ana, pid, 2)).id,
        (await orden.agregar(sesion, ana, pid, 1)).id,
        (await orden.agregar(sesion, beto, pid, 3)).id,
    ]
    filas = (
        await sesion.execute(
            select(RepartoCargo.item_id, RepartoCargo.miembro_id, RepartoCargo.parte_pb).where(
                RepartoCargo.item_id.in_(items)
            )
        )
    ).all()
    assert sorted(filas) == sorted(
        [
            (items[0], ana.miembro_id, 10000),
            (items[1], ana.miembro_id, 10000),
            (items[2], beto.miembro_id, 10000),
        ]
    )
    # Y quien pidió es quien responde.
    pidieron = (
        await sesion.execute(
            select(ItemOrden.id, ItemOrden.pedido_por_miembro_id).where(ItemOrden.id.in_(items))
        )
    ).all()
    assert dict(pidieron) == {
        items[0]: ana.miembro_id,
        items[1]: ana.miembro_id,
        items[2]: beto.miembro_id,
    }


@pytest.mark.ac("AC-10.2")
async def test_tres_items_de_33_33_suman_9999_centavos(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    cafe = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("33.33"))
    cafe_id = cafe.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    for _ in range(3):
        await orden.agregar(sesion, ana, cafe_id)
    await orden.agregar(sesion, beto, cafe_id)

    # Lo que se arma todavía no es cargo; como total estimado, sí.
    assert (await orden.consumo_por_miembro(sesion, ana.sesion_id)).por_miembro == {
        ana.miembro_id: 0,
        beto.miembro_id: 0,
    }
    estimado = await orden.consumo_por_miembro(sesion, ana.sesion_id, incluir_sin_confirmar=True)
    assert estimado.por_miembro == {ana.miembro_id: 9999, beto.miembro_id: 3333}
    assert (estimado.total_centavos, estimado.sin_responsable_centavos) == (13332, 0)

    await _confirmar(sesion, ana)
    assert (await orden.consumo_por_miembro(sesion, ana.sesion_id)).por_miembro == {
        ana.miembro_id: 9999,
        beto.miembro_id: 0,
    }


@pytest.mark.ac("AC-10.2")
async def test_un_cargo_repartido_entre_tres_suma_exacto_con_el_resto_al_ultimo(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    """El reparto a medida es de la v1.1, pero la fórmula ya es la general (AC-32.8)."""
    cafe = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("33.33"))
    cafe_id = cafe.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    carla = await comensal(sesion, mesa)
    item_id = (await orden.agregar(sesion, ana, cafe_id)).id
    await sesion.execute(
        text("UPDATE reparto_cargo SET parte_pb = 3333 WHERE item_id = :i"), {"i": item_id}
    )
    for miembro, parte, posicion in ((carla, 3334, 3), (beto, 3333, 2)):
        await sesion.execute(
            text(
                "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id, parte_pb, posicion) "
                "VALUES (:i, :s, :m, :p, :pos)"
            ),
            {
                "i": item_id,
                "s": ana.sesion_id,
                "m": miembro.miembro_id,
                "p": parte,
                "pos": posicion,
            },
        )
    await sesion.commit()
    await _confirmar(sesion, ana)

    consumo = (await orden.consumo_por_miembro(sesion, ana.sesion_id)).por_miembro
    assert consumo == {ana.miembro_id: 1110, beto.miembro_id: 1110, carla.miembro_id: 1113}
    assert sum(consumo.values()) == 3333


@pytest.mark.ac("AC-10.2")
async def test_excluye_cancelados_por_el_personal_y_retirados(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    sopa = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("85.00"))
    pan = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("12.50"))
    sopa_id, pan_id = sopa.id, pan.id
    persona = await crear_personal(sesion, restaurante)
    persona_id = persona.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    dani = await comensal(sesion, mesa)
    cancelado = (await orden.agregar(sesion, ana, sopa_id)).id
    await orden.agregar(sesion, ana, pan_id, 2)
    await orden.agregar(sesion, beto, sopa_id)
    de_dani = (await orden.agregar(sesion, dani, pan_id)).id
    for invitado in (ana, beto, dani):
        await _confirmar(sesion, invitado)
    await sesion.execute(
        text(
            "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
            "cancelado_por_personal_id = :p WHERE id = :i"
        ),
        {"p": persona_id, "i": cancelado},
    )
    await sesion.commit()
    await poner_miembro(sesion, dani.miembro_id, "retirado")

    consumo = await orden.consumo_por_miembro(sesion, ana.sesion_id)
    assert consumo.por_miembro == {ana.miembro_id: 2500, beto.miembro_id: 8500}
    assert dani.miembro_id not in consumo.por_miembro
    # Lo que seguía a nombre de Dani no se pierde: queda sin responsable para T-3.8.
    assert (consumo.sin_responsable_centavos, consumo.cargos_sin_responsable) == (1250, (de_dani,))
    assert consumo.total_centavos == 2500 + 8500 + 1250
    # El ítem cancelado sigue en la base (no desaparece, AC-31.5): sólo no cuenta.
    assert (
        await sesion.scalar(
            select(func.count()).select_from(ItemOrden).where(ItemOrden.id == cancelado)
        )
        == 1
    )


@pytest.mark.ac("AC-10.2")
async def test_un_cargo_vigente_sin_responsable_no_desaparece(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    """B4: un cargo sin filas de reparto, uno con partes que no llegan al 100 % y uno de un
    retirado no se descartan en silencio: salen en `sin_responsable_centavos`, y siempre
    Σ por_miembro + sin_responsable = Σ cargos vigentes."""
    cien = (await crear_platillo(sesion, restaurante, categoria, precio=Decimal("100.00"))).id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    sin_filas = (await orden.agregar(sesion, ana, cien)).id
    a_medias = (await orden.agregar(sesion, ana, cien)).id
    completo = (await orden.agregar(sesion, ana, cien)).id
    de_beto = (await orden.agregar(sesion, beto, cien)).id
    await sesion.execute(text("DELETE FROM reparto_cargo WHERE item_id = :i"), {"i": sin_filas})
    await sesion.execute(
        text("UPDATE reparto_cargo SET parte_pb = 2500 WHERE item_id = :i"), {"i": a_medias}
    )
    await sesion.commit()
    for invitado in (ana, beto):
        await _confirmar(sesion, invitado)
    await poner_miembro(sesion, beto.miembro_id, "retirado")

    consumo = await orden.consumo_por_miembro(sesion, ana.sesion_id)
    assert consumo.total_centavos == 40000
    assert consumo.por_miembro == {ana.miembro_id: 2500 + 10000}
    assert consumo.sin_responsable_centavos == 10000 + 7500 + 10000
    assert set(consumo.cargos_sin_responsable) == {sin_filas, a_medias, de_beto}
    assert completo not in consumo.cargos_sin_responsable
    assert sum(consumo.por_miembro.values()) + consumo.sin_responsable_centavos == 40000


@pytest.mark.ac("AC-10.2")
@pytest.mark.parametrize("estado", ["enviada", "cerrada"])
async def test_la_cuenta_cuenta_las_ordenes_enviadas_y_cerradas(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, estado: str
) -> None:
    """M73, M74: después de la comanda (orden `enviada`) y al cerrar, los cargos siguen en la
    cuenta; una orden nueva que se arma, no."""
    pid = platillo.id
    ana = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, pid, 2)
    primera = await _confirmar(sesion, ana)
    await poner_orden(sesion, primera, estado)
    if estado == "enviada":
        await orden.agregar(sesion, ana, pid)  # otra ronda, todavía armando
    consumo = await orden.consumo_por_miembro(sesion, ana.sesion_id)
    assert consumo.por_miembro == {ana.miembro_id: 20000}
    assert consumo.sin_responsable_centavos == 0


@pytest.mark.ac("AC-10.2")
async def test_un_reparto_que_pasa_del_100_es_un_error_de_dominio_que_nombra_el_cargo(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """La base admite dos filas al 100 % (sólo exige único `(item_id, miembro_id)`): la cuenta
    no adivina, responde 409 `REPARTO_INCONSISTENTE` con el cargo, nunca un 500 sin nombre."""
    from app.core.errores import ErrorCarta

    pid = platillo.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    item_id = (await orden.agregar(sesion, ana, pid)).id
    await sesion.execute(
        text(
            "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id, parte_pb, posicion) "
            "VALUES (:i, :s, :m, 10000, 2)"
        ),
        {"i": item_id, "s": ana.sesion_id, "m": beto.miembro_id},
    )
    await sesion.commit()
    await _confirmar(sesion, ana)

    with pytest.raises(ErrorCarta) as error:
        await orden.consumo_por_miembro(sesion, ana.sesion_id)
    assert (error.value.codigo, error.value.http) == ("REPARTO_INCONSISTENTE", 409)
    assert error.value.detalles == {"item_id": str(item_id)}
