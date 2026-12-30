"""T-4.138: tras un rato de calma el almacén no reusa conexiones que la red ya olvidó (AC-17.2).

Delante de moto va un intermediario que olvida como la red de Railway: deja de pasar bytes sin
cerrar la conexión (`tests/intermediario_pruebas.py`). El silencio y la vida de las conexiones se
miden con un reloj de la prueba; sólo la prueba de la calma de verdad espera (1.3 s)."""

from __future__ import annotations

import asyncio
import math
import socket
import threading
import time
from collections import Counter
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from app.services import assets
from app.services.assets import AlmacenS3
from tests.intermediario_pruebas import Intermediario, s3_que_guarda_conexiones

PUBLICO, PRIVADO = "carta-publico-conexiones", "carta-privado-conexiones"
# Staging, 29 y 30 de diciembre de 2026 (02 §10): la red contestaba tras 4 min y ya no tras 6.
CONTESTABA_TRAS = 4 * 60.0
YA_NO_TRAS = 6 * 60.0
OLVIDO = (
    CONTESTABA_TRAS  # el intermediario olvida en el caso más severo que no contradice lo medido
)
ARQUITECTURA = Path(__file__).parents[2] / "docs" / "plan" / "02_Arquitectura_v1.md"


class Reloj:
    def __init__(self) -> None:
        self.ahora = 1000.0

    def __call__(self) -> float:
        return self.ahora

    def pasan(self, segundos: float) -> None:
        self.ahora += segundos


@pytest.fixture(scope="module")
def s3() -> Iterator[tuple[str, int]]:
    with s3_que_guarda_conexiones(PUBLICO, PRIVADO) as destino:
        yield destino


@pytest.fixture
def reloj() -> Reloj:
    return Reloj()


@pytest.fixture
def red(s3: tuple[str, int], reloj: Reloj) -> Iterator[Intermediario]:
    with Intermediario(s3, silencio=OLVIDO, reloj=reloj) as intermediario:
        yield intermediario


def _almacen(red: Intermediario, **cambios: Any) -> AlmacenS3:
    datos: dict[str, Any] = {
        "endpoint": red.url,
        "llave_id": "prueba",
        "llave_secreta": "prueba",
        "bucket_publico": PUBLICO,
        "bucket_privado": PRIVADO,
        "url_publica": "https://img.carta.pruebas",
        "reloj": red.reloj,
        # Plazos cortos: si una conexión muerta se reusara, la prueba falla pronto.
        "plazo_conexion": 1.5,
        "plazo_lectura": 1.5,
        "plazo_sonda": 1.5,
    }
    datos.update(cambios)
    return AlmacenS3(**datos)


def _foto(almacen: AlmacenS3) -> Awaitable[object]:
    """Los tres archivos de una foto a la vez, como `poner_foto`."""
    return asyncio.gather(
        almacen.guardar_publico("p/mini.webp", b"m" * 2_000, "image/webp", "no-cache"),
        almacen.guardar_publico("p/detalle.webp", b"d" * 20_000, "image/webp", "no-cache"),
        almacen.guardar_privado("originales/x.jpg", b"o" * 200_000, "image/jpeg"),
    )


async def _sondear(almacen: AlmacenS3) -> None:
    almacen._sondeado_en = -math.inf  # la vigencia de `/ready` no es de esta prueba
    await almacen.comprobar()


OPERACIONES: dict[str, Callable[[AlmacenS3], Awaitable[object]]] = {
    "foto": _foto,
    "pdf": lambda a: a.guardar_privado("importaciones/x.pdf", b"%PDF" * 500, "application/pdf"),
    "leer": lambda a: a.leer_privado("originales/x.jpg", 1_000_000),
    "fecha": lambda a: a.modificado_en("privado", "originales/x.jpg"),
    "listar": lambda a: a.listar_privado("originales/"),
    "borrar": lambda a: a.borrar_publico("p/nadie.webp"),
    "sonda": _sondear,
}


