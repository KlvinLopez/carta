"""Motivo `muchas_entradas` en las solicitudes de entrada (T-4.13, AC-33.9).

Pasado el tope de personas nuevas por red y mesa (`app/services/tope_entradas.py`), la
siguiente persona deja una solicitud con este motivo en vez de entrar directo. El tope se
cuenta en la memoria de cada worker: nada de esta migración guarda la IP ni su hash (regla
dura 10).

**Sólo expansión** (T-3.0). Por qué el código anterior no lo nota:

- `ck_solicitud_motivo` sólo **amplía** su lista; el código anterior nunca escribe el motivo
  nuevo. `DROP CONSTRAINT` toma `ACCESS EXCLUSIVE` sobre `solicitud_entrada` hasta el
  `COMMIT` (la migración corre en una transacción, `env.py`, así que `NOT VALID` + `VALIDATE`
  no lo evita); la tabla es pequeña (se purga 24 h después de vencer, 03 §7) y `lock_timeout`
  es de 10 s;
- `v0.1.0` no conoce la tabla (nace en `0004`): el paso previo al rollback
  (`deploy/rollback/v0.1.0.sql`) no cambia. **Pero** una versión entre `0004` y ésta que lea
  una fila con el motivo nuevo la rechaza al validar la respuesta (`MotivoSolicitud` es una
  lista cerrada): tras un rollback así, esas solicitudes (10 min de vida) dan 500 en
  `GET /p/solicitud` y en la lista del personal hasta que vencen. Hoy producción está en
  `v0.1.0`; se anota en el PR.

`downgrade()` pasa las filas con el motivo nuevo a `entrada_cerrada` (la única razón que el
personal ya resuelve igual: aprobar o rechazar) y restaura la lista de `0004`.

Revision ID: 0009_solicitud_por_tope
Revises: 0008_aviso_operador
Create Date: 2026-12-17
"""

from collections.abc import Sequence

from alembic import op

revision = "0009_solicitud_por_tope"
down_revision: str | None = "0008_aviso_operador"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

MOTIVOS_0004 = ("entrada_cerrada", "rojo", "fuera_de_horario")
MOTIVOS_0009 = (*MOTIVOS_0004, "muchas_entradas")


def _check(motivos: Sequence[str]) -> None:
    lista = ", ".join(f"'{m}'" for m in motivos)
    op.execute("ALTER TABLE solicitud_entrada DROP CONSTRAINT ck_solicitud_motivo")
    op.execute(
        "ALTER TABLE solicitud_entrada ADD CONSTRAINT ck_solicitud_motivo "
        f"CHECK (motivo IN ({lista}))"
    )


def upgrade() -> None:
    _check(MOTIVOS_0009)


def downgrade() -> None:
    op.execute(
        "UPDATE solicitud_entrada SET motivo = 'entrada_cerrada' WHERE motivo = 'muchas_entradas'"
    )
    _check(MOTIVOS_0004)
