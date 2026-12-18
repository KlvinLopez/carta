"""La llave de la mesa (T-4.22, Spec 004, US-42, ADR-021): el QR enseña el menú y a la mesa se
entra con una llave que enseña alguien de la sala.

- **`llave_mesa`** (tabla nueva): un QR y seis cifras que meten a **una** mesa durante unos
  minutos y para un cupo de personas (AC-42.4, AC-42.5). Nunca en claro (AC-42.11): de las cifras
  sólo su HMAC con `SECRET_KEY` y la mesa (`cifras_hash`: seis cifras no aguantan un SHA-256 a
  secas si la base se filtra, como el código del aparato de `0007`), y del secreto del QR su
  SHA-256 (`token_hash`, 256 bits). Quién la dio (`dada_por`: persona, dueño o comensal, con su
  columna; el aparato desde el que la dio la persona), la sesión a la que mete (nula si la mesa
  estaba libre: la fija la primera persona que entra), cupo, entradas por vía (cifras o QR) e
  intentos equivocados con la hora en que perdió sus cifras (AC-42.8, AC-42.23). Una vigente del
  personal por mesa y una por comensal (lectura 2 de la Spec 004): dar otra **sustituye** la
  anterior (`sustituida_en`), y los índices únicos parciales lo sostienen en la base.
- **`entrada_por_red`** (tabla nueva): por restaurante y día, cuántas personas se unieron y
  cuántas desde la red pública de alguno de sus aparatos autorizados (AC-42.25). Sólo números.
- **`aparato_personal.red_hash`**: la huella de la red desde la que se usó el aparato por última
  vez, con la sal del día de `analitica.hash_ip` (la de `evento_analitica.ip_hash`); nunca la
  dirección (lectura 10).
- **`miembro_sesion.via_entrada`** (`cifras`, `qr` o `ventana`, la de la variante cómoda) y
  **`miembro_sesion.minutos_menu`** (sólo de quien abre la mesa: los minutos que su teléfono
  dice que miró el menú, en [0, 120], AC-42.24). Van en el miembro y no en `sesion_grupal`
  para no tocar su `tr_aviso_sesion_grupal`, que vigila una lista cerrada de columnas.
- **`mesa.marcada_*`**: la marca de «No había nadie» con quién y cuándo (AC-42.20; la escribe
  T-4.23, la regresa el dueño).
- **`restaurante.variante_entrada`**: `segura` (por omisión) o `comoda` (AC-42.13, AC-42.14).

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota:

- dos tablas nuevas que el código anterior no lee ni escribe;
- las columnas nuevas son nulas, salvo `variante_entrada`, con un valor por omisión constante
  (`ADD COLUMN` sin reescribir la tabla desde PostgreSQL 11): el código anterior nombra sus
  columnas al insertar y nunca la lee;
- los CHECK y las FK nuevos sólo restringen columnas nuevas (nula siempre pasa); los de tablas
  existentes se añaden `NOT VALID` y después `VALIDATE`;
- ningún CHECK de `0003` ni tipo enumerado cambia y no nace ningún estado de sesión ni de
  miembro: el paso previo al rollback (`deploy/rollback/v0.1.0.sql`) no cambia;
- avisos: `mesa`, `restaurante` y `miembro_sesion` ya avisan por cualquier columna; la de
  `aparato_personal` sólo por `activo` (`0007`), así que `red_hash` no despierta a nadie; las dos
  tablas nuevas no las lee ninguna línea (`tests/integration/test_disparador_avisos.py`).

`downgrade()` quita todo en orden inverso; se pierden las llaves, los conteos, las marcas y la
variante (lo esperado al bajar una expansión).

Revision ID: 0012_la_llave_de_la_mesa
Revises: 0011_autores_de_la_comanda
Create Date: 2026-12-18
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0012_la_llave_de_la_mesa"
down_revision: str | None = "0011_autores_de_la_comanda"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

DADORES = ("personal", "operador", "comensal")
VIAS = ("cifras", "qr", "ventana")
VARIANTES = ("segura", "comoda")
CUPO_MAXIMO = 12  # `ajuste_restaurante.max_comensales` ≤ 12 (`ck_ajuste_max_comensales`)


# S4 de la ronda 1: la mesa de una llave no cambia, y su sesión, una vez atada (al darla con la
# mesa abierta o al abrirla la primera persona), tampoco. Sin `pg_trigger_depth()`: las FK con
# `ON DELETE CASCADE` borran la fila, no la cambian.
SQL_FN_LLAVE_INMUTABLE = """
CREATE OR REPLACE FUNCTION fn_llave_mesa_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF NEW.mesa_id IS DISTINCT FROM OLD.mesa_id THEN
        RAISE EXCEPTION 'la llave no cambia de mesa' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.sesion_id IS NOT NULL AND NEW.sesion_id IS DISTINCT FROM OLD.sesion_id THEN
        RAISE EXCEPTION 'la llave no cambia de sesión' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
