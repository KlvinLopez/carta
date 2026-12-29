"""`deploy/recuperacion/carta_de_antes.sql` (T-4.37): cómo estaba una carta a la hora del respaldo, para volver
a capturarla a mano. Un alérgeno que ahí no sale se pierde en la carta nueva, y nadie se entera (T-4.82).
Y `aceptaciones.sql` (T-4.116): lo único que hay que guardar de la base de antes para poder borrarla."""

import re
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
ACEPTACIONES = (RECUPERACION / "aceptaciones.sql").read_text(encoding="utf-8")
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
                ACEPTACIONES,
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


ACEPTAN = """
WITH r AS (INSERT INTO restaurante (nombre, slug, creado_en) VALUES ('La Ceiba', 'la-ceiba', '2026-01-01') RETURNING id),
     u AS (INSERT INTO usuario (firebase_uid, nombre_display, provider)
           VALUES ('uid-lupe', 'Lupe Falsa', 'google'), ('uid-beto', 'Beto Falso', 'google') RETURNING id)
INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella)
SELECT r.id, u.id, 1, repeat('a', 64) FROM r, u
"""


@pytest.mark.ac("AC-49.21")
async def test_de_la_base_de_antes_se_sabe_quien_acepto_los_terminos(url_bd: str) -> None:
    """Sin esto se borra a los 7 días la única prueba, que se promete por 10 años, y nadie lo dice."""
    async with base_desechable(url_bd, "quien_acepto") as url:
        motor = create_async_engine(url, poolclass=NullPool)

        async def perdido(corte: str) -> list[tuple[str, int]]:
            async with motor.connect() as conexion:
                filas = await conexion.exec_driver_sql(SE_PERDIO.replace(":'corte'", f"'{corte}'"))
                return [(que, cuantos) for _, que, cuantos in filas]

        try:
            # La `0031` todavía no tiene la tabla: la lista sale igual, sin ese renglón.
            alembic("upgrade", "0031_propuestas", url=url)
            assert await perdido("2026-01-01T00:00:00Z") == []
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                await conexion.execute(text(ACEPTAN))
            [(que, cuantos)] = await perdido("2026-12-01T04:00:15Z")
            assert que.startswith("aceptaciones de los términos") and cuantos == 2
            # Las de antes de la copia no se perdieron.
            assert await perdido("2100-01-01T00:00:00Z") == []
            async with motor.connect() as conexion:
                await conexion.execute(text("SET default_transaction_read_only = on"))
                await conexion.commit()
                renglones = list((await conexion.exec_driver_sql(ACEPTACIONES)).scalars())
                esperados = {
                    tuple(fila)
                    for fila in await conexion.execute(
                        text(
                            "SELECT CAST(restaurante_id AS text), CAST(usuario_id AS text), to_char("
                            "aceptada_en AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') FROM aceptacion_terminos"
                        )
                    )
                }
        finally:
            await motor.dispose()
    leidos = [
        re.fullmatch(
            r"(\d) de 2 \| la-ceiba \| restaurante (\S+) \| cuenta (\S+) \| versión 1 \| huella a{64} \| (.+) UTC",
            renglon,
        )
        for renglon in renglones
    ]
    assert [hallado and hallado[1] for hallado in leidos] == ["1", "2"], renglones
    assert {hallado.groups()[1:] for hallado in leidos if hallado} == esperados
    assert not re.search(r"Lupe|Beto|uid-", " ".join(renglones))
