"""Las fotos que ya nadie usa se borran de R2, 35 días después (T-4.44, 03 §2.8 y §7, tarjeta C6).

Sin FastAPI. Tres cosas: el libro (`foto_por_borrar`), lo que lo escribe (`app.services.assets`, al
subir, cambiar y quitar una foto) y lo que lo vacía (`borrar_pendientes`, un paso de
`sesion.TrabajoPeriodico`).

**Qué se borra.** Un archivo que **ningún platillo nombra**, activo o de baja: las fotos de un
platillo de baja se quedan, porque el dueño lo puede reactivar. Lo decide la base en el momento de
borrar, nunca la fila: una fila vieja sólo dice «revisa éste». Dos platillos con la misma foto
comparten archivo, y volver a subir la misma da la misma clave.

**Cuándo.** `PLAZO_DIAS` después de dejar de usarse: más de lo que dura el respaldo más viejo
(`RESPALDO_DIAS`, `deploy/respaldo/respaldar.sh`), para que quien restaure uno encuentre las fotos
que ese día se veían. `tests/integration/test_fotos_sin_uso.py` ata los dos números.

**Quién escribe el libro, y en qué orden.**

1. *Subir*: `reservar` anota los archivos **antes** de guardarlos en R2, en su propia transacción. Si
   el proceso muere o R2 falla a medias, ya están anotados.
2. *Confirmar*: en la transacción que cambia el platillo, `cambiar_de_archivos` anota los que deja y
   quita los que ahora usa. Quitar la foto es lo mismo sin nuevos.

**La carrera.** El trabajo decide borrar justo cuando alguien vuelve a subir la misma foto. Se
resuelve con el candado de la fila y el apartado (`borrando_desde`), que se confirma **antes** de
hablar con R2:

- Si quien sube llega primero, su fila queda con `desde` de ahora mismo: ya no está vencida. Con su
  transacción abierta, el trabajo la salta (`SKIP LOCKED`).
- Si el trabajo llega primero, la clave está apartada y nadie la vuelve a usar: `reservar` da otra
  (el mismo nombre con una terminación al azar), así que el borrado, llegue cuando llegue, no toca la
  foto nueva.

**Si el proceso muere.** Nunca se quita la fila antes que el archivo: entre los dos, la fila queda
apartada y otra vuelta la retoma a los `APARTADO` (volver a borrar en S3 no falla). Entre apartar y
borrar, igual. No hay momento en que el archivo exista y nadie lo sepa.

**La versión de antes no conoce el libro** (un rollback, o los minutos en que un despliegue tiene
las dos): puede volver a poner una foto con su fila vencida. Por eso, además de los platillos, cuenta
la fecha del archivo en R2: uno guardado dentro del plazo no se borra, diga lo que diga la fila.

**R2 caído o lento.** Ninguna conexión de la base espera a R2: se aparta, se suelta, se borra y se
vuelve a tomar una para quitar la fila. Cada archivo tiene su plazo, la vuelta entera otro, y al
primer fallo la vuelta se corta: lo que falló se retoma en la siguiente, y va detrás de lo que no se
ha intentado, así que un archivo que falla siempre no detiene a los demás.
"""

from __future__ import annotations

import asyncio
import logging
import re
import secrets
import time
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal, NamedTuple
from uuid import UUID

from sqlalchemy import ColumnElement, Row, and_, delete, exists, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import FotoPorBorrar, Platillo, Restaurante
from app.services.cache_menu import PurgadorCloudflare, cache_menu, purgador_desde_settings

if TYPE_CHECKING:
    from app.services.assets import Almacen  # `assets` importa este módulo

log = logging.getLogger("carta.fotos")

# Supuesto del brief: los 30 días del respaldo y 5 de margen.
PLAZO_DIAS = 35
PLAZO = timedelta(days=PLAZO_DIAS)

# Cuánto es del trabajo una clave apartada. Más que el peor borrado (`PLAZO_ARCHIVO_S`) y menos que
# lo que tarda en llegar la vuelta siguiente (`sesion.INTERVALO_CIERRE_SEGUNDOS`, 5 min): lo que
# falló se retoma en ella.
APARTADO = timedelta(minutes=4)

