"""G1: comandas sin atender (T-4.2 y T-4.29, 01 §4, 05 §5). Sin FastAPI.

Cada 5 minutos (como un paso más de `app.services.sesion.TrabajoPeriodico`) se buscan las
comandas `abierta` sin `atendida_en` con más de `Settings.G1_UMBRAL_MINUTOS` (10) desde que se
crearon: las que el personal no vio. Hay dos destinos (decisión B17 de Calvin del 20 de diciembre
de 2026):

- **A cada restaurante, sólo las suyas**, en `restaurante.email` (panel → Ajustes → Correo): mesa,
  ronda y minutos, **sin ningún dato del comensal**. Un correo por restaurante y revisión, con el
  número real de comandas nuevas y las `MAX_POR_RESTAURANTE` más viejas; las demás van en el
  siguiente. Dos restaurantes con la misma dirección reciben dos correos: nunca se agrupa por
  dirección, siempre por `restaurante_id`. La dirección, el nombre, si sigue activo y qué comandas
  siguen sin atender se leen **justo antes de enviar**, por el id del restaurante.
- **A Carta** (`ALERTAS_CORREO_PARA`), un resumen sólo cuando el fallo parece de la plataforma:
  comandas sin atender en al menos `MIN_RESTAURANTES_RESUMEN` restaurantes **y** en la mitad o más
  de los que tienen mesas con movimiento en las últimas `VENTANA_MAXIMA_HORAS`, contado todo en una
  sola sentencia (`contar_panorama`). Dice cuántos restaurantes y cuántas comandas, sin mesas ni
  nombres. Sin esa variable no hay resumen. Sale como mucho uno por `PAUSA_RESUMEN_S` y sólo con
  alguna comanda más nueva que las del anterior. **Riesgo aceptado:** los restaurantes con mesas
  abiertas suben el denominador, así que una cuenta con varios restaurantes de mentira puede callar
  el resumen (no los correos de cada quien).

Un restaurante sin correo, o con uno sin comprobar (`CORREO_SIN_COMPROBAR`), sólo queda
en el log (una línea por comanda, una vez, de sus `MAX_POR_RESTAURANTE` más viejas); uno inactivo no
recibe nada. Lo mismo pasa con todos sin `RESEND_API_KEY` y `ALERTAS_CORREO_DE`.

**El correo sólo recibe si está comprobado** (`correo_comprobado.correo_que_vale`, T-4.58): es el de la
cuenta de su dueño, o quien lo recibe dijo que sí. El nombre lo escribe el dueño y podría traer un enlace.
Por eso cada correo empieza con un texto fijo de Carta, el nombre va después entre comillas, corto y sin nada que un programa de correo
vuelva enlace (`nombre_citado`; un teléfono sí puede quedar tocable), con el `slug` al lado, y dice
por qué llega y cómo dejar de recibirlo. Pasados los topes, sus comandas sólo quedan en el log.

**Los topes son de 24 h corridas**, no de un día: Resend cuenta por día UTC y una ventana móvil es la
única que cabe en cualquier día. Son `MAX_CORREOS_POR_RESTAURANTE` por restaurante,
`MAX_CORREOS_POR_CUENTA` entre todos los de un mismo dueño y `MAX_CORREOS_DEL_PROCESO` entre todos.
Pasado el de la cuenta o el común sólo sale el **primer** correo de cada restaurante en 24 h, para que
uno ruidoso no deje mudo a otro; del común, un evento de Sentry lo dice una vez cada 24 h. Esos primeros
no tienen freno.

**El tope de la cuenta** cuenta cada correo a los dueños activos de ese restaurante cuando sale. Con dos
dueños sólo frena si los dos lo pasaron: quien gasta el suyo con otros restaurantes no deja sin avisos a
su socio. Lo que ya se contó se queda aunque alguien deje de ser dueño o dé de baja el restaurante.

**Los tres viven en la memoria del proceso** que revisa, junto a lo ya avisado. Un reinicio los pone en
cero, y si el candado cambia de worker, el nuevo empieza los suyos. El tope real es entonces **24 por
restaurante, 24 por cuenta y 80 entre todos por cada proceso que haya revisado en esas 24 h**: con 2
workers y sin despliegues, el doble como mucho (el candado sólo cambia si el líder pierde su conexión);
cada despliegue o caída suma otro tanto por cada proceso nuevo que llegue a revisar. Un proceso no pasa de
los suyos aunque pierda y recupere el candado.

**Los avisos de respaldos** (`app.services.respaldos`, T-4.66) salen por `avisar_a_carta`: a
`ALERTAS_CORREO_PARA`, contados dentro de los `MAX_CORREOS_DEL_PROCESO`. El primero en 24 h sale
aunque estén llenos, igual que el primero de cada restaurante.

**Cuántos correos caben en un día, la única cuenta** (los demás documentos citan ésta): 80 alertas, 24
resúmenes a Carta, 15 para comprobar un correo (`correo_comprobado`) y 15 de bajas (6 + 3 + 6,
`aviso_de_baja`) son **134 con un solo proceso**, más que los 100 diarios del plan gratis de Resend, y los
primeros de cada restaurante van aparte. Las alertas, los resúmenes y las bajas se cuentan por proceso; las
comprobaciones, en la base, así que no se multiplican. El primer aviso de respaldos va aparte, como los
primeros de cada restaurante. Son máximos que no se han visto juntos: pasados los
100, Resend contesta 429 y las alertas esperan a que vuelva, sin perderse.

**Un mismo aviso no se repite cada 5 minutos, con N workers y sin base nueva.** Sólo un worker
revisa: el que logra `pg_try_advisory_lock` sobre una conexión propia (fuera del pool, como la
escucha de avisos: el candado vive tanto como esa conexión, así que no se filtra al pool). Ese
worker recuerda en memoria qué comandas ya avisó; una que salió en un correo confirmado no vuelve a
salir. Si el líder muere o pierde su conexión, otro toma el candado en el siguiente ciclo y, con la
memoria vacía, **repite una vez** lo que siga sin atender (también el resumen): es el límite aceptado
de no guardar el estado en la base. Lo que sólo quedó en el log no cuenta como avisado: si el dueño
pone su correo o se libera el tope, sale en el siguiente correo mientras siga sin atender.

**Un fallo no arrastra a los demás.** Qué pasa depende de quién falló (`Culpa`, con los códigos de la
documentación de errores de Resend, leída el 22 de diciembre de 2026):

- **La cuenta** (llave, permiso, cuota, tasa): los demás fallarían igual, así que la ronda se corta.
  Se vuelve a intentar en el ciclo siguiente, o con `Retry-After`, cuando diga (como mucho
  `PAUSA_MAXIMA_S`). Es un evento de Sentry, y el mismo fallo (el mismo mensaje) no da otro en
  `PAUSA_DEL_EVENTO_S` mientras no salga ningún correo: lo demás es una línea del log. Las comandas de
  quien cortó y de quienes no tuvieron turno, y las que aparecen en la espera, quedan en el log
  (`CORREO_EN_PAUSA`, una vez cada una, de las `MAX_POR_RESTAURANTE` más viejas de cada restaurante) y
  salen por correo cuando la cuenta vuelve. Quien cortó una ronda (también el resumen a Carta) va al
  final de las siguientes hasta que le salga un correo: si el rechazo fuera por su dirección, los
  demás no esperan detrás.
- **La dirección** (400, 422 y otro 4xx): no se vuelve a intentar hasta que el dueño la cambie o pasen
  `VENTANA_DEL_TOPE_S`, con un evento por restaurante en ese lapso.
- **El camino** (sin conexión, plazo agotado, 5xx, una respuesta que no se entiende): se reintenta en
  el ciclo siguiente y la ronda sigue; sólo el primero de la ronda es un evento, lo demás va al log.

Un envío que **quizá** salió (todo lo del camino menos «sin conexión») se repite con **la misma clave
de idempotencia y el mismo cuerpo**, que Resend reconoce 24 h y no vuelve a mandar (con otro cuerpo
responde 409); por eso cuenta una sola vez para los topes. Son `MAX_ENVIOS_POR_AVISO` como mucho, para
que un cuerpo congelado no deje esperando a las comandas nuevas. Después el aviso se cierra **sin dar
sus comandas por avisadas** (dejan su línea en el log, `CORREO_SIN_CONFIRMAR`) y en la revisión
siguiente nace otro, con otra clave y todo lo que siga sin atender. **Mejor un correo repetido que una
alerta perdida**, y tiene dos costos:

- Si los correos sí salían y lo que fallaba era la respuesta, al dueño le llega uno repetido cada 15
  minutos como mucho (tres revisiones), hasta su tope de 24 h.
- Una caída larga de Resend gasta de los dos topes hasta 4 por hora y restaurante. Cuando Resend vuelve,
  pueden callar a alguien: uno solo llega a sus 24 en 6 h, y diez a la vez, a los 80 en 2 h.

El resumen a Carta que quizá salió no se repite: gasta su hora como si hubiera salido.

La ronda de envíos se corta a los `PLAZO_DE_LA_RONDA_S` (el trabajo periódico tiene más pasos): los que
faltan van en el ciclo siguiente, sin línea en el log. Va primero quien menos correos lleva en 24 h;
entre iguales, quien hace más que no se intenta; y luego, quien tiene la comanda nueva más vieja.

Las llaves y las direcciones nunca van al log, a Sentry ni al mensaje de una excepción: lo que
identifica a un restaurante ahí es su `restaurante_id`.
"""

