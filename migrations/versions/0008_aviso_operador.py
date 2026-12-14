"""La línea del panel del dueño revalida al operador (T-3.7, ADR-018 punto 9): `operador_restaurante`
avisa a `carta_restaurante`.

La línea `GET /admin/eventos` lee en cada aviso y latido quiénes son dueños activos del
restaurante (`comanda.leer_foto`, `FotoRestaurante.duenos`) y corta con `fin`
(`acceso_revocado`) a quien dejó de serlo. Para que la baja de un operador o el cambio de su
rol lleguen en el acto (y no hasta el siguiente latido, ≤ 25 s), la tabla se suma a la rama de
`fn_avisar_cambio` que ya tienen `personal_restaurante`, `permiso_rol` y `aparato_personal` y
gana su `tr_aviso_operador_restaurante` (`INSERT`, `DELETE` y `UPDATE OF activo, rol`).

**Sólo expansión** (T-3.0): ningún CHECK, tipo ni estado nuevo. El código viejo escribe
`operador_restaurante` sólo al crear un restaurante (un `INSERT` más que avisa a un canal que
nadie escucha en `v0.1.0`). `NOTIFY` cuesta al confirmar aunque nadie escuche.

Revision ID: 0008_aviso_operador
Revises: 0007_aparatos_del_personal
Create Date: 2026-12-14
"""

from collections.abc import Sequence

from alembic import op

revision = "0008_aviso_operador"
down_revision: str | None = "0007_aparatos_del_personal"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# Se edita el texto vivo de la función, como en `0007` (comprueba que el ancla aparece una vez).
RAMA_ANTES = "WHEN 'personal_restaurante', 'permiso_rol', 'aparato_personal' THEN"
RAMA_DESPUES = (
    "WHEN 'personal_restaurante', 'permiso_rol', 'aparato_personal', 'operador_restaurante' THEN"
)


def _cambiar_rama(antes: str, despues: str) -> None:
    op.execute(
        f"""
DO $cambio$
DECLARE
    v_definicion TEXT := pg_get_functiondef('fn_avisar_cambio()'::regprocedure);
BEGIN
    IF (length(v_definicion) - length(replace(v_definicion, $a${antes}$a$, '')))
        <> length($a${antes}$a$) THEN
        RAISE EXCEPTION 'fn_avisar_cambio no tiene la rama esperada; revisa la migración';
    END IF;
    EXECUTE replace(v_definicion, $a${antes}$a$, $d${despues}$d$);
END
$cambio$;
"""
    )


def upgrade() -> None:
    _cambiar_rama(RAMA_ANTES, RAMA_DESPUES)
    op.execute(
        "CREATE TRIGGER tr_aviso_operador_restaurante "
        "AFTER INSERT OR DELETE OR UPDATE OF activo, rol "
        "ON operador_restaurante FOR EACH ROW EXECUTE FUNCTION fn_avisar_cambio()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS tr_aviso_operador_restaurante ON operador_restaurante")
    _cambiar_rama(RAMA_DESPUES, RAMA_ANTES)
