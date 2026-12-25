"""T-4.9 (adelanto): `scripts/verificar_trazabilidad.py` cuenta también las pruebas de frontend.

Un criterio que sólo vive en la pantalla (búsqueda, filtros, pantallas de fallo) no tiene prueba
de backend: su prueba de vitest lleva `// @ac AC-x.y` en la línea de arriba.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from scripts import verificar_trazabilidad as traza

VITEST = """\
import { describe, it, test } from 'vitest';

// @ac AC-05.1
it('busca sin acentos', () => {});

// @ac AC-05.2, AC-05.3
// @ac AC-06.1
test("filtra por alérgeno", () => {});

// @ac AC-01.3
describe(`pantallas de fallo`, () => {
  it('AC-04.3 en el título no cuenta', () => {});
});

// @ac AC-07.1
it.skip('saltada', () => {});

// @ac AC-07.2
it.todo('pendiente');

// @ac AC-08.1
const suelto = 1;
it('lejos del marcador', () => {});

  // @ac AC-02.1–AC-02.3
  it.only('con rango y sangría', () => {});
"""


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    frontend = tmp_path / "frontend" / "src" / "comensal"
    frontend.mkdir(parents=True)
    (frontend / "menu.test.tsx").write_text(VITEST, encoding="utf-8")
    (frontend / "util.test.ts").write_text(
        "// @ac AC-05.1\nit('otra del mismo criterio', () => {});\n", encoding="utf-8"
    )
    (frontend / "menu.tsx").write_text("// @ac AC-09.1\nit('no es prueba', () => {});\n")
    pruebas = tmp_path / "tests"
    pruebas.mkdir()
    # El marcador se arma en dos trozos: el escáner lee también este archivo y, escrito de
    # corrido, lo contaría como una prueba real de AC-05.1 y AC-10.1.
    marcador = "@pytest.mark." + 'ac("AC-05.1", "AC-10.1")'
    (pruebas / "test_algo.py").write_text(
        f"{marcador}\nasync def test_de_backend():\n    pass\n", encoding="utf-8"
    )
    monkeypatch.setattr(traza, "RAIZ", tmp_path)
    monkeypatch.setattr(traza, "FRONTEND", tmp_path / "frontend" / "src")
    monkeypatch.setattr(traza, "PRUEBAS", pruebas)
    monkeypatch.setattr(traza, "GUIONES", tmp_path / "frontend" / "scripts")
    return tmp_path


def test_un_marcador_sobre_it_test_o_describe_cuenta(repo: Path) -> None:
    cobertura = traza.cobertura_en_frontend()
    assert cobertura["AC-05.1"] == [
        "frontend/src/comensal/menu.test.tsx::busca sin acentos",
        "frontend/src/comensal/util.test.ts::otra del mismo criterio",
    ]
    assert cobertura["AC-01.3"] == ["frontend/src/comensal/menu.test.tsx::pantallas de fallo"]
    for criterio in ("AC-05.2", "AC-05.3", "AC-06.1"):
        assert cobertura[criterio] == ["frontend/src/comensal/menu.test.tsx::filtra por alérgeno"]


def test_un_rango_se_expande_y_la_sangria_no_importa(repo: Path) -> None:
    cobertura = traza.cobertura_en_frontend()
    for criterio in ("AC-02.1", "AC-02.2", "AC-02.3"):
        assert cobertura[criterio] == ["frontend/src/comensal/menu.test.tsx::con rango y sangría"]


def test_lo_que_no_cuenta(repo: Path) -> None:
    cobertura = traza.cobertura_en_frontend()
    assert "AC-04.3" not in cobertura, "un AC en el título no es un marcador"
    assert "AC-07.1" not in cobertura, "una prueba saltada no cubre nada"
    assert "AC-07.2" not in cobertura, "un todo no cubre nada"
    assert "AC-08.1" not in cobertura, "el marcador va justo encima de la prueba"
    assert "AC-09.1" not in cobertura, "sólo archivos *.test.ts(x)"
    assert set(cobertura) == {
        "AC-01.3",
        "AC-02.1",
        "AC-02.2",
        "AC-02.3",
        "AC-05.1",
        "AC-05.2",
        "AC-05.3",
        "AC-06.1",
    }


def test_backend_y_frontend_se_suman(repo: Path) -> None:
    cobertura = traza.cobertura_en_pruebas()
    assert cobertura["AC-10.1"] == ["tests/test_algo.py::test_de_backend"]
    assert sorted(cobertura["AC-05.1"]) == [
        "frontend/src/comensal/menu.test.tsx::busca sin acentos",
        "frontend/src/comensal/util.test.ts::otra del mismo criterio",
        "tests/test_algo.py::test_de_backend",
    ]


def test_sin_frontend_no_falla(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(traza, "FRONTEND", repo / "no-existe")
    assert traza.cobertura_en_frontend() == {}
    assert traza.cobertura_en_pruebas()["AC-10.1"] == ["tests/test_algo.py::test_de_backend"]


VITEST_EACH_Y_SALTADOS = """\
import { describe, it } from 'vitest';

