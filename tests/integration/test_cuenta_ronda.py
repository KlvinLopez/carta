"""T-4.131 · en la cuenta, cada partida dice en qué ronda salió (AC-12.7, decisión B59).

Con eso el teléfono escribe debajo de cada ronda lo que pidió esa persona. La mesa es la 7 de
`test_cuenta_en_la_mesa.py`: Ana con dos cervezas ($130), Beto con el cabrito ($480) y Carla con las
enchiladas ($200), las tres órdenes confirmadas, o sea la ronda 1.
"""

from __future__ import annotations

from typing import Any

import pytest

from tests.integration.test_cuenta_en_la_mesa import Mesa7, mesa7
from tests.op_mesa_pruebas import Ceiba, ceiba

__all__ = ["ceiba", "mesa7"]


async def _rondas(m: Mesa7, token: str) -> list[tuple[str, int | None, int, bool]]:
    """(platillo, ronda, centavos, cancelada) de cada partida de su cuenta."""
    partidas: list[dict[str, Any]] = (await m.cuenta(token))["partidas"]
    return sorted(
        (p["nombre"], p["ronda"], p["subtotal_centavos"], p["estado"] != "vigente")
        for p in partidas
    )


@pytest.mark.ac("AC-12.7")
async def test_cada_partida_dice_en_que_ronda_salio(mesa7: Mesa7) -> None:
    m = mesa7
    await m.c.cocina("servida")
    await m.pide(m.beto, m.cerveza)
    await m.confirma(m.beto)

    assert await _rondas(m, m.beto) == [
        ("Cabrito", 1, 48000, False),
        ("Cerveza", 2, 6500, False),
    ]
    # Ana no pidió en la segunda ronda: no hay partida suya con ese número.
    assert await _rondas(m, m.ana) == [("Cerveza", 1, 13000, False)]
    # Nadie tomó la cuenta de nadie: lo suyo por rondas suma lo que dice su cuenta.
    cuenta = await m.cuenta(m.beto)
    mias = [p for p in cuenta["partidas"] if p["pidio"] == m.c.miembro(m.beto)]
    assert sum(p["subtotal_centavos"] for p in mias) == cuenta["consumo_centavos"] == 54500


@pytest.mark.ac("AC-12.7")
async def test_lo_que_aun_no_sale_no_dice_ninguna_ronda(mesa7: Mesa7) -> None:
    """Confirmada y esperando a los demás: está en la cuenta y todavía no en ninguna comanda."""
    m = mesa7
    await m.c.cocina("servida")
    dani = await m.llega("Dani")
    await m.pide(m.beto, m.cerveza)
    await m.pide(dani, m.cerveza)
    await m.confirma(m.beto)

    assert await _rondas(m, m.beto) == [
        ("Cabrito", 1, 48000, False),
        ("Cerveza", None, 6500, False),
    ]

    await m.confirma(dani)
    assert await _rondas(m, m.beto) == [
        ("Cabrito", 1, 48000, False),
        ("Cerveza", 2, 6500, False),
    ]
    assert await _rondas(m, dani) == [("Cerveza", 2, 6500, False)]


@pytest.mark.ac("AC-12.7")
async def test_lo_cancelado_sigue_en_su_ronda_y_no_suma(mesa7: Mesa7) -> None:
    m = mesa7
    (cervezas,) = await m.c.items_de(m.ana)
    r = await m.c.accion(f"/items/{cervezas.id}/cancelar", {"sesion_id": m.c.sesion_id(m.ana)})
    assert r.status_code == 200, r.text

    assert await _rondas(m, m.ana) == [("Cerveza", 1, 13000, True)]
    assert (await m.cuenta(m.ana))["consumo_centavos"] == 0


@pytest.mark.ac("AC-12.7")
async def test_la_cuenta_que_beto_toma_conserva_la_ronda_y_quien_la_pidio(mesa7: Mesa7) -> None:
    """Las cervezas de Ana pasan a la cuenta de Beto: siguen siendo de Ana y de la ronda 1, así que
    lo que Beto pidió en cada ronda no cambia."""
    m = mesa7
    await m.c.cocina("servida")
    await m.se_va(m.ana)
    r = await m.tomar(m.beto, m.ana)
    assert r.status_code == 200, r.text

    ana, beto = m.c.miembro(m.ana), m.c.miembro(m.beto)
    for cuerpo in (r.json(), await m.cuenta(m.beto)):
        assert sorted(
            (p["pidio"] == beto, p["pidio"] == ana, p["ronda"]) for p in cuerpo["partidas"]
        ) == [
            (False, True, 1),
            (True, False, 1),
        ]


@pytest.mark.ac("AC-12.7")
async def test_el_contrato_publica_la_ronda_como_opcional(ceiba: Ceiba) -> None:
    """Un teléfono con el código nuevo no la exige (ADR-016): no va en `required`."""
    documento = (await ceiba.cliente.get("/openapi.json")).json()
    partida = documento["components"]["schemas"]["Partida"]
    assert "ronda" in partida["properties"]
    assert "ronda" not in partida["required"]