from __future__ import annotations

import asyncio
import enum
import logging
import re
import time
from collections import deque
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Protocol
from uuid import UUID, uuid4

import asyncpg
import httpx
from sqlalchemy import ColumnElement, Select, all_, func, literal, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.db.models import (
    Comanda,
    EstadoComanda,
    Mesa,
    OperadorRestaurante,
    Restaurante,
    SesionGrupal,
)
from app.schemas.comun import limpiar_texto
from app.services import permisos

log = logging.getLogger("carta.alertas")

# `pg_try_advisory_lock(bigint)`: una sola clave de este servicio. Las demás (`aparatos`,
# `importaciones`, la migración) usan `pg_advisory_xact_lock` con otras claves.
CANDADO_G1 = 4_207_190_001
# Lo que esa conexión puede callar antes de que la base la corte y suelte el candado (T-4.94). Sin esto, el
# de un worker que desaparece sin avisar dura ≈ 2 h, y nadie más revisa. Entre dos usos pasa lo que dura una
# vuelta entera de `TrabajoPeriodico`: con menos, un líder sano lo perdería y la misma comanda sonaría dos
# veces. La cuenta la hace `test_el_plazo_del_candado_cabe_en_la_vuelta_mas_larga`.
CANDADO_QUIETO_S = 900.0
# [supuesto] Una comanda abierta de hace más de esto ya no es una alerta, es un residuo: la sesión se
# quedó sin cerrar o la comanda sin atender mientras la mesa se cerró, y reenviarla en cada despliegue
# sería ruido. Es también el movimiento que hace falta para contar una mesa abierta en el resumen (una
# olvidada de ayer no cuenta). Dato por conseguir: cuántas comandas llegan a este límite en el piloto
# (la línea `G1: comanda sin atender` de los logs de staging tras T-4.7; 04 §11).
VENTANA_MAXIMA_HORAS = 6
# [supuesto] Comandas nuevas por restaurante que entran a la consulta y a su correo (las más viejas):
# 200 comandas viejas de un restaurante no dejan ciego a G1 para los demás. Mismo dato por conseguir.
# Es el único tope de la consulta: uno **global** (T-4.2 tenía 200) dejaba que las comandas de diez
# restaurantes callaran el aviso del undécimo.
MAX_POR_RESTAURANTE = 20
# Los topes cuentan 24 h corridas (ver la cabecera del módulo).
VENTANA_DEL_TOPE_S = 24 * 3600.0
# [supuesto, tarjeta B17] Correos por restaurante en 24 h: dos por hora en 12 h de servicio. Dato por
# conseguir: cuántos manda el piloto (la línea `G1: correo enviado` con su `restaurante_id`).
MAX_CORREOS_POR_RESTAURANTE = 24
# [supuesto, T-4.58] Correos en 24 h entre todos los restaurantes de un mismo dueño: sin él, una cuenta
# con cuatro restaurantes de mentira gasta los 80 de todos. Dato por conseguir: cuántos restaurantes
# tiene quien más tiene en el piloto y cuántas alertas reciben al día (la misma línea del log).
MAX_CORREOS_POR_CUENTA = 24
# [supuesto] Correos a restaurantes en 24 h de todo el proceso: deja 20 de los 100 diarios de Resend
# al resumen y a otro proceso. Mismo dato por conseguir.
MAX_CORREOS_DEL_PROCESO = 80
# [supuesto] Envíos del mismo aviso cuando no se sabe si salió: el primero y dos repeticiones (10 min).
# Después nace otro con lo que siga sin atender: nunca se da por avisado lo que no se confirmó.
MAX_ENVIOS_POR_AVISO = 3
# [supuesto, tarjeta B17] El fallo parece de la plataforma con comandas sin atender en al menos estos
# restaurantes **y** en la mitad o más de los que tienen mesas con movimiento. Mismo dato por conseguir.
MIN_RESTAURANTES_RESUMEN = 2
# [supuesto] Un resumen a Carta como mucho cada hora: un fallo de varias horas no manda doce correos
# por hora, y uno que se va y vuelve tampoco. Mismo dato por conseguir.
PAUSA_RESUMEN_S = 3600.0
PLAZO_CONEXION_S = 5.0
PLAZO_CONSULTA_S = 5.0
PLAZO_CORREO_S = 10.0
# [supuesto] Lo que una revisión dedica a enviar antes de dejar el resto para la siguiente (el envío
# en curso termina: hasta `PLAZO_CORREO_S` más). Con Resend colgado son 6 o 7 envíos y no uno por
# restaurante. Dato por conseguir: cuánto tarda un envío real (T-4.7).
PLAZO_DE_LA_RONDA_S = 60.0
# [supuesto] Lo más que se obedece un `Retry-After`: una cabecera absurda no apaga G1 todo el día.
PAUSA_MAXIMA_S = 3600.0
# [supuesto] Un mismo fallo de la cuenta es un evento de Sentry como mucho cada hora: con la llave mala
# o la cuota agotada serían 12 por hora, que esconden los errores de verdad.
PAUSA_DEL_EVENTO_S = 3600.0
URL_RESEND = "https://api.resend.com/emails"
LARGO_DEL_NOMBRE = 60

