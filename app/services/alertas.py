"""G1: comandas sin atender (T-4.2, 01 §4, 05 §5). Sin FastAPI.

Cada 5 minutos (como un paso más de `app.services.sesion.TrabajoPeriodico`) se buscan las
comandas `abierta` sin `atendida_en` con más de `Settings.G1_UMBRAL_MINUTOS` (10) desde que se
crearon: las que el personal no vio. Un correo, a la dirección de operación de Carta, dice cuántas
y cuáles (restaurante, mesa, ronda y minutos), **sin ningún dato del comensal**.

**Sin datos nuevos del operador.** El servidor no guarda el correo del operador (inventario de
datos, H5): el correo va a `ALERTAS_CORREO_PARA`, una variable de entorno de Carta. Mandarlo
también al dueño pide guardar su correo, que es una decisión de Calvin (tarjeta en el registro).

**Un mismo aviso no se repite cada 5 minutos, con N workers y sin base nueva.** Sólo un worker
revisa: el que logra `pg_try_advisory_lock` sobre una conexión propia (fuera del pool, como la
escucha de avisos: el candado vive tanto como esa conexión, así que no se filtra al pool). Ese
worker recuerda en memoria qué comandas ya avisó; cada una sale en un correo una sola vez. Si el
líder muere o pierde su conexión, otro toma el candado en el siguiente ciclo y, con la memoria
vacía, **repite una vez** lo que siga sin atender: es el límite aceptado de no guardar el estado en
la base (una migración nueva sería de otra tarea). Un correo que no se pudo enviar no marca nada:
se reintenta en el ciclo siguiente.

Sin `RESEND_API_KEY`, `ALERTAS_CORREO_DE` y `ALERTAS_CORREO_PARA` el servicio sólo escribe en el
log (una línea por comanda, una vez). Las llaves nunca van al log ni al correo.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Protocol
from uuid import UUID

import asyncpg
import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.db.models import Comanda, EstadoComanda, Mesa, Restaurante, SesionGrupal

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
# de un restaurante no dejan ciego a G1 para los demás. Mismo dato por conseguir.
MAX_POR_RESTAURANTE = 20
LIMITE_DE_LA_CONSULTA = 200
# Una comanda del correo por línea; más de esto el correo dice «y N más».
MAX_EN_EL_CORREO = 20
PLAZO_CONEXION_S = 5.0
PLAZO_CONSULTA_S = 5.0
PLAZO_CORREO_S = 10.0
URL_RESEND = "https://api.resend.com/emails"


class ErrorCorreo(Exception):
    """El correo no salió. El mensaje nunca lleva la llave ni el cuerpo de la respuesta."""


@dataclass(frozen=True)
class ComandaSinAtender:
    comanda_id: UUID
    restaurante: str
    mesa: int
    ronda: int
    minutos: int


async def comandas_sin_atender(
    sesion: AsyncSession, umbral_minutos: int, limite: int = LIMITE_DE_LA_CONSULTA
) -> list[ComandaSinAtender]:
    """Las comandas abiertas sin atender desde hace más de `umbral_minutos` y menos de
    `VENTANA_MAXIMA_HORAS`, de **sesiones vivas** (una comanda `abierta` de una mesa ya cerrada
    sigue así para siempre: no es una alerta), con la hora de la base. Como mucho
    `MAX_POR_RESTAURANTE` por restaurante (las más nuevas) y `limite` en total, las más viejas
    primero. La tabla no tiene un índice para esto (la consulta recorre `comanda` cada 5 min; con
    el volumen del piloto es poco, y un índice parcial sería una migración de otra tarea: 04 §11)."""
    transcurrido = func.now() - Comanda.creada_en
    numerada = (
        select(
            Comanda.id.label("id"),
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
        .where(
            Comanda.estado == EstadoComanda.abierta,
            Comanda.atendida_en.is_(None),
            SesionGrupal.fin.is_(None),
            Restaurante.activo.is_(True),
            transcurrido > timedelta(minutes=umbral_minutos),
            transcurrido <= timedelta(hours=VENTANA_MAXIMA_HORAS),
        )
        .subquery()
    )
    filas = await sesion.execute(
        select(numerada)
        .where(numerada.c.posicion <= MAX_POR_RESTAURANTE)
        .order_by(numerada.c.creada_en)
        .limit(limite)
    )
    return [
        ComandaSinAtender(
            comanda_id=f.id,
            restaurante=f.restaurante,
            mesa=f.mesa,
            ronda=f.ronda,
            minutos=int(f.minutos),
        )
        for f in filas.all()
    ]


def redactar(alertas: list[ComandaSinAtender], umbral_minutos: int) -> tuple[str, str]:
    """Asunto y texto del correo: restaurante, mesa, ronda y minutos. Nada del comensal."""
    n = len(alertas)
    asunto = (
        f"Carta: 1 comanda sin atender (más de {umbral_minutos} min)"
        if n == 1
        else f"Carta: {n} comandas sin atender (más de {umbral_minutos} min)"
    )
    lineas = [
        f"- {a.restaurante}, mesa {a.mesa}, ronda {a.ronda}: {a.minutos} min sin atender"
        for a in alertas[:MAX_EN_EL_CORREO]
    ]
    if n > MAX_EN_EL_CORREO:
        lineas.append(f"… y {n - MAX_EN_EL_CORREO} más.")
    texto = (
        "Estas comandas llevan más de "
        f"{umbral_minutos} minutos abiertas sin que el personal las atienda (G1):\n\n"
        + "\n".join(lineas)
        + "\n\nRevisa que el personal tenga la pantalla abierta y llama al restaurante. "
        "Este aviso sale una vez por comanda."
    )
    return asunto, texto


class Enviador(Protocol):
    async def enviar(self, asunto: str, texto: str) -> None: ...


class EnviadorResend:
    """Resend por su API HTTP (`POST /emails`, con la llave como `Bearer`)."""

    def __init__(
        self,
        llave: str,
        de: str,
        para: str,
        *,
        cliente: httpx.AsyncClient | None = None,
        url: str = URL_RESEND,
        plazo: float = PLAZO_CORREO_S,
    ) -> None:
        self.plazo = plazo
        self._llave = llave
        self.de = de
        self.para = para
        self.url = url
        self._cliente = cliente

    async def enviar(self, asunto: str, texto: str) -> None:
        """El plazo es **total** (`asyncio.timeout`): el de `httpx` es por operación y un servidor
        a goteo lo alarga sin límite, y mientras tanto el resto del trabajo periódico espera."""
        cuerpo = {"from": self.de, "to": [self.para], "subject": asunto, "text": texto}
        cabeceras = {"Authorization": f"Bearer {self._llave}"}
        try:
            async with asyncio.timeout(self.plazo):
                if self._cliente is not None:
                    respuesta = await self._cliente.post(self.url, json=cuerpo, headers=cabeceras)
                else:
                    async with httpx.AsyncClient(timeout=self.plazo) as cliente:
                        respuesta = await cliente.post(self.url, json=cuerpo, headers=cabeceras)
        except TimeoutError:
            raise ErrorCorreo(f"Resend no respondió en {self.plazo:g} s") from None
        except httpx.HTTPError as error:
            raise ErrorCorreo(f"no se pudo llamar a Resend ({type(error).__name__})") from None
        if respuesta.status_code >= 300:
            raise ErrorCorreo(f"Resend respondió {respuesta.status_code}")


def enviador_de(ajustes: Settings) -> Enviador | None:
    """El enviador de Resend si están las tres variables; si no, `None` (sólo log)."""
    if ajustes.RESEND_API_KEY and ajustes.ALERTAS_CORREO_DE and ajustes.ALERTAS_CORREO_PARA:
        return EnviadorResend(
            ajustes.RESEND_API_KEY.get_secret_value(),
            ajustes.ALERTAS_CORREO_DE,
            ajustes.ALERTAS_CORREO_PARA,
        )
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
        conectar: Callable[..., Awaitable[asyncpg.Connection]] = asyncpg.connect,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.fabrica = fabrica
        self.dsn = dsn.replace("postgresql+asyncpg://", "postgresql://", 1)
        self.enviador = enviador
        self.umbral_minutos = umbral_minutos
        self._conectar = conectar
        self._conexion: asyncpg.Connection | None = None
        self._avisadas: dict[UUID, float] = {}  # comanda → cuándo se avisó (reloj monótono)
        self._reloj = reloj

    @classmethod
    def desde_settings(
        cls, fabrica: async_sessionmaker[AsyncSession], ajustes: Settings
    ) -> Vigilante:
        return cls(fabrica, ajustes.DATABASE_URL, enviador_de(ajustes), ajustes.G1_UMBRAL_MINUTOS)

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
        """Un ciclo. Regresa las comandas avisadas ahora (vacío si no es el líder, si no hay
        nuevas o si el correo falló)."""
        if not await self._ser_lider():
            return []
        async with self.fabrica() as sesion:
            vigentes = await comandas_sin_atender(sesion, self.umbral_minutos)
        # La memoria se poda **por antigüedad**, nunca por lo que trajo esta consulta: ésta trae como
        # mucho `MAX_POR_RESTAURANTE` por restaurante y una comanda avisada que sale de ese tope (por
        # llegar otras más nuevas) y vuelve a entrar (al atenderse ellas) se avisaría otra vez. Pasada
        # la ventana la consulta ya no la trae, así que olvidarla entonces no repite nada.
        limite = self._reloj() - VENTANA_MAXIMA_HORAS * 3600
        self._avisadas = {i: t for i, t in self._avisadas.items() if t > limite}
        nuevas = [a for a in vigentes if a.comanda_id not in self._avisadas]
        if not nuevas:
            return []
        if self.enviador is None:
            for alerta in nuevas:
                log.error(
                    "G1: comanda sin atender: %s, mesa %d, ronda %d, %d min",
                    alerta.restaurante,
                    alerta.mesa,
                    alerta.ronda,
                    alerta.minutos,
                    extra={"codigo": "COMANDA_SIN_ATENDER"},
                )
        else:
            asunto, texto = redactar(nuevas, self.umbral_minutos)
            try:
                await self.enviador.enviar(asunto, texto)
            except ErrorCorreo as error:
                # Con la excepción: un `log.error` sin traza no llega a Sentry, y una llave de Resend
                # revocada dejaría la alerta muda sin que nadie lo sepa (el mensaje de `ErrorCorreo`
                # nunca lleva la llave ni el cuerpo de la respuesta).
                log.error(
                    "G1: el correo no salió (%s); se reintenta en el siguiente ciclo",
                    error,
                    exc_info=error,
                )
                return []
            log.warning("G1: correo enviado por %d comanda(s) sin atender", len(nuevas))
        ahora = self._reloj()
        self._avisadas.update({a.comanda_id: ahora for a in nuevas})
        return nuevas
