"""T-3.20: el canal de avisos entre **dos workers reales** de uvicorn (ADR-018, US-40).

Sólo lo que cruza procesos: una escritura atendida por un worker llega como `cambio` con el
`ETag` nuevo a una línea abierta en el otro; el `GET /p/sesion` posterior en cualquiera de los
dos devuelve ese `ETag`; tras dos cambios seguidos, el `hola` de una línea nueva trae la versión
del segundo; y si se mata un worker entero (`SIGKILL`), sus líneas se reabren en el que queda
(o en el que uvicorn levanta en su lugar) con el `hola` al día.

Levanta **dos procesos** `uvicorn app.main:app` de un worker cada uno, en dos puertos, sobre la
base de pruebas con `ENTORNO=pruebas` (que añade `X-Carta-Worker: <pid>` a cada respuesta).
Cada uno es un worker de verdad con su propia escucha, igual que los dos de `--workers 2`; la
diferencia es que la prueba decide a cuál va cada petición. Con `--workers 2` el sistema
reparte las conexiones sin garantía: en la CI llegaban todas al mismo worker y los reintentos
acababan en el 429 del límite por comensal (revisión de T-3.20). Matar un worker es matar su
proceso; sus líneas se reabren en el otro. Los datos están **confirmados** y se borran al final
(`tests/avisos_pruebas.py`). Corre en la CI (job `calidad`) con un `timeout` propio por prueba;
si pasa de 60 s se separa en un job aparte, nunca se salta.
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
from tests.llave_pruebas import llave_confirmada
from tests.sitios_pruebas import SITIO_CARTA, VARIABLES_DE_LOS_SITIOS

PLAZO = 10.0


def _puertos_libres(cuantos: int) -> list[int]:
    """Puertos libres y **distintos**: se apartan todos antes de soltar ninguno. Pedidos de uno en
    uno, el sistema puede repetir el que se acaba de soltar, porque uvicorn tarda en tomarlo: el
    segundo worker moría y las dos direcciones contestaban desde el primero (CI, 23-dic-2026)."""
    apartados = [socket.socket() for _ in range(cuantos)]
    try:
        for s in apartados:
            s.bind(("127.0.0.1", 0))
        return [int(s.getsockname()[1]) for s in apartados]
    finally:
        for s in apartados:
            s.close()


@dataclass
class Worker:
    base: str
    proceso: subprocess.Popen[bytes]
    pid: str = ""


def _arrancar(url_bd: str, puerto: int) -> Worker:
    entorno = {
        **os.environ,
        **VARIABLES_DE_LOS_SITIOS,
        "DATABASE_URL": url_bd,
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
            "--timeout-graceful-shutdown",
            "3",
            "--no-access-log",
        ],
        env=entorno,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return Worker(f"http://127.0.0.1:{puerto}", proceso)


def _esperar_listo(worker: Worker) -> None:
    """Listo cuando `/ready` responde con la escucha al día."""
    limite = time.monotonic() + 30
    while True:
        assert worker.proceso.poll() is None, "uvicorn murió al arrancar"
        assert time.monotonic() < limite, "uvicorn no arrancó en 30 s"
        with contextlib.suppress(httpx.HTTPError):
            r = httpx.get(f"{worker.base}/ready", timeout=2)
            if r.status_code == 200 and r.json().get("escucha") == "ok":
                worker.pid = r.headers["x-carta-worker"]
                return
        time.sleep(0.1)


def _parar(worker: Worker) -> None:
    if worker.proceso.poll() is None:
        worker.proceso.send_signal(signal.SIGTERM)
        try:
            worker.proceso.wait(15)
        except subprocess.TimeoutExpired:
            worker.proceso.kill()
            worker.proceso.wait(5)


@pytest.fixture
def workers(esquema_migrado: str) -> Iterator[tuple[Worker, Worker]]:
    """Dos workers nuevos por prueba (una prueba mata uno)."""
    a, b = (_arrancar(esquema_migrado, puerto) for puerto in _puertos_libres(2))
    try:
        _esperar_listo(a)
        _esperar_listo(b)
        # Cada dirección la contesta su propio proceso, no otro que ya tenía el puerto.
        assert (a.pid, b.pid) == (str(a.proceso.pid), str(b.proceso.pid))
        yield a, b
    finally:
        _parar(a)
        _parar(b)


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
    return httpx.AsyncClient(
        headers={"Host": SITIO_CARTA},  # la conexión va a 127.0.0.1; la dirección, aquí (T-4.39)
        limits=httpx.Limits(max_keepalive_connections=0),
        timeout=PLAZO,
    )


async def _entrar(base: str, codigo: str) -> str:
    """Unirse con la llave de pruebas de la mesa (T-4.22, `tests/llave_pruebas.py`)."""
    llave = await llave_confirmada(codigo)
    async with await _nuevo() as c:
        r = await c.post(
            f"{base}/api/v1/p/sesion/entrar", json={"codigo_mesa": codigo, "llave": llave}
        )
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
    workers: tuple[Worker, Worker], mesa: MesaConfirmada
) -> None:
    a, b = workers
    escucha = await _entrar(a.base, mesa.codigo)
    escribe = await _entrar(b.base, mesa.codigo)
    en_a = await _abrir(a.base, escucha)
    en_b = await _abrir(b.base, escucha)
    try:
        assert (en_a.worker, en_b.worker) == (a.pid, b.pid)
        for linea in (en_a, en_b):
            assert (await linea.siguiente())[0] == "hola"
        # La escritura la atiende B; la línea abierta en A recibe el cambio.
        assert await _alias(b.base, escribe, "Beto") == b.pid
        await _hasta(en_a, (await _estado(a.base, escucha))[0])
        # El GET posterior, en cualquiera de los dos, da la misma versión.
        etag_a, pid_a = await _estado(a.base, escucha)
        etag_b, pid_b = await _estado(b.base, escucha)
        assert (pid_a, pid_b) == (a.pid, b.pid) and etag_a == etag_b
        await _hasta(en_b, etag_b)
    finally:
        await en_a.cerrar()
        await en_b.cerrar()


@pytest.mark.ac("AC-40.2")
@pytest.mark.timeout(60)
async def test_tras_dos_cambios_seguidos_el_hola_trae_el_segundo(
    workers: tuple[Worker, Worker], mesa: MesaConfirmada
) -> None:
    a, b = workers
    ana = await _entrar(a.base, mesa.codigo)
    # Una lectura en B antes de los cambios: su memoria tiene la foto vieja.
    await _estado(b.base, ana)
    await _alias(a.base, ana, "Primero")
    await _alias(a.base, ana, "Segundo")
    etag, _ = await _estado(a.base, ana)
    for worker in (a, b):  # una línea nueva en cada worker
        linea = await _abrir(worker.base, ana)
        try:
            evento, datos = await linea.siguiente()
            assert evento == "hola" and datos["etag"] == etag, worker.pid
        finally:
            await linea.cerrar()


@pytest.mark.ac("AC-40.1")
@pytest.mark.timeout(90)
async def test_matar_un_worker_sus_lineas_se_reabren_con_el_hola_al_dia(
    workers: tuple[Worker, Worker], mesa: MesaConfirmada
) -> None:
    victima, superviviente = workers
    ana = await _entrar(victima.base, mesa.codigo)
    en_victima = await _abrir(victima.base, ana)
    en_superviviente = await _abrir(superviviente.base, ana)
    try:
        for linea in (en_victima, en_superviviente):
            await linea.siguiente()
        os.kill(int(victima.pid), signal.SIGKILL)
        await asyncio.wait_for(en_victima.terminada.wait(), PLAZO)
        # Una escritura mientras tanto, en el que queda.
        await _alias(superviviente.base, ana, "Tras la caída")
        etag, _ = await _estado(superviviente.base, ana)
        await _hasta(en_superviviente, etag)
        # La línea del muerto se reabre en el que queda, con el `hola` al día.
        nueva = await _abrir(superviviente.base, ana)
        try:
            evento, datos = await nueva.siguiente()
            assert evento == "hola" and datos["etag"] == etag
            assert nueva.worker == superviviente.pid
        finally:
            await nueva.cerrar()
    finally:
        await en_victima.cerrar()
        await en_superviviente.cerrar()


# ---------------------------------------------------------------------------
# Ronda 2: `--workers 2` de verdad (supervisor, socket compartido)
# ---------------------------------------------------------------------------


@pytest.fixture
def supervisor(esquema_migrado: str) -> Iterator[Worker]:
    """`uvicorn --workers 2` con un pool chico (`DB_POOL_SIZE=2`, sin desborde)."""
    [puerto] = _puertos_libres(1)
    entorno = {
        **os.environ,
        **VARIABLES_DE_LOS_SITIOS,
        "DATABASE_URL": esquema_migrado,
        "ENTORNO": "pruebas",
        "FRONTEND_DIST": "/nonexistente",
        "DB_POOL_SIZE": "2",
        "DB_MAX_OVERFLOW": "0",
    }
    proceso = subprocess.Popen(
        [
            sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
            "--port", str(puerto), "--workers", "2", "--timeout-graceful-shutdown", "3",
            "--no-access-log",
        ],
        env=entorno,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )  # fmt: skip
    worker = Worker(f"http://127.0.0.1:{puerto}", proceso)
    try:
        _esperar_listo(worker)
        yield worker
    finally:
        _parar(worker)


async def _pids_que_contestan(base: str) -> set[str]:
    """Ráfagas de 20 conexiones nuevas a `/ready` (no cuenta en el límite del comensal) hasta
    ver los dos workers; el sistema reparte sin garantía, a la vez es más probable. Se espera por
    tiempo, no por número de ráfagas: el segundo worker contesta hasta 1.6 s después del primero
    (medido en 10 arranques) y diez ráfagas se acababan en 1 s."""
    vistos: set[str] = set()
    limite = time.monotonic() + PLAZO
    while len(vistos) < 2 and time.monotonic() < limite:
        async with await _nuevo() as c:
            respuestas = await asyncio.gather(
                *(c.get(f"{base}/ready") for _ in range(20)), return_exceptions=True
            )
        vistos |= {r.headers["x-carta-worker"] for r in respuestas if isinstance(r, httpx.Response)}
        await asyncio.sleep(0.05)
    return vistos


@pytest.mark.ac("AC-40.1")
@pytest.mark.timeout(60)
async def test_con_workers_2_el_supervisor_y_la_reapertura_tras_sigkill(
    supervisor: Worker, mesa: MesaConfirmada
) -> None:
    base = supervisor.base
    pids = await _pids_que_contestan(base)
    assert len(pids) == 2, (
        f"en {PLAZO:.0f} s sólo contestó el worker {pids}: el sistema no repartió entre los "
        "dos workers de `--workers 2` (ver la cabecera de este archivo)"
    )
    ana = await _entrar(base, mesa.codigo)
    beto = await _entrar(base, mesa.codigo)
    victima = sorted(pids)[0]
    os.kill(int(victima), signal.SIGKILL)
    await _alias(base, beto, "Tras el SIGKILL")  # lo atiende el superviviente
    etag, _ = await _estado(base, ana)
    inicio = time.monotonic()
    while True:  # la línea se reabre (superviviente o el worker que relanza el supervisor)
        try:
            linea = await _abrir(base, ana)
            break
        except (AssertionError, httpx.HTTPError, TimeoutError):
            assert time.monotonic() - inicio <= 6, "la línea no se reabrió en 6 s"
            await asyncio.sleep(0.1)
    try:
        evento, datos = await linea.siguiente()
        assert evento == "hola" and datos["etag"] == etag
        assert time.monotonic() - inicio <= 6
        assert linea.worker != victima
    finally:
        await linea.cerrar()


# ---------------------------------------------------------------------------
# La memoria del piso entre procesos (revisión de T-4.4, B4)
# ---------------------------------------------------------------------------


async def _cookie_del_personal(mesa: MesaConfirmada) -> dict[str, str]:
    """La cookie de una persona del restaurante y la de su aparato, con datos confirmados."""
    from app.core.seguridad import COOKIE_APARATO, COOKIE_PERSONAL
    from app.db import async_session
    from app.db.models import Restaurante
    from tests import fabricas
    from tests.aparato_pruebas import aparatos_de_prueba
    from tests.personal_pruebas import token_de

    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        persona = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
        aparato = await aparatos_de_prueba.de(s, restaurante.id)
        token = await token_de(s, persona)
    return {"Cookie": f"{COOKIE_PERSONAL}={token}; {COOKIE_APARATO}={aparato}"}


async def _piso(base: str, cookie: dict[str, str], etag: str | None = None) -> httpx.Response:
    async with await _nuevo() as c:
        cabeceras = {**cookie, **({"If-None-Match": etag} if etag else {})}
        r = await c.get(f"{base}/api/v1/op/mesas", headers=cabeceras)
        assert r.status_code in (200, 304), r.text
        return r


async def _hasta_que_cambie(base: str, cookie: dict[str, str], etag: str) -> float:
    """Segundos hasta que `GET /op/mesas` en `base` da otro `ETag` (como mucho 2 s)."""
    inicio = time.monotonic()
    while True:
        r = await _piso(base, cookie, etag)
        if r.status_code == 200 and r.headers["etag"] != etag:
            return time.monotonic() - inicio
        assert time.monotonic() - inicio < 2, "el piso del otro worker no cambió en 2 s"
        await asyncio.sleep(0.05)


@pytest.mark.timeout(60)
async def test_una_escritura_en_un_worker_invalida_el_piso_del_otro(
    workers: tuple[Worker, Worker], mesa: MesaConfirmada
) -> None:
    """El supuesto central de la memoria del piso (T-4.4): una escritura atendida por un worker
    invalida, por el `NOTIFY` de `carta_restaurante`, la foto del piso que guarda el **otro**. La
    llamada al mesero la atiende A; el `GET /op/mesas` de B cambia de `ETag` en menos de 2 s.
    Después, una escritura que no pasa por `/op` ni por pedidos (la de los ajustes del panel, aquí
    directa en la base: el subproceso usa el verificador real de Firebase) también lo cambia."""
    from sqlalchemy import text

    from app.db import async_session

    a, b = workers
    cookie = await _cookie_del_personal(mesa)
    primero = await _piso(b.base, cookie)
    assert primero.headers["x-carta-worker"] == b.pid
    etag = primero.headers["etag"]
    assert (await _piso(b.base, cookie, etag)).status_code == 304  # la foto, en la memoria de B
    comensal = await _entrar(a.base, mesa.codigo)
    async with await _nuevo() as c:
        llamada = await c.post(f"{a.base}/api/v1/p/llamar-mesero", headers=_cookie(comensal))
        assert llamada.status_code == 201, llamada.text
        assert llamada.headers["x-carta-worker"] == a.pid
    assert await _hasta_que_cambie(b.base, cookie, etag) < 2
    etag = (await _piso(b.base, cookie)).headers["etag"]
    async with async_session() as s:
        await s.execute(
            text(
                "UPDATE ajuste_restaurante SET estatus_amarillo_min = estatus_amarillo_min + 1 "
                "WHERE restaurante_id = :r"
            ),
            {"r": mesa.restaurante},
        )
        await s.commit()
    assert await _hasta_que_cambie(b.base, cookie, etag) < 2


@pytest.mark.ac("AC-30.15")
@pytest.mark.timeout(60)
async def test_los_tiempos_de_la_mesa_sin_movimiento_llegan_a_los_dos_workers(
    workers: tuple[Worker, Worker], mesa: MesaConfirmada
) -> None:
    """T-4.55. Doña Lupe guarda sus tiempos y sus sonidos en un tercer proceso (éste, con el servicio
    que llama la ruta): los dos workers tenían el piso en su memoria, y los dos sirven lo nuevo en
    menos de 2 s, sólo por el aviso de la base."""
    from app.db import async_session
    from app.db.models import Restaurante
    from app.services import operadores

    cookie = await _cookie_del_personal(mesa)
    etags = {}
    for worker in workers:
        piso = await _piso(worker.base, cookie)
        assert piso.headers["x-carta-worker"] == worker.pid
        assert piso.json()["ajustes"]["revisar_min"] == 80
        etags[worker.base] = piso.headers["etag"]
        assert (await _piso(worker.base, cookie, etags[worker.base])).status_code == 304
    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        cambios = {"revisar_min": 60, "cerrar_primero_min": 90, "sonidos": {"rojo": True}}
        await operadores.actualizar_restaurante(s, restaurante, {"mesas_sin_movimiento": cambios})
    for base, etag in etags.items():
        assert await _hasta_que_cambie(base, cookie, etag) < 2
        ajustes = (await _piso(base, cookie)).json()["ajustes"]
        assert (ajustes["revisar_min"], ajustes["cerrar_primero_min"]) == (60, 90)
        assert ajustes["sonidos"] == {
            "amarillo": False,
            "rojo": True,
            "revisar": True,
            "cerrar_primero": False,
        }
