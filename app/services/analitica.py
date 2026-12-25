"""Analítica del piloto (T-2.3, US-24, 01 §7; en dos tablas desde T-4.28, ADR-022).

- **La visita y el conteo** (AC-24.1): cada lote del teléfono suma, en una sola transacción, a
  la visita de su miembro en cada día del restaurante (`visita_analitica`: veces que abrió el
  menú, abrió un platillo, buscó y filtró, y la familia del navegador) y a las vistas de cada
  platillo ese día (`conteo_platillo_dia`). El día es el de la `zona_horaria` del restaurante,
  no el UTC: «hoy» y «la semana» del resumen son los de su servicio.
- **Sin IP ni huella de IP** (AC-24.2, B8): la analítica no lee la IP ni llama a `hash_ip`
  (que siguen usando `aparatos` y `entrada` para la red del local, fuera del ADR-022). Sin
  identificadores publicitarios.
- **Familia del navegador**, nunca el *user agent* completo: un valor de la lista cerrada
  `FAMILIAS` (`models.FAMILIAS_NAVEGADOR`, la que admite el CHECK), así ningún texto del cliente
  llega a la fila.
- **Un lote repetido no cuenta dos veces** (ADR-022 punto 5): con `lote_id`, la primera
  sentencia que escribe es la del lote (`lote_analitica`, por miembro); un repetido de las
  últimas 24 h se descarta (y deja una línea `LOTE_REPETIDO` en el log, que cuenta los
  descartes). Dos copias a la vez en dos workers: la segunda espera en el índice único a que la
  primera confirme y se descarta; si la primera falla, la segunda cuenta. Sin `lote_id` (la
  pestaña con el JS de antes, durante una versión, ADR-016) cuenta cada vez.
- **Un platillo cuenta una vez por minuto y comensal** (ronda 1 de revisión, I4): la misma regla
  que `cola.ts`, ahora también en el servidor, porque «los más vistos» no se puede limpiar
  después (el conteo no guarda quién): un `dish_view` del mismo miembro y platillo cuenta como
  mucho una vez cada `VENTANA_VISTA_S`, también dentro del mismo lote, y el que sobra se descarta
  entero (ni visita ni conteo). La ventana vive **en la memoria de cada worker**
  (`vistas_recientes`, como era `scan_por_miembro`), así que con N workers un comensal suma como
  mucho N por minuto; está acotada a `MAX_VISTAS_RECORDADAS` pares (al pasarse, olvida el más
  viejo). Se mide con la hora del servidor al decidir, no con la del teléfono.
- **Sólo cuenta quien está en la mesa**: un miembro `retirado` o de una sesión que ya no está
  viva (`sesion.ESTADOS_VIVOS`) no suma nada; un `flotante` sí, porque todavía lee la mesa
  (`sesion.exigir_lugar`).
- **Dos lotes a la vez suman bien y no se traban**: cada suma es un `INSERT … ON CONFLICT DO
  UPDATE` sobre la fila (nunca leer y escribir), y todas las transacciones toman las filas en el
  mismo orden (el lote, las visitas por día y los conteos por platillo y día): dos lotes del
  mismo comensal, o del mismo platillo desde dos mesas, esperan uno al otro unos milisegundos y
  nunca se bloquean en círculo. Los contadores saturan en su tope en vez de fallar.
- **Un fallo de analítica nunca tumba la petición** (04_API_Spec §2.6): `registrar_lote` atrapa
  cualquier error de la base, deshace sólo lo suyo, lo anota en el log (sin datos del comensal)
  y regresa. Lo llama una ruta que no escribe nada más.
- **Ni por latencia ni por conexiones** (revisión de T-2.3, A1): cada escritura corre con
  `lock_timeout` de 1 s y `statement_timeout` de 1.5 s en su transacción (`SET LOCAL`), y
  como mucho `MAX_ESCRITURAS_SIMULTANEAS` a la vez por worker; si están ocupadas, lo nuevo se
  descarta sin esperar. Con una tabla bloqueada (una migración, un `VACUUM FULL`) la analítica
  nunca ocupa más que ese puñado de conexiones del pool ni retrasa la ruta más de ~1 s.
- **Retención** (03 §7, ADR-022 punto 6): `purgar_visitas` y `purgar_conteos` borran lo de más
  de 24 meses (contados en la zona de cada restaurante) y `purgar_lotes` los lotes de más de
  24 h; son pasos de `sesion.TrabajoPeriodico`, cada uno con su guarda.

El teléfono sólo manda `menu_view`, `dish_view`, `search` y `filter` (`app/schemas/eventos.py`).
El servidor ya no escribe `scan`: la entrada a la mesa está en `miembro_sesion` (ADR-022 punto 3).
`evento_analitica` ya no se escribe (se retira una versión después).
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
import time
from collections import OrderedDict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import BigInteger, Integer, cast, func, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models import (
    FAMILIAS_NAVEGADOR,
    ConteoPlatilloDia,
    LoteAnalitica,
    MiembroSesion,
    Platillo,
    Restaurante,
    SesionGrupal,
    VisitaAnalitica,
)

# `sesion` importa este módulo (sus purgas son pasos de `TrabajoPeriodico`): sólo se leen sus
# constantes al llamar, nunca al importar.
from app.services import sesion as servicio_sesion

log = logging.getLogger("carta.analitica")

# La hora del teléfono se acota a la del servidor: nunca en el futuro ni antes de lo que dura
# lo que duraba el token de invitado antes de T-3.12 (6 h).
ANTIGUEDAD_MAXIMA = timedelta(hours=6)
LARGO_MAXIMO_USER_AGENT = 512
MAX_ESCRITURAS_SIMULTANEAS = 2  # por worker
LOCK_TIMEOUT = "1s"
STATEMENT_TIMEOUT = "1500ms"
# Cuánto se recuerda un lote para descartar su repetición (ADR-022 punto 5).
VIGENCIA_LOTE = timedelta(hours=24)
# Cuánto se guardan la visita y el conteo (B9: 24 meses en la v1, 03 §7).
MESES_DE_HISTORIA = 24
# El restaurante sin una zona válida cuenta en la de la Ciudad de México (como
# `comanda.inicio_del_dia`): la columna nace con ella y el panel sólo admite zonas IANA.
ZONA_POR_OMISION = "America/Mexico_City"
# Topes de los contadores: `smallint` en la visita, `integer` en el conteo.
TOPE_VECES = 32767
TOPE_VISTAS = 2147483647

FAMILIAS = FAMILIAS_NAVEGADOR

# Un `dish_view` por miembro y platillo en esta ventana (la de `cola.ts`, `VENTANA_DISH_VIEW_MS`).
VENTANA_VISTA_S = 60.0
# Pares (miembro, platillo) recordados por worker. [supuesto] Cada par vive un minuto: 20,000
# son más de 300 comensales abriendo un platillo nuevo cada segundo en un solo worker. Con el
# tope lleno pesa 2.79 MB (medido con `tracemalloc` en Python 3.12, 04 §11, ronda 1 de T-4.28).
MAX_VISTAS_RECORDADAS = 20_000
_PURGA_POR_LOTE = 64

# Qué contador de la visita mueve cada tipo de evento del teléfono.
_CONTADOR_DE = {
    "menu_view": "veces_menu",
    "dish_view": "veces_platillo",
    "search": "veces_busqueda",
    "filter": "veces_filtro",
}
_CONTADORES = tuple(_CONTADOR_DE.values())

_BOT = re.compile(r"bot|crawl|spider|slurp|curl|wget|python|httpx|headless|lighthouse|k6/", re.I)


@dataclass(frozen=True)
class EventoCliente:
    tipo: str
    platillo_id: UUID | None = None
    ocurrido_en: datetime | None = None


class _Turnos:
    """Cupo de escrituras de analítica en curso en este worker. Sin `await` entre mirar y
    tomar: dos corrutinas no se cuelan."""

    def __init__(self, maximo: int) -> None:
        self.maximo = maximo
        self.en_curso = 0

    def tomar(self) -> bool:
        if self.en_curso >= self.maximo:
            return False
        self.en_curso += 1
        return True

    def soltar(self) -> None:
        self.en_curso -= 1


turnos = _Turnos(MAX_ESCRITURAS_SIMULTANEAS)


class _VistasRecientes:
    """Cuándo contó, en este worker, el último `dish_view` de cada (miembro, platillo).

    Por orden del último que contó: el primero es el más viejo y se olvida en cuanto pasa su
    ventana (o si hay más de `maximo`). Decidir y anotar van sin `await` en medio: dos lotes del
    mismo comensal en el mismo worker no cuentan el mismo platillo dos veces."""

    def __init__(
        self,
        ventana: float = VENTANA_VISTA_S,
        *,
        maximo: int = MAX_VISTAS_RECORDADAS,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.ventana = ventana
        self.maximo = maximo
        self.reloj = reloj
        self._cuando: OrderedDict[bytes, float] = OrderedDict()

    def __len__(self) -> int:
        return len(self._cuando)

    def vaciar(self) -> None:
        self._cuando.clear()

    def contar(self, miembro_id: UUID, platillo_id: UUID) -> bool:
        """`True` (y lo anota) si este `dish_view` cuenta; `False` si el mismo miembro ya contó
        ese platillo dentro de la ventana."""
        ahora = self.reloj()
        for _ in range(_PURGA_POR_LOTE):
            if not self._cuando:
                break
            if next(iter(self._cuando.values())) > ahora - self.ventana:
                break
            self._cuando.popitem(last=False)
        clave = miembro_id.bytes + platillo_id.bytes
        ultimo = self._cuando.get(clave)
        if ultimo is not None and ahora - ultimo < self.ventana:
            return False
        self._cuando[clave] = ahora
        self._cuando.move_to_end(clave)
        while len(self._cuando) > self.maximo:
            self._cuando.popitem(last=False)
        return True

    def olvidar(self, miembro_id: UUID, platillo_id: UUID) -> None:
        """Deshace un `contar` que no llegó a la base (el lote falló o estaba repetido): si no,
        la copia de un lote que falló perdería sus platillos. Basta con quitar la marca: sólo se
        anotó porque la anterior, si la había, ya había vencido."""
        self._cuando.pop(miembro_id.bytes + platillo_id.bytes, None)


vistas_recientes = _VistasRecientes()


async def _con_plazo(sesion: AsyncSession) -> None:
    """Plazos de la transacción que empieza (se van con su `commit()` o `rollback()`): los dos
    en un solo viaje (`set_config(…, true)` es `SET LOCAL`)."""
    await sesion.execute(
        text(
            "SELECT set_config('lock_timeout', :bloqueo, true), "
            "set_config('statement_timeout', :sentencia, true)"
        ),
        {"bloqueo": LOCK_TIMEOUT, "sentencia": STATEMENT_TIMEOUT},
    )


def _ahora() -> datetime:
    return datetime.now(UTC)


# La huella de una IP con la sal del día (T-2.3). Desde T-4.28 la analítica no la usa (ADR-022
# punto 4); la siguen usando la red de un aparato (`aparatos`) y la ventana de la variante
# cómoda (`entrada`), que quedan fuera del ADR-022 («Fuera de este ADR»). Su resultado no cambia.
def sal_del_dia(dia: date) -> bytes:
    return hmac.new(
        settings.SECRET_KEY.encode(), f"carta:ip_hash:{dia.isoformat()}".encode(), hashlib.sha256
    ).digest()


def hash_ip(ip: str | None, *, dia: date) -> str | None:
    """64 caracteres hexadecimales; `None` sin IP."""
    if not ip:
        return None
    return hmac.new(sal_del_dia(dia), ip.encode(), hashlib.sha256).hexdigest()


def familia_user_agent(user_agent: str | None) -> str | None:
    """Una de `FAMILIAS`, o `None` sin cabecera."""
    if not user_agent:
        return None
    ua = user_agent[:LARGO_MAXIMO_USER_AGENT]
    if _BOT.search(ua):
        return "bot"
    if "SamsungBrowser" in ua:
        return "samsung"
    if re.search(r"iPhone|iPad|iPod", ua):
        if "CriOS" in ua:
            return "ios-chrome"
        if "FxiOS" in ua:
            return "ios-firefox"
        return "ios-safari" if "Safari/" in ua else "ios-otro"
    if "Android" in ua:
        if "Firefox/" in ua:
            return "android-firefox"
        if "EdgA/" in ua:
            return "android-edge"
        return "android-chrome" if "Chrome/" in ua else "android-otro"
    if "Edg/" in ua:
        return "edge"
    if "Firefox/" in ua:
        return "firefox"
    if "Chrome/" in ua:
        return "chrome"
    if "Safari/" in ua:
        return "safari"
    return "otro"


def acotar_hora(ocurrido_en: datetime | None, ahora: datetime) -> datetime:
    if ocurrido_en is None:
        return ahora
    if ocurrido_en.tzinfo is None:
        ocurrido_en = ocurrido_en.replace(tzinfo=UTC)
    return max(min(ocurrido_en, ahora), ahora - ANTIGUEDAD_MAXIMA)


def zona_de(nombre: str | None) -> ZoneInfo:
    """La zona de un restaurante, o la de por omisión si falta o Python no la conoce: un dato roto no deja a
    nadie sin su día ni sin sus avisos."""
    try:
        return ZoneInfo(nombre or ZONA_POR_OMISION)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(ZONA_POR_OMISION)


def dia_del_restaurante(momento: datetime, zona: str | None) -> date:
    """El día de `momento` en la zona del restaurante (ADR-022 punto 1)."""
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=UTC)
    return momento.astimezone(zona_de(zona)).date()


def hace_meses(dia: date, meses: int) -> date:
    """El mismo día `meses` atrás; el 29 de febrero de un año sin él pasa al 28 (y el 31, al
    último día de un mes más corto)."""
    total = dia.year * 12 + (dia.month - 1) - meses
    anio, mes = divmod(total, 12)
    mes += 1
    for ultimo in (31, 30, 29, 28):
        try:
            return date(anio, mes, min(dia.day, ultimo))
        except ValueError:
            continue
    raise AssertionError("inalcanzable: todo mes tiene 28 días")


async def _fallo(sesion: AsyncSession, que: str, error: Exception) -> None:
    try:
        await sesion.rollback()
    except Exception:  # noqa: BLE001 — la conexión puede estar rota: no hay nada más que hacer
        pass
    # Sólo la clase del error: el mensaje de la base podría llevar valores de la fila.
    log.warning(
        "analítica: no se registró %s (%s)",
        que,
        type(error).__name__,
        extra={"codigo": "ANALITICA_FALLIDA"},
    )


@dataclass
class Sumas:
    """Lo que un lote suma: por día, los contadores de la visita; por platillo y día, las
    vistas. `contados` es cuántos eventos del lote cuentan."""

    visitas: dict[date, dict[str, int]]
    vistas: dict[tuple[UUID, date], int]
    contados: int


def sumar(
    eventos: Sequence[EventoCliente],
    validos: set[UUID],
    *,
    zona: str | None,
    ahora: datetime,
    cuenta_vista: Callable[[UUID], bool] = lambda _platillo: True,
) -> Sumas:
    """Agrupa el lote (una fila de `ON CONFLICT` no se toca dos veces en una sentencia).

    `dish_view` sólo cuenta con un platillo de `validos` (del restaurante) y si `cuenta_vista`
    lo deja (la ventana de un minuto por comensal); si no, el evento se descarta entero (tampoco
    suma a la visita). Los demás tipos no llevan platillo.
    """
    visitas: dict[date, dict[str, int]] = {}
    vistas: dict[tuple[UUID, date], int] = {}
    contados = 0
    for evento in eventos:
        contador = _CONTADOR_DE.get(evento.tipo)
        if contador is None:
            continue
        platillo_id = evento.platillo_id if evento.tipo == "dish_view" else None
        if evento.tipo == "dish_view" and (
            platillo_id is None or platillo_id not in validos or not cuenta_vista(platillo_id)
        ):
            continue
        dia = dia_del_restaurante(acotar_hora(evento.ocurrido_en, ahora), zona)
        visita = visitas.setdefault(dia, dict.fromkeys(_CONTADORES, 0))
        visita[contador] += 1
        if platillo_id is not None:
            vistas[(platillo_id, dia)] = vistas.get((platillo_id, dia), 0) + 1
        contados += 1
    return Sumas(visitas, vistas, contados)


async def _zona_del_miembro(
    sesion: AsyncSession, *, restaurante_id: UUID, sesion_id: UUID, miembro_id: UUID
) -> tuple[bool, str | None]:
    """Si el miembro es de la sesión y la sesión del restaurante (los tres del token), el
    miembro sigue en la mesa (no `retirado`) y la sesión sigue viva; y la zona del restaurante.
    Una sola lectura."""
    fila = (
        await sesion.execute(
            select(Restaurante.zona_horaria)
            .join(SesionGrupal, SesionGrupal.restaurante_id == Restaurante.id)
            .join(MiembroSesion, MiembroSesion.sesion_id == SesionGrupal.id)
            .where(
                MiembroSesion.id == miembro_id,
                SesionGrupal.id == sesion_id,
                Restaurante.id == restaurante_id,
                MiembroSesion.estado != "retirado",
                SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
            )
        )
    ).first()
    if fila is None:
        return False, None
    return True, fila[0]


async def _lote_nuevo(sesion: AsyncSession, *, miembro_id: UUID, lote_id: UUID) -> bool:
    """Anota el lote; `False` si ya llegó en las últimas 24 h. Uno que llegó antes y la purga
    no ha borrado vuelve a contar (se renueva su hora): la protección es de 24 h, no más."""
    nuevo = pg_insert(LoteAnalitica).values(miembro_id=miembro_id, lote_id=lote_id)
    sentencia = nuevo.on_conflict_do_update(
        index_elements=[LoteAnalitica.miembro_id, LoteAnalitica.lote_id],
        set_={"recibido_en": func.now()},
        where=LoteAnalitica.recibido_en < func.now() - VIGENCIA_LOTE,
    ).returning(LoteAnalitica.lote_id)
    return (await sesion.execute(sentencia)).first() is not None


def _saturar(columna: Any, sumando: Any, tipo: Any, tope: int) -> Any:
    """`LEAST(columna + sumando, tope)` en un tipo más ancho: la suma nunca desborda."""
    return func.least(cast(columna, tipo) + sumando, tope)


def _upsert_visitas() -> Any:
    """La suma a la visita, sin valores: las filas viajan como parámetros (ronda 1, I3). Así la
    sentencia es la misma en cada lote y SQLAlchemy la compila una vez por proceso; con
    `.values(filas)` no tiene llave de caché y se compilaba en cada lote."""
    # La tabla (Core) y no el modelo: con el modelo, `execute(sentencia, filas)` tomaría el
    # camino de inserción masiva del ORM, que quita las columnas en `None` y agrupa las filas.
    sentencia = pg_insert(VisitaAnalitica.metadata.tables[VisitaAnalitica.__tablename__])
    nueva = sentencia.excluded
    return sentencia.on_conflict_do_update(
        index_elements=[VisitaAnalitica.miembro_id, VisitaAnalitica.dia],
        set_={
            **{
                contador: _saturar(
                    getattr(VisitaAnalitica, contador),
                    getattr(nueva, contador),
                    Integer,
                    TOPE_VECES,
                )
                for contador in _CONTADORES
            },
            # La primera familia del día se queda.
            "familia_navegador": func.coalesce(
                VisitaAnalitica.familia_navegador, nueva.familia_navegador
            ),
        },
    )


def _upsert_vistas() -> Any:
    """La suma al conteo, sin valores (como `_upsert_visitas`)."""
    sentencia = pg_insert(ConteoPlatilloDia.metadata.tables[ConteoPlatilloDia.__tablename__])
    return sentencia.on_conflict_do_update(
        index_elements=[ConteoPlatilloDia.platillo_id, ConteoPlatilloDia.dia],
        set_={
            "vistas": _saturar(
                ConteoPlatilloDia.vistas, sentencia.excluded.vistas, BigInteger, TOPE_VISTAS
            )
        },
    )


UPSERT_VISITAS = _upsert_visitas()
UPSERT_VISTAS = _upsert_vistas()


async def _sumar_visitas(
    sesion: AsyncSession, *, miembro_id: UUID, sumas: Sumas, familia: str | None
) -> None:
    # Ordenadas por día: el orden de los candados (docstring del módulo). Con varias filas es un
    # solo `executemany` de asyncpg (un viaje, en tubería) que las escribe en este orden.
    filas = [
        {"miembro_id": miembro_id, "dia": dia, "familia_navegador": familia, **contadores}
        for dia, contadores in sorted(sumas.visitas.items())
    ]
    await sesion.execute(UPSERT_VISITAS, filas)


async def _sumar_vistas(sesion: AsyncSession, *, restaurante_id: UUID, sumas: Sumas) -> None:
    filas = [
        {"platillo_id": platillo_id, "dia": dia, "restaurante_id": restaurante_id, "vistas": n}
        for (platillo_id, dia), n in sorted(sumas.vistas.items())
    ]
    await sesion.execute(UPSERT_VISTAS, filas)


async def registrar_lote(
    sesion: AsyncSession,
    *,
    restaurante_id: UUID,
    sesion_id: UUID,
    miembro_id: UUID,
    eventos: Sequence[EventoCliente],
    user_agent: str | None,
    lote_id: UUID | None = None,
    ahora: datetime | None = None,
) -> int:
    """Suma el lote del teléfono a la visita y al conteo; regresa cuántos eventos contaron (0
    si falló, si el lote estaba repetido o si nada contaba). Nunca lanza.

    - El restaurante, la sesión y el miembro salen del token (nunca del cliente): si el miembro
      no es de esa sesión o la sesión no es de ese restaurante, no se guarda nada.
    - `dish_view` sólo con un `platillo_id` del mismo restaurante (activo o no: el teléfono
      pudo abrirlo antes de la baja); si no, ese evento se descarta.
    - El orden de las escrituras (lote, visitas por día, conteos por platillo y día) es el mismo
      en toda transacción: ver el docstring del módulo.
    """
    momento = ahora or _ahora()
    anotadas: list[UUID] = []  # platillos que este lote anotó en `vistas_recientes`

    def cuenta_vista(platillo_id: UUID) -> bool:
        if not vistas_recientes.contar(miembro_id, platillo_id):
            return False
        anotadas.append(platillo_id)
        return True

    def olvidar_anotadas() -> None:
        for platillo_id in anotadas:
            vistas_recientes.olvidar(miembro_id, platillo_id)

    if not turnos.tomar():
        # Sin ids del comensal: sólo que se perdió un lote y por qué (ronda 1).
        log.warning(
            "analítica: lote descartado, cupo de escrituras lleno",
            extra={"codigo": "ANALITICA_DESCARTADA"},
        )
        return 0
    try:
        await _con_plazo(sesion)
        es_suyo, zona = await _zona_del_miembro(
            sesion, restaurante_id=restaurante_id, sesion_id=sesion_id, miembro_id=miembro_id
        )
        if not es_suyo:
            await sesion.rollback()
            return 0
        pedidos = {e.platillo_id for e in eventos if e.tipo == "dish_view" and e.platillo_id}
        validos: set[UUID] = set()
        if pedidos:
            validos = set(
                await sesion.scalars(
                    select(Platillo.id).where(
                        Platillo.restaurante_id == restaurante_id, Platillo.id.in_(pedidos)
                    )
                )
            )
        # La ventana decide y anota sin `await` en medio; lo anotado se olvida si el lote no
        # se confirma.
        sumas = sumar(eventos, validos, zona=zona, ahora=momento, cuenta_vista=cuenta_vista)
        if sumas.contados == 0:
            await sesion.rollback()
            return 0
        if lote_id is not None and not await _lote_nuevo(
            sesion, miembro_id=miembro_id, lote_id=lote_id
        ):
            await sesion.rollback()
            olvidar_anotadas()
            log.info("analítica: lote repetido descartado", extra={"codigo": "LOTE_REPETIDO"})
            return 0
        await _sumar_visitas(
            sesion,
            miembro_id=miembro_id,
            sumas=sumas,
            familia=familia_user_agent(user_agent),
        )
        if sumas.vistas:
            await _sumar_vistas(sesion, restaurante_id=restaurante_id, sumas=sumas)
        await sesion.commit()
    except Exception as error:  # noqa: BLE001 — regla de 04_API_Spec §2.6
        olvidar_anotadas()
        await _fallo(sesion, "un lote de eventos", error)
        return 0
    finally:
        turnos.soltar()
    return sumas.contados


# ---------------------------------------------------------------------------
# Retención (03 §7, ADR-022 punto 6): pasos de `sesion.TrabajoPeriodico`
# ---------------------------------------------------------------------------


async def _cortes_por_zona(sesion: AsyncSession, ahora: datetime) -> list[tuple[str, date]]:
    """Por cada zona de los restaurantes, el primer día que se conserva: hoy en esa zona menos
    24 meses. Lo de un día anterior se borra."""
    zonas = await sesion.scalars(select(Restaurante.zona_horaria).distinct())
    return [
        (zona, hace_meses(dia_del_restaurante(ahora, zona), MESES_DE_HISTORIA)) for zona in zonas
    ]


async def purgar_visitas(sesion: AsyncSession, *, lote: int, ahora: datetime | None = None) -> int:
    """Borra hasta `lote` visitas de más de 24 meses (en la zona de su restaurante); regresa
    cuántas. Las filas tomadas por otra transacción se saltan (`SKIP LOCKED`) y la CTE va
    `MATERIALIZED`: un `LIMIT` dentro de `IN` se reevaluaría (lección de `cerrar_huerfanas`)."""
    borradas = 0
    for zona, corte in await _cortes_por_zona(sesion, ahora or _ahora()):
        if borradas >= lote:
            break
        resultado = await sesion.execute(
            text(
                "WITH viejas AS MATERIALIZED ("
                "  SELECT v.miembro_id, v.dia FROM visita_analitica v"
                "  JOIN miembro_sesion m ON m.id = v.miembro_id"
                "  JOIN sesion_grupal s ON s.id = m.sesion_id"
                "  JOIN restaurante r ON r.id = s.restaurante_id"
                "  WHERE v.dia < :corte AND r.zona_horaria = :zona"
                "  LIMIT :lote FOR UPDATE OF v SKIP LOCKED) "
                "DELETE FROM visita_analitica v USING viejas "
                "WHERE v.miembro_id = viejas.miembro_id AND v.dia = viejas.dia"
            ),
            {"corte": corte, "zona": zona, "lote": lote - borradas},
        )
        borradas += resultado.rowcount  # type: ignore[attr-defined]
    await sesion.commit()
    return borradas


async def purgar_conteos(sesion: AsyncSession, *, lote: int, ahora: datetime | None = None) -> int:
    """Como `purgar_visitas`, para el conteo por platillo y día."""
    borrados = 0
    for zona, corte in await _cortes_por_zona(sesion, ahora or _ahora()):
        if borrados >= lote:
            break
        resultado = await sesion.execute(
            text(
                "WITH viejos AS MATERIALIZED ("
                "  SELECT c.platillo_id, c.dia FROM conteo_platillo_dia c"
                "  JOIN restaurante r ON r.id = c.restaurante_id"
                "  WHERE c.dia < :corte AND r.zona_horaria = :zona"
                "  LIMIT :lote FOR UPDATE OF c SKIP LOCKED) "
                "DELETE FROM conteo_platillo_dia c USING viejos "
                "WHERE c.platillo_id = viejos.platillo_id AND c.dia = viejos.dia"
            ),
            {"corte": corte, "zona": zona, "lote": lote - borrados},
        )
        borrados += resultado.rowcount  # type: ignore[attr-defined]
    await sesion.commit()
    return borrados


async def purgar_lotes(sesion: AsyncSession, *, lote: int) -> int:
    """Borra hasta `lote` lotes de más de 24 h (la hora es la de la base); regresa cuántos."""
    resultado = await sesion.execute(
        text(
            "WITH viejos AS MATERIALIZED ("
            "  SELECT miembro_id, lote_id FROM lote_analitica"
            "  WHERE recibido_en < now() - make_interval(secs => :vigencia)"
            "  LIMIT :lote FOR UPDATE SKIP LOCKED) "
            "DELETE FROM lote_analitica l USING viejos "
            "WHERE l.miembro_id = viejos.miembro_id AND l.lote_id = viejos.lote_id"
        ),
        {"vigencia": VIGENCIA_LOTE.total_seconds(), "lote": lote},
    )
    await sesion.commit()
    return resultado.rowcount  # type: ignore[attr-defined,no-any-return]
