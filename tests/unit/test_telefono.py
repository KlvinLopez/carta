"""Qué teléfono de un restaurante se puede marcar (T-4.110, AC-48.11).

Los casos son los mismos que lee `frontend/src/compartido/telefono.test.ts`: lo que el panel acepta es
lo que acepta el servidor, y el número que se marca es el que el servidor cree que se marca.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

from app.schemas.restaurante import RestauranteRespuesta, Telefono, numero_para_marcar

CASOS = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures" / "telefonos.json").read_text("utf-8")
)
_ENTRADA: TypeAdapter[str] = TypeAdapter(Telefono)


@pytest.mark.ac("AC-48.11")
@pytest.mark.parametrize(("escrito", "marca"), CASOS["se_marcan"])
def test_un_telefono_que_se_puede_marcar_se_acepta_y_se_marca_con_sus_cifras(
    escrito: str, marca: str
) -> None:
    guardado = _ENTRADA.validate_python(escrito)
    assert numero_para_marcar(guardado) == marca


@pytest.mark.ac("AC-48.11")
@pytest.mark.parametrize("escrito", CASOS["no_se_marcan"])
def test_un_telefono_que_no_se_puede_marcar_se_rechaza_al_escribirlo(escrito: str) -> None:
    with pytest.raises(ValidationError):
        _ENTRADA.validate_python(escrito)


@pytest.mark.ac("AC-48.11")
@pytest.mark.parametrize("escrito", CASOS["sin_telefono"])
def test_vacio_no_es_un_telefono_mal_escrito(escrito: str) -> None:
    assert _ENTRADA.validate_python(escrito) == ""
    assert numero_para_marcar("") is None


@pytest.mark.ac("AC-48.12")
def test_endurecer_la_escritura_no_toca_la_lectura() -> None:
    """Un teléfono guardado antes de la regla sigue saliendo en la respuesta: nunca un 500."""
    campo = RestauranteRespuesta.model_fields["telefono"]
    assert campo.annotation == str | None and not campo.metadata