# **Una** dirección simple: la regla de `<input type="email">` (WHATWG) con un punto obligado en el
# dominio y una terminación que empieza con letra, y además sin puntos seguidos ni en las orillas y sin
# `=?`, el principio de una palabra codificada (RFC 2047) que un servidor de correo podría descifrar.
# Sin espacios, comas, `;`, `<>`, comillas, saltos de línea ni letras fuera de ASCII. La misma regla
# vive en `esCorreo` (`frontend/src/admin/ajustes/servicio.ts`), con los mismos casos en las dos pruebas.
_DIRECCION = re.compile(
    r"(?!.*=\?)(?=[^@]{1,64}@)"
    r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
    r"@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]"
)
LARGO_MAXIMO_DIRECCION = 254

# Un punto (también los que IDNA trata como punto) pegado a lo que sigue: lo que hace un dominio.
_PUNTO_PEGADO = re.compile("(?<=\\S)[.\u2024\u3002\uff0e\uff61](?=[\\w\u200c\u200d])")

# Quién falló, por el código de Resend. 400 y 422 hablan de un campo (aquí el único que cambia es la
# dirección), salvo por estos comienzos de su mensaje: el 400 «API key is invalid» está en su
# documentación; el del remitente mal escrito no, es una precaución. Se mira el **comienzo** porque
# el resto del mensaje podría repetir lo que escribió el dueño.
_CODIGOS_DE_LA_CUENTA = frozenset({401, 402, 403, 404, 405, 429})
_MENSAJES_DE_LA_CUENTA = ("api key is invalid", "invalid `from`")
# 409: la clave de idempotencia ya se usó (o su envío sigue en curso), así que el primero quizá salió.
_CODIGOS_QUIZA_SALIO = frozenset({408, 409})
# Los únicos nombres de error de Resend que se escriben en un mensaje: sin ellos no se distingue una
# cuota agotada de demasiadas peticiones por segundo. Nada más del cuerpo sale de aquí.
_NOMBRES_CONOCIDOS = frozenset(
    {
        "daily_quota_exceeded",
        "invalid_permission",
        "missing_api_key",
        "monthly_quota_exceeded",
        "rate_limit_exceeded",
        "restricted_api_key",
        "suspended_api_key",
    }
)


class Culpa(enum.Enum):
    """De quién es el fallo de un envío: decide si se corta la ronda y cuándo se reintenta."""

    CUENTA = "cuenta"
    DIRECCION = "direccion"
    CAMINO = "camino"


class EnvioACarta(enum.Enum):
    """Qué pasó con un correo a Carta que no es de G1 (`Vigilante.avisar_a_carta`)."""

    ENVIADO = "enviado"
    QUIZA = "quiza"  # quizá salió: no cuenta como enviado y se repite con la misma clave
    NO = "no"  # seguro que no salió: freno, rechazo o fallo
    SIN_CORREO = "sin_correo"  # sin Resend o sin `ALERTAS_CORREO_PARA`: no hay a dónde


class ErrorCorreo(Exception):
    """El correo no salió, o no se sabe (`pudo_salir`). El mensaje nunca lleva la llave, la
    dirección ni el cuerpo de la respuesta."""

    def __init__(
        self,
        mensaje: str,
        *,
        pudo_salir: bool = False,
        culpa: Culpa = Culpa.CAMINO,
        esperar_s: float | None = None,
    ) -> None:
        super().__init__(mensaje)
        self.pudo_salir = pudo_salir
        self.culpa = culpa
        self.esperar_s = esperar_s


@dataclass(frozen=True)
class ComandaSinAtender:
    comanda_id: UUID
    restaurante_id: UUID
    restaurante: str
    mesa: int
    ronda: int
    minutos: int
    # Cuántas tiene su restaurante en total, también las que no caben en `MAX_POR_RESTAURANTE`.
    total: int = 1


@dataclass(frozen=True)
class Panorama:
    """La revisión en números, de una sola sentencia: restaurantes con comandas sin atender, cuántas
    comandas son (sin el tope por restaurante), restaurantes con mesas con movimiento (siempre
    incluye a los primeros) y de cuándo es la comanda sin atender más nueva."""

    con_alerta: int
    comandas: int
    con_mesas: int
    mas_nueva: datetime | None = None

    @property
    def parece_de_la_plataforma(self) -> bool:
        return self.con_alerta >= MIN_RESTAURANTES_RESUMEN and self.con_alerta * 2 >= self.con_mesas


@dataclass(frozen=True)
class Destino:
    """El restaurante como está ahora mismo. `correo` viene sólo si está comprobado, y no sale en el
    `repr`; `sin_comprobar`: hay uno guardado, y no lo está. `duenos`: sus dueños activos, para el tope de la cuenta."""

    nombre: str
    slug: str
    correo: str | None = field(repr=False)
    duenos: tuple[UUID, ...] = ()
    sin_comprobar: bool = False


@dataclass
class Aviso:
    """Un correo ya redactado. Se guarda sólo mientras no se sepa si salió, para repetirlo igual y con
    la misma clave."""

    para: str = field(repr=False)
    asunto: str
    texto: str = field(repr=False)
    comandas: list[ComandaSinAtender] = field(repr=False)
    duenos: tuple[UUID, ...] = ()
    clave: str = field(default_factory=lambda: str(uuid4()))
    envios: int = 0


@dataclass
class _Ronda:
    corte: float
    con_evento: bool = False  # el primer fallo del camino ya fue a Sentry


def una_direccion(texto: str | None) -> str | None:
    """La dirección si `texto` es exactamente una; si no, `None`."""
    limpio = (texto or "").strip()
    if len(limpio) > LARGO_MAXIMO_DIRECCION or not _DIRECCION.fullmatch(limpio):
        return None
    return limpio


def _es_sin_atender(umbral_minutos: int) -> tuple[ColumnElement[bool], ...]:
    """Qué es una alerta: la consulta de los correos, la relectura antes de enviar y el conteo del
    resumen usan lo mismo. Pide las tablas de `_con_su_mesa_viva`."""
    transcurrido = func.now() - Comanda.creada_en
    return (
        Comanda.estado == EstadoComanda.abierta,
        Comanda.atendida_en.is_(None),
        SesionGrupal.fin.is_(None),
        Restaurante.activo.is_(True),
        transcurrido > timedelta(minutes=umbral_minutos),
        transcurrido <= timedelta(hours=VENTANA_MAXIMA_HORAS),
    )


def _con_su_mesa_viva[*C](consulta: Select[*C]) -> Select[*C]:
    return (
        consulta.select_from(Comanda)
        .join(Restaurante, Restaurante.id == Comanda.restaurante_id)
        .join(SesionGrupal, SesionGrupal.id == Comanda.sesion_id)
    )