@pytest.mark.ac("AC-17.2")
@pytest.mark.parametrize("nombre", OPERACIONES)
async def test_tras_la_calma_ninguna_operacion_reusa_una_conexion_olvidada(
    red: Intermediario, reloj: Reloj, nombre: str
) -> None:
    almacen = _almacen(red)
    await _foto(almacen)
    await OPERACIONES[nombre](almacen)  # la sonda tiene su cliente: también deja las suyas
    reloj.pasan(OLVIDO + 1)
    await OPERACIONES[nombre](almacen)
    assert red.usos_de_olvidadas == 0


@pytest.mark.ac("AC-17.2")
async def test_control_sin_soltarlas_la_conexion_olvidada_se_reusa_y_espera_el_plazo(
    red: Intermediario, reloj: Reloj
) -> None:
    """El instrumento ve el fallo: con las conexiones de por vida, la subida reusa una muerta."""
    almacen = _almacen(red, vida_conexiones=math.inf)
    await almacen.guardar_privado("originales/x.jpg", b"o", "image/jpeg")
    reloj.pasan(OLVIDO + 1)
    inicio = time.monotonic()
    await almacen.guardar_privado("originales/x.jpg", b"o", "image/jpeg")  # al reintento, otra
    assert time.monotonic() - inicio >= 1.5
    assert red.usos_de_olvidadas == 1


@pytest.mark.ac("AC-17.2")
def test_lo_que_tarda_una_peticion_a_medias_no_es_calma(red: Intermediario, reloj: Reloj) -> None:
    """El instrumento sólo olvida lo que se quedó callado entre dos peticiones. Con el servidor lento, `botocore`
    manda el cuerpo 1 s después de las cabeceras, y la prueba de la calma de verdad caía sola en la CI."""
    puerto = int(red.url.rsplit(":", 1)[1])
    with socket.create_connection(("127.0.0.1", puerto), timeout=5) as cliente:
        cliente.sendall(b"GET / HTTP/1.1\r\n")
        limite = time.monotonic() + 5
        while red.recibidos == 0 and time.monotonic() < limite:
            time.sleep(0.01)
        reloj.pasan(OLVIDO + 1)
        cliente.sendall(b"Host: s3.pruebas\r\n\r\n")
        assert cliente.recv(100).startswith(b"HTTP/1.1 ")
    assert red.usos_de_olvidadas == 0


@pytest.mark.ac("AC-17.2")
async def test_con_la_calma_de_verdad_la_foto_sube_sin_esperar_ningun_plazo(
    s3: tuple[str, int],
) -> None:
    with Intermediario(s3, silencio=1.0) as red:
        almacen = _almacen(red, vida_conexiones=0.5)
        await _foto(almacen)
        await asyncio.sleep(1.3)
        await _foto(almacen)
        assert red.usos_de_olvidadas == 0


@pytest.mark.ac("AC-17.2")
async def test_usado_seguido_tampoco_reusa_las_que_quedaron_abajo(
    red: Intermediario, reloj: Reloj
) -> None:
    """`urllib3` guarda en pila: un cliente que nunca se queda quieto reusa siempre la de arriba y
    las otras dos envejecen. Contar desde el último uso no las soltaría."""
    almacen = _almacen(red)
    await _foto(almacen)
    for _ in range(9):
        reloj.pasan(40)
        await almacen.modificado_en("privado", "originales/x.jpg")
    await _foto(almacen)
    assert red.usos_de_olvidadas == 0


