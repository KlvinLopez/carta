"""T-4.93: el arnés de los planes y el generador del informe sólo llenan bases de esta máquina.

Crean, llenan y quitan bases por SQL: contra otro servidor, o con el entorno de staging o de producción,
salen con 2 antes de conectarse. Y la API que levantan para medir no recibe ninguna llave de fuera.
"""

from __future__ import annotations

import importlib.util
import os
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.engine import make_url

from app.core.config import settings
from tests import bd_pruebas, planes_pruebas

RAIZ = Path(__file__).resolve().parents[2]
GUION = RAIZ / "docs/plan/perf/2026-12-25-plan-con-la-base-chica.py"
BASE = "postgresql+asyncpg://carta:carta@{servidor}/carta_test_plan_x"

NEGATIVAS = [
    ("db.ejemplo.invalid:5432", "", "desarrollo", "no es un servidor de esta máquina"),
    ("127.0.0.1:{puerto}", "?host=db.ejemplo.invalid", "desarrollo", "trae consulta"),
    ("127.0.0.1:{puerto}", "", "staging", "ENTORNO=staging"),
    ("localhost:{puerto}", "", "produccion", "ENTORNO=produccion"),
]


@pytest.fixture
def oyente() -> Any:
    """Un puerto de esta máquina que apunta si alguien se conecta."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        s.listen()
        s.setblocking(False)
        yield s


def _nadie_se_conecto(oyente: socket.socket) -> bool:
    try:
        oyente.accept()
    except BlockingIOError:
        return True
    return False


@pytest.mark.parametrize(("servidor", "consulta", "entorno", "dice"), NEGATIVAS)
async def test_llenar_una_base_se_niega_sin_conectarse(
    servidor: str,
    consulta: str,
    entorno: str,
    dice: str,
    oyente: socket.socket,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(settings, "ENTORNO", entorno)
    url = BASE.format(servidor=servidor.format(puerto=oyente.getsockname()[1])) + consulta

    with pytest.raises(SystemExit) as salida:
        await planes_pruebas.preparar(url, 3, "uno")

    assert salida.value.code == 2
    assert dice in capsys.readouterr().err
    assert _nadie_se_conecto(oyente)


@pytest.mark.parametrize("modo", ["--planes", "--rutas"])
@pytest.mark.parametrize(("servidor", "consulta", "entorno", "dice"), NEGATIVAS)
def test_el_generador_se_niega_sin_conectarse(
    servidor: str,
    consulta: str,
    entorno: str,
    dice: str,
    modo: str,
    oyente: socket.socket,
    tmp_path: Path,
) -> None:
    """Tampoco llega a `createdb`: es lo primero que correría."""
    creada = tmp_path / "creada"
    (tmp_path / "createdb").write_text(f"#!/bin/sh\ntouch {creada}\nexit 1\n", encoding="utf-8")
    (tmp_path / "createdb").chmod(0o755)
    url = BASE.format(servidor=servidor.format(puerto=oyente.getsockname()[1])) + consulta

    corrida = subprocess.run(
        [sys.executable, str(GUION), modo, "--antes", str(RAIZ)],
        cwd=tmp_path,
        env=os.environ
        | {
            "DATABASE_URL": url,
            "ENTORNO": entorno,
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
        },
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert corrida.returncode == 2, corrida.stderr
    assert dice in corrida.stderr
    assert not creada.exists()
    assert _nadie_se_conecto(oyente)


@pytest.mark.parametrize("servidor", ["localhost", "127.0.0.1:5432", "[::1]:5432"])
@pytest.mark.parametrize("entorno", ["desarrollo", "pruebas"])
def test_en_esta_maquina_si_se_llena(servidor: str, entorno: str) -> None:
    """La CI llega a su base por `localhost`, con `ENTORNO=pruebas`."""
    planes_pruebas.exigir_local(BASE.format(servidor=servidor), entorno)


def test_los_servidores_locales_son_los_de_las_pruebas() -> None:
    assert planes_pruebas.SERVIDORES_LOCALES == bd_pruebas.HOSTS_LOCALES


def test_la_api_que_se_mide_no_recibe_llaves_de_fuera(monkeypatch: pytest.MonkeyPatch) -> None:
    """Vacías, no borradas: `Settings` lee `.env` para lo que falte."""
    de_fuera = (
        "RESEND_API_KEY",
        "R2_BUCKET_PRIVADO",
        "SENTRY_DSN",
        "CLOUDFLARE_OTRA",
        "R2_ENDPOINT",
    )
    for clave in de_fuera:
        monkeypatch.setenv(clave, "de-fuera")
    monkeypatch.setenv("SECRETO_DEL_BORDE", "el-de-la-medida")
    monkeypatch.setenv("DATABASE_URL", BASE.format(servidor="localhost"))
    monkeypatch.setattr(sys, "path", [*sys.path])  # el guion se pone delante
    monkeypatch.setattr(sys, "argv", [str(GUION)])
    ficha = importlib.util.spec_from_file_location("generador_t_4_93", GUION)
    assert ficha is not None and ficha.loader is not None
    generador: Any = importlib.util.module_from_spec(ficha)
    ficha.loader.exec_module(generador)

    entorno = generador.entorno_de_la_api(
        RAIZ, make_url(BASE.format(servidor="localhost")), "/tmp/x"
    )

    assert {clave: entorno[clave] for clave in de_fuera} == dict.fromkeys(de_fuera, "")
    assert entorno["SECRETO_DEL_BORDE"] == "el-de-la-medida"
