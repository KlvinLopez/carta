"""Los archivos de fotos que ya no usa nadie y esperan su borrado (T-4.44, 03 §2.8).

- **`foto_por_borrar`** (tabla nueva): una fila por archivo de R2 que un platillo o un logo dejó de
  nombrar, o que una subida está a punto de guardar. La llena quien lo cambia o lo quita, en la misma
  transacción, y la vacía el trabajo de fondo cuando el archivo ya no está
  (`app.services.fotos_sin_uso`). Es una lista de trabajo, sin candado de borrado
  (03 §5.1, «Sin candado»).
- `desde` es cuándo dejó de usarse: el plazo cuenta desde ahí. `borrando_desde` es el apartado: el
  trabajo lo pone **antes** de pedirle el borrado a R2, y mientras está puesto nadie vuelve a usar
  esa clave (volver a subir la misma foto la guarda con otro nombre).
- **`ck_foto_por_borrar_clave`**: la clave empieza por la carpeta de fotos de su bucket y por su
  propio restaurante. El bucket privado guarda también los respaldos de la base y los PDF de las
  importaciones: una fila de esta tabla nunca puede apuntar a ellos, ni a la foto de otro
  restaurante, la escriba quien la escriba. Tampoco lleva una clave que el almacén rechazaría
  (`assets._validar_clave`: `..`, un nombre vacío), que se intentaría borrar sin fin.

Ninguna línea la lee y no avisa (`fn_avisar_cambio`): excepción de `test_disparador_avisos.py`.

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota: es una tabla que no lee ni
escribe, sin disparador en `platillo` y sin cambiar ningún CHECK, tipo ni columna. Si se vuelve a él,
sigue cambiando fotos sin anotarlas (quedan sin dueño, como hoy, y las cuenta
`scripts/fotos_sin_dueno.py`) y puede volver a usar una que estaba pendiente: por eso el trabajo no
decide por la fila sino por quién lo usa y por la fecha del archivo. La llave foránea toma
`SHARE ROW EXCLUSIVE` sobre `restaurante` hasta el `commit`: es la última sentencia que espera.

`downgrade()` tira la tabla: lo pendiente se queda en R2, sin nadie que lo borre.

Revision ID: 0016_fotos_por_borrar
Revises: 0015_sin_borrado_fisico
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0016_fotos_por_borrar"
down_revision: str | None = "0015_sin_borrado_fisico"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "foto_por_borrar",
        sa.Column("bucket", sa.String(10), nullable=False),
        sa.Column("clave", sa.String(500), nullable=False),
        sa.Column("restaurante_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "desde", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("borrando_desde", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("bucket", "clave", name="pk_foto_por_borrar"),
        sa.ForeignKeyConstraint(
            ["restaurante_id"],
            ["restaurante.id"],
            ondelete="CASCADE",
            name="fk_foto_por_borrar_restaurante_id",
        ),
        sa.CheckConstraint("bucket IN ('publico', 'privado')", name="ck_foto_por_borrar_bucket"),
        sa.CheckConstraint(
            "starts_with(clave, CASE bucket WHEN 'publico' THEN 'platillos/' ELSE 'originales/' END "
            "|| CAST(restaurante_id AS text) || '/') "
            "AND clave ~ '^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)+$' AND clave !~ '[.][.]'",
            name="ck_foto_por_borrar_clave",
        ),
    )
    op.create_index("idx_foto_por_borrar_desde", "foto_por_borrar", ["desde"])
    op.create_index("idx_foto_por_borrar_restaurante", "foto_por_borrar", ["restaurante_id"])


def downgrade() -> None:
    op.drop_index("idx_foto_por_borrar_restaurante", table_name="foto_por_borrar")
    op.drop_index("idx_foto_por_borrar_desde", table_name="foto_por_borrar")
    op.drop_table("foto_por_borrar")
