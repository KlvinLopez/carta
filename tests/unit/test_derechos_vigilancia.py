"""T-4.108 (ADR-026): quién abre la puerta de las notas, y que los datos de una persona no salgan por el
registro. Leen el texto del código: ven un descuido, no a quien arme el nombre a trozos."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]
CARPETAS = (".github", "app", "deploy", "frontend/scripts", "frontend/src", "migrations", "pruebas",
            "scripts", "tests")  # fmt: skip
EXTENSIONES = {".py", ".sql", ".sh", ".mjs", ".js", ".ts", ".tsx", ".yml", ".yaml"}
PUERTA = re.compile(r"\bvaciar_notas\b|\bfn_puerta_de_las_notas\b", re.IGNORECASE)
# Archivo → por qué la nombra. Todo lo demás de estas carpetas, ninguno.
NOMBRAN_LA_PUERTA = {
    "migrations/versions/0027_vaciar_notas.py": "la define",
    "app/services/derechos.py": "el único que la abre",
    "tests/derechos_pruebas.py": "la abre a mano para las pruebas",
    "tests/integration/test_derechos_puerta.py": "prueba la puerta misma",
    "tests/unit/test_modelos.py": "su función está en la lista de funciones de la base",
    "tests/unit/test_derechos_vigilancia.py": "éste",
}
SERVICIO = RAIZ / "app/services/derechos.py"
COMANDO = RAIZ / "scripts/derechos.py"


def _nombra(texto: str) -> bool:
    return PUERTA.search(texto) is not None


@pytest.mark.ac("AC-48.7")
def test_nadie_mas_nombra_la_puerta_de_las_notas() -> None:
    vistos = {
        str(ruta.relative_to(RAIZ))
        for carpeta in CARPETAS
        for ruta in (RAIZ / carpeta).rglob("*")
        if ruta.suffix in EXTENSIONES
        and "node_modules" not in ruta.parts
        and _nombra(ruta.read_text("utf-8"))
    }
    assert vistos == set(NOMBRAN_LA_PUERTA)


@pytest.mark.parametrize(
    ("texto", "nombra"),
    [
        ("await s.execute(text(\"SET LOCAL carta.vaciar_notas = 'si'\"))", True),
        ("PUERTA = 'vaciar_notas'", True),
        ("SELECT set_config('CARTA.VACIAR_NOTAS', 'si', true)", True),
        ("SELECT fn_puerta_de_las_notas()", True),
        ("await derechos.vaciar_notas_viejas(fabrica)", False),
        ("0027_vaciar_notas", False),
    ],
)
def test_lo_que_cuenta_como_nombrarla(texto: str, nombra: bool) -> None:
    assert _nombra(texto) is nombra


def _funciones(ruta: Path) -> dict[str, str]:
    codigo = ruta.read_text("utf-8")
    return {
        n.name: "\n".join(
            ast.get_source_segment(codigo, parte) or ""
            for parte in (n.body[1:] if ast.get_docstring(n) else n.body)
        )
        for n in ast.walk(ast.parse(codigo))
        if isinstance(n, ast.FunctionDef | ast.AsyncFunctionDef)
    }


@pytest.mark.ac("AC-48.7")
def test_en_el_servicio_la_abre_una_funcion_para_dos_cosas() -> None:
    funciones = _funciones(SERVICIO)
    assert [n for n, cuerpo in funciones.items() if _nombra(cuerpo)] == ["_puerta_de_las_notas"]
    assert {n for n, cuerpo in funciones.items() if "_puerta_de_las_notas(" in cuerpo} == {
        "vaciar_una_tanda",
        "_quitar_comensal",
    }


# Llamar a una de estas desde otro sitio vacía notas sin nombrar la puerta: la prueba de arriba no lo ve.
LA_ABREN = {"_puerta_de_las_notas", "vaciar_una_tanda", "_quitar_comensal", "_SQL_TANDA"}


def _usa(codigo: str) -> set[str]:
    """Las que nombra ese código, como nombre, atributo, import o texto (`getattr`)."""
    return {
        nombre
        for n in ast.walk(ast.parse(codigo))
        for nombre in (
            [n.id]
            if isinstance(n, ast.Name)
            else [n.attr]
            if isinstance(n, ast.Attribute)
            else [n.name.rpartition(".")[2]]
            if isinstance(n, ast.alias)
            else [n.value]
            if isinstance(n, ast.Constant) and isinstance(n.value, str)
            else []
        )
        if nombre in LA_ABREN
    }


@pytest.mark.ac("AC-48.7")
def test_nadie_mas_llama_a_lo_que_la_abre() -> None:
    assert _usa(SERVICIO.read_text("utf-8")) == LA_ABREN, "una cambió de nombre"
    fuera = {
        str(ruta.relative_to(RAIZ)): usa
        for carpeta in ("app", "scripts", "migrations")
        for ruta in (RAIZ / carpeta).rglob("*.py")
        if ruta != SERVICIO and (usa := _usa(ruta.read_text("utf-8")))
    }
    assert fuera == {}


@pytest.mark.parametrize(
    ("codigo", "usa"),
    [
        ("await derechos.vaciar_una_tanda(s, lote=1, ahora=t)", {"vaciar_una_tanda"}),
        ("from app.services.derechos import _puerta_de_las_notas as p", {"_puerta_de_las_notas"}),
        ("getattr(derechos, '_quitar_comensal')", {"_quitar_comensal"}),
        ("await derechos.vaciar_notas_viejas(f, lote=1, ahora=t)", set()),
        ("await derechos.quitar(s, numero, hoy=hoy)", set()),
    ],
)
def test_lo_que_cuenta_como_usarla(codigo: str, usa: set[str]) -> None:
    assert _usa(codigo) == usa


@pytest.mark.ac("AC-48.1")
def test_lo_que_se_lee_de_una_persona_no_tiene_por_donde_salir() -> None:
    """El servicio registra una sola cosa, cuántas notas vació; el comando, ninguna, y no escribe
    archivos. Que un fallo tampoco lo diga lo prueban `test_derechos_comando.py` y, con un error de la
    base de verdad, `test_derechos_comensal.py`."""
    registran = {n for n, cuerpo in _funciones(SERVICIO).items() if re.search(r"\blog\.", cuerpo)}
    assert registran == {"vaciar_notas_viejas"}
    comando = COMANDO.read_text("utf-8")
    codigo = comando.replace(ast.get_docstring(ast.parse(comando), clean=False) or "", "")
    assert not re.search(
        r"\blogging\b|\bopen\(|write_text|write_bytes|sentry|observabilidad|traceback", codigo
    )
