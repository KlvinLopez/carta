"""Las notas que el teléfono limpia antes de mandar (T-4.97, AC-10.1). Los casos son los mismos que prueba la carta
(`frontend/src/comensal/orden/notasDePrueba.json`): así las dos listas de caracteres no se separan."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.schemas.orden import ItemCambios

CASOS = json.loads(
    (Path(__file__).parents[2] / "frontend/src/comensal/orden/notasDePrueba.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("caso", CASOS, ids=[ascii(c["escrito"]) for c in CASOS])
def test_el_servidor_acepta_tal_cual_lo_que_el_telefono_manda(caso: dict[str, object]) -> None:
    assert ItemCambios(notas=caso["se_manda"]).notas == caso["se_manda"]


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("caso", CASOS, ids=[ascii(c["escrito"]) for c in CASOS])
def test_lo_escrito_sin_limpiar_se_rechaza_donde_la_lista_dice(caso: dict[str, object]) -> None:
    if caso["el_servidor_lo_rechaza"]:
        with pytest.raises(ValidationError):
            ItemCambios(notas=caso["escrito"])
    else:
        ItemCambios(notas=caso["escrito"])
