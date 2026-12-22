"""La analítica en dos tablas (T-4.28, ADR-022, AC-24.1 y AC-24.2): la visita, el conteo por
platillo y día, y los lotes recientes; sin huella de IP.

- **`visita_analitica`** (tabla nueva): una fila por miembro de la mesa y día del restaurante
  (su `zona_horaria`), con cuántas veces abrió el menú, abrió un platillo, buscó y filtró, y la
  familia de su navegador (`FAMILIAS_NAVEGADOR`, ADR-022 punto 2). Sólo el miembro: el
  restaurante y la sesión salen de `miembro_sesion` (su `sesion_id` no cambia, INV-8), así que
  ninguna columna puede contradecirlos (INV-10). Los contadores son `smallint` y la suma satura
  en el servicio; el índice por día es el de la purga de 24 meses.
- **`conteo_platillo_dia`** (tabla nueva): cuántas veces se abrió cada platillo cada día. La FK
  compuesta `(platillo_id, restaurante_id) → platillo(id, restaurante_id)` lo ata a su
  restaurante (INV-10); su índice es la llave primaria `(platillo_id, dia)`.
- **`lote_analitica`** (tabla nueva): los lotes de `POST /p/eventos` de las últimas 24 h, por
  miembro (`lote_id` vale sólo dentro de su miembro), para no contar dos veces un reintento.
- **Sin huella de IP en `evento_analitica`** (B8): `ALTER COLUMN ip_hash TYPE … USING NULL`
  reescribe la tabla entera (archivo nuevo: las versiones viejas de cada fila no se quedan en
  el disco, como dejaría un `UPDATE`) y `tr_evento_analitica_sin_ip` la vacía en cada escritura,
  también la del código anterior que sigue corriendo durante el despliegue o tras un Rollback
  (que la escribía en cada evento).

**Orden de `upgrade()`** (ronda 1 de revisión, I1): primero lo que barre `evento_analitica`,
después las tablas nuevas. La reescritura toma `ACCESS EXCLUSIVE` sobre `evento_analitica`
(nadie la lee; el código anterior que inserta espera su `lock_timeout` de 1 s y descarta en
silencio) y el disparador va justo detrás, en la misma transacción: no queda hueco por donde
entre una huella. Va **antes** del disparador porque su `WHEN` usa la columna (PostgreSQL no deja
cambiar el tipo de una columna de un disparador). Las FK de las tablas nuevas toman
`SHARE ROW EXCLUSIVE` sobre `miembro_sesion` y `platillo` hasta el `commit`: van al final para
que unirse a una mesa o editar el menú no esperen a la reescritura.

Ninguna tabla nueva avisa (`fn_avisar_cambio`): ninguna línea las lee (excepciones de
`tests/integration/test_disparador_avisos.py`).

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota:

- tres tablas nuevas que el código anterior no lee ni escribe;
- `evento_analitica` conserva sus columnas y sus restricciones: el código anterior sigue
  insertando como siempre y sólo pierde la huella (el disparador la deja en `NULL`, que la
  columna ya admitía); nadie la lee en la aplicación;
- ningún CHECK de `0003` ni tipo enumerado cambia y no nace ningún estado de sesión ni de
  miembro: el paso previo al rollback (`deploy/rollback/v0.1.0.sql`) no cambia.

`downgrade()` quita todo en orden inverso; se pierden la visita, el conteo y los lotes (lo
esperado al bajar una expansión). La huella vaciada no vuelve.

Revision ID: 0014_analitica_en_dos_tablas
Revises: 0013_dudas_de_la_mesa
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0014_analitica_en_dos_tablas"
down_revision: str | None = "0013_dudas_de_la_mesa"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# Copia fija de `models.FAMILIAS_NAVEGADOR` al escribir la migración: una migración no importa
# la aplicación (cambiaría al cambiar el modelo). `test_modelos.py` compara el CHECK con el modelo.
FAMILIAS = (
    "bot",
    "samsung",
    "ios-safari",
    "ios-chrome",
    "ios-firefox",
    "ios-otro",
    "android-chrome",
    "android-firefox",
    "android-edge",
    "android-otro",
    "edge",
    "firefox",
    "chrome",
    "safari",
    "otro",
)

SQL_FN_SIN_IP = """
CREATE OR REPLACE FUNCTION fn_evento_analitica_sin_ip()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    -- ADR-022 punto 4 (B8): ninguna huella de IP en la analítica, la escriba quien la escriba.
    NEW.ip_hash := NULL;
    RETURN NEW;
