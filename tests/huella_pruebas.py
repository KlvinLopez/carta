"""La huella de toda la base, para comprobar que algo no cambió ni una fila de lo que no debía."""

from __future__ import annotations

from collections.abc import Collection

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Base


async def huella(sesion: AsyncSession, *, sin: Collection[str] = ()) -> dict[str, str]:
    """Tabla → resumen de todas sus filas, con todas sus columnas. Lo que ve esta transacción."""
    await sesion.flush()
    return {
        tabla: str(
            await sesion.scalar(
                text(
                    f"SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '')"
                    f' FROM "{tabla}" AS t'
                )
            )
        )
        for tabla in sorted(Base.metadata.tables)
        if tabla not in sin
    }