# Supuestos: caben en una sola purga de Cloudflare (100 direcciones, ADR-024) y en la vuelta.
MAX_POR_VUELTA = 30
PLAZO_VUELTA_S = 60.0
PLAZO_ARCHIVO_S = 30.0  # preguntar la fecha y borrar, los dos

Bucket = Literal["publico", "privado"]


class Archivo(NamedTuple):
    """Un objeto de R2. Se ordena por (bucket, clave): el orden en que todos toman las filas."""

    bucket: Bucket
    clave: str

    def con_otro_nombre(self) -> Archivo:
        raiz, _, extension = self.clave.rpartition(".")
        return Archivo(self.bucket, f"{raiz}-{secrets.token_hex(4)}.{extension}")


CARPETAS: dict[Bucket, str] = {"publico": "platillos", "privado": "originales"}


def archivo_en(bucket: Bucket, restaurante_id: UUID, valor: str | None) -> Archivo | None:
    """El archivo que nombra una columna. Las públicas guardan la dirección entera y no la clave: se
    busca la carpeta de ese restaurante dentro de ella, sin suponer el dominio."""
    patron = rf"(?:^|/)({CARPETAS[bucket]}/{restaurante_id}/[\w./-]+)$"
    clave = re.search(patron, valor or "", re.ASCII)
    if clave is None or ".." in clave[1]:
        return None
    return Archivo(bucket, clave[1])


def archivos_de(platillo: Platillo | Row[*tuple[Any, ...]]) -> set[Archivo]:
    """Los que nombra un platillo (o una fila con sus cuatro columnas y su restaurante)."""
    rid = platillo.restaurante_id
    publicas = (platillo.foto_url, platillo.foto_thumb_url, platillo.foto_detalle_url)
    nombrados = [archivo_en("publico", rid, url) for url in publicas]
    nombrados.append(archivo_en("privado", rid, platillo.foto_original_url))
    return {archivo for archivo in nombrados if archivo is not None}


# ---------------------------------------------------------------------------
# El libro
# ---------------------------------------------------------------------------


async def _anotar(
    sesion: AsyncSession, restaurante_id: UUID, archivos: Iterable[Archivo]
) -> set[Archivo]:
    """Anota cada archivo como sin uso desde ahora, sin confirmar, y regresa los que el trabajo ya
    apartó para borrar. De a uno y en orden: así dos subidas nunca se esperan en círculo. Aun el que
    está apartado queda bloqueado hasta el `commit`."""
    apartados: set[Archivo] = set()
    for archivo in sorted(set(archivos)):
        nueva = insert(FotoPorBorrar).values(
            bucket=archivo.bucket,
            clave=archivo.clave,
            restaurante_id=restaurante_id,
            desde=func.clock_timestamp(),
        )
        anotada = await sesion.scalar(
            nueva.on_conflict_do_update(
                index_elements=[FotoPorBorrar.bucket, FotoPorBorrar.clave],
                set_={"desde": nueva.excluded.desde},
                where=FotoPorBorrar.borrando_desde.is_(None),
            ).returning(FotoPorBorrar.clave)
        )
        if anotada is None:
            apartados.add(archivo)
    return apartados


async def reservar(
    sesion: AsyncSession, restaurante_id: UUID, archivos: Iterable[Archivo]
) -> dict[Archivo, Archivo]:
    """Antes de guardar nada en R2: anota los archivos, confirma (la conexión vuelve al pool) y dice
    con qué nombre guardar cada uno: el suyo, u otro si el trabajo está borrando el suyo."""
    pedidos = set(archivos)
    apartados = await _anotar(sesion, restaurante_id, pedidos)
    destinos = {a: a.con_otro_nombre() if a in apartados else a for a in pedidos}
    if apartados:
        await _anotar(sesion, restaurante_id, (destinos[a] for a in apartados))
    await sesion.commit()
    return destinos