END;
$$;
"""


def _uuid(nombre: str, **kwargs: object) -> sa.Column:
    return sa.Column(nombre, postgresql.UUID(as_uuid=True), nullable=False, **kwargs)


def _contador(nombre: str) -> sa.Column:
    return sa.Column(nombre, sa.SmallInteger(), nullable=False)


def upgrade() -> None:
    # 1. Vaciar la huella reescribiendo la tabla (mismo tipo; `USING NULL` obliga a reescribir).
    op.execute(
        "ALTER TABLE evento_analitica ALTER COLUMN ip_hash TYPE VARCHAR(64) USING NULL::varchar"
    )
    # 2. El disparador, en la misma transacción: lo que escriba después el código anterior
    #    llega sin huella.
    op.execute(SQL_FN_SIN_IP)
    op.execute(
        "CREATE TRIGGER tr_evento_analitica_sin_ip "
        "BEFORE INSERT OR UPDATE OF ip_hash ON evento_analitica "
        "FOR EACH ROW WHEN (NEW.ip_hash IS NOT NULL) "
        "EXECUTE FUNCTION fn_evento_analitica_sin_ip()"
    )

    # 3. Las tablas nuevas, al final: sus FK bloquean `miembro_sesion` y `platillo` hasta el
    #    `commit`.
    lista = ", ".join(f"'{familia}'" for familia in FAMILIAS)
    op.create_table(
        "visita_analitica",
        _uuid("miembro_id"),
        sa.Column("dia", sa.Date(), nullable=False),
        _contador("veces_menu"),
        _contador("veces_platillo"),
        _contador("veces_busqueda"),
        _contador("veces_filtro"),
        sa.Column("familia_navegador", sa.String(20), nullable=True),
        sa.PrimaryKeyConstraint("miembro_id", "dia", name="pk_visita_analitica"),
        sa.ForeignKeyConstraint(
            ["miembro_id"],
            ["miembro_sesion.id"],
            ondelete="CASCADE",
            name="fk_visita_analitica_miembro_id",
        ),
        sa.CheckConstraint(
            "veces_menu >= 0 AND veces_platillo >= 0 AND veces_busqueda >= 0 AND veces_filtro >= 0",
            name="ck_visita_analitica_veces",
        ),
        sa.CheckConstraint(
            "veces_menu > 0 OR veces_platillo > 0 OR veces_busqueda > 0 OR veces_filtro > 0",
            name="ck_visita_analitica_algo",
        ),
        sa.CheckConstraint(
            f"familia_navegador IS NULL OR familia_navegador IN ({lista})",
            name="ck_visita_analitica_familia",
        ),
    )
    op.create_index("idx_visita_analitica_dia", "visita_analitica", ["dia"])

    op.create_table(
        "conteo_platillo_dia",
        _uuid("platillo_id"),
        sa.Column("dia", sa.Date(), nullable=False),
        _uuid("restaurante_id"),
        sa.Column("vistas", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("platillo_id", "dia", name="pk_conteo_platillo_dia"),
        sa.ForeignKeyConstraint(
            ["platillo_id", "restaurante_id"],
            ["platillo.id", "platillo.restaurante_id"],
            ondelete="CASCADE",
            name="fk_conteo_platillo_dia_platillo_id",
        ),
        sa.CheckConstraint("vistas > 0", name="ck_conteo_platillo_dia_vistas"),
    )
    op.create_index("idx_conteo_platillo_dia_dia", "conteo_platillo_dia", ["dia"])

    op.create_table(
        "lote_analitica",
        _uuid("miembro_id"),
        _uuid("lote_id"),
        sa.Column(
            "recibido_en", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.PrimaryKeyConstraint("miembro_id", "lote_id", name="pk_lote_analitica"),
        sa.ForeignKeyConstraint(
            ["miembro_id"],
            ["miembro_sesion.id"],
            ondelete="CASCADE",
            name="fk_lote_analitica_miembro_id",
        ),
    )
    op.create_index("idx_lote_analitica_recibido", "lote_analitica", ["recibido_en"])


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS tr_evento_analitica_sin_ip ON evento_analitica")
    op.execute("DROP FUNCTION IF EXISTS fn_evento_analitica_sin_ip()")
    op.drop_index("idx_lote_analitica_recibido", table_name="lote_analitica")
    op.drop_table("lote_analitica")
    op.drop_index("idx_conteo_platillo_dia_dia", table_name="conteo_platillo_dia")
    op.drop_table("conteo_platillo_dia")
    op.drop_index("idx_visita_analitica_dia", table_name="visita_analitica")
    op.drop_table("visita_analitica")
