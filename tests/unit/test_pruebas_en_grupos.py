"""T-4.35: el guion que corre la suite en grupos (`scripts/pruebas_en_grupos.py`).

Lo que se vigila es que **nada quede fuera en silencio** y que **todo fallo termine en rojo**.
Casi todo corre el guion de verdad sobre un proyecto de juguete en una carpeta temporal, con
pytest en procesos aparte y sin base de datos (`preparar_base` se sustituye).
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import pytest
import yaml

from scripts import pruebas_en_grupos as guion

RAIZ = Path(__file__).resolve().parents[2]
BASE_FALSA = "postgresql+asyncpg://carta:x@127.0.0.1:1/carta_test_de_juguete"

VERDE = "def test_uno():\n    pass\n\n\ndef test_dos():\n    pass\n"
# La marca no se escribe aquí: la regla busca por texto y este archivo correría solo.
MARCA = next(iter(guion.MARCAS_EN_SOLITARIO))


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


def test_un_parametro_al_azar_no_descuadra_nada(
    proyecto: Callable[..., Path], tmp_path: Path
) -> None:
    """`test_metricas.py` pone tokens al azar en sus ids: cada recogida da ids distintos."""
    contenido = (
        "import uuid\nimport pytest\n\n\n"
        "@pytest.mark.parametrize('valor', [uuid.uuid4().hex, 'fijo'])\n"
        "def test_azar(valor):\n    pass\n"
    )
    raiz = proyecto({"tests/test_azar.py": contenido, "tests/test_a.py": VERDE})

    assert correr(raiz, tmp_path / "salida", "--grupos", "2") == 0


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
        {
            "tests/test_a.py": VERDE,
            "tests/test_b.py": VERDE,
            "tests/test_rota.py": "def test_rota():\n    assert 1 == 2, 'a propósito'\n",
        }
    )

    assert correr(raiz, tmp_path / "salida", "--grupos", grupos) == 1

    resumen = capsys.readouterr().out.split("===== Resumen =====")[1]
    assert "FAILED tests/test_rota.py::test_rota - AssertionError: a propósito" in resumen
    assert "pytest terminó con código 1" in resumen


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
    proyecto: Callable[..., Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    solo = f"# usa {MARCA}\n" + VERDE
    raiz = proyecto(
        {"tests/test_a.py": VERDE, "tests/test_b.py": VERDE, "tests/test_candados.py": solo}
    )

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


def test_la_regla_de_los_candados_alcanza_a_quien_usa_el_ayudante_de_hoy() -> None:
    """Si el ayudante cambia de nombre o se usa desde otro módulo de apoyo, la regla por texto
    deja de verlo: esta prueba lo dice."""
    assert f"def {MARCA}(" in (RAIZ / "tests" / "personal_pruebas.py").read_text(encoding="utf-8")
    apoyos = [
        p.relative_to(RAIZ).as_posix()
        for p in (RAIZ / "tests").rglob("*.py")
        if not p.name.startswith("test_") and MARCA in p.read_text(encoding="utf-8")
    ]
    assert apoyos == ["tests/personal_pruebas.py"]
    assert not guion.corre_solo(RAIZ, "tests/unit/test_pruebas_en_grupos.py")


def test_toda_la_lista_en_solitario_existe() -> None:
    for ruta, motivo in guion.EN_SOLITARIO.items():
        assert (RAIZ / ruta).is_file(), ruta
        assert motivo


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


# ---------------------------------------------------------------------------
# La CI usa el guion y la regla de `master` sigue encontrando sus trabajos
# ---------------------------------------------------------------------------


def test_la_ci_corre_el_guion_con_cobertura_y_no_cambia_ningun_nombre_de_trabajo() -> None:
    ci = yaml.safe_load((RAIZ / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    pasos = ci["jobs"]["calidad"]["steps"]
    ordenes = [p["run"] for p in pasos if "pruebas_en_grupos.py" in p.get("run", "")]
    assert ordenes == ["uv run python scripts/pruebas_en_grupos.py --cobertura"]
    assert ci["env"]["ENTORNO"] == "pruebas"

    regla = json.loads(
        (RAIZ / ".github" / "rulesets" / "master-protegida.json").read_text(encoding="utf-8")
    )
    exigidos = {
        c["context"]
        for r in regla["rules"]
        if r["type"] == "required_status_checks"
        for c in r["parameters"]["required_status_checks"]
    }
    assert {trabajo["name"] for trabajo in ci["jobs"].values()} == exigidos
