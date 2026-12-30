"""Idempotencia de las escrituras que ve el personal y de las altas del panel (`Idempotency-Key`,
04_API_Spec §1.3; T-3.2, T-4.134 y T-4.141).

La tabla `clave_idempotencia` (03 §2.3) sustituye a Redis: cada respuesta 2xx de una escritura
con `Idempotency-Key` se guarda 24 h en `(ambito, clave)`; repetir la petición con la misma clave
devuelve la respuesta guardada con `Idempotent-Replay: true`, sin volver a ejecutar nada. Así una
repetición vale **aunque el estado haya cambiado entre tanto** (el comensal cerró su cuenta entre
el primer intento y el reintento: la repetición devuelve lo guardado, no un 409 nuevo).

- **`ambito`** separa a quién pertenece la clave: `orden_confirmar:<miembro_id>`. Dos comensales
  con la misma clave no se ven, y la de un comensal no sirve para otra ruta.
- **`clave`** es el SHA-256 en hexadecimal (64 caracteres) de la cabecera, nunca la cabecera: la
  columna admite 80 caracteres y lo que manda el cliente no llega a la base tal cual.
- Sólo se guardan las respuestas que **terminaron bien y cambiaron algo**: un 409 (orden vacía)
  o un 410 no se guardan, y el reintento con la misma clave se vuelve a evaluar; tampoco una
  clave nueva sobre una orden ya confirmada (no hizo nada). Cada ámbito guarda como mucho
  `MAX_CLAVES_POR_AMBITO` filas: al guardar se recortan las más viejas en la misma transacción.
- **Una clave es de un intento.** Mientras sea una de las `MAX_CLAVES_POR_AMBITO` últimas del
  comensal y tenga menos de 24 h, repetirla devuelve la respuesta guardada aunque la orden haya
  cambiado después (por ejemplo, tras deshacer) y no confirma nada; pasado eso (salió del
  recorte o venció) se trata como una petición nueva. Es la semántica estándar (misma clave,
  misma respuesta): el teléfono usa una clave nueva por intento y la anula tras deshacer, tras
  cualquier edición y tras un 4xx definitivo (T-3.5).
- **Agregar un platillo (`orden_agregar:<miembro_id>`, T-4.140) no guarda la respuesta**, sólo el
  id de la orden: la repetición no agrega y devuelve la orden como está ahora, porque el teléfono
  la pinta. Si lo agregado ya no sigue en pie (`orden._sigue_en_pie`), no es una repetición, y la
  clave se vuelve a guardar con `sustituye`. **Límite: también aquí son tres.** Con las respuestas
  de cuatro platillos perdidas, repetir el primero agrega otro. Basta con que llegue la respuesta de
  uno posterior para que no pase: enseña lo que ya quedó, y el teléfono deja de repetirlo.
- **Quien guarda ya serializa al dueño del ámbito** (confirmar toma `FOR UPDATE` de la sesión):
  busca la clave antes del candado (la repetición no espera ni comprueba nada) y **otra vez con el
  candado**, porque dos peticiones simultáneas con la misma clave pasan las dos la primera
  búsqueda; la segunda ve en la otra lo que confirmó la primera (READ COMMITTED).

**Las altas del panel (T-4.134) guardan ids, no la respuesta.** `crear_restaurante:<usuario_id>` guarda
`{"restaurante_id": …}` y `crear_mesas:<restaurante_id>`, `{"mesas": […]}`; al repetir se vuelve a leer. Ahí
no queda un código de mesa, un domicilio, un teléfono ni un correo, y un código regenerado entre los dos
intentos nunca vuelve a salir. Las serializan la fila de la cuenta y la del restaurante
(`operadores.dar_de_alta`, `mesas.dar_de_alta`), y **todo rechazo de la operación va después de la segunda
búsqueda**: así, quien recibe un 409 sabe que su intento no creó nada. Lo mismo, con la fila del restaurante
(T-4.141): `crear_categoria:<restaurante_id>` y `crear_platillo:<restaurante_id>`, `{"id": …}`
(`menu.dar_de_alta_*`), y `subir_carta:<restaurante_id>`, `{"importacion_id": …}` (`importaciones.dar_de_alta`,
donde además la ruta la busca otra vez antes de contestar cualquier rechazo: el archivo se lee sin candado).

**Quién podría abusar.** La clave la elige quien pide, pero el ámbito sale de su token: con la clave de otra
cuenta o de otro restaurante no se encuentra nada, y la respuesta es la de una clave nueva. Una fila sólo nace
junto con algo creado, así que una cuenta deja como mucho `MAX_CLAVES_POR_AMBITO` de restaurantes, más otras
tantas por cada restaurante suyo y cosa que se crea en él (`MAX_RESTAURANTES_POR_CUENTA`), con 100 ids la más grande
(`MAX_MESAS_POR_LLAMADA`). Duran 24 h.

**Purga** (03 §7: 24 h): una fila vencida no cuenta como repetición y se sobrescribe al guardar;
además `purgar_vencidas` las borra en lotes de `LOTE_PURGA` hasta terminar o agotar
`PLAZO_PURGA_SEGUNDOS`. La corren dos: quien escribe, después de su `commit()`, una vez por worker
cada `INTERVALO_PURGA` (1 h, `purga.toca()`), y el trabajo de fondo (`TrabajoPeriodico`), en cada
vuelta. Las altas del panel sólo cuentan con el segundo: un lote cancelado hace `rollback()` y caducaría lo
que la ruta todavía va a contestar. Sin él, además, con el restaurante cerrado nadie escribe y lo vencido se
quedaba: lo guardado puede repetir una nota para la cocina (T-4.108). Cada lote corre con `SET LOCAL statement_timeout` igual a lo que queda
del plazo (piso de `PISO_LOTE_MS`): un lote lento (un índice lleno de entradas muertas) se
cancela y el resto queda para la siguiente. Un fallo de la purga nunca tumba la escritura.

Sin FastAPI (regla dura 2): la ruta lee la cabecera y la pasa como texto.
"""

