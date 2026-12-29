"""Quién aceptó los términos, qué versión y cuándo (T-4.116, ADR-027 §6; AC-49.17, AC-49.21 y AC-49.22).

`aceptacion_terminos`: una fila por restaurante, persona y versión. Es la prueba de un contrato, así que la base la
cuida sola, sin contar con el código:

- **La hora la pone la base.** `fn_aceptacion_inmutable` la escribe en cada `INSERT`, aunque quien inserta mande otra:
  un `DEFAULT` sólo vale cuando nadie manda nada.
- **Repetir no cambia la primera:** la llave es `(restaurante_id, usuario_id, version)`.
- **Todo `UPDATE` se rechaza,** también con la puerta del borrado abierta.
- **Todo `DELETE` y `TRUNCATE` se rechazan** con los dos disparadores de `0015` (03 §5.1).
- **Las dos llaves foráneas van con `RESTRICT`:** quien borre un restaurante o una cuenta (la semilla, las pruebas)
  borra antes sus aceptaciones, a propósito.
- **No guarda el nombre ni el correo** de quien aceptó: `usuario_id` es un número. Al quitar los datos de esa persona
  (T-4.108) su fila de `usuario` se queda sin nombre y ésta no cambia.

`huella` es el SHA-256 del archivo que se enseñó: dice qué texto era, aunque el número de versión se reusara.

Ninguna línea la lee y no avisa (`fn_avisar_cambio`): el panel la recibe con su restaurante.

**Sólo expansión** (T-3.0). El código anterior no la lee ni la escribe, y ninguna columna, CHECK ni tipo de otra tabla
cambia. Los restaurantes que se creen con él nacen sin aceptación, y al avanzar otra vez se les pide. Los archivos de
`deploy/rollback/` tampoco cambian.

Candados: crear una llave foránea toma `restaurante` y `usuario` en `SHARE ROW EXCLUSIVE` un instante. La tabla nace
vacía: no hay nada que recorrer.

`downgrade()` tira la tabla **con las aceptaciones**. Con una sola guardada en producción no se corre: volver a la
versión anterior no lo necesita.

Revision ID: 0032_aceptacion_terminos
Revises: 0031_propuestas
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0032_aceptacion_terminos"
down_revision: str | None = "0031_propuestas"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

SQL_FN_ACEPTACION_INMUTABLE = """
CREATE FUNCTION fn_aceptacion_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.aceptada_en := clock_timestamp();
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Una aceptación de los términos no se cambia (AC-49.21)'
        USING ERRCODE = 'check_violation';
END;
$$;
"""


def upgrade() -> None:
    op.create_table(
        "aceptacion_terminos",
        sa.Column("restaurante_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("usuario_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("huella", sa.String(64), nullable=False),
        sa.Column(
            "aceptada_en",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        sa.PrimaryKeyConstraint(
            "restaurante_id", "usuario_id", "version", name="pk_aceptacion_terminos"
        ),
        sa.ForeignKeyConstraint(
            ["restaurante_id"],
            ["restaurante.id"],
            name="fk_aceptacion_terminos_restaurante_id",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["usuario_id"],
            ["usuario.id"],
            name="fk_aceptacion_terminos_usuario_id",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("version >= 1", name="ck_aceptacion_terminos_version"),
        sa.CheckConstraint("huella ~ '^[0-9a-f]{64}$'", name="ck_aceptacion_terminos_huella"),
    )
    op.create_index("idx_aceptacion_terminos_usuario", "aceptacion_terminos", ["usuario_id"])
    op.execute(SQL_FN_ACEPTACION_INMUTABLE)
    op.execute(
        "CREATE TRIGGER tr_aceptacion_terminos_inmutable BEFORE INSERT OR UPDATE ON "
        "aceptacion_terminos FOR EACH ROW EXECUTE FUNCTION fn_aceptacion_inmutable()"
    )
    op.execute(
        "CREATE TRIGGER tr_borrado_aceptacion_terminos BEFORE DELETE ON aceptacion_terminos "
        "FOR EACH ROW EXECUTE FUNCTION fn_sin_borrado_fisico('son historial')"
    )
    op.execute(
        "CREATE TRIGGER tr_vaciado_aceptacion_terminos BEFORE TRUNCATE ON aceptacion_terminos "
        "FOR EACH STATEMENT EXECUTE FUNCTION fn_sin_borrado_fisico('son historial')"
    )


def downgrade() -> None:
    op.drop_table("aceptacion_terminos")  # se lleva sus disparadores y su índice
    op.execute("DROP FUNCTION fn_aceptacion_inmutable()")
