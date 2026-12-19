"""Lo que hace la mesa y el personal (T-4.23, Spec 004, US-42): «No lo conozco» y el piso que ve
la llave en curso.

- **`duda_mesa`** (tabla nueva): un «No lo conozco» de un comensal (`por_miembro_id`) sobre otro
  de la misma sesión (`sobre_miembro_id`, AC-42.16). Uno por pareja (`uq_duda_mesa_sobre_por`:
  un comensal manda un aviso por persona, Spec 004 §6); el segundo comensal que lo confirma saca
  a la persona con las reglas de AC-31.1 y AC-31.2 (AC-42.17). El personal la resuelve quitando
  a la persona o con «Todo bien» de la mesa (`resuelta_en`); ningún reloj la cierra (T-3.18).
  Sin restaurante ni nada del comensal: los dos miembros son ids opacos de la sesión, y las FK
  compuestas `(miembro, sesion_id) → miembro_sesion(id, sesion_id)` los atan a **la misma**
  sesión (INV-10); `sesion_id` no cambia (`tr_duda_mesa_sesion_inmutable`, como el reparto).
- **Avisos** (03 §2.4): `duda_mesa` avisa a su mesa y a su restaurante (la ven los demás
  comensales, `SesionEstado.dudas`, y el personal, `MesaOp.dudas`); `llave_mesa` pasa de
  excepción a observada porque el piso la lee («Entraron N de M», `MesaOp.llave_en_curso`):
  avisa **sólo** al restaurante y **sólo** por lo que el piso ve de una llave del personal o del
  dueño (darla, alguien entra, se sustituye). Ni las de un comensal ni los intentos de cifras
  (`intentos`, `cifras_apagadas_en`) despiertan a nadie: un guion que teclea códigos no hace
  releer el piso a todo el personal (lente de abuso de la Spec 004 §6).

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota:

- una tabla nueva que el código anterior no lee ni escribe;
- la rama nueva de `fn_avisar_cambio` sólo nombra tablas que el código anterior no observaba, y
  los dos disparadores nuevos sólo mandan `pg_notify` (un canal que en `v0.1.0` nadie escucha);
  el código de T-4.22 escribe `llave_mesa` al dar y usar una llave: un aviso más por escritura;
- ningún CHECK de `0003` ni tipo enumerado cambia y no nace ningún estado de sesión ni de
  miembro: el paso previo al rollback (`deploy/rollback/v0.1.0.sql`) no cambia.

`downgrade()` quita todo en orden inverso; se pierden las dudas (lo esperado al bajar una
expansión).

Revision ID: 0013_dudas_de_la_mesa
Revises: 0012_la_llave_de_la_mesa
Create Date: 2026-12-19
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0013_dudas_de_la_mesa"
down_revision: str | None = "0012_la_llave_de_la_mesa"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# Se edita el texto vivo de la función, como en `0007` y `0008` (comprueba que cada ancla aparece
# una vez).
RAMAS = (
    (
        "WHEN 'miembro_sesion', 'orden_personal', 'reparto_cargo', 'movimiento_cargo' THEN",
        "WHEN 'miembro_sesion', 'orden_personal', 'reparto_cargo', 'movimiento_cargo', "
        "'duda_mesa' THEN",
    ),
    (
        "WHEN 'personal_restaurante', 'permiso_rol', 'aparato_personal', 'operador_restaurante' "
        "THEN",
        "WHEN 'personal_restaurante', 'permiso_rol', 'aparato_personal', 'operador_restaurante', "
        "'llave_mesa' THEN",
    ),
)

# Las columnas de una llave que el piso ve (`LlaveEnCursoOp`): entradas por vía y si se
# sustituyó. `sesion_id` se fija con la primera entrada (que ya mueve una de las de entradas).
COLUMNAS_AVISO_LLAVE = ("entradas_cifras", "entradas_qr", "sustituida_en")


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


def _uuid(nombre: str) -> sa.Column:
    return sa.Column(nombre, postgresql.UUID(as_uuid=True), nullable=False)


def upgrade() -> None:
    op.create_table(
        "duda_mesa",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "sesion_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("sesion_grupal.id", ondelete="CASCADE", name="fk_duda_mesa_sesion_id"),
            nullable=False,
        ),
        _uuid("sobre_miembro_id"),
        _uuid("por_miembro_id"),
        sa.Column(
            "creada_en", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("resuelta_en", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_duda_mesa"),
        sa.ForeignKeyConstraint(
            ["sobre_miembro_id", "sesion_id"],
            ["miembro_sesion.id", "miembro_sesion.sesion_id"],
            ondelete="CASCADE",
            name="fk_duda_mesa_sobre_miembro_id",
        ),
        sa.ForeignKeyConstraint(
            ["por_miembro_id", "sesion_id"],
            ["miembro_sesion.id", "miembro_sesion.sesion_id"],
            ondelete="CASCADE",
            name="fk_duda_mesa_por_miembro_id",
        ),
        sa.UniqueConstraint("sobre_miembro_id", "por_miembro_id", name="uq_duda_mesa_sobre_por"),
        sa.CheckConstraint("sobre_miembro_id <> por_miembro_id", name="ck_duda_mesa_sobre_otro"),
        sa.CheckConstraint(
            "resuelta_en IS NULL OR resuelta_en >= creada_en", name="ck_duda_mesa_resuelta"
        ),
    )
    # Toda FK con cascada lleva un índice que empieza por ella: `sobre_miembro_id` ya lo tiene en
    # `uq_duda_mesa_sobre_por`.
    op.create_index("idx_duda_mesa_sesion", "duda_mesa", ["sesion_id"])
    op.create_index("idx_duda_mesa_por", "duda_mesa", ["por_miembro_id"])
    op.execute(
        "CREATE TRIGGER tr_duda_mesa_sesion_inmutable BEFORE UPDATE OF sesion_id ON duda_mesa "
        "FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    )
    for antes, despues in RAMAS:
        _cambiar_rama(antes, despues)
    op.execute(
        "CREATE TRIGGER tr_aviso_duda_mesa AFTER INSERT OR UPDATE OR DELETE ON duda_mesa "
        "FOR EACH ROW EXECUTE FUNCTION fn_avisar_cambio()"
    )
    op.execute(
        "CREATE TRIGGER tr_aviso_llave_mesa "
        f"AFTER INSERT OR UPDATE OF {', '.join(COLUMNAS_AVISO_LLAVE)} ON llave_mesa "
        "FOR EACH ROW WHEN (NEW.dada_por <> 'comensal') EXECUTE FUNCTION fn_avisar_cambio()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS tr_aviso_llave_mesa ON llave_mesa")
    op.execute("DROP TRIGGER IF EXISTS tr_aviso_duda_mesa ON duda_mesa")
    for antes, despues in reversed(RAMAS):
        _cambiar_rama(despues, antes)
    op.execute("DROP TRIGGER IF EXISTS tr_duda_mesa_sesion_inmutable ON duda_mesa")
    op.drop_index("idx_duda_mesa_por", table_name="duda_mesa")
    op.drop_index("idx_duda_mesa_sesion", table_name="duda_mesa")
    op.drop_table("duda_mesa")