async def comandas_sin_atender(
    sesion: AsyncSession, umbral_minutos: int, *, sin: Collection[UUID] = ()
) -> list[ComandaSinAtender]:
    """Las comandas abiertas sin atender desde hace más de `umbral_minutos` y menos de
    `VENTANA_MAXIMA_HORAS`, de **sesiones vivas** (una comanda `abierta` de una mesa ya cerrada
    sigue así para siempre: no es una alerta), con la hora de la base. `sin` son las ya avisadas: se
    quitan **en la consulta**, porque si ocuparan lugar en el tope taparían a las que faltan. Como
    mucho `MAX_POR_RESTAURANTE` por restaurante (las más viejas), cada una con el `total` de su
    restaurante, y las más viejas primero. La tabla no tiene un índice para esto (la consulta recorre
    `comanda` cada 5 min; con el volumen del piloto es poco, y un índice parcial sería una migración
    de otra tarea: 04 §11)."""
    transcurrido = func.now() - Comanda.creada_en
    consulta = _con_su_mesa_viva(
        select(
            Comanda.id.label("id"),
            Comanda.restaurante_id.label("restaurante_id"),
            Restaurante.nombre.label("restaurante"),
            Mesa.numero.label("mesa"),
            Comanda.secuencia.label("ronda"),
            Comanda.creada_en.label("creada_en"),
            func.floor(func.extract("epoch", transcurrido) / 60).label("minutos"),
            func.row_number()
            .over(partition_by=Comanda.restaurante_id, order_by=(Comanda.creada_en, Comanda.id))
            .label("posicion"),
            func.count().over(partition_by=Comanda.restaurante_id).label("total"),
        )
    ).join(Mesa, Mesa.id == Comanda.mesa_id)
    consulta = consulta.where(*_es_sin_atender(umbral_minutos))
    if sin:
        # Un arreglo en **un** parámetro: con uno por id se pasaría del máximo del protocolo.
        ya = literal(list(sin), ARRAY(PgUUID(as_uuid=True)))
        consulta = consulta.where(Comanda.id != all_(ya))
    numerada = consulta.subquery()
    filas = await sesion.execute(
        select(numerada)
        .where(numerada.c.posicion <= MAX_POR_RESTAURANTE)
        .order_by(numerada.c.creada_en, numerada.c.id)
    )
    return [
        ComandaSinAtender(
            comanda_id=f.id,
            restaurante_id=f.restaurante_id,
            restaurante=f.restaurante,
            mesa=f.mesa,
            ronda=f.ronda,
            minutos=int(f.minutos),
            total=f.total,
        )
        for f in filas.all()
    ]


async def siguen_sin_atender(
    sesion: AsyncSession, ids: Collection[UUID], umbral_minutos: int
) -> set[UUID]:
    """De `ids`, las que siguen siendo una alerta ahora mismo."""
    return set(
        await sesion.scalars(
            _con_su_mesa_viva(select(Comanda.id)).where(
                Comanda.id.in_(ids), *_es_sin_atender(umbral_minutos)
            )
        )
    )


async def contar_panorama(sesion: AsyncSession, umbral_minutos: int) -> Panorama:
    """Los números del resumen en **una** sentencia (una sola foto de la base), sólo de restaurantes
    activos. «Con mesas» es tener una sesión viva con actividad en las últimas `VENTANA_MAXIMA_HORAS`
    (una mesa olvidada de ayer no cuenta) **o** una alerta: el `UNION` hace que los que tienen comandas
    sin atender estén siempre dentro, y que cada restaurante cuente una vez."""
    alertas = (
        _con_su_mesa_viva(select(Comanda.restaurante_id, Comanda.creada_en))
        .where(*_es_sin_atender(umbral_minutos))
        .cte("alertas")
    )
    con_mesas = (
        select(SesionGrupal.restaurante_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.fin.is_(None),
            Restaurante.activo.is_(True),
            func.now() - SesionGrupal.ultima_actividad_en <= timedelta(hours=VENTANA_MAXIMA_HORAS),
        )
        .union(select(alertas.c.restaurante_id))
        .subquery()
    )
    fila = (
        await sesion.execute(
            select(
                select(func.count(alertas.c.restaurante_id.distinct()))
                .scalar_subquery()
                .label("con_alerta"),
                select(func.count()).select_from(alertas).scalar_subquery().label("comandas"),
                select(func.count()).select_from(con_mesas).scalar_subquery().label("con_mesas"),
                select(func.max(alertas.c.creada_en)).scalar_subquery().label("mas_nueva"),
            )
        )
    ).one()
    return Panorama(fila.con_alerta, fila.comandas, fila.con_mesas, fila.mas_nueva)


async def leer_destino(sesion: AsyncSession, restaurante_id: UUID) -> Destino | None:
    """A quién se le escribe, leído en el momento. `None` si el restaurante ya no está activo; sin
    `correo` si el que tiene no está comprobado (AC-45.1)."""
    from app.services import correo_comprobado  # importa este módulo: se resuelve al llamar

    fila = (
        await sesion.execute(
            select(
                Restaurante.nombre, Restaurante.slug, *correo_comprobado.columnas_del_correo()
            ).where(Restaurante.id == restaurante_id, Restaurante.activo.is_(True))
        )
    ).one_or_none()
    if fila is None:
        return None
    duenos = await sesion.scalars(
        select(OperadorRestaurante.usuario_id).where(
            OperadorRestaurante.restaurante_id == restaurante_id,
            OperadorRestaurante.activo.is_(True),
            OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
        )
    )
    correo = correo_comprobado.correo_que_vale(fila)
    sin_comprobar = correo is None and una_direccion(fila.correo) is not None
    return Destino(fila.nombre, fila.slug, correo, tuple(duenos), sin_comprobar)


def _separar_punto(punto: re.Match[str]) -> str:
    """«evil.com» → «evil. com». Las iniciales («S.A.», «C.V.») se quedan como están: una letra sola
    a cada lado no es un dominio."""
    texto, i = punto.string, punto.start()
    antes = texto[i - 1].isalpha() and not texto[max(i - 2, 0) : i - 1].isalnum()
    despues = texto[i + 1].isalpha() and not texto[i + 2 : i + 3].isalnum()
    return punto[0] if antes and despues else f"{punto[0]} "


def sin_enlaces(texto: str) -> str:
    """Un texto que escribió el dueño, en una línea (sin caracteres de control ni saltos) y sin nada que
    un programa vuelva enlace. También lo usa `scripts/reporte_semanal.py`."""
    limpio = str(limpiar_texto(texto)).replace("://", " ")
    return " ".join(_PUNTO_PEGADO.sub(_separar_punto, limpio).split())


def nombre_citado(nombre: str) -> str:
    """El nombre que escribió el dueño, entre comillas que él no puede cerrar, `sin_enlaces` y con
    `LARGO_DEL_NOMBRE` caracteres como mucho."""
    # Las comillas, primero: quitarlas después podría volver a pegar «http:»//evil».
    limpio = sin_enlaces(re.sub("[«»]", "", nombre))
    if len(limpio) > LARGO_DEL_NOMBRE:
        limpio = f"{limpio[: LARGO_DEL_NOMBRE - 1].rstrip()}…"
    return f"«{limpio}»"


def _cuantas(n: int) -> str:
    return "1 comanda" if n == 1 else f"{n} comandas"


def redactar(
    nombre: str, slug: str, alertas: list[ComandaSinAtender], total: int, umbral_minutos: int
) -> tuple[str, str]:
    """Asunto y texto del correo de **un** restaurante: mesa, ronda y minutos, nada del comensal.
    `total` son sus comandas nuevas y `alertas` las que caben, de la más vieja a la más nueva. Lo
    primero es texto fijo de Carta, y el asunto no lleva el nombre: es una cabecera y el nombre lo
    escribe el dueño."""
    asunto = f"Carta: {_cuantas(total)} sin atender (más de {umbral_minutos} min)"
    lineas = [f"- Mesa {a.mesa}, ronda {a.ronda}: {a.minutos} min sin atender" for a in alertas]
    if total > len(alertas):
        lineas.append(f"… y {total - len(alertas)} más.")
    texto = (
        f"Aviso automático de Carta: {_cuantas(total)} con más de {umbral_minutos} minutos sin que "
        f"el personal {'la' if total == 1 else 'las'} atienda.\n\n"
        f"Restaurante: {nombre_citado(nombre)} ({slug})\n\n"
        + "\n".join(lineas)
        + "\n\nRevisa que alguien del personal tenga abierta la pantalla de las mesas.\n\n"
        "Por qué te llega: este correo está en el panel de Carta de ese restaurante, en Ajustes → "
        "Correo. Para dejar de recibir estos avisos, quítalo de ahí."
    )
    return asunto, texto


