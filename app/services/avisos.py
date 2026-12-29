"""Canal de avisos (ADR-018, T-3.20): escucha de PostgreSQL y líneas abiertas. Sin FastAPI.

**Escucha** (`Escucha`): una por worker, con una conexión `asyncpg` propia, fuera del pool, que
hace `LISTEN carta_mesa, carta_restaurante` (el disparador `fn_avisar_cambio` de T-3.0 manda el
id de la sesión o del restaurante al confirmar). Lo que no tiene forma de UUID se ignora. Si la
conexión se pierde (cierre del servidor o un `SELECT 1` de sondeo sin respuesta en 5 s), se
reconecta con retroceso. Una conexión **congelada** (el servidor no contesta ni cierra) se
detecta con el `SELECT 1` de cada `SONDEO_ESCUCHA_S` (5 s) que no vuelve en `PLAZO_SONDEO_S`
(3 s): en el peor caso el worker se cree sano ≤ 8 s y sirve hasta entonces una foto vieja de su
memoria de 60 s (revisión de T-3.20, B3). Mientras está caída:

- la memoria de estados (`sesion.cache_estados`) vuelve a vivir 2 s y se vacía: este worker
  ya no se entera de las escrituras de los demás;
- `/ready` responde 503 `ESCUCHA_DETENIDA` si lleva caída más de `CAIDA_MAXIMA_S`.
- tampoco las escrituras de **este** worker llegan a sus líneas: el aviso sale de la base;
  se ponen al día con el reparto al recuperarla o con el latido con versión.

Al recuperarla vacía la memoria otra vez (pudo perder avisos), la memoria vuelve a 60 s y
**reparte** un aviso a cada clave con líneas abiertas a lo largo de `REPARTO_S` (≈ 30 s), no
de golpe (avisar a 5,000 líneas a la vez saturó los 2 núcleos ≈ 13 s, ADR-018 punto 8).

**Líneas** (`Registro`, `Canal`, `Linea`): cada línea abierta de este worker se registra por
su clave (la sesión para el comensal; el restaurante para el personal, T-3.4) y por su
identidad (el miembro). Al llegar un aviso de una mesa se invalida su foto en memoria y, si hay
líneas de esa mesa aquí, se lee el estado **una** vez (no una por línea; con un aviso nuevo a
mitad de la lectura se vuelve a leer) y cada línea recibe `cambio` con su versión
(`sesion.etag_del_miembro`), **revalidando** de paso su identidad: si ya no vale (la mesa se
cerró, el miembro ya no es de ella) recibe `fin` y se cierra. Una línea no repite un `cambio`
con la versión que ya mandó.

**Lo que T-3.4 necesita para la línea del personal:** `registro.restaurante.lector` (lee la
foto del restaurante una vez por aviso) y `registro.abrir(registro.restaurante, ...)` con una
función `version(foto) -> etag` que lance `SinAcceso(motivo)` si la persona ya no vale.

**Topes** (ADR-018 punto 3, supuestos que midió T-4.4), en la memoria de cada worker:
3 líneas por identidad (la nueva cierra la más antigua con `fin`, motivo `reemplazada`), 300
por IP, 2 × (12 × mesas activas) + 2 × personal activo por restaurante sin pasar de la cuarta
parte del worker (`MAX_POR_RESTAURANTE`, T-4.4) y 6,000 por worker; pasado un tope, 429
`DEMASIADAS_LINEAS` con `Retry-After`.

**Intervalo entre lecturas** (T-4.4): una clave no se lee dos veces en menos de
`INTERVALO_LECTURA_MESA_S` o `INTERVALO_LECTURA_RESTAURANTE_S`; el primer aviso de una clave
quieta sale al instante y una ráfaga se junta en una lectura por intervalo.

**Memoria del piso** (`memoria_piso`, T-4.4): la foto del restaurante que leen la línea del
personal y `GET /op/mesas`, con la vida y la invalidación de `sesion.cache_estados`.

**Lo que queda por tiempo** (`flujo`): latido sólo tras `LINEA_LATIDO_S` (25 s) sin ningún
otro mensaje, con la versión si `LINEA_LATIDO_CON_VERSION` (decisión 4.2, medida en T-3.20);
el latido también revalida la identidad (contra la memoria, que el aviso invalida). Si esa lectura
no contesta en `PLAZO_LECTURA_LATIDO_S` (5 s), sale sin versión (T-4.89): el teléfono da por caída
una línea que calla 40 s, y con la base parada las daba todas por caídas a la vez. Lo que esa
lectura diga después de quien ya no vale sí cuenta, y manda su `fin`; su versión, no. La línea
se cierra sola a los `LINEA_VIDA_S` (10 min) ± 20 % sin `fin`: el `retry: 3000` del primer
mensaje hace que el navegador reconecte solo.

Un fallo de la escucha o de una lectura nunca tumba una ruta ni una línea. La lectura de un aviso
que falla se intenta una vez más; si tampoco sale, el teléfono se pone al día con el latido, al
reconectar o al volver a primer plano o a la red.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import logging
import math
import os
import random
import re
import time
from collections import Counter
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import asyncpg
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db import async_session
from app.db.models import Mesa, PersonalRestaurante
from app.schemas.linea import Cambio, Fin, Hola, Latido, MotivoFin
from app.services import sesion as servicio_sesion

log = logging.getLogger("carta.avisos")

CANAL_MESA = "carta_mesa"
CANAL_RESTAURANTE = "carta_restaurante"
FORMA_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

# Topes de líneas abiertas por worker (ADR-018 punto 3) [supuestos].
MAX_POR_IDENTIDAD = 3
MAX_POR_IP = 300
MAX_POR_WORKER = 6000
LINEAS_POR_MESA_ACTIVA = 2 * 12
LINEAS_POR_PERSONAL_ACTIVO = 2
# Un restaurante nunca ocupa más de esta parte de un worker (T-4.4, nota de la revisión de T-3.20):
# con la fórmula sola, un inquilino de ≈ 250 mesas llenaba el worker y los comensales de los demás
# recibían 429. Medido en T-4.4 (`docs/plan/perf/2026-12-19-carga-local.md`): la cuarta parte de un
# worker son 1,500 líneas, ≈ 750 comensales del mismo restaurante por worker con la reconexión.
FRACCION_DEL_WORKER_POR_RESTAURANTE = 4
MAX_POR_RESTAURANTE = MAX_POR_WORKER // FRACCION_DEL_WORKER_POR_RESTAURANTE
VIDA_TOPE_RESTAURANTE_S = 60.0  # cada cuánto se recuentan mesas y personal activos
RETRY_AFTER_S = 30

# Ventana de reconexión tras un corte masivo (ADR-018 punto 8): líneas del worker × el costo de
# reabrir una línea ÷ 0.5 núcleo [supuesto], con el mínimo de `LINEA_VENTANA_MIN_S`. El costo era
# 4.2 ms [medida local, noviembre]; T-4.4 midió ≈ 10 ms con la Fase 3 (reabrir la línea y leer el
# estado; `docs/plan/perf/2026-12-19-carga-local.md`, verificación 3): con 4.2 ms la ráfaga de un
# despliegue con 2,000 líneas saturó los 2 núcleos y agotó el pool de conexiones.
COSTO_APERTURA_S = 0.010
NUCLEO_PARA_RECONECTAR = 0.5
VENTANA_MAXIMA_S = 600

RETRY_MS = 3000
VARIACION_VIDA = 0.2  # 10 min ± 20 %

# Escucha
CAIDA_MAXIMA_S = 15.0  # `/ready` en 503 pasado esto [supuesto, ADR-018 punto 8]
SONDEO_ESCUCHA_S = 5.0
PLAZO_SONDEO_S = 3.0  # una escucha congelada se da por caída en ≤ 8 s (SONDEO + PLAZO)
PLAZO_CONEXION_S = 5.0
RETROCESO_S = (0.5, 1.0, 2.0, 4.0, 5.0)
REPARTO_S = 30.0  # al recuperar la escucha, los avisos se reparten en ≈ 30 s (AC-40.8)
LECTURAS_SIMULTANEAS = 4
# T-4.89: lo más que el latido espera su lectura. Los 25 s de silencio más esto dejan 10 de los 40 en
# que el teléfono da la línea por caída (`canal.ts`): los ata `test_latido_con_plazo.py` [supuesto].
PLAZO_LECTURA_LATIDO_S = 5.0
REGISTRO_LATIDOS_S = 10.0  # un renglón por worker, no uno por latido [supuesto]
PAUSA_TRAS_FALLO_S = 0.5
# Intervalo mínimo entre dos lecturas de la misma clave en un worker (T-4.4): el primer aviso de
# una clave quieta se lee al instante; los que llegan mientras tanto se juntan en una lectura al
# cumplirse el intervalo. Sin esto, una ráfaga de avisos de una mesa hacía ≈ 21 lecturas por
# segundo y worker (revisión de T-3.20) y cada escritura de un comensal, una foto del piso por
# worker con líneas del personal. Medidos en T-4.4 (informe de arriba).
INTERVALO_LECTURA_MESA_S = 0.25
INTERVALO_LECTURA_RESTAURANTE_S = 0.5
# Una línea registrada cuyo flujo no arrancó en este plazo (falló un middleware o se canceló
# la tarea antes de mandar la respuesta) sale del registro: el `finally` del flujo no corre si
# el generador nunca arrancó (revisión de T-3.20, ronda 3).
PLAZO_ARRANQUE_S = 10.0

Reloj = Callable[[], float]


class SinAcceso(Exception):  # noqa: N818 — nombre del dominio, no un error de programación
    """Quien escucha ya no vale: la línea manda `fin` con este motivo y se cierra."""

    def __init__(self, motivo: MotivoFin) -> None:
        super().__init__(motivo)
        self.motivo: MotivoFin = motivo


class FotoVieja(Exception):  # noqa: N818
    """La foto no tiene a quien escucha: es anterior a su entrada (los miembros nunca se
    borran). No es motivo de `fin`: se relee de la base antes de decidir (revisión de T-3.20,
    ronda 3)."""


# `lector(clave)` lee de la memoria si está vigente; `lector(clave, de_la_base=True)`, de la
# base. T-3.4 da el del restaurante con la misma forma.
Lector = Callable[..., Awaitable[Any]]
Version = Callable[[Any], str]


def sse(mensaje: BaseModel, *, retry_ms: int | None = None) -> bytes:
    """Un mensaje de la línea: `event:` = `evento` y `data:` = el JSON del esquema."""
    evento = getattr(mensaje, "evento", "mensaje")
    prefijo = f"retry: {retry_ms}\n" if retry_ms is not None else ""
    return f"{prefijo}event: {evento}\ndata: {mensaje.model_dump_json()}\n\n".encode()


# ---------------------------------------------------------------------------
# Una línea abierta
# ---------------------------------------------------------------------------


class Linea:
    """Una línea abierta en este worker. Guarda sólo lo último que hay que mandar: un `fin`
    gana a todo y, de los `cambio`, basta el más reciente."""

    def __init__(
        self,
        canal: Canal,
        clave: UUID,
        *,
        restaurante_id: UUID,
        identidad: UUID,
        ip: str,
        version: Version,
    ) -> None:
        self.canal = canal
        self.clave = clave
        self.restaurante_id = restaurante_id
        self.identidad = identidad
        self.ip = ip
        self.version = version
        self.ultimo_etag: str | None = None
        self.cerrada = False
        self.arrancada = False
        self._pendiente: str | None = None
        self._fin: MotivoFin | None = None
        self._despertar = asyncio.Event()
        self._cambios = 0  # cuántos `cambio` han salido
        self._lectura: asyncio.Task[str] | None = None
        self._cambios_al_leer = 0

    def leer_version(self) -> asyncio.Task[str]:
        """La lectura de un latido (T-4.89), en su propia tarea: quien deja de esperarla no la
        cancela, porque otras líneas y `GET /op/mesas` pueden estar esperando ésa misma
        (`sesion.Vuelo`). Hay una por línea como mucho: mientras no conteste, el latido siguiente
        espera la misma. Soltarla para pedir otra dejaría su turno a quien abre otra conexión que
        tampoco contesta, y así cada 5 s. Se suelta al cerrarse la línea.

        Si acaba cuando ya nadie la espera y dice que quien escucha ya no vale, la línea termina en
        ese momento: el latido siguiente pediría otra igual de lenta, y el `fin` no saldría nunca."""
        if self._lectura is not None and not self._lectura.done():
            return self._lectura

        async def leer() -> str:
            return await self.canal.version_fresca(self, await self.canal.leer(self.clave))

        self._lectura = asyncio.create_task(leer(), name=f"latido-{self.canal.nombre}")
        self._cambios_al_leer = self._cambios
        self._lectura.add_done_callback(self._al_acabar_la_lectura)
        return self._lectura

    def _al_acabar_la_lectura(self, lectura: asyncio.Task[str]) -> None:
        # `exception()` también la recoge: si no, un fallo que nadie esperaba sale con traza.
        if not lectura.cancelled() and isinstance(error := lectura.exception(), SinAcceso):
            self.terminar(error.motivo)

    @property
    def lectura_atrasada(self) -> bool:
        """Salió un `cambio` después de que empezara la lectura del latido (esperó a más de uno): su
        versión puede ser más vieja que la que el teléfono ya tiene."""
        return self._cambios != self._cambios_al_leer

    def avisar_cambio(self, etag: str) -> None:
        if self.cerrada or self._fin is not None:
            return
        if etag == self.ultimo_etag and self._pendiente is None:
            return  # el teléfono ya tiene esa versión
        self._pendiente = etag
        self._despertar.set()

    def terminar(self, motivo: MotivoFin) -> None:
        if self.cerrada:
            return
        self._fin = motivo
        self._despertar.set()

    def cerrar(self) -> None:
        """La conexión se fue (o la línea terminó): deja de recibir avisos. La llaman la ruta y el
        final de `flujo`, y la lectura se cancela una vez: la segunda caería mientras SQLAlchemy
        suelta la conexión, y deja un error con traza."""
        if not self.cerrada and self._lectura is not None:
            self._lectura.cancel()
        self.cerrada = True
        self._despertar.set()

    async def esperar(self, segundos: float) -> None:
        if segundos > 0 and not self._despertar.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._despertar.wait(), timeout=segundos)
        self._despertar.clear()

    def tomar_fin(self) -> MotivoFin | None:
        return self._fin

    def ya_mandada(self, etag: str) -> None:
        """Un latido acaba de llevar `etag`: un `cambio` pendiente con esa misma versión ya no
        dice nada nuevo (revisión de T-3.20, C3)."""
        self.ultimo_etag = etag
        if self._pendiente == etag:
            self._pendiente = None

    def tomar_cambio(self) -> str | None:
        etag, self._pendiente = self._pendiente, None
        self._cambios += etag is not None
        return etag


# ---------------------------------------------------------------------------
# Un canal: las líneas de una misma clase de clave (mesa o restaurante)
# ---------------------------------------------------------------------------


class Canal:
    """Las líneas abiertas por clave y el reparto de un aviso: una lectura por clave."""

    def __init__(self, nombre: str, registro: Registro, *, intervalo: float = 0.0) -> None:
        self.nombre = nombre
        self.registro = registro
        self.intervalo = intervalo
        # El reloj y la pausa del intervalo, sustituibles en las pruebas (revisión de T-4.4, M8);
        # sin reloj propio, el del bucle.
        self.reloj: Callable[[], float] | None = None
        self.dormir: Callable[[float], Awaitable[None]] = asyncio.sleep
        self.lector: Lector | None = None
        self.lineas: dict[UUID, set[Linea]] = {}
        self._sucias: set[UUID] = set()
        self._tareas: dict[UUID, asyncio.Task[None]] = {}
        self._ultima_lectura: dict[UUID, float] = {}  # hora del bucle de la última lectura

    def avisar(self, clave: UUID) -> None:
        """Un aviso de la base para `clave`: si hay líneas aquí, se programa el reparto."""
        if clave not in self.lineas or self.lector is None:
            return
        self._sucias.add(clave)
        if clave not in self._tareas:
            tarea = asyncio.get_running_loop().create_task(
                self._repartir(clave), name=f"avisos-{self.nombre}"
            )
            self._tareas[clave] = tarea

    async def leer(self, clave: UUID, *, de_la_base: bool = False) -> Any:
        assert self.lector is not None
        async with self.registro.lecturas:
            self.registro.lecturas_hechas += 1
            if de_la_base:
                return await self.lector(clave, de_la_base=True)
            return await self.lector(clave)

    async def version_fresca(self, linea: Linea, foto: Any) -> str:
        """La versión de `linea` con `foto`; si la foto es anterior a su entrada, o la rechaza,
        con una lectura de la base: sólo una foto recién leída puede rechazar (revisión de T-4.4,
        B2: el aparato recién autorizado no está en la foto de la memoria). Si tampoco está ahí,
        ya no es de la mesa."""
        try:
            return linea.version(foto)
        except (FotoVieja, SinAcceso):
            pass
        try:
            return linea.version(await self.leer(linea.clave, de_la_base=True))
        except FotoVieja as error:
            raise SinAcceso("retirado") from error

    async def _repartir(self, clave: UUID) -> None:
        try:
            await self._repartir_mientras_haya(clave)
        finally:
            # Sin `await` entre la última comprobación y esto: un aviso que llegue después
            # encuentra la clave libre y programa otra tarea.
            if self._tareas.get(clave) is asyncio.current_task():
                del self._tareas[clave]

    async def _esperar_intervalo(self, clave: UUID) -> None:
        """Si la última lectura de `clave` fue hace menos de `intervalo`, espera lo que falta:
        los avisos que lleguen entretanto se juntan en la siguiente lectura."""
        ahora = self.reloj or asyncio.get_running_loop().time
        pausa = self._ultima_lectura.get(clave, -math.inf) + self.intervalo - ahora()
        if pausa > 0:
            await self.dormir(pausa)
        self._ultima_lectura[clave] = ahora()
        if len(self._ultima_lectura) > 10_000:
            viejas = ahora() - self.intervalo
            self._ultima_lectura = {k: t for k, t in self._ultima_lectura.items() if t > viejas}

    async def _repartir_mientras_haya(self, clave: UUID) -> None:
        reintentada = False  # una relectura compartida fallida se reintenta una vez
        fallida = False  # la última lectura falló y nadie ha avisado de otro cambio desde entonces
        while clave in self._sucias:
            await self._esperar_intervalo(clave)
            self._sucias.discard(clave)
            if not self.lineas.get(clave):
                return
            try:
                foto = await self.leer(clave)
            except SinAcceso as sin_acceso:
                for linea in list(self.lineas.get(clave, ())):
                    linea.terminar(sin_acceso.motivo)
                return
            except asyncio.CancelledError:
                raise
            except Exception as error:
                log.warning("avisos: no se pudo leer el estado (%s)", type(error).__name__)
                # Nadie vuelve a avisar de este cambio, y con el latido con versión el teléfono no
                # lee por su cuenta: sin otro intento no lo ve hasta el latido (25 s). Uno por
                # aviso, con pausa y sin conexión ni turno de lectura en la mano; el que llegó
                # durante la lectura fallida trae el suyo. Si falla otra vez, el latido (T-4.87).
                otro_aviso = clave in self._sucias
                if fallida and not otro_aviso:
                    return
                fallida = not otro_aviso
                await asyncio.sleep(PAUSA_TRAS_FALLO_S)
                self._sucias.add(clave)
                continue
            fallida = False
            viejas = []
            for linea in list(self.lineas.get(clave, ())):
                try:
                    linea.avisar_cambio(linea.version(foto))
                except (FotoVieja, SinAcceso):
                    # Entró después de que empezó esta lectura, o la foto (que pudo salir de la
                    # memoria) la rechaza: decide la relectura de la base (B2 de T-4.4).
                    viejas.append(linea)
                except Exception as error:  # una línea defectuosa no deja sin `cambio` al resto
                    log.warning("avisos: una línea no recibió el cambio (%s)", type(error).__name__)
            if viejas and not await self._releer_para(clave, viejas) and not reintentada:
                # Sin esto las recién llegadas se quedan sin `cambio` hasta su latido (revisión
                # de T-2.8, C2): se vuelve a marcar la mesa una sola vez, con pausa.
                reintentada = True
                await asyncio.sleep(PAUSA_TRAS_FALLO_S)
                self._sucias.add(clave)

    async def _releer_para(self, clave: UUID, viejas: list[Linea]) -> bool:
        """Las líneas cuya foto es anterior a su entrada comparten **una** lectura de la base
        (T-2.8, C1 de la revisión de T-3.20): empezó después de que todas se registraran, así
        que tiene a cada una que siga en la mesa; la que no esté ahí ya no es de la mesa.
        `False` si la lectura falló (nadie recibió nada)."""
        try:
            fresca = await self.leer(clave, de_la_base=True)
        except SinAcceso as sin_acceso:
            for linea in viejas:
                linea.terminar(sin_acceso.motivo)
            return True
        except asyncio.CancelledError:
            raise
        except Exception as error:  # quien llama lo intenta otra vez, y después el latido
            log.warning("avisos: no se pudo releer el estado (%s)", type(error).__name__)
            return False
        for linea in viejas:
            try:
                linea.avisar_cambio(linea.version(fresca))
            except FotoVieja:
                linea.terminar("retirado")
            except SinAcceso as sin_acceso:
                linea.terminar(sin_acceso.motivo)
            except Exception as error:
                # Revisión de T-2.8, ronda 3, B3: sin esto una línea defectuosa mataba la tarea
                # de `_repartir` (nadie recoge su excepción) y las demás se quedaban sin `cambio`.
                # Sólo el nombre del tipo, como en el bucle anterior a T-2.8.
                log.warning("avisos: no se pudo releer el estado (%s)", type(error).__name__)
        return True

    def cancelar(self) -> None:
        for tarea in list(self._tareas.values()):
            tarea.cancel()
        self._tareas.clear()
        self._sucias.clear()


class LatidosSinVersion:
    """Los latidos de este worker que salieron sin versión, y por qué, en un renglón cada
    `REGISTRO_LATIDOS_S`. Con uno por latido, 6,000 líneas y la base parada tapaban el registro
    justo cuando alguien lo necesita. El primero sale al instante; el último grupo, aunque ya no
    haya más latidos o el worker se apague."""

    def __init__(self) -> None:
        self._cuenta: Counter[str] = Counter()
        self._turno: asyncio.TimerHandle | None = None

    def anotar(self, motivo: str) -> None:
        self._cuenta[motivo] += 1
        if self._turno is None:
            self._escribir()
            self._esperar_turno()

    def _escribir(self) -> None:
        cuantos = ", ".join(f"{motivo}: {n}" for motivo, n in self._cuenta.most_common())
        log.warning("avisos: latidos sin versión: %d (%s)", self._cuenta.total(), cuantos)
        self._cuenta.clear()

    def _esperar_turno(self) -> None:
        # Contexto vacío: el turno es de todo el worker, no de la petición que lo arranca.
        self._turno = asyncio.get_running_loop().call_later(
            REGISTRO_LATIDOS_S, self._al_llegar_el_turno, context=contextvars.Context()
        )

    def _al_llegar_el_turno(self) -> None:
        self._turno = None
        if self._cuenta:
            self._escribir()
            self._esperar_turno()

    def detener(self) -> None:
        if self._turno is not None:
            self._turno.cancel()
            self._turno = None
        if self._cuenta:
            self._escribir()


# ---------------------------------------------------------------------------
# El registro del worker: canales y topes
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _Tope:
    valor: int
    vence: float


class Registro:
    def __init__(self, *, reloj: Reloj = time.monotonic) -> None:
        self.reloj = reloj
        self.mesa = Canal("mesa", self, intervalo=INTERVALO_LECTURA_MESA_S)
        self.restaurante = Canal("restaurante", self, intervalo=INTERVALO_LECTURA_RESTAURANTE_S)
        self.lecturas = asyncio.Semaphore(LECTURAS_SIMULTANEAS)
        self.lecturas_hechas = 0
        self.sin_version = LatidosSinVersion()
        self._por_identidad: dict[UUID, list[Linea]] = {}
        self._por_ip: Counter[str] = Counter()
        self._por_restaurante: Counter[UUID] = Counter()
        self._topes: dict[UUID, _Tope] = {}
        self._reparto: list[asyncio.TimerHandle] = []
        self.total = 0

    # -- topes --------------------------------------------------------------

    def tope_conocido(self, restaurante_id: UUID) -> int | None:
        tope = self._topes.get(restaurante_id)
        return tope.valor if tope is not None and tope.vence > self.reloj() else None

    async def tope_del_restaurante(self, sesion: AsyncSession, restaurante_id: UUID) -> int:
        """2 × (12 × mesas activas) + 2 × personal activo, recontado cada minuto, y nunca más
        de `MAX_POR_RESTAURANTE` (la cuarta parte de un worker, T-4.4)."""
        conocido = self.tope_conocido(restaurante_id)
        if conocido is not None:
            return conocido
        mesas = await sesion.scalar(
            select(func.count())
            .select_from(Mesa)
            .where(Mesa.restaurante_id == restaurante_id, Mesa.activa.is_(True))
        )
        personal = await sesion.scalar(
            select(func.count())
            .select_from(PersonalRestaurante)
            .where(
                PersonalRestaurante.restaurante_id == restaurante_id,
                PersonalRestaurante.activo.is_(True),
            )
        )
        valor = min(
            MAX_POR_RESTAURANTE,
            LINEAS_POR_MESA_ACTIVA * int(mesas or 0)
            + LINEAS_POR_PERSONAL_ACTIVO * int(personal or 0),
        )
        self._topes[restaurante_id] = _Tope(valor, self.reloj() + VIDA_TOPE_RESTAURANTE_S)
        if len(self._topes) > 10_000:
            ahora = self.reloj()
            self._topes = {k: v for k, v in self._topes.items() if v.vence > ahora}
        return valor

    @staticmethod
    def _demasiadas(cual: str) -> ErrorCarta:
        log.warning("avisos: tope de líneas alcanzado (%s)", cual)
        return ErrorCarta(
            "DEMASIADAS_LINEAS",
            "Hay demasiadas conexiones abiertas; vuelve a intentarlo en un momento.",
            429,
            cabeceras={"Retry-After": str(RETRY_AFTER_S)},
        )

    # -- abrir y cerrar -----------------------------------------------------

    def abrir(
        self,
        canal: Canal,
        clave: UUID,
        *,
        restaurante_id: UUID,
        identidad: UUID,
        ip: str,
        version: Version,
        tope_restaurante: int,
    ) -> Linea:
        """Registra la línea (antes de leer el estado para el `hola`: así no se pierde un
        aviso entre la lectura y la suscripción). 429 si pasa un tope; con 3 de la misma
        identidad, la más antigua recibe `fin` (`reemplazada`)."""
        # Las que esta apertura va a reemplazar ya no cuentan para los topes (revisión de
        # T-3.20, ronda 3): con el restaurante lleno, reconectar reemplaza, no da 429.
        propias = self._por_identidad.get(identidad, [])
        sobrantes = propias[: max(0, len(propias) - MAX_POR_IDENTIDAD + 1)]
        if self.total - len(sobrantes) >= MAX_POR_WORKER:
            raise self._demasiadas("worker")
        if self._por_ip[ip] - sum(v.ip == ip for v in sobrantes) >= MAX_POR_IP:
            raise self._demasiadas("ip")
        de_aqui = sum(v.restaurante_id == restaurante_id for v in sobrantes)
        if self._por_restaurante[restaurante_id] - de_aqui >= tope_restaurante:
            raise self._demasiadas("restaurante")
        for vieja in sobrantes:
            vieja.terminar("reemplazada")
            self.cerrar(vieja)
        propias = self._por_identidad.setdefault(identidad, [])
        linea = Linea(
            canal,
            clave,
            restaurante_id=restaurante_id,
            identidad=identidad,
            ip=ip,
            version=version,
        )
        propias.append(linea)
        canal.lineas.setdefault(clave, set()).add(linea)
        self._por_ip[ip] += 1
        self._por_restaurante[restaurante_id] += 1
        self.total += 1
        asyncio.get_running_loop().call_later(PLAZO_ARRANQUE_S, self._si_no_arranco, linea)
        return linea

    def _si_no_arranco(self, linea: Linea) -> None:
        if not linea.arrancada:
            linea.cerrar()
            self.cerrar(linea)

    def cerrar(self, linea: Linea) -> None:
        """Quita la línea del registro (idempotente). Un `fin` pendiente se sigue mandando."""
        conjunto = linea.canal.lineas.get(linea.clave)
        if conjunto is None or linea not in conjunto:
            return
        conjunto.discard(linea)
        if not conjunto:
            del linea.canal.lineas[linea.clave]
        propias = self._por_identidad.get(linea.identidad, [])
        if linea in propias:
            propias.remove(linea)
        if not propias:
            self._por_identidad.pop(linea.identidad, None)
        self._por_ip[linea.ip] -= 1
        if self._por_ip[linea.ip] <= 0:
            del self._por_ip[linea.ip]
        self._por_restaurante[linea.restaurante_id] -= 1
        if self._por_restaurante[linea.restaurante_id] <= 0:
            del self._por_restaurante[linea.restaurante_id]
        self.total -= 1

    def ventana_reconexion(self) -> int:
        """Segundos de azar tras un corte masivo (ADR-018 punto 8), según las líneas abiertas."""
        segundos = math.ceil(self.total * COSTO_APERTURA_S / NUCLEO_PARA_RECONECTAR)
        return min(VENTANA_MAXIMA_S, max(settings.LINEA_VENTANA_MIN_S, segundos))

    # -- reparto tras recuperar la escucha ------------------------------------

    def repartir(self, plazo: float = REPARTO_S) -> int:
        """Programa un aviso a cada clave con líneas, repartidos al azar en `plazo` segundos."""
        self.cancelar_reparto()
        claves = [(self.mesa, c) for c in self.mesa.lineas] + [
            (self.restaurante, c) for c in self.restaurante.lineas
        ]
        random.shuffle(claves)
        bucle = asyncio.get_running_loop()
        for i, (canal, clave) in enumerate(claves):
            demora = plazo * i / len(claves)
            self._reparto.append(bucle.call_later(demora, canal.avisar, clave))
        return len(claves)

    def cancelar_reparto(self) -> None:
        for manejador in self._reparto:
            manejador.cancel()
        self._reparto.clear()

    def detener(self) -> None:
        self.cancelar_reparto()
        self.mesa.cancelar()
        self.restaurante.cancelar()
        self.sin_version.detener()


registro = Registro()

# La foto del piso de cada restaurante (`comanda.foto_del_piso`, T-4.4), con las reglas de
# `sesion.cache_estados`: 60 s con la escucha sana (todo worker la invalida con el `NOTIFY` de
# `carta_restaurante`), 2 s y vacía mientras está caída. Sin ella cada `GET /op/mesas` (también el
# que responde 304) y cada aviso armaban la foto entera (costo medido en el informe de T-4.4).
memoria_piso: servicio_sesion.CacheEstados[Any] = servicio_sesion.CacheEstados(
    clave="restaurante_id", maximo=2000
)


# ---------------------------------------------------------------------------
# La línea del comensal: lector de la mesa y versión del miembro
# ---------------------------------------------------------------------------


def lector_de_mesa(fabrica: async_sessionmaker[AsyncSession]) -> Lector:
    """Lee la foto de una mesa (memoria si está vigente, si no la base) con una sesión propia
    que suelta al terminar. Una mesa que ya no está viva cierra todas sus líneas."""

    async def leer(sesion_id: UUID, *, de_la_base: bool = False) -> servicio_sesion.FotoEstado:
        async with fabrica() as sesion:
            try:
                return await servicio_sesion.foto_de_sesion(
                    sesion, sesion_id, de_la_base=de_la_base
                )
            except ErrorCarta as error:
                if error.http == 410:
                    raise SinAcceso("sesion_cerrada") from error
                raise

    return leer


def version_del_miembro(restaurante_id: UUID, miembro_id: UUID) -> Version:
    """La versión que ve el miembro; `SinAcceso("retirado")` si el personal lo retiró (o la
    foto es de otro restaurante) y `FotoVieja` si la foto es anterior a su entrada."""

    def version(foto: servicio_sesion.FotoEstado) -> str:
        if foto.restaurante_id != restaurante_id or miembro_id in foto.retirados:
            raise SinAcceso("retirado")
        if miembro_id not in foto.miembros:
            raise FotoVieja  # la foto es de antes de que entrara: se relee, no se cierra
        return servicio_sesion.etag_del_miembro(foto, miembro_id)

    return version


# La línea del comensal lee con las sesiones de la aplicación (en las pruebas, la base de
# pruebas: `tests/conftest.py` fija la URL antes de importar `app.db`).
registro.mesa.lector = lector_de_mesa(async_session)


# ---------------------------------------------------------------------------
# El flujo de una línea (lo manda la ruta, byte a byte)
# ---------------------------------------------------------------------------


def vida_de_linea(base: float, azar: Callable[[float, float], float] = random.uniform) -> float:
    """10 min ± 20 % (ADR-018 punto 4.3)."""
    return base * azar(1 - VARIACION_VIDA, 1 + VARIACION_VIDA)


async def flujo(
    linea: Linea,
    etag_hola: str,
    *,
    reloj: Reloj = time.monotonic,
) -> AsyncGenerator[bytes, None]:
    """`hola`, después `cambio` con cada aviso, latido tras el silencio, `fin` si la identidad
    deja de valer, y el final sin `fin` al cumplir su vida. Siempre quita la línea del
    registro al terminar."""
    registro_ = linea.canal.registro
    linea.arrancada = True
    try:
        if linea.cerrada:
            # El registro ya la sacó (no arrancó en `PLAZO_ARRANQUE_S`): sin `hola`, porque
            # ningún aviso le llegaría; el navegador reconecta solo (T-2.8, C2).
            return
        hola = Hola(
            evento="hola", etag=etag_hola, ventana_reconexion_s=registro_.ventana_reconexion()
        )
        linea.ya_mandada(etag_hola)
        yield sse(hola, retry_ms=RETRY_MS)
        latido = settings.LINEA_LATIDO_S
        fin_de_vida = reloj() + vida_de_linea(settings.LINEA_VIDA_S)
        ultimo_mensaje = reloj()
        while not linea.cerrada:
            motivo = linea.tomar_fin()
            if motivo is not None:
                yield sse(Fin(evento="fin", motivo=motivo))
                return
            etag = linea.tomar_cambio()
            if etag is not None:
                linea.ultimo_etag = etag
                yield sse(Cambio(evento="cambio", etag=etag))
                ultimo_mensaje = reloj()
                continue
            ahora = reloj()
            if ahora >= fin_de_vida:
                return
            if ahora - ultimo_mensaje >= latido:
                mensaje = await _latido(linea, fin_de_vida - ahora)
                if mensaje is None:
                    continue  # lo que haya llegado mientras tanto, y el cierre
                if isinstance(mensaje, Fin):
                    yield sse(mensaje)
                    return
                if linea.tomar_fin() is None and not linea.cerrada:
                    yield sse(mensaje)
                    ultimo_mensaje = reloj()
                    if mensaje.etag is not None:
                        linea.ya_mandada(mensaje.etag)
                continue
            await linea.esperar(min(ultimo_mensaje + latido, fin_de_vida) - ahora)
    finally:
        linea.cerrar()
        registro_.cerrar(linea)


async def solo_fin(motivo: MotivoFin) -> AsyncGenerator[bytes, None]:
    """La «línea» de quien ya no vale al abrirla (p. ej. un comensal retirado): sólo `fin`,
    sin `hola` ni registro. Un 401 haría que el teléfono vuelva a entrar solo (T-2.4)."""
    yield sse(Fin(evento="fin", motivo=motivo))


async def _latido(linea: Linea, le_queda: float) -> Latido | Fin | None:
    """Revalida la identidad con la foto de la memoria (o de la base, si venció) y arma el
    latido; con `LINEA_LATIDO_CON_VERSION`, con la versión vigente. Si la lectura no contesta en
    `PLAZO_LECTURA_LATIDO_S` sale sin versión: el teléfono da por caída la línea que calla 40 s
    (AC-40.13). Lo que esa lectura diga después de la identidad cuenta en cuanto lo diga
    (`Linea.leer_version`); su versión sólo la usa el latido que la siga esperando, y sólo si
    entretanto no salió un `cambio`.

    Tampoco espera más de lo que `le_queda` a la línea, que se cierra a su hora (AC-40.4). Si eso
    se acaba antes, `None`: uno sin versión no le diría nada a nadie, y esperar menos de 5 s no
    es que la base no conteste."""
    etag: str | None = None
    if linea.canal.lector is not None:
        lectura = linea.leer_version()
        await asyncio.wait({lectura}, timeout=min(PLAZO_LECTURA_LATIDO_S, le_queda))
        if linea.cerrada:  # el teléfono se fue y su lectura se canceló: este latido no sale
            return Latido(evento="latido", etag=None)
        sin_version = linea.canal.registro.sin_version
        try:
            if not lectura.done():
                if le_queda < PLAZO_LECTURA_LATIDO_S:
                    return None
                sin_version.anotar(f"sin respuesta en {PLAZO_LECTURA_LATIDO_S:.0f} s")
            else:
                etag = lectura.result()
                if linea.lectura_atrasada:
                    etag = None
                    sin_version.anotar("de antes de un cambio")
        except SinAcceso as sin_acceso:
            return Fin(evento="fin", motivo=sin_acceso.motivo)
        except Exception as error:  # la base falló: el latido sale igual, sin versión
            sin_version.anotar(type(error).__name__)
    return Latido(evento="latido", etag=etag if settings.LINEA_LATIDO_CON_VERSION else None)


# ---------------------------------------------------------------------------
# La escucha de la base
# ---------------------------------------------------------------------------


class Escucha:
    """`LISTEN` de este worker. `iniciar` la lanza; si la conexión se pierde, reconecta con
    retroceso. `estado()` alimenta `/ready`."""

    def __init__(
        self,
        url: str,
        *,
        registro_: Registro | None = None,
        reloj: Reloj = time.monotonic,
        sondeo: float = SONDEO_ESCUCHA_S,
        reparto: float = REPARTO_S,
    ) -> None:
        self.url = url.replace("postgresql+asyncpg://", "postgresql://", 1)
        self.registro = registro_ or registro
        self.reloj = reloj
        self.sondeo = sondeo
        self.reparto = reparto
        self.sana = False
        self.caida_desde: float | None = reloj()
        self.recuperaciones = 0
        self.avisos_recibidos = 0
        self.conectada = asyncio.Event()
        self._conexion: asyncpg.Connection | None = None
        self._tarea: asyncio.Task[None] | None = None
        self._apagando = False

    # -- ciclo de vida --------------------------------------------------------

    def iniciar(self) -> asyncio.Task[None]:
        self._apagando = False
        self._tarea = asyncio.create_task(self.correr(), name="escucha-avisos")
        return self._tarea

    async def detener(self) -> None:
        self._apagando = True
        if self._tarea is not None:
            self._tarea.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._tarea
        self.registro.detener()

    def estado(self) -> dict[str, Any]:
        caida = 0.0 if self.caida_desde is None else self.reloj() - self.caida_desde
        return {
            "sana": self.sana,
            "caida_hace_s": round(caida, 1),
            "detenida": not self.sana and caida > CAIDA_MAXIMA_S,
        }

    async def cortar(self) -> None:
        """Cierra la conexión de golpe (pruebas y medición): la escucha la recupera sola."""
        if self._conexion is not None and not self._conexion.is_closed():
            self._conexion.terminate()

    # -- avisos ---------------------------------------------------------------

    def _al_recibir(self, _conexion: object, _pid: int, canal: str, carga: str) -> None:
        if not isinstance(carga, str) or not FORMA_UUID.fullmatch(carga):
            return
        clave = UUID(carga)
        self.avisos_recibidos += 1
        if canal == CANAL_MESA:
            servicio_sesion.cache_estados.invalidar(clave)
            self.registro.mesa.avisar(clave)
        elif canal == CANAL_RESTAURANTE:
            memoria_piso.invalidar(clave)
            self.registro.restaurante.avisar(clave)

    def _al_recuperar(self) -> None:
        for memoria in (servicio_sesion.cache_estados, memoria_piso):
            memoria.vaciar()  # pudo perder avisos mientras no escuchaba
            memoria.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
        self.sana = True
        self.caida_desde = None
        self.conectada.set()
        if self.registro.total:  # líneas abiertas sin escucha: pudieron perder avisos
            claves = self.registro.repartir(self.reparto)
            log.info(
                "escucha de avisos al día; %d avisos repartidos en %.0f s", claves, self.reparto
            )
        self.recuperaciones += 1

    def _al_caer(self) -> None:
        if self.sana:
            log.warning("escucha de avisos caída; la memoria de estados vuelve a 2 s")
        for memoria in (servicio_sesion.cache_estados, memoria_piso):
            memoria.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
            memoria.vaciar()
        self.registro.cancelar_reparto()
        if self.sana or self.caida_desde is None:
            self.caida_desde = self.reloj()
        self.sana = False
        self.conectada.clear()

    async def correr(self) -> None:
        intento = 0
        while True:
            try:
                conexion = await asyncpg.connect(
                    self.url,
                    timeout=PLAZO_CONEXION_S,
                    server_settings={"application_name": f"carta-escucha-{os.getpid()}"},
                )
            except asyncio.CancelledError:
                raise
            except Exception as error:
                log.warning("escucha de avisos: no conecta (%s)", type(error).__name__)
                await asyncio.sleep(self._retroceso(intento))
                intento += 1
                continue
            self._conexion = conexion
            perdida = asyncio.Event()
            try:
                conexion.add_termination_listener(lambda _c, p=perdida: p.set())
                # Con plazo (T-4.94): sin él, una conexión que muere aquí sin avisar deja al worker sin
                # avisos hasta que alguien lo reinicie. Uno para los dos.
                async with asyncio.timeout(PLAZO_SONDEO_S):
                    await conexion.add_listener(CANAL_MESA, self._al_recibir)
                    await conexion.add_listener(CANAL_RESTAURANTE, self._al_recibir)
                self._al_recuperar()
                intento = 0
                while not perdida.is_set():
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(perdida.wait(), timeout=self.sondeo)
                    if perdida.is_set() or conexion.is_closed():
                        break
                    await asyncio.wait_for(self._sondear(conexion), PLAZO_SONDEO_S)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                log.warning("escucha de avisos perdida (%s)", type(error).__name__)
            finally:
                self._al_caer()
                self._conexion = None
                if not conexion.is_closed():
                    conexion.terminate()
            if self._apagando:
                return
            await asyncio.sleep(self._retroceso(intento))
            intento += 1

    async def _sondear(self, conexion: asyncpg.Connection) -> None:
        """Una conexión medio abierta (sin RST) no avisa sola: un `SELECT 1` cada `sondeo`."""
        await conexion.fetchval("SELECT 1")

    @staticmethod
    def _retroceso(intento: int) -> float:
        base = RETROCESO_S[min(intento, len(RETROCESO_S) - 1)]
        return base * random.uniform(0.8, 1.2)


_escucha: Escucha | None = None


def instalar(escucha: Escucha | None) -> None:
    """La escucha de este worker (la arranca el *lifespan*); `None` al apagar."""
    global _escucha
    _escucha = escucha


def estado() -> dict[str, Any] | None:
    """Para `/ready`: `None` si este proceso no tiene escucha (pruebas sin *lifespan*)."""
    return None if _escucha is None else _escucha.estado()
