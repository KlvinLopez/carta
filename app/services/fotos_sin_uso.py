"""Las fotos que ya nadie usa se borran de R2, 35 días después (T-4.44, 03 §2.8 y §7, tarjeta C6).

Sin FastAPI. Tres cosas: el libro (`foto_por_borrar`), lo que lo escribe (`app.services.assets`, al
subir, cambiar y quitar una foto, y `operadores.actualizar_restaurante`, al cambiar el logo) y lo que
lo vacía (`borrar_pendientes`, un paso de `sesion.TrabajoPeriodico`).

**Qué se borra.** Un archivo que **nadie usa** (`Uso.nombra`, la única regla: la sigue también
`scripts/fotos_sin_dueno.py`). Lo usan los platillos de su restaurante, activos o de baja: las fotos
de un platillo de baja se quedan, porque el dueño lo puede reactivar. Y lo usa el logo de cualquier
restaurante: el dueño de dos puede pegar en uno la dirección de una foto del otro. Lo decide la base
en el momento de borrar, nunca la fila: una fila vieja sólo dice «revisa éste». Dos platillos con la
misma foto comparten archivo, y volver a subir la misma da la misma clave.

**Cuándo.** `PLAZO_DIAS` después de dejar de usarse: más de lo que dura el respaldo más viejo
(`RESPALDO_DIAS`, `deploy/respaldo/respaldar.sh`), para que quien restaure uno encuentre las fotos
que ese día se veían. `tests/integration/test_fotos_sin_uso.py` ata los dos números.

**Quién escribe el libro, y en qué orden.**

1. *Subir*: `reservar` anota los archivos **antes** de guardarlos en R2, en su propia transacción. Si
   el proceso muere o R2 falla a medias, ya están anotados.
2. *Confirmar*: en la transacción que cambia el platillo, `cambiar_de_archivos` anota los que deja y
   quita los que ahora usa. Quitar la foto es lo mismo sin nuevos.
3. *Cambiar o quitar el logo*: `dejar_logo` anota el archivo que deja, en esa misma transacción.

**La carrera.** El trabajo decide borrar justo cuando alguien vuelve a subir la misma foto. Se
resuelve con el candado de la fila y el apartado (`borrando_desde`), que se confirma **antes** de
hablar con R2:

- Si quien sube llega primero, su fila queda con `desde` de ahora mismo: ya no está vencida. Con su
  transacción abierta, el trabajo la salta (`SKIP LOCKED`).
- Si el trabajo llega primero, la clave está apartada y nadie la vuelve a usar mientras lo esté:
  `reservar` da otra (el mismo nombre con una terminación al azar), y el borrado no toca la foto nueva.

**Si el proceso muere.** Nunca se quita la fila antes que el archivo: entre los dos, la fila queda
apartada y otra vuelta la retoma a los `APARTADO` (volver a borrar en S3 no falla). Entre apartar y
borrar, igual. No hay momento en que el archivo exista y nadie lo sepa.

**La versión de antes no conoce el libro** (un rollback, o los minutos en que un despliegue tiene
las dos): puede volver a poner una foto con su fila vencida. Por eso, además de los platillos, cuenta
la fecha del archivo en R2: uno guardado dentro del plazo no se borra, diga lo que diga la fila.

**Lo que no cubre**, porque entre la última comprobación y el borrado no hay ningún candado con R2:

- un proceso congelado justo ahí más de `APARTADO`: otro termina con la fila, alguien vuelve a subir
  la foto con su nombre de siempre, y el congelado despierta y la borra;
- la versión de antes, que no mira el apartado, si vuelve a subir la foto entre la pregunta de la
  fecha y el borrado (sólo con filas ya vencidas: un rollback 35 días después de tener el libro);
- quien pega de logo la dirección de una foto que ya está apartada: se queda sin logo.

Y un rollback puede dejar una fila más vieja que el último uso. Un platillo deja una foto que otro, o
un logo, todavía usa, y queda su fila; la versión de antes quita ese último uso sin anotarlo; al
volver a ésta, pasados los 35 días de la fila, la foto se borra en la primera vuelta aunque se viera
el día anterior.

**Un restaurante no atrasa a los demás.** La vuelta va por turnos, un archivo de cada restaurante, y
quien tiene muchos usa lo que sobra. El orden entre restaurantes cambia en cada vuelta: aunque haya
más esperando que lugares, a todos les toca.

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
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal, NamedTuple
from urllib.parse import unquote
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Row,
    String,
    and_,
    cast,
    delete,
    func,
    literal,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.dialects.postgresql import UUID as UUID_PG
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker

from app.db.models import FotoPorBorrar, Platillo, Restaurante
from app.services.cache_menu import PurgadorCloudflare, purgador_desde_settings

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

    @property
    def restaurante_id(self) -> UUID | None:
        """El de su carpeta. `None` en un objeto que no pusimos nosotros."""
        try:
            return UUID(self.clave.split("/")[1])
        except (IndexError, ValueError):
            return None

    @property
    def huella(self) -> str:
        """El hash de su contenido. Es lo que se busca en los logos: las barras y los guiones de una
        dirección pueden venir codificados más de una vez. Un nombre sin hash va entero, para que uno
        corto no se parezca a cualquier dirección."""
        nombre = self.clave.rpartition("/")[2]
        hash_ = re.match(r"[0-9a-f]{32,}", nombre)
        return hash_[0] if hash_ else nombre


CARPETAS: dict[Bucket, str] = {"publico": "platillos", "privado": "originales"}

# Lo mismo que admite el almacén (`assets._validar_clave`) y el CHECK de la tabla (`0016`).
_NOMBRE = r"[a-z0-9][a-z0-9._-]*"
_UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"


def archivo_en(bucket: Bucket, restaurante_id: UUID, valor: str | None) -> Archivo | None:
    """El archivo que nombra una columna. Las públicas guardan la dirección entera y no la clave: se
    busca la carpeta de ese restaurante dentro de ella, sin suponer el dominio."""
    clave = re.search(rf"(?:^|/)({CARPETAS[bucket]}/{restaurante_id}(?:/{_NOMBRE})+)$", valor or "")
    if clave is None or ".." in clave[1]:
        return None
    return Archivo(bucket, clave[1])


def archivo_del_logo(logo_url: str | None) -> Archivo | None:
    """El archivo de fotos de Carta al que lleva un logo, de cualquier restaurante y aunque la
    dirección venga codificada o con algo detrás (`?v=2`). `None` si es una imagen de otro lado."""
    clave = re.search(rf"/({CARPETAS['publico']}/{_UUID}/{_NOMBRE})", unquote(logo_url or ""))
    return Archivo("publico", clave[1]) if clave and ".." not in clave[1] else None


def dueno_del_logo(logo_url: str | None) -> UUID | None:
    """El restaurante a cuyo nombre se anota ese logo al dejarlo. `None` si no hay nada que anotar."""
    archivo = archivo_del_logo(logo_url)
    return archivo.restaurante_id if archivo else None


def archivos_de(platillo: Platillo | Row[*tuple[Any, ...]]) -> set[Archivo]:
    """Los que nombra un platillo (o una fila con sus cuatro columnas y su restaurante)."""
    rid = platillo.restaurante_id
    publicas = (platillo.foto_url, platillo.foto_thumb_url, platillo.foto_detalle_url)
    nombrados = [archivo_en("publico", rid, url) for url in publicas]
    nombrados.append(archivo_en("privado", rid, platillo.foto_original_url))
    return {archivo for archivo in nombrados if archivo is not None}


# ---------------------------------------------------------------------------
# Quién usa un archivo
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Uso:
    """Lo que la base nombra en un momento, y la única regla para decidir si alguien usa un archivo."""

    platillos: Mapping[UUID, str]  # restaurante → sus direcciones y claves, una por renglón
    logos: str  # sus direcciones ya decodificadas, una por renglón

    def nombra(self, archivo: Archivo) -> bool:
        """Un platillo de su restaurante, en cualquiera de sus cuatro columnas, o el logo de
        **cualquier** restaurante. Se busca dentro del texto: ante la duda, no se borra."""
        suyo = archivo.restaurante_id
        de_sus_platillos = self.platillos.get(suyo, "") if suyo else ""
        return archivo.clave in de_sus_platillos or archivo.huella in self.logos

    def archivos(self) -> set[Archivo]:
        """Los que nombra: para saber si falta alguno. Para saber si alguien usa uno, `nombra`."""
        encontrados = {archivo_del_logo(logo) for logo in self.logos.splitlines()}
        for rid, textos in self.platillos.items():
            for texto in textos.splitlines():
                encontrados |= {archivo_en(bucket, rid, texto) for bucket in CARPETAS}
        return {archivo for archivo in encontrados if archivo is not None}


async def leer_uso(
    sesion: AsyncSession | AsyncConnection, restaurante_id: UUID | None = None
) -> Uso:
    """Todos los logos y los platillos de un restaurante, o de todos."""
    platillos = select(
        Platillo.restaurante_id,
        func.concat_ws(
            "\n",
            Platillo.foto_url,
            Platillo.foto_thumb_url,
            Platillo.foto_detalle_url,
            Platillo.foto_original_url,
        ),
    )
    if restaurante_id is not None:
        platillos = platillos.where(Platillo.restaurante_id == restaurante_id)
    textos: dict[UUID, list[str]] = {}
    for rid, nombra in await sesion.execute(platillos):
        textos.setdefault(rid, []).append(nombra)
    logos = await sesion.scalars(
        select(Restaurante.logo_url).where(Restaurante.logo_url.is_not(None))
    )
    return Uso(
        {rid: "\n".join(suyos) for rid, suyos in textos.items()},
        "\n".join(unquote(logo) for logo in logos if logo),
    )


# ---------------------------------------------------------------------------
# El libro
# ---------------------------------------------------------------------------


async def _anotar(
    sesion: AsyncSession, restaurante_id: UUID, archivos: Iterable[Archivo]
) -> set[Archivo]:
    """Anota cada archivo como sin uso desde ahora, sin confirmar, y regresa los que el trabajo ya
    apartó para borrar. De a uno y en orden: así dos subidas nunca se esperan en círculo. Aun el que
    está apartado queda bloqueado hasta el `commit`.

    La fila del restaurante se toma **antes** que cualquier archivo, con el mismo candado que pide la
    llave foránea. Ésa la toma al insertar, con el archivo ya en la mano, y ni la pide si el archivo ya
    estaba en la lista: si a la vez alguien dejaba de logo una de esas fotos y cambiaba la dirección,
    que cierra la fila hasta para las llaves foráneas, se esperaban entre sí (T-4.79)."""
    apartados: set[Archivo] = set()
    pedidos = sorted(set(archivos))
    if not pedidos:
        return apartados
    await sesion.execute(
        select(Restaurante.id)
        .where(Restaurante.id == restaurante_id)
        .with_for_update(read=True, key_share=True)
    )
    for archivo in pedidos:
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


async def dejar_logo(sesion: AsyncSession, logo_url: str | None) -> None:
    """En la transacción que cambia o quita el logo de un restaurante, y sin confirmarla: si el que
    deja era una foto de Carta, sus 35 días empiezan hoy. Va a nombre del restaurante de la carpeta,
    que puede ser otro, si existe: la dirección se pegó a mano."""
    archivo = archivo_del_logo(logo_url)
    if archivo is None:
        return
    dueno = select(Restaurante.id).where(Restaurante.id == archivo.restaurante_id)
    if (restaurante_id := await sesion.scalar(dueno)) is not None:
        await _anotar(sesion, restaurante_id, [archivo])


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
    restaurante_id: UUID
    en_uso: bool
    desde_reloj: float  # `_reloj()` de antes de apartarlo


_reloj = time.monotonic


async def _tomar_uno(
    fabrica: async_sessionmaker[AsyncSession], ahora: datetime, turnos: Sequence[UUID]
) -> _Tomado | None:
    """El siguiente vencido. Si nadie lo usa queda apartado; si alguien lo usa, su fila sobra: quien
    deje de usarlo lo vuelve a anotar. `turnos` es de quién fue cada archivo de esta vuelta."""
    desde_reloj = _reloj()
    ya_le_toco = func.cardinality(
        func.array_positions(literal(list(turnos), ARRAY(UUID_PG)), FotoPorBorrar.restaurante_id)
    )
    # Al azar, pero fijo dentro de la vuelta.
    sorteo = func.md5(func.concat(cast(FotoPorBorrar.restaurante_id, String), ahora.isoformat()))
    async with fabrica() as sesion:
        # Esta sentencia sólo toma el candado. Quién lo usa se lee en las siguientes, que ya ven lo
        # que confirmó quien tenía la fila.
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
                    ya_le_toco,
                    sorteo,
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
        en_uso = (await leer_uso(sesion, fila.restaurante_id)).nombra(archivo)
        if en_uso:
            await sesion.execute(delete(FotoPorBorrar).where(_es(archivo)))
        else:
            await sesion.execute(
                update(FotoPorBorrar).where(_es(archivo)).values(borrando_desde=ahora)
            )
        await sesion.commit()
        return _Tomado(archivo, fila.restaurante_id, en_uso, desde_reloj)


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
    turnos: list[UUID] = []
    fin = _reloj() + PLAZO_VUELTA_S
    for _ in range(MAX_POR_VUELTA):
        if _reloj() >= fin:
            break
        tomado = await _tomar_uno(fabrica, ahora, turnos)
        if tomado is None:
            break
        turnos.append(tomado.restaurante_id)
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
    falla, o no hay con qué purgar, se registra cuáles y se sigue: ya no están en R2."""
    claves = [a.clave for a in borrados if a.bucket == "publico"]
    if not claves:
        return
    purgador = purgador or purgador_desde_settings()
    if purgador is None or not await purgador.purgar(map(almacen.url_publica, claves)):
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
