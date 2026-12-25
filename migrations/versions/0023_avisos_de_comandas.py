"""Las comandas sin atender que ya le tocan al dueño y qué se hizo por cada una (T-4.61, ADR-025 §5, AC-45.12 a
AC-45.18).

- **`aviso_comanda`**, una fila por comanda desde que le toca al dueño: a los 25 minutos, o a los 10 si nadie
  del personal puede recibir el aviso. `vista_en` se escribe **antes** de enviarle nada; las otras tres, sólo
  cuando consta: `confirmada_en` (un teléfono suyo la enseñó: se acabó todo), `correo_en` (salió por correo: se
  acabó sólo el correo) y `sin_via_en` (se le dijo a Carta que ese restaurante no tenía por dónde enterarse,
  una vez al día). Viven en la base y no en la memoria del proceso que revisa porque el acuse puede llegar al
  otro proceso y un despliegue borraría una memoria.
- **`UNIQUE (id, restaurante_id)` en `comanda`**: el destino de su llave compuesta (INV-10), que impide anotar
  la comanda de un restaurante a nombre de otro.

**Sólo expansión** (T-3.0): una tabla que el código anterior no conoce y un índice único que nada puede violar,
porque `id` ya lo es. Tras volver a una versión anterior y otra vez adelante, las filas viejas dicen lo que
decían; las de más de 6 horas ya no cuentan y a las 48 se purgan.

No es historial: se purga (03 §7), así que no lleva los disparadores de `0015`. No avisa a ninguna línea.

Candados, con el `lock_timeout` de `env.py`: `ACCESS EXCLUSIVE` sobre `comanda` mientras se construye el índice
(una fila de unos 40 bytes por comanda) y al final, un instante, por la llave foránea.

`downgrade()` olvida lo ya avisado: como mucho, un aviso repetido por cada comanda que siga sin atender.

Revision ID: 0023_avisos_de_comandas
Revises: 0022_avisos_del_personal
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0023_avisos_de_comandas"
down_revision: str | None = "0022_avisos_del_personal"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

UUID = postgresql.UUID(as_uuid=True)
MOMENTO = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "aviso_comanda",
        sa.Column("comanda_id", UUID, nullable=False),
        sa.Column("restaurante_id", UUID, nullable=False),
        sa.Column("vista_en", MOMENTO, nullable=False),
        sa.Column("correo_en", MOMENTO, nullable=True),
        sa.Column("confirmada_en", MOMENTO, nullable=True),
        sa.Column("sin_via_en", MOMENTO, nullable=True),
        sa.PrimaryKeyConstraint("comanda_id", name="pk_aviso_comanda"),
    )
    op.create_index(
        "idx_aviso_comanda_restaurante", "aviso_comanda", ["restaurante_id", "vista_en"]
    )
    # Al final, lo que toma `comanda`: la escribe cada mesa que pide.
    op.create_unique_constraint("uq_comanda_id_restaurante_id", "comanda", ["id", "restaurante_id"])
    op.create_foreign_key(
        "fk_aviso_comanda_comanda_id",
        "aviso_comanda",
        "comanda",
        ["comanda_id", "restaurante_id"],
        ["id", "restaurante_id"],
        ondelete="CASCADE",
    )


def downgrade() -> None:
    op.drop_table("aviso_comanda")  # con ella se van su índice y su llave foránea
    op.drop_constraint("uq_comanda_id_restaurante_id", "comanda", type_="unique")
