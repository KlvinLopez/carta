"""T-4.35: el guion que corre la suite en grupos (`scripts/pruebas_en_grupos.py`).

Lo que se vigila es que **nada quede fuera en silencio** y que **todo fallo termine en rojo**.
Casi todo corre el guion de verdad sobre un proyecto de juguete en una carpeta temporal, con
pytest en procesos aparte y sin base de datos (`preparar_base` se sustituye).
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import time
import tomllib
from collections.abc import Callable
from pathlib import Path
from typing import Any

import asyncpg
import pytest
import yaml
from sqlalchemy.engine import make_url

from scripts import pruebas_en_grupos as guion
from tests.bd_pruebas import url_de_pruebas
from tests.personal_pruebas import alguien_espera_un_candado

RAIZ = Path(__file__).resolve().parents[2]
BASE_FALSA = "postgresql+asyncpg://carta:x@127.0.0.1:1/carta_test_de_juguete"

VERDE = "def test_uno():\n    pass\n\n\ndef test_dos():\n    pass\n"
ROTA = "def test_rota():\n    assert 1 == 2, 'a propósito'\n"
LISTA_EN_SOLITARIO = dict(guion.EN_SOLITARIO)


@pytest.fixture(autouse=True)
def sin_lista_en_solitario(monkeypatch: pytest.MonkeyPatch) -> None:
    """La lista de verdad nombra archivos de Carta, que los proyectos de juguete no tienen."""
    monkeypatch.setattr(guion, "EN_SOLITARIO", {})


def base_falsa(raiz: Path, nombre_grupo: str) -> str:
    return f"{BASE_FALSA}_{nombre_grupo}"


@pytest.fixture
def proyecto(tmp_path: Path) -> Callable[..., Path]:
    """`proyecto({"tests/test_a.py": "..."})` escribe un proyecto de juguete y regresa su raíz."""

    def _crear(archivos: dict[str, str]) -> Path:
        raiz = tmp_path / "juguete"
        (raiz / "tests").mkdir(parents=True, exist_ok=True)
        (raiz / "pytest.ini").write_text("[pytest]\ntestpaths = tests\n", encoding="utf-8")
        for ruta, contenido in archivos.items():
            destino = raiz / ruta
            destino.parent.mkdir(parents=True, exist_ok=True)
            destino.write_text(contenido, encoding="utf-8")
        return raiz

    return _crear


def correr(
    raiz: Path,
    carpeta: Path,
    *argumentos: str,
    preparar_base: Callable[[Path, str], str] = base_falsa,
) -> int:
    return guion.main(
        ["--carpeta", str(carpeta), *argumentos], raiz=raiz, preparar_base=preparar_base
    )


# ---------------------------------------------------------------------------
# Verde, y un archivo nuevo entra solo
# ---------------------------------------------------------------------------


def test_todo_verde_sale_0_y_cuadra_la_suma(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({f"tests/test_{letra}.py": VERDE for letra in "abc"})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 0

    salida = capsys.readouterr().out
    assert "recogidas 6 · corridas 6" in salida
    assert "Grupo 1 de 2" in salida and "Grupo 2 de 2" in salida


def test_un_archivo_nuevo_entra_solo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/hondo/muy/test_recien_llegado.py": VERDE})

    assert correr(raiz, tmp_path / "salida", "--grupos", "4") == 0

    salida = capsys.readouterr().out
    assert "recogidas 4 · corridas 4" in salida
    assert "Grupo 2 de 2" in salida  # no hay más grupos que archivos: ninguno queda vacío


def test_un_parametrize_normal_cuadra_por_id(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    contenido = (
        "import pytest\n\n\n@pytest.mark.parametrize('valor', ['a', 'b', 'con espacio'])\n"
        "def test_p(valor):\n    pass\n"
    )
    raiz = proyecto({"tests/test_p.py": contenido, "tests/test_a.py": VERDE})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 0
    assert "recogidas 5 · corridas 5" in capsys.readouterr().out


def test_un_id_al_azar_es_rojo_y_dice_que_hacer(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """La suma se cuadra por id: uno que cambia entre recogidas no puede tapar a otro."""
    contenido = (
        "import uuid\nimport pytest\n\n\n"
        "@pytest.mark.parametrize('valor', [uuid.uuid4().hex, 'fijo'])\n"
        "def test_azar(valor):\n    pass\n"
    )
    raiz = proyecto({"tests/test_azar.py": contenido, "tests/test_a.py": VERDE})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "los ids de tests/test_azar.py::test_azar cambian" in resumen
    assert "dale `ids=` fijos" in resumen


def test_una_prueba_de_mas_es_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    conftest = (
        "def pytest_collection_modifyitems(config, items):\n"
        "    if config.getoption('collectonly'):\n"
        "        items[:] = [i for i in items if 'test_dos' not in i.nodeid]\n"
    )
    raiz = proyecto({"tests/conftest.py": conftest, "tests/test_a.py": VERDE})

    assert correr(raiz, tmp_path / "salida") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "sobran 1 prueba(s) que pytest no recogió: tests/test_a.py::test_dos" in resumen


def test_entorno_pruebas_se_fuerza_en_cada_grupo(
    proyecto: Callable[..., Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ENTORNO", "desarrollo")
    contenido = "import os\n\n\ndef test_e():\n    assert os.environ['ENTORNO'] == 'pruebas'\n"
    raiz = proyecto({"tests/test_e.py": contenido})

    assert correr(raiz, tmp_path / "salida") == 0


def test_un_grupo_sin_archivos_no_lanza_la_suite_entera(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con todos los pesos en 0 el reparto deja grupos vacíos, y `pytest` sin rutas lo corre todo."""
    archivos = [f"tests/test_{letra}.py" for letra in "abc"]
    tiempos = tmp_path / "en_cero.json"
    tiempos.write_text(json.dumps(dict.fromkeys(archivos, 0.0)), encoding="utf-8")
    monkeypatch.setattr(guion, "TIEMPOS", tiempos)
    raiz = proyecto(dict.fromkeys(archivos, VERDE))

    assert correr(raiz, tmp_path / "salida", "--grupos", "3") == 0

    salida = capsys.readouterr().out
    assert "recogidas 6 · corridas 6" in salida
    assert "Grupo 1 de 1" in salida