def redactar_resumen(panorama: Panorama, umbral_minutos: int) -> tuple[str, str]:
    """Asunto y texto del resumen a Carta: sólo números, sin mesas ni nombres."""
    asunto = (
        f"Carta: {panorama.con_alerta} de {panorama.con_mesas} restaurantes con comandas "
        "sin atender"
    )
    texto = (
        f"{panorama.con_alerta} de los {panorama.con_mesas} restaurantes con mesas abiertas (con "
        f"movimiento en las últimas {VENTANA_MAXIMA_HORAS} horas) tienen comandas de más de "
        f"{umbral_minutos} minutos sin atender: {_cuantas(panorama.comandas)} en total.\n\n"
        "Cuando pasa en la mitad o más a la vez, puede ser un fallo de Carta y no del personal. "
        "Revisa Sentry, /health y las líneas «G1:» del log, que llevan el id de cada restaurante.\n\n"
        "A cada restaurante con su correo comprobado se le avisa aparte. Este resumen sale como mucho "
        "una vez por hora."
    )
    return asunto, texto


class Enviador(Protocol):
    async def enviar(
        self, para: str, asunto: str, texto: str, clave: str, *, html: str | None = None
    ) -> None: ...


class EnviadorResend:
    """Resend por su API HTTP (`POST /emails`, con la llave como `Bearer`)."""

    def __init__(
        self,
        llave: str,
        de: str,
        *,
        cliente: httpx.AsyncClient | None = None,
        url: str = URL_RESEND,
        plazo: float = PLAZO_CORREO_S,
    ) -> None:
        self.plazo = plazo
        self._llave = llave
        self.de = de
        self.url = url
        self._cliente = cliente

    async def enviar(
        self, para: str, asunto: str, texto: str, clave: str, *, html: str | None = None
    ) -> None:
        """Un correo a **una** dirección, con `html` si lleva un botón. `clave` es la de idempotencia: repetir la misma con el mismo
        cuerpo dentro de 24 h no manda otro correo. Regresa sólo si Resend lo aceptó y dio su número;
        todo lo demás es `ErrorCorreo`, también lo inesperado: el mensaje de otra excepción podría
        llevar la dirección (`from None` la quita además de la traza).

        El plazo es **total** (`asyncio.timeout`): el de `httpx` es por operación y un servidor
        a goteo lo alarga sin límite, y mientras tanto el resto del trabajo periódico espera. El de
        conectar es la mitad: si fueran iguales vencería antes el total y «no conectó» (seguro que no
        salió) se confundiría con «quizá salió»."""
        cuerpo = {"from": self.de, "to": [para], "subject": asunto, "text": texto}
        if html is not None:
            cuerpo["html"] = html
        cabeceras = {"Authorization": f"Bearer {self._llave}", "Idempotency-Key": clave}
        limites = httpx.Timeout(self.plazo, connect=self.plazo / 2)
        try:
            async with asyncio.timeout(self.plazo):
                if self._cliente is not None:
                    respuesta = await self._cliente.post(self.url, json=cuerpo, headers=cabeceras)
                else:
                    async with httpx.AsyncClient(timeout=limites) as cliente:
                        respuesta = await cliente.post(self.url, json=cuerpo, headers=cabeceras)
        except TimeoutError:
            raise ErrorCorreo(f"Resend no respondió en {self.plazo:g} s", pudo_salir=True) from None
        except (httpx.ConnectError, httpx.ConnectTimeout) as error:
            raise ErrorCorreo(f"no se pudo llamar a Resend ({type(error).__name__})") from None
        except Exception as error:
            raise ErrorCorreo(
                f"no se pudo llamar a Resend ({type(error).__name__})", pudo_salir=True
            ) from None
        _exigir_aceptado(respuesta)


def _exigir_aceptado(respuesta: httpx.Response) -> None:
    """Nada si Resend aceptó el correo y dio su número (`{"id": "…"}`); si no, `ErrorCorreo` con de
    quién es el fallo. Del cuerpo sólo sale un nombre de `_NOMBRES_CONOCIDOS`."""
    estado = respuesta.status_code
    try:
        leido: Any = respuesta.json()
    except Exception:
        leido = None
    cuerpo: dict[str, Any] = leido if isinstance(leido, dict) else {}
    if 200 <= estado < 300:
        numero = cuerpo.get("id")
        if isinstance(numero, str) and numero:
            return
        # Un 200 con otra cosa (la página de un proxy) no prueba que el correo saliera.
        raise ErrorCorreo(f"Resend respondió {estado} sin el número del correo", pudo_salir=True)
    nombre = cuerpo.get("name")
    detalle = f" ({nombre})" if isinstance(nombre, str) and nombre in _NOMBRES_CONOCIDOS else ""
    mensaje = f"Resend respondió {estado}{detalle}"
    if not 400 <= estado < 500 or estado in _CODIGOS_QUIZA_SALIO:
        raise ErrorCorreo(mensaje, pudo_salir=True)
    explica = str(cuerpo.get("message") or "").lower()
    if estado in _CODIGOS_DE_LA_CUENTA or explica.startswith(_MENSAJES_DE_LA_CUENTA):
        espera = respuesta.headers.get("Retry-After", "").strip()
        raise ErrorCorreo(
            mensaje,
            culpa=Culpa.CUENTA,
            esperar_s=float(espera) if re.fullmatch(r"[0-9]{1,9}", espera) else None,
        )
    raise ErrorCorreo(mensaje, culpa=Culpa.DIRECCION)


def enviador_de(ajustes: Settings) -> Enviador | None:
    """El enviador de Resend si están la llave y el remitente; si no, `None` (sólo log).
    `ALERTAS_CORREO_PARA` no hace falta: sin ella no hay resumen a Carta, y ya."""
    if ajustes.RESEND_API_KEY and ajustes.ALERTAS_CORREO_DE:
        return EnviadorResend(ajustes.RESEND_API_KEY.get_secret_value(), ajustes.ALERTAS_CORREO_DE)
    return None


