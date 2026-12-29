"""Comando previo al despliegue (T-0.7): migra la base, salvo que vaya por delante del código.

    uv run python scripts/predespliegue.py

Es el *Pre-deploy Command* del servicio `api` en Railway y el `command` del servicio
`migracion` de `deploy/vps/docker-compose.yml`.

- Base sin esquema, o en una revisión que `migrations/` conoce → `alembic upgrade head`.
- Base en una revisión que `migrations/` **no** conoce → la base va por delante del código:
  es un rollback por etiqueta a una versión anterior a una migración nueva. Las migraciones
  son compatibles hacia atrás (expandir → usar → contraer, 05_Operacion §3), así que el código
  viejo funciona con el esquema nuevo: se avisa en el registro y se sale con 0 sin migrar.
  `alembic upgrade head` a secas fallaría ahí («Can't locate revision») y Railway no
  desplegaría la versión anterior.
- `ENTORNO` distinto de `staging`, `produccion` y `pruebas` (desarrollo, o la variable perdida), o
  `pruebas` con una base que no lleva `test` en el nombre → sale con 2 sin conectarse (T-4.10).
- Cualquier otro error (base inalcanzable, migración que falla) → código ≠ 0: no se despliega.

La URL sale de `settings.DATABASE_URL`, como en `migrations/env.py`.
"""

from __future__ import annotations

import asyncio
import logging
import re
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:  # `python scripts/predespliegue.py` no pone la raíz en el path
    sys.path.insert(0, str(RAIZ))

from app.core.config import settings  # noqa: E402
from app.core.registro import configurar_registro  # noqa: E402

registro = logging.getLogger("carta.predespliegue")

CONEXION_TIMEOUT_SEGUNDOS = 10
# [supuesto] Mirar en qué revisión está la base, entero (T-4.94): son dos lecturas de una fila. Una base que
# acepta la conexión y no contesta dejaba el despliegue esperando hasta que alguien lo parara.
PLAZO_DE_LA_MIRADA_SEGUNDOS = 30


def configuracion_alembic() -> Config:
    config = Config(str(RAIZ / "alembic.ini"))
    config.set_main_option("script_location", str(RAIZ / "migrations"))
    return config


async def revisiones_en_la_base(url: str) -> set[str]:
    """Revisiones de `alembic_version`; vacío si la tabla no existe (base sin esquema)."""
    motor = create_async_engine(
        url, poolclass=NullPool, connect_args={"timeout": CONEXION_TIMEOUT_SEGUNDOS}
    )
    try:
        async with asyncio.timeout(PLAZO_DE_LA_MIRADA_SEGUNDOS), motor.connect() as conexion:
            existe = await conexion.scalar(text("SELECT to_regclass('alembic_version')"))
            if existe is None:
                return set()
            filas = await conexion.execute(text("SELECT version_num FROM alembic_version"))
            return {str(fila[0]) for fila in filas}
    finally:
        await motor.dispose()


ENTORNOS_PERMITIDOS = ("staging", "produccion", "pruebas")
# `pruebas` sólo contra una base de pruebas: la CI y `tests/integration/test_predespliegue.py` lo
# corren contra una desechable (`carta_test`, `carta_test_<sufijo>_<pid>`). Es la misma regla de
# `tests/bd_pruebas.py` (`test` como segmento del nombre); una prueba ata las dos. Un servicio de
# Railway con `ENTORNO=pruebas` y una base de verdad sale con 2 sin conectarse.
PATRON_NOMBRE_DE_PRUEBAS = re.compile(r"(^|_)test(_|$)")


def _por_que_no_corre() -> str | None:
    """`None` si el entorno y la base permiten migrar; si no, la razón (sin la URL: lleva la clave)."""
    if settings.ENTORNO not in ENTORNOS_PERMITIDOS:
        return "el comando previo sólo corre con ENTORNO=staging, produccion o pruebas"
    if settings.ENTORNO == "pruebas":
        base = make_url(settings.DATABASE_URL).database or ""
        if not PATRON_NOMBRE_DE_PRUEBAS.search(base):
            return "con ENTORNO=pruebas la base debe llevar `test` en el nombre (p. ej. carta_test)"
    return None


def main() -> int:
    configurar_registro()
    # Antes de tocar la base: en desarrollo este comando migraría la base equivocada, y con
    # `pruebas` sólo vale contra una base de pruebas.
    razon = _por_que_no_corre()
    if razon is not None:
        registro.error("%s; no se toca la base", razon)
        return 2
    config = configuracion_alembic()
    conocidas = {
        revision.revision for revision in ScriptDirectory.from_config(config).walk_revisions()
    }
    try:
        actuales = asyncio.run(revisiones_en_la_base(settings.DATABASE_URL))
    except TimeoutError:
        registro.error("la base no contesta; no se migra ni se despliega")
        return 1
    desconocidas = sorted(actuales - conocidas)
    if desconocidas:
        registro.warning(
            "la base va por delante del código (rollback); no se migra: revisión %s, "
            "el código llega hasta %s",
            ", ".join(desconocidas),
            ", ".join(sorted(ScriptDirectory.from_config(config).get_heads())),
        )
        return 0
    registro.info("migrando: %s → head", ", ".join(sorted(actuales)) or "base vacía")
    command.upgrade(config, "head")
    # `migrations/env.py` reconfigura el registro con alembic.ini: se vuelve al JSON.
    configurar_registro()
    registro.info("migración terminada")
    return 0


if __name__ == "__main__":
    sys.exit(main())