"""
SQL_TR_LLAVE_INMUTABLE = (
    "CREATE TRIGGER tr_llave_mesa_inmutable BEFORE UPDATE OF mesa_id, sesion_id ON llave_mesa "
    "FOR EACH ROW EXECUTE FUNCTION fn_llave_mesa_inmutable()"
)


def _lista(valores: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


def _uuid(nombre: str, *, nullable: bool = True) -> sa.Column:
    return sa.Column(nombre, postgresql.UUID(as_uuid=True), nullable=nullable)


def _hora(nombre: str, *, nullable: bool = True) -> sa.Column:
    if nullable:
        return sa.Column(nombre, sa.DateTime(timezone=True), nullable=True)
    return sa.Column(
        nombre, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )


def _fk(columna: str, padre: str, clave: str = "restaurante_id", *, accion: str) -> sa.Constraint:
    return sa.ForeignKeyConstraint(
        [columna, clave],
        [f"{padre}.id", f"{padre}.{clave}"],
        ondelete=f"SET NULL ({columna})" if accion == "SET NULL" else accion,
        name=f"fk_llave_mesa_{columna}",
    )


# Restricciones nuevas en tablas que ya existen: `NOT VALID` y después `VALIDATE`.
EN_TABLAS_VIEJAS = {
    "restaurante": {
        "ck_restaurante_variante_entrada": f"CHECK (variante_entrada IN ({_lista(VARIANTES)}))",
    },
    "mesa": {
        "fk_mesa_marcada_por_personal_id": (
            "FOREIGN KEY (marcada_por_personal_id, restaurante_id) "
            "REFERENCES personal_restaurante(id, restaurante_id) "
            "ON DELETE SET NULL (marcada_por_personal_id)"
        ),
        "fk_mesa_marcada_por_usuario_id": (
            "FOREIGN KEY (marcada_por_usuario_id) REFERENCES usuario(id) ON DELETE SET NULL"
        ),
        "ck_mesa_marcada": (
            "CHECK (num_nonnulls(marcada_por_personal_id, marcada_por_usuario_id) <= 1 "
            "AND (marcada_en IS NOT NULL "
            "OR num_nonnulls(marcada_por_personal_id, marcada_por_usuario_id) = 0))"
        ),
    },
    "miembro_sesion": {
        "ck_miembro_sesion_via_entrada": (
            f"CHECK (via_entrada IS NULL OR via_entrada IN ({_lista(VIAS)}))"
        ),
        "ck_miembro_sesion_minutos_menu": (
            "CHECK (minutos_menu IS NULL OR minutos_menu BETWEEN 0 AND 120)"
        ),
    },
    "aparato_personal": {
        "ck_aparato_red_hash": "CHECK (red_hash IS NULL OR red_hash ~ '^[0-9a-f]{64}$')",
    },
}
INDICES_TABLAS_VIEJAS = {
    "idx_mesa_marcada_por_personal": ("mesa", "marcada_por_personal_id"),
    "idx_mesa_marcada_por_usuario": ("mesa", "marcada_por_usuario_id"),
}
INDICES_LLAVE = {
    "idx_llave_mesa_restaurante": "restaurante_id",
    "idx_llave_mesa_mesa": "mesa_id",
    "idx_llave_mesa_sesion": "sesion_id",
    "idx_llave_mesa_personal": "personal_id",
    "idx_llave_mesa_usuario": "usuario_id",
    "idx_llave_mesa_miembro": "miembro_id",
    "idx_llave_mesa_aparato": "aparato_id",
}


def upgrade() -> None:
    op.add_column(
        "restaurante",
        sa.Column("variante_entrada", sa.String(10), nullable=False, server_default="segura"),
    )
    op.add_column("mesa", _hora("marcada_en"))
    op.add_column("mesa", _uuid("marcada_por_personal_id"))
    op.add_column("mesa", _uuid("marcada_por_usuario_id"))
    op.add_column("miembro_sesion", sa.Column("via_entrada", sa.String(10), nullable=True))
    op.add_column("miembro_sesion", sa.Column("minutos_menu", sa.SmallInteger(), nullable=True))
    op.add_column("aparato_personal", sa.Column("red_hash", sa.String(64), nullable=True))
    for tabla, restricciones in EN_TABLAS_VIEJAS.items():
        for nombre, definicion in restricciones.items():
            op.execute(f"ALTER TABLE {tabla} ADD CONSTRAINT {nombre} {definicion} NOT VALID")
            op.execute(f"ALTER TABLE {tabla} VALIDATE CONSTRAINT {nombre}")
    for nombre, (tabla, columna) in INDICES_TABLAS_VIEJAS.items():
        op.create_index(nombre, tabla, [columna])

    # S4: la sesión de una llave es de **su** mesa (`fk_llave_mesa_sesion_id_mesa_id`).
    op.create_unique_constraint("uq_sesion_grupal_id_mesa_id", "sesion_grupal", ["id", "mesa_id"])
    op.create_table(
        "llave_mesa",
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
                "restaurante.id", ondelete="CASCADE", name="fk_llave_mesa_restaurante_id"
            ),
            nullable=False,
        ),
        _uuid("mesa_id", nullable=False),
        _uuid("sesion_id"),
        sa.Column("dada_por", sa.String(10), nullable=False),
        _uuid("personal_id"),
        sa.Column(
            "usuario_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("usuario.id", ondelete="SET NULL", name="fk_llave_mesa_usuario_id"),
            nullable=True,
        ),
        _uuid("miembro_id"),
        _uuid("aparato_id"),
        sa.Column("cupo", sa.SmallInteger(), nullable=False),
        sa.Column("entradas_cifras", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("entradas_qr", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("intentos", sa.SmallInteger(), nullable=False, server_default="0"),
        _hora("cifras_apagadas_en"),
        sa.Column("cifras_hash", sa.String(64), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        _hora("creada_en", nullable=False),
        _hora("vence_en", nullable=False),
        _hora("sustituida_en"),
        sa.PrimaryKeyConstraint("id", name="pk_llave_mesa"),
        sa.UniqueConstraint("token_hash", name="uq_llave_mesa_token_hash"),
        _fk("mesa_id", "mesa", accion="CASCADE"),
        _fk("sesion_id", "sesion_grupal", accion="CASCADE"),
        sa.ForeignKeyConstraint(
            ["sesion_id", "mesa_id"],
            ["sesion_grupal.id", "sesion_grupal.mesa_id"],
            ondelete="CASCADE",
            name="fk_llave_mesa_sesion_id_mesa_id",
        ),
        _fk("personal_id", "personal_restaurante", accion="SET NULL"),
        _fk("aparato_id", "aparato_personal", accion="SET NULL"),
        _fk("miembro_id", "miembro_sesion", "sesion_id", accion="SET NULL"),
        sa.CheckConstraint(f"dada_por IN ({_lista(DADORES)})", name="ck_llave_mesa_dada_por"),
        sa.CheckConstraint(
            "num_nonnulls(personal_id, usuario_id, miembro_id) <= 1 "
            "AND (personal_id IS NULL OR dada_por = 'personal') "
            "AND (aparato_id IS NULL OR dada_por = 'personal') "
            "AND (usuario_id IS NULL OR dada_por = 'operador') "
            "AND (miembro_id IS NULL OR dada_por = 'comensal') "
            "AND (dada_por <> 'comensal' OR sesion_id IS NOT NULL)",
            name="ck_llave_mesa_dador",
        ),
        sa.CheckConstraint(
            f"cupo BETWEEN 1 AND {CUPO_MAXIMO} AND entradas_cifras >= 0 AND entradas_qr >= 0 "
            "AND entradas_cifras + entradas_qr <= cupo",
            name="ck_llave_mesa_cupo",
        ),
        sa.CheckConstraint("intentos >= 0", name="ck_llave_mesa_intentos"),
        sa.CheckConstraint(
            "cifras_hash ~ '^[0-9a-f]{64}$' AND token_hash ~ '^[0-9a-f]{64}$'",
            name="ck_llave_mesa_hashes",
        ),
        sa.CheckConstraint(
            "vence_en > creada_en AND (sustituida_en IS NULL OR sustituida_en >= creada_en) "
            "AND (cifras_apagadas_en IS NULL OR cifras_apagadas_en >= creada_en)",
            name="ck_llave_mesa_horas",
        ),
    )
    for nombre, columna in INDICES_LLAVE.items():
        op.create_index(nombre, "llave_mesa", [columna])
    # Lectura 2 de la Spec 004: una vigente del personal (persona o dueño) por mesa y una por
    # comensal. Dar otra marca la anterior `sustituida_en` antes de insertar.
    op.create_index(
        "uq_llave_mesa_del_personal",
        "llave_mesa",
        ["mesa_id"],
        unique=True,
        postgresql_where=sa.text("sustituida_en IS NULL AND dada_por <> 'comensal'"),
    )
    op.create_index(
        "uq_llave_mesa_del_comensal",
        "llave_mesa",
        ["miembro_id"],
        unique=True,
        postgresql_where=sa.text("sustituida_en IS NULL AND dada_por = 'comensal'"),
    )
    op.execute(
        "CREATE TRIGGER tr_llave_mesa_restaurante_inmutable BEFORE UPDATE OF restaurante_id "
        "ON llave_mesa FOR EACH ROW EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    )
    op.execute(SQL_FN_LLAVE_INMUTABLE)
    op.execute(SQL_TR_LLAVE_INMUTABLE)

    op.create_table(
        "entrada_por_red",
        sa.Column(
            "restaurante_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey(
                "restaurante.id", ondelete="CASCADE", name="fk_entrada_por_red_restaurante_id"
            ),
            nullable=False,
        ),
        sa.Column("dia", sa.Date(), nullable=False),
        sa.Column("unidos", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("desde_el_local", sa.Integer(), nullable=False, server_default="0"),
        sa.PrimaryKeyConstraint("restaurante_id", "dia", name="pk_entrada_por_red"),
        sa.CheckConstraint(
            "desde_el_local >= 0 AND unidos >= desde_el_local", name="ck_entrada_por_red_conteo"
        ),
    )


def downgrade() -> None:
    op.drop_table("entrada_por_red")
    op.execute("DROP TRIGGER tr_llave_mesa_inmutable ON llave_mesa")
    op.execute("DROP FUNCTION fn_llave_mesa_inmutable()")
    op.execute("DROP TRIGGER tr_llave_mesa_restaurante_inmutable ON llave_mesa")
    op.drop_table("llave_mesa")
    op.drop_constraint("uq_sesion_grupal_id_mesa_id", "sesion_grupal", type_="unique")
    for nombre, (tabla, _) in INDICES_TABLAS_VIEJAS.items():
        op.drop_index(nombre, table_name=tabla)
    for tabla, restricciones in reversed(EN_TABLAS_VIEJAS.items()):
        for nombre in reversed(list(restricciones)):
            op.execute(f"ALTER TABLE {tabla} DROP CONSTRAINT {nombre}")
    op.drop_column("aparato_personal", "red_hash")
    op.drop_column("miembro_sesion", "minutos_menu")
    op.drop_column("miembro_sesion", "via_entrada")
    op.drop_column("mesa", "marcada_por_usuario_id")
    op.drop_column("mesa", "marcada_por_personal_id")
    op.drop_column("mesa", "marcada_en")
    op.drop_column("restaurante", "variante_entrada")
