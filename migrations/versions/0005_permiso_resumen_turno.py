"""Permiso `ver_resumen_turno` en la tabla de permisos por rol (T-3.13, Spec 001 §5).

El resumen del turno es una opción del capitán (ADR-013 punto 3, 01_Alcance §2): el mesero no
lo ve (404) y el dueño puede todo. Hasta T-3.13 lo decidía la ruta (`capitan_requerido`); con
el punto único de permisos (`app/services/permisos.py`, AC-36.3) la regla vive en la tabla,
como las demás de §5.

**Sólo expansión** (05_Operacion §3). Por qué el código anterior no lo nota:

- el CHECK `ck_permiso_rol_permiso` sólo **amplía** su lista; `v0.1.0` no conoce la tabla.
  `DROP CONSTRAINT` toma `ACCESS EXCLUSIVE` sobre `permiso_rol` hasta el `COMMIT`, y toda la
  migración corre en una transacción (`env.py`): `NOT VALID` + `VALIDATE` no evita ese
  candado. Toda acción de `/op` lee `permiso_rol` y espera esos milisegundos (la tabla es
  pequeña; `lock_timeout` de 10 s, ronda de la maestra, C3);
- `fn_restaurante_siembra` siembra una fila más por rol; el código de `0004` filtra los
  permisos que no conoce (`comanda.ORDEN_PERMISOS`) y nunca publica éste;
- las filas nuevas de los restaurantes existentes las siembra esta migración.

Un restaurante creado por el código anterior **mientras** corre la migración puede quedar
sin la fila `ver_resumen_turno` (lo sembró la función vieja después del `INSERT ... SELECT`).
Falla cerrada: sin fila, `permisos.puede` niega y su capitán recibe 404 en el resumen.

`downgrade()` borra esas filas y restaura la lista y la función de `0004` (texto congelado
aquí, como toda migración).

Revision ID: 0005_permiso_resumen_turno
Revises: 0004_ciclo_de_la_mesa
Create Date: 2026-12-07
"""

from collections.abc import Sequence

from alembic import op

revision = "0005_permiso_resumen_turno"
down_revision: str | None = "0004_ciclo_de_la_mesa"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

NUEVO = ("ver_resumen_turno", False, True)

# (permiso, mesero, capitán) de `0004`, congelado.
PERMISOS_0004 = (
    ("cerrar_cuenta_comensal", True, True),
    ("cerrar_cuentas_mesa", True, True),
    ("validar_pago", True, True),
    ("mesa_limpia", True, True),
    ("reabrir", True, True),
    ("cancelar_item", True, True),
    ("pasar_cuenta", True, True),
    ("quitar_comensal", True, True),
    ("resolver_solicitud", True, True),
    ("cambiar_entrada", False, True),
    ("liberar_con_cargos", False, False),
    ("regenerar_codigo", False, False),
    ("marcar_agotado", True, True),
    ("editar_orden", True, True),
    ("cambiar_permisos_meseros", False, False),
)
PERMISOS_0005 = (*PERMISOS_0004, NUEVO)


def _valores(permisos: Sequence[tuple[str, bool, bool]], restaurante: str) -> str:
    filas = ", ".join(
        f"('{rol}', '{permiso}', {'true' if permitido else 'false'})"
        for permiso, mesero, capitan in permisos
        for rol, permitido in (("mesero", mesero), ("capitan", capitan))
    )
    return (
        "INSERT INTO permiso_rol (restaurante_id, rol, permiso, permitido) "
        f"SELECT {restaurante}, v.rol::rol_personal, v.permiso, v.permitido "
        f"FROM (VALUES {filas}) AS v (rol, permiso, permitido)"
    )


def _funcion_siembra(permisos: Sequence[tuple[str, bool, bool]]) -> str:
    return f"""
CREATE OR REPLACE FUNCTION fn_restaurante_siembra()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    INSERT INTO ajuste_restaurante (restaurante_id) VALUES (NEW.id);
    {_valores(permisos, "NEW.id")};
    RETURN NULL;
END;
$$;
"""


def _check(permisos: Sequence[tuple[str, bool, bool]], *, validar_aparte: bool) -> None:
    lista = ", ".join(f"'{p}'" for p, _, _ in permisos)
    op.execute("ALTER TABLE permiso_rol DROP CONSTRAINT ck_permiso_rol_permiso")
    op.execute(
        "ALTER TABLE permiso_rol ADD CONSTRAINT ck_permiso_rol_permiso "
        f"CHECK (permiso IN ({lista})){' NOT VALID' if validar_aparte else ''}"
    )
    if validar_aparte:
        op.execute("ALTER TABLE permiso_rol VALIDATE CONSTRAINT ck_permiso_rol_permiso")


def upgrade() -> None:
    _check(PERMISOS_0005, validar_aparte=True)
    op.execute(_funcion_siembra(PERMISOS_0005))
    op.execute(_valores((NUEVO,), "r.id").replace("FROM (VALUES", "FROM restaurante r, (VALUES"))


def downgrade() -> None:
    op.execute(f"DELETE FROM permiso_rol WHERE permiso = '{NUEVO[0]}'")
    op.execute(_funcion_siembra(PERMISOS_0004))
    _check(PERMISOS_0004, validar_aparte=False)