// @ac AC-11.1
it.each(casos)('busca %s', () => {});

// @ac AC-11.2
it.each([
  ['a', 'b'],
  ['c', 'd'],
])('tabla en varias líneas %s', () => {});

// @ac AC-11.3
it.each`
  a    | b
  ${1} | ${2}
`("con plantilla $a", () => {});

describe.skip('bloque saltado', () => {
  // @ac AC-11.4
  it('dentro de un describe saltado', () => {});

  describe('anidado', () => {
    // @ac AC-11.5
    it('nieto de un describe saltado', () => {});
  });
});

// @ac AC-11.6
it('después del bloque saltado', () => {});

// @ac AC-11.7
it.skip.each(casos)('each saltado', () => {});

describe('bloque normal', () => {
  // @ac AC-11.8
  it('dentro de un describe normal', () => {});
});

// @ac AC-11.9
it.each<[string, (m: ReturnType<typeof montar>) => void]>([
  ['a', () => {}],
])('con el tipo de la tabla %s', () => {});

// @ac AC-11.10
it.skip.each<[string]>([['a']])('each con tipo, saltado', () => {});
"""


def test_it_each_cuenta_con_su_titulo_y_un_describe_saltado_no(repo: Path) -> None:
    archivo = repo / "frontend" / "src" / "comensal" / "busqueda.test.tsx"
    archivo.write_text(VITEST_EACH_Y_SALTADOS, encoding="utf-8")
    cobertura = traza.cobertura_en_frontend()
    ruta = "frontend/src/comensal/busqueda.test.tsx"
    assert cobertura["AC-11.1"] == [f"{ruta}::busca %s"]
    assert cobertura["AC-11.2"] == [f"{ruta}::tabla en varias líneas %s"]
    assert cobertura["AC-11.3"] == [f"{ruta}::con plantilla $a"]
    assert cobertura["AC-11.6"] == [f"{ruta}::después del bloque saltado"]
    assert cobertura["AC-11.8"] == [f"{ruta}::dentro de un describe normal"]
    assert "AC-11.4" not in cobertura, "un it dentro de describe.skip no corre"
    assert "AC-11.5" not in cobertura, "ni lo anidado dentro de un describe.skip"
    assert "AC-11.7" not in cobertura, "un it.skip.each no corre"
    assert cobertura["AC-11.9"] == [f"{ruta}::con el tipo de la tabla %s"]
    assert "AC-11.10" not in cobertura, "tampoco con el tipo escrito"


def test_un_parametrize_largo_entre_el_marcador_y_la_funcion_no_pierde_el_nombre(
    repo: Path,
) -> None:
    """Ronda de T-3.2 (C2): con un `parametrize` de varias líneas salía `::?`."""
    marcador = "@pytest.mark." + 'ac("AC-11.2")'
    parametros = "\n".join(f"        'caso {n}'," for n in range(8))
    (repo / "tests" / "test_largo.py").write_text(
        f"{marcador}\n@pytest.mark.parametrize(\n    'x',\n    [\n{parametros}\n    ],\n)\n"
        "async def test_con_muchos_casos(x):\n    pass\n",
        encoding="utf-8",
    )
    assert traza.cobertura_en_pruebas()["AC-11.2"] == ["tests/test_largo.py::test_con_muchos_casos"]


ENSAYO = """\
# Ensayo

## Pasos manuales vigentes

### AC-01.1 — medido

Registro con fecha.

## «Tres teléfonos» (AC-40.10) — T-3.5

**Pendiente, no ejecutado.** Cita de pasada AC-99.9 en el cuerpo.

## «Mesa real» (AC-29.4) — T-3.18

