"""El correo comprobado (T-4.58, ADR-025 §7, US-45).

`restaurante` dice qué correo está comprobado y `comprobacion_correo` lleva los correos que se mandan
para comprobarlo.

- **`restaurante.correo_comprobado_huella`** es la huella del correo que alguien confirmó con el botón, o
  que es el de la cuenta de su dueño. Está comprobado sólo si coincide con la del correo de Ajustes: si
  ese correo cambia, deja de coincidir sin que nadie tenga que borrar nada.
- **`restaurante.correo_comprobado_usuario_id`** es la cuenta, si se comprobó solo. Vale mientras esa
  persona siga siendo dueña. Su llave foránea es `RESTRICT` y no `SET NULL` como las de los autores: con
  la columna vacía, un correo que se comprobó solo pasaría por uno confirmado con el botón, y seguiría
  recibiendo avisos sin su dueño.
- **`comprobacion_correo`** es una fila por correo mandado: a qué restaurante, qué cuenta lo pidió, las dos
  huellas (la exacta y la del buzón, que no cuenta mayúsculas ni lo que sigue a un `+`), cuándo, si salió y
  si quien lo recibió dijo que no es para él. Nunca la dirección. De ahí salen los topes, qué enlace sirve
  y a quién ya no se le escribe. No es historial: se purga (03 §7), así que no lleva los disparadores de
  `0015`.
- **`motivo`** separa el correo del botón de «Se conectó otro teléfono» (T-4.60), que gasta de los mismos
  topes de cuenta y de todos.

Ninguna línea las lee y la tabla no avisa. Los `UPDATE` de `restaurante` ya avisan: cuestan una relectura.

**Sólo expansión** (T-3.0): dos columnas nulas y una tabla que el código anterior no lee ni escribe. Pero
ese código le escribe a cualquier correo de Ajustes, comprobado o no: antes de volver a él se quita
`RESEND_API_KEY` (`deploy/README.md` §4).

Candados: `ACCESS EXCLUSIVE` sobre `restaurante` y `SHARE ROW EXCLUSIVE` sobre `usuario` mientras dura la
transacción, con el `lock_timeout` de `env.py`. Las columnas nacen nulas, así que validar es instantáneo.

`downgrade()` tira lo comprobado y los rechazos: al volver a subir hay que pedir el botón otra vez.

Revision ID: 0019_correo_comprobado
Revises: 0018_baja_de_un_restaurante
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0019_correo_comprobado"
down_revision: str | None = "0018_baja_de_un_restaurante"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)
RESTRICCIONES = {
    "fk_restaurante_correo_comprobado_usuario_id": (
        "FOREIGN KEY (correo_comprobado_usuario_id) REFERENCES usuario(id) ON DELETE RESTRICT"
    ),
    "ck_restaurante_correo_comprobado": (
        "CHECK (correo_comprobado_usuario_id IS NULL OR correo_comprobado_huella IS NOT NULL)"
    ),
}


def upgrade() -> None:
    op.add_column(
        "restaurante", sa.Column("correo_comprobado_huella", sa.String(64), nullable=True)
    )
    op.add_column("restaurante", sa.Column("correo_comprobado_usuario_id", UUID, nullable=True))
    for nombre, definicion in RESTRICCIONES.items():
        op.execute(f"ALTER TABLE restaurante ADD CONSTRAINT {nombre} {definicion} NOT VALID")
        op.execute(f"ALTER TABLE restaurante VALIDATE CONSTRAINT {nombre}")
    op.create_index(
        "idx_restaurante_correo_comprobado_usuario", "restaurante", ["correo_comprobado_usuario_id"]
    )
    op.create_table(
        "comprobacion_correo",
        sa.Column("id", UUID, nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("restaurante_id", UUID, nullable=False),
        sa.Column("usuario_id", UUID, nullable=True),
        sa.Column("motivo", sa.String(20), nullable=False),
        sa.Column("huella", sa.String(64), nullable=False),
        sa.Column("huella_buzon", sa.String(64), nullable=False),
        sa.Column(
            "pedida_en",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.Column("salio_en", sa.DateTime(timezone=True), nullable=True),
        sa.Column("rechazada_en", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_comprobacion_correo"),
        sa.ForeignKeyConstraint(
            ["restaurante_id"],
            ["restaurante.id"],
            name="fk_comprobacion_correo_restaurante_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["usuario_id"],
            ["usuario.id"],
            name="fk_comprobacion_correo_usuario_id",
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            "motivo IN ('comprobacion', 'otro_telefono')", name="ck_comprobacion_correo_motivo"
        ),
    )
    op.create_index(
        "idx_comprobacion_correo_restaurante", "comprobacion_correo", ["restaurante_id"]
    )
    op.create_index("idx_comprobacion_correo_usuario", "comprobacion_correo", ["usuario_id"])


def downgrade() -> None:
    op.drop_index("idx_comprobacion_correo_usuario", table_name="comprobacion_correo")
    op.drop_index("idx_comprobacion_correo_restaurante", table_name="comprobacion_correo")
    op.drop_table("comprobacion_correo")
    op.drop_index("idx_restaurante_correo_comprobado_usuario", table_name="restaurante")
    for nombre in reversed(RESTRICCIONES):
        op.execute(f"ALTER TABLE restaurante DROP CONSTRAINT {nombre}")
    op.drop_column("restaurante", "correo_comprobado_usuario_id")
    op.drop_column("restaurante", "correo_comprobado_huella")
