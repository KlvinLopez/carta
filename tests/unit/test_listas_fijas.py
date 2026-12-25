"""T-4.93: una lista de estados fijos no entra como parámetro sin que alguien lo decida.

La regla recorre el código de los servicios de la mesa (`tests/listas_fijas_pruebas.py`). Una lista nueva
(`in_`, `not_in` o `!=` sobre una columna que no es un id) se escribe con `en_fijos` o `no_en_fijos`, o se
anota en `SE_QUEDAN` con su motivo, después de medirla con el generador del informe
(`docs/plan/perf/2026-12-25-plan-con-la-base-chica.py`).
"""

from __future__ import annotations

import enum
from collections import Counter
from typing import Any

import pytest
from sqlalchemy.dialects import postgresql

from app.db.models import Comanda, EstadoComanda, MiembroSesion
from app.services.listas_fijas import en_fijos, no_en_fijos
from tests.listas_fijas_pruebas import SE_QUEDAN, del_codigo, es_constante, sitios


@pytest.mark.ac("AC-02.3")
def test_cada_lista_fija_va_escrita_o_tiene_su_motivo() -> None:
    como_parametro = Counter(s.clave for s in del_codigo() if not s.escrita)

    assert como_parametro == Counter({clave: n for clave, (n, _) in SE_QUEDAN.items()})


def test_solo_se_escriben_constantes_del_codigo() -> None:
    """Lo que se escribe en el SQL no puede venir de una petición: en la llamada hay una CONSTANTE del módulo
    o una tupla de textos, nunca una variable ni una llamada."""
    escritas = [s for s in del_codigo() if s.escrita]

    assert escritas
    assert [s for s in escritas if not es_constante(s.valores)] == []


@pytest.mark.parametrize(
    ("codigo", "operador", "escrita"),
    [
        ("q.where(Comanda.estado.in_(ESTADOS))", "IN", False),
        ("q.where(por.estado.not_in(('a', 'b')))", "NOT IN", False),
        ("q.where(Comanda.estado.notin_(ESTADOS))", "NOT IN", False),
        ("q.where(Comanda.estado != 'servida')", "!=", False),
        ("q.where(Comanda.estado != EstadoComanda.servida)", "!=", False),
        ("q.where(en_fijos(Comanda.estado, ESTADOS))", "IN", True),
        ("q.where(no_en_fijos(Comanda.estado, ESTADOS))", "NOT IN", True),
        ("q.where(Comanda.id.in_(ids), Comanda.sesion_id.in_(sesiones))", None, False),
        ("otro.estado != 'servida'", None, False),  # un objeto, no una columna
    ],
)
def test_que_mira_la_regla(codigo: str, operador: str | None, escrita: bool) -> None:
    hallados = sitios("x", f"por = aliased(MiembroSesion)\ndef f():\n    {codigo}\n")

    assert [(s.funcion, s.operador, s.escrita) for s in hallados] == (
        [("f", operador, escrita)] if operador else []
    )


@pytest.mark.parametrize(
    ("valores", "constante"),
    [
        ("ESTADOS_VIVOS", True),
        ("servicio_sesion.ESTADOS_VIVOS", True),
        ("('comensal',)", True),
        ("estados", False),
        ("(estado,)", False),
        ("(EstadoComanda(estado),)", False),
        ("tuple(estados)", False),
        ("('a', estado)", False),
    ],
)
def test_que_es_una_constante(valores: str, constante: bool) -> None:
    assert es_constante(valores) is constante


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
    ],
)
@pytest.mark.parametrize("escribir", [en_fijos, no_en_fijos])
def test_lo_que_no_es_una_lista_del_codigo_no_se_escribe(escribir: Any, valores: Any) -> None:
    with pytest.raises(ValueError, match="lista fija"):
        escribir(MiembroSesion.estado, valores)