@pytest.mark.ac("AC-17.2")
def test_los_60_segundos_van_atados_a_lo_medido_y_dicho_en_02() -> None:
    """Un cuarto de lo que la red todavía aguantaba: quien suba la cifra vuelve a medir."""
    assert assets.VIDA_CONEXIONES_SEGUNDOS == CONTESTABA_TRAS / 4 == 60.0
    [linea] = [r for r in ARQUITECTURA.read_text().splitlines() if "VIDA_CONEXIONES_SEGUNDOS" in r]
    for cifra in ("60 s", f"{CONTESTABA_TRAS / 60:.0f} min", f"{YA_NO_TRAS / 60:.0f} min"):
        assert cifra in linea


@pytest.mark.ac("AC-17.2")
async def test_las_conexiones_se_reusan_hasta_los_60_segundos(
    red: Intermediario, reloj: Reloj
) -> None:
    almacen = _almacen(red)
    pdf = OPERACIONES["pdf"]
    await pdf(almacen)
    reloj.pasan(59.9)
    await pdf(almacen)
    assert red.conexiones == 1
    reloj.pasan(0.1)
    await pdf(almacen)
    assert red.conexiones == 2


@pytest.mark.ac("AC-17.2")
async def test_dos_que_llegan_juntas_tras_la_calma_sueltan_una_sola_vez(
    red: Intermediario, reloj: Reloj, monkeypatch: pytest.MonkeyPatch
) -> None:
    almacen = _almacen(red)
    await _foto(almacen)
    cerrar = almacen._cliente.close
    veces: list[int] = []

    def cerrar_despacio() -> None:
        veces.append(1)
        time.sleep(0.2)  # la otra llega mientras ésta suelta
        cerrar()

    monkeypatch.setattr(almacen._cliente, "close", cerrar_despacio)
    reloj.pasan(OLVIDO + 1)
    await _foto(almacen)
    assert len(veces) == 1
    assert red.usos_de_olvidadas == 0


@pytest.mark.ac("AC-17.2")
async def test_soltar_no_rompe_una_subida_que_va_a_medias(red: Intermediario, reloj: Reloj) -> None:
    almacen = _almacen(red, plazo_lectura=10.0)
    pdf = OPERACIONES["pdf"]
    await pdf(almacen)
    red.retener()
    antes = red.recibidos
    a_medias = asyncio.ensure_future(
        almacen.guardar_privado("originales/lenta.jpg", b"l" * 50_000, "image/jpeg")
    )
    async with asyncio.timeout(5):
        while red.recibidos == antes:  # salió por la conexión guardada y espera respuesta
            await asyncio.sleep(0.01)
    reloj.pasan(assets.VIDA_CONEXIONES_SEGUNDOS)
    await pdf(almacen)  # ésta suelta las guardadas
    assert not a_medias.done()
    red.soltar()
    await a_medias
    assert red.conexiones == 2  # sin reintento: la que iba a medias no se rompió
    assert await almacen.leer_privado("originales/lenta.jpg", 100_000) == b"l" * 50_000


@pytest.mark.ac("AC-17.2")
@pytest.mark.parametrize(("vida", "degradado"), [(60.0, False), (math.inf, True)])
async def test_ready_no_se_degrada_por_haber_estado_callado(
    red: Intermediario, reloj: Reloj, vida: float, degradado: bool
) -> None:
    """Con 10 min de calma staging llegó a dar 503. El segundo caso es el control: sin soltar las
    conexiones, la primera sonda tras la calma falla."""
    almacen = _almacen(red, vida_conexiones=vida, plazo_sonda=1.0)
    await _sondear(almacen)
    reloj.pasan(600)
    await _sondear(almacen)
    assert almacen.degradado is degradado


def _contar(almacen: AlmacenS3) -> Counter[str]:
    """Llamadas e intentos de los dos clientes: si difieren, algo falló y botocore lo repitió."""
    cuenta: Counter[str] = Counter()
    candado = threading.Lock()

    def anotar(que: str) -> Callable[..., None]:
        def sumar(**_: object) -> None:
            with candado:
                cuenta[que] += 1

        return sumar

    for cliente in (almacen._cliente, almacen._sonda):
        cliente.meta.events.register("before-call.s3", anotar("llamadas"))
        cliente.meta.events.register("before-send.s3", anotar("intentos"))
    return cuenta


