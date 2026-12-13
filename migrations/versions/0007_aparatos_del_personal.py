"""Aparatos autorizados del personal (T-3.27, Spec 003, ADR-019): dos tablas nuevas.

- **`aparato_personal`**: un navegador que el dueño autorizó para operar el piso de **un**
  restaurante (AC-41.2, AC-41.12). La credencial del aparato es la cookie `carta_aparato`
  (`<id>.<secreto>`); aquí sólo vive el SHA-256 del secreto (`secreto_hash`), nunca el secreto.
  Vence tras 3 días **sin usarse** (decisión de Calvin, AC-41.11): no es una columna, se calcula
  con `ultimo_uso_en`. La baja es lógica (regla dura 9): `activo = false` con `baja_en` y su
  motivo (`dueno`, `otro_restaurante` o `sin_recoger`: aprobado y nunca recogido); el registro se conserva y lo hecho desde el aparato
  conserva su autor (AC-41.5). `ultima_persona_id` es quién entró por última vez (AC-41.6),
  con FK compuesta por restaurante (INV-10).
- **`codigo_aparato`**: el código de un solo uso que muestra un aparato sin autorizar (AC-41.1).
  Guarda el HMAC del código (`codigo_hash`, con `SECRET_KEY`: 40 bits no aguantan un SHA-256
  a secas si la base se filtra) y el SHA-256 del secreto que el aparato ya tiene en su cookie
  de espera; al aprobarlo, ese hash pasa al aparato. `aparato_anterior_id` es la autorización
  que el aparato tenía (en cualquier restaurante) cuando pidió el código: al aprobarlo se le
  retira (AC-41.12). Es la **única** referencia entre restaurantes del esquema, a propósito, y
  no sale en ninguna respuesta. Se purga 1 día después de vencer (03 §7).
- **Avisos (ADR-018):** la línea `/op/eventos` revalida el aparato en cada aviso o latido
  (AC-41.5), así que `aparato_personal` avisa a `carta_restaurante` cuando cambia `activo`: se
  añade su rama a `fn_avisar_cambio` y su `tr_aviso_aparato_personal`. No avisa por
  `ultimo_uso_en` ni `ultima_persona_id` (se escriben con el uso, como el último acceso del
  personal en `0004`). `codigo_aparato` no la lee ninguna línea.

**Sólo expansión** (T-3.0): tablas nuevas, ningún CHECK ni tipo enumerado ampliado, ningún
estado nuevo en tablas que `v0.1.0` conozca. El código viejo no las lee; `fn_avisar_cambio`
sólo gana una rama para una tabla que el código viejo nunca escribe.

Revision ID: 0007_aparatos_del_personal
Revises: 0006_ultima_accion
Create Date: 2026-12-13
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0007_aparatos_del_personal"
down_revision: str | None = "0006_ultima_accion"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

MOTIVOS_BAJA = ("dueno", "otro_restaurante", "sin_recoger")
# INV-10 desde el padre (ronda de la maestra, B3): un aparato o un código no se mudan de
# restaurante. La función es la de `0002`.
TRIGGERS_RESTAURANTE_INMUTABLE = (
    ("tr_aparato_personal_restaurante_inmutable", "aparato_personal"),
    ("tr_codigo_aparato_restaurante_inmutable", "codigo_aparato"),
)

# La rama de `fn_avisar_cambio` (0004) a la que se suma la tabla nueva: se edita el texto vivo
# de la función (`pg_get_functiondef`) en vez de copiar sus 70 líneas, y el `downgrade` quita
# exactamente lo que puso. Si alguien cambió esa rama, la migración falla en vez de adivinar.
RAMA_ANTES = "WHEN 'personal_restaurante', 'permiso_rol' THEN"
RAMA_DESPUES = "WHEN 'personal_restaurante', 'permiso_rol', 'aparato_personal' THEN"


def _uuid(nombre: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(nombre, postgresql.UUID(as_uuid=True), nullable=nullable)


def _hora(nombre: str, *, nullable: bool = False) -> sa.Column:
    if nullable:
        return sa.Column(nombre, sa.DateTime(timezone=True), nullable=True)
    return sa.Column(
        nombre, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )


def _cambiar_rama(antes: str, despues: str) -> None:
    """En SQL (un bloque `DO`), para que también salga en `alembic upgrade --sql`."""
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
    op.create_table(
        "aparato_personal",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "restaurante_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey(
                "restaurante.id", ondelete="CASCADE", name="fk_aparato_personal_restaurante_id"
            ),
            nullable=False,
        ),
        sa.Column("nombre", sa.String(40), nullable=False),
        sa.Column("secreto_hash", sa.String(64), nullable=False),
        _hora("autorizado_en"),
        _hora("ultimo_uso_en"),
        _uuid("ultima_persona_id", nullable=True),
        sa.Column("activo", sa.Boolean(), nullable=False, server_default=sa.true()),
        _hora("baja_en", nullable=True),
        sa.Column("motivo_baja", sa.String(20), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_aparato_personal"),
        sa.UniqueConstraint("id", "restaurante_id", name="uq_aparato_personal_id_restaurante_id"),
        sa.ForeignKeyConstraint(
            ["ultima_persona_id", "restaurante_id"],
            ["personal_restaurante.id", "personal_restaurante.restaurante_id"],
            ondelete="SET NULL (ultima_persona_id)",
            name="fk_aparato_personal_ultima_persona_id",
        ),
        sa.CheckConstraint("length(btrim(nombre)) > 0", name="ck_aparato_nombre"),
        sa.CheckConstraint("secreto_hash ~ '^[0-9a-f]{64}$'", name="ck_aparato_secreto_hash"),
        sa.CheckConstraint(
            "(activo = (baja_en IS NULL)) AND (activo = (motivo_baja IS NULL)) "
            f"AND (motivo_baja IS NULL OR motivo_baja IN ({', '.join(repr(m) for m in MOTIVOS_BAJA)}))",
            name="ck_aparato_baja",
        ),
    )
    op.create_index("idx_aparato_restaurante", "aparato_personal", ["restaurante_id"])
    op.create_index("idx_aparato_ultima_persona", "aparato_personal", ["ultima_persona_id"])

    op.create_table(
        "codigo_aparato",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "restaurante_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey(
                "restaurante.id", ondelete="CASCADE", name="fk_codigo_aparato_restaurante_id"
            ),
            nullable=False,
        ),
        sa.Column("codigo_hash", sa.String(64), nullable=False),
        sa.Column("secreto_hash", sa.String(64), nullable=False),
        # `analitica.hash_ip` de quien lo pidió: tope de pendientes por IP (ronda, B1).
        sa.Column("ip_hash", sa.String(64), nullable=True),
        _hora("creado_en"),
        _hora("vence_en"),
        sa.Column(
            "aparato_anterior_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey(
                "aparato_personal.id",
                ondelete="SET NULL",
                name="fk_codigo_aparato_aparato_anterior_id",
            ),
            nullable=True,
        ),
        _hora("aprobado_en", nullable=True),
        _uuid("aparato_id", nullable=True),
        _hora("entregado_en", nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_codigo_aparato"),
        sa.ForeignKeyConstraint(
            ["aparato_id", "restaurante_id"],
            ["aparato_personal.id", "aparato_personal.restaurante_id"],
            ondelete="SET NULL (aparato_id)",
            name="fk_codigo_aparato_aparato_id",
        ),
        sa.CheckConstraint("codigo_hash ~ '^[0-9a-f]{64}$'", name="ck_codigo_aparato_codigo_hash"),
        sa.CheckConstraint(
            "secreto_hash ~ '^[0-9a-f]{64}$'", name="ck_codigo_aparato_secreto_hash"
        ),
        sa.CheckConstraint(
            "ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'", name="ck_codigo_aparato_ip_hash"
        ),
        sa.CheckConstraint("vence_en > creado_en", name="ck_codigo_aparato_vence"),
        sa.CheckConstraint(
            "(aprobado_en IS NOT NULL OR entregado_en IS NULL) "
            "AND (aprobado_en IS NULL OR aprobado_en >= creado_en)",
            name="ck_codigo_aparato_pasos",
        ),
    )
    op.create_index("idx_codigo_aparato_restaurante", "codigo_aparato", ["restaurante_id"])
    op.create_index("idx_codigo_aparato_anterior", "codigo_aparato", ["aparato_anterior_id"])
    op.create_index("idx_codigo_aparato_aparato", "codigo_aparato", ["aparato_id"])
    # Purga de 03 §7 (1 día después de vencer).
    op.create_index("idx_codigo_aparato_purga", "codigo_aparato", ["vence_en"])
    # Los pendientes de un restaurante: el tope de 10 (AC-41.8) y la búsqueda por código.
    op.create_index(
        "idx_codigo_aparato_pendiente",
        "codigo_aparato",
        ["restaurante_id", "codigo_hash"],
        postgresql_where=sa.text("aprobado_en IS NULL"),
    )

    for trigger, tabla in TRIGGERS_RESTAURANTE_INMUTABLE:
        op.execute(
            f"CREATE TRIGGER {trigger} BEFORE UPDATE OF restaurante_id ON {tabla} "
            "FOR EACH ROW EXECUTE FUNCTION fn_restaurante_id_inmutable()"
        )
    _cambiar_rama(RAMA_ANTES, RAMA_DESPUES)
    op.execute(
        "CREATE TRIGGER tr_aviso_aparato_personal AFTER DELETE OR UPDATE OF activo "
        "ON aparato_personal FOR EACH ROW EXECUTE FUNCTION fn_avisar_cambio()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS tr_aviso_aparato_personal ON aparato_personal")
    _cambiar_rama(RAMA_DESPUES, RAMA_ANTES)
    for trigger, tabla in TRIGGERS_RESTAURANTE_INMUTABLE:
        op.execute(f"DROP TRIGGER IF EXISTS {trigger} ON {tabla}")
    op.drop_table("codigo_aparato")
    op.drop_table("aparato_personal")
