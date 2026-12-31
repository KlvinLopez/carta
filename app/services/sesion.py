"""Sesión de mesa del comensal (T-2.1, US-01, US-02, US-03). Sin FastAPI (regla dura 2).

**Entrar** vive en `app.services.entrada` (Spec 001 y, desde T-4.22, la llave de la mesa de la
Spec 004: escanear sólo enseña el menú y a la mesa se une con una llave); lo de aquí es la base
de T-2.1 que usa: crear la sesión de la mesa dentro de un *savepoint* (`crear_sesion`: si otra
petición la creó a la vez, `uq_sesion_viva_por_mesa` lo rechaza y se relee la que ganó),
bloquearla **volviendo a comprobar que sigue viva** (INV-11; `FOR NO KEY UPDATE` y no el
`FOR SHARE` que pide INV-11, porque el tope de comensales necesita serializar las uniones; no
choca con el `FOR KEY SHARE` de las llaves foráneas de lo que se inserta en la sesión, fila
T-2.1 de 04 §11) y el miembro nuevo (`nuevo_miembro`: «Comensal N», color N de `COLORES`,
estable en toda la sesión, y `host` el primero).

Entrar, cambiar el alias (y en la Fase 3, pedir) es **actividad**: mueve
`ultima_actividad_en`. El sondeo no lo es: un teléfono olvidado en la mesa no la mantiene
abierta.

**Regenerar el código con una sesión abierta** (decisión de T-2.1, AC-21.3): la sesión y sus
miembros siguen; el código viejo deja de abrir la mesa (404) y el nuevo entra en la misma
sesión viva. El token del comensal está atado a su sesión, no al código (y desde T-4.22 el
código sólo enseña el menú: regenerarlo ya no cambia quién entra); para sacar a quien ya está, el personal libera la
mesa (T-3.4), que cierra la sesión. Así ningún comensal pierde su orden a media comida por un
cambio de tarjeta. Fila T-2.1 de 04 §11.

**Estado** (`leer_estado`): lo que pinta el sondeo de 3 s (AC-02.3), con un `ETag` que es el
hash del contenido. `CacheEstados` lo guarda en memoria por `sesion_id` a lo más
`VIDA_ESTADO_SEGUNDOS` (2 s, 02 §6) y cada escritura de este servicio lo invalida: con la
foto fresca el 304 no toca la base. Con la escucha de avisos sana (`app.services.avisos`,
T-3.20) todo worker invalida con el `NOTIFY` de la base y la memoria vive 60 s; con la escucha
caída vuelve a 2 s. La generación por sesión impide guardar una lectura anterior a una
escritura. `etag_del_miembro` es la única fuente de la versión que ve cada miembro.

**La versión que el teléfono espera** (T-4.87, ADR-018 punto 3): cuando el aviso llegó a un worker
y la lectura cae en otro que todavía no lo procesó, la foto de la memoria es la de antes y nadie
la da por mala. Quien lee por un aviso dice qué versión le anunciaron y `Vuelo` decide si la foto
guardada le sirve o hay que leer la base; ahí está la cuenta que lo garantiza.

**Sin cierre por reloj** (T-3.18, AC-30.2 y AC-30.8): ningún reloj cierra una mesa ni cambia su
contenido; sólo el personal lo hace. Lo que sí queda es limpieza de lo que el personal ya no puede
llevar: `cerrar_huerfanas` cierra las sesiones vivas (los cuatro estados de `ESTADOS_VIVOS`) cuya
mesa o restaurante están de baja, con `FOR NO KEY UPDATE SKIP LOCKED`. Las comandas no se tocan
(regla dura 8). `TrabajoPeriodico` la corre cada `INTERVALO_CIERRE_SEGUNDOS` en cada worker, junto
con la purga de las solicitudes de entrada que quedaron de antes de T-4.22 (T-3.10, 03 §7) y la
de aparatos y códigos (T-3.27).
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import math
import re
import time
import unicodedata
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import ColumnElement, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased

from app.core import idempotencia
from app.core.errores import ErrorCarta, restriccion_de
from app.core.seguridad import Invitado
from app.db.models import (
    Comanda,
    DudaMesa,
    ItemOrden,
    LlamadaMesero,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Platillo,
    RepartoCargo,
    Restaurante,
    SesionGrupal,
)
from app.services import analitica
from app.services.alertas import Vigilante
from app.services.como_se_agregaron import como_se_agregaron
from app.services.listas_fijas import en_fijos, no_en_fijos

if TYPE_CHECKING:
    from app.services.assets import Almacen
    from app.services.respaldos import VigiaDeRespaldos

log = logging.getLogger("carta.sesion")

# Los cuatro estados vivos de la sesión (INV-1, 0004): la mesa «abierta» (`activa`,
# `lista_para_enviar`) y, desde T-3.8, «cuenta cerrada» y «pagada». Con la cuenta cerrada los
# miembros conservan su acceso para ver su cuenta (AC-29.5); se termina con «mesa limpia» o al
# liberarla (`app.services.ciclo`).
ESTADOS_VIVOS = ("activa", "lista_para_enviar", "cuenta_cerrada", "pagada")
# La mesa «abierta»: los estados en que la mesa se arma (nota de T-3.3 en el brief de
# T-3.8: una mesa con la cuenta cerrada o pagada la lleva el personal).
ESTADOS_ABIERTOS = ("activa", "lista_para_enviar")
# Miembros sin lugar en la mesa (Spec 001): no cuentan como activos ni en «N de M listos».
# `app.services.orden` usa la misma constante.
ESTADOS_MIEMBRO_SIN_LUGAR = ("retirado", "flotante")
MAX_MIEMBROS = 12  # AC-02.5
VIDA_ESTADO_SEGUNDOS = 2.0  # 02 §6: sin la escucha de avisos de este worker
VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS = 60.0  # ADR-018 punto 2: con la escucha sana
INTERVALO_CIERRE_SEGUNDOS = 300.0
LOTE_CIERRE = 500
PAUSA_REINICIO_SEGUNDOS = 5.0
# Vueltas de `entrar` si la sesión se cierra o la crea otro mientras tanto. Cada vuelta exige
# que alguien haya cerrado o creado una sesión en esa mesa en ese mismo instante.
MAX_VUELTAS_ENTRAR = 5
# Alfabeto de `secrets.token_urlsafe` (T-1.5). Lo que no tiene esta forma no se consulta: un NUL
# llegaba a asyncpg y daba 500 en una ruta anónima (revisión de T-2.1, A2); sale el mismo 404.
FORMA_CODIGO = re.compile(r"[A-Za-z0-9_-]{1,100}")

# Un color por comensal, del más al menos de la marca (`/diseno-visual`); con 12 miembros
# como máximo nadie repite. Mayúsculas: el contrato publica `^#[0-9A-F]{6}$`.
COLORES = (
    "#4F1728",  # vino
    "#B8860B",  # dorado
    "#2F5D50",  # verde botella
    "#C2562E",  # terracota
    "#3B4A7A",  # índigo
    "#8A5A83",  # ciruela
    "#5E7D3A",  # olivo
    "#A63D40",  # granada
    "#2D6E8E",  # petróleo
    "#7A5230",  # nuez
    "#6B2D3E",  # vino claro
    "#4E5D6C",  # pizarra
)


def no_encontrada() -> ErrorCarta:
    return ErrorCarta("MESA_NO_ENCONTRADA", "No encontramos esta mesa.", 404)


def sesion_cerrada() -> ErrorCarta:
    return ErrorCarta(
        "SESION_CERRADA", "La mesa se cerró. Escanea el QR otra vez para empezar.", 410
    )


def credencial_ajena() -> ErrorCarta:
    return ErrorCarta("TOKEN_INVALIDO", "Tu acceso a la mesa no es válido; vuelve a escanear.", 401)


def hora_actual() -> datetime:
    return datetime.now(UTC)


# ---------------------------------------------------------------------------
# Última acción de la mesa (T-3.12, US-30, AC-40.9)
# ---------------------------------------------------------------------------


def _iso(momento: datetime | None) -> str | None:
    return None if momento is None else momento.isoformat()


async def mover_actividad_sin_accion(
    sesion: AsyncSession, grupal: SesionGrupal, momento: datetime
) -> None:
    """Mueve `ultima_actividad_en` (es la base de la última acción, AC-30.6) **sin** que cuente como acción de la
    mesa: lo usa `entrar` al reanudar, que no mueve el estatus ni despierta a nadie (migración
    `0006`: `carta.sin_accion` le dice al trigger que no copie). El ajuste se vuelve a apagar
    tras escribir: dura hasta el fin de la transacción y, dentro de un `SAVEPOINT` que se
    libera, también después; lo siguiente de la transacción sí debe contar."""
    await sesion.flush()
    await sesion.execute(text("SELECT set_config('carta.sin_accion', 'si', true)"))
    grupal.ultima_actividad_en = momento
    await sesion.flush()
    await sesion.execute(text("SELECT set_config('carta.sin_accion', '', true)"))


# El motivo de la llamada de un comensal (AC-12.3), el único que se escribe y se lee. El aviso de
# la mesa por limpiar (`mesa_por_limpiar`, T-3.25) lo retiró T-4.26 con su espera (Spec 004, A14):
# sus filas se quedan (regla dura 9) y ninguna lectura las ve (`llamada_de_un_comensal`).
# `llamadas.MOTIVO_ATENCION` es éste.
MOTIVO_LLAMADA_DEL_COMENSAL = "atencion"


def llamada_de_un_comensal() -> ColumnElement[bool]:
    """**La** condición de toda lectura de `llamada_mesero`: sólo las llamadas de un comensal. La
    usan el piso, su versión, el detalle, `GET /op/comandas`, el resumen del turno, atender una
    llamada por id y la última acción de la mesa (`ultimas_acciones`): un aviso viejo de la mesa
    por limpiar no se ve, no se cuenta, no se atiende y no mueve el estatus."""
    return LlamadaMesero.motivo == MOTIVO_LLAMADA_DEL_COMENSAL


async def ultimas_acciones(sesion: AsyncSession, ids: Sequence[UUID]) -> dict[UUID, datetime]:
    """La hora de la **última acción** de comensales o personal de cada sesión (AC-30.6,
    AC-40.9): lo más reciente entre `ultima_accion_en` (toda escritura que mueve la actividad,
    salvo reanudar; la copia el trigger de `0006`), atender o servir una comanda y atender una
    llamada de un comensal (acciones del personal que no tocan la sesión; un aviso viejo de la
    mesa por limpiar ya atendido no cuenta, T-4.26). Las tres tablas avisan: si cambia,
    llega un `cambio`. El servidor sólo entrega la hora; los minutos, el color y el
    recordatorio los calcula el teléfono, y ningún reloj del servidor avisa por tiempo."""
    if not ids:
        return {}
    comanda = (
        select(func.max(func.coalesce(Comanda.servida_en, Comanda.atendida_en)))
        .where(Comanda.sesion_id == SesionGrupal.id)
        .correlate(SesionGrupal)
        .scalar_subquery()
    )
    llamada = (
        select(func.max(LlamadaMesero.atendida_en))
        .where(LlamadaMesero.sesion_id == SesionGrupal.id, llamada_de_un_comensal())
        .correlate(SesionGrupal)
        .scalar_subquery()
    )
    filas = await sesion.execute(
        select(
            SesionGrupal.id, func.greatest(SesionGrupal.ultima_accion_en, comanda, llamada)
        ).where(SesionGrupal.id.in_(list(ids)))
    )
    return {sid: momento for sid, momento in filas.all()}


# ---------------------------------------------------------------------------
# Alias: lista de bloqueo básica (AC-03.3)
# ---------------------------------------------------------------------------

# Insultos y odio comunes en México y en inglés, ya normalizados (minúsculas, sin acentos,
# «ñ» como «ny» para que «coño» no choque con «cono»). Se decide **por palabra** (revisión de
# T-2.1, B1): cada palabra del alias, y el alias entero sin separadores («p u t o», «P.U.T.O»),
# se pliega (dígitos finales, *leet*, letras repetidas, plural, aumentativo) y se compara con
# la lista. Una subcadena sólo bloquea con `RAICES`, raíces que no forman parte de nombres ni
# de palabras comunes: «Maricarmen», «Therapist», «Vergara» o «Computadora» pasan. Sin
# nombres propios en la lista («Dick», «Pito»). Es básica a propósito (AC-03.3): el alias no
# sale de la mesa; los homoglifos (cirílico) quedan fuera (T-4.1).
BLOQUEADAS = frozenset(
    {
        "puto", "puta", "pendejo", "pendeja", "verga", "chinga", "chingada", "chingado",
        "chingar", "chingadera", "culero", "culera", "cabron", "cabrona", "mamon", "mamona",
        "mamada", "joto", "maricon", "marica", "pinche", "ojete", "zorra", "perra", "mierda",
        "culo", "panocha", "conyo", "polla", "gilipollas", "imbecil", "estupido", "estupida",
        "idiota", "naco", "naca", "nazi", "hitler", "violador", "pedofilo", "punyal",
        "malparido", "hijueputa", "fuck", "fucker", "fucking", "shit", "bitch", "cunt",
        "pussy", "whore", "slut", "asshole", "bastard", "retard", "nigger", "nigga",
        "faggot", "rape", "rapist",
    }
)  # fmt: skip
RAICES = frozenset(
    {
        "pendej", "chingad", "chingar", "hijueput", "hijodeput", "putamadre", "malparid",
        "gilipoll", "pedofil", "maricon", "culer", "nigger", "nigga", "faggot", "fuck",
    }
)  # fmt: skip
# «putote», «putazo»: el aumentativo de una palabra bloqueada también. Sin diminutivos
# («Perrito») ni «-on» («Pitón»).
AUMENTATIVOS = ("otes", "otas", "ote", "ota", "azos", "azas", "azo", "aza")
_LEET = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a",
                       "$": "s", "!": "i", "|": "i", "8": "b"})  # fmt: skip


def _normalizar(texto: str) -> str:
    """Minúsculas, «ñ» → «ny» y sin acentos; los dígitos y `@$!|` se quedan (para el *leet*)."""
    texto = texto.casefold().replace("ñ", "ny")
    return "".join(c for c in unicodedata.normalize("NFKD", texto) if not unicodedata.combining(c))


def _formas(palabra: str) -> set[str]:
    """Las formas plegadas de una palabra: con y sin dígitos finales, *leet*, letras
    repetidas a una o a dos, y sin plural."""
    bases = {palabra.translate(_LEET), palabra.rstrip("0123456789").translate(_LEET)}
    formas: set[str] = set()
    for base in bases:
        base = re.sub(r"[^a-z]", "", base)
        for forma in (base, re.sub(r"(.)\1+", r"\1", base), re.sub(r"(.)\1{2,}", r"\1\1", base)):
            formas.add(forma)
            for plural in ("es", "s"):
                if forma.endswith(plural) and len(forma) > len(plural) + 2:
                    formas.add(forma[: -len(plural)])
    return formas


def _bloqueada(forma: str) -> bool:
    if forma in BLOQUEADAS:
        return True
    for sufijo in AUMENTATIVOS:
        raiz = forma.removesuffix(sufijo)
        if (
            raiz != forma
            and len(raiz) >= 3
            and (raiz + "o" in BLOQUEADAS or raiz + "a" in BLOQUEADAS)
        ):
            return True
    return any(raiz in forma for raiz in RAICES)


def alias_permitido(alias: str) -> bool:
    palabras = re.findall(r"[a-z0-9@$!|]+", _normalizar(alias))
    candidatas = [*palabras, "".join(palabras)]
    return not any(_bloqueada(forma) for palabra in candidatas for forma in _formas(palabra))


# ---------------------------------------------------------------------------
# Entrar (AC-01.2–AC-01.4, AC-02.1, AC-02.2, AC-02.5, AC-03.1)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Entrada:
    """Resultado de `entrar`: lo que pinta la bienvenida y lo que firma el token."""

    sesion: SesionGrupal
    miembro: MiembroSesion
    mesa: Mesa
    restaurante: Restaurante
    reanudada: bool
    # Lo armado que no subió al unirse (AC-42.6; T-4.22). Vacío al reanudar.
    no_subieron: tuple[UUID, ...] = ()
    # La repetición de un intento de unirse con la misma `Idempotency-Key` (I1).
    repetida: bool = False
    # El miembro del pase con el que se pidió, si no es éste (`Invitado.anterior`, T-4.45).
    anterior: UUID | None = None

    @property
    def invitado(self) -> Invitado:
        return Invitado(
            self.miembro.id, self.sesion.id, self.restaurante.id, anterior=self.anterior
        )


async def crear_sesion(sesion: AsyncSession, mesa: Mesa, ahora: datetime) -> UUID | None:
    """La sesión nueva de la mesa, o `None` si otra petición creó una a la vez (INV-1)."""
    nueva = SesionGrupal(
        mesa_id=mesa.id,
        restaurante_id=mesa.restaurante_id,
        estado="activa",
        inicio=ahora,
        ultima_actividad_en=ahora,
    )
    try:
        async with sesion.begin_nested():
            sesion.add(nueva)
            await sesion.flush()
    except IntegrityError as error:
        if restriccion_de(error) != "uq_sesion_viva_por_mesa":
            raise
        log.info("entrar: otra petición abrió la sesión de la mesa a la vez; se relee")
        return None
    return nueva.id


async def unirse(sesion: AsyncSession, sesion_id: UUID) -> SesionGrupal:
    """Bloquea la sesión para unirse o escribir en ella (INV-11). 410 si ya no está viva:
    la condición se vuelve a evaluar después de esperar el candado, así que una sesión que
    otro cerró mientras esperábamos tampoco pasa. Una sesión de una mesa dada de baja o de un
    restaurante inactivo cuenta como cerrada (revisión de T-2.1, B2). Sólo se bloquea la fila
    de la sesión (`OF sesion_grupal`)."""
    grupal = await sesion.scalar(
        select(SesionGrupal)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.id == sesion_id,
            SesionGrupal.estado.in_(ESTADOS_VIVOS),
            Mesa.activa.is_(True),
            Restaurante.activo.is_(True),
        )
        .with_for_update(key_share=True, of=SesionGrupal)
        .execution_options(populate_existing=True)
    )
    if grupal is None:
        raise sesion_cerrada()
    return grupal


async def _miembros(sesion: AsyncSession, sesion_id: UUID) -> Sequence[MiembroSesion]:
    return (
        await sesion.scalars(
            select(MiembroSesion)
            .where(MiembroSesion.sesion_id == sesion_id)
            .order_by(MiembroSesion.unido_en, MiembroSesion.id)
        )
    ).all()


async def nuevo_miembro(
    sesion: AsyncSession, grupal: SesionGrupal, ahora: datetime
) -> MiembroSesion:
    """El miembro nuevo: «Comensal N» y el color N, con N el orden de llegada (contando a los
    que ya no tienen lugar, para que nadie repita alias). El tope de comensales lo comprueba
    quien llama, contando sólo a quien sigue en la mesa (`app.services.entrada`, AC-33.7)."""
    cuantos = await sesion.scalar(
        select(func.count()).select_from(MiembroSesion).where(MiembroSesion.sesion_id == grupal.id)
    )
    n = int(cuantos or 0) + 1
    miembro = MiembroSesion(
        sesion_id=grupal.id,
        rol="host" if n == 1 else "miembro",
        estado="activo",
        alias=f"Comensal {n}",
        color_avatar=COLORES[(n - 1) % len(COLORES)],
        unido_en=ahora,
    )
    sesion.add(miembro)
    return miembro


# ---------------------------------------------------------------------------
# Alias (AC-03.2, AC-03.3)
# ---------------------------------------------------------------------------


async def cambiar_alias(
    sesion: AsyncSession, invitado: Invitado, alias: str, *, ahora: datetime | None = None
) -> MiembroSesion:
    """El alias nuevo; 422 `ALIAS_NO_PERMITIDO` (y el anterior se queda) si está en la lista
    de bloqueo; 410 si la sesión ya se cerró; 403 `FUERA_DE_LA_MESA` a quien ya no está en la
    mesa: su nombre es el título de la cuenta que dejó, en los teléfonos de los demás (AC-31.13).
    Se decide con lo que hay después del candado: quien lo saca toma la misma fila (T-4.52)."""
    if not alias_permitido(alias):
        raise ErrorCarta("ALIAS_NO_PERMITIDO", "Ese alias no está permitido; prueba con otro.", 422)
    grupal = await unirse(sesion, invitado.sesion_id)
    if grupal.restaurante_id != invitado.restaurante_id:
        raise credencial_ajena()
    miembro = await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == invitado.miembro_id, MiembroSesion.sesion_id == grupal.id)
        .execution_options(populate_existing=True)
    )
    if miembro is None:
        raise credencial_ajena()
    if miembro.estado in ESTADOS_MIEMBRO_SIN_LUGAR:
        raise _fuera_de_la_mesa()
    miembro.alias = alias
    grupal.ultima_actividad_en = ahora or hora_actual()
    await sesion.commit()
    cache_estados.invalidar(grupal.id)
    return miembro


# ---------------------------------------------------------------------------
# Estado para el sondeo (AC-02.3) con ETag en memoria (02 §6)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class FotoEstado:
    """El estado de la mesa, igual para todos sus miembros. `contenido` es el JSON de
    `SesionEstado` sin `yo`; `huella`, su hash."""

    sesion_id: UUID
    restaurante_id: UUID
    contenido: dict[str, Any]
    huella: str
    miembros: frozenset[UUID]
    # Miembros que el personal retiró (Fase 3): su línea de avisos se cierra (AC-40.11).
    retirados: frozenset[UUID] = frozenset()
    # `mi_orden` de cada miembro (T-3.2), **fuera** de `contenido`: sólo la ve su dueño y sólo
    # entra en su `ETag` (nota de T-3.0 en el brief de T-3.2). Valor: (JSON, su hash).
    ordenes: dict[UUID, tuple[dict[str, Any], str]] = field(default_factory=dict)
    # La huella de la **cuenta** de cada miembro (T-3.11): un cambio que sólo toca su cuenta (una
    # partida cancelada por el personal, cargos que le pasaron, su propina, quién la cerró o
    # validó) cambia su `ETag` y su línea recibe `cambio` (nota de T-3.8 en el brief de T-3.11).
    cuentas: dict[UUID, str] = field(default_factory=dict)
    # Los «No lo conozco» pendientes (T-4.23, AC-42.16), **fuera** de `contenido`: la pregunta es
    # para los demás comensales, así que a quien es objeto de una duda no le llega ni ella ni el
    # id de quien la dijo (B1 de la ronda 1 de T-4.23). Entran en el `ETag` de cada lector.
    dudas: tuple[dict[str, str], ...] = ()

    def dudas_para(self, miembro_id: UUID) -> list[dict[str, str]]:
        """Las dudas que ve `miembro_id`: todas menos las que son sobre él."""
        propio = str(miembro_id)
        return [d for d in self.dudas if d["sobre_miembro_id"] != propio]

    def etag(self, miembro_id: UUID) -> str:
        """`ETag` fuerte del cuerpo que ve `miembro_id` (lleva `yo`, su `mi_orden`, la huella
        de su cuenta y las dudas que le tocan ver)."""
        mia = self.ordenes.get(miembro_id)
        cuenta = self.cuentas.get(miembro_id, "")
        dudas = _hash(self.dudas_para(miembro_id)) if self.dudas else ""
        digesto = hashlib.sha256(
            f"{self.huella}:{miembro_id}:{mia[1] if mia else ''}:{cuenta}:{dudas}".encode()
        ).hexdigest()
        return f'"{digesto[:32]}"'

    def cuerpo(self, miembro_id: UUID) -> dict[str, Any]:
        mia = self.ordenes.get(miembro_id)
        return {
            **self.contenido,
            "yo": str(miembro_id),
            "mi_orden": mia[0] if mia else None,
            "dudas": self.dudas_para(miembro_id),
        }


@dataclass
class _Entrada:
    foto: Any
    expira: float
    # Cuándo **empezó** su lectura (`CacheEstados.reloj`): lo confirmado antes de esa hora está en
    # la foto (T-4.87). Sin el dato, tan vieja como se pueda: nunca pasa por recién leída.
    empezo: float = -math.inf


def etag_del_miembro(foto: FotoEstado, miembro_id: UUID) -> str:
    """**La** versión del estado que ve `miembro_id`: el `ETag` de `GET /p/sesion` y el que
    llevan el `hola`, el `cambio` y el latido de su línea (T-3.20). Un solo lugar: lo que
    cambie la versión de un miembro (T-3.2 mete aquí `mi_orden`) se cambia sólo aquí."""
    return foto.etag(miembro_id)


@dataclass
class CacheEstados[F]:
    """`sesion_id` → foto del estado, viva `vida` segundos. Por worker, sin Redis.

    La clave sale del atributo `clave` de la foto (`sesion_id`; la memoria del piso del personal,
    `avisos.memoria_piso`, usa `restaurante_id`, T-4.4) y `guardar` acepta una vida máxima para
    esa foto (lo que cambia con la hora sin escribir nada, como el vencimiento de una llave).

    `vida` es de 2 s (02 §6) mientras este worker no escucha los avisos de la base y de 60 s
    con la escucha sana (ADR-018, T-3.20): entonces todo worker invalida con el `NOTIFY`.

    **Generaciones.** Una lectura toma `generacion(sesion_id)` **antes** de leer y `guardar`
    la descarta si entretanto hubo un `invalidar` (una escritura) o un `vaciar`. Los números
    salen de un contador que sólo crece. Al pasar del tope se purgan las generaciones **más
    antiguas** y el `_piso` sube a la mayor purgada: una sesión sin generación propia vale el
    piso, así que una lectura que empezó antes de la purga nunca vuelve a coincidir (con un
    `clear()`, una mesa invalidada volvía a 0 y una lectura vieja que había tomado 0 se
    guardaba 60 s; ADR-018 punto 8). Purgar sólo cuesta guardar de menos, nunca de más."""

    vida: float = VIDA_ESTADO_SEGUNDOS
    reloj: Callable[[], float] = time.monotonic
    maximo: int = 5000
    clave: str = "sesion_id"
    _fotos: dict[UUID, _Entrada] = field(default_factory=dict)
    _generaciones: dict[UUID, int] = field(default_factory=dict)
    _contador: int = 0
    _piso: int = 0

    def obtener(self, sesion_id: UUID) -> F | None:
        """La foto de `sesion_id` si está viva. Lo vencido sale al leerlo (si no, cada worker
        conservaba una foto, con sus `extras`, por clave leída desde el último `vaciar`), y una
        foto que no es de esa clave nunca sale (revisión de T-4.4, B1: defensa en profundidad)."""
        viva = self.obtener_con_hora(sesion_id)
        return None if viva is None else viva[0]

    def obtener_con_hora(self, sesion_id: UUID) -> tuple[F, float] | None:
        """Como `obtener`, con la hora en que empezó la lectura de esa foto (`Vuelo`)."""
        entrada = self._fotos.get(sesion_id)
        if entrada is None:
            return None
        if entrada.expira <= self.reloj() or getattr(entrada.foto, self.clave) != sesion_id:
            del self._fotos[sesion_id]
            return None
        foto: F = entrada.foto
        return foto, entrada.empezo

    def generacion(self, sesion_id: UUID) -> int:
        return self._generaciones.get(sesion_id, self._piso)

    def guardar(
        self,
        foto: F,
        generacion: int,
        *,
        vida_maxima: float | None = None,
        empezo: float = -math.inf,
    ) -> None:
        """Descarta la foto si hubo una escritura (o un `vaciar`) desde que se tomó
        `generacion`, y también si la guardada **empezó** a leerse después (T-4.87): con dos
        lecturas a la vez, la que empezó antes y termina al final no pisa a la más nueva. Lleno,
        suelta primero lo vencido y después lo más antiguo. Con `vida_maxima`, la foto vive como
        mucho eso (nunca más que `vida`)."""
        clave: UUID = getattr(foto, self.clave)
        if generacion != self.generacion(clave):
            return
        guardada = self.obtener_con_hora(clave)
        if guardada is not None and guardada[1] > empezo:
            return
        self._fotos.pop(clave, None)
        if len(self._fotos) >= self.maximo:
            ahora = self.reloj()
            # Otra variable: con `clave`, la foto nueva quedaba bajo la última vencida (B1).
            for vencida in [k for k, v in self._fotos.items() if v.expira <= ahora]:
                del self._fotos[vencida]
            while len(self._fotos) >= self.maximo:
                del self._fotos[next(iter(self._fotos))]
        vida = self.vida if vida_maxima is None else max(0.0, min(self.vida, vida_maxima))
        self._fotos[clave] = _Entrada(foto, self.reloj() + vida, empezo)

    def invalidar(self, sesion_id: UUID) -> None:
        self._fotos.pop(sesion_id, None)
        self._contador += 1
        self._generaciones.pop(sesion_id, None)  # al final: el orden es de antigüedad
        self._generaciones[sesion_id] = self._contador
        while len(self._generaciones) > self.maximo:
            mas_antigua = next(iter(self._generaciones))
            self._piso = max(self._piso, self._generaciones.pop(mas_antigua))

    def vaciar(self) -> None:
        """Olvida todas las fotos y deja sin efecto toda lectura en curso."""
        self._fotos.clear()
        self._generaciones.clear()
        self._contador += 1
        self._piso = self._contador


cache_estados: CacheEstados[FotoEstado] = CacheEstados()


# ---------------------------------------------------------------------------
# Una lectura de la base que sirve a varios (T-4.30, T-4.87)
# ---------------------------------------------------------------------------

# Si la foto guardada no es la versión que el teléfono espera, vale igual cuando su lectura empezó
# hace menos de esto; si no, se lee la base (T-4.87). Es a la vez el freno de quien mande una
# versión inventada en cada lectura: como mucho cuatro lecturas por segundo por mesa o restaurante
# y worker (medido en 04 §11, fila T-4.87). **Tiene que ser menor que lo que el teléfono espera
# para repetir** (`REPETIR_LECTURA_MS`, 300 ms en `canal.ts`): los ata
# `tests/unit/test_version_esperada.py`.
PUERTA_VERSION_S = 0.25

# Lo más que se espera una lectura ajena (ronda 1 de T-4.30, punto 2) [supuesto de la revisión:
# holgado frente al p99 en frío de `GET /op/mesas` medido en `docs/plan/perf/2026-12-19-carga-
# local.md`]. Al vencer, quien esperaba lee la suya y ocupa el sitio de la colgada, así que
# quien llega después no espera otro plazo entero.
PLAZO_LECTURA_AJENA_S = 2.0

# Cuántas lecturas ajenas espera una petición (ronda 1 de T-4.30, punto 5): la primera y, si
# falló, una más (quien ocupó su sitio); después cada quien la suya. Sin esto, cuando la
# lectura esperada fallaba, todas las que la esperaban releían a la vez.
ESPERAS_POR_PETICION = 2


@dataclass
class LecturaEnCurso[F]:
    """Una lectura de la base que otras peticiones del mismo worker pueden esperar (T-4.30):
    sólo si su generación es la que ellas ven al llegar. `foto` da `None` si la lectura falló
    (cada quien lee entonces la suya)."""

    generacion: int
    empezo: float
    foto: asyncio.Future[F | None]


class _Peticion[F]:
    """Lo que acepta una petición y lo que le queda por esperar lecturas ajenas.

    `al_dia` dice si una foto es la versión que esa petición espera; sin él, sirve cualquiera
    vigente. `desde` se fija al llegar, antes de cualquier espera."""

    def __init__(self, memoria: CacheEstados[F], al_dia: Callable[[F], bool] | None) -> None:
        self.quedan = ESPERAS_POR_PETICION
        self.al_dia = al_dia
        self.desde = memoria.reloj() - PUERTA_VERSION_S

    def sirve(self, foto: F, empezo: float) -> bool:
        return self.al_dia is None or empezo > self.desde or self.al_dia(foto)


class Vuelo[F]:
    """Las lecturas en curso de una memoria de este worker: la de una clave sirve a quien la pida
    mientras se hace. Lo usan el piso (`comanda._foto_del_piso`, toda lectura) y la mesa del
    comensal (`estado`, sólo cuando la foto guardada no es la versión que espera).

    **La versión esperada** (T-4.87). Un `cambio` llega al teléfono por el worker que ya lo
    procesó, y su lectura puede caer en otro que todavía no: la memoria de ése tiene la foto de
    antes y la daría por buena hasta que le llegue el aviso. Con `al_dia`, una foto sirve si es la
    versión que se espera **o** si su lectura empezó hace menos de `PUERTA_VERSION_S`; si no, se
    lee la base. Los `ETag` no se ordenan: una foto más nueva que la esperada tampoco coincide, y
    cuesta como mucho esa lectura.

    La garantía es para la repetición del teléfono. Toda versión que se anuncia la leyó alguien de
    la base **antes** de anunciarla; el teléfono repite al menos 300 ms después de recibirla, y a
    quien contesta sólo le sirve una foto que empezó a leerse en los últimos 250 ms. 300 > 250:
    esa lectura empezó después del anuncio, así que trae lo anunciado o algo más nuevo, por muy
    atrasado que vaya el aviso en este worker. La primera lectura, pegada al `cambio`, casi siempre
    acierta ya; sólo falla si la foto de este worker empezó justo antes del cambio.

    Cada petición con una versión que nadie tiene toma su conexión del pool **antes** de volver a
    mirar si otra ya lee: la lectura se comparte, la conexión no."""

    def __init__(self) -> None:
        self.en_curso: dict[UUID, LecturaEnCurso[F]] = {}

    def esperable(self, memoria: CacheEstados[F], clave: UUID) -> LecturaEnCurso[F] | None:
        """La lectura en curso de `clave` si quien llega puede esperarla: la escucha de avisos
        del worker está sana (con la escucha caída la memoria vive 2 s y ningún aviso de otro
        worker la invalida: una lectura ajena puede ser anterior a una escritura de otro worker,
        ronda 1 de T-4.30, punto 3), su generación es la que ve quien llega y es de su mismo
        bucle."""
        curso = self.en_curso.get(clave)
        if (
            curso is None
            or memoria.vida <= VIDA_ESTADO_SEGUNDOS
            or curso.generacion != memoria.generacion(clave)
            or curso.foto.get_loop() is not asyncio.get_running_loop()
        ):
            return None
        return curso

    async def _sin_leer(
        self, memoria: CacheEstados[F], clave: UUID, peticion: _Peticion[F]
    ) -> F | None:
        """La foto de la memoria o de una lectura ajena que se puede esperar, sin leer; `None` si
        quien llama tiene que leer. La espera tiene plazo (`PLAZO_LECTURA_AJENA_S`) y protege la
        lectura ajena: cancelar a quien espera (o vencer su plazo) no la cancela a ella ni a los
        demás que la esperan. También se espera una que empezó demasiado pronto para servir: así
        nunca hay dos lecturas a la vez por la versión esperada, y la siguiente sirve a todas."""
        while True:
            guardada = memoria.obtener_con_hora(clave)
            if guardada is not None and peticion.sirve(*guardada):
                return guardada[0]
            if peticion.quedan <= 0:
                return None
            curso = self.esperable(memoria, clave)
            if curso is None:
                return None
            peticion.quedan -= 1
            try:
                foto = await asyncio.wait_for(asyncio.shield(curso.foto), PLAZO_LECTURA_AJENA_S)
            except TimeoutError:
                peticion.quedan = 0  # colgada: lee la suya y ocupa su sitio
                return None
            if (
                foto is not None
                and getattr(foto, memoria.clave) == clave
                and peticion.sirve(foto, curso.empezo)
            ):
                return foto
            # Falló, se canceló o no sirve: una vuelta más por si otra ya ocupó su sitio.

    async def foto(
        self,
        sesion: AsyncSession,
        memoria: CacheEstados[F],
        clave: UUID,
        leer: Callable[[AsyncSession, UUID], Awaitable[F]],
        *,
        de_la_base: bool = False,
        al_dia: Callable[[F], bool] | None = None,
        vida_maxima: Callable[[F], float | None] = lambda _foto: None,
    ) -> tuple[F, bool]:
        """La foto y si la leyó **quien llama** (`True`: recién leída, puede rechazar).

        Sin `de_la_base`, primero la memoria del worker y después una lectura en curso de la misma
        clave con **la misma generación** que ve quien llega (T-4.30): ninguna escritura ni aviso
        llegó a este worker desde que esa lectura tomó la suya, así que da lo que la memoria daría
        al terminar ella. Sólo con la escucha sana; con la memoria sin vida (las pruebas,
        `tests/conftest.py`) nadie espera a nadie. Si no, lee. Con `al_dia`, además, la foto tiene
        que servir para la versión esperada (docstring de la clase).

        **Quien lee consigue antes su conexión y sólo después se anuncia** (ronda 1 de T-4.30,
        punto 1): así nadie espera a quien espera el pool. Antes, el canal
        (`lector_de_restaurante`, una sesión sin conexión) se anunciaba y hacía cola en el pool
        mientras las peticiones que ya tenían la suya (`aparato_autorizado`, `personal_actual`)
        lo esperaban sin soltarla: nadie avanzaba hasta el plazo del pool (5 s) y el 503 alcanzaba
        a otros restaurantes. Tras la cola vuelve a mirar la memoria y la lectura en curso (pudo
        pasar tiempo); después toma la generación y la hora **antes** de leer, se anuncia y guarda
        la foto en la memoria (que la descarta si entretanto hubo un aviso, una escritura o un
        `vaciar`). No hace `commit()` para soltar la conexión: la función es de todas las rutas y
        el `commit()` tiene efectos. Tampoco invalida: leer por la versión esperada no tira las
        lecturas de los demás."""
        peticion = _Peticion(memoria, al_dia)
        if not de_la_base:
            foto = await self._sin_leer(memoria, clave, peticion)
            if foto is not None:
                return foto, False
        await sesion.connection()
        if not de_la_base:
            foto = await self._sin_leer(memoria, clave, peticion)
            if foto is not None:
                return foto, False
        generacion, empezo = memoria.generacion(clave), memoria.reloj()
        propia: LecturaEnCurso[F] = LecturaEnCurso(
            generacion, empezo, asyncio.get_running_loop().create_future()
        )
        self.en_curso[clave] = propia
        try:
            leida = await leer(sesion, clave)
        except BaseException:
            propia.foto.set_result(None)
            raise
        else:
            propia.foto.set_result(leida)
        finally:
            if self.en_curso.get(clave) is propia:
                del self.en_curso[clave]
        memoria.guardar(leida, generacion, vida_maxima=vida_maxima(leida), empezo=empezo)
        return leida, True


vuelo_estados: Vuelo[FotoEstado] = Vuelo()


async def leer_estado(sesion: AsyncSession, sesion_id: UUID) -> FotoEstado:
    """La foto del estado desde la base (tres consultas por índice). 410 si no está viva, o
    si su mesa está dada de baja o su restaurante inactivo (revisión de T-2.1, B2)."""
    # La última llamada de la mesa (AC-50.15, T-4.151): en la misma sentencia, sin quién.
    ultima_llamada = (
        select(func.max(LlamadaMesero.creada_en))
        .where(LlamadaMesero.sesion_id == SesionGrupal.id, llamada_de_un_comensal())
        .correlate(SesionGrupal)
        .scalar_subquery()
    )
    fila = (
        await sesion.execute(
            select(
                SesionGrupal,
                Mesa,
                Restaurante.activo,
                Restaurante.nombre,
                Restaurante.slug,
                Restaurante.logo_url,
                Restaurante.tema,
                ultima_llamada,
            )
            .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
            .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
            .where(SesionGrupal.id == sesion_id)
        )
    ).first()
    if fila is None or fila[0].estado not in ESTADOS_VIVOS or not fila[1].activa or not fila[2]:
        raise sesion_cerrada()
    grupal, mesa, _, nombre, slug, logo_url, tema, llamada_en = fila
    miembros = await _miembros(sesion, sesion_id)
    # `listo` = confirmó su orden viva (Fase 3; INV-2: una orden viva por miembro).
    ordenes, listos = await _ordenes_vivas(sesion, sesion_id)
    # Lo público cuenta sólo a quien sigue en la mesa (revisión A2 de T-3.2, enmienda de
    # AC-12.1): un retirado no sale en la lista; un flotante sale con `estado = flotante`, como
    # publica el contrato (`EstadoMiembro`), sin ítems y sin contar en «N de M listos». Así un
    # retirado con su orden a medias no deja a la mesa «armando» (`fase.ts`). `FotoEstado`
    # sigue guardando a todos: decide el 401 y el `fin` de la línea.
    en_la_mesa = [m for m in miembros if m.estado not in ESTADOS_MIEMBRO_SIN_LUGAR]
    visibles = [m for m in miembros if m.estado != "retirado"]

    def items_de(m: MiembroSesion) -> list[dict[str, Any]] | None:
        # Sólo la ronda en curso (armando o confirmada): lo enviado está en `comandas`; `None`
        # sin orden viva (nota de la maestra del 5 de diciembre).
        if m.estado in ESTADOS_MIEMBRO_SIN_LUGAR or m.id not in ordenes:
            return None
        claves = ("platillo_id", "nombre", "cantidad", "notas")
        return [{k: i[k] for k in claves} for i in ordenes[m.id]["items"]]

    def estado_de(m: MiembroSesion) -> str:
        # La cuenta cerrada o pagada se ve en la mesa (`EstadoMiembro`, T-3.8).
        if m.estado in ("flotante", "cuenta_cerrada", "pagada"):
            return m.estado
        return "listo" if m.id in listos else "armando"

    contenido: dict[str, Any] = {
        "id": str(grupal.id),
        "estado": grupal.estado,
        "entrada_cerrada": grupal.entrada_cerrada,
        "mesa": {"numero": mesa.numero, "capacidad": mesa.capacidad},
        # De qué restaurante es (T-4.145): el teléfono pide con esto el menú, sin adivinarlo de lo
        # guardado. Va en la versión: `fn_avisar_cambio` ya avisa a cada mesa viva si cambia.
        "restaurante": {
            "id": str(grupal.restaurante_id),
            "nombre": nombre,
            "slug": slug,
            "logo_url": logo_url,
            "tema": tema,
        },
        "listos": sum(1 for m in en_la_mesa if m.id in listos),
        "total_miembros": len(en_la_mesa),
        "miembros": [
            {
                "id": str(m.id),
                "alias": m.alias or "Comensal",
                "color_avatar": (m.color_avatar or COLORES[0]).upper(),
                "rol": m.rol,
                "estado": estado_de(m),
                "items": items_de(m),
                # «Entró <alias>» (AC-42.15, T-4.23): el teléfono avisa por quien llegó después.
                "unido_en": _iso(m.unido_en),
            }
            for m in visibles
        ],
        "comandas": await _comandas(sesion, sesion_id),
        "cuentas_en_la_mesa": await _cuentas_en_la_mesa(sesion, sesion_id, visibles),
        # La hora la pone el servidor (T-3.12); el teléfono sólo calcula minutos y colores.
        "ultima_accion_en": _iso((await ultimas_acciones(sesion, [grupal.id])).get(grupal.id)),
        # Con ella cada teléfono de la mesa cuenta los 3 minutos (AC-50.15).
        "llamada_en": _iso(llamada_en),
    }
    huella = hashlib.sha256(
        json.dumps(contenido, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return FotoEstado(
        sesion_id=grupal.id,
        restaurante_id=grupal.restaurante_id,
        contenido=contenido,
        huella=huella,
        miembros=frozenset(m.id for m in miembros),
        retirados=frozenset(m.id for m in miembros if m.estado == "retirado"),
        ordenes={m: (o, _hash(o)) for m, o in ordenes.items()},
        cuentas=await _huellas_de_cuenta(sesion, sesion_id, miembros),
        # «<por> no conoce a <sobre>. ¿Lo sacamos?» (AC-42.16, T-4.23): por lector (`dudas_para`).
        dudas=tuple(
            {
                "sobre_miembro_id": str(d.sobre_miembro_id),
                "por_miembro_id": str(d.por_miembro_id),
                "creada_en": str(_iso(d.creada_en)),
            }
            for d in await dudas_pendientes(sesion, [grupal.id])
        ),
    )


@dataclass(frozen=True)
class Duda:
    """Un «No lo conozco» pendiente (T-4.23, AC-42.16)."""

    sesion_id: UUID
    sobre_miembro_id: UUID
    por_miembro_id: UUID
    creada_en: datetime


async def dudas_pendientes(sesion: AsyncSession, sesion_ids: Sequence[UUID]) -> list[Duda]:
    """Los «No lo conozco» que siguen saliendo en estas sesiones (T-4.23, AC-42.16): sin resolver
    (el personal no tocó «Todo bien») y con **los dos** comensales en la mesa (ni retirados ni
    flotantes): sobre quien es y quien la dijo. La de quien ya se fue no cuenta, ni para el
    personal ni como primer voto (A1 de la ronda 1: con ella, un solo comensal sacaba a otro).
    Tampoco la de quien entró a la mesa después de la persona, o a la vez (AC-42.27, B1 de la
    ronda 1 de T-4.27): `dudas.no_lo_conozco` ya no guarda otra, y una guardada antes ni avisa ni
    pregunta ni completa el par. **Es la única definición** de qué duda cuenta. Ningún reloj las
    cierra (T-3.18). Una consulta por índice (`idx_duda_mesa_sesion`); la leen el estado del
    comensal, el piso, su detalle y `dudas.no_lo_conozco`."""
    if not sesion_ids:
        return []
    sobre = aliased(MiembroSesion)
    por = aliased(MiembroSesion)
    filas = await sesion.execute(
        select(
            DudaMesa.sesion_id,
            DudaMesa.sobre_miembro_id,
            DudaMesa.por_miembro_id,
            DudaMesa.creada_en,
        )
        .join(sobre, sobre.id == DudaMesa.sobre_miembro_id)
        .join(por, por.id == DudaMesa.por_miembro_id)
        .where(
            DudaMesa.sesion_id.in_(sesion_ids),
            DudaMesa.resuelta_en.is_(None),
            no_en_fijos(sobre.estado, ESTADOS_MIEMBRO_SIN_LUGAR),
            no_en_fijos(por.estado, ESTADOS_MIEMBRO_SIN_LUGAR),
            por.unido_en < sobre.unido_en,
        )
        .order_by(DudaMesa.creada_en, DudaMesa.id)
    )
    return [Duda(*fila) for fila in filas.all()]


async def resolver_dudas(sesion: AsyncSession, sesion_id: UUID) -> None:
    """«Todo bien» de la mesa (AC-30.7, T-4.23): el personal fue, vio y decide que todos se
    quedan; los «No lo conozco» pendientes de la sesión dejan de salir (lectura de la maestra del
    18 de diciembre, 04 §11). Con el candado de la sesión que tiene quien llama; no confirma."""
    await sesion.execute(
        update(DudaMesa)
        .where(DudaMesa.sesion_id == sesion_id, DudaMesa.resuelta_en.is_(None))
        .values(resuelta_en=func.greatest(func.now(), DudaMesa.creada_en))
        .execution_options(synchronize_session=False)
    )


async def _cuentas_en_la_mesa(
    sesion: AsyncSession, sesion_id: UUID, visibles: Sequence[MiembroSesion]
) -> list[dict[str, Any]]:
    """Las cuentas que quedaron en la mesa (AC-31.13, T-4.52), en la forma del contrato. Van en
    el contenido, no por lector: son iguales para toda la mesa, y así un cambio en cualquiera
    cambia el `ETag` de todos. Sin nadie `flotante` (casi siempre) no hace ninguna consulta."""
    if not any(m.estado == "flotante" for m in visibles):
        return []
    from app.services import ciclo  # aquí: `ciclo` importa este módulo

    return [c.publica() for c in await ciclo.cuentas_en_la_mesa(sesion, sesion_id)]


async def _huellas_de_cuenta(
    sesion: AsyncSession, sesion_id: UUID, miembros: Sequence[MiembroSesion]
) -> dict[UUID, str]:
    """La huella de la cuenta de cada miembro: los cargos de los que responde (ítem, parte y si
    sigue vigente), en el orden en que los lee (T-4.132), y lo que el personal escribe en su cuenta
    (propina, quién la cerró y quién validó el pago). Una consulta por índice
    (`idx_reparto_sesion`)."""
    cargos: dict[UUID, list[list[Any]]] = {m.id: [] for m in miembros}
    for miembro_id, item_id, parte, estado in (
        await sesion.execute(
            select(
                RepartoCargo.miembro_id,
                RepartoCargo.item_id,
                RepartoCargo.parte_pb,
                ItemOrden.estado,
            )
            .join(ItemOrden, ItemOrden.id == RepartoCargo.item_id)
            .where(RepartoCargo.sesion_id == sesion_id)
            .order_by(RepartoCargo.miembro_id, *como_se_agregaron())
        )
    ).all():
        cargos.setdefault(miembro_id, []).append([str(item_id), parte, estado])
    return {
        m.id: _hash(
            {
                "c": cargos.get(m.id, []),
                "p": m.propina_centavos,
                "a": _iso(m.aviso_pagado_en),
                "cc": [
                    _iso(m.cuenta_cerrada_en),
                    str(m.cuenta_cerrada_por_personal_id),
                    str(m.cuenta_cerrada_por_usuario_id),
                ],
                "v": [
                    _iso(m.pago_validado_en),
                    str(m.pago_validado_por_personal_id),
                    str(m.pago_validado_por_usuario_id),
                ],
            }
        )
        for m in miembros
    }


def _hash(datos: Any) -> str:
    return hashlib.sha256(
        json.dumps(datos, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


async def _ordenes_vivas(
    sesion: AsyncSession, sesion_id: UUID
) -> tuple[dict[UUID, dict[str, Any]], set[UUID]]:
    """La orden viva (`armando` o `confirmada`, INV-2) de cada miembro con sus ítems vigentes,
    en la forma de `MiOrden` (precios como texto: el hash no depende de `float`), y quiénes
    confirmaron. El nombre sale de `platillo` (excepción de 03 §2.4: renombrar un platillo no
    despierta a la mesa; se ve en el siguiente cambio)."""
    vivas = (
        await sesion.execute(
            select(OrdenPersonal.id, OrdenPersonal.miembro_id, OrdenPersonal.estado).where(
                OrdenPersonal.sesion_id == sesion_id,
                OrdenPersonal.estado.in_(("armando", "confirmada")),
            )
        )
    ).all()
    ordenes: dict[UUID, dict[str, Any]] = {
        miembro: {"id": str(orden), "estado": estado, "items": [], "subtotal": Decimal("0")}
        for orden, miembro, estado in vivas
    }
    por_orden = {orden: miembro for orden, miembro, _ in vivas}
    if por_orden:
        filas = (
            await sesion.execute(
                select(ItemOrden, Platillo.nombre)
                .join(Platillo, Platillo.id == ItemOrden.platillo_id)
                .where(ItemOrden.orden_id.in_(por_orden), ItemOrden.estado == "vigente")
                .order_by(*como_se_agregaron())
            )
        ).all()
        for item, nombre in filas:
            orden = ordenes[por_orden[item.orden_id]]
            orden["items"].append(
                {
                    "id": str(item.id),
                    "platillo_id": str(item.platillo_id),
                    "nombre": nombre,
                    "cantidad": item.cantidad,
                    "notas": item.notas,
                    "precio_unitario": str(item.precio_unitario),
                    "subtotal": str(item.subtotal),
                }
            )
            orden["subtotal"] += item.subtotal
    for orden in ordenes.values():
        orden["subtotal"] = str(orden["subtotal"])
    listos = {miembro for _, miembro, estado in vivas if estado == "confirmada"}
    return ordenes, listos


async def _comandas(sesion: AsyncSession, sesion_id: UUID) -> list[dict[str, Any]]:
    """Cada ronda enviada de la mesa y en qué va (T-3.2, AC-29.2), por `secuencia`."""
    filas = (
        await sesion.execute(
            select(Comanda.id, Comanda.secuencia, Comanda.estado, Comanda.creada_en)
            .where(Comanda.sesion_id == sesion_id)
            .order_by(Comanda.secuencia)
        )
    ).all()
    return [
        {
            "id": str(cid),
            "secuencia": secuencia,
            "estado": str(estado.value if hasattr(estado, "value") else estado),
            "creada_en": creada_en.isoformat(),
        }
        for cid, secuencia, estado, creada_en in filas
    ]


async def estado(
    sesion: AsyncSession, invitado: Invitado, *, esperada: str | None = None
) -> FotoEstado:
    """La foto de la sesión del invitado: de la memoria si está vigente (2 s, o 60 s con la
    escucha de avisos sana; sin tocar la base), si no de la base. 401 si el miembro no es de esa sesión; 410 si se cerró.

    Sólo una foto **recién leída** puede dar 401 (revisión de T-2.1, A1): con N workers, el
    que tiene la foto en memoria no ve a quien acaba de entrar por otro worker; si el miembro
    no está en la foto de memoria se relee la base una vez y se decide con esa.

    `esperada` es la versión que la línea le anunció (T-4.87): una foto guardada que no la trae
    sólo vale si es de ahora mismo; si no, se lee la base (`Vuelo`). Quien acaba de ser retirado
    puede recibir todavía un 200, si comparte la lectura que otro empezó antes de su retiro y el
    aviso aún no llega a este worker: dura lo que la foto en memoria ya permitía."""

    def es_suya(foto: FotoEstado) -> bool:
        return (
            foto.restaurante_id == invitado.restaurante_id and invitado.miembro_id in foto.miembros
        )

    def al_dia(foto: FotoEstado) -> bool:
        return es_suya(foto) and coincide_etag(
            esperada, etag_del_miembro(foto, invitado.miembro_id)
        )

    foto: FotoEstado | None
    recien_leida = False
    if esperada is None:
        foto = cache_estados.obtener(invitado.sesion_id)
    else:
        foto, recien_leida = await vuelo_estados.foto(
            sesion, cache_estados, invitado.sesion_id, leer_estado, al_dia=al_dia
        )
    if foto is None or (not es_suya(foto) and not recien_leida):
        # De la base una sola vez, también al dar 401.
        foto = await foto_de_sesion(sesion, invitado.sesion_id, de_la_base=True)
    if not es_suya(foto):
        raise credencial_ajena()
    return foto


def _fuera_de_la_mesa() -> ErrorCarta:
    """El mismo error que `orden.fuera_de_la_mesa`, que importa este módulo."""
    return ErrorCarta(
        "FUERA_DE_LA_MESA", "Ya no estás en esta mesa; habla con tu mesero si es un error.", 403
    )


def exigir_lugar(foto: FotoEstado, miembro_id: UUID) -> None:
    """Quien el personal quitó (o salió de la mesa) pierde el acceso a ella (AC-31.1, T-3.8): ni
    ítems ni notas de los demás en `GET /p/sesion`. 403 `FUERA_DE_LA_MESA`, no 401 (un 401 haría
    que el teléfono vuelva a entrar); el mismo código que la orden (`orden.fuera_de_la_mesa`).
    La línea de avisos no la usa: a un retirado le manda `fin` con su motivo (T-3.20). El
    flotante sigue leyendo la mesa: si pierde la lectura es una pregunta abierta para Calvin
    (fila de T-3.8 en 04 §11)."""
    if miembro_id in foto.retirados:
        raise _fuera_de_la_mesa()


async def foto_de_sesion(
    sesion: AsyncSession, sesion_id: UUID, *, de_la_base: bool = False
) -> FotoEstado:
    """La foto de la memoria si está vigente; si no (o con `de_la_base`), de la base, y se
    guarda con la generación tomada **antes** de leer (una escritura confirmada a mitad de la
    lectura no deja la foto vieja en memoria). 410 si la sesión ya no está viva. La usan
    `GET /p/sesion` y las líneas de avisos (`app.services.avisos`)."""
    if not de_la_base:
        foto = cache_estados.obtener(sesion_id)
        if foto is not None:
            return foto
    generacion, empezo = cache_estados.generacion(sesion_id), cache_estados.reloj()
    fresca = await leer_estado(sesion, sesion_id)
    cache_estados.guardar(fresca, generacion, empezo=empezo)
    return fresca


def coincide_etag(si_no_coincide: str | None, etag: str) -> bool:
    """`If-None-Match` (RFC 9110 §13.1.2): lista separada por comas, comparación débil."""
    if not si_no_coincide:
        return False
    valor = si_no_coincide.strip()
    if valor == "*":
        return True
    propio = etag.removeprefix("W/")
    return any(parte.strip().removeprefix("W/") == propio for parte in valor.split(","))


# ---------------------------------------------------------------------------
# Sesiones huérfanas (no es un reloj: AC-30.2, AC-30.8)
# ---------------------------------------------------------------------------


async def cerrar_huerfanas(sesion: AsyncSession, *, lote: int = LOTE_CIERRE) -> list[UUID]:
    """Cierra hasta `lote` sesiones vivas cuya mesa está de baja o cuyo restaurante está
    inactivo: el personal ya no puede llevarlas (`ciclo` exige los dos activos) y quedarían vivas
    para siempre y reaparecerían al reactivar la mesa. Confirma. Regresa sus ids."""
    # CTE materializado: se evalúa una sola vez (una subconsulta con `LIMIT` dentro de `IN`
    # puede reevaluarse y dar filas distintas; revisión de T-2.1, B3e).
    candidatas = (
        select(SesionGrupal.id)
        .where(
            en_fijos(SesionGrupal.estado, ESTADOS_VIVOS),
            or_(
                SesionGrupal.mesa_id.in_(select(Mesa.id).where(Mesa.activa.is_(False))),
                SesionGrupal.restaurante_id.in_(
                    select(Restaurante.id).where(Restaurante.activo.is_(False))
                ),
            ),
        )
        .order_by(SesionGrupal.id)
        .limit(lote)
        .with_for_update(key_share=True, skip_locked=True)
        .cte("candidatas")
        .prefix_with("MATERIALIZED")
    )
    cerradas = list(
        (
            await sesion.scalars(
                update(SesionGrupal)
                .where(SesionGrupal.id.in_(select(candidatas.c.id)))
                .values(estado="cerrada", fin=hora_actual())
                .returning(SesionGrupal.id)
                .execution_options(synchronize_session=False)
            )
        ).all()
    )
    # En la misma transacción, sus órdenes que se arman se cierran (importación en la función:
    # `orden` importa este módulo).
    from app.services import orden

    await orden.cerrar_ordenes_armando(sesion, cerradas)
    await sesion.commit()
    for sesion_id in cerradas:
        cache_estados.invalidar(sesion_id)
    if cerradas:
        log.info("sesiones huérfanas cerradas: %d", len(cerradas))
    return cerradas


Reloj = Callable[[], datetime]


class TrabajoPeriodico:
    """Tarea de fondo de cada worker (la arranca el *lifespan* de `app.main`): al arrancar y
    cada `INTERVALO_CIERRE_SEGUNDOS` corre `cerrar_huerfanas` con una sesión nueva que suelta
    al terminar (sin conexión retenida entre ciclos). Si muere sin apagado se relanza a los
    `PAUSA_REINICIO_SEGUNDOS`, como `app.services.procesador.Procesador`. Segura con N
    workers: `SKIP LOCKED` reparte las filas."""

    def __init__(
        self,
        fabrica: async_sessionmaker[AsyncSession],
        *,
        intervalo: float = INTERVALO_CIERRE_SEGUNDOS,
        lote: int = LOTE_CIERRE,
        reloj: Reloj = hora_actual,  # para las purgas de solicitudes y de la analítica
        vigilante: Vigilante | None = None,
        respaldos: VigiaDeRespaldos | None = None,
        almacen: Almacen | None = None,
    ) -> None:
        self.fabrica = fabrica
        self.almacen = almacen  # R2 (T-4.44): `None` = el de `Settings`, al usarlo
        self.vigilante = vigilante  # G1 (T-4.2): `None` = sin revisión (pruebas)
        self.respaldos = respaldos  # T-4.66: `None` donde no hay respaldos que mirar
        self.intervalo = intervalo
        self.lote = lote
        self.reloj = reloj
        self._importaciones_contadas_el: date | None = None  # T-4.72: una línea al día
        self._apagando = False
        self._tarea: asyncio.Task[None] | None = None

    def iniciar(self) -> asyncio.Task[None]:
        self._tarea = asyncio.create_task(self.correr(), name="trabajo-periodico-sesiones")
        self._tarea.add_done_callback(self._al_terminar)
        return self._tarea

    def _al_terminar(self, tarea: asyncio.Task[None]) -> None:
        if self._apagando:
            return
        motivo = "cancelada" if tarea.cancelled() else repr(tarea.exception())
        log.error("trabajo periódico: la tarea terminó sin apagado (%s); se relanza", motivo)
        asyncio.get_running_loop().call_later(PAUSA_REINICIO_SEGUNDOS, self._relanzar)

    def _relanzar(self) -> None:
        if not self._apagando:
            self.iniciar()

    async def detener(self) -> None:
        self._apagando = True
        if self._tarea is not None:
            self._tarea.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._tarea
        if self.vigilante is not None:
            await self.vigilante.soltar()  # suelta el candado de G1 para quien venga

    async def ciclo(self) -> int:
        """Corre los catorce pasos (huérfanas, solicitudes, aparatos sin recoger, códigos y pases de aparato,
        comprobaciones de correo, teléfonos del dueño, avisos de aparatos que ya no valen, avisos de comandas,
        las tres purgas de la analítica, las respuestas guardadas para repetir y las notas de hace más de 30
        días), G1, la revisión de los respaldos, el borrado de las fotos sin uso y la purga de las
        importaciones; el fallo de uno se registra y no detiene a los demás. Regresa cuántas huérfanas cerró."""
        total = 0
        try:
            total = await self._cerrar_huerfanas()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("trabajo periódico: falló el cierre de huérfanas")
        pasos = (
            (self._purgar_solicitudes, "la purga de solicitudes"),
            (self._baja_de_aparatos_sin_recoger, "la baja de aparatos sin recoger"),
            (self._purgar_codigos, "la purga de códigos de aparato"),
            (self._purgar_pases, "la purga de pases de aparato"),
            (self._purgar_comprobaciones, "la purga de comprobaciones de correo"),
            (self._purgar_telefonos, "la purga de teléfonos del dueño sin conectar"),
            (self._purgar_avisos_del_personal, "la purga de avisos de aparatos que ya no valen"),
            (self._purgar_avisos_de_comandas, "la purga de avisos de comandas"),
            # T-4.28 (ADR-022 punto 6): la visita y el conteo a 24 meses, los lotes a 24 h.
            (self._purgar_visitas, "la purga de visitas de la analítica"),
            (self._purgar_conteos, "la purga de conteos de la analítica"),
            (self._purgar_lotes, "la purga de lotes de la analítica"),
            (self._purgar_claves, "la purga de respuestas guardadas para repetir"),
            (self._vaciar_notas_viejas, "el vaciado de las notas a los 30 días"),
        )
        for paso, que in pasos:
            try:
                await paso()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("trabajo periódico: falló %s", que)
        if self.vigilante is not None:
            try:
                # G1: las comandas sin atender, al personal, al dueño y al correo (T-4.61). Va después de los
                # demás y se corta solo (`alertas.PLAZO_DE_LA_RONDA_S`): Resend colgado no los frena.
                await self.vigilante.revisar()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("trabajo periódico: falló la revisión de G1")
        if self.respaldos is not None:
            try:
                # T-4.66: que salgan respaldos. Después de G1, que es más urgente y quien gana el
                # candado; espera a R2 con plazo, así que una lista lenta no retrasa G1.
                await self.respaldos.revisar()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("trabajo periódico: falló la revisión de los respaldos")
        try:
            # Casi el último: tampoco pasa de su plazo, y nada urge que salga antes.
            await self._borrar_fotos_sin_uso()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("trabajo periódico: falló el borrado de fotos sin uso")
        try:
            # T-4.72: también espera a R2, con su propio plazo.
            await self._purgar_importaciones()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("trabajo periódico: falló la purga de importaciones")
        return total

    async def _cerrar_huerfanas(self) -> int:
        total = 0
        while True:
            async with self.fabrica() as sesion:
                cerradas = await cerrar_huerfanas(sesion, lote=self.lote)
            total += len(cerradas)
            if len(cerradas) < self.lote:
                return total

    async def _borrar_fotos_sin_uso(self) -> None:
        # Los archivos que nadie usa desde hace 35 días (T-4.44, 03 §7).
        from app.services import assets, fotos_sin_uso  # `assets` trae Pillow y boto3

        await fotos_sin_uso.borrar_pendientes(
            self.fabrica, self.almacen or assets.obtener_almacen(), ahora=self.reloj()
        )

    async def _purgar_importaciones(self) -> None:
        # La carta importada y su archivo: 90 días después de confirmarla, o 30 después de subirla si
        # nadie la confirmó (T-4.72, T-4.80, 03 §7).
        from app.services import assets, purga_importaciones

        ahora = self.reloj()
        fallo: Exception | None = None
        try:
            await purga_importaciones.purgar(
                self.fabrica, self.almacen or assets.obtener_almacen(), ahora=ahora
            )
        except Exception as error:  # una cancelación no entra aquí: al apagar no se cuenta
            fallo = error
        # Con la purga fallando es cuando más hace falta saber cuántas quedan.
        if self._importaciones_contadas_el != ahora.date():
            try:
                await purga_importaciones.contar_sin_confirmar(self.fabrica)
                self._importaciones_contadas_el = ahora.date()
            except Exception as error:
                if fallo is None:
                    raise
                log.warning("tampoco se contaron las importaciones: %s", type(error).__name__)
        if fallo is not None:
            raise fallo

    async def _purgar_solicitudes(self) -> None:
        # Solicitudes de entrada de antes de T-4.22: vencidas y su purga a las 24 h (03 §7).
        from app.services import entrada  # importa este módulo: se resuelve al llamar

        while True:
            async with self.fabrica() as sesion:
                vencidas, borradas = await entrada.purgar_solicitudes(
                    sesion, ahora=self.reloj(), lote=self.lote
                )
            if max(vencidas, borradas) < self.lote:
                return

    async def _baja_de_aparatos_sin_recoger(self) -> None:
        # Aparatos aprobados que nadie recogió (T-3.27, 03 §7).
        from app.services import aparatos

        async with self.fabrica() as sesion:
            await aparatos.dar_de_baja_sin_recoger(sesion)

    async def _purgar_codigos(self) -> None:
        # Códigos de aparato vencidos hace más de un día (T-3.27, 03 §7).
        from app.services import aparatos

        while True:
            async with self.fabrica() as sesion:
                borrados = await aparatos.purgar_codigos(sesion, lote=self.lote)
            if borrados < self.lote:
                return

    async def _purgar_pases(self) -> None:
        # Enlaces de «Usar este teléfono» vencidos hace más de un día (T-4.64, 03 §7).
        from app.services import aparatos

        while True:
            async with self.fabrica() as sesion:
                borrados = await aparatos.purgar_pases(sesion, lote=self.lote)
            if borrados < self.lote:
                return

    async def _purgar_comprobaciones(self) -> None:
        # Los correos para comprobar una dirección, a los 90 días (T-4.58, 03 §7).
        from app.services import correo_comprobado

        while True:
            async with self.fabrica() as sesion:
                borradas = await correo_comprobado.purgar(sesion, lote=self.lote)
            if borradas < self.lote:
                return

    async def _purgar_telefonos(self) -> None:
        # Los que no terminaron de conectarse, y los intentos de hace más de un día (T-4.59, 03 §7).
        from app.services import telefonos_dueno

        while True:
            async with self.fabrica() as sesion:
                borrados = await telefonos_dueno.purgar(sesion, lote=self.lote)
            if borrados < self.lote:
                return

    async def _purgar_avisos_del_personal(self) -> None:
        # Los de aparatos dados de baja o vencidos (T-4.70, 03 §7).
        from app.services import telefonos_personal

        while True:
            async with self.fabrica() as sesion:
                borrados = await telefonos_personal.purgar(sesion, lote=self.lote)
            if borrados < self.lote:
                return

    async def _purgar_avisos_de_comandas(self) -> None:
        # Lo que se avisó de una comanda sin atender, a las 48 h (T-4.61, 03 §7).
        from app.services import alertas

        while True:
            async with self.fabrica() as sesion:
                borrados = await alertas.purgar(sesion, lote=self.lote)
            if borrados < self.lote:
                return

    async def _purgar_visitas(self) -> None:
        while True:
            async with self.fabrica() as sesion:
                borradas = await analitica.purgar_visitas(
                    sesion, lote=self.lote, ahora=self.reloj()
                )
            if borradas < self.lote:
                return

    async def _purgar_conteos(self) -> None:
        while True:
            async with self.fabrica() as sesion:
                borrados = await analitica.purgar_conteos(
                    sesion, lote=self.lote, ahora=self.reloj()
                )
            if borrados < self.lote:
                return

    async def _purgar_lotes(self) -> None:
        while True:
            async with self.fabrica() as sesion:
                borrados = await analitica.purgar_lotes(sesion, lote=self.lote)
            if borrados < self.lote:
                return

    async def _purgar_claves(self) -> None:
        # Pueden repetir una nota para la cocina y duran 24 h, también sin tráfico (T-4.108, 03 §7).
        async with self.fabrica() as sesion:
            await idempotencia.purgar_vencidas(sesion, ahora=self.reloj(), lote=self.lote)

    async def _vaciar_notas_viejas(self) -> None:
        # Las notas para la cocina, 30 días después de confirmar el pedido (T-4.108, 03 §7).
        from app.services import derechos

        await derechos.vaciar_notas_viejas(self.fabrica, lote=self.lote, ahora=self.reloj())

    async def correr(self) -> None:
        log.info("trabajo periódico de sesiones en marcha")
        bucle = asyncio.get_running_loop()
        while True:
            inicio = bucle.time()
            try:
                await self.ciclo()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("trabajo periódico: el ciclo falló; se reintenta en el siguiente")
            # De principio a principio: lo que tardó R2 no atrasa los pasos de la vuelta siguiente.
            # Nunca sin pausa, aunque una vuelta dure más que el intervalo.
            falta = self.intervalo - (bucle.time() - inicio)
            await asyncio.sleep(max(falta, self.intervalo / 10))
