"""Los avisos al personal en turno (T-4.70, ADR-025 §10, AC-45.32).

- **`suscripcion_personal`** es el navegador de **un aparato autorizado** que aceptó recibir avisos: su
  dirección en el servicio de Google, Mozilla o Apple, las dos llaves con que se cifra para él, y hasta qué
  revisión de comandas la enseñó (`confirmada_hasta`). Es del aparato, no de la persona: la tablet de la
  barra la usa quien entró en ella. Una por aparato; volver a activar sustituye.
- **`aparato_personal.sesion_emitida_en`** es la sesión abierta en ese aparato: la hora de emisión que lleva
  la cookie de quien entró por última vez (`ultima_persona_id`), y nula tras «Salir». Vive en el aparato y no
  en la suscripción porque entrar con PIN ya escribe esa fila: se entera sin otra sentencia, haya o no
  suscripción, y activar a la vez que otra persona entra no deja el aviso a nombre de la anterior.
- **`destino`, `p256dh` y `auth` son secretos** (RFC 8030 §8.3), como en `suscripcion_aviso`: para buscar y
  comparar está `destino_huella`.

A quién se le envía no se guarda en ningún lado: se busca en cada envío.

**Sólo expansión** (T-3.0): una tabla que el código anterior no conoce y una columna nula que no escribe. Tras
volver a una versión anterior y otra vez adelante, `sesion_emitida_en` puede ser de una sesión que ya se
cerró: vale, como mucho, hasta 12 horas después de su emisión (03 §2.12).

No avisa a ninguna línea: `tr_aviso_aparato_personal` sólo mira `activo`. No es historial: se quita al
quitarla y se purga con su aparato (03 §7), y no lleva los disparadores de `0015`.

Candados, con el `lock_timeout` de `env.py`: `ACCESS EXCLUSIVE` un instante sobre `aparato_personal` (la
columna nula no reescribe la tabla) y `SHARE ROW EXCLUSIVE` sobre `restaurante` por la llave foránea.

`downgrade()` apaga los avisos de todos los aparatos: al volver a subir hay que activarlos otra vez, y quien
tenía su sesión abierta entra otra vez con su PIN para poder hacerlo.

Revision ID: 0022_avisos_del_personal
Revises: 0021_telefonos_del_dueno
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0022_avisos_del_personal"
down_revision: str | None = "0021_telefonos_del_dueno"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)
MOMENTO = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.add_column("aparato_personal", sa.Column("sesion_emitida_en", MOMENTO, nullable=True))
    op.create_table(
        "suscripcion_personal",
        sa.Column("id", UUID, nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("restaurante_id", UUID, nullable=False),
        sa.Column("aparato_id", UUID, nullable=False),
        sa.Column("destino", sa.String(1024), nullable=False),
        sa.Column("destino_huella", sa.String(64), nullable=False),
        sa.Column("p256dh", sa.String(87), nullable=False),
        sa.Column("auth", sa.String(22), nullable=False),
        sa.Column("llave_huella", sa.String(64), nullable=False),
        sa.Column(
            "creada_en", MOMENTO, nullable=False, server_default=sa.text("clock_timestamp()")
        ),
        sa.Column("confirmada_hasta", MOMENTO, nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_suscripcion_personal"),
        sa.ForeignKeyConstraint(
            ["restaurante_id"],
            ["restaurante.id"],
            name="fk_suscripcion_personal_restaurante_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["aparato_id", "restaurante_id"],
            ["aparato_personal.id", "aparato_personal.restaurante_id"],
            name="fk_suscripcion_personal_aparato_id",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("aparato_id", name="uq_suscripcion_personal_aparato_id"),
        sa.UniqueConstraint("destino_huella", name="uq_suscripcion_personal_destino_huella"),
        sa.CheckConstraint(
            "destino_huella ~ '^[0-9a-f]{64}$'", name="ck_suscripcion_personal_destino_huella"
        ),
        sa.CheckConstraint(
            "llave_huella ~ '^[0-9a-f]{64}$'", name="ck_suscripcion_personal_llave_huella"
        ),
    )
    op.create_index(
        "idx_suscripcion_personal_restaurante", "suscripcion_personal", ["restaurante_id"]
    )
    op.execute(
        "CREATE TRIGGER tr_suscripcion_personal_restaurante_inmutable BEFORE UPDATE OF "
        "restaurante_id ON suscripcion_personal FOR EACH ROW "
        "EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    )


def downgrade() -> None:
    op.drop_table("suscripcion_personal")  # con ella se van su índice y su disparador
    op.drop_column("aparato_personal", "sesion_emitida_en")
