"""T-3.20: el canal de avisos entre **dos workers reales** de uvicorn (ADR-018, US-40).

Sólo lo que cruza procesos: una escritura atendida por un worker llega como `cambio` con el
`ETag` nuevo a una línea abierta en el otro; el `GET /p/sesion` posterior en cualquiera de los
dos devuelve ese `ETag`; tras dos cambios seguidos, el `hola` de una línea nueva trae la versión
del segundo; y si se mata un worker entero (`SIGKILL`), sus líneas se reabren en el que queda
(o en el que uvicorn levanta en su lugar) con el `hola` al día.

Levanta `uvicorn app.main:app --workers 2` sobre la base de pruebas con `ENTORNO=pruebas` (que
añade `X-Carta-Worker: <pid>` a cada respuesta: así se sabe qué proceso atendió qué). Los
datos están **confirmados** y se borran al final (`tests/avisos_pruebas.py`). Corre en la CI
(job `calidad`) con un `timeout` propio por prueba; si pasa de 60 s se separa en un job aparte,
nunca se salta.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field

import httpx
import pytest

from app.core.seguridad import COOKIE_INVITADO
from tests.avisos_pruebas import MesaConfirmada

PLAZO = 10.0


def _puerto_libre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@dataclass
class Servidor:
    base: str
    proceso: subprocess.Popen[bytes]


@pytest.fixture(scope="module")
def servidor(esquema_migrado: str) -> Iterator[Servidor]:
    puerto = _puerto_libre()
    entorno = {
        **os.environ,
        "DATABASE_URL": esquema_migrado,
        "ENTORNO": "pruebas",
        "FRONTEND_DIST": "/nonexistente",
        "LINEA_LATIDO_S": "25",
        "LINEA_VIDA_S": "600",
    }
    proceso = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(puerto),
            "--workers",
            "2",
            "--timeout-graceful-shutdown",
            "3",
            "--no-access-log",
        ],
        env=entorno,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    base = f"http://127.0.0.1:{puerto}"
    try:
        limite = time.monotonic() + 30
        vistos: set[str] = set()
        # Listo cuando los dos workers contestan `/ready` con la escucha al día.
        while len(vistos) < 2:
            assert proceso.poll() is None, "uvicorn murió al arrancar"
            assert time.monotonic() < limite, "uvicorn no arrancó en 30 s"
            with contextlib.suppress(httpx.HTTPError):
                r = httpx.get(f"{base}/ready", timeout=2)
                if r.status_code == 200 and r.json().get("escucha") == "ok":
                    vistos.add(r.headers["x-carta-worker"])
            time.sleep(0.1)
        yield Servidor(base, proceso)
    finally:
        proceso.send_signal(signal.SIGTERM)
        try:
            proceso.wait(15)
        except subprocess.TimeoutExpired:
            proceso.kill()
            proceso.wait(5)


@pytest.fixture
async def mesa(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
    datos = await MesaConfirmada.crear()
    try:
        yield datos
    finally:
        await datos.borrar()


def _cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"{COOKIE_INVITADO}={token}"}


async def _nuevo() -> httpx.AsyncClient:
    """Un cliente sin conexiones reutilizadas: cada petición abre la suya (y el sistema la
    reparte entre los dos workers)."""
    return httpx.AsyncClient(limits=httpx.Limits(max_keepalive_connections=0), timeout=PLAZO)


async def _entrar(base: str, codigo: str) -> str:
    async with await _nuevo() as c:
        r = await c.post(f"{base}/api/v1/p/sesion/entrar", json={"codigo_mesa": codigo})
        assert r.status_code == 200, r.text
        return str(r.cookies[COOKIE_INVITADO])


async def _alias(base: str, token: str, alias: str) -> str:
    """Cambia el alias; regresa el pid del worker que lo atendió."""
    async with await _nuevo() as c:
        r = await c.patch(f"{base}/api/v1/p/miembro", json={"alias": alias}, headers=_cookie(token))
        assert r.status_code == 200, r.text
        return r.headers["x-carta-worker"]


async def _estado(base: str, token: str) -> tuple[str, str]:
    """(`ETag`, pid) de `GET /p/sesion`."""
    async with await _nuevo() as c:
        r = await c.get(f"{base}/api/v1/p/sesion", headers=_cookie(token))
        assert r.status_code == 200, r.text
        return r.headers["etag"], r.headers["x-carta-worker"]


@dataclass
class Linea:
    worker: str
    mensajes: asyncio.Queue[tuple[str, dict[str, object]]]
    tarea: asyncio.Task[None]
    cliente: httpx.AsyncClient
    terminada: asyncio.Event = field(default_factory=asyncio.Event)

    async def siguiente(self, plazo: float = PLAZO) -> tuple[str, dict[str, object]]:
        return await asyncio.wait_for(self.mensajes.get(), plazo)

    async def cerrar(self) -> None:
        self.tarea.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await self.tarea
        await self.cliente.aclose()


async def _abrir(base: str, token: str) -> Linea:
    cliente = await _nuevo()
    mensajes: asyncio.Queue[tuple[str, dict[str, object]]] = asyncio.Queue()
    abierta: asyncio.Future[str] = asyncio.get_running_loop().create_future()
    terminada = asyncio.Event()

    async def leer() -> None:
        try:
            async with cliente.stream(
                "GET", f"{base}/api/v1/p/sesion/eventos", headers=_cookie(token)
            ) as r:
                if not abierta.done():
                    abierta.set_result(f"{r.status_code}:{r.headers.get('x-carta-worker')}")
                evento = ""
                async for renglon in r.aiter_lines():
                    if renglon.startswith("event: "):
                        evento = renglon[7:]
                    elif renglon.startswith("data: "):
                        mensajes.put_nowait((evento, json.loads(renglon[6:])))
        except httpx.HTTPError as error:
            if not abierta.done():
                abierta.set_exception(error)
        finally:
            terminada.set()

    tarea = asyncio.create_task(leer())
    estado, worker = (await asyncio.wait_for(abierta, PLAZO)).split(":")
    assert estado == "200", estado
    linea = Linea(worker, mensajes, tarea, cliente, terminada)
    return linea


async def _lineas_en_los_dos(base: str, token: str) -> dict[str, Linea]:
    """Abre líneas hasta tener una en cada worker (el sistema reparte las conexiones)."""
    por_worker: dict[str, Linea] = {}
    sobrantes: list[Linea] = []
    for _ in range(40):
        linea = await _abrir(base, token)
        if linea.worker in por_worker:
            sobrantes.append(linea)
        else:
            por_worker[linea.worker] = linea
        # 3 líneas por comensal como máximo: la cuarta cerraría la más antigua.
        for vieja in sobrantes:
            await vieja.cerrar()
        sobrantes.clear()
        if len(por_worker) == 2:
            return por_worker
    raise AssertionError("las conexiones nunca cayeron en el segundo worker")


async def _escribir_en(base: str, token: str, worker: str, prefijo: str) -> int:
    """Escribe hasta que lo atienda `worker`; regresa cuántas escrituras hizo."""
    for i in range(40):
        if await _alias(base, token, f"{prefijo} {i}") == worker:
            return i + 1
    raise AssertionError(f"ninguna escritura cayó en el worker {worker}")


async def _hasta(linea: Linea, etag: str) -> None:
    """Lee `cambio` hasta el que trae `etag`."""
    limite = time.monotonic() + PLAZO
    while True:
        assert time.monotonic() < limite, f"no llegó el cambio con {etag}"
        evento, datos = await linea.siguiente()
        if evento == "cambio" and datos["etag"] == etag:
            return


@pytest.mark.ac("AC-40.1")
@pytest.mark.ac("AC-40.2")
@pytest.mark.timeout(60)
async def test_una_escritura_en_un_worker_llega_a_la_linea_del_otro(
    servidor: Servidor, mesa: MesaConfirmada
) -> None:
    base = servidor.base
    escucha = await _entrar(base, mesa.codigo)
    escribe = await _entrar(base, mesa.codigo)
    lineas = await _lineas_en_los_dos(base, escucha)
    try:
        for linea in lineas.values():
            assert (await linea.siguiente())[0] == "hola"
        a, b = list(lineas)
        # La escritura la atiende B; la línea abierta en A recibe el cambio.
        await _escribir_en(base, escribe, b, "Beto")
        etags: dict[str, str] = {}
        workers: set[str] = set()
        for _ in range(20):  # el GET posterior, en cualquiera de los dos
            etag, worker = await _estado(base, escucha)
            etags[worker] = etag
            workers.add(worker)
            if len(workers) == 2:
                break
        assert len(set(etags.values())) == 1, etags
        nuevo = next(iter(etags.values()))
        await _hasta(lineas[a], nuevo)
        await _hasta(lineas[b], nuevo)
    finally:
        for linea in lineas.values():
            await linea.cerrar()


@pytest.mark.ac("AC-40.2")
@pytest.mark.timeout(60)
async def test_tras_dos_cambios_seguidos_el_hola_trae_el_segundo(
    servidor: Servidor, mesa: MesaConfirmada
) -> None:
    base = servidor.base
    ana = await _entrar(base, mesa.codigo)
    await _alias(base, ana, "Primero")
    await _alias(base, ana, "Segundo")
    vistos: set[str] = set()
    for _ in range(20):  # una línea nueva en cada worker
        linea = await _abrir(base, ana)
        try:
            evento, datos = await linea.siguiente()
            assert evento == "hola"
            etag, _ = await _estado(base, ana)
            assert datos["etag"] == etag
            vistos.add(linea.worker)
        finally:
            await linea.cerrar()
        if len(vistos) == 2:
            break
    assert len(vistos) == 2


@pytest.mark.ac("AC-40.1")
@pytest.mark.timeout(90)
async def test_matar_un_worker_sus_lineas_se_reabren_con_el_hola_al_dia(
    servidor: Servidor, mesa: MesaConfirmada
) -> None:
    base = servidor.base
    ana = await _entrar(base, mesa.codigo)
    lineas = await _lineas_en_los_dos(base, ana)
    victima, superviviente = list(lineas)
    try:
        for linea in lineas.values():
            await linea.siguiente()
        os.kill(int(victima), signal.SIGKILL)
        await asyncio.wait_for(lineas[victima].terminada.wait(), PLAZO)
        # Una escritura mientras tanto (la atiende el que queda: el otro está muerto).
        await _alias(base, ana, "Tras la caída")
        etag, _ = await _estado(base, ana)
        await _hasta(lineas[superviviente], etag)
        # La línea del muerto se reabre (en el que queda o en el que uvicorn levanta).
        limite = time.monotonic() + 30
        while True:
            assert time.monotonic() < limite, "la línea no se pudo reabrir"
            try:
                nueva = await _abrir(base, ana)
                break
            except (AssertionError, httpx.HTTPError, TimeoutError):
                await asyncio.sleep(0.2)
        try:
            evento, datos = await nueva.siguiente()
            assert evento == "hola" and datos["etag"] == etag
            assert nueva.worker != victima
        finally:
            await nueva.cerrar()
    finally:
        for linea in lineas.values():
            await linea.cerrar()