class Vigilante:
    """El revisor de G1 de un worker. `revisar()` es un ciclo; lo llama `TrabajoPeriodico`."""

    def __init__(
        self,
        fabrica: async_sessionmaker[AsyncSession],
        dsn: str,
        enviador: Enviador | None,
        umbral_minutos: int,
        *,
        correo_de_carta: str | None = None,
        conectar: Callable[..., Awaitable[asyncpg.Connection]] = asyncpg.connect,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.fabrica = fabrica
        self.dsn = dsn.replace("postgresql+asyncpg://", "postgresql://", 1)
        self.enviador = enviador
        self.umbral_minutos = umbral_minutos
        self.correo_de_carta = correo_de_carta
        self._conectar = conectar
        self._conexion: asyncpg.Connection | None = None
        self._reloj = reloj
        # Todo lo que sigue es memoria del proceso, con el reloj monótono (ver la cabecera del módulo).
        # Comanda → cuándo salió en el correo de su restaurante, o cuándo quedó en el log.
        self._avisadas: dict[UUID, float] = {}
        self._en_el_log: dict[UUID, float] = {}
        # Por restaurante: sus correos de las últimas 24 h, el último intento (éxito o fallo) y el aviso
        # que no se sabe si salió.
        self._correos: dict[UUID, deque[float]] = {}
        self._por_cuenta: dict[UUID, deque[float]] = {}  # los mismos, por dueño
        self._intentados: dict[UUID, float] = {}
        self._pendientes: dict[UUID, Aviso] = {}
        # Quién cortó una ronda y no ha vuelto a recibir. Aquí y abajo, `None` es Carta.
        self._cortaron: set[UUID | None] = set()
        # Mensaje de un fallo de la cuenta → cuándo se dio su evento. Se vacía en cuanto sale un correo.
        self._cortes_con_evento: dict[str, float] = {}
        # La dirección que Resend rechazó y cuándo, y cuándo se dio el evento.
        self._rechazadas: dict[UUID | None, tuple[str, float]] = {}
        self._rechazos_con_evento: dict[UUID | None, float] = {}
        self._tope_comun_con_evento: float | None = None
        # Clave de idempotencia → cuándo salió (o quizá salió): los avisos a Carta de `avisar_a_carta`
        # de las últimas 24 h. Ocupan sitio en el tope común.
        self._a_carta: dict[str, float] = {}
        self._en_pausa_hasta = float("-inf")
        self._ultimo_resumen: float | None = None
        self._resumidas_hasta: datetime | None = None  # `creada_en` de la más nueva ya resumida

    @classmethod
    def desde_settings(
        cls, fabrica: async_sessionmaker[AsyncSession], ajustes: Settings
    ) -> Vigilante:
        return cls(
            fabrica,
            ajustes.DATABASE_URL,
            enviador_de(ajustes),
            ajustes.G1_UMBRAL_MINUTOS,
            correo_de_carta=ajustes.ALERTAS_CORREO_PARA,
        )

    @property
    def es_lider(self) -> bool:
        return self._conexion is not None and not self._conexion.is_closed()

    async def _ser_lider(self) -> bool:
        """Conserva o gana el candado. Una conexión muerta suelta el liderazgo (el servidor
        ya liberó el candado); el siguiente ciclo lo intenta de nuevo."""
        if self._conexion is not None:
            try:
                await asyncio.wait_for(self._conexion.fetchval("SELECT 1"), PLAZO_CONSULTA_S)
                return True
            except Exception:
                log.warning("G1: el líder perdió su conexión; se vuelve a elegir")
                self._cerrar_conexion()
        try:
            conexion = await self._conectar(
                self.dsn,
                timeout=PLAZO_CONEXION_S,
                server_settings={"idle_session_timeout": str(int(CANDADO_QUIETO_S * 1000))},
            )
        except Exception as error:
            log.warning("G1: no conecta a la base (%s)", type(error).__name__)
            return False
        try:
            gano = await asyncio.wait_for(
                conexion.fetchval("SELECT pg_try_advisory_lock($1)", CANDADO_G1), PLAZO_CONSULTA_S
            )
        except BaseException:
            conexion.terminate()
            raise
        if not gano:
            conexion.terminate()
            return False
        self._conexion = conexion
        log.info("G1: este worker revisa las comandas sin atender")
        return True

    def _cerrar_conexion(self) -> None:
        """Cierra la conexión del candado de golpe (el servidor lo libera al verla caer): sin
        esperar a nadie, porque el apagado sólo da `--timeout-graceful-shutdown 3` s. **No olvida
        lo avisado**: el mismo proceso que recupera el candado tras un parpadeo no repite."""
        conexion, self._conexion = self._conexion, None
        if conexion is not None:
            conexion.terminate()

    async def soltar(self) -> None:
        """Suelta el liderazgo (al apagar el worker): otro worker lo toma en su siguiente ciclo y,
        sin memoria, repite una vez lo que siga sin atender."""
        self._cerrar_conexion()

    async def revisar(self) -> list[ComandaSinAtender]:
        """Un ciclo. Regresa las comandas avisadas ahora, por correo o (sin a quién escribirle) en
        el log; vacío si no es el líder, si no hay nuevas o si los correos fallaron (con la cuenta de
        Resend en pausa, o sin confirmación, sólo dejan su línea)."""
        if not await self._ser_lider():
            return []
        self._olvidar_lo_viejo()
        async with self.fabrica() as sesion:
            nuevas = await comandas_sin_atender(
                sesion, self.umbral_minutos, sin=self._avisadas.keys()
            )
        suyas: dict[UUID, list[ComandaSinAtender]] = {}
        for alerta in nuevas:  # vienen de la más vieja a la más nueva
            suyas.setdefault(alerta.restaurante_id, []).append(alerta)
        self._pendientes = {r: a for r, a in self._pendientes.items() if r in suyas}
        if self._reloj() < self._en_pausa_hasta:
            log.warning("G1: Resend pidió esperar; esta revisión no manda correos")
            self._solo_en_el_log(nuevas, codigo="CORREO_EN_PAUSA")
            return []
        ronda = _Ronda(corte=self._reloj() + PLAZO_DE_LA_RONDA_S)
        en_orden = sorted(suyas, key=self._prioridad)
        turnos: list[UUID | None] = [*en_orden]
        # El resumen a Carta (`None`) va primero, salvo que haya cortado una ronda.
        turnos.insert(len(turnos) if None in self._cortaron else 0, None)
        avisadas: list[ComandaSinAtender] = []
        for i, turno in enumerate(turnos):
            if self._reloj() >= ronda.corte:
                log.warning("G1: la ronda se cortó por tiempo; el resto va en el siguiente ciclo")
                break
            try:
                if turno is None:
                    await self._resumir_a_carta(ronda)
                else:
                    avisadas += await self._avisar(turno, suyas[turno], ronda)
            except ErrorCorreo as error:  # sólo los de la cuenta llegan aquí
                self._cortar(turno, error)
                faltan = [a for r in turnos[i:] if r is not None for a in suyas[r]]
                self._solo_en_el_log(faltan, codigo="CORREO_EN_PAUSA")
                break
        return avisadas

    def _prioridad(self, restaurante_id: UUID) -> tuple[bool, int, float]:
        """Menor va antes. `sorted` es estable y las comandas vienen de la más vieja a la más nueva:
        entre iguales gana quien tiene la comanda nueva más vieja."""
        return (
            restaurante_id in self._cortaron,
            len(self._correos.get(restaurante_id, ())),
            self._intentados.get(restaurante_id, float("-inf")),
        )

    def _olvidar_lo_viejo(self) -> None:
        """La memoria se poda **por antigüedad**. Pasada la ventana la consulta ya no trae la comanda,
        así que olvidarla entonces no repite nada."""
        ahora = self._reloj()
        limite = ahora - VENTANA_MAXIMA_HORAS * 3600
        for comandas in (self._avisadas, self._en_el_log):
            for comanda_id in [c for c, cuando in comandas.items() if cuando <= limite]:
                del comandas[comanda_id]
        limite = ahora - VENTANA_DEL_TOPE_S
        for correos in (*self._correos.values(), *self._por_cuenta.values()):
            while correos and correos[0] <= limite:
                correos.popleft()
        self._correos = {r: correos for r, correos in self._correos.items() if correos}
        self._por_cuenta = {u: correos for u, correos in self._por_cuenta.items() if correos}
        self._intentados = {r: t for r, t in self._intentados.items() if t > limite}
        self._a_carta = {c: t for c, t in self._a_carta.items() if t > limite}
        self._rechazadas = {r: x for r, x in self._rechazadas.items() if x[1] > limite}
        self._rechazos_con_evento = {
            r: t for r, t in self._rechazos_con_evento.items() if t > limite
        }
        limite = ahora - PAUSA_DEL_EVENTO_S
        self._cortes_con_evento = {m: t for m, t in self._cortes_con_evento.items() if t > limite}

    async def _avisar(
        self, restaurante_id: UUID, suyas: list[ComandaSinAtender], ronda: _Ronda
    ) -> list[ComandaSinAtender]:
        """El turno de un restaurante. Sólo deja pasar un fallo de la cuenta."""
        try:
            return await self._avisar_sin_guarda(restaurante_id, suyas, ronda)
        except ErrorCorreo:
            raise
        except Exception as error:
            self._fallo_del_camino(
                ronda, f"falló el aviso del restaurante {restaurante_id}", error, restaurante_id
            )
            return []

    async def _avisar_sin_guarda(
        self, restaurante_id: UUID, suyas: list[ComandaSinAtender], ronda: _Ronda
    ) -> list[ComandaSinAtender]:
        """El correo de un restaurante, con sólo sus comandas. Marca lo que salió y nada más."""
        if self.enviador is None:
            return self._solo_en_el_log(suyas)
        async with self.fabrica() as sesion:  # se suelta antes de esperar a Resend
            destino = await leer_destino(sesion, restaurante_id)
            siguen = await siguen_sin_atender(
                sesion, [a.comanda_id for a in suyas], self.umbral_minutos
            )
        vigentes = [a for a in suyas if a.comanda_id in siguen]
        if destino is None or not vigentes:
            return []
        para = destino.correo
        if para is None and destino.sin_comprobar:
            return self._solo_en_el_log(vigentes, codigo="CORREO_SIN_COMPROBAR")
        if para is None:
            return self._solo_en_el_log(vigentes)
        if self._rechazada(restaurante_id, para):
            return self._solo_en_el_log(vigentes, codigo="CORREO_RECHAZADO")
        aviso = self._pendientes.pop(restaurante_id, None)
        if (
            aviso is None
            or aviso.para != para
            or not any(a.comanda_id in siguen for a in aviso.comandas)
        ):
            tope = self._tope_alcanzado(restaurante_id, destino.duenos)
            if tope is not None:
                return self._solo_en_el_log(vigentes, codigo=tope)
            total = suyas[0].total - (len(suyas) - len(vigentes))
            asunto, texto = redactar(
                destino.nombre, destino.slug, vigentes, total, self.umbral_minutos
            )
            aviso = Aviso(para, asunto, texto, vigentes, destino.duenos)
        return await self._mandar(restaurante_id, aviso, ronda)

    async def _mandar(
        self, restaurante_id: UUID, aviso: Aviso, ronda: _Ronda
    ) -> list[ComandaSinAtender]:
        """Un envío de `aviso`, el primero o una repetición, y lo que se recuerda de él."""
        self._intentados[restaurante_id] = self._reloj()
        try:
            await self._enviar(aviso.para, aviso.asunto, aviso.texto, aviso.clave)
        except ErrorCorreo as error:
            if error.culpa is Culpa.DIRECCION:
                self._rechazar(restaurante_id, aviso.para, error)
                return []
            if error.pudo_salir:
                self._contar(restaurante_id, aviso)
            if aviso.envios:  # el de ahora, o uno de antes que éste repetía
                self._pendientes[restaurante_id] = aviso
            if error.culpa is Culpa.CUENTA:
                raise
            self._fallo_del_camino(
                ronda, f"el correo del restaurante {restaurante_id} no salió", error, restaurante_id
            )
            if aviso.envios < MAX_ENVIOS_POR_AVISO:
                return []
            # Se cierra sin marcar nada: lo que siga sin atender va en otro aviso, con lo nuevo.
            del self._pendientes[restaurante_id]
            self._solo_en_el_log(aviso.comandas, codigo="CORREO_SIN_CONFIRMAR")
            return []
        self._contar(restaurante_id, aviso)
        self._marcar(aviso.comandas)
        self._cortaron.discard(restaurante_id)
        log.warning(
            "G1: correo enviado por %d comanda(s) sin atender (%d de %d en 24 h)",
            len(aviso.comandas),
            len(self._correos[restaurante_id]),
            MAX_CORREOS_POR_RESTAURANTE,
            extra={"restaurante_id": str(restaurante_id)},
        )
        return aviso.comandas

    async def _enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
        """El enviador, con cualquier fallo como `ErrorCorreo`: el mensaje de otra excepción
        podría llevar la dirección."""
        assert self.enviador is not None
        try:
            await self.enviador.enviar(para, asunto, texto, clave)
        except ErrorCorreo:
            raise
        except Exception as error:
            raise ErrorCorreo(
                f"fallo inesperado al enviar ({type(error).__name__})", pudo_salir=True
            ) from None
        self._cortes_con_evento.clear()  # la cuenta sirve: si vuelve a fallar, es otro fallo

    def _contar(self, restaurante_id: UUID, aviso: Aviso) -> None:
        """Un envío que salió o quizá salió. Para los topes sólo cuenta el primero de un aviso: los
        demás llevan la misma clave y Resend no los manda otra vez."""
        if not aviso.envios:
            ahora = self._reloj()
            self._correos.setdefault(restaurante_id, deque()).append(ahora)
            for dueno in aviso.duenos:
                self._por_cuenta.setdefault(dueno, deque()).append(ahora)
        aviso.envios += 1

    def _marcar(self, comandas: list[ComandaSinAtender]) -> None:
        ahora = self._reloj()
        self._avisadas.update({a.comanda_id: ahora for a in comandas})

    def _tope_alcanzado(self, restaurante_id: UUID, duenos: Collection[UUID]) -> str | None:
        """El `codigo` del tope que frena un aviso nuevo de este restaurante, o `None`."""
        suyos = len(self._correos.get(restaurante_id, ()))
        if suyos >= MAX_CORREOS_POR_RESTAURANTE:
            return "TOPE_DE_CORREOS"
        if not suyos:
            return None
        if duenos and all(
            len(self._por_cuenta.get(u, ())) >= MAX_CORREOS_POR_CUENTA for u in duenos
        ):
            return "TOPE_DE_LA_CUENTA"
        if self._correos_en_el_tope_comun() < MAX_CORREOS_DEL_PROCESO:
            return None
        ahora = self._reloj()
        ultimo = self._tope_comun_con_evento
        if ultimo is None or ahora - ultimo >= VENTANA_DEL_TOPE_S:
            self._tope_comun_con_evento = ahora
            error = ErrorCorreo(f"{MAX_CORREOS_DEL_PROCESO} correos en 24 h entre todos")
            log.error(
                "G1: tope común de correos; sólo sale el primero de cada quien", exc_info=error
            )
        return "TOPE_COMUN_DE_CORREOS"

    def _correos_en_el_tope_comun(self) -> int:
        return sum(map(len, self._correos.values())) + len(self._a_carta)

    async def avisar_a_carta(self, asunto: str, texto: str, clave: str) -> EnvioACarta:
        """Un correo a `ALERTAS_CORREO_PARA` que no es de G1 (T-4.66: los respaldos). Mismo enviador y
        mismos frenos: la pausa de `Retry-After`, la dirección que Resend rechazó, el corte de la
        cuenta. Ocupa uno de los `MAX_CORREOS_DEL_PROCESO`; como el primer correo de cada
        restaurante, el primero en 24 h sale aunque ya estén llenos. No lanza por un fallo de Resend:
        dice qué pasó, y repetir con la misma `clave` y el mismo texto no manda dos."""
        para = self.correo_de_carta
        if self.enviador is None or para is None:
            return EnvioACarta.SIN_CORREO
        ahora = self._reloj()
        if ahora < self._en_pausa_hasta or self._rechazada(None, para):
            return EnvioACarta.NO
        limite = ahora - VENTANA_DEL_TOPE_S
        de_hoy = [c for c, cuando in self._a_carta.items() if cuando > limite]
        if (
            de_hoy
            and clave not in de_hoy
            and self._correos_en_el_tope_comun() >= MAX_CORREOS_DEL_PROCESO
        ):
            return EnvioACarta.NO
        try:
            await self._enviar(para, asunto, texto, clave)
        except ErrorCorreo as error:
            if error.culpa is Culpa.CUENTA:
                self._cortar(None, error)
            elif error.culpa is Culpa.DIRECCION:
                self._rechazar(None, para, error)
            else:
                self._fallo_del_camino(_Ronda(corte=ahora), "el aviso a Carta no salió", error)
            if not error.pudo_salir:
                return EnvioACarta.NO
            self._a_carta.setdefault(clave, ahora)
            return EnvioACarta.QUIZA
        self._cortaron.discard(None)
        self._a_carta.setdefault(clave, ahora)
        return EnvioACarta.ENVIADO

    def _rechazada(self, quien: UUID | None, para: str) -> bool:
        return quien in self._rechazadas and self._rechazadas[quien][0] == para

    def _rechazar(self, quien: UUID | None, para: str, error: ErrorCorreo) -> None:
        """Resend no acepta esa dirección: no se intenta hasta que cambie o pasen 24 h. Con la
        excepción (el evento de Sentry) una vez en ese lapso, aunque el dueño pruebe otra."""
        ahora = self._reloj()
        self._rechazadas[quien] = (para, ahora)
        con_evento = quien not in self._rechazos_con_evento
        if con_evento:
            self._rechazos_con_evento[quien] = ahora
        log.error(
            "G1: Resend rechazó la dirección de %s (%s); no se intenta otra vez hasta que cambie o "
            "pasen 24 h",
            "ALERTAS_CORREO_PARA" if quien is None else f"el restaurante {quien}",
            error,
            exc_info=error if con_evento else None,
            extra={} if quien is None else {"restaurante_id": str(quien)},
        )

    def _fallo_del_camino(
        self, ronda: _Ronda, que: str, error: Exception, restaurante_id: UUID | None = None
    ) -> None:
        """Al log siempre; con la excepción (y así a Sentry: un `log.error` sin traza no llega) sólo el
        primero de la ronda, porque el tope de eventos por minuto lo comparten con los errores de
        verdad. El id del restaurante va en el mensaje porque Sentry no recibe los `extra`."""
        con_evento, ronda.con_evento = not ronda.con_evento, True
        log.log(
            logging.ERROR if con_evento else logging.WARNING,
            "G1: %s (%s)",
            que,
            error if isinstance(error, ErrorCorreo) else type(error).__name__,
            exc_info=error if con_evento else None,
            extra={} if restaurante_id is None else {"restaurante_id": str(restaurante_id)},
        )

    def _cortar(self, turno: UUID | None, error: ErrorCorreo) -> None:
        """Un fallo de la cuenta: los demás fallarían igual. Hasta la siguiente ronda, o hasta cuando
        diga `Retry-After`. Con la excepción (el evento de Sentry) sólo si el mismo mensaje no la llevó
        en la última `PAUSA_DEL_EVENTO_S`; los mensajes salen de una lista corta (`_exigir_aceptado`)."""
        ahora = self._reloj()
        self._cortaron.add(turno)
        if error.esperar_s is not None:
            self._en_pausa_hasta = ahora + min(error.esperar_s, PAUSA_MAXIMA_S)
        con_evento = str(error) not in self._cortes_con_evento
        if con_evento:
            self._cortes_con_evento[str(error)] = ahora
        log.error(
            "G1: Resend no acepta correos de esta cuenta (%s); la ronda se corta",
            error,
            exc_info=error if con_evento else None,
        )

    def _solo_en_el_log(
        self, alertas: list[ComandaSinAtender], *, codigo: str = "COMANDA_SIN_ATENDER"
    ) -> list[ComandaSinAtender]:
        """Una línea por comanda, una vez. No la marca como avisada: no salió ningún correo."""
        nuevas = [a for a in alertas if a.comanda_id not in self._en_el_log]
        ahora = self._reloj()
        for alerta in nuevas:
            log.error(
                "G1: comanda sin atender: %s, mesa %d, ronda %d, %d min",
                alerta.restaurante,
                alerta.mesa,
                alerta.ronda,
                alerta.minutos,
                extra={"codigo": codigo, "restaurante_id": str(alerta.restaurante_id)},
            )
            self._en_el_log[alerta.comanda_id] = ahora
        return nuevas

    async def _resumir_a_carta(self, ronda: _Ronda) -> None:
        """El resumen a la dirección de operación, si ya pasó `PAUSA_RESUMEN_S`, el fallo parece de la
        plataforma y hay alguna comanda más nueva que las del anterior. Va antes que los restaurantes y
        gasta de su mismo plazo. Sólo deja pasar un fallo de la cuenta."""
        para = self.correo_de_carta
        if self.enviador is None or para is None or self._rechazada(None, para):
            return
        ahora, salio = self._reloj(), True
        if self._ultimo_resumen is not None and ahora - self._ultimo_resumen < PAUSA_RESUMEN_S:
            return
        try:
            async with self.fabrica() as sesion:
                panorama = await contar_panorama(sesion, self.umbral_minutos)
            hasta = panorama.mas_nueva
            if hasta is None or not panorama.parece_de_la_plataforma:
                return
            if self._resumidas_hasta is not None and hasta <= self._resumidas_hasta:
                return
            asunto, texto = redactar_resumen(panorama, self.umbral_minutos)
            await self._enviar(para, asunto, texto, str(uuid4()))
        except ErrorCorreo as error:
            if error.culpa is Culpa.CUENTA:
                raise
            if error.culpa is Culpa.DIRECCION:
                self._rechazar(None, para, error)
                return
            self._fallo_del_camino(ronda, "el resumen a Carta no salió", error)
            if not error.pudo_salir:
                return
            salio = False
        except Exception as error:
            self._fallo_del_camino(ronda, "falló el resumen a Carta", error)
            return
        self._cortaron.discard(None)
        self._ultimo_resumen = ahora
        self._resumidas_hasta = hasta
        log.warning(
            "G1: resumen a Carta (%s): %d de %d restaurantes, %d comanda(s)",
            "enviado" if salio else "quizá salió",
            panorama.con_alerta,
            panorama.con_mesas,
            panorama.comandas,
        )
