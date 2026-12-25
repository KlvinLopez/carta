"""La carta importada y su archivo se borran solos (03 §7). Sin FastAPI. Es un paso de
`sesion.TrabajoPeriodico`: borra la fila de `importacion_menu` y el PDF (o la imagen) que nombra en el
bucket privado. Lo que entró al menú ya es del menú y no se toca. Son dos purgas:

- **Las `confirmado`**, a los 90 días de confirmarlas (T-4.72).
- **Las que nadie confirmó**, a los 30 días de subirlas (T-4.80, registro B32), en el estado que estén.
  Cuenta `creado_en`: ni volver a leerla ni que fallara alarga el plazo.

Corren una tras otra, cada una con su lista, su tope y su plazo: una llena, atorada o que falla no deja
sin turno a la otra. Con R2 colgado, las dos juntas tardan dos veces `PLAZO_VUELTA_S`.

**Primero el archivo y después la fila.** Al revés, un fallo entre los dos dejaría un archivo que nadie
nombra. Si el archivo no se pudo borrar, o el proceso muere en medio, la fila se queda y otra vuelta lo
repite: uno que ya no está cuenta como borrado. Se dice aparte, porque también es lo que se ve si
alguien cambió de bucket sin llevarse los archivos: las filas se irían y la carta seguiría en el de
antes. **Un archivo sin fila** no lo ve esta purga: es una carta que se queda guardada sin plazo, y por
eso `importaciones.crear_importacion` borra el suyo si no llega a escribir la fila.

**Una confirmada ya no cambia; una sin confirmar, sí.** Por eso ésta se **aparta** antes de tocar su
archivo (`_apartar`): en una transacción corta se toma la fila, se vuelve a mirar si le toca y se deja
`fallido` y sin corridas. Desde ahí nadie la confirma, la relee ni la reintenta, y su archivo se borra
sin candado ni conexión. Quien la pida lee `MENSAJE_YA_NO_ESTA`. Si R2 falla se queda apartada: ya había
vencido. Qué pasa en cada orden:

| Quién | Llega antes que la purga | Llega después |
|---|---|---|
| Confirmar | La purga no espera su candado ni toca nada. Confirmada, tiene sus 90 días | Espera a que se aparte; 409, y 404 cuando la fila ya no está. No entra nada al menú |
| El procesador | Mientras la lee no se toca: se borra cuando termine, en otra vuelta | No la toma |
| El procesador murió leyéndola | Pasado `PLAZO_RECUPERACION` se borra; si aún escribe, no la revive | No la toma |
| Reintentar | Vuelve a la cola, pero el plazo ya venció: se borra, salvo que ya la estén leyendo | 409, y luego 404 |
| La baja del restaurante | La purga no la espera: la borra en otra vuelta, ya `fallido` | Espera a que se aparte y sigue |

**Dos workers** pueden traer la misma, y no pasa nada: una confirmada o apartada ya no cambia y la clave
de su archivo lleva su id, que no se repite. Lo más que ocurre es borrar dos veces el mismo archivo. La
fila la quita uno (`FOR UPDATE SKIP LOCKED`), y nadie espera a nadie.

**R2 caído o lento.** Ninguna conexión de la base espera a R2. Cada archivo tiene su plazo y la vuelta
el suyo. Uno que falla no detiene a los demás, y como el orden cambia en cada vuelta, veinte que fallen
siempre tampoco. **La base caída** a media vuelta es un fallo más; al segundo seguido se deja, porque
cada archivo que se borre sin quitar su fila es trabajo que habrá que repetir.

**La clave se comprueba** entera, con el restaurante, el id y el tipo de la propia fila. Si nombra un
archivo que no es el suyo no se borra nada ni se aparta: podría ser la carta de otro restaurante.

**El registro** lleva números y clases de error, nunca una clave ni a quién pertenece. Una línea al día
cuenta las que quedan sin confirmar, por estado: si la más vieja pasa de 30 días, la purga está parada.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, NamedTuple
from uuid import UUID

from sqlalchemy import ColumnElement, Row, String, and_, cast, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import EstadoImportacion, ImportacionMenu
from app.services.importaciones import (
    EXTENSIONES,
    MAX_CORRIDAS,
    MENSAJE_YA_NO_ESTA,
    clave_del_archivo,
)
from app.services.procesador import PLAZO_RECUPERACION

if TYPE_CHECKING:
    from app.services.assets import Almacen

log = logging.getLogger("carta.importaciones")

# 03 §7: «90 días tras confirmar» y «30 días tras subirla». Los repiten el aviso de privacidad
# (`docs/legal/`) y las pantallas, así que son promesas y no ajustes: cambian juntos.
PLAZO_DIAS = 90
PLAZO = timedelta(days=PLAZO_DIAS)
PLAZO_SIN_CONFIRMAR_DIAS = 30
PLAZO_SIN_CONFIRMAR = timedelta(days=PLAZO_SIN_CONFIRMAR_DIAS)

# [supuestos] De cada purga. Cada 5 min y por worker, 20 son 5,760 al día. Con R2 colgado, tres
# intentos por vuelta.
MAX_POR_VUELTA = 20
PLAZO_VUELTA_S = 30.0
PLAZO_ARCHIVO_S = 10.0
FALLOS_SEGUIDOS_DE_LA_BASE = 2


class ClaveAjena(Exception):
    """La fila nombra un archivo que no es el suyo."""


@dataclass
class Vuelta:
    """Lo que hizo una purga en una vuelta."""

    borradas: int = 0  # las que quitó este worker
    ausentes: int = 0  # de ésas, cuántas no tenían ya su archivo donde se buscó
    quedan: int | None = 0  # vencidas que siguen ahí al terminar; `None` si no se pudo contar
    fallos: Counter[str] = field(default_factory=Counter)  # clase del error → cuántas


class Vueltas(NamedTuple):
    confirmadas: Vuelta
    sin_confirmar: Vuelta


_reloj = time.monotonic


def _confirmada_vencida(ahora: datetime) -> ColumnElement[bool]:
    return and_(
        ImportacionMenu.estado == EstadoImportacion.confirmado,
        ImportacionMenu.confirmado_en < ahora - PLAZO,
    )


def _sin_confirmar_vencida(ahora: datetime) -> ColumnElement[bool]:
    return and_(
        ImportacionMenu.estado != EstadoImportacion.confirmado,
        ImportacionMenu.creado_en < ahora - PLAZO_SIN_CONFIRMAR,
        or_(  # la que alguien está leyendo se deja terminar
            ImportacionMenu.estado != EstadoImportacion.procesando,
            ImportacionMenu.iniciado_en.is_(None),
            ImportacionMenu.iniciado_en < ahora - PLAZO_RECUPERACION,
        ),
    )


@dataclass(frozen=True)
class _Purga:
    nombre: str  # como la dice el registro
    dias: int
    vencida: Callable[[datetime], ColumnElement[bool]]
    puede_cambiar: bool  # hay que apartarla antes de borrar su archivo


_CONFIRMADAS = _Purga("importaciones", PLAZO_DIAS, _confirmada_vencida, False)
_SIN_CONFIRMAR = _Purga(
    "importaciones sin confirmar", PLAZO_SIN_CONFIRMAR_DIAS, _sin_confirmar_vencida, True
)


async def _vencidas(
    fabrica: async_sessionmaker[AsyncSession], purga: _Purga, ahora: datetime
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
                .where(purga.vencida(ahora))
                .order_by(sorteo)
                .limit(MAX_POR_VUELTA)
            )
        ).all()


async def _cuantas_vencidas(
    fabrica: async_sessionmaker[AsyncSession], purga: _Purga, ahora: datetime
) -> int:
    async with fabrica() as sesion:
        cuenta = select(func.count()).select_from(ImportacionMenu).where(purga.vencida(ahora))
        return int(await sesion.scalar(cuenta) or 0)


def _exigir_clave_propia(fila: Row[UUID, UUID, str, str]) -> None:
    extension = EXTENSIONES.get(fila.archivo_tipo)
    if extension is None or fila.archivo_url != clave_del_archivo(
        fila.restaurante_id, fila.id, extension
    ):
        raise ClaveAjena


async def _apartar(
    fabrica: async_sessionmaker[AsyncSession], importacion_id: UUID, ahora: datetime
) -> bool:
    """La deja donde ya nadie puede cambiarla. `False` si alguien la tiene tomada o si, ya con la fila
    en la mano, no le toca: desde que se eligió pudieron confirmarla o empezar a leerla."""
    async with fabrica() as sesion:
        tomada = await sesion.scalar(
            select(ImportacionMenu.id)
            .where(ImportacionMenu.id == importacion_id)
            .with_for_update(skip_locked=True)
        )
        if tomada is None:
            return False
        # Otra sentencia: la que toma la fila decidió con lo que se veía antes de tomarla.
        apartada = await sesion.scalar(
            update(ImportacionMenu)
            .where(ImportacionMenu.id == importacion_id, _sin_confirmar_vencida(ahora))
            .values(
                estado=EstadoImportacion.fallido,
                intentos=MAX_CORRIDAS,
                error_mensaje=MENSAJE_YA_NO_ESTA,
                # Sin ella, la cuota de 24 h le cobraría las tres corridas a quien la vuelve a subir.
                iniciado_en=None,
            )
            .returning(ImportacionMenu.id)
            .execution_options(synchronize_session=False)
        )
        await sesion.commit()
    return apartada is not None


async def _borrar_archivo(almacen: Almacen, fila: Row[UUID, UUID, str, str]) -> bool:
    """`False` si ya no estaba. Sin ninguna conexión a la base tomada. Lanza lo que lance el almacén."""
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
) -> Vueltas:
    """Una vuelta de las dos: hasta `MAX_POR_VUELTA` importaciones de cada una, de a una. Lanza el primer
    fallo que no sea de una fila, cuando ya corrieron las dos; la clase de cada uno queda en el registro."""
    vueltas: list[Vuelta] = []
    fallos: list[tuple[_Purga, Exception]] = []
    for purga in (_CONFIRMADAS, _SIN_CONFIRMAR):
        try:
            vueltas.append(await _purgar(fabrica, almacen, purga, ahora))
        except Exception as error:
            fallos.append((purga, error))
    for purga, fallo in fallos:
        log.warning(
            "%s de hace más de %d días: no terminó la vuelta: %s",
            purga.nombre,
            purga.dias,
            type(fallo).__name__,
        )
    if fallos:
        raise fallos[0][1]
    return Vueltas(*vueltas)


async def _purgar(
    fabrica: async_sessionmaker[AsyncSession], almacen: Almacen, purga: _Purga, ahora: datetime
) -> Vuelta:
    vencidas = await _vencidas(fabrica, purga, ahora)
    if not vencidas:
        return Vuelta()
    vuelta = Vuelta(quedan=None)
    try:
        if await _recorrer(fabrica, almacen, purga, vencidas, vuelta, ahora):
            vuelta.quedan = await _cuantas_vencidas(fabrica, purga, ahora)
    finally:  # lo que ya se borró se dice, también si algo cortó la vuelta
        _anotar(purga, vuelta)
    return vuelta


async def _recorrer(
    fabrica: async_sessionmaker[AsyncSession],
    almacen: Almacen,
    purga: _Purga,
    vencidas: Sequence[Row[UUID, UUID, str, str]],
    vuelta: Vuelta,
    ahora: datetime,
) -> bool:
    """`False` si se dejó porque la base no contesta."""
    fin = _reloj() + PLAZO_VUELTA_S
    sin_base = 0
    for fila in vencidas:
        falta = fin - _reloj()
        if falta <= 0:
            break
        en_la_base = False
        try:
            _exigir_clave_propia(fila)
            if purga.puede_cambiar:
                en_la_base = True
                if not await _apartar(fabrica, fila.id, ahora):
                    continue
                en_la_base = False
            async with asyncio.timeout(min(PLAZO_ARCHIVO_S, falta)):
                estaba = await _borrar_archivo(almacen, fila)
            en_la_base = True
            quitada = await _quitar_fila(fabrica, fila.id)
        except Exception as error:
            # R2 caído, lento o que rechaza: la fila se queda. La base: se queda sin su archivo, o como
            # estaba si no se pudo ni apartar. Otra vuelta sigue donde ésta se quedó.
            vuelta.fallos[f"{type(error).__name__}{' de la base' if en_la_base else ''}"] += 1
            sin_base += en_la_base
            if sin_base == FALLOS_SEGUIDOS_DE_LA_BASE:
                return False
            continue
        sin_base = 0
        if quitada:
            vuelta.borradas += 1
            vuelta.ausentes += not estaba
    return True


def _anotar(purga: _Purga, vuelta: Vuelta) -> None:
    # Que falte uno es una vuelta que se cortó. Que falten todos es que se busca donde no es.
    donde_no_es = vuelta.ausentes >= 2 and vuelta.ausentes == vuelta.borradas
    log.log(
        logging.WARNING if vuelta.fallos or donde_no_es else logging.INFO,
        "%s de hace más de %d días: %d borradas, %s para otra vuelta%s%s",
        purga.nombre,
        purga.dias,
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
    log.info("importaciones sin confirmar que quedan: %s", detalle or "ninguna")