def _soltar_en_la_ventana(
    cliente: Any, monkeypatch: pytest.MonkeyPatch, soltar: Callable[[], None]
) -> list[int]:
    """Suelta justo cuando un hilo ya tomó el grupo de conexiones y aún no la conexión, que es
    donde otro hilo podría quitársela. `_setup_ssl_cert` es lo que `botocore` llama en ese punto."""
    sesion = cliente._endpoint.http_session
    original = sesion._setup_ssl_cert
    veces: list[int] = []

    def en_la_ventana(*argumentos: Any) -> None:
        original(*argumentos)
        veces.append(1)
        soltar()

    monkeypatch.setattr(sesion, "_setup_ssl_cert", en_la_ventana)
    return veces


@pytest.mark.ac("AC-17.2")
@pytest.mark.parametrize("nombre", OPERACIONES)
async def test_soltar_con_el_grupo_ya_tomado_no_rompe_la_peticion(
    red: Intermediario, monkeypatch: pytest.MonkeyPatch, nombre: str
) -> None:
    almacen = _almacen(red)
    await _foto(almacen)
    await OPERACIONES[nombre](almacen)
    cuenta = _contar(almacen)
    veces = [
        _soltar_en_la_ventana(cliente, monkeypatch, cliente.close)
        for cliente in (almacen._cliente, almacen._sonda)
    ]
    await OPERACIONES[nombre](almacen)
    assert sum(map(len, veces)) == cuenta["llamadas"] > 0
    assert cuenta["intentos"] == cuenta["llamadas"]
    assert not almacen.degradado


@pytest.mark.ac("AC-17.2")
async def test_control_si_soltar_cerrara_el_grupo_la_ventana_lo_veria(
    red: Intermediario, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Hoy `PoolManager.clear()` olvida los grupos sin cerrarlos; una versión de `urllib3` que los
    cerrara daría `ClosedPoolError` al hilo que ya tenía el suyo, y la prueba de arriba cae."""
    almacen = _almacen(red)
    await _foto(almacen)
    cuenta = _contar(almacen)
    gestor = almacen._cliente._endpoint.http_session._manager

    def cerrando_los_grupos() -> None:
        for clave in list(gestor.pools.keys()):
            gestor.pools[clave].close()
        gestor.clear()

    ventana: list[int] = []

    def una_vez() -> None:
        if not ventana:
            ventana.append(1)
            cerrando_los_grupos()

    _soltar_en_la_ventana(almacen._cliente, monkeypatch, una_vez)
    await OPERACIONES["pdf"](almacen)
    assert cuenta["intentos"] == cuenta["llamadas"] + 1


@pytest.mark.ac("AC-17.2")
async def test_soltando_sin_parar_ninguna_operacion_falla_ni_se_repite(
    red: Intermediario,
) -> None:
    almacen = _almacen(red, vida_conexiones=0.0, plazo_lectura=10.0, plazo_sonda=10.0)
    await _foto(almacen)
    cuenta = _contar(almacen)
    parar = threading.Event()
    sueltas: list[int] = []

    def soltar_sin_parar() -> None:
        while not parar.is_set():
            almacen._cliente.close()
            almacen._sonda.close()
            sueltas.append(1)
            time.sleep(0.0002)

    hilo = threading.Thread(target=soltar_sin_parar)
    hilo.start()
    try:
        for _ in range(10):
            await asyncio.gather(*(operacion(almacen) for operacion in OPERACIONES.values()))
    finally:
        parar.set()
        hilo.join(timeout=5)
    assert cuenta["llamadas"] >= 10 * 9  # la sonda comparte una entre quienes llegan juntos
    assert cuenta["intentos"] == cuenta["llamadas"]
    assert len(sueltas) > 100
    assert not almacen.degradado
