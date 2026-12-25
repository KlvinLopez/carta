"""Una lista de valores fijos, escrita en el SQL y no mandada como parámetros (T-4.30, T-4.93).

`columna.in_(ESTADOS)` manda cada estado como un parámetro. Una conexión que repite la sentencia puede pasar
al plan genérico, que se hace **sin saber qué valores son**, y entonces:

- `NOT IN` se estima mal cuando la columna tiene uno o dos valores distintos (la base de un restaurante
  recién abierto): PostgreSQL cree que no pasa ninguna fila y cruza tablas enteras;
- un índice parcial que nombra esos valores (`uq_sesion_viva_por_mesa`, `idx_comanda_abierta`) no se puede
  usar, y se queda planeando cada vez o lee todo el historial.

Con los valores en el SQL no pasa ninguna de las dos, y el texto no cambia entre llamadas: la sentencia
preparada se reutiliza igual. **Sólo para constantes del código, nunca para un valor que llegue en una
petición**: lo que no tiene su forma se rechaza aquí, y `tests/unit/test_listas_fijas.py` exige que en la
llamada haya una constante. Una lista de ids sigue siendo un parámetro. Qué consultas lo usan y cuáles no,
con su medida: `docs/plan/perf/2026-12-25-plan-con-la-base-chica.md`.
"""

from __future__ import annotations

import re
from enum import Enum
from typing import Any

from sqlalchemy import BindParameter, ColumnElement, bindparam

_FORMA = re.compile(r"[a-z]+(?:_[a-z]+)*")


def _escritos(valores: tuple[str, ...]) -> BindParameter[Any]:
    if not isinstance(valores, tuple) or not valores:
        raise ValueError("Una lista fija es una tupla del código con al menos un valor.")
    for valor in valores:
        crudo = valor.value if isinstance(valor, Enum) else valor
        if not isinstance(crudo, str) or _FORMA.fullmatch(crudo) is None:
            raise ValueError("Una lista fija sólo lleva nombres de estados del código.")
    return bindparam(None, list(valores), expanding=True, literal_execute=True)


def en_fijos(columna: Any, valores: tuple[str, ...]) -> ColumnElement[bool]:
    """`columna IN ('a', 'b')`, con los valores escritos en el SQL."""
    condicion: ColumnElement[bool] = columna.in_(_escritos(valores))
    return condicion


def no_en_fijos(columna: Any, valores: tuple[str, ...]) -> ColumnElement[bool]:
    """`columna NOT IN ('a', 'b')`, con los valores escritos en el SQL."""
    condicion: ColumnElement[bool] = columna.not_in(_escritos(valores))
    return condicion
