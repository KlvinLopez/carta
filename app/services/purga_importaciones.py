"""La carta importada y su archivo se borran 90 días después de confirmarla (T-4.72, 03 §7).

Sin FastAPI. Es un paso de `sesion.TrabajoPeriodico`. Borra la fila de `importacion_menu` y el PDF (o
la imagen) que nombra en el bucket privado. Lo que entró al menú ya es del menú y no se toca.

**Sólo las `confirmado`.** Las demás no tienen plazo todavía (03 §7): no se borran, y una línea al día
en el registro dice cuántas hay y desde cuándo, para decidirlo.

**Primero el archivo y después la fila.** Al revés, un fallo entre los dos dejaría un archivo que nadie
nombra. Si el archivo no se pudo borrar, o el proceso muere en medio, la fila se queda y otra vuelta lo
repite: uno que ya no está cuenta como borrado. Se dice aparte, porque también es lo que se ve si
alguien cambió de bucket sin llevarse los archivos: las filas se irían y la carta seguiría en el de
antes. **Un archivo sin fila** no lo ve esta purga: es una carta que se queda guardada sin plazo, y por
eso `importaciones.crear_importacion` borra el suyo si no llega a escribir la fila.

**Dos workers** pueden traer la misma, y no pasa nada. Una confirmada ya no cambia y la clave de su
archivo lleva su id, que no se repite: lo más que ocurre es borrar dos veces el mismo archivo. El
candado va donde se quita la fila (`FOR UPDATE SKIP LOCKED`): la quita uno, y nadie espera a nadie.
Apartarlas antes pediría una columna, y nada depende de ello.

**R2 caído o lento.** Ninguna conexión de la base espera a R2. Cada archivo tiene su plazo y la vuelta
el suyo. Uno que falla no detiene a los demás, y como el orden cambia en cada vuelta, veinte que fallen
siempre tampoco. **La base caída** a media vuelta es un fallo más; al segundo seguido se deja, porque
cada archivo que se borre sin quitar su fila es trabajo que habrá que repetir.

**La clave se comprueba** entera, con el restaurante, el id y el tipo de la propia fila. Si nombra un
archivo que no es el suyo no se borra nada: podría ser la carta de otro restaurante.

**El registro** lleva números y clases de error, nunca una clave ni a quién pertenece.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import ColumnElement, Row, String, and_, cast, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import EstadoImportacion, ImportacionMenu
from app.services.importaciones import EXTENSIONES, clave_del_archivo

if TYPE_CHECKING:
    from app.services.assets import Almacen

log = logging.getLogger("carta.importaciones")

# 03 §7: «90 días tras confirmar». Lo repite el aviso de privacidad (`docs/legal/`), así que es una
# promesa y no un ajuste: cambian juntos.
PLAZO_DIAS = 90
PLAZO = timedelta(days=PLAZO_DIAS)

# [supuestos] Cada 5 min y por worker, 20 son 5,760 al día. Con R2 colgado, tres intentos por vuelta.
MAX_POR_VUELTA = 20
PLAZO_VUELTA_S = 30.0
PLAZO_ARCHIVO_S = 10.0
FALLOS_SEGUIDOS_DE_LA_BASE = 2


class ClaveAjena(Exception):
    """La fila nombra un archivo que no es el suyo."""


@dataclass
class Vuelta:
    """Lo que hizo una vuelta."""

    borradas: int = 0  # las que quitó este worker
    ausentes: int = 0  # de ésas, cuántas no tenían ya su archivo donde se buscó
    quedan: int | None = 0  # vencidas que siguen ahí al terminar; `None` si no se pudo contar
    fallos: Counter[str] = field(default_factory=Counter)  # clase del error → cuántas


_reloj = time.monotonic


def _vencida(ahora: datetime) -> ColumnElement[bool]:
    return and_(
        ImportacionMenu.estado == EstadoImportacion.confirmado,
        ImportacionMenu.confirmado_en < ahora - PLAZO,
    )


async def _vencidas(
    fabrica: async_sessionmaker[AsyncSession], ahora: datetime
) -> Sequence[Row[UUID, UUID, str, str]]:
    # Al azar, pero distinto en cada vuelta.
    sorteo = func.md5(func.concat(cast(ImportacionMenu.id, String), ahora.isoformat()))
    async with fabrica() as sesion:
        return (
            await sesion.execute(
                select(
                    ImportacionMenu.id,
                    ImportacionMenu.restaurante_id,
                    ImportacionMenu.archivo_url,
                    ImportacionMenu.archivo_tipo,
                )
                .where(_vencida(ahora))
                .order_by(sorteo)
                .limit(MAX_POR_VUELTA)
            )
        ).all()


async def _cuantas_vencidas(fabrica: async_sessionmaker[AsyncSession], ahora: datetime) -> int:
    async with fabrica() as sesion:
        cuenta = select(func.count()).select_from(ImportacionMenu).where(_vencida(ahora))
        return int(await sesion.scalar(cuenta) or 0)


async def _borrar_archivo(almacen: Almacen, fila: Row[UUID, UUID, str, str]) -> bool:
    """`False` si ya no estaba. Sin ninguna conexión a la base tomada. Lanza lo que lance el almacén."""
    extension = EXTENSIONES.get(fila.archivo_tipo)
    if extension is None or fila.archivo_url != clave_del_archivo(
        fila.restaurante_id, fila.id, extension
    ):
        raise ClaveAjena
    estaba = await almacen.modificado_en("privado", fila.archivo_url) is not None
    # Aunque no estuviera: si lo que no existe es el bucket, S3 sólo lo dice al borrar.
    await almacen.borrar_privado(fila.archivo_url)
    return estaba


async def _quitar_fila(fabrica: async_sessionmaker[AsyncSession], importacion_id: UUID) -> bool:
    """`False` si otro la quitó o la tiene tomada."""
    libre = (
        select(ImportacionMenu.id)
        .where(ImportacionMenu.id == importacion_id)
        .with_for_update(skip_locked=True)
        .scalar_subquery()
    )
    async with fabrica() as sesion:
        quitada = await sesion.scalar(
            delete(ImportacionMenu)
            .where(ImportacionMenu.id == libre)
            .returning(ImportacionMenu.id)
            .execution_options(synchronize_session=False)
        )
        await sesion.commit()
    return quitada is not None


async def purgar(
    fabrica: async_sessionmaker[AsyncSession], almacen: Almacen, *, ahora: datetime
) -> Vuelta:
    """Una vuelta: hasta `MAX_POR_VUELTA` importaciones, de a una."""
    vencidas = await _vencidas(fabrica, ahora)
    if not vencidas:
        return Vuelta()
    vuelta = Vuelta(quedan=None)
    try:
        if await _recorrer(fabrica, almacen, vencidas, vuelta):
            vuelta.quedan = await _cuantas_vencidas(fabrica, ahora)
    finally:  # lo que ya se borró se dice, también si algo cortó la vuelta
        _anotar(vuelta)
    return vuelta


async def _recorrer(
    fabrica: async_sessionmaker[AsyncSession],
    almacen: Almacen,
    vencidas: Sequence[Row[UUID, UUID, str, str]],
    vuelta: Vuelta,
) -> bool:
    """`False` si se dejó porque la base no contesta."""
    fin = _reloj() + PLAZO_VUELTA_S
    sin_base = 0
    for fila in vencidas:
        falta = fin - _reloj()
        if falta <= 0:
            break
        try:
            async with asyncio.timeout(min(PLAZO_ARCHIVO_S, falta)):
                estaba = await _borrar_archivo(almacen, fila)
        except Exception as error:  # R2 caído, lento o que rechaza: la fila se queda
            vuelta.fallos[type(error).__name__] += 1
            continue
        try:
            quitada = await _quitar_fila(fabrica, fila.id)
        except Exception as error:  # la fila se queda sin su archivo; otra vuelta la quita
            vuelta.fallos[f"{type(error).__name__} de la base"] += 1
            sin_base += 1
            if sin_base == FALLOS_SEGUIDOS_DE_LA_BASE:
                return False
            continue
        sin_base = 0
        if quitada:
            vuelta.borradas += 1
            vuelta.ausentes += not estaba
    return True


def _anotar(vuelta: Vuelta) -> None:
    # Que falte uno es una vuelta que se cortó. Que falten todos es que se busca donde no es.
    donde_no_es = vuelta.ausentes >= 2 and vuelta.ausentes == vuelta.borradas
    log.log(
        logging.WARNING if vuelta.fallos or donde_no_es else logging.INFO,
        "importaciones de hace más de %d días: %d borradas, %s para otra vuelta%s%s",
        PLAZO_DIAS,
        vuelta.borradas,
        "no se sabe cuántas" if vuelta.quedan is None else vuelta.quedan,
        f"; {vuelta.ausentes} ya no estaban" if vuelta.ausentes else "",
        "".join(f"; {clase}: {n}" for clase, n in sorted(vuelta.fallos.items())),
    )


async def contar_sin_confirmar(fabrica: async_sessionmaker[AsyncSession]) -> None:
    """Cuántas hay en cada estado y de cuándo es la más vieja, al registro."""
    por_estado: Any = (
        select(ImportacionMenu.estado, func.count(), func.min(ImportacionMenu.creado_en))
        .where(ImportacionMenu.estado != EstadoImportacion.confirmado)
        .group_by(ImportacionMenu.estado)
        .order_by(ImportacionMenu.estado)
    )
    async with fabrica() as sesion:
        filas = (await sesion.execute(por_estado)).all()
    detalle = ", ".join(
        f"{estado.value} {cuantas} (desde {vieja:%Y-%m-%d})" for estado, cuantas, vieja in filas
    )
    log.info("importaciones sin confirmar, que nadie borra: %s", detalle or "ninguna")
