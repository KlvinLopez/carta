"""Si dejan de salir respaldos, Carta se entera (T-4.66, 05 §4, B24). Sin FastAPI.

El respaldo es un servicio aparte (`deploy/respaldo/respaldar.sh`): si falla, se queda en rojo en
la plataforma y nadie recibe nada. Aquí la API mira desde fuera. Cada hora, como un paso más de
`app.services.sesion.TrabajoPeriodico` y **sólo en el worker que tiene el candado de las alertas**
(`alertas.Vigilante`), lista `respaldos/<ENTORNO>/` en el bucket privado (sólo `LIST`: nunca abre
ni borra nada) y avisa a Carta: un evento de Sentry y un correo a `ALERTAS_CORREO_PARA`.

**Qué es un respaldo:** un archivo directamente en esa carpeta, con el nombre que escribe
`respaldar.sh`, de más de 0 bytes y que el almacén no diga que llegó más de `ADELANTO_TOLERADO`
en el futuro (si el reloj de la API y el de R2 no cuadran, un archivo así no puede callar el aviso
para siempre). **Su edad es la hora con la que R2 lo recibió**, no la de su nombre, que la pone el
reloj del contenedor de respaldo: el nombre sólo sirve para reconocerlo.

**Dos avisos distintos**, cada uno con su reloj de 24 h:

- **Atrasado:** el más nuevo pasa de `UMBRAL` (o no hay ninguno). Sale en la primera revisión que lo
  ve, se repite cada 24 h mientras siga y, al haber otra vez uno reciente, sale «ya hay respaldo».
- **No se pudo mirar** (R2 caído, lento, sin permiso, respuesta que no se entiende): sólo tras
  `UMBRAL` seguido sin poder. Nunca se lee como «al día» ni como «no hay respaldos». Si de la avería
  sólo se llegó a saber esto, el cierre dice que ya se puede mirar, sin mandar a buscar nada.

Con R2 y el respaldo sanos, un despliegue, un reinicio o un corte corto no avisan. Entre un aviso
atrasado y el siguiente «ya hay respaldo» pasan al menos 3 h sin ninguno, así que un respaldo que
va y viene da como mucho 8 de cada uno al día.

**El estado vive en memoria** del proceso que tiene el candado (sin migración), y **quien no lo tiene
lo olvida todo**: otro está mirando y lo suyo ya no vale. Al arrancar, o cuando el candado cambia de
worker, no se sabe si ya se avisó: si sigue atrasado **se avisa otra vez** (y el ciego vuelve a
contar sus 3 h desde cero), y el cierre sólo lo manda quien había avisado, así que un reinicio a
media avería la cierra sin correo. Un parpadeo en el que el mismo worker recupera el candado en la
misma revisión no olvida nada. Si el correo de un aviso no sale, o no se sabe, no cuenta como
avisado: se intenta en la revisión siguiente con la misma clave. El evento de Sentry y el log salen
siempre, también sin Resend.

**Lo que no cubre:** con la base caída nadie gana el candado y no se mira nada; entonces avisan
`/ready` y el vigía de fuera.

Sólo con `ENTORNO` `staging` o `produccion` y R2 configurado; `/ready` no cambia (sin respaldo Carta
sigue atendiendo). Ni el nombre del bucket ni el de un archivo ni el mensaje de `boto3` salen en el
log, en Sentry o en el correo: de un fallo sólo se dice el nombre de su tipo.
"""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from app.core.config import Settings
from app.services.alertas import EnvioACarta, Vigilante
from app.services.assets import Almacen, ErrorAlmacen, ObjetoGuardado, obtener_almacen

log = logging.getLogger("carta.respaldos")

# El nombre que escribe `respaldar.sh`; `tests/integration/test_respaldos.py` lo ata a ese guion.
NOMBRE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.dump\.age")
# [supuesto] Tres respaldos seguidos sin salir (uno por hora, B24) o tres horas seguidas sin poder
# mirar. Dato por conseguir: cuánto se atrasa y cuántas veces falla el horario en staging (los
# *Deployments* del servicio `respaldo` tras una semana de uno por hora).
UMBRAL = timedelta(hours=3)
INTERVALO_S = 3600.0
REPETIR_CADA_S = 24 * 3600.0
# El mismo margen con el que `respaldar.sh` acepta que el nombre y la llegada no cuadren.
ADELANTO_TOLERADO = timedelta(hours=1)
GUIA = "sección L, punto 12, de la guía de montaje (carpeta deploy/)"


def prefijo_de(entorno: str) -> str:
    return f"respaldos/{entorno}/"


def ultimo_respaldo(
    objetos: Iterable[ObjetoGuardado], prefijo: str, ahora: datetime
) -> datetime | None:
    """Cuándo llegó el respaldo más nuevo de la lista, o `None` si no hay ninguno."""
    return max(
        (
            o.modificado_en
            for o in objetos
            if o.clave.startswith(prefijo)
            and NOMBRE.fullmatch(o.clave.removeprefix(prefijo))
            and o.tamano > 0
            and o.modificado_en <= ahora + ADELANTO_TOLERADO
        ),
        default=None,
    )