async def cambiar_de_archivos(
    sesion: AsyncSession, restaurante_id: UUID, *, deja: set[Archivo], usa: set[Archivo]
) -> bool:
    """En la transacción que cambia el platillo (que ya lo tiene bloqueado) y sin confirmarla: lo que
    deja queda pendiente y lo que usa ya no. Lo que deja se anota aunque otro platillo lo use: eso lo
    mira el trabajo al borrar, no quien cambia una foto.

    `False` si algo de lo que va a usar está apartado: no se puede confirmar así."""
    apartados = await _anotar(sesion, restaurante_id, deja | usa)
    if apartados & usa:
        return False
    for archivo in sorted(usa):
        await sesion.execute(delete(FotoPorBorrar).where(_es(archivo)))
    return True


def _es(archivo: Archivo) -> ColumnElement[bool]:
    return and_(FotoPorBorrar.bucket == archivo.bucket, FotoPorBorrar.clave == archivo.clave)


# ---------------------------------------------------------------------------
# El trabajo
# ---------------------------------------------------------------------------


@dataclass
class Vuelta:
    """Lo que hizo una vuelta."""

    borrados: list[Archivo] = field(default_factory=list)
    en_uso: int = 0  # vencidos que alguien nombra: se quita la fila y el archivo se queda
    recientes: int = 0  # vencidos en el libro, pero guardados hace poco
    fallo: bool = False


class _Tomado(NamedTuple):
    archivo: Archivo
    en_uso: bool
    desde_reloj: float  # `_reloj()` de antes de apartarlo


_reloj = time.monotonic


def _alguien_lo_nombra(restaurante_id: UUID, clave: str) -> ColumnElement[bool]:
    """Un platillo de ese restaurante, activo o de baja, en cualquiera de sus columnas. También su
    logo, por si el dueño pegó ahí la dirección de una de sus fotos. Se busca la clave dentro del
    texto: ante la duda, no se borra."""
    platillo = or_(
        *(
            func.strpos(columna, clave) > 0
            for columna in (
                Platillo.foto_url,
                Platillo.foto_thumb_url,
                Platillo.foto_detalle_url,
                Platillo.foto_original_url,
            )
        )
    )
    return or_(
        exists().where(Platillo.restaurante_id == restaurante_id, platillo),
        exists().where(
            Restaurante.id == restaurante_id, func.strpos(Restaurante.logo_url, clave) > 0
        ),
    )


async def _tomar_uno(fabrica: async_sessionmaker[AsyncSession], ahora: datetime) -> _Tomado | None:
    """El siguiente vencido. Si nadie lo nombra queda apartado; si alguien lo nombra, su fila sobra:
    quien deje de usarlo lo vuelve a anotar."""
    desde_reloj = _reloj()
    async with fabrica() as sesion:
        # Esta sentencia sólo toma el candado. Si alguien lo nombra se lee en la siguiente, que ya ve
        # lo que confirmó quien tenía la fila.
        fila = (
            await sesion.execute(
                select(FotoPorBorrar.bucket, FotoPorBorrar.clave, FotoPorBorrar.restaurante_id)
                .where(
                    FotoPorBorrar.desde <= ahora - PLAZO,
                    or_(
                        FotoPorBorrar.borrando_desde.is_(None),
                        FotoPorBorrar.borrando_desde <= ahora - APARTADO,
                    ),
                )
                .order_by(
                    FotoPorBorrar.borrando_desde.asc().nulls_first(),
                    FotoPorBorrar.desde,
                    FotoPorBorrar.bucket,
                    FotoPorBorrar.clave,
                )
                .limit(1)
                .with_for_update(skip_locked=True)
            )
        ).one_or_none()
        if fila is None:
            return None
        archivo = Archivo(fila.bucket, fila.clave)
        en_uso = bool(
            await sesion.scalar(select(_alguien_lo_nombra(fila.restaurante_id, fila.clave)))
        )
        if en_uso:
            await sesion.execute(delete(FotoPorBorrar).where(_es(archivo)))
        else:
            await sesion.execute(
                update(FotoPorBorrar).where(_es(archivo)).values(borrando_desde=ahora)
            )
        await sesion.commit()
        return _Tomado(archivo, en_uso, desde_reloj)


