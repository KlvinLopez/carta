"""La versión que el teléfono espera (T-4.87, ADR-018 punto 3): las dos cifras que se necesitan una
a la otra, la forma de la cabecera y qué foto se queda en la memoria."""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from starlette.requests import Request

from app.api.linea import CABECERA_VERSION, version_esperada
from app.services import avisos
from app.services.sesion import PUERTA_VERSION_S, CacheEstados, Vuelo

RAIZ = Path(__file__).resolve().parents[2]
CANAL = RAIZ / "frontend/src/compartido/eventos/canal.ts"


def _constante(archivo: Path, nombre: str) -> int:
    hallada = re.search(rf"{nombre} = ([\d_]+)", archivo.read_text(encoding="utf-8"))
    assert hallada is not None, f"{archivo.name} ya no declara {nombre}"
    return int(hallada[1].replace("_", ""))


@pytest.mark.ac("AC-40.2")
def test_el_telefono_espera_para_repetir_mas_que_la_puerta_del_servidor() -> None:
    """La cuenta de `sesion.Vuelo`: la repetición sale como pronto `REPETIR_LECTURA_MS` después del
    aviso, y sólo le sirve una foto que empezó a leerse en los últimos `PUERTA_VERSION_S`. Si la
    primera cifra no es mayor, esa foto puede ser anterior a lo anunciado y nadie vuelve a
    preguntar hasta el latido, 25 s después."""
    assert _constante(CANAL, "REPETIR_LECTURA_MS") / 1000 > PUERTA_VERSION_S


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize(
    ("ritmo_telefono", "ritmo_worker", "desfase"),
    [(1.0, 1.0, 0.0), (1.0, 1.0, 1e6), (1.0, 1.0, -9.5), (1.05, 0.95, 40.0)],
    ids=["iguales", "adelantado", "atrasado", "a-otro-ritmo"],
)
async def test_la_repeticion_trae_lo_anunciado_con_dos_relojes_distintos(
    ritmo_telefono: float, ritmo_worker: float, desfase: float
) -> None:
    """Los 300 ms los cuenta el teléfono y los 0.25 s el worker, sobre su copia: ninguno sabe la
    hora del otro, y la cuenta sólo compara duraciones. El peor caso: la copia empezó a leerse
    justo antes del cambio y el aviso a este worker no llega nunca. Aguanta que los relojes se
    separen hasta 300 / 250; los de verdad se separan millonésimas."""
    ahora = 0.0  # el tiempo de verdad, que no ve ninguno de los dos
    memoria: CacheEstados[Any] = CacheEstados(
        vida=60.0, reloj=lambda: desfase + ritmo_worker * ahora
    )
    vuelo: Vuelo[Any] = Vuelo()
    clave = uuid4()
    en_la_base = "v1"

    async def leer(_sesion: Any, _clave: Any) -> Any:
        return SimpleNamespace(sesion_id=clave, version=en_la_base)

    class Sesion:
        async def connection(self) -> None: ...

    async def pedir(esperada: str | None) -> str:
        al_dia = None if esperada is None else (lambda foto: foto.version == esperada)
        foto, _ = await vuelo.foto(cast(Any, Sesion()), memoria, clave, leer, al_dia=al_dia)
        return str(foto.version)

    assert await pedir(None) == "v1"
    ahora += 0.001
    en_la_base = "v2"  # otro worker lo confirma y su línea anuncia "v2"
    ahora += 0.001
    assert await pedir("v2") == "v1"  # la copia tiene 2 ms: por eso el teléfono repite
    ahora += _constante(CANAL, "REPETIR_LECTURA_MS") / 1000 / ritmo_telefono
    assert await pedir("v2") == "v2"


@pytest.mark.parametrize("con_version", [False, True], ids=["el piso", "la mesa"])
async def test_una_lectura_ajena_que_trae_la_foto_de_otro_no_sirve(con_version: bool) -> None:
    """`Vuelo` contesta a dos audiencias con la foto que leyó otra petición. Hoy ninguna lectura
    trae una de otra clave; si un día la trajera, quien esperaba lee la suya: nunca enseña la mesa
    o el restaurante de otros."""
    memoria, _ = _memoria()
    vuelo: Vuelo[Any] = Vuelo()
    clave, otra = uuid4(), uuid4()
    empezo, soltar = asyncio.Event(), asyncio.Event()
    lecturas: list[UUID] = []

    async def leer(_sesion: Any, pedida: UUID) -> Any:
        lecturas.append(pedida)
        if len(lecturas) == 1:
            empezo.set()
            await soltar.wait()
            return SimpleNamespace(sesion_id=otra)
        return SimpleNamespace(sesion_id=pedida)

    class Sesion:
        async def connection(self) -> None: ...

    async def pedir() -> Any:
        al_dia = (lambda _foto: True) if con_version else None
        foto, _ = await vuelo.foto(cast(Any, Sesion()), memoria, clave, leer, al_dia=al_dia)
        return foto

    primera = asyncio.create_task(pedir())
    await empezo.wait()
    segunda = asyncio.create_task(pedir())
    await asyncio.sleep(0)
    assert lecturas == [clave]  # la segunda espera a la primera
    soltar.set()
    assert (await segunda).sesion_id == clave
    await primera


