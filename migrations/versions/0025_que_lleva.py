"""«¿Qué lleva?»: lo que el dueño quiere decir de un platillo y su descripción no dice (T-4.82, Spec 009; AC-47.15).

Un texto opcional en `platillo.que_lleva`, con las palabras del dueño: «almendra, cacahuate, ajonjolí,
chocolate». El comensal lo ve en el detalle, y termina diciendo que no es todo (AC-47.13).

- Nulo es «no lo dijo», que es verdad para todo lo que ya existe. Vacío no es otro estado: el servidor lo
  guarda como nulo y `ck_platillo_que_lleva` rechaza un texto sin letras.
- El mismo CHECK pone el tope de 300 letras. Es `text` y no `varchar(300)` para que un tope distinto sea
  otro CHECK y no reescriba la tabla.
- Sin índice: se lee con su platillo. La búsqueda de la carta no lo mira (Spec 009, «Fuera de alcance»).

**Sólo expansión** (T-3.0). El código anterior nombra las columnas de `platillo` una por una: no lee ésta,
la deja nula al insertar y un `PATCH` suyo no la toca (`tests/integration/test_marcha_atras_que_lleva.py`).

Candados: sólo `platillo` (`ACCESS EXCLUSIVE`). Una columna nula no reescribe la tabla; el CHECK la recorre
una vez.

`downgrade()` quita la columna: se pierde lo que los dueños escribieron ahí.

Revision ID: 0025_que_lleva
Revises: 0024_no_lo_lleva
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision = "0025_que_lleva"
down_revision: str | None = "0024_no_lo_lleva"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("platillo", sa.Column("que_lleva", sa.Text(), nullable=True))
    op.execute(
        "ALTER TABLE platillo ADD CONSTRAINT ck_platillo_que_lleva "
        r"CHECK (char_length(que_lleva) <= 300 AND que_lleva ~ '\S') NOT VALID"
    )
    op.execute("ALTER TABLE platillo VALIDATE CONSTRAINT ck_platillo_que_lleva")


def downgrade() -> None:
    op.drop_constraint("ck_platillo_que_lleva", "platillo", type_="check")
    op.drop_column("platillo", "que_lleva")