async def _borrar_de_r2(almacen: Almacen, tomado: _Tomado, ahora: datetime) -> datetime | None:
    """Borra el archivo, salvo que lo hayan guardado dentro del plazo: entonces regresa cuándo. Sin
    ninguna conexión a la base tomada. Lanza lo que lance el almacén."""
    bucket, clave = tomado.archivo
    async with asyncio.timeout(PLAZO_ARCHIVO_S):
        guardado_en = await almacen.modificado_en(bucket, clave)
        if guardado_en is not None and guardado_en > ahora - PLAZO:
            return guardado_en
        # Si el proceso se quedó congelado, el apartado pudo vencer y la clave volver a usarse.
        if _reloj() - tomado.desde_reloj > APARTADO.total_seconds() / 2:
            raise TimeoutError
        # Aunque no lo encuentre: un bucket mal puesto también dice «no está», y ahí borrar falla.
        if bucket == "publico":
            await almacen.borrar_publico(clave)
        else:
            await almacen.borrar_privado(clave)
        return None


async def borrar_pendientes(
    fabrica: async_sessionmaker[AsyncSession],
    almacen: Almacen,
    *,
    ahora: datetime,
    purgador: PurgadorCloudflare | None = None,
) -> Vuelta:
    """Una vuelta: hasta `MAX_POR_VUELTA` archivos, de a uno. El docstring del módulo dice por qué
    va en este orden."""
    vuelta = Vuelta()
    fin = _reloj() + PLAZO_VUELTA_S
    for _ in range(MAX_POR_VUELTA):
        if _reloj() >= fin:
            break
        tomado = await _tomar_uno(fabrica, ahora)
        if tomado is None:
            break
        if tomado.en_uso:
            vuelta.en_uso += 1
            continue
        try:
            guardado_en = await _borrar_de_r2(almacen, tomado, ahora)
        except Exception as error:  # R2 caído, lento o que rechaza: queda apartado y se retoma
            vuelta.fallo = True
            log.warning(
                "no se pudo borrar una foto sin uso (%s, %s); se intenta en la vuelta siguiente",
                tomado.archivo.bucket,
                type(error).__name__,
            )
            break
        if guardado_en is None:
            vuelta.borrados.append(tomado.archivo)
        else:
            vuelta.recientes += 1
            await _posponer(fabrica, tomado.archivo, ahora, guardado_en)
    await _purgar_del_borde(almacen, vuelta.borrados, purgador)
    await _quitar_filas(fabrica, vuelta.borrados, ahora)
    if vuelta.borrados or vuelta.en_uso or vuelta.recientes:
        log.info(
            "fotos sin uso: %d archivos borrados, %d que alguien usa, %d guardados hace poco",
            len(vuelta.borrados),
            vuelta.en_uso,
            vuelta.recientes,
        )
    return vuelta


async def _posponer(
    fabrica: async_sessionmaker[AsyncSession],
    archivo: Archivo,
    ahora: datetime,
    guardado_en: datetime,
) -> None:
    async with fabrica() as sesion:
        await sesion.execute(
            update(FotoPorBorrar)
            .where(_es(archivo), FotoPorBorrar.borrando_desde == ahora)
            .values(desde=guardado_en, borrando_desde=None)
        )
        await sesion.commit()


async def _purgar_del_borde(
    almacen: Almacen, borrados: Sequence[Archivo], purgador: PurgadorCloudflare | None
) -> None:
    """Las variantes públicas llevan un año de caché: sin purga, el borde las seguiría sirviendo. Si
    falla se registra cuáles y se sigue: ya no están en R2."""
    claves = [a.clave for a in borrados if a.bucket == "publico"]
    purgador = purgador or cache_menu.purgador or purgador_desde_settings()
    if not claves or purgador is None:
        return
    if not await purgador.purgar(almacen.url_publica(clave) for clave in claves):
        log.warning("fotos borradas que el borde puede seguir sirviendo: %s", ", ".join(claves))


async def _quitar_filas(
    fabrica: async_sessionmaker[AsyncSession], borrados: Sequence[Archivo], ahora: datetime
) -> None:
    """Al final, y sólo las que siguen siendo de esta vuelta."""
    if not borrados:
        return
    async with fabrica() as sesion:
        for archivo in sorted(borrados):
            await sesion.execute(
                delete(FotoPorBorrar).where(_es(archivo), FotoPorBorrar.borrando_desde == ahora)
            )
        await sesion.commit()
