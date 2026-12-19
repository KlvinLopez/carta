"""Ronda de la maestra en T-3.25, C1: `llamada_mesero.motivo` no tiene CHECK y `LlamadaOp.motivo`
es una lista cerrada; un motivo que se escriba sin estar en las dos sería un 500 en el piso."""

from __future__ import annotations

from typing import get_args

from app.schemas.personal_op import LlamadaOp
from app.services import llamadas


# AC-29.13 ELIMINADO (Spec 004): `mesa_por_limpiar` sigue en la lista hasta T-4.26.
def test_los_motivos_que_se_escriben_son_los_que_publica_el_contrato() -> None:
    publicados = set(get_args(LlamadaOp.model_fields["motivo"].annotation))
    assert publicados == set(llamadas.MOTIVOS)
    assert len(llamadas.MOTIVOS) == len(set(llamadas.MOTIVOS))
