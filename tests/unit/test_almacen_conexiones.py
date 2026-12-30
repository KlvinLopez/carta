"""T-4.138: tras un rato de calma el almacén no reusa conexiones que la red ya olvidó (AC-17.2).

Delante de moto va un intermediario que olvida como la red de Railway: deja de pasar bytes sin
cerrar la conexión (`tests/intermediario_pruebas.py`). El silencio y la vida de las conexiones se
miden con un reloj de la prueba; sólo la prueba de la calma de verdad espera (1.3 s)."""

from __future__ import annotations

import asyncio
import math
import time
from collections.abc import Awaitable, Callable, Iterator
from typing import Any

import pytest

from app.services import assets
from app.services.assets import AlmacenS3
from tests.intermediario_pruebas import Intermediario, s3_que_guarda_conexiones

PUBLICO, PRIVADO = "carta-publico-conexiones", "carta-privado-conexiones"
OLVIDO = 240.0  # staging: a los 4 min todavía contestaba (29 y 30 de diciembre de 2026)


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
async def test_las_conexiones_se_reusan_hasta_los_60_segundos(
    red: Intermediario, reloj: Reloj
) -> None:
    assert assets.VIDA_CONEXIONES_SEGUNDOS == 60.0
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
