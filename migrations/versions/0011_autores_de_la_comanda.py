"""Quién atendió y quién sirvió cada comanda (T-4.19, AC-13.3 y AC-13.6; tarjeta B4).

Hasta aquí `comanda` sólo guardaba `atendida_por_personal_id`: quedaba vacío cuando atendía el
dueño desde los pedidos en vivo y nadie guardaba quién sirvió. Se suman, con el patrón de las
demás columnas de autor (`miembro_sesion.pago_validado_por_*`, `item_orden.cancelado_por_*`):

- `atendida_por_usuario_id`, `servida_por_personal_id` y `servida_por_usuario_id`, nulas;
- la del personal con FK compuesta por restaurante (INV-10, como `atendida_por_personal_id`,
  `ON DELETE SET NULL (servida_por_personal_id)`);
- las del usuario con FK simple a `usuario` y, al escribirse, la comprobación de que es operador
  activo del restaurante de la sesión (`fn_autores_de_la_sesion` de `0004`, que lee
  `sesion_id` de la fila: `tr_comanda_autores`);
- un CHECK `num_nonnulls(…) <= 1` por acción y un índice en cada FK.

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota:

- las tres columnas son nuevas y **nulas**: ninguna fila cambia, `ADD COLUMN` sin valor por
  defecto no reescribe la tabla y el código anterior (también `v0.1.0`) nombra sus columnas, no
  las lee ni las escribe;
- las FK y los CHECK sólo restringen las columnas nuevas (nula siempre pasa); se añaden
  `NOT VALID` y después `VALIDATE`. Los dos pasos corren en la transacción de la migración,
  así que el candado del `ADD CONSTRAINT` dura hasta el final: con las tablas del piloto es
  breve y `lock_timeout` (`migrations/env.py`) lo acota;
- `tr_comanda_autores` sólo se dispara al escribir las columnas nuevas (`UPDATE OF`) y al
  insertar, donde llegan nulas;
- ningún CHECK de `0003` ni tipo enumerado cambia: el paso previo al rollback
  (`deploy/rollback/v0.1.0.sql`) no cambia.

`downgrade()` quita el disparador, los índices, los CHECK, las FK y las columnas, en ese orden:
se pierden los autores escritos desde `0011` (lo esperado al bajar una expansión). Las comandas
anteriores a `0011` quedan sin autor de «sirvió» y, si las atendió el dueño, sin el de «atendió».

Revision ID: 0011_autores_de_la_comanda
Revises: 0010_solicitud_cierre
Create Date: 2026-12-18
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0011_autores_de_la_comanda"
down_revision: str | None = "0010_solicitud_cierre"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

COLUMNAS = ("atendida_por_usuario_id", "servida_por_personal_id", "servida_por_usuario_id")

# nombre → definición (todas `NOT VALID` y después `VALIDATE`)
FK = {
    "fk_comanda_atendida_por_usuario_id": (
        "FOREIGN KEY (atendida_por_usuario_id) REFERENCES usuario(id) ON DELETE SET NULL"
    ),
    "fk_comanda_servida_por_personal_id": (
        "FOREIGN KEY (servida_por_personal_id, restaurante_id) "
        "REFERENCES personal_restaurante(id, restaurante_id) "
        "ON DELETE SET NULL (servida_por_personal_id)"
    ),
    "fk_comanda_servida_por_usuario_id": (
        "FOREIGN KEY (servida_por_usuario_id) REFERENCES usuario(id) ON DELETE SET NULL"
    ),
}
CHECKS = {
    "ck_comanda_atendida_un_autor": (
        "num_nonnulls(atendida_por_personal_id, atendida_por_usuario_id) <= 1"
    ),
    "ck_comanda_servida_un_autor": (
        "num_nonnulls(servida_por_personal_id, servida_por_usuario_id) <= 1"
    ),
}
INDICES = {
    "idx_comanda_atendida_por_usuario": "atendida_por_usuario_id",
    "idx_comanda_servida_por_personal": "servida_por_personal_id",
    "idx_comanda_servida_por_usuario": "servida_por_usuario_id",
}
SQL_TR_AUTORES = (
    "CREATE TRIGGER tr_comanda_autores BEFORE INSERT OR UPDATE OF atendida_por_usuario_id, "
    "servida_por_usuario_id ON comanda FOR EACH ROW EXECUTE FUNCTION "
    "fn_autores_de_la_sesion('atendida_por_usuario_id', 'servida_por_usuario_id')"
)


def upgrade() -> None:
    for columna in COLUMNAS:
        op.add_column("comanda", sa.Column(columna, UUID(as_uuid=True), nullable=True))
    for nombre, definicion in {**FK, **CHECKS}.items():
        tipo = "CHECK (" + definicion + ")" if nombre.startswith("ck_") else definicion
        op.execute(f"ALTER TABLE comanda ADD CONSTRAINT {nombre} {tipo} NOT VALID")
        op.execute(f"ALTER TABLE comanda VALIDATE CONSTRAINT {nombre}")
    for nombre, columna in INDICES.items():
        op.create_index(nombre, "comanda", [columna])
    op.execute(SQL_TR_AUTORES)


def downgrade() -> None:
    op.execute("DROP TRIGGER tr_comanda_autores ON comanda")
    for nombre in INDICES:
        op.drop_index(nombre, table_name="comanda")
    for nombre in reversed([*FK, *CHECKS]):
        op.execute(f"ALTER TABLE comanda DROP CONSTRAINT {nombre}")
    for columna in reversed(COLUMNAS):
        op.drop_column("comanda", columna)