**Ejecutado el 15 de diciembre.**
"""


def test_un_paso_manual_pendiente_no_cuenta_como_cubierto(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archivo = repo / "ensayo.md"
    archivo.write_text(ENSAYO, encoding="utf-8")
    monkeypatch.setattr(traza, "ENSAYO", archivo)
    ejecutados, pendientes = traza.pasos_manuales()
    assert ejecutados == {"AC-01.1", "AC-29.4"}
    assert pendientes == {"AC-40.10"}
    # un criterio nombrado en el cuerpo de un paso no queda cubierto por eso
    assert "AC-99.9" not in ejecutados | pendientes
    assert traza.cobertura_manual() == ejecutados


def test_los_criterios_retirados_los_dice_el_prd(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prd = repo / "prd.md"
    prd.write_text(
        "- **AC-02.4** — **ELIMINADO** por T-3.18.\n"
        "- **AC-05.4** — **NO APLICA EN LA v1** (cuenta).\n"
        "- **AC-05.1** — EL sistema DEBERÁ buscar.\n"
        "Se menciona AC-06.1 en prosa, no retirado.\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(traza, "PRD", prd)
    monkeypatch.setattr(traza, "ALCANCE", repo / "no-existe.md")
    assert traza.criterios_no_aplicables() == {"AC-02.4", "AC-05.4"}
    assert traza.criterios_vigentes() == {"AC-05.1", "AC-06.1"}


def test_la_prosa_con_no_aplica_o_eliminado_no_retira_un_criterio(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prd = repo / "prd.md"
    prd.write_text(
        "Nota: AC-06.1 NO APLICA hoy, dicen.\n"
        "- **AC-06.2** — EL sistema DEBERÁ responder; esto **NO APLICA** más abajo.\n"
        "- **AC-06.3** — EL sistema DEBERÁ algo; **ELIMINADO** en prosa.\n"
        "  - **AC-06.4** — **ELIMINADO** (viñeta sangrada: sí retira).\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(traza, "PRD", prd)
    monkeypatch.setattr(traza, "ALCANCE", repo / "no-existe.md")
    assert traza.criterios_no_aplicables() == {"AC-06.4"}
    assert {"AC-06.1", "AC-06.2", "AC-06.3"} <= traza.criterios_vigentes()


def _ensayo(repo: Path, monkeypatch: pytest.MonkeyPatch, texto: str) -> None:
    archivo = repo / "ensayo.md"
    archivo.write_text(texto, encoding="utf-8")
    monkeypatch.setattr(traza, "ENSAYO", archivo)


def test_un_titulo_con_dos_ids_cuenta_los_dos(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _ensayo(repo, monkeypatch, "## Paso (AC-01.1 y AC-01.2)\n\nHecho.\n")
    assert traza.pasos_manuales() == ({"AC-01.1", "AC-01.2"}, set())


def test_el_mismo_id_pendiente_en_una_seccion_y_ejecutado_en_otra_cuenta_como_cubierto(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _ensayo(
        repo,
        monkeypatch,
        "## Paso A (AC-40.10)\n\n**Pendiente, no ejecutado.**\n\n"
        "## Paso B (AC-40.10)\n\nEjecutado el 1 de enero.\n",
    )
    assert traza.pasos_manuales() == ({"AC-40.10"}, set())


def test_un_pendiente_en_una_subseccion_sin_id_deja_pendiente_al_padre(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _ensayo(
        repo,
        monkeypatch,
        "## Paso (AC-40.10)\n\nHecho casi todo.\n\n"
        "### Parte del iPhone\n\n**Pendiente, no ejecutado.**\n\n"
        "## Otro (AC-41.2)\n\nEjecutado.\n\n### Detalle sin pendientes\n\nBien.\n",
    )
    assert traza.pasos_manuales() == ({"AC-41.2"}, {"AC-40.10"})


def test_un_pendiente_en_una_subseccion_con_id_solo_deja_pendiente_el_suyo(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _ensayo(
        repo,
        monkeypatch,
        "## Padre (AC-01.1)\n\nEjecutado.\n\n### Hija (AC-01.2)\n\n**Pendiente.**\n",
    )
    assert traza.pasos_manuales() == ({"AC-01.1"}, {"AC-01.2"})


def _repo_con_un_pendiente(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (repo / "prd.md").write_text("- **AC-40.10** — EL sistema DEBERÁ algo.\n", encoding="utf-8")
    (repo / "04.md").write_text(
        "### T-9.1 — prueba\n\n**Criterios:** AC-40.10.\n", encoding="utf-8"
    )
    monkeypatch.setattr(traza, "PRD", repo / "prd.md")
    monkeypatch.setattr(traza, "ALCANCE", repo / "no-existe.md")
    monkeypatch.setattr(traza, "TAREAS", repo / "04.md")
    _ensayo(repo, monkeypatch, "## Paso (AC-40.10)\n\n**Pendiente, no ejecutado.**\n")


def test_estricto_tolera_un_pendiente_y_sin_pendientes_lo_rechaza(
    repo: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _repo_con_un_pendiente(repo, monkeypatch)
    monkeypatch.setattr("sys.argv", ["v", "--tarea", "T-9.1", "--estricto"])
    assert traza.main() == 0
    assert "PENDIENTE  AC-40.10" in capsys.readouterr().out
    monkeypatch.setattr("sys.argv", ["v", "--tarea", "T-9.1", "--estricto", "--sin-pendientes"])
    assert traza.main() == 1


def test_un_criterio_sin_prueba_ni_paso_falla_en_estricto(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _repo_con_un_pendiente(repo, monkeypatch)
    _ensayo(repo, monkeypatch, "# Nada\n")
    monkeypatch.setattr("sys.argv", ["v", "--tarea", "T-9.1", "--estricto"])
    assert traza.main() == 1


@pytest.mark.parametrize(
    "linea",
    [
        "**Pendiente, no ejecutado.**",
        "- **Pendiente:** falta el iPhone.",
        "> **Pendiente** del dueño.",
        "Estado: **Pendiente**",
        "**pendiente**",
        "  * PENDIENTE",
    ],
)
def test_pendiente_se_reconoce_con_holgura(
    repo: Path, monkeypatch: pytest.MonkeyPatch, linea: str
) -> None:
    _ensayo(repo, monkeypatch, f"## Paso (AC-40.10)\n\n{linea}\n")
    assert traza.pasos_manuales() == (set(), {"AC-40.10"})


@pytest.mark.parametrize(
    "linea", ["Ejecutado; los pendientes están en 04.", "Pendientes: ninguno."]
)
def test_una_palabra_que_no_es_pendiente_no_deja_pendiente(
    repo: Path, monkeypatch: pytest.MonkeyPatch, linea: str
) -> None:
    _ensayo(repo, monkeypatch, f"## Paso (AC-40.10)\n\n{linea}\n")
    assert traza.pasos_manuales() == ({"AC-40.10"}, set())


def test_toda_hija_de_un_padre_pendiente_es_pendiente_aunque_tenga_su_id(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _ensayo(
        repo,
        monkeypatch,
        "## Tres teléfonos (AC-40.10)\n\n**Pendiente, no ejecutado.**\n\n"
        "### AC-40.11 detalle\n\nTexto sin marca.\n\n"
        "## Otro paso (AC-41.2)\n\nEjecutado.\n\n### AC-41.3 hija\n\nEjecutada.\n",
    )
    assert traza.pasos_manuales() == ({"AC-41.2", "AC-41.3"}, {"AC-40.10", "AC-40.11"})


def test_un_marcador_sobre_una_comprobacion_de_un_guion_cuenta(repo: Path) -> None:
    guiones = repo / "frontend" / "scripts"
    guiones.mkdir()
    (guiones / "verificar-panel.mjs").write_text(
        "      // @ac AC-43.8\n      // @ac AC-43.9\n      comprobar('la cámara abre', ok);\n"
        "      // @ac AC-07.1\n      const suelto = 1;\n      comprobar('lejos', ok);\n",
        encoding="utf-8",
    )
    # Sólo los guiones que corre la CI: una captura no comprueba nada.
    (guiones / "capturas-panel.mjs").write_text(
        "// @ac AC-07.2\ncomprobar('no cuenta', ok);\n", encoding="utf-8"
    )
    cubierto = traza.cobertura_en_pruebas()
    esperado = ["frontend/scripts/verificar-panel.mjs::la cámara abre"]
    assert cubierto["AC-43.8"] == esperado
    assert cubierto["AC-43.9"] == esperado
    assert "AC-07.1" not in cubierto and "AC-07.2" not in cubierto
