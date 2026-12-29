"""Un cable entre la aplicación y PostgreSQL que se rompe sin que nadie se entere (T-4.94).

`pg_terminate_backend` y `conexion.terminate()` no sirven para probar esto: los dos **avisan** al otro
lado (FIN o RST), y lo que deja mudo a un worker es una conexión de la que nadie dice nada. `Cable`
escucha en un puerto propio, reenvía a la base y puede:

- `matar()`: las conexiones de ahora dejan de llevar nada, para siempre y sin cerrarse del lado de la
  aplicación. Las que se abran después funcionan. Con `la_base_se_entera=False` la base tampoco lo sabe:
  se queda con la transacción abierta y sus candados.
- `callar()` y `volver()`: la base parada. Se acepta la conexión y nadie contesta, tampoco a las nuevas.
- `matar_al_ver(b"COMMIT;")`: la conexión muere en ese momento; `llega=True` si la base sí lo recibió.

Quien mata comprueba que mató: `Cable.muertos` son las conexiones muertas que la aplicación todavía
cree abiertas.

Lo usan también las medidas de `docs/plan/perf/2026-12-26-conexiones-muertas/` contra el código de antes:
aquí no se importa nada de `app/`. El motor con plazos cortos está en `tests/motor_pruebas.py`.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

from sqlalchemy.engine import make_url


@dataclass(eq=False)
class Tubo:
    de_la_app: asyncio.StreamWriter
    a_la_base: asyncio.StreamWriter
    puerto_de_la_app: int
    muerto: bool = False
    app_abierta: bool = True
    base_abierta: bool = True
    retenido: list[tuple[asyncio.StreamWriter, bytes]] = field(default_factory=list)


class Cable:
    def __init__(self, url: str) -> None:
        self._url = make_url(url)
        self.tubos: list[Tubo] = []
        self.callado = False
        self._al_ver: tuple[bytes, bool] | None = None
        self._veces = 0
        self.vistos = 0
        self._tareas: set[asyncio.Task[None]] = set()
        self._servidor: asyncio.Server | None = None

    async def abrir(self) -> None:
        self._servidor = await asyncio.start_server(self._atender, "127.0.0.1", 0)

    @property
    def puerto(self) -> int:
        assert self._servidor is not None
        return int(self._servidor.sockets[0].getsockname()[1])

    @property
    def url(self) -> str:
        return self._url.set(host="127.0.0.1", port=self.puerto).render_as_string(
            hide_password=False
        )

    # -- romperlo -------------------------------------------------------------

    def matar(self, *, la_base_se_entera: bool = True, puerto_de_la_app: int | None = None) -> int:
        """Mata las conexiones de ahora (o sólo ésa) y dice cuántas."""
        vivos = [t for t in self.tubos if t.app_abierta and not t.muerto]
        if puerto_de_la_app is not None:
            vivos = [t for t in vivos if t.puerto_de_la_app == puerto_de_la_app]
        for tubo in vivos:
            self._matar(tubo, la_base_se_entera)
        return len(vivos)

    @staticmethod
    def _matar(tubo: Tubo, la_base_se_entera: bool) -> None:
        tubo.muerto = True
        if la_base_se_entera:
            tubo.a_la_base.close()

    def matar_al_ver(self, texto: bytes, *, llega: bool, veces: int = 1) -> None:
        """Las próximas `veces` conexiones por las que pase `texto` mueren ahí. `llega`: la base lo recibe
        (y hace lo que pide), y lo que se pierde es la respuesta. `vistos` cuenta las que murieron así."""
        self._al_ver, self._veces = (texto, llega), veces

    def callar(self) -> None:
        self.callado = True

    def volver(self) -> None:
        self.callado = False
        for tubo in self.tubos:
            for hacia, trozo in tubo.retenido:
                if not hacia.is_closing():
                    hacia.write(trozo)
            tubo.retenido.clear()

    # -- mirarlo --------------------------------------------------------------

    @property
    def muertos(self) -> int:
        """Muertas que la aplicación todavía cree abiertas."""
        return sum(t.muerto and t.app_abierta for t in self.tubos)

    @property
    def abiertas(self) -> int:
        """Las que la aplicación no ha soltado."""
        return sum(t.app_abierta for t in self.tubos)

    # -- por dentro -----------------------------------------------------------

    async def _atender(self, leer: asyncio.StreamReader, escribir: asyncio.StreamWriter) -> None:
        de_la_base, a_la_base = await asyncio.open_connection(
            self._url.host or "localhost", self._url.port or 5432
        )
        tubo = Tubo(escribir, a_la_base, int(escribir.get_extra_info("peername")[1]))
        self.tubos.append(tubo)
        for corrutina in (
            self._bombear(tubo, leer, a_la_base, de_la_app=True),
            self._bombear(tubo, de_la_base, escribir, de_la_app=False),
        ):
            tarea = asyncio.create_task(corrutina)
            self._tareas.add(tarea)
            tarea.add_done_callback(self._tareas.discard)

    async def _bombear(
        self,
        tubo: Tubo,
        leer: asyncio.StreamReader,
        hacia: asyncio.StreamWriter,
        *,
        de_la_app: bool,
    ) -> None:
        with contextlib.suppress(ConnectionError):
            while trozo := await leer.read(65536):
                self._pasar(tubo, hacia, trozo, de_la_app)
        if de_la_app:
            tubo.app_abierta = False
            # Muerta sin que la base se entere: que la aplicación cierre no le llega.
            if not tubo.muerto and not self.callado:
                tubo.a_la_base.close()
        else:
            tubo.base_abierta = False
            if not tubo.muerto:
                tubo.de_la_app.close()

    def _pasar(
        self, tubo: Tubo, hacia: asyncio.StreamWriter, trozo: bytes, de_la_app: bool
    ) -> None:
        if tubo.muerto:
            return
        if de_la_app and self._al_ver is not None and self._al_ver[0] in trozo:
            _, llega = self._al_ver
            self.vistos += 1
            self._veces -= 1
            if self._veces <= 0:
                self._al_ver = None
            if llega:
                hacia.write(trozo)
            self._matar(tubo, la_base_se_entera=False)
            return
        if self.callado:
            tubo.retenido.append((hacia, trozo))
        elif not hacia.is_closing():
            hacia.write(trozo)

    async def cerrar(self) -> None:
        if self._servidor is not None:
            self._servidor.close()
        for tubo in self.tubos:
            tubo.de_la_app.close()
            tubo.a_la_base.close()
        for tarea in list(self._tareas):
            tarea.cancel()
        await asyncio.gather(*self._tareas, return_exceptions=True)


@asynccontextmanager
async def cable_a(url: str) -> AsyncIterator[Cable]:
    cable = Cable(url)
    await cable.abrir()
    try:
        yield cable
    finally:
        await cable.cerrar()
