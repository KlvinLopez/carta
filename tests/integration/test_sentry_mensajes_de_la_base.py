"""T-4.102: lo que un error de PostgreSQL de verdad, envuelto por SQLAlchemy, le lleva a Sentry.

El SDK arma el evento con toda la cadena (SQLAlchemy, el dialecto y asyncpg): en ninguno sale lo
que alguien escribió, y en todos siguen el error y el nombre de la restricción, columna o tabla."""

from __future__ import annotations

import pytest
from sentry_sdk.utils import event_from_exception
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import observabilidad

APODO = "Doña Lupita"
TABLA = (
    "CREATE TEMP TABLE prueba_sentry (nombre text NOT NULL, n int, corto varchar(3), "
    "CONSTRAINT ck_prueba_n CHECK (n > 0), CONSTRAINT uq_prueba_nombre UNIQUE (nombre)) "
    "ON COMMIT DROP"
)


@pytest.mark.parametrize(
    ("sql", "parametros", "queda"),
    [
        pytest.param(
            "INSERT INTO prueba_sentry (nombre) VALUES (:a), (:a)",
            {"a": APODO},
            'duplicate key value violates unique constraint "uq_prueba_nombre"',
            id="repetido",
        ),
        pytest.param(
            "INSERT INTO prueba_sentry (nombre, n) VALUES (:a, -1)",
            {"a": APODO},
            'new row for relation "prueba_sentry" violates check constraint "ck_prueba_n"',
            id="check",
        ),
        pytest.param(
            "INSERT INTO prueba_sentry (n) VALUES (1)",
            {},
            'null value in column "nombre" of relation "prueba_sentry" violates not-null constraint',
            id="nulo",
        ),
        pytest.param(
            "INSERT INTO prueba_sentry (nombre, corto) VALUES ('a', :a)",
            {"a": APODO},
            "value too long for type character varying(3)",
            id="largo",
        ),
        pytest.param(
            "SELECT 1 FROM tabla_que_no_esta",
            {},
            'relation "tabla_que_no_esta" does not exist',
            id="sin tabla",
        ),
        pytest.param(
            "SELECT columna_que_no_esta FROM prueba_sentry",
            {},
            'column "columna_que_no_esta" does not exist',
            id="sin columna",
        ),
        pytest.param(
            f"SELECT CAST('{APODO}' AS uuid)",
            {},
            "invalid input syntax for type uuid: <valor>",
            id="uuid",
        ),
        pytest.param(
            f"SELECT CAST('{APODO}' AS date)",
            {},
            "invalid input syntax for type date: <valor>",
            id="fecha",
        ),
        pytest.param(
            "SELECT CAST(:a AS int)",
            {"a": APODO},
            "invalid input for query argument $1: <valor>",
            id="parámetro",
        ),
        pytest.param(
            f"SELECT set_config('TimeZone', '{APODO}', true)",
            {},
            "invalid value for parameter <valor>",
            id="ajuste",
        ),
        pytest.param(
            f"DO $$ BEGIN RAISE EXCEPTION 'no cabe «{APODO}»'; END $$",
            {},
            "no cabe <valor>",
            id="trigger",
        ),
    ],
)
async def test_de_un_error_de_la_base_queda_que_paso_y_no_el_valor(
    sesion: AsyncSession, sql: str, parametros: dict[str, str], queda: str
) -> None:
    await sesion.execute(text(TABLA))
    with pytest.raises(DBAPIError) as atrapado:
        await sesion.execute(text(sql), parametros)
    evento, pista = event_from_exception(atrapado.value)
    valores = [
        v["value"] for v in observabilidad.limpiar_evento(evento, pista)["exception"]["values"]
    ]
    assert not [v for v in valores if "Lupita" in v or "Doña" in v], valores
    # Todos los eslabones siguen diciendo qué pasó (ninguno es el `DETAIL`), y el de SQLAlchemy,
    # que es el último, trae delante su clase.
    assert queda in valores[-1], valores
    assert valores[-1].startswith("(sqlalchemy.dialects.postgresql.asyncpg."), valores
    assert not [v for v in valores if "Key (" in v or "Failing row" in v], valores
