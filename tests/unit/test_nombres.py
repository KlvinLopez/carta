"""T-4.44 · los nombres juntan sus espacios (`app.schemas.comun.UN_SOLO_ESPACIO`).

`Nombre40/60/100/200` los usan seis nombres: categoría, platillo, variante, persona, aparato y
restaurante. Aquí está la lista completa de lo que cambia
al juntar espacios, y de lo que no: lo que alguien escribe con su propio espaciado.
"""

from __future__ import annotations

import re
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.schemas import comun
from app.schemas.aparato import AprobarAparato, RenombrarAparato
from app.schemas.importacion import ResultadoImportacion
from app.schemas.menu import CategoriaCambios, CategoriaCrear, PlatilloCambios, PlatilloCrear
from app.schemas.orden import ItemCambios
from app.schemas.personal import PersonalCambios, PersonalCrear
from app.schemas.restaurante import RestauranteCambios, RestauranteCrear
from app.schemas.sesion import MiembroCambios

SUCIO = "  Ana\u00a0\u00a0 López\u202fDíaz "
LIMPIO = "Ana López Díaz"

NOMBRES: list[tuple[type[BaseModel], dict[str, Any]]] = [
    (CategoriaCrear, {}),
    (CategoriaCambios, {}),
    (PlatilloCrear, {"precio": 10}),
    (PlatilloCambios, {}),
    (PersonalCrear, {"rol": "mesero", "pin": "1234"}),
    (PersonalCambios, {}),
    (AprobarAparato, {"codigo": "K7QM-3XRA"}),
    (RenombrarAparato, {}),
    (RestauranteCrear, {}),
    (RestauranteCambios, {}),
]


@pytest.mark.parametrize(("modelo", "resto"), NOMBRES, ids=[m.__name__ for m, _ in NOMBRES])
def test_el_nombre_se_guarda_con_un_solo_espacio(
    modelo: type[BaseModel], resto: dict[str, Any]
) -> None:
    assert modelo.model_validate({"nombre": SUCIO, **resto}).nombre == LIMPIO  # type: ignore[attr-defined]


def test_el_borrador_de_una_carta_tambien() -> None:
    carta = ResultadoImportacion.model_validate(
        {
            "categorias": [
                {
                    "nombre": SUCIO,
                    "orden": 1,
                    "platillos": [
                        {
                            "nombre": SUCIO,
                            "precio": 20,
                            "precio_confianza": "alta",
                            "variantes": [{"nombre": SUCIO, "precio": 10}],
                        }
                    ],
                }
            ]
        }
    )
    (categoria,) = carta.categorias
    (platillo,) = categoria.platillos
    (variante,) = platillo.variantes
    assert [categoria.nombre, platillo.nombre, variante.nombre] == [LIMPIO] * 3
    assert variante.precio == Decimal(10)


def test_lo_que_alguien_escribe_con_su_espaciado_se_queda_igual() -> None:
    """La descripción, la nota para la cocina y el alias no son un nombre que se repita."""
    suelto = "Sin  cebolla\u00a0y  aparte"
    platillo = PlatilloCrear(nombre="Taco", precio=Decimal(10), descripcion=f"{suelto}\n  •  Dos")
    assert platillo.descripcion == f"{suelto}\n  •  Dos"
    assert ItemCambios.model_validate({"notas": suelto}).notas == suelto
    assert MiembroCambios.model_validate({"alias": "La  Güera"}).alias == "La  Güera"


@pytest.mark.parametrize("vacio", ["\u00a0", " \u202f \u3000", "\u2003\u200b"])
def test_un_nombre_solo_de_espacios_raros_sigue_sin_valer(vacio: str) -> None:
    with pytest.raises(ValidationError):
        CategoriaCrear(nombre=vacio)


@pytest.mark.parametrize("caracter", ["\t", "\n", "\x00", "\x1f"])
def test_juntar_espacios_no_deja_pasar_un_caracter_de_control(caracter: str) -> None:
    """`str.split` también corta en `\\t` o `\\n`: el rechazo va antes."""
    with pytest.raises(ValidationError):
        CategoriaCrear(nombre=f"Platos{caracter}fuertes")


def test_el_tope_se_mide_como_antes_sobre_lo_que_llego() -> None:
    """Nadie que hoy recibe un 422 por largo deja de recibirlo, ni al revés."""
    tope = TypeAdapter(comun.Nombre40)
    assert tope.validate_python("a" * 20 + "  " + "b" * 18) == "a" * 20 + " " + "b" * 18
    with pytest.raises(ValidationError):
        tope.validate_python("a" * 20 + "  " + "b" * 19)


def test_la_lista_de_quien_usa_un_nombre_esta_completa() -> None:
    """Un esquema nuevo con `Nombre…` entra arriba: así se sabe siempre a quién toca la limpieza."""
    carpeta = Path(comun.__file__).parent
    usan = {
        archivo.stem
        for archivo in carpeta.glob("*.py")
        if archivo.stem != "comun"
        and re.search(r"\bNombre(40|60|100|200)\b", archivo.read_text(encoding="utf-8"))
    }
    assert usan == {"menu", "personal", "aparato", "restaurante", "importacion"}