def test_los_servidores_simulados_del_telefono_tienen_la_misma_puerta() -> None:
    """Con otra cifra, las pruebas del teléfono repetirían contra un servidor que no existe."""
    mocks = RAIZ / "frontend/src/mocks"
    puerta = _constante(mocks / "workerAtrasado.ts", "PUERTA_VERSION_MS")
    assert puerta == PUERTA_VERSION_S * 1000
    reparto = _constante(mocks / "dosWorkers.ts", "INTERVALO_REPARTO_MS")
    assert reparto == avisos.INTERVALO_LECTURA_RESTAURANTE_S * 1000


def test_los_robots_de_carga_esperan_lo_mismo_que_el_telefono() -> None:
    robots = RAIZ / "pruebas/carga/lib/canal.mjs"
    for nombre in ("REPETIR_LECTURA_MS", "REPETIR_LECTURA_AZAR_MS"):
        assert _constante(robots, nombre) == _constante(CANAL, nombre)


def _pide(valor: str | None) -> Request:
    cabeceras = [] if valor is None else [(CABECERA_VERSION.lower().encode(), valor.encode())]
    return Request({"type": "http", "headers": cabeceras})


@pytest.mark.parametrize(
    "valor",
    [
        '"0123456789abcdef0123456789abcdef"',
        'W/"0123abcd"',
        '"' + "aZ09-_xY" * 8 + '"',  # 64, lo más largo que cabe, con todo lo que admite
    ],
)
def test_una_version_con_forma_de_etag_se_usa(valor: str) -> None:
    assert version_esperada(_pide(valor)) == valor


def test_la_version_de_ninguna_mesa_llega_al_servidor_y_no_es_la_de_ninguna() -> None:
    """Con ella el teléfono pide la mesa de ahora (`useEntrada.releer`, T-4.142). Sin forma de
    versión contaría como si no viniera, y un worker atrasado contestaría con la que guarda."""
    servicio = (RAIZ / "frontend/src/comensal/entrada/servicio.ts").read_text(encoding="utf-8")
    hallada = re.search(r"VERSION_DE_NINGUNA = '([^']+)'", servicio)
    assert hallada is not None
    assert version_esperada(_pide(hallada[1])) == hallada[1]
    # Una de verdad es un hash en hexadecimal.
    assert re.fullmatch(r'"[0-9a-f]+"', hallada[1]) is None


@pytest.mark.parametrize(
    "valor",
    [
        None,
        "",
        "*",
        "0123abcd",
        '""',
        '"abc',
        '"abc", "def"',
        '"con espacio"',
        '"' + "a" * 65 + '"',
        '"abc"\n',
        '"<script>"',
        'w/"abc"',
        '"ñ"',
    ],
)
def test_lo_que_no_tiene_forma_de_version_cuenta_como_si_no_viniera(valor: str | None) -> None:
    assert version_esperada(_pide(valor)) is None


def _memoria() -> tuple[CacheEstados[Any], list[float]]:
    reloj = [100.0]
    return CacheEstados(vida=60.0, reloj=lambda: reloj[0]), reloj


def test_la_lectura_que_empezo_antes_y_termina_al_final_no_pisa_a_la_mas_nueva() -> None:
    memoria, _ = _memoria()
    clave = uuid4()
    lenta, rapida = SimpleNamespace(sesion_id=clave), SimpleNamespace(sesion_id=clave)
    generacion = memoria.generacion(clave)
    memoria.guardar(rapida, generacion, empezo=100.0)
    memoria.guardar(lenta, generacion, empezo=99.0)
    assert memoria.obtener(clave) is rapida
    despues = SimpleNamespace(sesion_id=clave)
    memoria.guardar(despues, generacion, empezo=101.0)
    assert memoria.obtener_con_hora(clave) == (despues, 101.0)


def test_una_foto_mas_nueva_pero_vencida_si_se_sustituye() -> None:
    memoria, reloj = _memoria()
    clave = uuid4()
    vencida, otra = SimpleNamespace(sesion_id=clave), SimpleNamespace(sesion_id=clave)
    memoria.guardar(vencida, memoria.generacion(clave), empezo=100.0, vida_maxima=1.0)
    reloj[0] = 102.0
    memoria.guardar(otra, memoria.generacion(clave), empezo=99.0)
    assert memoria.obtener(clave) is otra
