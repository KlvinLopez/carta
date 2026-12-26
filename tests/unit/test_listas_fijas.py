"""T-4.93: una lista de estados fijos no entra como parámetro sin que alguien lo decida.

La regla recorre todo `app/` (`tests/listas_fijas_pruebas.py`, que dice también qué no ve). Una lista nueva
(`in_`, `not_in` o `!=` sobre una columna que no es un id) se escribe con `en_fijos` o `no_en_fijos`, o se
anota con su motivo: en `SE_QUEDAN` si corre en la mesa, después de medirla con el generador del informe
(`docs/plan/perf/2026-12-25-plan-con-la-base-chica.py`); si no, en `FUERA_DE_LA_MESA`.
"""

from __future__ import annotations

import enum
import re
from collections import Counter
from typing import Any

import pytest
from sqlalchemy.dialects import postgresql

from app.db.models import Comanda, EstadoComanda, MiembroSesion
from app.services.listas_fijas import VALORES, en_fijos, no_en_fijos
from tests.listas_fijas_pruebas import (
    FUERA_DE_LA_MESA,
    SE_QUEDAN,
    archivos,
    del_codigo,
    mal_llamadas,
    sitios,
)


@pytest.mark.ac("AC-02.3")
def test_cada_lista_fija_va_escrita_o_tiene_su_motivo() -> None:
    como_parametro = Counter(s.clave for s in del_codigo() if not s.escrita)
    anotadas = SE_QUEDAN | FUERA_DE_LA_MESA

    assert not SE_QUEDAN.keys() & FUERA_DE_LA_MESA.keys()
    # Como `dict`: dos `Counter` son iguales aunque a uno le sobre una clave con cero.
    assert dict(como_parametro) == {clave: n for clave, (n, _) in anotadas.items()}
    assert [clave for clave, (n, motivo) in anotadas.items() if n < 1 or not motivo.strip()] == []


def test_solo_se_escriben_constantes_del_codigo() -> None:
    """Lo que se escribe en el SQL no puede venir de una petición: en la llamada hay una CONSTANTE del módulo
    o una tupla de textos, nunca una variable ni una llamada; y nadie más escribe valores en el SQL."""
    assert [s for s in del_codigo() if s.escrita]
    assert {nombre: m for nombre, codigo in archivos() if (m := mal_llamadas(codigo))} == {}


@pytest.mark.parametrize(
    ("codigo", "operador", "escrita"),
    [
        ("q.where(Comanda.estado.in_(ESTADOS))", "IN", False),
        ("q.where(por.estado.not_in(('a', 'b')))", "NOT IN", False),
        ("q.where(Comanda.estado.notin_(ESTADOS))", "NOT IN", False),
        ("q.where(Comanda.estado != 'servida')", "!=", False),
        ("q.where(Comanda.estado != EstadoComanda.servida)", "!=", False),
        ("q.where('servida' != Comanda.estado)", "!=", False),
        ("q.where(models.Comanda.estado != 'servida')", "!=", False),
        ("q.where(models.Comanda.estado.in_(ESTADOS))", "IN", False),
        ("q.where(por.estado != models.EstadoComanda.servida)", "!=", False),
        ("q.where(en_fijos(Comanda.estado, ESTADOS))", "IN", True),
        ("q.where(no_en_fijos(Comanda.estado, ESTADOS))", "NOT IN", True),
        ("q.where(Comanda.id.in_(ids), Comanda.sesion_id.in_(sesiones))", None, False),
        ("q.where(Comanda.estado.in_(select(otra.c.estado)))", None, False),
        ("otro.estado != 'servida'", None, False),  # un objeto, no una columna
        ("q.where(Comanda.estado == 'servida')", None, False),  # lo que no ve: está en su docstring
    ],
)
def test_que_mira_la_regla(codigo: str, operador: str | None, escrita: bool) -> None:
    hallados = sitios("x", f"por = aliased(MiembroSesion)\ndef f():\n    {codigo}\n")

    assert [(s.funcion, s.operador, s.escrita) for s in hallados] == (
        [("f", operador, escrita)] if operador else []
    )


