"""Ayudantes de las pruebas de «Cambiarme a esta mesa» (T-4.45, AC-34.6).

`foto_de_las_mesas` es la comparación de «un rechazo no deja rastro»: **cada fila** que cuelga de
las mesas, con su `xmin` (la transacción que la escribió), más las tablas sin mesa que una
entrada también escribe. Si algo se escribió, aunque fuera con los mismos valores, la foto cambia.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_SESIONES = "(SELECT id FROM sesion_grupal WHERE mesa_id = ANY(:m))"
_ORDENES = f"(SELECT id FROM orden_personal WHERE sesion_id IN {_SESIONES})"
_COMANDAS = f"(SELECT id FROM comanda WHERE sesion_id IN {_SESIONES})"

TABLAS: tuple[tuple[str, str], ...] = (
    ("mesa", "t.id = ANY(:m)"),
    ("sesion_grupal", "t.mesa_id = ANY(:m)"),
    ("miembro_sesion", f"t.sesion_id IN {_SESIONES}"),
    ("orden_personal", f"t.sesion_id IN {_SESIONES}"),
    ("item_orden", f"t.orden_id IN {_ORDENES}"),
    ("reparto_cargo", f"t.sesion_id IN {_SESIONES}"),
    ("movimiento_cargo", f"t.sesion_id IN {_SESIONES}"),
    ("comanda", f"t.sesion_id IN {_SESIONES}"),
    ("comanda_orden", f"t.comanda_id IN {_COMANDAS}"),
    ("marca_ciclo", f"t.sesion_id IN {_SESIONES}"),
    ("llamada_mesero", f"t.sesion_id IN {_SESIONES}"),
    ("duda_mesa", f"t.sesion_id IN {_SESIONES}"),
    ("llave_mesa", "t.mesa_id = ANY(:m)"),
    # Sin mesa: una entrada las escribe y un rechazo no.
    ("clave_idempotencia", "true"),
    ("entrada_por_red", "true"),
)

Foto = dict[str, list[tuple[str, dict[str, Any]]]]


async def foto_de_las_mesas(sesion: AsyncSession, *mesas: UUID) -> Foto:
    foto: Foto = {}
    for tabla, donde in TABLAS:
        filas = await sesion.execute(
            text(
                f"SELECT t.xmin::text, to_jsonb(t) FROM {tabla} t WHERE {donde} "
                "ORDER BY to_jsonb(t)::text"
            ),
            {"m": list(mesas)} if ":m" in donde else {},
        )
        foto[tabla] = [(str(f[0]), dict(f[1])) for f in filas.all()]
    return foto


def sin_los_intentos(foto: Foto) -> Foto:
    """La foto sin lo único que un rechazo puede dejar (AC-42.8): el intento de cifras."""
    limpia = dict(foto)
    limpia["llave_mesa"] = [
        ("", {k: v for k, v in fila.items() if k != "intentos"}) for _, fila in foto["llave_mesa"]
    ]
    return limpia


def intentos(foto: Foto) -> list[int]:
    return [int(fila["intentos"]) for _, fila in foto["llave_mesa"]]


async def como_quedo_la_mesa(sesion: AsyncSession, mesa_id: UUID) -> dict[str, Any]:
    """Lo que dejó en la mesa quien se fue, sin ids ni horas: para comparar dos salidas."""
    m = {"m": mesa_id}

    async def filas(sql: str) -> list[tuple[Any, ...]]:
        return [tuple(f) for f in (await sesion.execute(text(sql), m)).all()]

    de_la_mesa = "JOIN sesion_grupal g ON g.id = t.sesion_id WHERE g.mesa_id = :m"
    return {
        "sesion": await filas(
            "SELECT estado, cuenta_cerrada_en IS NULL, pagada_en IS NULL, fin IS NULL, "
            "entrada_cerrada FROM sesion_grupal WHERE mesa_id = :m ORDER BY inicio"
        ),
        "miembros": await filas(
            "SELECT t.rol, t.estado::text, t.retirado_en IS NULL, t.cuenta_cerrada_en IS NULL "
            f"FROM miembro_sesion t {de_la_mesa} ORDER BY t.unido_en"
        ),
        "ordenes": await filas(
            "SELECT x.rol, x.unido_en IS NULL, t.estado::text, t.bloqueada, "
            "t.confirmada_en IS NULL, t.total, "
            "(SELECT count(*) FROM item_orden i WHERE i.orden_id = t.id) FROM orden_personal t "
            f"JOIN miembro_sesion x ON x.id = t.miembro_id {de_la_mesa} ORDER BY x.unido_en"
        ),
        "comandas": await filas(
            "SELECT t.secuencia, t.estado::text, "
            "(SELECT count(*) FROM comanda_orden c WHERE c.comanda_id = t.id) "
            f"FROM comanda t {de_la_mesa} ORDER BY t.secuencia"
        ),
        "marcas": await filas(
            f"SELECT t.paso, t.autor, t.miembro_id IS NULL FROM marca_ciclo t {de_la_mesa} "
            "ORDER BY t.paso, t.autor, 3"
        ),
    }
