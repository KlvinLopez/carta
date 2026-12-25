"""El correo de una baja (T-4.47, AC-44.7, ADR-024 §5). Sin FastAPI.

Al dar de baja un restaurante sale «Tu restaurante se dio de baja. ¿No fuiste tú?» a la cuenta que la
pidió y al correo del restaurante si está comprobado (T-4.58), y otro a operación si ese restaurante recibió alguna comanda. Va
por el camino de `app.services.alertas`, con sus mismas reglas: el nombre lo escribe el dueño, así que
va citado en el cuerpo y nunca en el asunto, y **ninguna dirección** sale en el registro, en Sentry, en
`/metrics` ni en una excepción (todo fallo es un `ErrorCorreo` sin la excepción de origen).

**No retrasa ni deshace la baja:** sale en una tarea aparte, después del `commit()`. No se guarda nada:
un reinicio a medias lo pierde, y no pasa nada grave, porque el panel también lo dice y la baja se
deshace con un toque.

**Topes propios, en 24 horas corridas y por proceso [supuestos]:** `MAX_A_DUENOS` para restaurantes que ya
recibieron alguna comanda, `MAX_A_DUENOS_SIN_COMANDAS` para los demás y `MAX_A_OPERACION`. Van aparte de
los de G1, que no pierde ninguno por una baja, y aparte entre sí: quien crea restaurantes de usar y tirar
y los da de baja gasta sólo el segundo, y no deja sin aviso a un dueño de verdad. Sólo cuenta lo que
salió o quizá salió.
"""

from __future__ import annotations

import asyncio
import contextvars
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable
from datetime import UTC
from uuid import uuid4

from app.core.config import settings
from app.services.alertas import (
    VENTANA_DEL_TOPE_S,
    Culpa,
    Enviador,
    ErrorCorreo,
    enviador_de,
    nombre_citado,
    una_direccion,
)
from app.services.bajas import DatosDelAviso

log = logging.getLogger("carta.bajas")

MAX_A_DUENOS = 6
MAX_A_DUENOS_SIN_COMANDAS = 3
MAX_A_OPERACION = 6
PAUSAS_S = (5.0, 60.0)
"""Lo que espera cada reintento de un envío que falló por el camino [supuesto]."""

ASUNTO_DUENO = "Tu restaurante se dio de baja. ¿No fuiste tú? Vuelve a abrirlo"
ASUNTO_OPERACION = "Carta: se dio de baja un restaurante que ya recibía comandas"


def redactar_al_dueno(datos: DatosDelAviso) -> str:
    return (
        "Aviso automático de Carta: tu restaurante se dio de baja.\n\n"
        f"Restaurante: {nombre_citado(datos.nombre)}\n\n"
        "Desde ahora no se ve su menú, sus códigos QR no abren ninguna mesa y su personal no puede "
        "entrar. Tus datos quedan guardados, sin usarse. El PDF de tu carta se borra solo, a los 90 "
        "días como mucho; de lo demás te avisaremos antes de borrarlo.\n\n"
        "¿No fuiste tú? Entra a tu panel de Carta y toca «Volver a abrir»: todo regresa como estaba. "
        "Después cambia la contraseña de tu cuenta de Google o de tu correo.\n\n"
        "Por qué te llega: este aviso sale una sola vez, a la cuenta que dio la baja y al correo del "
        "restaurante."
    )


def redactar_a_operacion(datos: DatosDelAviso) -> str:
    cuando = datos.pedida_en.astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")
    return (
        "Aviso automático de Carta: un dueño dio de baja su restaurante, que ya había recibido "
        "comandas.\n\n"
        f"Restaurante: {nombre_citado(datos.nombre)}\n"
        f"Id: {datos.restaurante_id}\n"
        f"Cuándo: {cuando}\n\n"
        "No se borró nada, y se puede volver a abrir desde su panel. Guarda este correo: si algún día "
        "se restaura una copia de la base anterior a esa hora, el restaurante saldrá abierto."
    )


class _Tope:
    """Cuántos correos salieron en las últimas 24 h, contra un máximo."""

    def __init__(self, a_quien: str, maximo: int) -> None:
        self.a_quien = a_quien
        self.maximo = maximo
        self._salieron: deque[float] = deque()
        self._ultimo_evento: float | None = None

    def apartar(self, ahora: float) -> bool:
        while self._salieron and ahora - self._salieron[0] >= VENTANA_DEL_TOPE_S:
            self._salieron.popleft()
        if len(self._salieron) >= self.maximo:
            return False
        self._salieron.append(ahora)
        return True

    def devolver(self, turno: float) -> None:
        if turno in self._salieron:
            self._salieron.remove(turno)

    def toca_evento(self, ahora: float) -> bool:
        """Un tope alcanzado es un evento de Sentry una vez en 24 h; los demás, sólo una línea."""
        toca = self._ultimo_evento is None or ahora - self._ultimo_evento >= VENTANA_DEL_TOPE_S
        if toca:
            self._ultimo_evento = ahora
        return toca