from __future__ import annotations

import hashlib
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import delete, select, text, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ClaveIdempotencia

log = logging.getLogger("carta.idempotencia")

VIGENCIA = timedelta(hours=24)  # 03 §2.3 y §7
INTERVALO_PURGA_SEGUNDOS = 3600.0  # 03 §7: purga horaria
LOTE_PURGA = 1000
# Tope de claves vivas por ámbito (revisión A1 de T-3.2). Una clave sólo se guarda cuando la
# petición cambió algo (confirmar: la orden pasó de `armando` a `confirmada`), así que cada fila es
# una ronda distinta del miembro; el teléfono sólo reintenta la última (o la penúltima, si se cruzó
# un reintento con una ronda nueva). Tres alcanzan y acotan la tabla aunque alguien confirme y
# deshaga en bucle: como mucho 3 filas por comensal y operación. Al agregar, cada fila es un
# platillo, y tres no alcanzan si se pierden cuatro respuestas seguidas (el límite, arriba).
MAX_CLAVES_POR_AMBITO = 3
# La purga vacía lo vencido en lotes hasta este plazo total; lo que quede, en la siguiente hora.
PLAZO_PURGA_SEGUNDOS = 2.0
# Ningún lote corre con menos de esto (un `statement_timeout` de 0 lo desactivaría).
PISO_LOTE_MS = 100
CANCELADA = "57014"  # query_canceled: el lote agotó su `statement_timeout`
CABECERA_REPETICION = "Idempotent-Replay"


def _ahora() -> datetime:
    return datetime.now(UTC)


def huella(clave: str) -> str:
    """SHA-256 en hexadecimal de la cabecera (64 caracteres; la columna admite 80)."""
    return hashlib.sha256(clave.encode("utf-8", "surrogatepass")).hexdigest()


