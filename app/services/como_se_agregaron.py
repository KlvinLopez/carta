"""En qué orden sale una lista de platillos: como se agregaron (T-4.132).

**Toda lista de `item_orden` que alguien lee usa esto**, y también la huella que decide si un teléfono
vuelve a leer: si una lista cambia de orden, su versión cambia. Por `id`, que es un UUID al azar, sólo van
los candados, que se toman siempre en el mismo orden para no abrazarse, y las sumas, donde el orden no se
ve. Cuáles son, con su motivo: `tests/unit/test_como_se_agregaron.py`, que falla con una consulta nueva
sin clasificar.

Las filas de antes de la `0029` no tienen hora. Van delante, porque son más viejas que cualquiera que sí la
tenga, y entre ellas por `id`, como salían.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement

from app.db.models import ItemOrden

_SIN_HORA = datetime.min.replace(tzinfo=UTC)


def como_se_agregaron() -> tuple[ColumnElement[Any], ColumnElement[Any]]:
    """Para `order_by(*como_se_agregaron())`."""
    return ItemOrden.agregado_en.asc().nulls_first(), ItemOrden.id.asc()


def lugar_en_la_lista(agregado_en: datetime | None, item_id: UUID) -> tuple[datetime, UUID]:
    """Lo mismo para `sorted`, con filas ya leídas."""
    return agregado_en or _SIN_HORA, item_id
