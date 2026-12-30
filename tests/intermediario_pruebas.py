"""Un intermediario TCP que olvida conexiones sin avisar, como la red de Railway con las salientes
(T-4.138): pasado el silencio deja de pasar bytes en los dos sentidos y **no** manda FIN ni RST, así
que quien guardó la conexión la cree viva hasta que su lectura vence.

Olvida la conexión que llevaba más de `silencio` segundos callada **desde lo último que contestó el servidor**,
medidos con `reloj`: el de verdad o el de la prueba, que así no espera minutos. Lo que tarda una petición a medias
no cuenta: `botocore` espera hasta 1 s el «100 Continue» antes de mandar el cuerpo, y con el servidor lento la CI
daba por olvidada una conexión recién abierta. `usos_de_olvidadas` cuenta las conexiones muertas por las
que el cliente volvió a escribir: es lo que no debe pasar. No ve las sondas TCP (`SO_KEEPALIVE`), que no
salen del kernel: sirve para el reuso de HTTP.

`s3_que_guarda_conexiones()` es el moto de las demás pruebas servido como lo hace R2. No vale
`ThreadedMotoServer`: `werkzeug` manda `Connection: close` en toda respuesta, así que el cliente
nunca guarda una conexión que se pueda olvidar; y quitarle esa cabecera no basta, porque tras
contestar se traga lo que llegue en los 10 ms siguientes.
"""

from __future__ import annotations

import contextlib
import select
import socket
import threading
import time
from collections.abc import Callable, Iterator

import boto3
import uvicorn
from moto.moto_server.werkzeug_app import DomainDispatcherApplication, create_backend_app


@contextlib.contextmanager
def s3_que_guarda_conexiones(*buckets: str) -> Iterator[tuple[str, int]]:
    """Moto servido por `uvicorn`, con *keep-alive* y esos buckets ya creados; da `(host, puerto)`."""
    servidor = uvicorn.Server(
        uvicorn.Config(
            DomainDispatcherApplication(create_backend_app),
            interface="wsgi",
            host="127.0.0.1",
            port=0,
            timeout_keep_alive=3600,  # quien olvida es el intermediario, no el S3
            log_config=None,
            lifespan="off",
        )
    )
    escucha = socket.create_server(("127.0.0.1", 0))
    hilo = threading.Thread(target=servidor.run, kwargs={"sockets": [escucha]}, daemon=True)
    hilo.start()
    host, puerto = escucha.getsockname()[:2]
    admin = boto3.client(
        "s3",
        endpoint_url=f"http://{host}:{puerto}",
        aws_access_key_id="prueba",
        aws_secret_access_key="prueba",
        region_name="us-east-1",
    )
    try:
        for bucket in buckets:
            admin.create_bucket(Bucket=bucket)
        admin.close()
        yield host, puerto
    finally:
        servidor.should_exit = True
        servidor.force_exit = True
        hilo.join(timeout=5)
        escucha.close()


class _Par:
    def __init__(self, cliente: socket.socket, servidor: socket.socket) -> None:
        self.cliente = cliente
        self.servidor = servidor
        self.callada_desde: float | None = (
            None  # `None`: hay una petición a medias, o ninguna todavía
        )
        self.olvidada = False
        self.usada_ya_olvidada = False
        self.del_cliente = 0  # bytes que ya pasaron hacia el servidor
        self.paso = threading.Event()  # sin él, lo que contesta el servidor espera
        self.paso.set()


class Intermediario:
    """Delante de `destino` (`host`, `puerto`). `url` es por donde se le habla."""

    def __init__(
        self,
        destino: tuple[str, int],
        silencio: float | None = None,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.destino = destino
        self.silencio = silencio
        self.reloj = reloj
        self._candado = threading.Lock()
        self._pares: list[_Par] = []
        self._parar = threading.Event()
        self._hilos: list[threading.Thread] = []
        self._escucha = socket.create_server(("127.0.0.1", 0))
        self._escucha.settimeout(0.05)

    @property
    def url(self) -> str:
        host, puerto = self._escucha.getsockname()[:2]
        return f"http://{host}:{puerto}"

    @property
    def conexiones(self) -> int:
        """Cuántas abrió el cliente desde el principio."""
        with self._candado:
            return len(self._pares)

    @property
    def usos_de_olvidadas(self) -> int:
        with self._candado:
            return sum(par.usada_ya_olvidada for par in self._pares)

    @property
    def recibidos(self) -> int:
        """Bytes del cliente que llegaron al servidor, por todas las conexiones."""
        with self._candado:
            return sum(par.del_cliente for par in self._pares)

    def retener(self) -> None:
        """Las respuestas de las conexiones abiertas ahora esperan a `soltar()`."""
        with self._candado:
            for par in self._pares:
                par.paso.clear()

    def soltar(self) -> None:
        with self._candado:
            for par in self._pares:
                par.paso.set()

    def __enter__(self) -> Intermediario:
        self._lanzar(self._aceptar)
        return self

    def __exit__(self, *_: object) -> None:
        self._parar.set()
        self.soltar()
        for hilo in list(self._hilos):
            hilo.join(timeout=5)
        self._escucha.close()

    def _lanzar(self, funcion: object, *argumentos: object) -> None:
        hilo = threading.Thread(target=funcion, args=argumentos, daemon=True)  # type: ignore[arg-type]
        self._hilos.append(hilo)
        hilo.start()

    def _aceptar(self) -> None:
        while not self._parar.is_set():
            try:
                cliente, _ = self._escucha.accept()
            except TimeoutError:
                continue
            cliente.settimeout(None)
            try:
                servidor = socket.create_connection(self.destino, timeout=5)
            except OSError:
                cliente.close()
                continue
            par = _Par(cliente, servidor)
            with self._candado:
                self._pares.append(par)
            self._lanzar(self._pasar, par)

    def _paso_el_silencio(self, par: _Par, ahora: float) -> bool:
        if self.silencio is None or par.callada_desde is None:
            return False
        return ahora - par.callada_desde > self.silencio

    def _pasar(self, par: _Par) -> None:
        try:
            while not self._parar.is_set():
                listos, _, _ = select.select([par.cliente, par.servidor], [], [], 0.05)
                for origen in listos:
                    datos = origen.recv(65536)
                    if not datos:
                        return
                    ahora = self.reloj()
                    with self._candado:
                        if origen is par.cliente and self._paso_el_silencio(par, ahora):
                            par.olvidada = True
                        if par.olvidada:
                            if origen is par.cliente:
                                par.usada_ya_olvidada = True
                            continue  # se pierde en el camino, sin avisar a nadie
                        par.callada_desde = ahora if origen is par.servidor else None
                    if origen is par.servidor:
                        par.paso.wait()
                        par.cliente.sendall(datos)
                    else:
                        par.servidor.sendall(datos)
                        with self._candado:
                            par.del_cliente += len(datos)
        except OSError:
            return
        finally:
            for lado in (par.cliente, par.servidor):
                with contextlib.suppress(OSError):
                    lado.close()
