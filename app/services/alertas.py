"""G1: comandas sin atender (T-4.2 y T-4.29, 01 §4, 05 §5). Sin FastAPI.

Cada 5 minutos (como un paso más de `app.services.sesion.TrabajoPeriodico`) se buscan las
comandas `abierta` sin `atendida_en` con más de `Settings.G1_UMBRAL_MINUTOS` (10) desde que se
crearon: las que el personal no vio. Hay dos destinos (decisión B17 de Calvin del 20 de diciembre
de 2026):

- **A cada restaurante, sólo las suyas**, en `restaurante.email` (panel → Ajustes → Correo): mesa,
  ronda y minutos, **sin ningún dato del comensal**. Un correo por restaurante y revisión. Dos
  restaurantes con la misma dirección reciben dos correos: nunca se agrupa por dirección, siempre por
  `restaurante_id`. La dirección, el nombre y si sigue activo se leen **justo antes de enviar**, por
  el id del restaurante: un cambio hecho a media revisión vale para el correo que sigue.
- **A Carta** (`ALERTAS_CORREO_PARA`), un resumen sólo cuando el fallo parece de la plataforma:
  comandas sin atender en al menos `MIN_RESTAURANTES_RESUMEN` restaurantes **y** en la mitad o más
  de los que tienen mesas abiertas, contado todo en una sola sentencia (`contar_panorama`). Dice
  cuántos restaurantes y cuántas comandas, sin mesas ni nombres. Sin esa variable no hay resumen.
  No repite las mismas comandas y sale como mucho uno por `PAUSA_RESUMEN_S`.

Un restaurante sin correo, o con un texto que no es **una** dirección (`una_direccion`), sólo queda
en el log (una línea por comanda, una vez); uno inactivo no recibe nada. Lo mismo pasa con todos sin
`RESEND_API_KEY` y `ALERTAS_CORREO_DE`.

**El correo lo escribe el dueño** (y el `PATCH` acepta cualquier texto), así que Carta podría mandar
avisos a un buzón ajeno. Lo acotan tres cosas: `una_direccion` sólo deja pasar una dirección simple
(ni listas, ni «Nombre <a@b>», ni saltos de línea) y va sola en `to`; el asunto no lleva nada que
escriba el dueño, y el nombre del restaurante va en el cuerpo en una sola línea; y
`MAX_CORREOS_POR_DIA` por restaurante y **día de su zona horaria**. Pasado el tope, sólo log.

**Dónde vive la cuenta del tope y cuánto deja pasar.** En la memoria del worker que revisa, como lo
avisado: guardarla en la base pedía una migración. Un reinicio la pone en cero, y si el candado
cambia de worker, el nuevo empieza la suya. El tope real es entonces **24 por cada proceso que haya
revisado ese día**: con 2 workers y sin despliegues, 48 como mucho (el candado sólo cambia si el
líder pierde su conexión); cada despliegue o caída suma hasta 24 por cada proceso nuevo que llegue a
revisar. Un proceso no pasa de los suyos aunque pierda y recupere el candado, y mover la zona
horaria adelanta el día siguiente pero no regala otro (`_dia_y_cuenta`). Un envío que **quizá** salió
(plazo agotado, un 5xx, una respuesta que no se entiende) también cuenta; uno que seguro no salió (sin
conexión, 4xx), no.

**Un mismo aviso no se repite cada 5 minutos, con N workers y sin base nueva.** Sólo un worker
revisa: el que logra `pg_try_advisory_lock` sobre una conexión propia (fuera del pool, como la
escucha de avisos: el candado vive tanto como esa conexión, así que no se filtra al pool). Ese
worker recuerda en memoria qué comandas ya avisó; cada una sale en un correo una sola vez. Si el
líder muere o pierde su conexión, otro toma el candado en el siguiente ciclo y, con la memoria
vacía, **repite una vez** lo que siga sin atender (también el resumen): es el límite aceptado de no
guardar el estado en la base. Lo que sólo quedó en el log no cuenta como avisado: si el dueño pone su
correo o empieza otro día, sale en el siguiente correo mientras siga sin atender.

**Un fallo no arrastra a los demás.** Cada envío tiene su plazo y su guarda: un correo que no se pudo
enviar no marca nada, es un evento de Sentry y se reintenta en el ciclo siguiente, y la revisión
sigue con el restaurante que toca. Si Resend se cuelga, la ronda se corta a los `PLAZO_DE_LA_RONDA_S`
(el trabajo periódico tiene más pasos) y en la siguiente van primero los que no fallaron.

Las llaves y las direcciones nunca van al log, a Sentry ni al mensaje de una excepción: lo que
identifica a un restaurante ahí es su `restaurante_id`.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, Protocol
from uuid import UUID

import asyncpg
import httpx
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.db.models import Comanda, EstadoComanda, Mesa, Restaurante, SesionGrupal
from app.schemas.comun import limpiar_texto

log = logging.getLogger("carta.alertas")

# `pg_try_advisory_lock(bigint)`: una sola clave de este servicio. Las demás (`aparatos`,
# `importaciones`, la migración) usan `pg_advisory_xact_lock` con otras claves.
CANDADO_G1 = 4_207_190_001
# [supuesto] Una comanda abierta de hace más de esto ya no es una alerta, es un residuo: la sesión se
# quedó sin cerrar o la comanda sin atender mientras la mesa se cerró, y reenviarla en cada despliegue
# sería ruido. Dato por conseguir: cuántas comandas llegan a este límite en el piloto (la línea
# `G1: comanda sin atender` de los logs de staging tras T-4.7; 04 §11).
VENTANA_MAXIMA_HORAS = 6
# [supuesto] Comandas por restaurante que entran a la consulta (las más nuevas): 200 comandas viejas
# de un restaurante no dejan ciego a G1 para los demás. Mismo dato por conseguir. Es el único tope de
# la consulta: uno **global** (T-4.2 tenía 200) dejaba que las comandas de diez restaurantes
# callaran el aviso del undécimo.
MAX_POR_RESTAURANTE = 20
# Una comanda del correo por línea; más de esto el correo dice «y N más».
MAX_EN_EL_CORREO = 20
# [supuesto, tarjeta B17] Correos por restaurante y día de su zona horaria: dos por hora en 12 h de
# servicio. Dato por conseguir: cuántos manda el piloto (la línea `G1: correo enviado` con su
# `restaurante_id`). Por proceso: ver la cabecera del módulo.
MAX_CORREOS_POR_DIA = 24
# [supuesto, tarjeta B17] El fallo parece de la plataforma con comandas sin atender en al menos estos
# restaurantes **y** en la mitad o más de los que tienen mesas abiertas. Mismo dato por conseguir.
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
URL_RESEND = "https://api.resend.com/emails"

# **Una** dirección simple: la regla de `<input type="email">` (WHATWG) con un punto obligado en el
# dominio y una terminación que empieza con letra. Sin espacios, comas, `;`, `<>`, comillas, saltos
# de línea ni letras fuera de ASCII. La misma regla vive en `esCorreo`
# (`frontend/src/admin/ajustes/servicio.ts`), con los mismos casos en las dos pruebas.
_DIRECCION = re.compile(
    r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}"
    r"@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]"
)
LARGO_MAXIMO_DIRECCION = 254


class ErrorCorreo(Exception):
    """El correo no salió, o no se sabe (`pudo_salir`). El mensaje nunca lleva la llave, la
    dirección ni el cuerpo de la respuesta."""

    def __init__(self, mensaje: str, *, pudo_salir: bool = False) -> None:
        super().__init__(mensaje)
        self.pudo_salir = pudo_salir


@dataclass(frozen=True)
class ComandaSinAtender:
    comanda_id: UUID
    restaurante_id: UUID
    restaurante: str
    mesa: int
    ronda: int
    minutos: int


@dataclass(frozen=True)
class Panorama:
    """La revisión en tres números, de una sola sentencia: restaurantes con comandas sin atender,
    cuántas comandas son (sin el tope por restaurante) y restaurantes con mesas abiertas."""

    con_alerta: int
    comandas: int
    con_mesas: int

    @property
    def parece_de_la_plataforma(self) -> bool:
        return self.con_alerta >= MIN_RESTAURANTES_RESUMEN and self.con_alerta * 2 >= self.con_mesas


@dataclass(frozen=True)
class Destino:
    """El restaurante como está ahora mismo. `correo` no sale en el `repr`."""

    nombre: str
    zona_horaria: str
    correo: str | None = field(repr=False)


def una_direccion(texto: str | None) -> str | None:
    """La dirección si `texto` es exactamente una; si no, `None`."""
    limpio = (texto or "").strip()
    if len(limpio) > LARGO_MAXIMO_DIRECCION or not _DIRECCION.fullmatch(limpio):
        return None
    return limpio


def _es_sin_atender(umbral_minutos: int) -> tuple[ColumnElement[bool], ...]:
    """Qué es una alerta: la consulta de los correos y el conteo del resumen usan lo mismo. Pide
    `Comanda`, `Restaurante` y `SesionGrupal` en el `FROM`."""
    transcurrido = func.now() - Comanda.creada_en
    return (
        Comanda.estado == EstadoComanda.abierta,
        Comanda.atendida_en.is_(None),
        SesionGrupal.fin.is_(None),
        Restaurante.activo.is_(True),
        transcurrido > timedelta(minutes=umbral_minutos),
        transcurrido <= timedelta(hours=VENTANA_MAXIMA_HORAS),
    )


async def comandas_sin_atender(
    sesion: AsyncSession, umbral_minutos: int
) -> list[ComandaSinAtender]:
    """Las comandas abiertas sin atender desde hace más de `umbral_minutos` y menos de
    `VENTANA_MAXIMA_HORAS`, de **sesiones vivas** (una comanda `abierta` de una mesa ya cerrada
    sigue así para siempre: no es una alerta), con la hora de la base. Como mucho
    `MAX_POR_RESTAURANTE` por restaurante (las más nuevas), las más viejas primero. La tabla no
    tiene un índice para esto (la consulta recorre `comanda` cada 5 min; con el volumen del piloto
    es poco, y un índice parcial sería una migración de otra tarea: 04 §11)."""
    transcurrido = func.now() - Comanda.creada_en
    numerada = (
        select(
            Comanda.id.label("id"),
            Comanda.restaurante_id.label("restaurante_id"),
            Restaurante.nombre.label("restaurante"),
            Mesa.numero.label("mesa"),
            Comanda.secuencia.label("ronda"),
            Comanda.creada_en.label("creada_en"),
            func.floor(func.extract("epoch", transcurrido) / 60).label("minutos"),
            func.row_number()
            .over(partition_by=Comanda.restaurante_id, order_by=Comanda.creada_en.desc())
            .label("posicion"),
        )
        .join(Restaurante, Restaurante.id == Comanda.restaurante_id)
        .join(Mesa, Mesa.id == Comanda.mesa_id)
        .join(SesionGrupal, SesionGrupal.id == Comanda.sesion_id)
        .where(*_es_sin_atender(umbral_minutos))
        .subquery()
    )
    filas = await sesion.execute(
        select(numerada)
        .where(numerada.c.posicion <= MAX_POR_RESTAURANTE)
        .order_by(numerada.c.creada_en)
    )
    return [
        ComandaSinAtender(
            comanda_id=f.id,
            restaurante_id=f.restaurante_id,
            restaurante=f.restaurante,
            mesa=f.mesa,
            ronda=f.ronda,
            minutos=int(f.minutos),
        )
        for f in filas.all()
    ]


async def contar_panorama(sesion: AsyncSession, umbral_minutos: int) -> Panorama:
    """Los tres números del resumen en **una** sentencia (una sola foto de la base). «Con mesas
    abiertas» es tener una sesión viva, atendida o no; sólo restaurantes activos."""
    alertas = (
        select(
            func.count(Comanda.restaurante_id.distinct()).label("restaurantes"),
            func.count().label("comandas"),
        )
        .select_from(Comanda)
        .join(Restaurante, Restaurante.id == Comanda.restaurante_id)
        .join(SesionGrupal, SesionGrupal.id == Comanda.sesion_id)
        .where(*_es_sin_atender(umbral_minutos))
        .subquery()
    )
    con_mesas = (
        select(func.count(SesionGrupal.restaurante_id.distinct()))
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(SesionGrupal.fin.is_(None), Restaurante.activo.is_(True))
        .scalar_subquery()
    )
    fila = (
        await sesion.execute(
            select(alertas.c.restaurantes, alertas.c.comandas, con_mesas.label("con_mesas"))
        )
    ).one()
    return Panorama(fila.restaurantes, fila.comandas, fila.con_mesas)


async def leer_destino(sesion: AsyncSession, restaurante_id: UUID) -> Destino | None:
    """A quién se le escribe, leído en el momento. `None` si el restaurante ya no está activo."""
    fila = (
        await sesion.execute(
            select(Restaurante.nombre, Restaurante.zona_horaria, Restaurante.email).where(
                Restaurante.id == restaurante_id, Restaurante.activo.is_(True)
            )
        )
    ).one_or_none()
    return None if fila is None else Destino(fila.nombre, fila.zona_horaria, fila.email)


def _en_una_linea(texto: str) -> str:
    """Lo que escribe el dueño, sin caracteres de control ni saltos: no puede fingir otra línea."""
    return " ".join(str(limpiar_texto(texto)).split())


def _cuantas(n: int) -> str:
    return "1 comanda" if n == 1 else f"{n} comandas"


def redactar(
    restaurante: str, alertas: list[ComandaSinAtender], umbral_minutos: int
) -> tuple[str, str]:
    """Asunto y texto del correo de **un** restaurante: mesa, ronda y minutos, nada del comensal.
    El asunto no lleva el nombre: es una cabecera y el nombre lo escribe el dueño."""
    n = len(alertas)
    nombre = _en_una_linea(restaurante)
    asunto = f"Carta: {_cuantas(n)} sin atender (más de {umbral_minutos} min)"
    lineas = [
        f"- Mesa {a.mesa}, ronda {a.ronda}: {a.minutos} min sin atender"
        for a in alertas[:MAX_EN_EL_CORREO]
    ]
    if n > MAX_EN_EL_CORREO:
        lineas.append(f"… y {n - MAX_EN_EL_CORREO} más.")
    texto = (
        f"{nombre}: {_cuantas(n)} con más de {umbral_minutos} minutos sin que el personal "
        f"{'la' if n == 1 else 'las'} atienda.\n\n"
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
        f"{panorama.con_alerta} de los {panorama.con_mesas} restaurantes con mesas abiertas tienen "
        f"comandas de más de {umbral_minutos} minutos sin atender: "
        f"{_cuantas(panorama.comandas)} en total.\n\n"
        "Cuando pasa en la mitad o más a la vez, puede ser un fallo de Carta y no del personal. "
        "Revisa Sentry, /health y las líneas «G1:» del log, que llevan el id de cada restaurante.\n\n"
        "A cada restaurante con correo en Ajustes se le avisa aparte. Este resumen sale como mucho "
        "una vez por hora."
    )
    return asunto, texto


class Enviador(Protocol):
    async def enviar(self, para: str, asunto: str, texto: str) -> None: ...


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

    async def enviar(self, para: str, asunto: str, texto: str) -> None:
        """Un correo a **una** dirección. Regresa sólo si Resend lo aceptó y dio su número; todo lo
        demás es `ErrorCorreo`, también lo inesperado: el mensaje de otra excepción podría llevar la
        dirección (`from None` la quita además de la traza).

        El plazo es **total** (`asyncio.timeout`): el de `httpx` es por operación y un servidor
        a goteo lo alarga sin límite, y mientras tanto el resto del trabajo periódico espera."""
        cuerpo = {"from": self.de, "to": [para], "subject": asunto, "text": texto}
        cabeceras = {"Authorization": f"Bearer {self._llave}"}
        try:
            async with asyncio.timeout(self.plazo):
                if self._cliente is not None:
                    respuesta = await self._cliente.post(self.url, json=cuerpo, headers=cabeceras)
                else:
                    async with httpx.AsyncClient(timeout=self.plazo) as cliente:
                        respuesta = await cliente.post(self.url, json=cuerpo, headers=cabeceras)
        except TimeoutError:
            raise ErrorCorreo(f"Resend no respondió en {self.plazo:g} s", pudo_salir=True) from None
        except (httpx.ConnectError, httpx.ConnectTimeout) as error:
            raise ErrorCorreo(f"no se pudo llamar a Resend ({type(error).__name__})") from None
        except Exception as error:
            raise ErrorCorreo(
                f"no se pudo llamar a Resend ({type(error).__name__})", pudo_salir=True
            ) from None
        estado = respuesta.status_code
        if estado >= 300:
            raise ErrorCorreo(f"Resend respondió {estado}", pudo_salir=not 400 <= estado < 500)
        if not _trae_numero(respuesta):
            raise ErrorCorreo(
                f"Resend respondió {estado} sin el número del correo", pudo_salir=True
            )


def _trae_numero(respuesta: httpx.Response) -> bool:
    """La respuesta buena de Resend es `{"id": "…"}`. Un 200 con otra cosa (la página de un proxy)
    no prueba que el correo saliera."""
    try:
        cuerpo: Any = respuesta.json()
    except Exception:
        return False
    return isinstance(cuerpo, dict) and isinstance(cuerpo.get("id"), str) and bool(cuerpo["id"])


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
        ahora: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.fabrica = fabrica
        self.dsn = dsn.replace("postgresql+asyncpg://", "postgresql://", 1)
        self.enviador = enviador
        self.umbral_minutos = umbral_minutos
        self.correo_de_carta = correo_de_carta
        self._conectar = conectar
        self._conexion: asyncpg.Connection | None = None
        # Comanda → cuándo (reloj monótono). Tres memorias porque son tres hechos distintos: salió en
        # el correo de su restaurante, quedó en el log, se contó en un resumen a Carta.
        self._avisadas: dict[UUID, float] = {}
        self._en_el_log: dict[UUID, float] = {}
        self._resumidas: dict[UUID, float] = {}
        self._ultimo_resumen: float | None = None
        self._fallaron: dict[UUID, float] = {}  # restaurante → último envío fallido
        self._correos: dict[UUID, tuple[date, int]] = {}  # restaurante → su día y cuántos lleva
        self._reloj = reloj
        self._ahora = ahora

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
            conexion = await self._conectar(self.dsn, timeout=PLAZO_CONEXION_S)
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
        el log; vacío si no es el líder, si no hay nuevas o si los correos fallaron."""
        if not await self._ser_lider():
            return []
        self._olvidar_lo_viejo()
        async with self.fabrica() as sesion:
            vigentes = await comandas_sin_atender(sesion, self.umbral_minutos)
        corte = self._reloj() + PLAZO_DE_LA_RONDA_S
        try:
            await self._resumir_a_carta(vigentes)
        except Exception:
            log.exception("G1: falló el resumen a Carta")
        por_restaurante: dict[UUID, list[ComandaSinAtender]] = {}
        for alerta in vigentes:
            por_restaurante.setdefault(alerta.restaurante_id, []).append(alerta)
        # Primero quien no falló; después, quien falló hace más. El orden es estable: entre iguales
        # va antes quien tiene la comanda más vieja.
        turnos = sorted(por_restaurante, key=lambda r: self._fallaron.get(r, float("-inf")))
        avisadas: list[ComandaSinAtender] = []
        for restaurante_id in turnos:
            if self._reloj() >= corte:
                log.warning("G1: la ronda de correos se cortó; el resto va en el siguiente ciclo")
                break
            try:
                avisadas += await self._avisar(restaurante_id, por_restaurante[restaurante_id])
            except Exception:
                log.exception(
                    "G1: falló el aviso de un restaurante",
                    extra={"restaurante_id": str(restaurante_id)},
                )
        return avisadas

    def _olvidar_lo_viejo(self) -> None:
        """La memoria se poda **por antigüedad**, nunca por lo que trajo la consulta: ésta trae como
        mucho `MAX_POR_RESTAURANTE` por restaurante y una comanda avisada que sale de ese tope (por
        llegar otras más nuevas) y vuelve a entrar (al atenderse ellas) se avisaría otra vez. Pasada
        la ventana la consulta ya no la trae, así que olvidarla entonces no repite nada."""
        limite = self._reloj() - VENTANA_MAXIMA_HORAS * 3600
        for memoria in (self._avisadas, self._en_el_log, self._resumidas, self._fallaron):
            for clave in [c for c, cuando in memoria.items() if cuando <= limite]:
                del memoria[clave]
        # Dos días de margen: el día de una zona horaria puede ir uno por detrás del de UTC.
        antier = self._ahora().astimezone(UTC).date() - timedelta(days=2)
        for restaurante_id in [r for r, (dia, _) in self._correos.items() if dia < antier]:
            del self._correos[restaurante_id]

    async def _avisar(
        self, restaurante_id: UUID, suyas: list[ComandaSinAtender]
    ) -> list[ComandaSinAtender]:
        """El correo de un restaurante, con sólo sus comandas. Marca lo que salió y nada más."""
        nuevas = [a for a in suyas if a.comanda_id not in self._avisadas]
        if not nuevas:
            return []
        if self.enviador is None:
            return self._solo_en_el_log(nuevas)
        async with self.fabrica() as sesion:  # se suelta antes de esperar a Resend
            destino = await leer_destino(sesion, restaurante_id)
        if destino is None:
            return []
        para = una_direccion(destino.correo)
        if para is None:
            return self._solo_en_el_log(nuevas)
        dia, llevan = self._dia_y_cuenta(restaurante_id, destino.zona_horaria)
        if llevan >= MAX_CORREOS_POR_DIA:
            return self._solo_en_el_log(nuevas, tope=True)
        extra = {"restaurante_id": str(restaurante_id)}
        asunto, texto = redactar(destino.nombre, nuevas, self.umbral_minutos)
        try:
            await self._enviar(para, asunto, texto)
        except ErrorCorreo as error:
            if error.pudo_salir:
                self._correos[restaurante_id] = (dia, llevan + 1)
            self._fallaron[restaurante_id] = self._reloj()
            # Con la excepción: un `log.error` sin traza no llega a Sentry, y una llave de Resend
            # revocada dejaría la alerta muda sin que nadie lo sepa. El id del restaurante va en el
            # mensaje porque Sentry no recibe los `extra`.
            log.error(
                "G1: el correo del restaurante %s no salió (%s); se reintenta en el siguiente ciclo",
                restaurante_id,
                error,
                exc_info=error,
                extra=extra,
            )
            return []
        self._correos[restaurante_id] = (dia, llevan + 1)
        self._fallaron.pop(restaurante_id, None)
        ahora = self._reloj()
        self._avisadas.update({a.comanda_id: ahora for a in nuevas})
        log.warning(
            "G1: correo enviado por %d comanda(s) sin atender (%d de %d del día)",
            len(nuevas),
            llevan + 1,
            MAX_CORREOS_POR_DIA,
            extra=extra,
        )
        return nuevas

    async def _enviar(self, para: str, asunto: str, texto: str) -> None:
        """El enviador, con cualquier fallo como `ErrorCorreo`: el mensaje de otra excepción
        podría llevar la dirección."""
        assert self.enviador is not None
        try:
            await self.enviador.enviar(para, asunto, texto)
        except ErrorCorreo:
            raise
        except Exception as error:
            raise ErrorCorreo(
                f"fallo inesperado al enviar ({type(error).__name__})", pudo_salir=True
            ) from None

    def _dia_y_cuenta(self, restaurante_id: UUID, zona_horaria: str) -> tuple[date, int]:
        """El día del restaurante y cuántos correos lleva. El día sólo avanza: si el dueño mueve su
        zona horaria hacia atrás sigue contando en el que ya iba, y así no estrena otro tope."""
        from app.services.analitica import dia_del_restaurante  # importa `sesion`, que importa esto

        dia = dia_del_restaurante(self._ahora(), zona_horaria)
        anterior, llevan = self._correos.get(restaurante_id, (dia, 0))
        return (anterior, llevan) if anterior >= dia else (dia, 0)

    def _solo_en_el_log(
        self, alertas: list[ComandaSinAtender], *, tope: bool = False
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
                extra={
                    "codigo": "TOPE_DE_CORREOS" if tope else "COMANDA_SIN_ATENDER",
                    "restaurante_id": str(alerta.restaurante_id),
                },
            )
            self._en_el_log[alerta.comanda_id] = ahora
        return nuevas

    async def _resumir_a_carta(self, vigentes: list[ComandaSinAtender]) -> None:
        """El resumen a la dirección de operación, si el fallo parece de la plataforma, trae alguna
        comanda que no estaba en el anterior y ya pasó `PAUSA_RESUMEN_S`."""
        if self.enviador is None or self.correo_de_carta is None:
            return
        ahora = self._reloj()
        if self._ultimo_resumen is not None and ahora - self._ultimo_resumen < PAUSA_RESUMEN_S:
            return
        if all(a.comanda_id in self._resumidas for a in vigentes):
            return
        async with self.fabrica() as sesion:
            panorama = await contar_panorama(sesion, self.umbral_minutos)
        if not panorama.parece_de_la_plataforma:
            return
        asunto, texto = redactar_resumen(panorama, self.umbral_minutos)
        try:
            await self._enviar(self.correo_de_carta, asunto, texto)
        except ErrorCorreo as error:
            log.error(
                "G1: el resumen a Carta no salió (%s); se reintenta en el siguiente ciclo",
                error,
                exc_info=error,
            )
            return
        self._ultimo_resumen = ahora
        self._resumidas.update({a.comanda_id: ahora for a in vigentes})
        log.warning(
            "G1: resumen a Carta: %d de %d restaurantes, %d comanda(s)",
            panorama.con_alerta,
            panorama.con_mesas,
            panorama.comandas,
        )
