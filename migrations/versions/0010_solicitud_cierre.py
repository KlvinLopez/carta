"""Cierre de una solicitud cuando el personal cierra su sesión (T-4.18, AC-33.11).

«Liberar» y «Mesa limpia» (`ciclo._terminar`) dan por terminadas, en la misma transacción, las
solicitudes `pendiente` de la sesión que cierran: quedan `vencida` con `cierre = 'mesa_liberada'`
y `GET /p/solicitud` lo devuelve como dato para que el teléfono diga «La mesa ya está libre» en
vez de «Nadie la atendió a tiempo».

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota:

- `cierre` es una columna nueva y **nula**: ninguna fila existente cambia, el código anterior
  no la lee ni la escribe (sus `INSERT` la dejan nula) y `ADD COLUMN` sin valor por defecto no
  reescribe la tabla;
- `ck_solicitud_cierre` sólo restringe la columna nueva (nula siempre pasa). Se añade
  `NOT VALID` y después `VALIDATE`; la tabla es pequeña (se purga 24 h después de vencer, 03 §7);
- con `cierre` puesto el `estado` es `vencida`, que todo el código desde `0004` conoce: tras un
  rollback a una versión anterior la persona lee «Tu solicitud venció» (el texto de antes);
- `v0.1.0` no conoce la tabla (nace en `0004`): el paso previo al rollback
  (`deploy/rollback/v0.1.0.sql`) no cambia.

`downgrade()` quita el CHECK y la columna (las filas siguen `vencida`).

Revision ID: 0010_solicitud_cierre
Revises: 0009_solicitud_por_tope
Create Date: 2026-12-17
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision = "0010_solicitud_cierre"
down_revision: str | None = "0009_solicitud_por_tope"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("solicitud_entrada", sa.Column("cierre", sa.String(20), nullable=True))
    op.execute(
        "ALTER TABLE solicitud_entrada ADD CONSTRAINT ck_solicitud_cierre "
        "CHECK (cierre IS NULL OR (cierre IN ('mesa_liberada') AND estado = 'vencida')) "
        "NOT VALID"
    )
    op.execute("ALTER TABLE solicitud_entrada VALIDATE CONSTRAINT ck_solicitud_cierre")


def downgrade() -> None:
    op.execute("ALTER TABLE solicitud_entrada DROP CONSTRAINT ck_solicitud_cierre")
    op.drop_column("solicitud_entrada", "cierre")