_CABEZA = """
from app.services import sesion as servicio_sesion
from app.services.listas_fijas import en_fijos
from app.core.config import settings
ESTADOS_VIVOS = ("activa",)
def f(col, estado, peticion):
    """


@pytest.mark.parametrize(
    "linea",
    [
        "en_fijos(col, ESTADOS_VIVOS)",
        "en_fijos(col, servicio_sesion.ESTADOS_VIVOS)",
        "en_fijos(col, ('comensal',))",
    ],
)
def test_asi_si_se_llama(linea: str) -> None:
    assert mal_llamadas(_CABEZA + linea) == []


@pytest.mark.parametrize(
    "linea",
    [
        "en_fijos(col, estado)",
        "en_fijos(col, (estado,))",
        "en_fijos(col, ('a', estado))",
        "en_fijos(col, (EstadoComanda(estado),))",
        "en_fijos(col, tuple(estado))",
        "en_fijos(col, valores=ESTADOS_VIVOS)",
        "en_fijos(columna=col, valores=ESTADOS_VIVOS)",
        "en_fijos(col)",
        "en_fijos(*estado)",
        "en_fijos(col, *estado)",
        "en_fijos(col, NO_EXISTE)",
        "en_fijos(col, peticion.ESTADOS)",
        "en_fijos(col, settings.ESTADOS)",
        "ESTADOS = (estado,); en_fijos(col, ESTADOS)",
        "ESTADOS_VIVOS = (estado,); en_fijos(col, ESTADOS_VIVOS)",
        "global ESTADOS_VIVOS; ESTADOS_VIVOS = estado",
        "escribir = en_fijos",
        "map(en_fijos, estado)",
        "listas_fijas.en_fijos(col, ESTADOS_VIVOS)",
        "import app.services.listas_fijas",
        "from app.services import listas_fijas as lf",
        "from app.services.listas_fijas import en_fijos as ef",
        "from app.services.listas_fijas import _escritos",
        "from app.services.listas_fijas import *",
        "bindparam(None, estado, expanding=True, literal_execute=True)",
    ],
)
def test_asi_no_se_llama(linea: str) -> None:
    """Cada rodeo por el que un valor de una petición llegaría al SQL, o que la regla no sabría ver."""
    if linea.startswith("global"):  # la línea sólo la prepara: lo que falla es usarla
        linea += "\n    en_fijos(col, ESTADOS_VIVOS)"
    assert mal_llamadas(_CABEZA + linea)


def _sql(condicion: Any) -> tuple[str, dict[str, Any]]:
    compilada = condicion.compile(
        dialect=postgresql.asyncpg.dialect(), compile_kwargs={"render_postcompile": True}
    )
    return str(compilada), dict(compilada.params)


def test_los_valores_van_en_el_sql_y_no_como_parametros() -> None:
    assert _sql(en_fijos(MiembroSesion.estado, ("activo", "cuenta_cerrada"))) == (
        "miembro_sesion.estado IN ('activo', 'cuenta_cerrada')",
        {},
    )
    sql, parametros = _sql(no_en_fijos(Comanda.estado, (EstadoComanda.servida,)))
    assert (sql, parametros) == ("(comanda.estado NOT IN ('servida'))", {})


class _Raro(enum.StrEnum):
    raro = "x' OR true"


@pytest.mark.parametrize(
    "valores",
    [
        (),
        "activo",
        ["activo"],
        {"activo"},
        ("activo", "x' OR 'a' = 'a"),
        ("activo\n",),
        ("Activo",),
        ("",),
        (None,),
        (1,),
        (_Raro.raro,),
        ("activo", "borrada"),  # tiene forma de estado y no existe
        ("vino",),  # de otra columna del modelo que nadie escribe así
    ],
)
@pytest.mark.parametrize("escribir", [en_fijos, no_en_fijos])
def test_lo_que_no_es_una_lista_del_codigo_no_se_escribe(escribir: Any, valores: Any) -> None:
    with pytest.raises(ValueError, match="lista fija"):
        escribir(MiembroSesion.estado, valores)


def test_lo_que_se_puede_escribir_no_necesita_comillas() -> None:
    assert [v for v in VALORES if not re.fullmatch(r"[a-z]+(?:_[a-z]+)*", v)] == []
