"""`sesion_grupal.ultima_accion_en`: la hora de la última acción de la mesa (T-3.12, US-30).

El estatus de la mesa (verde, amarillo, rojo; AC-30.6), el recordatorio (AC-30.7) y las 2 h en
rojo (AC-30.9) se cuentan desde la **última acción** de comensales o personal. No puede ser
`ultima_actividad_en`: la mueve también `entrar` al reanudar (cada vez que un teléfono vuelve a
abrir la app), y por eso `tr_aviso_sesion_grupal` no la vigila (ronda de T-3.0, B8). Una mesa
cuyo estatus cambia sin aviso no la ve cambiar el personal (la app de T-3.6 sólo relee con un
`cambio`).

- **Columna** `ultima_accion_en`, `NOT NULL DEFAULT now()`, con la de hoy copiada de
  `ultima_actividad_en` en **todas** las filas (ronda de la maestra, C4): limitarla a las vivas
  dejaría en las cerradas la hora de la migración, un dato falso que nunca se borra (regla 9).
  Costo: un `UPDATE` de una columna sin índice (actualización HOT), bajo el `lock_timeout` de
  10 s y el `statement_timeout` de 5 min de `migrations/env.py`, que hacen fallar el comando
  previo en vez de bloquear. [Supuesto: pocas filas, producción sin piloto todavía; dato por
  conseguir: `SELECT count(*) FROM sesion_grupal` en producción antes de aprobar el despliegue,
  lo corre Calvin.]
- Una escritura que fija `ultima_accion_en` a mano gana; si no, la copia nunca la hace
  retroceder (`GREATEST`).
- **`tr_sesion_grupal_ultima_accion`** (`BEFORE INSERT OR UPDATE OF ultima_actividad_en`): toda
  escritura que mueve `ultima_actividad_en` mueve también `ultima_accion_en`, salvo que la
  sentencia ya la fije o que la transacción declare `carta.sin_accion = 'si'`
  (`set_config(..., true)`, sólo de esa transacción): lo hace sólo `entrar` al reanudar. Así
  cada acción que ya existe (pedir, confirmar, llamar, cerrar, validar…) y cada una que llegue
  (T-3.11, T-3.23) cuenta sin tocar su código.
- **`tr_aviso_sesion_grupal_accion`** (`AFTER UPDATE … WHEN` la hora cambió): avisa. `UPDATE OF`
  no ve lo que cambia un trigger `BEFORE`; un `WHEN` sí ve la fila final.

**El código viejo no lo nota** (sólo expansión): `v0.1.0` y `v0.2.x` no leen la columna; al
crear una sesión la llena el trigger y al mover `ultima_actividad_en` también (sin el ajuste de
reanudar, la de `v0.1.0` cuenta cada escaneo: sólo afecta al estatus, que esa versión no
muestra).

Revision ID: 0006_ultima_accion
Revises: 0005_permiso_resumen_turno
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision = "0006_ultima_accion"
down_revision: str | None = "0005_permiso_resumen_turno"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

SQL_FN_ULTIMA_ACCION = """
CREATE OR REPLACE FUNCTION fn_sesion_ultima_accion()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.ultima_accion_en := NEW.ultima_actividad_en;
    ELSIF NEW.ultima_accion_en IS NOT DISTINCT FROM OLD.ultima_accion_en
        AND NEW.ultima_actividad_en IS DISTINCT FROM OLD.ultima_actividad_en
        AND COALESCE(current_setting('carta.sin_accion', true), '') <> 'si'
    THEN
        -- Nunca hacia atrás: `entrar` toma su hora antes de esperar el candado y otro worker
        -- puede llevar la suya un poco atrasada (ronda de la maestra, B1).
        NEW.ultima_accion_en := GREATEST(OLD.ultima_accion_en, NEW.ultima_actividad_en);
    END IF;
    RETURN NEW;
END;
$$;
"""


def upgrade() -> None:
    op.add_column(
        "sesion_grupal",
        sa.Column(
            "ultima_accion_en",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    # Antes de los triggers: la copia no avisa a nadie ni pasa por la regla de reanudar.
    op.execute("UPDATE sesion_grupal SET ultima_accion_en = ultima_actividad_en")
    op.execute(SQL_FN_ULTIMA_ACCION)
    op.execute(
        "CREATE TRIGGER tr_sesion_grupal_ultima_accion "
        "BEFORE INSERT OR UPDATE OF ultima_actividad_en ON sesion_grupal "
        "FOR EACH ROW EXECUTE FUNCTION fn_sesion_ultima_accion()"
    )
    op.execute(
        "CREATE TRIGGER tr_aviso_sesion_grupal_accion AFTER UPDATE ON sesion_grupal "
        "FOR EACH ROW WHEN (OLD.ultima_accion_en IS DISTINCT FROM NEW.ultima_accion_en) "
        "EXECUTE FUNCTION fn_avisar_cambio()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS tr_aviso_sesion_grupal_accion ON sesion_grupal")
    op.execute("DROP TRIGGER IF EXISTS tr_sesion_grupal_ultima_accion ON sesion_grupal")
    op.execute("DROP FUNCTION IF EXISTS fn_sesion_ultima_accion()")
    op.drop_column("sesion_grupal", "ultima_accion_en")
