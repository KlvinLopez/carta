"""Una conexión con la base que no espera para siempre (T-4.94).

Una conexión puede morir sin que nadie avise: el equipo de la base se cae y otro ocupa su lugar, o algo
en medio (un cortafuegos, un repartidor) deja de reenviar. Ningún lado manda un cierre. asyncpg espera la
respuesta para siempre, `pool_pre_ping` también, y el worker se queda mudo hasta que alguien lo reinicia.
`TCP_USER_TIMEOUT` y los *keepalives* no bastan: si lo de en medio sigue contestando a TCP, para el
sistema operativo la conexión está sana. Lo que se midió, antes y después:
`docs/plan/perf/2026-12-26-conexiones-muertas.md`.

**Qué se considera muerto.** La base corta sola lo que tarda (`statement_timeout`), así que una base viva
contesta algo antes de `Plazos.sentencia_base_s`. Quien no contesta en `sentencia_s`, que es mayor, no es
lento: no está. Hay dos excepciones, porque ese ajuste no corta un `COMMIT` y en un lote (`executemany`)
cuenta cada fila por separado. No nos tocan: nada se deja para el momento de confirmar, que lo vigila
`tests/integration/test_plazos_de_las_migraciones.py`, y los lotes son de unas decenas de filas. Si alguna
tardara de más, sale como una muerte al confirmar: nadie dice «no se hizo».

Para lo que la base contesta al instante (`BEGIN`, `ROLLBACK` y la comprobación del pool) el plazo es
`instante_s`. Al vencer, `ConexionConPlazo` suelta la conexión con `terminate()`: SQLAlchemy la ve cerrada,
no la devuelve al pool y descarta las que nacieron antes que ella. El `command_timeout` de asyncpg no sirve
para esto: al vencer **abre otra conexión** para cancelar y espera sin plazo a que conteste, y lo que lanza
no le dice a SQLAlchemy que la conexión se perdió.

**Con la base parada no se amontonan.** Descubrir pronto que una conexión murió lleva a abrir otra, y con
la base parada eso es una conexión nueva por petición cada pocos segundos: PostgreSQL se las encuentra
todas al volver y tiene `max_connections` contadas. Tras un silencio, `Puerta` deja pasar a **una** a la
vez; las demás esperan lo que diga ésa y fallan con ella. Se entera de que la base calla cuando vence un
plazo: si todos los que esperan se fueran antes, las conexiones crecerían casi como sin ella. No se conoce
ningún camino del producto que lo haga.

**Lo que queda del lado de la base.** Quien muere con una transacción abierta deja sus candados puestos: la
base no se entera, y los demás de esa mesa reciben 503. `idle_in_transaction_session_timeout` se los
quita. Los *keepalives* de la base recogen, además, las que murieron sin transacción.

**No sirve para lo que espera a propósito** (`LISTEN`, un candado que se retiene, una migración): cada quien
tiene su conexión y su plazo. Quién usa la base y con qué plazo: 02_Arquitectura §10.4, que
`tests/unit/test_plazos_de_la_base.py` compara con el código.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from types import TracebackType
from typing import Any

import asyncpg

log = logging.getLogger("carta.bd")


@dataclass(frozen=True)
class Plazos:
    """En segundos. Sólo las pruebas usan otros."""

    conectar_s: float = 5.0
    # Menos que los 3 s de `/ready`, que así cambia una conexión muerta por otra sin dar 503.
    instante_s: float = 2.0
    # Más que los 6 s que una escritura del comensal puede esperar su mesa (`orden.con_plazo_de_candado`).
    sentencia_base_s: float = 10.0
    sentencia_s: float = 12.0
    transaccion_quieta_s: float = 10.0
    # Cuánto tarda la base en soltar una conexión de cuyo equipo no vuelve nada: `idle` + 3 × `cada`.
    keepalive_idle_s: int = 30
    keepalive_cada_s: int = 10

    def ajustes_del_servidor(self) -> dict[str, str]:
        """Los que la base aplica a cada conexión del pool. `SET LOCAL` los acorta donde hace falta."""
        ida = self.keepalive_idle_s + 3 * self.keepalive_cada_s
        return {
            "statement_timeout": f"{int(self.sentencia_base_s * 1000)}",
            "idle_in_transaction_session_timeout": f"{int(self.transaccion_quieta_s * 1000)}",
            "tcp_keepalives_idle": f"{self.keepalive_idle_s}",
            "tcp_keepalives_interval": f"{self.keepalive_cada_s}",
            "tcp_keepalives_count": "3",
            "tcp_user_timeout": f"{ida * 1000}",
        }


PLAZOS = Plazos()

# Las vueltas del bucle que se dan antes de dar por muerta una conexión. Si el worker estuvo atascado, el
# reloj vence en la misma vuelta en que llega la respuesta: sin esto, un atasco propio mataría conexiones
# sanas.
_VUELTAS_DE_GRACIA = 10
# Con `BEGIN` aquí, una base viva que se detiene unos segundos puede perder alguna petición que antes sólo
# tardaba (informe, sección 6). No se quita: la comprobación del pool también empieza con un `BEGIN`, y una
# conexión muerta tardaría `sentencia_s` en notarse, más que los 3 s de `/ready`.
_AL_INSTANTE = ("BEGIN", "ROLLBACK", ";")


class Puerta:
    """Quién puede abrir una conexión, y cuándo fue el último silencio de la base."""

    def __init__(self, plazos: Plazos = PLAZOS) -> None:
        self.plazos = plazos
        self._cerrada = False
        self._prueba: asyncio.Future[bool] | None = None
        self._silencio_en = float("-inf")

    def callo(self) -> None:
        self._cerrada = True
        self._silencio_en = asyncio.get_running_loop().time()

    def callo_despues_de(self, momento: float) -> bool:
        return self._silencio_en >= momento

    async def conectar(self, *args: Any, **kwargs: Any) -> ConexionConPlazo:
        """`asyncpg.connect` para el motor (`async_creator_fn`)."""
        while self._cerrada:
            if self._prueba is None:
                return await self._probar(*args, **kwargs)
            # `shield`: si quien espera se va, la prueba sigue para los demás.
            if not await asyncio.shield(self._prueba):
                raise _no_contesta()
        return await self._abrir(*args, **kwargs)

    async def _probar(self, *args: Any, **kwargs: Any) -> ConexionConPlazo:
        self._prueba = prueba = asyncio.get_running_loop().create_future()
        contesta = True  # también si quien prueba se va o la base rechaza: que pruebe el siguiente
        try:
            conexion = await self._abrir(*args, **kwargs)
            self._cerrada = False
            return conexion
        except _NoContesta:
            contesta = False
            raise
        except asyncpg.PostgresError:
            self._cerrada = False
            raise
        finally:
            self._prueba = None
            prueba.set_result(contesta)

    async def _abrir(self, *args: Any, **kwargs: Any) -> ConexionConPlazo:
        try:
            conexion: ConexionConPlazo = await asyncpg.connect(
                *args,
                timeout=self.plazos.conectar_s,
                connection_class=ConexionConPlazo,
                server_settings=self.plazos.ajustes_del_servidor(),
                **kwargs,
            )
        except TimeoutError:
            self.callo()
            raise _no_contesta() from None
        except OSError as error:  # rechazada, sin ruta, sin nombre: contesta, y dice que no
            raise asyncpg.ClientCannotConnectError("no se pudo conectar con la base") from error
        conexion.presentar(self)
        return conexion


class _NoContesta(asyncpg.ClientCannotConnectError):
    """Como excepción de PostgreSQL y no como `TimeoutError`: SQLAlchemy la traduce, y nadie la
    confunde con el plazo que envuelve a su propia consulta."""


def _no_contesta() -> _NoContesta:
    return _NoContesta("la base no contesta")


class ConexionConPlazo(asyncpg.Connection):
    """Lo que SQLAlchemy usa de una conexión de asyncpg, con plazo."""

    _puerta: Puerta
    _contesto_en: float
    _callar_de_mas: float
    # El viaje a la base que se está esperando. La alarma es una por conexión y no una por viaje: ponerla y
    # quitarla en cada uno era casi todo lo que costaban los plazos (02 §10.4).
    _viaje: _Guardia | None
    _alarma: asyncio.Handle | None
    _suena_en: float

    def presentar(self, puerta: Puerta) -> None:
        self._puerta = puerta
        self._viaje, self._alarma = None, None
        self._callar_de_mas = puerta.plazos.transaccion_quieta_s / 2
        self.contesto()
        self.add_termination_listener(ConexionConPlazo._se_cerro)

    def _se_cerro(self) -> None:
        """Si la cerró la base por callar con una transacción abierta, se dice aquí: quien la tenía sólo
        recibe «connection is closed», y eso no lleva a nadie a la causa."""
        if self._alarma is not None:
            self._alarma.cancel()
            self._alarma = None
        callada = self._loop.time() - self._contesto_en
        protocolo = self._protocol  # `None` si la soltó el worker
        # La base empezó a contar un poco antes de que su respuesta llegara aquí: basta la mitad.
        if (
            protocolo is not None
            and protocolo.is_in_transaction()
            and callada > self._callar_de_mas
        ):
            log.warning(
                "la base cortó una transacción que llevaba %.1f s sin pedirle nada (admite %.1f s)",
                callada,
                self._puerta.plazos.transaccion_quieta_s,
            )

    def contesto(self) -> None:
        self._contesto_en = self._loop.time()

    def en(self, plazo: float) -> _Guardia:
        return _Guardia(self, plazo)

    def sale(self, viaje: _Guardia) -> None:
        """Corre en cada viaje a la base: aquí cada microsegundo se multiplica."""
        ahora = self._loop.time()
        callada = ahora - self._contesto_en
        if callada > self._callar_de_mas and not self.is_closed() and self.is_in_transaction():
            # Con esto se decide si el plazo se queda corto antes de que corte nada (02 §10.4).
            log.warning("una transacción pasó %.1f s sin pedirle nada a la base", callada)
        self._viaje, viaje.vence_en = viaje, ahora + viaje.plazo
        # Si ya hay una que suena antes, al sonar se pone para cuando toque.
        if self._alarma is None or self._suena_en > viaje.vence_en:
            self._poner_alarma(viaje.vence_en)

    def _poner_alarma(self, cuando: float) -> None:
        if self._alarma is not None:
            self._alarma.cancel()
        self._suena_en, self._alarma = cuando, self._loop.call_at(cuando, self._sono)

    def _sono(self) -> None:
        viaje, self._alarma = self._viaje, None
        if viaje is None:
            return  # nadie espera: el siguiente viaje la vuelve a poner
        if self._loop.time() < viaje.vence_en:
            self._poner_alarma(viaje.vence_en)
        elif viaje.vueltas:
            viaje.vueltas -= 1
            self._alarma = self._loop.call_soon(self._sono)
        else:
            self.dar_por_muerta(viaje.plazo)

    def dar_por_muerta(self, plazo: float) -> None:
        self._puerta.callo()
        log.warning("la base no contestó en %.1f s: se suelta la conexión", plazo)
        self.terminate()

    async def execute(self, query: str, *args: Any, timeout: float | None = None) -> str:
        plazos = self._puerta.plazos
        al_instante = query.startswith(_AL_INSTANTE)
        with self.en(plazos.instante_s if al_instante else plazos.sentencia_s):
            return await super().execute(query, *args, timeout=timeout)

    async def fetchrow(self, query: str, *args: Any, **kwargs: Any) -> Any:
        """SQLAlchemy sólo lo usa para comprobar la conexión al sacarla del pool."""
        with self.en(self._puerta.plazos.instante_s):
            return await super().fetchrow(query, *args, **kwargs)

    async def executemany(self, command: str, args: Any, **kwargs: Any) -> None:
        with self.en(self._puerta.plazos.sentencia_s):
            await super().executemany(command, args, **kwargs)

    async def prepare(self, query: str, **kwargs: Any) -> Any:
        with self.en(self._puerta.plazos.sentencia_s):
            return _SentenciaConPlazo(self, await super().prepare(query, **kwargs))

    async def set_type_codec(self, *args: Any, **kwargs: Any) -> None:
        with self.en(self._puerta.plazos.instante_s):
            await super().set_type_codec(*args, **kwargs)

    async def reload_schema_state(self) -> None:
        with self.en(self._puerta.plazos.instante_s):
            await super().reload_schema_state()

    async def close(self, *, timeout: float | None = None) -> None:
        """Despedirse de una conexión muerta son 2 s de espera, y tras un silencio el pool las cierra
        todas, una por petición. Con el pool lleno, SQLAlchemy cierra la que sobra sin ningún plazo."""
        if self._puerta.callo_despues_de(self._contesto_en):
            self.terminate()
        else:
            with self.en(self._puerta.plazos.instante_s):
                await super().close(timeout=timeout)


class _SentenciaConPlazo:
    """Una sentencia preparada. Sólo lo que SQLAlchemy usa: lo que falte se pide aquí, con plazo."""

    __slots__ = ("_conexion", "_sentencia")

    def __init__(self, conexion: ConexionConPlazo, sentencia: Any) -> None:
        self._conexion = conexion
        self._sentencia = sentencia

    def get_attributes(self) -> Any:
        return self._sentencia.get_attributes()

    def get_statusmsg(self) -> str:
        return str(self._sentencia.get_statusmsg())

    async def fetch(self, *args: Any) -> Sequence[Any]:
        with self._conexion.en(self._conexion._puerta.plazos.sentencia_s):
            filas: Sequence[Any] = await self._sentencia.fetch(*args)
            return filas


class _Guardia:
    """Un viaje a la base: mientras dura lo de dentro, tiene una hora de vencer. Sirve una vez."""

    __slots__ = ("_antes", "_conexion", "plazo", "vence_en", "vueltas")
    vence_en: float

    def __init__(self, conexion: ConexionConPlazo, plazo: float) -> None:
        self._conexion = conexion
        self.plazo = plazo
        self.vueltas = _VUELTAS_DE_GRACIA

    def __enter__(self) -> None:
        # Otro, si alguien usa la conexión mientras espera: asyncpg se lo niega, y el primero sigue.
        self._antes = self._conexion._viaje
        self._conexion.sale(self)

    def __exit__(
        self,
        tipo: type[BaseException] | None,
        error: BaseException | None,
        traza: TracebackType | None,
    ) -> None:
        self._conexion._viaje = self._antes
        # Un error de la base también es una respuesta; irse a la mitad, no.
        if (tipo is None or issubclass(tipo, asyncpg.PostgresError)) and not (
            self._conexion.is_closed()
        ):
            self._conexion.contesto()