def ambito(operacion: str, dueno: UUID) -> str:
    """`<operacion>:<uuid>`; con `orden_confirmar` mide 52 caracteres (la columna, 80)."""
    valor = f"{operacion}:{dueno}"
    if not operacion or len(valor) > 80:
        raise ValueError(f"ámbito inválido: {valor!r}")
    return valor


@dataclass(frozen=True)
class Guardada:
    estado_http: int
    respuesta: dict[str, Any]


async def buscar(
    sesion: AsyncSession, ambito_: str, clave: str, *, ahora: datetime | None = None
) -> Guardada | None:
    """La respuesta guardada para la clave (ya con su huella) si tiene menos de 24 h."""
    fila = (
        await sesion.execute(
            select(ClaveIdempotencia.estado_http, ClaveIdempotencia.respuesta).where(
                ClaveIdempotencia.ambito == ambito_,
                ClaveIdempotencia.clave == huella(clave),
                ClaveIdempotencia.creada_en > (ahora or _ahora()) - VIGENCIA,
            )
        )
    ).first()
    if fila is None:
        return None
    return Guardada(int(fila[0]), dict(fila[1]))


async def guardar(
    sesion: AsyncSession,
    ambito_: str,
    clave: str,
    estado_http: int,
    respuesta: dict[str, Any],
    *,
    sustituye: bool = False,
    ahora: datetime | None = None,
) -> None:
    """Guarda la respuesta en la transacción de quien llama (se confirma con su `commit()`). Una
    fila vencida con la misma clave se sobrescribe; una vigente no (quien llama ya la buscó con
    el candado, así que no debería haberla), salvo con `sustituye`: quien llama la vio con el
    candado y decidió que ya no vale."""
    momento = ahora or _ahora()
    sentencia = insert(ClaveIdempotencia).values(
        ambito=ambito_,
        clave=huella(clave),
        estado_http=estado_http,
        respuesta=respuesta,
        creada_en=momento,
    )
    await sesion.execute(
        sentencia.on_conflict_do_update(
            index_elements=[ClaveIdempotencia.ambito, ClaveIdempotencia.clave],
            set_={
                "estado_http": sentencia.excluded.estado_http,
                "respuesta": sentencia.excluded.respuesta,
                "creada_en": sentencia.excluded.creada_en,
            },
            where=None if sustituye else ClaveIdempotencia.creada_en <= momento - VIGENCIA,
        )
    )
    # Recorte del ámbito a las `MAX_CLAVES_POR_AMBITO` más recientes (revisión A1).
    recientes = (
        select(ClaveIdempotencia.clave)
        .where(ClaveIdempotencia.ambito == ambito_)
        .order_by(ClaveIdempotencia.creada_en.desc(), ClaveIdempotencia.clave)
        .limit(MAX_CLAVES_POR_AMBITO)
    )
    await sesion.execute(
        delete(ClaveIdempotencia)
        .where(
            ClaveIdempotencia.ambito == ambito_,
            ClaveIdempotencia.clave.not_in(recientes),
            # Nunca la que se acaba de guardar: `creada_en` sale del reloj de Python y, si
            # retrocede (NTP, réplicas desfasadas), la nueva quedaría como la más vieja (ronda 2).
            ClaveIdempotencia.clave != huella(clave),
        )
        .execution_options(synchronize_session=False)
    )


async def vaciar(sesion: AsyncSession, ambito_: str) -> None:
    """Quita lo guardado en un ámbito, en la transacción de quien llama. La fila se queda, con la
    respuesta en `{}` y su hora de siempre: dice que aquello pasó y ya no dice qué. Se va con la
    purga."""
    await sesion.execute(
        update(ClaveIdempotencia)
        .where(ClaveIdempotencia.ambito == ambito_)
        .values(respuesta={})
        .execution_options(synchronize_session=False)
    )


