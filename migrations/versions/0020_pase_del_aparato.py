"""«Usar este teléfono» (T-4.64, Spec 003, AC-41.15 a AC-41.17, ADR-019 enmienda del 23 de diciembre).

**`pase_aparato`** es el permiso que el dueño pide desde su panel para que el teléfono que tiene en la mano
quede autorizado sin teclear un código. Una fila por permiso: de qué restaurante, qué dueño lo pidió, el
SHA-256 del secreto que viaja en el fragmento del enlace (nunca el secreto), hasta cuándo vale y cuándo se
usó. Vale una vez y dos minutos [supuesto].

- **`usuario_id`** cae en cascada y no se anula como los autores: sin saber quién lo pidió no se puede
  comprobar que siga siendo dueño, y un permiso así no vale nada.
- **No es historial:** lo que queda es el aparato que nació de él. Se purga un día después de vencer (03 §7),
  así que no lleva los disparadores de `0015`.
- **Avisos:** ninguna línea la lee. La autorización que se retira en otro restaurante avisa por
  `aparato_personal`, como siempre.

**Sólo expansión** (T-3.0): una tabla que el código anterior no lee ni escribe. Volver a él deja la tabla
sin leer y el código de siempre sigue sirviendo.

Candados: `SHARE ROW EXCLUSIVE` sobre `restaurante` y `usuario` mientras dura la transacción (las llaves
foráneas), con el `lock_timeout` de `env.py`. La tabla nace vacía: es instantáneo.

Revision ID: 0020_pase_del_aparato
Revises: 0019_correo_comprobado
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0020_pase_del_aparato"
down_revision: str | None = "0019_correo_comprobado"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.create_table(
        "pase_aparato",
        sa.Column("id", UUID, nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("restaurante_id", UUID, nullable=False),
        sa.Column("usuario_id", UUID, nullable=False),
        sa.Column("secreto_hash", sa.String(64), nullable=False),
        sa.Column(
            "creado_en",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.Column("vence_en", sa.DateTime(timezone=True), nullable=False),
        sa.Column("usado_en", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_pase_aparato"),
        sa.UniqueConstraint("secreto_hash", name="uq_pase_aparato_secreto_hash"),
        sa.ForeignKeyConstraint(
            ["restaurante_id"],
            ["restaurante.id"],
            name="fk_pase_aparato_restaurante_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["usuario_id"], ["usuario.id"], name="fk_pase_aparato_usuario_id", ondelete="CASCADE"
        ),
        sa.CheckConstraint("secreto_hash ~ '^[0-9a-f]{64}$'", name="ck_pase_aparato_secreto_hash"),
        sa.CheckConstraint("vence_en > creado_en", name="ck_pase_aparato_vence"),
        sa.CheckConstraint("usado_en IS NULL OR usado_en >= creado_en", name="ck_pase_aparato_uso"),
    )
    op.create_index("idx_pase_aparato_restaurante", "pase_aparato", ["restaurante_id"])
    op.create_index("idx_pase_aparato_usuario", "pase_aparato", ["usuario_id"])
    op.create_index("idx_pase_aparato_purga", "pase_aparato", ["vence_en"])
    op.execute(
        "CREATE TRIGGER tr_pase_aparato_restaurante_inmutable BEFORE UPDATE OF restaurante_id "
        "ON pase_aparato FOR EACH ROW EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    )


def downgrade() -> None:
    op.drop_table("pase_aparato")  # con ella se van sus índices y su disparador
