"""A qué hora se agregó cada platillo, para enseñarlos en ese orden (T-4.132).

Toda lista de platillos (la orden, la cuenta, la comanda) salía por `item_orden.id`, que es un UUID al
azar: cinco platillos salían en cualquier orden. Con `item_orden.agregado_en` salen como se agregaron.

- La pone la base con `clock_timestamp()` y nadie más la escribe. `now()` es la hora en que empezó la
  transacción: lo que un teléfono armó antes de unirse sube entero en una, y saldría empatado.
- Las filas que ya existen se quedan sin hora: nadie sabe cuál fue. Salen por `id`, como hasta hoy, y
  delante de las que sí la tienen, que son más nuevas (`app/services/como_se_agregaron.py`).
- Sin índice: se ordena lo de una mesa, que ya se leyó por `idx_item_orden`.
- INV-3 compara la fila entera, así que la hora de un pedido confirmado no se puede cambiar, y no hay que
  tocar `fn_item_orden_inmutable`.

**Sólo expansión** (T-3.0). El código anterior nombra las columnas de `item_orden` una por una: no lee
ésta y sus altas reciben la hora de la base, también después de un Rollback
(`tests/integration/test_orden_de_los_platillos_atras.py`).

Candados: sólo `item_orden` (`ACCESS EXCLUSIVE`), sin recorrerla ni reescribirla. Van en dos sentencias a
propósito: con el valor en el mismo `ADD COLUMN`, `clock_timestamp()` obligaría a reescribir la tabla y le
pondría a todo lo de antes la hora del despliegue.

Sola no se cruza con nadie. En la misma subida que la `0027`, que ya tiene `item_orden` tomada para su
índice, puede abrazarse con quien edita su orden, y entonces la subida se deshace entera: un salto de
varias revisiones se publica con los restaurantes cerrados (`migrations/env.py`).

`downgrade()` quita la columna: se pierden las horas y todo vuelve a salir por `id`.

Revision ID: 0030_hora_de_cada_platillo
Revises: 0027_vaciar_notas
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision = "0030_hora_de_cada_platillo"
down_revision: str | None = "0027_vaciar_notas"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("item_orden", sa.Column("agregado_en", sa.DateTime(timezone=True), nullable=True))
    op.alter_column("item_orden", "agregado_en", server_default=sa.text("clock_timestamp()"))


def downgrade() -> None:
    op.drop_column("item_orden", "agregado_en")