# ---------------------------------------------------------------------------
# Cada forma de fallar termina en rojo
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("grupos", ["1", "2", "3"])
def test_una_prueba_que_falla_pone_el_paso_en_rojo_y_sale_en_el_resumen(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    grupos: str,
) -> None:
    raiz = proyecto(
        {"tests/test_a.py": VERDE, "tests/test_b.py": VERDE, "tests/test_rota.py": ROTA}
    )

    assert correr(raiz, tmp_path / "salida", "--grupos", grupos) == 1

    antes, resumen = capsys.readouterr().out.split("===== Resumen =====")
    assert "FAILED tests/test_rota.py::test_rota - AssertionError: a propósito" in resumen
    assert "pytest terminó con código 1" in resumen
    assert "prueba(s) fallaron" not in resumen  # pytest ya las lista
    # La salida del grupo que falla, con su traza, se imprime antes del resumen.
    assert ">   " in antes and "def test_rota():" in antes


def test_en_github_solo_se_pliega_lo_verde(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_rota.py": ROTA})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    salida = capsys.readouterr().out
    # Los grupos se imprimen según terminan: se mira cada bloque plegado, no su orden.
    plegados = re.findall(r"::group::.*?::endgroup::", salida, re.DOTALL)
    assert len(plegados) == 1  # sólo el verde se pliega
    assert "def test_rota():" not in plegados[0]


def test_una_prueba_que_falla_es_rojo_aunque_pytest_salga_con_0(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    conftest = "def pytest_sessionfinish(session):\n    session.exitstatus = 0\n"
    raiz = proyecto({"tests/conftest.py": conftest, "tests/test_rota.py": ROTA})

    assert correr(raiz, tmp_path / "salida") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "1 prueba(s) fallaron: tests/test_rota.py::test_rota" in resumen


def test_un_error_en_una_fixture_sale_en_el_resumen(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    contenido = (
        "import pytest\n\n\n@pytest.fixture\ndef rota():\n    raise RuntimeError('sin base')\n\n\n"
        "def test_con_fixture(rota):\n    pass\n"
    )
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_f.py": contenido})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "ERROR tests/test_f.py::test_con_fixture - RuntimeError: sin base" in resumen


def test_un_grupo_muerto_por_senal_pone_el_paso_en_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    contenido = (
        "import os\nimport signal\n\n\ndef test_antes():\n    pass\n\n\n"
        "def test_mata_el_proceso():\n    os.kill(os.getpid(), signal.SIGKILL)\n"
    )
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_muere.py": contenido})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "murió por la señal SIGKILL" in resumen
    assert "estaba corriendo tests/test_muere.py::test_mata_el_proceso" in resumen


def test_un_grupo_que_no_arranca_pone_el_paso_en_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    conftest = (
        "import os\n\nif os.environ.get('TEST_DATABASE_URL', '').endswith('_2'):\n"
        "    raise RuntimeError('este grupo no arranca')\n"
    )
    raiz = proyecto(
        {"tests/conftest.py": conftest, "tests/test_a.py": VERDE, "tests/test_b.py": VERDE}
    )

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "Grupo 2 de 2: FALLÓ — pytest terminó con código 4" in resumen
    assert "este grupo no arranca" in resumen  # el porqué, también al final


def test_una_base_que_no_se_puede_crear_pone_el_paso_en_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    def sin_base(raiz: Path, nombre_grupo: str) -> str:
        raise guion.Fallo(f"no se pudo crear la base del grupo {nombre_grupo}")

    raiz = proyecto({"tests/test_a.py": VERDE})

    assert correr(raiz, tmp_path / "salida", preparar_base=sin_base) == 1
    assert "no se pudo crear la base del grupo 1" in capsys.readouterr().out


def test_una_migracion_que_falla_es_rojo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """La base «se crea» (conexión falsa: no queda ninguna) y Alembic, el de verdad, falla."""

    class Conexion:
        async def execute(self, orden: str) -> None:
            assert orden.startswith('CREATE DATABASE "')

        async def close(self) -> None:
            pass

    async def conectar(*argumentos: Any, **opciones: Any) -> Conexion:
        return Conexion()

    monkeypatch.setattr(asyncpg, "connect", conectar)

    with pytest.raises(guion.Fallo, match="no se pudo migrar la base"):
        guion.preparar_base(tmp_path, "1")  # sin `alembic.ini`


def test_la_base_de_verdad_inalcanzable_es_un_fallo_con_su_mensaje(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from app.core.config import settings

    monkeypatch.setattr(
        settings, "TEST_DATABASE_URL", "postgresql+asyncpg://carta:x@127.0.0.1:1/carta_test"
    )
    with pytest.raises(guion.Fallo, match="no se pudo crear la base"):
        guion.preparar_base(RAIZ, "1")


def test_un_error_al_recoger_pone_el_paso_en_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_mal.py": "import no_existe_este\n"})

    assert correr(raiz, tmp_path / "salida") == 1
    assert "no pudo recoger las pruebas" in capsys.readouterr().out


def test_sin_ninguna_prueba_es_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({"tests/test_vacio.py": "X = 1\n"})

    assert correr(raiz, tmp_path / "salida") == 1
    assert "no recogió" in capsys.readouterr().out


def test_un_grupo_con_cero_pruebas_es_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    contenido = (
        "import os\nimport pytest\n\nif os.environ.get('TEST_DATABASE_URL', '').endswith(('_1', '_2')):\n"
        "    pytest.skip('sólo se salta dentro de un grupo', allow_module_level=True)\n\n\n"
        "def test_x():\n    pass\n"
    )
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_s.py": contenido})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "no corrió ninguna prueba" in resumen
    assert "faltan 1" in resumen


def test_una_prueba_que_el_grupo_no_corre_es_rojo_aunque_pytest_salga_con_0(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """El caso silencioso: todo «en verde», pero una prueba se quedó fuera."""
    conftest = (
        "import os\n\n\ndef pytest_collection_modifyitems(config, items):\n"
        "    if config.getoption('collectonly'):\n        return\n"
        "    items[:] = [i for i in items if 'test_dos' not in i.nodeid]\n"
    )
    raiz = proyecto(
        {"tests/conftest.py": conftest, "tests/test_a.py": VERDE, "tests/test_b.py": VERDE}
    )

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "faltan 1 prueba(s) que pytest recogió: tests/test_a.py::test_dos" in resumen
    assert "recogidas 4 · corridas 2" in resumen


def test_salir_a_media_corrida_con_codigo_0_es_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    contenido = (
        "import pytest\n\n\ndef test_sale():\n    pytest.exit('me voy', returncode=0)\n\n\n"
        "def test_nunca_corre():\n    pass\n"
    )
    raiz = proyecto({"tests/test_sale.py": contenido})

    assert correr(raiz, tmp_path / "salida") == 1
    assert "test_nunca_corre" in capsys.readouterr().out.split("===== Resumen =====")[1]


def test_el_resumen_lee_el_ultimo_bloque_de_pytest_y_solo_los_fallos() -> None:
    salida = (
        "short test summary info\nFAILED de_adentro::test_x\n"
        "ERROR    carta:menu.py:1 un log capturado\n"
        "=== short test summary info ===\nFAILED tests/a.py::t - x\nERROR tests/b.py::t - y\n"
        "2 failed in 1s\n"
    )

    assert guion.resumen_de_pytest(salida) == [
        "FAILED tests/a.py::t - x",
        "ERROR tests/b.py::t - y",
    ]
    assert guion.resumen_de_pytest("Fatal Python error: Segmentation fault") == []


# ---------------------------------------------------------------------------
# Lo que corre solo
# ---------------------------------------------------------------------------


def test_lo_que_no_aguanta_compania_corre_solo_y_al_final(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(guion, "EN_SOLITARIO", {"tests/test_c.py": "plazos"})
    raiz = proyecto({f"tests/test_{letra}.py": VERDE for letra in "abc"})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 0

    salida = capsys.readouterr().out
    assert "recogidas 6 · corridas 6" in salida
    assert "En solitario · 1 archivo(s) · 2 pruebas" in salida
    assert salida.index("Grupo 2 de 2") < salida.index("En solitario ·")


def test_una_entrada_de_la_lista_en_solitario_que_ya_no_existe_es_rojo(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(guion, "EN_SOLITARIO", {"tests/test_renombrado.py": "plazos"})
    raiz = proyecto({"tests/test_a.py": VERDE})

    assert correr(raiz, tmp_path / "salida") == 1
    assert "tests/test_renombrado.py" in capsys.readouterr().out


def test_toda_la_lista_en_solitario_existe() -> None:
    assert "tests/integration/test_avisos_dos_workers.py" in LISTA_EN_SOLITARIO
    for ruta, motivo in LISTA_EN_SOLITARIO.items():
        assert (RAIZ / ruta).is_file(), ruta
        assert motivo


async def test_una_espera_de_candado_en_otra_base_no_cuenta() -> None:
    """Lo que permite correr esos archivos en compañía: el ayudante de las pruebas de carreras
    mira sólo su base. La espera «de fuera» es un candado consultivo en `postgres`."""
    servidor = make_url(url_de_pruebas()).set(drivername="postgresql", database="postgres")
    url = servidor.render_as_string(hide_password=False)
    llave = secrets.randbits(62)
    duena, rival = await asyncpg.connect(url), await asyncpg.connect(url)
    try:
        await duena.execute("SELECT pg_advisory_lock($1)", llave)
        espera = rival.execute("SELECT pg_advisory_lock($1)", llave, timeout=10)
        tarea = asyncio.ensure_future(espera)
        while not await duena.fetchval("SELECT count(*) FROM pg_locks WHERE NOT granted"):
            await asyncio.sleep(0.02)

        with pytest.raises(AssertionError, match="nadie esperó el candado"):
            await alguien_espera_un_candado(plazo=0.3)

        await duena.execute("SELECT pg_advisory_unlock($1)", llave)
        await tarea
    finally:
        await duena.close()
        await rival.close()


# ---------------------------------------------------------------------------
# El reparto
# ---------------------------------------------------------------------------


def test_el_reparto_pone_cada_archivo_en_un_solo_grupo_y_equilibra_por_tiempo(
    tmp_path: Path,
) -> None:
    tiempos = {"a": 100.0, "b": 60.0, "c": 50.0, "d": 40.0, "e": 30.0, "f": 20.0}

    grupos = guion.repartir(list(tiempos), tiempos, 3)

    assert sorted(a for g in grupos for a in g) == sorted(tiempos)
    assert sorted(sum(tiempos[a] for a in g) for g in grupos) == [90.0, 100.0, 110.0]
    assert grupos == guion.repartir(list(reversed(tiempos)), tiempos, 3)  # sin azar


def test_un_archivo_sin_dato_pesa_segun_su_tamano(tmp_path: Path) -> None:
    (tmp_path / "medido.py").write_text("x" * 1000, encoding="utf-8")
    (tmp_path / "nuevo.py").write_text("x" * 3000, encoding="utf-8")

    pesos = guion.pesar(tmp_path, ["medido.py", "nuevo.py"], {"medido.py": 10.0})

    assert pesos == {"medido.py": 10.0, "nuevo.py": 30.0}
    assert guion.pesar(tmp_path, ["nuevo.py"], {}) == {"nuevo.py": 3000.0}


def test_guardar_tiempos_escribe_uno_por_archivo(
    proyecto: Callable[..., Path], tmp_path: Path
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_b.py": VERDE})
    destino = tmp_path / "tiempos.json"

    assert correr(raiz, tmp_path / "salida", "--guardar-tiempos", str(destino)) == 0

    tiempos = json.loads(destino.read_text(encoding="utf-8"))
    assert sorted(tiempos) == ["tests/test_a.py", "tests/test_b.py"]
    assert all(segundos >= 0 for segundos in tiempos.values())


def test_en_rojo_no_se_guardan_tiempos(proyecto: Callable[..., Path], tmp_path: Path) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_rota.py": ROTA})
    destino = tmp_path / "tiempos.json"

    assert correr(raiz, tmp_path / "salida", "--guardar-tiempos", str(destino)) == 1
    assert not destino.exists()


@pytest.mark.parametrize(
    ("argumentos", "mensaje"),
    [
        (["--guardar-tiempos", "tests/test_a.py"], "escribe un .json y sobrescribiría"),
        (["tests/test_a.py::test_uno"], "uv run pytest ruta::prueba"),
        (["--plazo", "0"], "--plazo debe ser mayor que 0"),
        (["--grupos", "0"], "--grupos debe ser 1 o más"),
        (["--parte", "3/2"], "se esperaba K/N"),
        (["--parte", "0/2"], "se esperaba K/N"),
        (["--parte", "1/2", "tests"], "--parte reparte la suite entera"),
        (["--reunir", "partes", "--parte", "1/2"], "--reunir sólo junta informes"),
        (["--parte", "1/2", "--guardar-tiempos"], "--guardar-tiempos necesita la suite entera"),
    ],
    ids=[
        "destino_no_json",
        "prueba_suelta",
        "plazo_cero",
        "cero_grupos",
        "parte_de_mas",
        "parte_cero",
        "parte_con_rutas",
        "reunir_con_parte",
        "parte_con_guardar_tiempos",
    ],
)
def test_el_uso_incorrecto_sale_con_2_sin_tocar_nada(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    argumentos: list[str],
    mensaje: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE})
    # Si la guarda faltara, `--guardar-tiempos` sin destino escribiría la tabla de verdad.
    tabla = tmp_path / "tiempos.json"
    monkeypatch.setattr(guion, "TIEMPOS", tabla)

    with pytest.raises(SystemExit) as salida:
        correr(raiz, tmp_path / "salida", *argumentos)

    assert salida.value.code == 2
    assert mensaje in capsys.readouterr().err
    assert not tabla.exists()
    assert (raiz / "tests" / "test_a.py").read_text(encoding="utf-8") == VERDE


@pytest.mark.parametrize(
    ("grupos", "veces"), [("4", 1), ("2", 2), ("8", 1)], ids=["cuatro", "dos", "ocho"]
)
def test_con_menos_grupos_cada_uno_tiene_mas_plazo(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    grupos: str,
    veces: int,
) -> None:
    plazos: list[float] = []
    original = guion.correr_a_la_vez

    def anotar(raiz: Path, tanda: list[guion.Grupo], cobertura: bool, plazo: float) -> None:
        plazos.append(plazo)
        original(raiz, tanda, cobertura, plazo)

    monkeypatch.setattr(guion, "correr_a_la_vez", anotar)
    monkeypatch.setattr(guion, "EN_SOLITARIO", {"tests/test_solo.py": "plazos"})
    raiz = proyecto({f"tests/test_{n}.py": VERDE for n in [*"abcdefgh", "solo"]})

    assert correr(raiz, tmp_path / "salida", "--grupos", grupos) == 0
    assert plazos == [guion.PLAZO_GRUPO_S * veces, guion.PLAZO_SOLITARIO_S]


# ---------------------------------------------------------------------------
# Un grupo colgado y una corrida interrumpida
# ---------------------------------------------------------------------------

# Una prueba que lanza un hijo (como los uvicorn de la suite), anota su pid y no termina.
COLGADA = """
import pathlib, signal, subprocess, sys, time

def test_antes():
    pass

def test_cuelga():
    {sordo}hijo = subprocess.Popen([sys.executable, "-c", {hijo!r}])
    pathlib.Path("hijo.pid").write_text(str(hijo.pid))
    try:
        time.sleep(120)
    finally:
        pathlib.Path("desmontado").touch()
"""
SORDO = "signal.signal(signal.SIGINT, signal.SIG_IGN); "


def colgada(*, sordo: bool) -> str:
    codigo = "import signal, time; " + (SORDO if sordo else "") + "time.sleep(120)"
    return COLGADA.format(sordo=SORDO if sordo else "", hijo=codigo)


def sigue_vivo(pid: int) -> bool:
    try:
        estado = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    except FileNotFoundError:
        return False
    return estado.rpartition(") ")[2][:1] != "Z"  # muerto sin recoger no cuenta


def hasta(condicion: Callable[[], bool], plazo: float = 20.0) -> None:
    limite = time.monotonic() + plazo
    while not condicion():
        assert time.monotonic() < limite, "no ocurrió a tiempo"
        time.sleep(0.05)


@pytest.mark.parametrize("sordo", [False, True], ids=["atiende_sigint", "ignora_sigint"])
def test_un_grupo_colgado_se_detiene_imprime_su_salida_y_es_rojo(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
    sordo: bool,
) -> None:
    monkeypatch.setattr(guion, "_GRACIA_S", 1.0)
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_cuelga.py": colgada(sordo=sordo)})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2", "--plazo", "15") == 1

    antes, resumen = capsys.readouterr().out.split("===== Resumen =====")
    assert "pasó su plazo de 15 s y se detuvo" in resumen
    assert "última prueba anotada: tests/test_cuelga.py::test_cuelga (sin terminar)" in resumen
    bloque = antes.split("===== Grupo 1 de 2")[1]  # su salida, aunque muriera sin vaciar búfer
    assert "\n." in bloque
    assert ("KeyboardInterrupt" in bloque) is not sordo  # pytest dice dónde estaba
    hijo = int((raiz / "hijo.pid").read_text(encoding="utf-8"))
    hasta(lambda: not sigue_vivo(hijo), 5)  # tampoco queda lo que el grupo lanzó
    assert (raiz / "desmontado").exists() is not sordo


@pytest.mark.parametrize("sordo", [False, True], ids=["atiende_sigint", "ignora_sigint"])
def test_una_corrida_interrumpida_dice_por_donde_iba_y_no_deja_procesos(
    proyecto: Callable[..., Path], tmp_path: Path, sordo: bool
) -> None:
    """Como al cancelar el trabajo en la CI: SIGTERM al guion, en un proceso aparte."""
    raiz = proyecto({"tests/test_cuelga.py": colgada(sordo=sordo)})
    conductor = (
        "import signal, sys\n"
        "from pathlib import Path\n"
        "from scripts import pruebas_en_grupos as g\n"
        "g.EN_SOLITARIO = {}\n"
        "signal.signal(signal.SIGTERM, g._interrumpir)\n"
        f"sys.exit(g.main(['--carpeta', {str(tmp_path / 'salida')!r}], raiz=Path({str(raiz)!r}),\n"
        f"                preparar_base=lambda r, n: {BASE_FALSA!r}))\n"
    )
    proceso = subprocess.Popen(
        [sys.executable, "-c", conductor],
        cwd=RAIZ,
        env={k: v for k, v in os.environ.items() if k != guion.VARIABLE_REGISTRO},
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        hasta((raiz / "hijo.pid").exists)
        proceso.send_signal(signal.SIGTERM)
        salida, _ = proceso.communicate(timeout=20)
    finally:
        proceso.kill()

    assert proceso.returncode == 1
    assert "Grupo 1 de 1: interrumpido" in salida
    assert "última prueba anotada: tests/test_cuelga.py::test_cuelga (sin terminar)" in salida
    assert "interrumpido antes de terminar" in salida
    # La salida se imprime **después** de detenerlo: trae dónde dice pytest que estaba.
    assert ("!! KeyboardInterrupt" in salida) is not sordo
    hijo = int((raiz / "hijo.pid").read_text(encoding="utf-8"))
    hasta(lambda: not sigue_vivo(hijo), 5)
    assert (raiz / "desmontado").exists() is not sordo  # SIGINT deja correr el desmontaje


# ---------------------------------------------------------------------------
# Cobertura combinada
# ---------------------------------------------------------------------------


def test_la_cobertura_de_los_grupos_se_suma_y_cuenta_lo_que_nadie_importo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    modulo = "def uno():\n    return 1\n\n\ndef dos():\n    return 2\n"
    raiz = proyecto(
        {
            "app/__init__.py": "",
            "app/modulo.py": modulo,
            "app/nadie_lo_importa.py": "A = 1\nB = 2\n",
            "tests/test_a.py": "from app.modulo import uno\n\n\ndef test_uno():\n    assert uno()\n",
            "tests/test_b.py": "from app.modulo import dos\n\n\ndef test_dos():\n    assert dos()\n",
        }
    )

    assert correr(raiz, tmp_path / "salida", "--grupos", "2", "--cobertura") == 0

    tabla = capsys.readouterr().out.split("===== Cobertura combinada =====")[1]
    # `modulo.py` queda completo sólo si se suman los dos grupos (--skip-covered lo oculta) y el
    # que nadie importa sigue contando: 4 de 6 sentencias cubiertas.
    assert "app/modulo.py" not in tabla
    assert "app/nadie_lo_importa.py" in tabla
    total = next(linea for linea in tabla.splitlines() if linea.startswith("TOTAL"))
    assert total.split()[1:] == ["6", "2", "67%"]


PROYECTO_MINIMO = {
    "app/__init__.py": "",
    "app/modulo.py": "def uno():\n    return 1\n",
    "tests/test_a.py": "from app.modulo import uno\n\n\ndef test_uno():\n    assert uno()\n",
    "tests/test_b.py": "def test_dos():\n    pass\n",
}

# Al cerrar, cada grupo cuyo nombre esté en `GRUPOS` estropea su archivo de cobertura.
ESTROPEAR = """
import os, pathlib

def pytest_unconfigure(config):
    datos = os.environ.get("COVERAGE_FILE", "")
    if not config.getoption("collectonly") and pathlib.Path(datos).parent.name in {grupos}:
        {accion}
"""


@pytest.mark.parametrize(
    ("grupos", "accion", "mensajes"),
    [
        (
            ("grupo_2",),
            "pathlib.Path(datos).unlink()",
            ["Grupo 2 de 2: FALLÓ — no dejó archivo de cobertura"],
        ),
        (
            ("grupo_1", "grupo_2"),
            "pathlib.Path(datos).unlink()",
            ["!! ningún grupo dejó cobertura"],
        ),
        (
            ("grupo_2",),
            "pathlib.Path(datos).write_text('basura')",
            ["!! la cobertura de algún grupo no se pudo leer"],
        ),
    ],
    ids=["un_grupo_sin_datos", "ninguno_con_datos", "datos_ilegibles"],
)
def test_una_cobertura_incompleta_es_rojo(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    grupos: tuple[str, ...],
    accion: str,
    mensajes: list[str],
) -> None:
    conftest = ESTROPEAR.format(grupos=grupos, accion=accion)
    raiz = proyecto({**PROYECTO_MINIMO, "tests/conftest.py": conftest})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2", "--cobertura") == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    for mensaje in mensajes:
        assert mensaje in resumen


def test_un_coverage_que_falla_es_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({**PROYECTO_MINIMO, ".coveragerc": "[report]\nfail_under = 100\n"})
    (raiz / "app" / "nadie.py").write_text("A = 1\n", encoding="utf-8")

    assert correr(raiz, tmp_path / "salida", "--grupos", "2", "--cobertura") == 1
    assert "!! coverage report falló" in capsys.readouterr().out


def test_la_cobertura_de_la_suite_cuenta_tambien_tras_saltar_de_greenlet() -> None:
    """`sysmon` no pierde líneas al saltar de greenlet; el trazador las pierde sin `greenlet`."""
    proyecto_toml = tomllib.loads((RAIZ / "pyproject.toml").read_text(encoding="utf-8"))

    cobertura = proyecto_toml["tool"]["coverage"]["run"]
    assert (cobertura["core"], cobertura["concurrency"]) == ("sysmon", ["thread"])


# ---------------------------------------------------------------------------
# Las partes: una máquina cada una, y quien las junta (T-4.74)
# ---------------------------------------------------------------------------


def en_partes(raiz: Path, tmp_path: Path, de: int, *argumentos: str) -> list[int]:
    """Corre las `de` partes, cada una en su carpeta bajo `partes/`."""
    return [
        correr(raiz, tmp_path / "partes" / str(n), "--parte", f"{n}/{de}", *argumentos)
        for n in range(1, de + 1)
    ]


def reunir(raiz: Path, tmp_path: Path) -> int:
    partes = str(tmp_path / "partes")
    return correr(raiz, tmp_path / "junta", "--reunir", partes)


def informe(tmp_path: Path, parte: int) -> dict[str, Any]:
    ruta = tmp_path / "partes" / str(parte) / guion.INFORME_DE_PARTE
    return json.loads(ruta.read_text(encoding="utf-8"))


def rehacer(tmp_path: Path, parte: int, **cambios: object) -> None:
    ruta = tmp_path / "partes" / str(parte) / guion.INFORME_DE_PARTE
    ruta.write_text(json.dumps({**informe(tmp_path, parte), **cambios}), encoding="utf-8")


def test_las_partes_se_reparten_la_suite_entera_y_la_junta_cuadra_por_id(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({f"tests/test_{letra}.py": VERDE for letra in "abcde"})

    assert en_partes(raiz, tmp_path, 2) == [0, 0]
    assert reunir(raiz, tmp_path) == 0

    uno, dos = informe(tmp_path, 1), informe(tmp_path, 2)
    assert uno["recogidas"] == dos["recogidas"] and len(uno["recogidas"]) == 10
    assert uno["corridas"] and dos["corridas"]
    assert sorted(uno["corridas"] + dos["corridas"]) == sorted(uno["recogidas"])
    assert "recogidas 10 · corridas 10" in capsys.readouterr().out


def test_lo_que_corre_solo_va_en_una_sola_parte(
    proyecto: Callable[..., Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(guion, "EN_SOLITARIO", {"tests/test_c.py": "plazos"})
    raiz = proyecto({f"tests/test_{letra}.py": VERDE for letra in "abc"})

    assert en_partes(raiz, tmp_path, 2) == [0, 0]
    assert reunir(raiz, tmp_path) == 0


def test_una_parte_con_una_prueba_rota_pone_en_rojo_la_parte_y_la_junta(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_rota.py": ROTA})

    assert sorted(en_partes(raiz, tmp_path, 2)) == [0, 1]
    capsys.readouterr()

    assert reunir(raiz, tmp_path) == 1
    assert "terminó en rojo" in capsys.readouterr().out


def test_sin_una_de_las_partes_la_junta_es_roja(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE, "tests/test_b.py": VERDE})
    assert correr(raiz, tmp_path / "partes" / "1", "--parte", "1/2") == 0
    capsys.readouterr()

    assert reunir(raiz, tmp_path) == 1

    salida = capsys.readouterr().out
    assert "llegaron 1/2" in salida
    assert "faltan 2 prueba(s) que se recogieron" in salida


def test_sin_ningun_informe_la_junta_es_roja(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({"tests/test_a.py": VERDE})
    (tmp_path / "partes").mkdir()

    assert reunir(raiz, tmp_path) == 1
    assert "no hay ningún parte.json" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("campo", "mensaje"),
    [
        ("corridas", "faltan 1 prueba(s) que se recogieron"),
        ("recogidas", "las partes no recogieron las mismas pruebas"),
    ],
)
def test_una_prueba_que_ninguna_parte_corrio_o_recogio_es_rojo(
    proyecto: Callable[..., Path],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    campo: str,
    mensaje: str,
) -> None:
    raiz = proyecto({f"tests/test_{letra}.py": VERDE for letra in "abcd"})
    assert en_partes(raiz, tmp_path, 2) == [0, 0]
    rehacer(tmp_path, 2, **{campo: informe(tmp_path, 2)[campo][:-1]})
    capsys.readouterr()

    assert reunir(raiz, tmp_path) == 1
    assert mensaje in capsys.readouterr().out


def test_una_prueba_que_corrio_en_dos_partes_es_rojo(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto({f"tests/test_{letra}.py": VERDE for letra in "abcd"})
    assert en_partes(raiz, tmp_path, 2) == [0, 0]
    repetida = informe(tmp_path, 1)["corridas"][0]
    rehacer(tmp_path, 2, corridas=[*informe(tmp_path, 2)["corridas"], repetida])
    capsys.readouterr()

    assert reunir(raiz, tmp_path) == 1
    assert "sobran 1 prueba(s) sobre las recogidas" in capsys.readouterr().out


def test_el_informe_de_una_parte_dice_lo_que_de_verdad_corrio(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # `pytest.exit` con 0 deja sin correr lo que sigue: recogido no es corrido.
    corta = (
        "import pytest\n\n\ndef test_corta():\n    pytest.exit('basta', returncode=0)\n\n\n"
        "def test_nunca():\n    pass\n"
    )
    raiz = proyecto({"tests/test_a.py": corta})

    assert en_partes(raiz, tmp_path, 1) == [1]
    hecho = informe(tmp_path, 1)
    assert "tests/test_a.py::test_nunca" in hecho["recogidas"]
    assert "tests/test_a.py::test_nunca" not in hecho["corridas"]

    # Aunque el informe dijera que la parte quedó bien, la junta echa de menos lo que no corrió.
    rehacer(tmp_path, 1, codigo=0)
    capsys.readouterr()
    assert reunir(raiz, tmp_path) == 1
    assert "faltan" in capsys.readouterr().out


def test_la_cobertura_de_las_partes_se_suma(
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = proyecto(
        {
            "app/__init__.py": "",
            "app/modulo.py": "def uno():\n    return 1\n\n\ndef dos():\n    return 2\n",
            "tests/test_a.py": "from app.modulo import uno\n\n\ndef test_uno():\n    assert uno()\n",
            "tests/test_b.py": "from app.modulo import dos\n\n\ndef test_dos():\n    assert dos()\n",
        }
    )
    assert en_partes(raiz, tmp_path, 2, "--cobertura") == [0, 0]
    capsys.readouterr()

    assert reunir(raiz, tmp_path) == 0
    tabla = capsys.readouterr().out.split("===== Cobertura combinada =====")[1]
    total = next(linea for linea in tabla.splitlines() if linea.startswith("TOTAL"))
    assert total.split()[1:] == ["4", "0", "100%"]

    (tmp_path / "partes" / "2" / "cobertura_total").unlink()
    assert reunir(raiz, tmp_path) == 1
    assert "alguna parte no dejó su cobertura" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# La CI usa el guion y la regla de `master` sigue encontrando sus trabajos
# ---------------------------------------------------------------------------


# Trabajos que ya existen en la CI y que la regla de `master` todavía no exige: los añade Calvin en el panel (T-4.34).
SIN_EXIGIR_TODAVIA = {"Guiones de Chromium (verificar-*)", "Guiones de WebKit (verificar-*)"}
# Las partes de un trabajo exigido: no se exigen una a una porque el que lleva el nombre las mira.
PARTES_DE_UN_EXIGIDO = {"Pruebas, parte ${{ matrix.parte }} de 2"}
NOMBRE_DE_LA_PUERTA = "Lint, tipos, pruebas y auditoría"


def _ci() -> dict[str, Any]:
    return yaml.safe_load((RAIZ / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))


def test_la_ci_corre_el_guion_con_cobertura_y_no_cambia_ningun_nombre_de_trabajo() -> None:
    ci = _ci()
    partes = ci["jobs"]["pruebas"]
    ordenes = [p["run"] for p in partes["steps"] if "pruebas_en_grupos.py" in p.get("run", "")]
    assert ordenes == [
        "uv run python scripts/pruebas_en_grupos.py --cobertura --parte ${{ matrix.parte }}/2"
        ' --carpeta "${RUNNER_TEMP}/parte"'
    ]
    assert partes["strategy"]["matrix"]["parte"] == [1, 2]
    assert partes["strategy"]["fail-fast"] is False
    assert ci["env"]["ENTORNO"] == "pruebas"
    # Un grupo colgado y el solitario detrás se cortan antes de que GitHub corte el trabajo, con
    # 120 s para todo lo demás.
    limite = partes["timeout-minutes"] * 60
    assert guion.PLAZO_GRUPO_S + guion.PLAZO_SOLITARIO_S + 120 <= limite

    regla = json.loads(
        (RAIZ / ".github" / "rulesets" / "master-protegida.json").read_text(encoding="utf-8")
    )
    exigidos = {
        c["context"]
        for r in regla["rules"]
        if r["type"] == "required_status_checks"
        for c in r["parameters"]["required_status_checks"]
    }
    nombres = {trabajo["name"] for trabajo in ci["jobs"].values()}
    assert nombres == exigidos | SIN_EXIGIR_TODAVIA | PARTES_DE_UN_EXIGIDO
    # La excepción se borra el día que la regla lo exija.
    assert not (exigidos & SIN_EXIGIR_TODAVIA)


# Lo que sólo corre en la parte 1, con su orden entera: un `if` que nunca se cumple, una orden
# borrada o un `|| true` dejarían el trabajo exigido en verde sin haberlo comprobado.
SOLO_EN_LA_PARTE_1 = {
    "ruff check": "uv run ruff check .",
    "ruff format --check": "uv run ruff format --check .",
    "mypy (app y scripts)": "uv run mypy",
    "app/services no importa FastAPI ni Starlette (regla dura 2)": """\
mkdir -p app/services
# Sólo sentencias de importación, no texto en comentarios o docstrings.
con_framework="$(grep -rlE --include='*.py' '^\\s*(from|import)\\s+(fastapi|starlette)\\b' app/services/ | wc -l)"
if [ "$con_framework" -ne 0 ]; then
  echo "::error::app/services/ importa fastapi o starlette en $con_framework archivo(s):"
  grep -rlE --include='*.py' '^\\s*(from|import)\\s+(fastapi|starlette)\\b' app/services/
  exit 1
fi
""",
}


def test_lint_tipos_y_la_regla_2_corren_en_la_parte_1_tal_cual() -> None:
    pasos = [p for p in _ci()["jobs"]["pruebas"]["steps"] if p.get("name") in SOLO_EN_LA_PARTE_1]
    assert [p["name"] for p in pasos] == list(SOLO_EN_LA_PARTE_1)
    for paso in pasos:
        assert paso == {
            "name": paso["name"],
            "if": "matrix.parte == 1",
            "run": SOLO_EN_LA_PARTE_1[paso["name"]],
        }, paso["name"]


def test_el_trabajo_exigido_corre_siempre_y_es_rojo_si_alguna_parte_no_quedo_bien() -> None:
    """Para la regla de `master`, un trabajo saltado por `needs` cuenta como pasado: el que lleva
    el nombre exigido corre siempre y es él quien mira a sus partes (T-4.74)."""
    ci = _ci()
    puerta = ci["jobs"]["calidad"]
    assert puerta["name"] == NOMBRE_DE_LA_PUERTA
    assert puerta["needs"] == ["pruebas"]
    assert puerta["if"] == "${{ always() }}"
    primero = puerta["steps"][0]
    assert primero["env"]["RESULTADO"] == "${{ needs.pruebas.result }}"
    assert 'test "$RESULTADO" = "success"' in primero["run"]
    # Y junta lo que corrió cada parte.
    ordenes = [p["run"] for p in puerta["steps"] if "pruebas_en_grupos.py" in p.get("run", "")]
    # La orden completa: con un `|| true` detrás, la junta no pondría nada en rojo.
    assert ordenes == [
        'uv run python scripts/pruebas_en_grupos.py --reunir "${RUNNER_TEMP}/partes"'
    ]
    for trabajo in (puerta, ci["jobs"]["pruebas"]):
        assert "continue-on-error" not in trabajo
        assert not any("continue-on-error" in p for p in trabajo["steps"])
    assert not any("if" in p for p in puerta["steps"])


@pytest.mark.parametrize(
    "resultado",
    ["failure", "cancelled", "skipped", ""],
    ids=["fallo", "cancelada", "saltada", "sin"],
)
def test_la_puerta_de_la_ci_falla_con_cualquier_resultado_que_no_sea_exito(resultado: str) -> None:
    guion_de_shell = _ci()["jobs"]["calidad"]["steps"][0]["run"]

    def salida(valor: str) -> int:
        return subprocess.run(
            ["bash", "-eo", "pipefail", "-c", guion_de_shell],
            env={**os.environ, "RESULTADO": valor},
            capture_output=True,
        ).returncode

    assert salida(resultado) != 0
    assert salida("success") == 0


def test_el_trabajo_de_webkit_corre_los_guiones_en_webkit_y_nada_lo_anula() -> None:
    # T-4.51: la regla de `master` no lo exige, así que un trabajo apagado pasaría inadvertido.
    ci = yaml.safe_load((RAIZ / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    trabajo = ci["jobs"]["guiones-webkit"]
    assert trabajo["env"]["MOTOR"] == "webkit"
    pasos = [
        p
        for p in trabajo["steps"]
        if p.get("run", "").strip() == "node frontend/scripts/verificar-todo.mjs"
    ]
    assert len(pasos) == 1
    for donde in (trabajo, pasos[0]):
        assert "if" not in donde
        assert "continue-on-error" not in donde
    # Ni otro `MOTOR` en el paso que tape el del trabajo.
    assert pasos[0].get("env", {}).get("MOTOR", "webkit") == "webkit"


# ---------------------------------------------------------------------------
# Los paquetes de apt de WebKit: lo guardado, lo que falla y lo que se vuelve a guardar (T-4.74)
# ---------------------------------------------------------------------------

# Órdenes de mentira. Un `.deb` es un archivo con «paquete versión arquitectura»; uno que dice
# `roto` no se puede ni leer. `instalado` es el dpkg del corredor.
FALSOS = {
    "npm": """mkdir -p "$RUNNER_TEMP/playwright/node_modules/.bin"
printf '#!/bin/sh\\nexit 0\\n' > "$RUNNER_TEMP/playwright/node_modules/.bin/playwright"
chmod +x "$RUNNER_TEMP/playwright/node_modules/.bin/playwright" """,
    "sudo": 'if [ "$1" = tee ]; then cat > /dev/null; else exec "$@"; fi',
    "timeout": 'shift 2; exec "$@"',
    "apt-get": "exit 0",
    "dpkg": """[ "$1" = -i ] || exit 0
shift
fallo=0
for deb; do
  read -r paquete version arq < "$deb"
  if [ "$paquete" = roto ]; then fallo=1; else echo "$paquete:$arq $version" >> "$INSTALADO"; fi
done
exit $fallo""",
    "dpkg-deb": """read -r paquete version arq < "$2"
[ "$paquete" != roto ] || exit 2
case "$3" in Package) echo "$paquete";; Version) echo "$version";; *) echo "$arq";; esac""",
    "dpkg-query": """version="$(grep "^$4 " "$INSTALADO" | tail -1 | cut -d' ' -f2)"
[ -n "$version" ] || exit 1
printf 'installed %s' "$version" """,
    # `install-deps`: deja cada paquete de `ESPEJO` en su versión y baja el que no la tenía.
    "node": """echo llamado >> "$LLAMADAS"
while read -r paquete version arq; do
  grep -qx "$paquete:$arq $version" "$INSTALADO" && continue
  echo "$paquete $version $arq" > "$ARCHIVOS/$paquete.deb"
  echo "$paquete:$arq $version" >> "$INSTALADO"
done < "$ESPEJO" """,
}
ESPEJO = "libuno 2.0 amd64\nlibdos 1.0 all\nlibtres 3.0 amd64\n"


def _paso_de_webkit() -> dict[str, Any]:
    pasos = _ci()["jobs"]["guiones-webkit"]["steps"]
    return next(p for p in pasos if p.get("id") == "webkit")


def _correr_paso_de_webkit(
    tmp_path: Path, guardado: dict[str, str]
) -> tuple[dict[str, str], str, bool]:
    """Corre el paso con órdenes falsas. Devuelve lo que queda en la carpeta que se guarda, la
    salida del paso (`guardar=…`) y si se fue al espejo."""
    falsos, guardados, archivos = (tmp_path / n for n in ("bin", "paquetes-webkit", "archivos"))
    for carpeta in (falsos, guardados, archivos):
        carpeta.mkdir()
    for nombre, cuerpo in FALSOS.items():
        (falsos / nombre).write_text(f"#!/bin/sh\n{cuerpo}\n", encoding="utf-8")
        (falsos / nombre).chmod(0o755)
    for nombre, linea in guardado.items():
        (guardados / nombre).write_text(linea + "\n", encoding="utf-8")
    (tmp_path / "instalado").touch()
    (tmp_path / "espejo").write_text(ESPEJO, encoding="utf-8")
    orden = _paso_de_webkit()["run"].replace("/var/cache/apt/archives", str(archivos))
    entorno = {
        "PATH": f"{falsos}:{os.environ['PATH']}",
        "RUNNER_TEMP": str(tmp_path),
        "GITHUB_ENV": str(tmp_path / "env"),
        "GITHUB_OUTPUT": str(tmp_path / "output"),
        "INSTALADO": str(tmp_path / "instalado"),
        "ESPEJO": str(tmp_path / "espejo"),
        "ARCHIVOS": str(archivos),
        "LLAMADAS": str(tmp_path / "llamadas"),
    }
    hecho = subprocess.run(["bash", "-e", "-c", orden], env=entorno, capture_output=True, text=True)
    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    salida = tmp_path / "output"
    return (
        {d.name: d.read_text(encoding="utf-8").strip() for d in guardados.glob("*.deb")},
        salida.read_text(encoding="utf-8") if salida.is_file() else "",
        (tmp_path / "llamadas").is_file(),
    )


BUENOS = {
    "libuno.deb": "libuno 2.0 amd64",
    "libdos.deb": "libdos 1.0 all",
    "libtres.deb": "libtres 3.0 amd64",
}


def test_con_lo_guardado_completo_no_se_va_al_espejo_ni_se_guarda_otra_vez(tmp_path: Path) -> None:
    queda, salida, al_espejo = _correr_paso_de_webkit(tmp_path, BUENOS)
    assert (queda, salida, al_espejo) == (BUENOS, "", False)


def test_sin_nada_guardado_se_baja_del_espejo_y_se_guarda(tmp_path: Path) -> None:
    queda, salida, al_espejo = _correr_paso_de_webkit(tmp_path, {})
    assert (queda, salida, al_espejo) == (BUENOS, "guardar=si\n", True)


def test_si_lo_guardado_falla_se_guarda_un_juego_bueno_en_su_lugar(tmp_path: Path) -> None:
    malo = {
        "libuno.deb": "libuno 1.0 amd64",  # versión vieja: apt la sube
        "libdos.deb": "libdos 1.0 all",  # bueno: se conserva sin volver a bajarlo
        "cortado.deb": "roto - -",  # ni se puede leer
    }
    queda, salida, al_espejo = _correr_paso_de_webkit(tmp_path, malo)
    assert queda == BUENOS  # sin el cortado, con la versión nueva y con lo que faltaba
    assert (salida, al_espejo) == ("guardar=si\n", True)


def test_la_cache_de_apt_se_trae_la_mas_nueva_y_se_guarda_cuando_hubo_que_bajar() -> None:
    pasos = _ci()["jobs"]["guiones-webkit"]["steps"]
    (traer,) = [p for p in pasos if p.get("uses", "").startswith("actions/cache/restore@")]
    (guardar,) = [p for p in pasos if p.get("uses", "").startswith("actions/cache/save@")]
    paso = _paso_de_webkit()
    assert pasos.index(traer) < pasos.index(paso) < pasos.index(guardar)
    assert "if" not in traer and guardar["if"] == "steps.webkit.outputs.guardar == 'si'"
    # La clave lleva la corrida (nunca acierta entera: se toma la más nueva por el prefijo).
    clave = traer["with"]["key"]
    prefijo = traer["with"]["restore-keys"]
    # El guion final: sin él, una clave igual al prefijo acierta exacta y tapa a las más nuevas.
    assert prefijo.endswith("-")
    assert clave == f"{prefijo}${{{{ github.run_id }}}}-${{{{ github.run_attempt }}}}"
    assert guardar["with"] == {"path": traer["with"]["path"], "key": clave}


def test_los_plazos_de_apt_caben_en_el_paso_y_el_paso_en_el_trabajo() -> None:
    paso = _paso_de_webkit()
    plazos = re.findall(r"--kill-after=10 (\d+)m |instalar (\d+)m", paso["run"])
    minutos = [int(a or b) for a, b in plazos]
    assert minutos == [2, 1, 4, 5]
    assert sum(minutos) + 2 <= paso["timeout-minutes"]  # npm, WebKit y la copia
    assert paso["timeout-minutes"] + 10 <= _ci()["jobs"]["guiones-webkit"]["timeout-minutes"]
