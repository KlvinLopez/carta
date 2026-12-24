"""T-4.50: lo que `scripts/restaurar.sh` dice de cada restaurante de la copia (§8.6, paso 6).

La consulta sale del guion y corre en una base en la migración de `v0.1.0`, la copia más vieja que
puede tocar restaurar: allí no existe `restaurante.zona_horaria`, y la hora va en UTC.
"""

from __future__ import annotations

import re

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.rollback_pruebas import V010, insertar


def _consulta_del_resumen() -> str:
    guion = (RAIZ / "scripts" / "restaurar.sh").read_text(encoding="utf-8")
    (sql,) = re.findall(
        r'^  consulta "(SELECT .*FROM restaurante r ORDER BY r\.slug)"$', guion, re.M
    )
    assert "$" not in sql and "\\" not in sql  # el shell la pasa tal cual
    return sql


@pytest.mark.asyncio
async def test_dice_las_comandas_y_la_hora_de_la_ultima_en_utc(url_bd: str) -> None:
    async with base_desechable(url_bd, "resumen") as url:
        alembic("upgrade", V010.migracion, url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            async with motor.begin() as conexion:
                r = await insertar(
                    conexion, "INSERT INTO restaurante (nombre, slug) VALUES ('Ceiba', 'ceiba')"
                )
                await insertar(
                    conexion, "INSERT INTO restaurante (nombre, slug) VALUES ('Nuevo', 'nuevo')"
                )
                mesa = await insertar(
                    conexion,
                    "INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                    "VALUES (:r, 1, 'codigo-de-prueba-resumen')",
                    r=r,
                )
                sesion = await insertar(
                    conexion,
                    "INSERT INTO sesion_grupal (mesa_id, restaurante_id) VALUES (:m, :r)",
                    m=mesa,
                    r=r,
                )
                # La última es la de las 02:35 UTC (20:35 en Ciudad de México), no la insertada
                # al final.
                for secuencia, hora in ((1, "2026-12-27 02:35:40+00"), (2, "2026-12-27 01:00+00")):
                    await insertar(
                        conexion,
                        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, secuencia, "
                        f"creada_en) VALUES (:r, :m, :s, :n, '{hora}')",
                        r=r,
                        m=mesa,
                        s=sesion,
                        n=secuencia,
                    )
            async with motor.connect() as conexion:
                await conexion.execute(text("SET TIME ZONE 'America/Mexico_City'"))
                filas = (await conexion.execute(text(_consulta_del_resumen()))).scalars().all()
        finally:
            await motor.dispose()
    assert filas == [
        "  ceiba: 0 platillos, 1 mesas, 0 personas, 2 comandas, la última 2026-12-27 02:35 UTC",
        "  nuevo: 0 platillos, 0 mesas, 0 personas, sin comandas",
    ]
