"""Lo que el panel sabe de cómo guarda y publica el servidor los textos de un platillo (Spec 009, T-4.82). Los casos son los
mismos que prueba el panel en vitest: si una de las dos partes cambia, cae la otra."""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.importacion import PlatilloImportado, QueLlevaImportado
from app.schemas.menu import PlatilloCambios
from app.services import importaciones

PANEL = Path(__file__).parents[2] / "frontend/src/admin"


def _casos(archivo: str) -> list[dict[str, Any]]:
    casos: list[dict[str, Any]] = json.loads((PANEL / archivo).read_text(encoding="utf-8"))
    return casos


TEXTOS = _casos("menu/textosDePrueba.json")
VARIANTES = _casos("alta/variantesDePrueba.json")


@pytest.mark.ac("AC-47.15")
@pytest.mark.parametrize("caso", TEXTOS, ids=[ascii(c["escrito"]) for c in TEXTOS])
def test_el_servidor_guarda_los_textos_como_dice_el_panel(caso: dict[str, Any]) -> None:
    """`soloLimpio`: el editor lo rechaza tal cual; el panel lo manda ya limpio, y al confirmar una carta el
    servidor lo limpia igual."""
    escrito, nombre, texto = caso["escrito"], caso["nombre"], caso["texto"]
    if caso.get("soloLimpio"):
        for campo in ("nombre", "descripcion", "que_lleva"):
            with pytest.raises(ValidationError):
                PlatilloCambios.model_validate({campo: escrito})
        escrito = texto
    guardado = PlatilloCambios(descripcion=escrito, que_lleva=escrito)
    assert (guardado.descripcion, guardado.que_lleva) == (texto, texto)
    if nombre is None:  # un salto de línea no cabe en un nombre
        with pytest.raises(ValidationError):
            PlatilloCambios(nombre=escrito)
    else:
        assert PlatilloCambios(nombre=escrito).nombre == nombre
        assert PlatilloCambios(nombre=nombre).nombre == nombre
    # Y lo que el panel manda, ya limpio, se guarda tal cual.
    assert PlatilloCambios(que_lleva=texto).que_lleva == texto


@pytest.mark.ac("AC-47.22")
@pytest.mark.parametrize("caso", TEXTOS, ids=[ascii(c["escrito"]) for c in TEXTOS])
def test_al_confirmar_una_carta_ningun_caracter_raro_la_tumba(caso: dict[str, Any]) -> None:
    lleva = QueLlevaImportado(categoria=0, platillo=0, que_lleva=caso["escrito"])
    assert lleva.que_lleva == caso["texto"]


def _platillo(descripcion: str, variantes: list[list[Any]]) -> PlatilloImportado:
    return PlatilloImportado.model_validate(
        {
            "nombre": "Torta",
            "descripcion": descripcion or None,
            "precio_confianza": "alta",
            "variantes": [{"nombre": nombre, "precio": precio} for nombre, precio in variantes],
        }
    )


@pytest.mark.ac("AC-47.8")
@pytest.mark.parametrize("caso", VARIANTES, ids=[c["publicada"] for c in VARIANTES])
def test_las_variantes_se_publican_como_las_lee_la_revision(caso: dict[str, Any]) -> None:
    platillo = _platillo(caso["descripcion"], caso["variantes"])
    assert importaciones.descripcion_con_variantes(platillo) == caso["publicada"]


@pytest.mark.ac("AC-47.8")
def test_de_lo_que_lee_la_revision_solo_se_corta_el_final() -> None:
    """La revisión lee el texto entero: lo que no cabe también lo dice la carta."""
    platillo = _platillo("a" * 990, [["Con camarón", 60]])
    entero = "a" * 990 + "\nCon camarón $60"
    assert importaciones.descripcion_con_variantes(platillo) == entero[:999] + "…"
