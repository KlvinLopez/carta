"""T-4.55: migración `0017_tiempos_sin_movimiento` (registro A4; AC-30.6, AC-30.15).

Hasta `0016` la base admitía cualquier rojo mayor que el amarillo, hasta 32,767, y Calvin puede
haberlo cambiado a mano. El CHECK nuevo pide amarillo < rojo < revisar < cerrar primero ≤ 720: aquí
se sube con filas en cada borde, porque una sola que no quepa detiene el despliegue.
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool

from tests.bd_pruebas import alembic, base_desechable

ANTERIOR = "0016_fotos_por_borrar"
ESTA = "0017_tiempos_sin_movimiento"

# (amarillo, rojo) guardados → (amarillo, rojo, revisar, cerrar primero) después de subir.
FILAS = {
    (20, 40): (20, 40, 80, 120),  # los del piloto
    (1, 2): (1, 2, 80, 120),
    (15, 60): (15, 60, 80, 120),
    (20, 79): (20, 79, 80, 120),  # el último rojo que cabe debajo de 80
    (78, 79): (78, 79, 80, 120),
    (20, 80): (20, 80, 81, 120),
    (79, 80): (79, 80, 81, 120),
    (20, 118): (20, 118, 119, 120),  # el último que deja 120 para cerrar primero
    (20, 119): (20, 119, 120, 121),
    (118, 119): (118, 119, 120, 121),
    (20, 120): (20, 120, 121, 122),
    (119, 120): (119, 120, 121, 122),
    (300, 600): (300, 600, 601, 602),
    (20, 718): (20, 718, 719, 720),  # el último que cabe entero
    (717, 718): (717, 718, 719, 720),
    # Desde aquí el rojo no deja sitio a los otros dos: baja a 718, y el amarillo sólo si estorba.
    (20, 719): (20, 718, 719, 720),
    (717, 719): (717, 718, 719, 720),
    (718, 719): (717, 718, 719, 720),
    (20, 720): (20, 718, 719, 720),
    (719, 720): (717, 718, 719, 720),
    (20, 32767): (20, 718, 719, 720),
    (717, 32767): (717, 718, 719, 720),
    (32766, 32767): (717, 718, 719, 720),
}
SONIDOS_DE_FABRICA = (False, False, True, False)
TIEMPOS = "estatus_amarillo_min, estatus_rojo_min"


async def _filas(conexion: AsyncConnection, columnas: str) -> dict[str, tuple[Any, ...]]:
    filas = await conexion.execute(
        text(
            f"SELECT r.slug, {columnas} FROM ajuste_restaurante a "
            "JOIN restaurante r ON r.id = a.restaurante_id"
        )
    )
    return {slug: tuple(valores) for slug, *valores in filas.all()}


async def _forma(conexion: AsyncConnection) -> tuple[set[tuple[Any, ...]], dict[str, str]]:
    """Columnas (con su tipo y su valor de fábrica) y restricciones de la tabla."""
    columnas = await conexion.execute(
        text(
            "SELECT column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns WHERE table_name = 'ajuste_restaurante'"
        )
    )
    checks = await conexion.execute(
        text(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = 'ajuste_restaurante'::regclass"
        )
    )
    return {tuple(c) for c in columnas.all()}, {n: d for n, d in checks.all()}


async def _restaurante(conexion: AsyncConnection, slug: str) -> None:
    """Como lo crea cualquier versión del código: la fila de ajustes la siembra la base."""
    await conexion.execute(
        text("INSERT INTO restaurante (nombre, slug) VALUES (:s, :s)"), {"s": slug}
    )


@pytest.mark.ac("AC-30.6", "AC-30.15")
async def test_0017_hace_sitio_a_cada_rojo_guardado_sin_cambiar_lo_que_ya_cabia(
    url_bd: str,
) -> None:
    async with base_desechable(url_bd, "sin_mov") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", ANTERIOR, url=url)
            async with motor.begin() as conexion:
                forma_antes = await _forma(conexion)
                for amarillo, rojo in FILAS:
                    slug = f"r-{amarillo}-{rojo}"
                    await _restaurante(conexion, slug)
                    await conexion.execute(
                        text(
                            "UPDATE ajuste_restaurante SET estatus_amarillo_min = :a, "
                            "estatus_rojo_min = :b, max_comensales = 8, recordatorio_min = 33, "
                            "rojo_aprobacion_min = 45 WHERE restaurante_id = "
                            "(SELECT id FROM restaurante WHERE slug = :s)"
                        ),
                        {"a": amarillo, "b": rojo, "s": slug},
                    )

            alembic("upgrade", ESTA, url=url)
            async with motor.begin() as conexion:
                assert await _filas(conexion, f"{TIEMPOS}, revisar_min, cerrar_primero_min") == {
                    f"r-{a}-{r}": queda for (a, r), queda in FILAS.items()
                }
                sonidos = await _filas(
                    conexion, "sonido_amarillo, sonido_rojo, sonido_revisar, sonido_cerrar_primero"
                )
                assert set(sonidos.values()) == {SONIDOS_DE_FABRICA}
                # Los demás ajustes de cada quien siguen como estaban.
                otros = await _filas(
                    conexion, "max_comensales, recordatorio_min, rojo_aprobacion_min"
                )
                assert set(otros.values()) == {(8, 33, 45)}
                await _restaurante(conexion, "nuevo")
                forma_despues = await _forma(conexion)
                todas = await _filas(conexion, f"{TIEMPOS}, revisar_min, cerrar_primero_min")
                assert todas["nuevo"] == (20, 40, 80, 120)
            assert "NOT VALID" not in forma_despues[1]["ck_ajuste_orden"]
            assert forma_antes[0] < forma_despues[0]  # ninguna columna de antes cambió

            # Bajar deja la tabla como estaba y volver a subir no mueve ningún tiempo que quepa.
            alembic("downgrade", ANTERIOR, url=url)
            async with motor.connect() as conexion:
                assert await _forma(conexion) == forma_antes
                assert await _filas(conexion, TIEMPOS) == {n: t[:2] for n, t in todas.items()}
            alembic("upgrade", ESTA, url=url)
            async with motor.connect() as conexion:
                assert await _forma(conexion) == forma_despues
                assert (
                    await _filas(conexion, f"{TIEMPOS}, revisar_min, cerrar_primero_min") == todas
                )
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-30.15")
@pytest.mark.parametrize(
    "cambio",
    [
        "revisar_min = estatus_rojo_min",
        "cerrar_primero_min = revisar_min",
        "estatus_rojo_min = 80",
        "cerrar_primero_min = 721",
    ],
)
async def test_la_base_no_admite_tiempos_iguales_ni_mas_de_720(
    sesion: Any, restaurante: Any, cambio: str
) -> None:
    """La última línea: aunque alguien escriba por fuera de la API."""
    with pytest.raises(IntegrityError) as error:
        await sesion.execute(
            text(f"UPDATE ajuste_restaurante SET {cambio} WHERE restaurante_id = :r"),
            {"r": restaurante.id},
        )
    assert "ck_ajuste_orden" in str(error.value.orig)


@pytest.mark.ac("AC-30.15")
async def test_la_base_admite_los_tiempos_pegados_y_el_maximo(
    sesion: Any, restaurante: Any
) -> None:
    for valores in ((1, 2, 3, 4), (717, 718, 719, 720)):
        await sesion.execute(
            text(
                "UPDATE ajuste_restaurante SET estatus_amarillo_min = :a, estatus_rojo_min = :b, "
                "revisar_min = :c, cerrar_primero_min = :d WHERE restaurante_id = :r"
            ),
            dict(zip("abcd", valores, strict=True)) | {"r": restaurante.id},
        )