class RespaldoAtrasado(Exception):
    """El evento de Sentry de «no salen respaldos»."""


class RespaldosSinMirar(Exception):
    """El evento de Sentry de «no se puede comprobar si salen»."""


@dataclass
class _Correo:
    """Uno ya redactado: se guarda hasta que conste enviado, para repetirlo igual y con su clave."""

    asunto: str
    texto: str
    creado_en: float
    clave: str


@dataclass
class _Alarma:
    evento_en: float | None = None
    correo_en: float | None = None
    pendiente: _Correo | None = None


def _hora(cuando: datetime) -> str:
    return cuando.astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")


class VigiaDeRespaldos:
    """El revisor de un worker. `revisar()` es un paso de `TrabajoPeriodico`, va después de G1 (que
    es quien gana el candado) y mira como mucho cada `INTERVALO_S`."""

    def __init__(
        self,
        vigilante: Vigilante,
        almacen: Callable[[], Almacen],
        entorno: str,
        *,
        reloj: Callable[[], datetime] = lambda: datetime.now(UTC),
        monotono: Callable[[], float] = time.monotonic,
    ) -> None:
        self.vigilante = vigilante
        self.entorno = entorno
        self.prefijo = prefijo_de(entorno)
        self._almacen = almacen
        self.reloj = reloj
        self._monotono = monotono
        self._olvidar()

    def _olvidar(self) -> None:
        """Todo lo que esta vigilancia recuerda. Un campo nuevo de la avería va aquí."""
        self._mirado_en: float | None = None
        self._sin_mirar_desde: tuple[float, datetime] | None = None
        self._atraso = _Alarma()
        self._ciego = _Alarma()
        self._avisado = False  # hubo un aviso que todavía no se cierra
        # De qué pudo llegar un correo a Carta: decide si hay cierre y qué dice.
        self._se_supo_del_atraso = False
        self._se_supo_del_ciego = False
        self._vuelta: _Correo | None = None

    @classmethod
    def desde_settings(
        cls,
        vigilante: Vigilante,
        ajustes: Settings,
        almacen: Callable[[], Almacen] = obtener_almacen,
    ) -> VigiaDeRespaldos | None:
        """`None` donde no hay respaldos que mirar: desarrollo, pruebas o sin R2."""
        if ajustes.ENTORNO not in ("staging", "produccion") or not ajustes.almacen_en_nube:
            return None
        return cls(vigilante, almacen, ajustes.ENTORNO)

    async def revisar(self) -> None:
        if not self.vigilante.es_lider:
            self._olvidar()  # mira otro: al recuperar el candado se empieza de cero
            return
        ahora = self._monotono()
        if self._mirado_en is not None and ahora - self._mirado_en < INTERVALO_S:
            return
        self._mirado_en = ahora
        hora = self.reloj()
        fallo: str | None = None
        ultimo: datetime | None = None
        try:
            objetos = await self._almacen().listar_privado(self.prefijo)
            ultimo = ultimo_respaldo(objetos, self.prefijo, hora)
        except Exception as error:  # cualquiera: nunca se lee como «al día»
            # `ErrorAlmacen` ya trae el nombre del tipo; de otra excepción, sólo su tipo.
            fallo = str(error) if isinstance(error, ErrorAlmacen) else type(error).__name__
        # Se avisa fuera del `except`: dentro, un fallo del correo llevaría encadenado el de `boto3`.
        if fallo is not None:
            await self._no_se_pudo_mirar(fallo, ahora, hora)
            return
        self._sin_mirar_desde = None
        self._ciego = _Alarma()
        if ultimo is None or hora - ultimo > UMBRAL:
            await self._atrasado(ultimo, ahora)
        else:
            await self._al_dia(ultimo, ahora)

    async def _no_se_pudo_mirar(self, tipo: str, ahora: float, hora: datetime) -> None:
        log.warning("respaldos: no se pudo mirar la lista (%s)", tipo)
        if self._sin_mirar_desde is None:
            self._sin_mirar_desde = (ahora, hora)
        desde_s, desde = self._sin_mirar_desde
        if ahora - desde_s < UMBRAL.total_seconds():
            return
        evento = RespaldosSinMirar(
            f"no se pueden comprobar los respaldos ({self.entorno}, {tipo}) desde {_hora(desde)}"
        )
        if await self._alarmar(
            self._ciego,
            ahora,
            evento,
            f"Carta ({self.entorno}): no puedo comprobar los respaldos",
            f"Aviso automático de Carta: desde el {_hora(desde)}, Carta no puede mirar en R2 si "
            f"salen los respaldos de la base de {self.entorno}. No quiere decir que falten.\n\n"
            "Primer paso: comprueba en Cloudflare → R2 que haya un respaldo de la última hora y "
            "mira en el log del servicio api la línea «respaldos:».\n"
            f"Guía: {GUIA}.\n\n"
            "Este aviso se repite cada 24 horas mientras siga así.",
        ):
            self._se_supo_del_ciego = True

    async def _atrasado(self, ultimo: datetime | None, ahora: float) -> None:
        self._vuelta = None  # un cierre que no salió dejó de ser cierto; al volver se arma otro
        if ultimo is None:
            que = f"en R2 no hay ningún respaldo de la base de {self.entorno}"
        else:
            que = (
                f"el último respaldo de la base de {self.entorno} llegó a R2 el {_hora(ultimo)}, "
                f"hace más de {UMBRAL // timedelta(hours=1)} horas"
            )
        if await self._alarmar(
            self._atraso,
            ahora,
            RespaldoAtrasado(f"no hay respaldo reciente: {que}"),
            f"Carta ({self.entorno}): no salen respaldos de la base",
            f"Aviso automático de Carta: {que}. Lo que pase mientras no salga otro podría no "
            "poder recuperarse.\n\n"
            f"Primer paso: en el panel de la plataforma → environment {self.entorno} → servicio "
            "respaldo → Deployments → el último → View Logs.\n"
            f"Guía: {GUIA}.\n\n"
            "Este aviso se repite cada 24 horas mientras siga así y llega otro cuando vuelva a "
            "haber respaldos.",
        ):
            self._se_supo_del_atraso = True

    async def _alarmar(
        self,
        alarma: _Alarma,
        ahora: float,
        evento: Exception,
        asunto: str,
        texto: str,
    ) -> bool:
        """El evento (y el log) una vez cada 24 h; el correo, lo mismo desde que consta enviado.
        Dice si en esta vuelta el correo pudo llegar."""
        if alarma.evento_en is None or ahora - alarma.evento_en >= REPETIR_CADA_S:
            alarma.evento_en = ahora
            self._avisado = True
            log.error("respaldos: %s", evento, exc_info=evento)
        if alarma.correo_en is not None and ahora - alarma.correo_en < REPETIR_CADA_S:
            return False
        correo = alarma.pendiente
        # Otro texto es otro correo (con la misma clave Resend respondería 409), y la clave sólo
        # vale 24 h.
        if (
            correo is None
            or (correo.asunto, correo.texto) != (asunto, texto)
            or ahora - correo.creado_en >= REPETIR_CADA_S
        ):
            correo = alarma.pendiente = _Correo(asunto, texto, ahora, str(uuid4()))
        resultado = await self.vigilante.avisar_a_carta(correo.asunto, correo.texto, correo.clave)
        if resultado is EnvioACarta.ENVIADO:
            alarma.correo_en, alarma.pendiente = ahora, None
        return resultado in (EnvioACarta.ENVIADO, EnvioACarta.QUIZA)

    async def _al_dia(self, ultimo: datetime, ahora: float) -> None:
        # Una línea por hora: sin ella, «calla» no se distingue de «no está mirando».
        log.info("respaldos: al día (el último llegó el %s)", _hora(ultimo))
        self._atraso = _Alarma()
        if self._avisado:
            self._avisado = False
            log.warning("respaldos: ya hay un respaldo reciente (llegó el %s)", _hora(ultimo))
            if self._se_supo_del_atraso or self._se_supo_del_ciego:
                self._vuelta = self._cierre(ultimo, ahora)
        vuelta = self._vuelta
        if vuelta is None:
            return
        if ahora - vuelta.creado_en < REPETIR_CADA_S:
            resultado = await self.vigilante.avisar_a_carta(
                vuelta.asunto, vuelta.texto, vuelta.clave
            )
            if resultado not in (EnvioACarta.ENVIADO, EnvioACarta.SIN_CORREO):
                return
        self._vuelta = None
        self._se_supo_del_atraso = self._se_supo_del_ciego = False

    def _cierre(self, ultimo: datetime, ahora: float) -> _Correo:
        if self._se_supo_del_atraso:
            asunto = f"Carta ({self.entorno}): ya hay respaldo de la base"
            texto = (
                f"Aviso automático de Carta: en {self.entorno} ya hay un respaldo reciente de la "
                f"base (llegó a R2 el {_hora(ultimo)}).\n\n"
                f"Si no sabes qué lo detuvo, mira el log del servicio respaldo. Guía: {GUIA}."
            )
        else:  # nunca se supo que faltaran: no hay nada que buscar en el servicio respaldo
            asunto = f"Carta ({self.entorno}): ya puedo comprobar los respaldos"
            texto = (
                f"Aviso automático de Carta: ya puedo comprobar los respaldos de la base de "
                f"{self.entorno} y hay uno reciente (llegó a R2 el {_hora(ultimo)}).\n\n"
                f"Guía: {GUIA}."
            )
        return _Correo(asunto, texto, ahora, str(uuid4()))
