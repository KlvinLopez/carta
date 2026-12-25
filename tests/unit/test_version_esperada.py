"""La versión que el teléfono espera (T-4.87, ADR-018 punto 3): las dos cifras que se necesitan una
a la otra, la forma de la cabecera y qué foto se queda en la memoria."""

from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from starlette.requests import Request

from app.api.linea import CABECERA_VERSION, version_esperada
from app.services.sesion import PUERTA_VERSION_S, CacheEstados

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


def test_los_robots_de_carga_esperan_lo_mismo_que_el_telefono() -> None:
    robots = RAIZ / "pruebas/carga/lib/canal.mjs"
    for nombre in ("REPETIR_LECTURA_MS", "REPETIR_LECTURA_AZAR_MS"):
        assert _constante(robots, nombre) == _constante(CANAL, nombre)


def _pide(valor: str | None) -> Request:
    cabeceras = [] if valor is None else [(CABECERA_VERSION.lower().encode(), valor.encode())]
    return Request({"type": "http", "headers": cabeceras})


@pytest.mark.parametrize("valor", ['"0123456789abcdef0123456789abcdef"', 'W/"0123abcd"'])
def test_una_version_con_forma_de_etag_se_usa(valor: str) -> None:
    assert version_esperada(_pide(valor)) == valor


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
