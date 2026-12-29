"""Lo que el modelo supone que lleva cada platillo de una carta subida (T-4.85, Spec 009; AC-47.16 y AC-47.22 a
AC-47.26).

Una columna opcional en `importacion_menu`, `propuestas`:

    {"iniciado_en": "2026-12-29T10:00:00.123456+00:00",
     "platillos": [{"categoria": 0, "platillo": 1, "cosas": ["almendra", "pan"]}]}

- **De qué lectura son** lo dice `iniciado_en`, la hora en que empezó la corrida que las pidió (la misma de la
  columna `iniciado_en`): si la carta se vuelve a leer, las viejas no se enseñan.
- **De qué platillo** es cada una lo dice su lugar en `resultado`, contando desde 0.
- **Nunca van en `resultado`:** ese borrador rechaza las claves que no conoce, y la versión anterior daría 500 al
  abrirlo.
- Se vacía al confirmar y al reintentar, y se va con la fila en su purga (03 §7).

**Sin CHECK, a propósito.** Uno que la atara al estado («confirmada, sin propuestas») rompería una marcha
atrás: la versión anterior no conoce la columna, no la vacía al confirmar y su `UPDATE` sería rechazado. Quien
la lee la revisa campo por campo (`app.schemas.importacion.propuestas_de_la_lectura`).

**Sólo expansión** (T-3.0). El código anterior nombra las columnas una por una: no la lee, no la escribe y la deja
como esté. Ningún estado, CHECK ni enumerado cambia, así que los archivos de `deploy/rollback/` tampoco.

Candados: sólo `importacion_menu` (`ACCESS EXCLUSIVE`), un instante: una columna nula no reescribe la tabla ni la
recorre.

`downgrade()` quita la columna: los borradores sin confirmar se abren sin propuestas.

El número es menor que el de su madre porque estaba reservado para esta tarea; Alembic sigue la cadena, no el
nombre del archivo.

Revision ID: 0026_propuestas
Revises: 0027_vaciar_notas
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0026_propuestas"
down_revision: str | None = "0027_vaciar_notas"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("importacion_menu", sa.Column("propuestas", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("importacion_menu", "propuestas")