class AvisadorDeBajas:
    """Los correos de las bajas de un proceso. Los topes son su memoria."""

    def __init__(
        self,
        enviador: Enviador | None,
        operacion: str | None,
        *,
        reloj: Callable[[], float] = time.monotonic,
        dormir: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.enviador = enviador
        self.operacion = operacion
        self._reloj = reloj
        self._dormir = dormir
        self._a_duenos = _Tope("dueños", MAX_A_DUENOS)
        self._a_duenos_sin_comandas = _Tope("dueños sin comandas", MAX_A_DUENOS_SIN_COMANDAS)
        self._a_operacion = _Tope("operación", MAX_A_OPERACION)
        self._tareas: set[asyncio.Task[None]] = set()

    def avisar(self, datos: DatosDelAviso, cuenta: str | None) -> None:
        """Manda los correos en segundo plano. `cuenta` es el correo del token de quien dio la baja: no
        se guarda en ningún sitio. Contexto vacío: la tarea no hereda la petición de Sentry."""
        tarea = asyncio.create_task(self._avisar(datos, cuenta), context=contextvars.Context())
        self._tareas.add(tarea)
        tarea.add_done_callback(self._tareas.discard)

    async def esperar(self) -> None:
        """Para las pruebas: a que terminen los envíos en curso."""
        while self._tareas:
            await asyncio.gather(*self._tareas)

    async def _avisar(self, datos: DatosDelAviso, cuenta: str | None) -> None:
        if self.enviador is None:
            log.warning(
                "baja: sin correo configurado; no sale el aviso del restaurante %s",
                datos.restaurante_id,
                extra={"restaurante_id": str(datos.restaurante_id)},
            )
            return
        # Primero la cuenta: es la que nadie puede cambiar desde el panel. La misma dirección, escrita
        # de dos formas, recibe uno.
        destinos: dict[str, str] = {}
        for direccion in map(una_direccion, (cuenta, datos.correo)):
            if direccion is not None:
                destinos.setdefault(direccion.casefold(), direccion)
        if not destinos:
            log.warning(
                "baja: el restaurante %s no tiene a quién avisarle",
                datos.restaurante_id,
                extra={"restaurante_id": str(datos.restaurante_id)},
            )
        tope = self._a_duenos if datos.con_comandas else self._a_duenos_sin_comandas
        for para in destinos.values():
            await self._mandar(tope, para, ASUNTO_DUENO, redactar_al_dueno(datos), datos)
        operacion = una_direccion(self.operacion)
        if datos.con_comandas and operacion is not None:
            texto = redactar_a_operacion(datos)
            await self._mandar(self._a_operacion, operacion, ASUNTO_OPERACION, texto, datos)

    async def _mandar(
        self, tope: _Tope, para: str, asunto: str, texto: str, datos: DatosDelAviso
    ) -> None:
        turno = self._reloj()
        if not tope.apartar(turno):
            aviso = ErrorCorreo(f"{tope.maximo} correos de bajas a {tope.a_quien} en 24 h")
            self._anotar("no salió, tope alcanzado", tope, datos, aviso, tope.toca_evento(turno))
            return
        clave, quiza = str(uuid4()), False
        for pausa in (*PAUSAS_S, None):
            try:
                await self._enviar(para, asunto, texto, clave)
                return
            except ErrorCorreo as error:
                quiza = quiza or error.pudo_salir
                # Un límite de Resend por segundo trae `Retry-After`: tres correos seguidos lo tocan.
                espera = pausa if error.culpa is Culpa.CAMINO else error.esperar_s
                if pausa is None or espera is None or espera > PAUSAS_S[-1]:
                    if not quiza:
                        tope.devolver(turno)
                    self._anotar("quizá salió" if quiza else "no salió", tope, datos, error, True)
                    return
            await self._dormir(espera)

    async def _enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
        """El mensaje de cualquier otra excepción podría llevar la dirección."""
        assert self.enviador is not None
        try:
            await self.enviador.enviar(para, asunto, texto, clave)
        except ErrorCorreo:
            raise
        except Exception as error:
            raise ErrorCorreo(
                f"fallo inesperado al enviar ({type(error).__name__})", pudo_salir=True
            ) from None

    def _anotar(
        self, que: str, tope: _Tope, datos: DatosDelAviso, error: ErrorCorreo, con_evento: bool
    ) -> None:
        """Con la excepción va a Sentry; el id del restaurante va en el mensaje porque Sentry no recibe
        los `extra`."""
        log.error(
            "baja: el correo a %s del restaurante %s %s (%s)",
            tope.a_quien,
            datos.restaurante_id,
            que,
            error,
            exc_info=error if con_evento else None,
            extra={"restaurante_id": str(datos.restaurante_id)},
        )


_avisador: AvisadorDeBajas | None = None


def obtener_avisador() -> AvisadorDeBajas:
    """El del proceso. Las pruebas lo cambian con `app.dependency_overrides`."""
    global _avisador
    if _avisador is None:
        _avisador = AvisadorDeBajas(enviador_de(settings), settings.ALERTAS_CORREO_PARA)
    return _avisador


__all__ = [
    "ASUNTO_DUENO",
    "ASUNTO_OPERACION",
    "MAX_A_DUENOS",
    "MAX_A_DUENOS_SIN_COMANDAS",
    "MAX_A_OPERACION",
    "PAUSAS_S",
    "AvisadorDeBajas",
    "obtener_avisador",
]
