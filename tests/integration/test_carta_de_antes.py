"""`deploy/recuperacion/carta_de_antes.sql` (T-4.37): cómo estaba una carta a la hora del respaldo, para volver
a capturarla a mano. Un alérgeno que ahí no sale se pierde en la carta nueva, y nadie se entera (T-4.82)."""

from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from tests.bd_pruebas import alembic, base_desechable

RECUPERACION = Path(__file__).resolve().parents[2] / "deploy" / "recuperacion"
GUION = (RECUPERACION / "carta_de_antes.sql").read_text(encoding="utf-8")
SE_PERDIO = (RECUPERACION / "que_se_perdio.sql").read_text(encoding="utf-8")
SEMBRAR = """
WITH r AS (INSERT INTO restaurante (nombre, slug) VALUES ('La Ceiba', 'la-ceiba') RETURNING id),
     c AS (INSERT INTO categoria_menu (restaurante_id, nombre, orden) SELECT id, 'Moles', 1 FROM r
           RETURNING id, restaurante_id)
INSERT INTO platillo (restaurante_id, categoria_id, nombre, descripcion, precio, orden, alergenos, etiquetas)
SELECT restaurante_id, id, 'Mole negro', 'Con pato', 385, 1, CAST('["frutos_secos", "cacahuate"]' AS jsonb), CAST('["picante"]' AS jsonb) FROM c
UNION ALL SELECT restaurante_id, id, 'Arroz', NULL, 45, 2, '[]', '[]' FROM c
"""


# La `0024` es la última sin «¿Qué lleva?»: un respaldo de antes no puede dejar la lectura en un error.
@pytest.mark.ac("AC-47.15")
@pytest.mark.parametrize(
    ("revision", "lleva"),
    [("0004_ciclo_de_la_mesa", None), ("0024_no_lo_lleva", None), ("head", "almendra, cacahuate")],
)
async def test_ensena_los_alergenos_las_etiquetas_y_lo_que_lleva(
    url_bd: str, revision: str, lleva: str | None
) -> None:
    async with base_desechable(url_bd, "carta_de_antes") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", revision, url=url)
            async with motor.begin() as conexion:
                await conexion.execute(text(SEMBRAR))
                if lleva:
                    await conexion.execute(
                        text("UPDATE platillo SET que_lleva = :l WHERE nombre = 'Mole negro'"),
                        {"l": lleva},
                    )
                # Como se pega en Railway: el nombre del restaurante, entre comillas simples (§8.4).
                leido = await conexion.exec_driver_sql(
                    GUION.replace(":'restaurante'", "'la-ceiba'")
                )
                mole, arroz = [dict(fila) for fila in leido.mappings()]
        finally:
            await motor.dispose()
    assert (mole["platillo"], mole["categoría"], mole["descripción"]) == (
        "Mole negro",
        "Moles",
        "Con pato",
    )
    assert mole["alérgenos"] == "frutos_secos, cacahuate"
    assert mole["etiquetas"] == "picante"
    assert mole["¿qué lleva?"] == (lleva or "")
    assert (arroz["alérgenos"], arroz["etiquetas"], arroz["¿qué lleva?"]) == ("", "", "")


# Lo que la guía dice que significa cada respuesta (§8.4 y §8.8; la redacción, en `tests/unit/test_guia_recuperacion.py`).
async def test_vacia_es_una_copia_sin_su_carta_y_sin_tablas_es_un_error(url_bd: str) -> None:
    async with base_desechable(url_bd, "carta_vacia") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            # Producción ya recuperada desde R2: **Query** abre `railway`, que no tiene tablas.
            for guion in (
                GUION.replace(":'restaurante'", "'la-ceiba'"),
                SE_PERDIO.replace(":'corte'", "'2026-12-22T04:00:15Z'"),
            ):
                with pytest.raises(ProgrammingError, match='relation ".+" does not exist'):
                    async with motor.connect() as conexion:
                        await conexion.exec_driver_sql(guion)
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                await conexion.execute(
                    text("INSERT INTO restaurante (nombre, slug) VALUES ('Nuevo', 'aun-sin-carta')")
                )
                await conexion.execute(text(SEMBRAR))
                filas = {
                    slug: len(
                        (
                            await conexion.exec_driver_sql(
                                GUION.replace(":'restaurante'", f"'{slug}'")
                            )
                        ).all()
                    )
                    for slug in ("la-ceiba", "aun-sin-carta", "todavia-no-existia")
                }
        finally:
            await motor.dispose()
    assert filas == {"la-ceiba": 2, "aun-sin-carta": 0, "todavia-no-existia": 0}
