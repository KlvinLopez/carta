"""Lo que el dueño contestó «No lo lleva» de cada platillo (T-4.84, Spec 009, regla 8; AC-47.6).

El panel marca un alérgeno cuando el texto del platillo lo nombra. Si el dueño contesta «No lo lleva», la
respuesta se guarda en `platillo.no_lo_lleva` con el trozo de texto por el que la dio, para no volver a
preguntarle mientras ese trozo no cambie:

    [{"alergeno": "huevo", "trozo": "mayonesa de chile pasilla"}]

- La lista empieza vacía: «nadie ha contestado nada», que es verdad para todo lo que ya existe.
- `ck_platillo_no_lo_lleva_lista` sólo exige que sea una lista, como las de alérgenos y etiquetas.
- Sin índice: se lee con su platillo y nadie busca por ella.

**Es sólo del panel del dueño: nunca sale en `/p`** (AC-47.7). «Sin huevo» sería una promesa que Carta no
puede sostener.

**Sólo expansión** (T-3.0). El código anterior nombra las columnas de `platillo` una por una, no lee ésta
y la deja en su valor de fábrica al insertar. Un `PATCH` suyo tampoco la toca.

Candados: sólo `platillo` (`ACCESS EXCLUSIVE`). El valor de fábrica es constante, así que la tabla no se
reescribe; el CHECK la recorre una vez.

`downgrade()` quita la columna: se pierden las respuestas y el panel vuelve a preguntar.

Revision ID: 0024_no_lo_lleva
Revises: 0022_avisos_del_personal
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0024_no_lo_lleva"
down_revision: str | None = "0022_avisos_del_personal"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "platillo",
        sa.Column(
            "no_lo_lleva",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )
    op.execute(
        "ALTER TABLE platillo ADD CONSTRAINT ck_platillo_no_lo_lleva_lista "
        "CHECK (jsonb_typeof(no_lo_lleva) = 'array') NOT VALID"
    )
    op.execute("ALTER TABLE platillo VALIDATE CONSTRAINT ck_platillo_no_lo_lleva_lista")


def downgrade() -> None:
    op.drop_constraint("ck_platillo_no_lo_lleva_lista", "platillo", type_="check")
    op.drop_column("platillo", "no_lo_lleva")