async def purgar(
    sesion: AsyncSession,
    *,
    ahora: datetime | None = None,
    lote: int = LOTE_PURGA,
    plazo_ms: int | None = None,
) -> int:
    """Borra hasta `lote` filas vencidas (por `idx_idempotencia_purga`). Confirma. Con
    `plazo_ms`, el lote corre con ese `statement_timeout` (un lote que se pasa lanza el error de
    cancelación y no borra nada)."""
    if plazo_ms is not None:
        await sesion.execute(
            text(f"SET LOCAL statement_timeout = {max(int(plazo_ms), PISO_LOTE_MS)}")
        )
    limite = (ahora or _ahora()) - VIGENCIA
    vencidas = (
        select(ClaveIdempotencia.ambito, ClaveIdempotencia.clave)
        .where(ClaveIdempotencia.creada_en <= limite)
        .order_by(ClaveIdempotencia.creada_en)
        .limit(lote)
        .with_for_update(skip_locked=True)
        .cte("vencidas")
        .prefix_with("MATERIALIZED")
    )
    resultado = await sesion.execute(
        delete(ClaveIdempotencia)
        .where(
            tuple_(ClaveIdempotencia.ambito, ClaveIdempotencia.clave).in_(
                select(vencidas.c.ambito, vencidas.c.clave)
            )
        )
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()
    return int(getattr(resultado, "rowcount", 0) or 0)


@dataclass
class TurnoDePurga:
    """Deja pasar una purga por worker cada `intervalo` segundos (la primera, enseguida)."""

    intervalo: float = INTERVALO_PURGA_SEGUNDOS
    reloj: Callable[[], float] = time.monotonic
    _siguiente: float = field(default=float("-inf"))

    def toca(self) -> bool:
        ahora = self.reloj()
        if ahora < self._siguiente:
            return False
        self._siguiente = ahora + self.intervalo
        return True


purga = TurnoDePurga()


async def purgar_si_toca(
    sesion: AsyncSession,
    *,
    plazo: float = PLAZO_PURGA_SEGUNDOS,
    lote: int = LOTE_PURGA,
    reloj: Callable[[], float] = time.monotonic,
) -> None:
    """Después del `commit()` de quien escribe: `purgar_vencidas` una vez por hora y por worker."""
    if purga.toca():
        await purgar_vencidas(sesion, plazo=plazo, lote=lote, reloj=reloj)


async def purgar_vencidas(
    sesion: AsyncSession,
    *,
    ahora: datetime | None = None,
    plazo: float = PLAZO_PURGA_SEGUNDOS,
    lote: int = LOTE_PURGA,
    reloj: Callable[[], float] = time.monotonic,
) -> None:
    """Lotes hasta vaciar lo vencido o agotar `plazo` (revisión A1). Cada lote lleva de
    `statement_timeout` lo que queda del plazo (ronda 2: el plazo sólo se miraba entre lotes y un
    lote lento lo rebasaba). Un fallo o una cancelación se registran y se deshacen; nunca suben a
    quien llama."""
    limite = reloj() + plazo
    borradas = 0
    try:
        while True:
            queda_ms = int((limite - reloj()) * 1000)
            n = await purgar(sesion, ahora=ahora, lote=lote, plazo_ms=queda_ms)
            borradas += n
            if n < lote or reloj() >= limite:
                break
    except DBAPIError as error:
        await sesion.rollback()
        codigo = getattr(error.orig, "sqlstate", None) or getattr(
            getattr(error.orig, "__cause__", None), "sqlstate", None
        )
        if codigo == CANCELADA:
            log.warning("idempotencia: la purga agotó su plazo; el resto, en la siguiente")
        else:
            log.exception("idempotencia: la purga falló; se reintenta en la siguiente")
        return
    except Exception:
        await sesion.rollback()
        log.exception("idempotencia: la purga falló; se reintenta en la siguiente")
        return
    if borradas:
        log.info("idempotencia: %d claves vencidas purgadas", borradas)
