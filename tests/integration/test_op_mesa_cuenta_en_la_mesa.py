"""T-4.32 (decisión B6 de Calvin): lo que lee el personal ya no dice «flotante» ni «perdió su
lugar». La corrección se llama «Dejar su cuenta en la mesa» y la cuenta que queda, «cuenta en la
mesa». El estado `flotante`, las rutas y los códigos de error no cambian."""

from __future__ import annotations

from typing import Any

import pytest

from tests.op_mesa_pruebas import Ceiba, ceiba, codigo  # noqa: F401 (la fixture)


def _mensaje(respuesta: Any) -> str:
    mensaje: str = respuesta.json()["error"]["mensaje"]
    return mensaje


@pytest.mark.ac("AC-31.2")
async def test_quitar_a_quien_tiene_platillos_hechos_ofrece_dejar_su_cuenta_en_la_mesa(
    ceiba: Ceiba,  # noqa: F811
) -> None:
    uno, dos = await ceiba.comensales(2)
    await ceiba.ronda([uno, dos], cocina="servida")
    r = await ceiba.en_miembro("quitar", uno)
    assert codigo(r) == (409, "CARGOS_VALIDADOS")
    assert _mensaje(r) == (
        "Tiene platillos que la cocina ya hizo: pasa su cuenta o usa «Dejar su cuenta en la mesa»."
    )


@pytest.mark.ac("AC-31.8")
async def test_cerrar_o_limpiar_con_una_cuenta_en_la_mesa_lo_dice_con_ese_nombre(
    ceiba: Ceiba,  # noqa: F811
) -> None:
    uno, dos = await ceiba.comensales(2)
    await ceiba.ronda([uno, dos], cocina="servida")
    r = await ceiba.en_miembro("flotante", uno)
    assert r.status_code == 200, r.text
    assert (await ceiba.detalle())["miembros"][0]["cuenta"]["estado"] == "flotante"

    r = await ceiba.en_mesa("cuentas/cerrar", dos, quien=ceiba.ernesto)
    assert codigo(r) == (409, "MESA_CON_PENDIENTES")
    assert _mensaje(r) == "Hay una cuenta en la mesa: pásala antes de cerrar la mesa."

    r = await ceiba.en_mesa("limpia", dos, quien=ceiba.ernesto)
    assert codigo(r) == (409, "MESA_CON_PENDIENTES")
    assert _mensaje(r) == "Hay una cuenta en la mesa: pásala antes de limpiar la mesa."
