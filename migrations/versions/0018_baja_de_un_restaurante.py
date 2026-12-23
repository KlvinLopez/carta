"""La baja de un restaurante (T-4.47, ADR-024 etapa 1, US-44).

`baja_restaurante`: una fila por cada vez que un dueño apaga su restaurante. Lo que apaga sigue
siendo `restaurante.activo`; la fila dice que lo apagó su dueño y no Carta, y por eso sólo con una
baja viva se puede volver a abrir desde el panel.

- **Sin `deshecha_en`, la baja está viva**, y `uq_baja_restaurante_viva` deja una por restaurante.
  Volver a abrir la marca; la siguiente baja es otra fila.
- **`restaurante_id` no lleva llave foránea**, a propósito: si algún día se borra un restaurante, la
  constancia de su baja se queda (ADR-024 §8). Quien borre uno en la semilla o en las pruebas borra
  también sus bajas.
- **No guarda quién la pidió, ni nombres, ni correos** (ADR-024 §3).
- Es historial: lleva los dos disparadores de `0015` contra el borrado físico (03 §5.1).

Ninguna línea la lee y no avisa (`fn_avisar_cambio`): lo que ven el piso y la mesa es
`restaurante.activo`, que ya avisa.

**Sólo expansión** (T-3.0). El código anterior no la lee ni la escribe, y ningún CHECK, tipo ni
columna de otra tabla cambia. Un restaurante dado de baja es, para él, uno con `activo = false`, que
ya sabe tratar como inexistente; lo que no sabe es volver a abrirlo (`deploy/README.md` trae la
sentencia).

Candados: ninguno sobre una tabla que ya exista, así que no espera a nadie ni detiene a nadie.

`downgrade()` tira la tabla. Lo que esté dado de baja se queda apagado y sin forma de saber quién lo
apagó: se reabre a mano.

Revision ID: 0018_baja_de_un_restaurante
Revises: 0017_tiempos_sin_movimiento
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0018_baja_de_un_restaurante"
down_revision: str | None = "0017_tiempos_sin_movimiento"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "baja_restaurante",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            nullable=False,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("restaurante_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "pedida_en",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.Column("deshecha_en", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_baja_restaurante"),
        sa.CheckConstraint(
            "deshecha_en IS NULL OR deshecha_en >= pedida_en", name="ck_baja_restaurante_deshecha"
        ),
    )
    op.create_index(
        "uq_baja_restaurante_viva",
        "baja_restaurante",
        ["restaurante_id"],
        unique=True,
        postgresql_where=sa.text("deshecha_en IS NULL"),
    )
    op.execute(
        "CREATE TRIGGER tr_borrado_baja_restaurante BEFORE DELETE ON baja_restaurante "
        "FOR EACH ROW EXECUTE FUNCTION fn_sin_borrado_fisico('son historial')"
    )
    op.execute(
        "CREATE TRIGGER tr_vaciado_baja_restaurante BEFORE TRUNCATE ON baja_restaurante "
        "FOR EACH STATEMENT EXECUTE FUNCTION fn_sin_borrado_fisico('son historial')"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER tr_vaciado_baja_restaurante ON baja_restaurante")
    op.execute("DROP TRIGGER tr_borrado_baja_restaurante ON baja_restaurante")
    op.drop_index("uq_baja_restaurante_viva", table_name="baja_restaurante")
    op.drop_table("baja_restaurante")
