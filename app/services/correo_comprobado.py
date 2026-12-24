"""El correo comprobado (T-4.58, US-45, ADR-025 §7). Sin FastAPI.

Carta sólo le escribe a un restaurante en una dirección que alguien confirmó. Está comprobada si la
huella guardada en `restaurante` es la del correo de Ajustes, y eso pasa de dos formas:

- **Sola**, si es el correo con el que entra uno de sus dueños (`IdentidadFirebase.correo`, que sólo
  llega si Firebase lo da por verificado). Se anota al abrir el panel, con la cuenta, y vale mientras esa
  persona siga siendo dueña: se mira cada vez que se va a escribir, no al quitarle el rol.
- **Con el botón** del correo que Carta manda a esa dirección (`pedir`). Abrir el enlace no comprueba nada:
  hay programas que abren solos los enlaces de un correo.

`correo_que_vale` es **el único sitio que decide a qué dirección se le puede escribir**: lo usan
`alertas.leer_destino` y el correo de una baja. Un camino nuevo que escriba al correo de un restaurante
pasa por ahí.

**El enlace** lleva un pase firmado (el envío, el restaurante y la huella) después de `#`: no llega al
servidor ni a sus registros, y la página lo manda en el cuerpo. Sirve para comprobar sólo el último envío
del restaurante, 24 h, y si su correo sigue siendo ése. Para decir «No es para mí» sirve siempre, mientras
exista la fila. Un rechazo dura 90 días [supuesto], gana a cualquier «sí» y quita la comprobación sólo si
la dirección comprobada es la que rechaza. Lo levanta antes entrar al panel con la cuenta de ese buzón,
en los restaurantes donde esa persona es dueña.

**Dos huellas**, las dos HMAC con `SECRET_KEY` porque una dirección se adivina probando: la **exacta** (sin
contar mayúsculas) comprueba y quita; la del **buzón** cuenta envíos y rechazos, y para ella
`Lupe+1@x.example` es `lupe@x.example` y en Gmail los puntos no cuentan. Cambiar `SECRET_KEY` olvida lo comprobado
y los rechazos.

**Los topes** (`POR_RESTAURANTE`, `POR_CUENTA`, `POR_BUZON` y `ENTRE_TODOS`, en 24 h corridas) se cuentan en
la base con un candado único, así que valen igual con varios workers. Sólo gasta lo que salió o quizá
salió. A quien pide se le dice la hora exacta cuando el tope es suyo; si el que se llenó depende de otros
restaurantes, o si ese buzón ya le dijo «No es para mí» a tres, la respuesta es la misma y dice «mañana»:
así el panel no cuenta lo que hicieron otros.

**Candados, siempre en este orden:** la fila de `restaurante` (`FOR NO KEY UPDATE`, T-4.49), el candado
único y las filas de `comprobacion_correo`. Quien tiene el único nunca espera un restaurante, así que no se
abraza con dar de baja (que toma `restaurante` con el candado completo y después no pide nada de aquí). Lo
que decide se lee en la sentencia siguiente al candado, y nadie espera a Resend con uno en la mano.

**Ninguna dirección ni ningún pase** sale en el registro, en Sentry, en `/metrics` ni en una excepción.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import logging
import re
import time
from collections import deque
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum
from math import ceil
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    ColumnElement,
    Row,
    delete,
    exists,
    func,
    insert,
    select,
    text,
    update,
)
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.errores import ErrorCarta, mensaje_por_http, sqlstate_de
from app.db.models import ComprobacionCorreo, OperadorRestaurante, Restaurante
from app.services import permisos
from app.services.alertas import (
    PAUSA_DEL_EVENTO_S,
    Culpa,
    Enviador,
    ErrorCorreo,
    enviador_de,
    nombre_citado,
    una_direccion,
)

log = logging.getLogger("carta.correo")

DIA = timedelta(hours=24)
RECHAZO = timedelta(days=90)
# [supuestos, ADR-025 §7] En 24 h corridas. Dato por conseguir: cuántas pide el piloto (las filas de
# `comprobacion_correo` en staging tras T-4.7; 04 §11).
POR_RESTAURANTE = 3
POR_CUENTA = 3
POR_BUZON = 6
ENTRE_TODOS = 15
# [supuesto] A quien le dijeron «No es para mí» desde tantos restaurantes no se le pregunta más.
RECHAZOS_QUE_BASTAN = 3
# `pg_advisory_xact_lock(bigint)`: contar y anotar un envío, de uno en uno entre todos los workers.
CANDADO_UNICO = 4_207_190_058
PLAZO_CANDADO_MS = 3_000
# Un envío sin respuesta todavía puede estar en curso: hasta aquí nadie lo repite ni lo quita, y un segundo
# toque no manda otro. Es el doble de `alertas.PLAZO_CORREO_S`, que es total.
EN_CURSO = timedelta(seconds=20)
# [supuesto] Llamadas a Resend por minuto y proceso. Lo que falla no gasta de los topes de la base: sin
# este freno, pedir en bucle a una dirección que Resend no acepta le llenaría su límite por segundo, y las
# alertas de los demás restaurantes recibirían un 429.
INTENTOS_POR_MINUTO = 6

COMPROBACION = "comprobacion"

MENSAJE_OCUPADO = "Hay otra operación en curso; inténtalo en un momento."
MENSAJE_SIN_CORREO = "Por ahora no podemos mandar correos."
MENSAJE_NO_SALIO = "No pudimos mandar el correo. Inténtalo en unos minutos."
MENSAJE_DIRECCION = "No pudimos mandar nada a ese correo. Revisa que esté bien escrito."
MENSAJE_NO_CABEN = "Hoy ya no podemos mandar otro."
MENSAJE_NO_SIRVE = "Este enlace ya no sirve."


def enlace_de(pase: str) -> str:
    """La página del enlace. **El único sitio que arma su dirección**: cuando el panel tenga la suya
    (T-4.39), aquí se cambia `DOMINIO` por `DOMINIO_PANEL`."""
    return f"https://{settings.DOMINIO}/admin/correo#{pase}"


# ---------------------------------------------------------------------------
# Huellas y pase
# ---------------------------------------------------------------------------

_GMAIL = frozenset({"gmail.com", "googlemail.com"})


@dataclass(frozen=True)
class Huellas:
    exacta: str  # comprueba y quita la comprobación
    buzon: str  # cuenta envíos y rechazos


def _hmac(que: str) -> bytes:
    return hmac.new(settings.SECRET_KEY.encode(), que.encode(), hashlib.sha256).digest()


def huellas(texto: str | None) -> Huellas | None:
    """Las dos huellas de una dirección, o `None` si `texto` no es exactamente una. `una_direccion` sólo
    deja pasar ASCII, así que `lower()` baja lo mismo aquí que en cualquier otro sitio."""
    direccion = una_direccion(texto)
    if direccion is None:
        return None
    direccion = direccion.lower()
    local, _, dominio = direccion.rpartition("@")
    local = local.partition("+")[0] or local
    if dominio in _GMAIL:
        local, dominio = local.replace(".", ""), "gmail.com"
    return Huellas(
        exacta=_hmac(f"carta:correo:exacta:{direccion}").hex(),
        buzon=_hmac(f"carta:correo:buzon:{local}@{dominio}").hex(),
    )


# 22 y 43 caracteres separados por un punto: las dos formas que ya tachan `observabilidad` y la PWA.
_FORMA_DEL_PASE = re.compile(r"([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})")


def _b64(crudo: bytes) -> str:
    return base64.urlsafe_b64encode(crudo).rstrip(b"=").decode()


def pase_de(envio_id: UUID, restaurante_id: UUID, huella: str) -> str:
    """El mismo envío da siempre el mismo pase: repetir un correo que quizá salió manda el mismo cuerpo."""
    firma = _hmac(f"carta:correo:pase:{envio_id}:{restaurante_id}:{huella}")
    return f"{_b64(envio_id.bytes)}.{_b64(firma)}"


@dataclass(frozen=True)
class Envio:
    """El envío que dice un pase bien firmado."""

    id: UUID
    restaurante_id: UUID
    huella: str = field(repr=False)
    huella_buzon: str = field(repr=False)


def _no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


async def leer_pase(sesion: AsyncSession, pase: str) -> Envio:
    """El envío del pase. Uno inventado, cambiado o ya purgado da el mismo 404."""
    partes = _FORMA_DEL_PASE.fullmatch(pase)
    if partes is None:
        raise _no_encontrado()
    envio_id = UUID(bytes=base64.urlsafe_b64decode(partes[1] + "=="))
    fila = (
        await sesion.execute(
            select(
                ComprobacionCorreo.id,
                ComprobacionCorreo.restaurante_id,
                ComprobacionCorreo.huella,
                ComprobacionCorreo.huella_buzon,
            ).where(ComprobacionCorreo.id == envio_id, ComprobacionCorreo.motivo == COMPROBACION)
        )
    ).one_or_none()
    if fila is None or not hmac.compare_digest(
        pase_de(fila.id, fila.restaurante_id, fila.huella).partition(".")[2], partes[2]
    ):
        raise _no_encontrado()
    return Envio(fila.id, fila.restaurante_id, fila.huella, fila.huella_buzon)


# ---------------------------------------------------------------------------
# A qué dirección se le puede escribir
# ---------------------------------------------------------------------------


def columnas_del_correo() -> tuple[ColumnElement[Any], ...]:
    """Lo que `correo_que_vale` necesita, para una consulta que ya trae `restaurante`."""
    sigue = (
        exists()
        .where(
            OperadorRestaurante.restaurante_id == Restaurante.id,
            OperadorRestaurante.usuario_id == Restaurante.correo_comprobado_usuario_id,
            OperadorRestaurante.activo.is_(True),
            OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
        )
        .correlate(Restaurante)
    )
    return (
        Restaurante.email.label("correo"),
        Restaurante.correo_comprobado_huella.label("huella"),
        Restaurante.correo_comprobado_usuario_id.label("cuenta"),
        sigue.label("la_cuenta_sigue"),
    )


def correo_que_vale(fila: Row[Any]) -> str | None:
    """La dirección del restaurante, sólo si está comprobada."""
    suyas = huellas(fila.correo)
    if suyas is None or fila.huella is None or not hmac.compare_digest(suyas.exacta, fila.huella):
        return None
    if fila.cuenta is not None and not fila.la_cuenta_sigue:
        return None
    return una_direccion(fila.correo)


# ---------------------------------------------------------------------------
# Lo que hay: el restaurante, su último envío y los rechazos
# ---------------------------------------------------------------------------


class Estado(StrEnum):
    VACIO = "vacio"
    NO_SIRVE = "no_sirve"  # lo guardado no es una dirección
    DE_LA_CUENTA = "de_la_cuenta"
    COMPROBADO = "comprobado"
    FALTA = "falta"
    ESPERANDO = "esperando"
    SIN_SABER = "sin_saber"  # se mandó y no se sabe si salió
    RECHAZADO = "rechazado"


@dataclass(frozen=True)
class Situacion:
    """Cómo está el correo de un restaurante para quien pregunta. `puede_desde`: hoy ya no caben más, y
    hasta cuándo. `reintentar_en_s`: hasta entonces, pedirlo otra vez no manda nada (`EN_CURSO`). Quien no
    es su dueño sólo sabe si está comprobado."""

    correo: str | None = field(repr=False)
    estado: Estado
    es_dueno: bool
    puede_desde: datetime | None = None
    reintentar_en_s: int = 0


async def _leer(sesion: AsyncSession, restaurante_id: UUID) -> Row[Any] | None:
    return (
        await sesion.execute(
            select(
                Restaurante.nombre,
                Restaurante.slug,
                Restaurante.activo,
                func.clock_timestamp().label("ahora"),
                *columnas_del_correo(),
            ).where(Restaurante.id == restaurante_id)
        )
    ).one_or_none()


async def _ultimo(
    sesion: AsyncSession, restaurante_id: UUID
) -> Row[UUID, str, datetime, datetime | None] | None:
    return (
        await sesion.execute(
            select(
                ComprobacionCorreo.id,
                ComprobacionCorreo.huella,
                ComprobacionCorreo.pedida_en,
                ComprobacionCorreo.salio_en,
            )
            .where(
                ComprobacionCorreo.restaurante_id == restaurante_id,
                ComprobacionCorreo.motivo == COMPROBACION,
            )
            .order_by(ComprobacionCorreo.pedida_en.desc(), ComprobacionCorreo.id.desc())
            .limit(1)
        )
    ).one_or_none()


def _rechazos_de(buzon: str) -> tuple[ColumnElement[bool], ...]:
    return (
        ComprobacionCorreo.huella_buzon == buzon,
        ComprobacionCorreo.rechazada_en > func.clock_timestamp() - RECHAZO,
    )


async def _rechazado(sesion: AsyncSession, restaurante_id: UUID, buzon: str) -> bool:
    return bool(
        await sesion.scalar(
            select(
                exists().where(
                    ComprobacionCorreo.restaurante_id == restaurante_id, *_rechazos_de(buzon)
                )
            )
        )
    )


async def _es_dueno(sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID) -> bool:
    """Dueño activo de un restaurante abierto."""
    return bool(
        await sesion.scalar(
            select(
                exists().where(
                    OperadorRestaurante.restaurante_id == restaurante_id,
                    OperadorRestaurante.usuario_id == usuario_id,
                    OperadorRestaurante.activo.is_(True),
                    OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
                    Restaurante.id == OperadorRestaurante.restaurante_id,
                    Restaurante.activo.is_(True),
                )
            )
        )
    )


# restaurante_id, usuario_id, huella_buzon, motivo, pedida_en
_Gasto = Row[UUID, UUID | None, str, str, datetime]


async def _los_de_hoy(sesion: AsyncSession) -> Sequence[_Gasto]:
    """Todo lo que gastó de los topes en 24 h, del más viejo al más nuevo (como mucho `ENTRE_TODOS`)."""
    return (
        await sesion.execute(
            select(
                ComprobacionCorreo.restaurante_id,
                ComprobacionCorreo.usuario_id,
                ComprobacionCorreo.huella_buzon,
                ComprobacionCorreo.motivo,
                ComprobacionCorreo.pedida_en,
            )
            .where(ComprobacionCorreo.pedida_en > func.clock_timestamp() - DIA)
            .order_by(ComprobacionCorreo.pedida_en)
        )
    ).all()


def _hasta_cuando(marcas: list[datetime], maximo: int) -> datetime | None:
    """Cuándo cabe otro, o `None` si cabe ya."""
    return marcas[-maximo] + DIA if len(marcas) >= maximo else None


def _topes_propios(
    hoy: Sequence[_Gasto], restaurante_id: UUID, usuario_id: UUID
) -> datetime | None:
    del_restaurante = [
        f.pedida_en for f in hoy if f.restaurante_id == restaurante_id and f.motivo == COMPROBACION
    ]
    de_la_cuenta = [f.pedida_en for f in hoy if f.usuario_id == usuario_id]
    return max(
        (
            hasta
            for hasta in (
                _hasta_cuando(del_restaurante, POR_RESTAURANTE),
                _hasta_cuando(de_la_cuenta, POR_CUENTA),
            )
            if hasta is not None
        ),
        default=None,
    )


async def situacion(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, de_la_cuenta: str | None
) -> Situacion:
    """Lo que Ajustes le dice a esta persona. `puede_desde` sólo cuenta sus propios topes: los que
    dependen de otros se saben al pedir."""
    actual = await _leer(sesion, restaurante_id)
    if actual is None:
        raise _no_encontrado()
    estado = await _estado(sesion, restaurante_id, actual, de_la_cuenta)
    if not await _es_dueno(sesion, restaurante_id, usuario_id):
        return Situacion(actual.correo, _PARA_OTROS.get(estado, Estado.FALTA), False)
    puede_desde = None
    if estado in (Estado.FALTA, Estado.ESPERANDO):
        puede_desde = _topes_propios(await _los_de_hoy(sesion), restaurante_id, usuario_id)
    faltan = 0
    if estado in (Estado.ESPERANDO, Estado.SIN_SABER):
        ultimo = await _ultimo(sesion, restaurante_id)
        if ultimo is not None:
            faltan = max(0, ceil((ultimo.pedida_en + EN_CURSO - actual.ahora).total_seconds()))
    return Situacion(actual.correo, estado, True, puede_desde, faltan)


_PARA_OTROS = {
    Estado.VACIO: Estado.VACIO,
    Estado.NO_SIRVE: Estado.NO_SIRVE,
    Estado.COMPROBADO: Estado.COMPROBADO,
    Estado.DE_LA_CUENTA: Estado.COMPROBADO,
}


async def _estado(
    sesion: AsyncSession, restaurante_id: UUID, actual: Row[Any], de_la_cuenta: str | None
) -> Estado:
    if not (actual.correo or "").strip():
        return Estado.VACIO
    suyas = huellas(actual.correo)
    if suyas is None:
        return Estado.NO_SIRVE
    if correo_que_vale(actual) is not None:
        mias = huellas(de_la_cuenta)
        es_la_mia = mias is not None and mias.exacta == suyas.exacta
        return Estado.DE_LA_CUENTA if es_la_mia else Estado.COMPROBADO
    if await _rechazado(sesion, restaurante_id, suyas.buzon):
        return Estado.RECHAZADO
    ultimo = await _ultimo(sesion, restaurante_id)
    if ultimo is None or ultimo.huella != suyas.exacta or actual.ahora - ultimo.pedida_en >= DIA:
        return Estado.FALTA
    return Estado.SIN_SABER if ultimo.salio_en is None else Estado.ESPERANDO


# ---------------------------------------------------------------------------
# El candado del restaurante
# ---------------------------------------------------------------------------


@asynccontextmanager
async def _con_el_restaurante_tomado(
    sesion: AsyncSession, restaurante_id: UUID
) -> AsyncIterator[None]:
    """`FOR NO KEY UPDATE` con plazo, que vale también para el candado único. Sólo lo toma: lo que decide
    se lee después. Si algo se niega, lo suelta en el momento."""
    try:
        await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_MS}ms'"))
        await sesion.execute(
            select(Restaurante.id)
            .where(Restaurante.id == restaurante_id)
            .with_for_update(key_share=True)
        )
        yield
    except ErrorCarta:
        await sesion.rollback()
        raise
    except DBAPIError as error:
        if sqlstate_de(error) != "55P03":
            raise
        await sesion.rollback()
        raise ErrorCarta(
            "SERVICIO_OCUPADO", MENSAJE_OCUPADO, 503, cabeceras={"Retry-After": "3"}
        ) from None


async def _guardar_comprobado(
    sesion: AsyncSession, restaurante_id: UUID, huella: str | None, cuenta: UUID | None = None
) -> None:
    await sesion.execute(
        update(Restaurante)
        .where(Restaurante.id == restaurante_id)
        .values(correo_comprobado_huella=huella, correo_comprobado_usuario_id=cuenta)
        .execution_options(synchronize_session=False)
    )


# ---------------------------------------------------------------------------
# Solo: el correo con el que entra el dueño
# ---------------------------------------------------------------------------


async def comprobar_los_suyos(
    sesion: AsyncSession, usuario_id: UUID, de_la_cuenta: str | None
) -> None:
    """Al abrir el panel (AC-45.2): da por comprobado el correo de cada restaurante suyo que sea el de su
    cuenta, y levanta los rechazos de ese buzón. Casi siempre es una lectura y nada más. Si otra operación
    tiene el restaurante, lo deja para la próxima vez: esto nunca hace esperar al panel. Confirma."""
    mias = huellas(de_la_cuenta)
    if mias is None:
        return
    for restaurante_id in await _por_atender(sesion, usuario_id, mias):
        tomado = await sesion.scalar(
            select(Restaurante.id)
            .where(Restaurante.id == restaurante_id)
            .with_for_update(key_share=True, skip_locked=True)
        )
        if tomado is not None:
            await _lo_de_su_cuenta(sesion, restaurante_id, usuario_id, mias)
        await sesion.commit()


async def _por_atender(sesion: AsyncSession, usuario_id: UUID, mias: Huellas) -> list[UUID]:
    me_rechazaron = (
        exists()
        .where(
            ComprobacionCorreo.restaurante_id == Restaurante.id,
            ComprobacionCorreo.huella_buzon == mias.buzon,
            ComprobacionCorreo.rechazada_en.is_not(None),
        )
        .correlate(Restaurante)
    )
    filas = await sesion.execute(
        select(Restaurante.id, me_rechazaron.label("rechazo"), *columnas_del_correo())
        .join(OperadorRestaurante, OperadorRestaurante.restaurante_id == Restaurante.id)
        .where(
            OperadorRestaurante.usuario_id == usuario_id,
            OperadorRestaurante.activo.is_(True),
            OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
            Restaurante.activo.is_(True),
        )
        .order_by(Restaurante.id)
    )
    return [f.id for f in filas.all() if f.rechazo or _le_falta(f, usuario_id, mias)]


def _le_falta(fila: Row[Any], usuario_id: UUID, mias: Huellas) -> bool:
    """¿Hay que cambiar lo comprobado? Es mi correo y no está, o lo comprobó mi cuenta con otro que ya no
    es el suyo."""
    suyas = huellas(fila.correo)
    if suyas is not None and suyas.exacta == mias.exacta:
        return correo_que_vale(fila) is None
    return bool(fila.cuenta == usuario_id)


async def _lo_de_su_cuenta(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, mias: Huellas
) -> bool:
    """Con el restaurante tomado: ¿quedó comprobado porque es el correo de esta cuenta? Vuelve a leer el
    rol y el correo, que pudieron cambiar en la espera."""
    if not await _es_dueno(sesion, restaurante_id, usuario_id):
        return False
    await sesion.execute(
        update(ComprobacionCorreo)
        .where(
            ComprobacionCorreo.restaurante_id == restaurante_id,
            ComprobacionCorreo.huella_buzon == mias.buzon,
            ComprobacionCorreo.rechazada_en.is_not(None),
        )
        .values(rechazada_en=None)
        .execution_options(synchronize_session=False)
    )
    actual = await _leer(sesion, restaurante_id)
    assert actual is not None
    suyas = huellas(actual.correo)
    es_la_mia = suyas is not None and suyas.exacta == mias.exacta
    if _le_falta(actual, usuario_id, mias):
        if es_la_mia:
            await _guardar_comprobado(sesion, restaurante_id, mias.exacta, usuario_id)
        else:
            await _guardar_comprobado(sesion, restaurante_id, None)
    return es_la_mia


# ---------------------------------------------------------------------------
# Con el botón: pedir, y mandar
# ---------------------------------------------------------------------------

ASUNTO = "¿Quieres recibir aquí los avisos de un restaurante?"


def redactar(nombre: str, slug: str, enlace: str) -> tuple[str, str]:
    """El texto y su HTML. Lo primero es texto fijo de Carta; el nombre lo escribe el dueño, así que va
    citado y nunca en el asunto."""
    quien = f"{nombre_citado(nombre)} ({slug})"
    antes = (
        "Un restaurante que usa Carta quiere que sus avisos lleguen a este correo.",
        f"Restaurante: {quien}",
        "Abre la página y elige «Sí, avísenme aquí» o «No es para mí».",
    )
    despues = (
        "Si no contestas, aquí no llega ningún aviso. Para decir que sí tienes 24 horas.",
        "Por qué te llega: alguien escribió este correo en el panel de Carta de ese restaurante.",
    )
    parrafo = '<p style="margin:0 0 16px">{}</p>'
    boton = (
        '<p style="margin:0 0 24px"><a style="display:inline-block;padding:14px 28px;'
        "border-radius:28px;background:#4F1728;color:#FEF9F1;text-decoration:none;font-weight:600"
        f'" href="{html.escape(enlace)}">Abrir y contestar</a></p>'
    )
    cuerpo = (
        '<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#FEF9F1;'
        'color:#1A1A1A;font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">'
        + "".join(parrafo.format(html.escape(p)) for p in antes)
        + boton
        + "".join(parrafo.format(html.escape(p)) for p in despues)
        + "</body></html>"
    )
    return "\n\n".join((*antes, enlace, *despues)), cuerpo


class Mandador:
    """El camino a Resend de estos correos en un proceso, con su freno (`INTENTOS_POR_MINUTO`)."""

    def __init__(
        self, enviador: Enviador | None, *, reloj: Callable[[], float] = time.monotonic
    ) -> None:
        self.enviador = enviador
        self._reloj = reloj
        self._intentos: deque[float] = deque()
        self._con_evento: dict[str, float] = {}

    @property
    def puede(self) -> bool:
        return self.enviador is not None

    def tomar_turno(self) -> bool:
        ahora = self._reloj()
        while self._intentos and ahora - self._intentos[0] >= 60:
            self._intentos.popleft()
        if len(self._intentos) >= INTENTOS_POR_MINUTO:
            return False
        self._intentos.append(ahora)
        return True

    async def enviar(self, para: str, texto: str, cuerpo: str, envio_id: UUID) -> None:
        """Cualquier fallo es un `ErrorCorreo`: el mensaje de otra excepción podría llevar la dirección.
        La clave cambia con el cuerpo, porque con la misma y otro cuerpo Resend contesta 409."""
        assert self.enviador is not None
        resumen = hashlib.sha256(f"{para}\n{cuerpo}".encode()).hexdigest()[:16]
        try:
            await self.enviador.enviar(
                para, ASUNTO, texto, f"comprobar-{envio_id}-{resumen}", html=cuerpo
            )
        except ErrorCorreo:
            raise
        except Exception as error:
            raise ErrorCorreo(
                f"fallo inesperado al enviar ({type(error).__name__})", pudo_salir=True
            ) from None

    def anotar_fallo(self, restaurante_id: UUID, error: ErrorCorreo) -> None:
        """Al registro siempre; con la excepción (un evento de Sentry), el mismo fallo una vez por hora y
        nunca por una dirección que Resend no acepta."""
        ahora, mensaje = self._reloj(), str(error)
        ultimo = self._con_evento.get(mensaje)
        toca = error.culpa is not Culpa.DIRECCION and (
            ultimo is None or ahora - ultimo >= PAUSA_DEL_EVENTO_S
        )
        if toca:
            self._con_evento[mensaje] = ahora
        log.log(
            logging.ERROR if toca else logging.WARNING,
            "comprobación: el correo del restaurante %s %s (%s)",
            restaurante_id,
            "quizá salió" if error.pudo_salir else "no salió",
            error,
            exc_info=error if toca else None,
            extra={"restaurante_id": str(restaurante_id)},
        )


@dataclass(frozen=True)
class _PorMandar:
    id: UUID
    nuevo: bool  # lo anotó esta petición; si no, repite uno que no se sabe si salió
    para: str = field(repr=False)
    nombre: str
    slug: str
    huella: str = field(repr=False)


async def pedir(
    sesion: AsyncSession,
    mandador: Mandador,
    *,
    restaurante_id: UUID,
    usuario_id: UUID,
    de_la_cuenta: str | None,
    solo_si_falta: bool = False,
) -> Situacion:
    """Manda el correo del botón, si hace falta, y cuenta cómo quedó (AC-45.1). `solo_si_falta`: al guardar
    Ajustes no se repite uno que ya salió a esa dirección.

    404 si quien pide no es su dueño; 409 `YA_NO_CABEN_CORREOS` con `detalles.puede_desde` (AC-45.7) o
    `CORREO_NO_ACEPTADO` si Resend dice que esa dirección no sirve; 503 `SIN_CORREO`, `CORREO_NO_SALIO` o
    `SERVICIO_OCUPADO`. Con ninguno sale nada ni se gasta de los topes.

    Si no se sabe si salió, gasta, y volver a pedirlo repite **ese** correo con su misma clave: Resend no lo
    manda dos veces."""
    async with _con_el_restaurante_tomado(sesion, restaurante_id):
        por_mandar = await _apartar(
            sesion, mandador, restaurante_id, usuario_id, de_la_cuenta, solo_si_falta
        )
        await sesion.commit()
    if por_mandar is not None:
        await _mandar(sesion, mandador, restaurante_id, por_mandar)
    queda = await situacion(sesion, restaurante_id, usuario_id, de_la_cuenta)
    await sesion.commit()
    return queda


async def al_guardar(
    sesion: AsyncSession,
    mandador: Mandador,
    *,
    restaurante_id: UUID,
    usuario_id: UUID,
    de_la_cuenta: str | None,
) -> None:
    """Al guardar un correo en Ajustes o al dar de alta el restaurante: lo comprueba solo o manda el del
    botón, una vez (AC-45.1). Lo guardado ya quedó guardado, así que si el correo no sale no falla: Ajustes
    dice «Falta comprobarlo» y deja mandarlo. Un rechazo deshace la transacción: quien llama ya tiene lista
    su respuesta."""
    try:
        await pedir(
            sesion,
            mandador,
            restaurante_id=restaurante_id,
            usuario_id=usuario_id,
            de_la_cuenta=de_la_cuenta,
            solo_si_falta=True,
        )
    except ErrorCarta as error:
        log.info(
            "comprobación: al guardar no salió el correo del restaurante %s (%s)",
            restaurante_id,
            error.codigo,
            extra={"restaurante_id": str(restaurante_id)},
        )


async def _apartar(
    sesion: AsyncSession,
    mandador: Mandador,
    restaurante_id: UUID,
    usuario_id: UUID,
    de_la_cuenta: str | None,
    solo_si_falta: bool,
) -> _PorMandar | None:
    """Con el restaurante tomado: decide si sale un correo y lo anota. `None` si no hace falta."""
    if not await _es_dueno(sesion, restaurante_id, usuario_id):
        raise _no_encontrado()
    mias = huellas(de_la_cuenta)
    if mias is not None and await _lo_de_su_cuenta(sesion, restaurante_id, usuario_id, mias):
        return None
    actual = await _leer(sesion, restaurante_id)
    assert actual is not None
    estado = await _estado(sesion, restaurante_id, actual, de_la_cuenta)
    if estado not in (Estado.FALTA, Estado.ESPERANDO, Estado.SIN_SABER):
        return None
    if solo_si_falta and estado is not Estado.FALTA:
        return None
    suyas, para = huellas(actual.correo), una_direccion(actual.correo)
    assert suyas is not None and para is not None
    ultimo = await _ultimo(sesion, restaurante_id)
    repetir = ultimo if estado is Estado.SIN_SABER else None
    recien = ultimo is not None and actual.ahora - ultimo.pedida_en < EN_CURSO
    if recien and estado is not Estado.FALTA:
        return None  # está saliendo, o es un segundo toque
    if not mandador.puede:
        raise ErrorCarta("SIN_CORREO", MENSAJE_SIN_CORREO, 503)
    if repetir is None:
        hora = await _exigir_que_quepa(sesion, restaurante_id, usuario_id, suyas.buzon)
    if not mandador.tomar_turno():
        raise ErrorCarta("CORREO_NO_SALIO", MENSAJE_NO_SALIO, 503, cabeceras={"Retry-After": "60"})
    if repetir is not None:
        return _PorMandar(repetir.id, False, para, actual.nombre, actual.slug, suyas.exacta)
    nuevo = uuid4()
    if (
        ultimo is not None
    ):  # el último es siempre el más nuevo, aunque el reloj de la base retroceda
        hora = max(hora, ultimo.pedida_en + timedelta(microseconds=1))
    await sesion.execute(
        insert(ComprobacionCorreo).values(
            id=nuevo,
            restaurante_id=restaurante_id,
            usuario_id=usuario_id,
            motivo=COMPROBACION,
            huella=suyas.exacta,
            huella_buzon=suyas.buzon,
            pedida_en=hora,
        )
    )
    return _PorMandar(nuevo, True, para, actual.nombre, actual.slug, suyas.exacta)


async def _exigir_que_quepa(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, buzon: str
) -> datetime:
    """Los topes, con el candado único tomado hasta el `commit()`. Devuelve la hora de la base."""
    await sesion.execute(select(func.pg_advisory_xact_lock(CANDADO_UNICO)))
    hoy = await _los_de_hoy(sesion)
    ya_no = (
        await sesion.execute(
            select(
                func.count(ComprobacionCorreo.restaurante_id.distinct()).label("restaurantes"),
                func.clock_timestamp().label("ahora"),
            ).where(*_rechazos_de(buzon))
        )
    ).one()
    al_buzon = [f for f in hoy if f.huella_buzon == buzon and f.motivo == COMPROBACION]
    if (
        len(hoy) >= ENTRE_TODOS
        or len(al_buzon) >= POR_BUZON
        or ya_no.restaurantes >= RECHAZOS_QUE_BASTAN
    ):
        # Depende de otros restaurantes: los tres casos se contestan igual.
        raise _no_caben(ya_no.ahora + DIA)
    if (hasta := _topes_propios(hoy, restaurante_id, usuario_id)) is not None:
        raise _no_caben(hasta)
    ahora: datetime = ya_no.ahora
    return ahora


def _no_caben(desde: datetime) -> ErrorCarta:
    return ErrorCarta(
        "YA_NO_CABEN_CORREOS", MENSAJE_NO_CABEN, 409, {"puede_desde": desde.isoformat()}
    )


async def _mandar(
    sesion: AsyncSession, mandador: Mandador, restaurante_id: UUID, envio: _PorMandar
) -> None:
    """Sin transacción ni conexión mientras contesta Resend. Lo que seguro no salió se quita, y así no
    gasta; lo que quizá salió se queda como está."""
    enlace = enlace_de(pase_de(envio.id, restaurante_id, envio.huella))
    texto, cuerpo = redactar(envio.nombre, envio.slug, enlace)
    esta = (ComprobacionCorreo.id == envio.id, ComprobacionCorreo.salio_en.is_(None))
    try:
        await mandador.enviar(envio.para, texto, cuerpo, envio.id)
    except ErrorCorreo as error:
        mandador.anotar_fallo(restaurante_id, error)
        if error.pudo_salir:
            return
        if envio.nuevo:
            # Pasado `EN_CURSO` otra petición pudo repetirlo, y ese correo sí puede haber salido.
            await sesion.execute(
                delete(ComprobacionCorreo).where(
                    *esta, ComprobacionCorreo.pedida_en > func.clock_timestamp() - EN_CURSO
                )
            )
            await sesion.commit()
        if error.culpa is Culpa.DIRECCION:
            raise ErrorCarta("CORREO_NO_ACEPTADO", MENSAJE_DIRECCION, 409) from None
        raise ErrorCarta("CORREO_NO_SALIO", MENSAJE_NO_SALIO, 503) from None
    await sesion.execute(
        update(ComprobacionCorreo)
        .where(*esta)
        .values(salio_en=func.clock_timestamp())
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()
    log.info(
        "comprobación: salió el correo del restaurante %s",
        restaurante_id,
        extra={"restaurante_id": str(restaurante_id)},
    )


# ---------------------------------------------------------------------------
# El enlace
# ---------------------------------------------------------------------------


async def quien_pregunta(sesion: AsyncSession, envio: Envio) -> str | None:
    """El nombre, citado, del restaurante que quiere avisar ahí; `None` si el enlace ya no sirve para
    comprobar, sin decir por qué (AC-45.3, AC-45.5). No escribe nada."""
    actual = await _leer(sesion, envio.restaurante_id)
    if actual is None or not await _sirve(sesion, envio, actual):
        return None
    return nombre_citado(actual.nombre)


async def _sirve(sesion: AsyncSession, envio: Envio, actual: Row[Any]) -> bool:
    suyas = huellas(actual.correo)
    if not actual.activo or suyas is None or suyas.exacta != envio.huella:
        return False
    ultimo = await _ultimo(sesion, envio.restaurante_id)
    if ultimo is None or ultimo.id != envio.id or actual.ahora - ultimo.pedida_en >= DIA:
        return False
    return not await _rechazado(sesion, envio.restaurante_id, envio.huella_buzon)


async def aceptar(sesion: AsyncSession, envio: Envio) -> None:
    """«Sí, avísenme aquí». 409 `ENLACE_YA_NO_SIRVE` y no cambia nada si no es el último envío, cumplió 24
    h, el correo es otro, dijeron que no o el restaurante está apagado. Repetirlo contesta lo mismo."""
    async with _con_el_restaurante_tomado(sesion, envio.restaurante_id):
        actual = await _leer(sesion, envio.restaurante_id)
        if actual is None or not await _sirve(sesion, envio, actual):
            raise ErrorCarta("ENLACE_YA_NO_SIRVE", MENSAJE_NO_SIRVE, 409)
        await _guardar_comprobado(sesion, envio.restaurante_id, envio.huella)
        await sesion.commit()


async def rechazar(sesion: AsyncSession, envio: Envio) -> None:
    """«No es para mí» (AC-45.4): vale aunque el enlace haya vencido o el restaurante esté apagado. Quita
    la comprobación sólo si la dirección comprobada es ésta."""
    async with _con_el_restaurante_tomado(sesion, envio.restaurante_id):
        actual = await _leer(sesion, envio.restaurante_id)
        await sesion.execute(
            update(ComprobacionCorreo)
            .where(ComprobacionCorreo.id == envio.id)
            .values(rechazada_en=func.clock_timestamp())
            .execution_options(synchronize_session=False)
        )
        if actual is not None and actual.huella == envio.huella:
            await _guardar_comprobado(sesion, envio.restaurante_id, None)
        await sesion.commit()


# ---------------------------------------------------------------------------
# La purga
# ---------------------------------------------------------------------------


async def purgar(sesion: AsyncSession, *, lote: int = 500) -> int:
    """Quita hasta `lote` envíos de hace más de 90 días, contados desde el rechazo si lo hubo (03 §7). Se
    queda el de la dirección comprobada: mientras le lleguen avisos, su «No es para mí» tiene que servir.
    La llama `sesion.TrabajoPeriodico`. Confirma."""
    en_uso = (
        exists()
        .where(
            Restaurante.id == ComprobacionCorreo.restaurante_id,
            Restaurante.correo_comprobado_huella == ComprobacionCorreo.huella,
        )
        .correlate(ComprobacionCorreo)
    )
    viejas = (
        select(ComprobacionCorreo.id)
        .where(
            func.greatest(ComprobacionCorreo.pedida_en, ComprobacionCorreo.rechazada_en)
            < func.clock_timestamp() - RECHAZO,
            ~en_uso,
        )
        .limit(lote)
        .scalar_subquery()
    )
    borradas = await sesion.execute(
        delete(ComprobacionCorreo).where(ComprobacionCorreo.id.in_(viejas))
    )
    await sesion.commit()
    return int(borradas.rowcount or 0)  # type: ignore[attr-defined]


_mandador: Mandador | None = None


def obtener_mandador() -> Mandador:
    """El del proceso. Las pruebas lo cambian con `app.dependency_overrides`."""
    global _mandador
    if _mandador is None:
        _mandador = Mandador(enviador_de(settings))
    return _mandador


__all__ = [
    "ASUNTO",
    "al_guardar",
    "Envio",
    "Estado",
    "Huellas",
    "Mandador",
    "Situacion",
    "aceptar",
    "columnas_del_correo",
    "comprobar_los_suyos",
    "correo_que_vale",
    "enlace_de",
    "huellas",
    "leer_pase",
    "obtener_mandador",
    "pase_de",
    "pedir",
    "purgar",
    "quien_pregunta",
    "rechazar",
    "redactar",
    "situacion",
]
