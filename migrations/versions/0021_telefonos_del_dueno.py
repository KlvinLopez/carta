"""Los teléfonos que reciben avisos del dueño (T-4.59, ADR-025 §4, US-45).

- **`suscripcion_aviso`** es un navegador que aceptó recibir avisos: su dirección en el servicio de Google,
  Mozilla o Apple y las dos llaves con que se cifra para él. **Es de una persona, no de un restaurante:** de
  cuáles le toca saber se busca al enviar, con quién es dueño en ese momento. Pasa por estos estados:

  1. *Espera su código* (iPhone): sin persona, con la huella del código y su vencimiento. A ésta no se le
     envía nada.
  2. *Espera su confirmación*: ya tiene persona, y falta el número que le llegó (iPhone) o que el teléfono
     conteste la de prueba (Android).
  3. *Conectada*: con `conectada_en`, y sin vencimiento.

  `ck_suscripcion_aviso_pasos` no deja que exista otra combinación: una conectada sin persona recibiría
  avisos de nadie.
- **`destino` es un secreto** (RFC 8030 §8.3): quien la tenga, y la llave de Carta, le escribe a ese
  teléfono. Se guarda sólo aquí. Para buscarla y compararla está `destino_huella`, su SHA-256.
- **El código y el número van como HMAC**, nunca en claro, y `numero_intentos` cuenta los del número.
- **`red_huella` y `bloque_huella`**, sólo mientras espera su código: de qué red se pidió y, si es IPv6, de
  qué `/48`. Con ellas se cuentan los topes de códigos sin escribir.
- **`intento_aviso`** son los códigos que alguien escribió, las pruebas que mandó y los cambios de correo que
  se avisaron: una fila por vez, para que los topes por persona valgan igual con varios procesos. Un código
  equivocado no tiene otra fila donde contarse. El del correo cuenta por persona y restaurante
  (`restaurante_id`): gastarlo en uno no calla los cambios de otro.

Ninguna línea las lee y no avisan. No son historial: se purgan (03 §7), y no llevan los disparadores de
`0015`.

**Sólo expansión** (T-3.0): dos tablas que el código anterior no conoce.

Candados: `SHARE ROW EXCLUSIVE` sobre `usuario` y `restaurante` por las llaves foráneas, con el
`lock_timeout` de `env.py`.

`downgrade()` desconecta todos los teléfonos: al volver a subir hay que activarlos otra vez.

Revision ID: 0021_telefonos_del_dueno
Revises: 0020_pase_del_aparato
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0021_telefonos_del_dueno"
down_revision: str | None = "0020_pase_del_aparato"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)
MOMENTO = sa.DateTime(timezone=True)
HUELLAS = (
    "destino_huella",
    "llave_huella",
    "codigo_huella",
    "numero_huella",
    "red_huella",
    "bloque_huella",
)


def upgrade() -> None:
    op.create_table(
        "suscripcion_aviso",
        sa.Column("id", UUID, nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("usuario_id", UUID, nullable=True),
        sa.Column("clase", sa.String(10), nullable=False),
        sa.Column("destino", sa.String(1024), nullable=False),
        sa.Column("destino_huella", sa.String(64), nullable=False),
        sa.Column("p256dh", sa.String(87), nullable=False),
        sa.Column("auth", sa.String(22), nullable=False),
        sa.Column("llave_huella", sa.String(64), nullable=False),
        sa.Column(
            "creada_en", MOMENTO, nullable=False, server_default=sa.text("clock_timestamp()")
        ),
        sa.Column("vence_en", MOMENTO, nullable=True),
        sa.Column("codigo_huella", sa.String(64), nullable=True),
        sa.Column("red_huella", sa.String(64), nullable=True),
        sa.Column("bloque_huella", sa.String(64), nullable=True),
        sa.Column("numero_huella", sa.String(64), nullable=True),
        sa.Column("numero_intentos", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("conectada_en", MOMENTO, nullable=True),
        sa.Column("confirmada_en", MOMENTO, nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_suscripcion_aviso"),
        sa.ForeignKeyConstraint(
            ["usuario_id"],
            ["usuario.id"],
            name="fk_suscripcion_aviso_usuario_id",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("destino_huella", name="uq_suscripcion_aviso_destino_huella"),
        sa.UniqueConstraint("codigo_huella", name="uq_suscripcion_aviso_codigo_huella"),
        sa.CheckConstraint("clase IN ('android', 'iphone')", name="ck_suscripcion_aviso_clase"),
        *(
            sa.CheckConstraint(
                f"{columna} IS NULL OR {columna} ~ '^[0-9a-f]{{64}}$'",
                name=f"ck_suscripcion_aviso_{columna}",
            )
            for columna in HUELLAS
        ),
        sa.CheckConstraint(
            "(usuario_id IS NULL) = (codigo_huella IS NOT NULL) "
            "AND (conectada_en IS NULL) = (vence_en IS NOT NULL) "
            "AND (conectada_en IS NULL OR usuario_id IS NOT NULL) "
            "AND (numero_huella IS NULL OR (usuario_id IS NOT NULL AND conectada_en IS NULL))",
            name="ck_suscripcion_aviso_pasos",
        ),
        sa.CheckConstraint(
            "numero_intentos BETWEEN 0 AND 3", name="ck_suscripcion_aviso_numero_intentos"
        ),
    )
    op.create_index("idx_suscripcion_aviso_usuario", "suscripcion_aviso", ["usuario_id"])
    op.create_index(
        "idx_suscripcion_aviso_purga",
        "suscripcion_aviso",
        ["vence_en"],
        postgresql_where=sa.text("vence_en IS NOT NULL"),
    )
    op.create_table(
        "intento_aviso",
        sa.Column("id", UUID, nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("usuario_id", UUID, nullable=False),
        sa.Column("motivo", sa.String(10), nullable=False),
        sa.Column("restaurante_id", UUID, nullable=True),
        sa.Column("en", MOMENTO, nullable=False, server_default=sa.text("clock_timestamp()")),
        sa.PrimaryKeyConstraint("id", name="pk_intento_aviso"),
        sa.ForeignKeyConstraint(
            ["usuario_id"],
            ["usuario.id"],
            name="fk_intento_aviso_usuario_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["restaurante_id"],
            ["restaurante.id"],
            name="fk_intento_aviso_restaurante_id",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "motivo IN ('codigo', 'prueba', 'correo')", name="ck_intento_aviso_motivo"
        ),
        sa.CheckConstraint(
            "(motivo = 'correo') = (restaurante_id IS NOT NULL)",
            name="ck_intento_aviso_restaurante",
        ),
    )
    op.create_index("idx_intento_aviso_usuario", "intento_aviso", ["usuario_id", "en"])
    op.create_index("idx_intento_aviso_restaurante", "intento_aviso", ["restaurante_id"])


def downgrade() -> None:
    op.drop_index("idx_intento_aviso_restaurante", table_name="intento_aviso")
    op.drop_index("idx_intento_aviso_usuario", table_name="intento_aviso")
    op.drop_table("intento_aviso")
    op.drop_index("idx_suscripcion_aviso_purga", table_name="suscripcion_aviso")
    op.drop_index("idx_suscripcion_aviso_usuario", table_name="suscripcion_aviso")
    op.drop_table("suscripcion_aviso")
