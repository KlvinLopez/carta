"""T-4.94: los plazos que la aplicación le pide a la base no alcanzan a las migraciones.

Un índice de una tabla grande tarda lo que tarde: con los 10 s de la aplicación, el despliegue moriría.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import asyncpg
from alembic.config import Config
from alembic.script import ScriptDirectory

from app.db.conexion import PLAZOS
from tests.bd_pruebas import RAIZ, base_desechable
from tests.conftest import URL_PRUEBAS

# Se anota desde dentro de la última revisión, con lo que `migrations/env.py` haya puesto para todas.
ANOTAR = '''"""Anota con qué plazos corre una revisión (sólo en esta prueba)."""

from alembic import op

revision = "9999_anotar"
down_revision = "{cabeza}"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "CREATE TABLE plazos_vistos AS SELECT name, setting::int AS ms FROM pg_settings"
        " WHERE name IN ('statement_timeout', 'idle_session_timeout',"
        " 'idle_in_transaction_session_timeout')"
    )


def downgrade() -> None: ...
'''


async def test_una_migracion_no_lleva_los_plazos_de_la_aplicacion(tmp_path: Path) -> None:
    shutil.copy(RAIZ / "alembic.ini", tmp_path)
    shutil.copytree(RAIZ / "migrations", tmp_path / "migrations")
    cabeza = ScriptDirectory.from_config(Config(str(RAIZ / "alembic.ini"))).get_current_head()
    revision = tmp_path / "migrations" / "versions" / "9999_anotar.py"
    revision.write_text(ANOTAR.format(cabeza=cabeza), encoding="utf-8")

    async with base_desechable(URL_PRUEBAS, "plazos_mig") as url:
        entorno = {**os.environ, "DATABASE_URL": url, "PYTHONPATH": str(RAIZ)}
        orden = [sys.executable, "-m", "alembic", "upgrade", "head"]
        corrida = subprocess.run(orden, cwd=tmp_path, env=entorno, capture_output=True, text=True)
        assert corrida.returncode == 0, corrida.stderr[-2000:]
        conexion = await asyncpg.connect(url.replace("+asyncpg", ""), timeout=10)
        try:
            vistos = dict(await conexion.fetch("SELECT name, ms FROM plazos_vistos"))
        finally:
            await conexion.close()

    puestos = PLAZOS.ajustes_del_servidor()
    assert vistos["statement_timeout"] == 5 * 60_000 > int(puestos["statement_timeout"])
    # Sin plazo para la migración que calla entre dos sentencias, ni para la conexión quieta.
    assert vistos["idle_in_transaction_session_timeout"] == vistos["idle_session_timeout"] == 0
