"""Los tiempos y los sonidos de una mesa sin movimiento (T-4.55, registro A4; AC-30.6, AC-30.15).

`ajuste_restaurante` gana los dos tiempos que faltaban y un sonido por zona:

- **`revisar_min`** (80) y **`cerrar_primero_min`** (120), los dos contados desde la última acción de
  la mesa, igual que amarillo y rojo. Hasta aquí «cerrar primero» era la suma de `estatus_rojo_min` y
  `rojo_aprobacion_min` (40 + 120 = 160); la segunda se queda sin uso y se retira en una limpieza
  posterior (ADR-016).
- **`sonido_amarillo`**, **`sonido_rojo`**, **`sonido_revisar`** y **`sonido_cerrar_primero`**: de
  fábrica sólo suena revisar.
- **`ck_ajuste_orden`**: amarillo < rojo < revisar < cerrar primero, sin iguales, y 720 minutos como
  mucho [supuesto]. El primer «menor que» ya lo cuida `ck_ajuste_estatus`.

**Las filas que ya existen** nacen con 80 y 120, salvo que su rojo no quepa debajo. El CHECK de antes
admite cualquier rojo mayor que el amarillo, hasta 32,767. Antes de poner el nuevo:

| Rojo guardado | Amarillo y rojo | Revisar | Cerrar primero |
|---|---|---|---|
| hasta 79 | no cambian | 80 | 120 |
| 80 a 118 | no cambian | rojo + 1 | 120 |
| 119 a 718 | no cambian | rojo + 1 | rojo + 2 |
| 719 o más | rojo 718; amarillo, 717 como mucho | 719 | 720 |

Sólo se mueve lo imprescindible, y amarillo y rojo sólo si no dejan sitio a los otros dos bajo el
máximo.

**Un `rojo_aprobacion_min` cambiado a mano se descarta:** «cerrar primero» no lo hereda. Era el sumando
de otra regla («tanto tiempo en rojo»), ninguna pantalla lo cambiaba y el dueño ya puede poner el
suyo. Un restaurante con el rojo en 300 y ese ajuste en 120 proponía cerrar primero a los 420 minutos
y desde aquí lo propone a los 302 (rojo + 2); con el rojo de fábrica, de 160 pasa a 120.

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota: las seis columnas traen valor de
fábrica, así que `fn_restaurante_siembra` (que inserta sólo `restaurante_id`) sigue dejando la fila
completa, también tras un rollback; ese código no escribe `ajuste_restaurante` en ningún otro sitio y
nombra una por una las columnas que lee. `tr_aviso_ajuste_restaurante` no lleva lista de columnas: un
cambio de cualquiera de las nuevas ya avisa al piso.

Candados: sólo toma `ajuste_restaurante` (`ACCESS EXCLUSIVE`, una fila por restaurante). Si sube junto
con revisiones que ya tomaron otras tablas, vale lo de siempre: un salto de muchas revisiones se
publica con los restaurantes cerrados (`migrations/env.py`).

`downgrade()` quita las columnas y el CHECK; un rojo que se recortó a 718 se queda ahí.

Revision ID: 0017_tiempos_sin_movimiento
Revises: 0016_fotos_por_borrar
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision = "0017_tiempos_sin_movimiento"
down_revision: str | None = "0016_fotos_por_borrar"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

TIEMPOS = (("revisar_min", "80"), ("cerrar_primero_min", "120"))
SONIDOS = (
    ("sonido_amarillo", "false"),
    ("sonido_rojo", "false"),
    ("sonido_revisar", "true"),
    ("sonido_cerrar_primero", "false"),
)

# `LEAST(estatus_rojo_min, 718)` es el rojo que queda: con 718 todavía caben revisar (719) y cerrar
# primero (720). Las expresiones de un `UPDATE` leen siempre la fila de antes.
SQL_HACER_SITIO = """
UPDATE ajuste_restaurante
SET estatus_amarillo_min = LEAST(estatus_amarillo_min, 717),
    estatus_rojo_min = LEAST(estatus_rojo_min, 718),
    revisar_min = LEAST(estatus_rojo_min, 718) + 1,
    cerrar_primero_min = GREATEST(120, LEAST(estatus_rojo_min, 718) + 2)
WHERE estatus_rojo_min >= 80
"""


def upgrade() -> None:
    for columna, de_fabrica in TIEMPOS:
        op.add_column(
            "ajuste_restaurante",
            sa.Column(columna, sa.SmallInteger(), nullable=False, server_default=de_fabrica),
        )
    for columna, de_fabrica in SONIDOS:
        op.add_column(
            "ajuste_restaurante",
            sa.Column(columna, sa.Boolean(), nullable=False, server_default=sa.text(de_fabrica)),
        )
    op.execute(SQL_HACER_SITIO)
    op.execute(
        "ALTER TABLE ajuste_restaurante ADD CONSTRAINT ck_ajuste_orden CHECK ("
        "estatus_rojo_min < revisar_min AND revisar_min < cerrar_primero_min "
        "AND cerrar_primero_min <= 720) NOT VALID"
    )
    op.execute("ALTER TABLE ajuste_restaurante VALIDATE CONSTRAINT ck_ajuste_orden")


def downgrade() -> None:
    op.execute("ALTER TABLE ajuste_restaurante DROP CONSTRAINT ck_ajuste_orden")
    for columna, _ in reversed((*TIEMPOS, *SONIDOS)):
        op.drop_column("ajuste_restaurante", columna)
