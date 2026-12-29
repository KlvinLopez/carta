"""Motor asíncrono de base de datos y sesiones.

El esquema se crea y cambia sólo con migraciones de Alembic (regla dura 3):
aquí no hay `create_all` ni ninguna inicialización del esquema.
La configuración vive en `app.core.config`.
"""

from collections.abc import AsyncIterator

from sqlalchemy import MetaData
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings
from app.db.conexion import PLAZOS, Plazos, Puerta

# Nombres deterministas para las restricciones que el DDL del plan deja sin nombre.
# Los índices y los CHECK llevan siempre nombre explícito (los de docs/plan/03_Datos_v1.md).
CONVENCION_DE_NOMBRES = {
    "pk": "pk_%(table_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
}


class Base(DeclarativeBase):
    """Base declarativa de todos los modelos de Carta."""

    metadata = MetaData(naming_convention=CONVENCION_DE_NOMBRES)


# Con todas las conexiones ocupadas, un 503 pronto y no los 30 s de `QueuePool`.
POOL_TIMEOUT_SEGUNDOS = 5


def crear_motor(url: str, *, pool: int, de_mas: int, plazos: Plazos = PLAZOS) -> AsyncEngine:
    """El motor de la aplicación. Nada de lo que espera a la base espera sin plazo: `conexion.py`."""
    return create_async_engine(
        url,
        echo=settings.DATABASE_ECHO,
        pool_pre_ping=True,
        pool_size=pool,
        max_overflow=de_mas,
        pool_timeout=POOL_TIMEOUT_SEGUNDOS,
        connect_args={"async_creator_fn": Puerta(plazos).conectar},
        # Fuera de desarrollo, los errores de SQLAlchemy no llevan `[parameters: ...]`: ese texto
        # acaba en el log del 500 y repite el cuerpo de la petición (correo, teléfono, PIN).
        hide_parameters=not settings.es_desarrollo,
    )


engine = crear_motor(
    settings.DATABASE_URL, pool=settings.DB_POOL_SIZE, de_mas=settings.DB_MAX_OVERFLOW
)

async_session = async_sessionmaker(engine, expire_on_commit=False)


async def get_db_session() -> AsyncIterator[AsyncSession]:
    """Dependencia de FastAPI: una sesión por petición."""
    async with async_session() as session:
        yield session


async def close_db() -> None:
    """Cierra el pool de conexiones al apagar la aplicación."""
    await engine.dispose()
