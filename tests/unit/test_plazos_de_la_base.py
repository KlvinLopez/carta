"""T-4.94: quien use la base tiene un plazo, y está en la lista (02_Arquitectura §10.4)."""

from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.api import salud
from app.core import idempotencia
from app.db import engine
from app.db.conexion import PLAZOS
from app.services import (
    alertas,
    analitica,
    avisos,
    bajas,
    correo_comprobado,
    importaciones,
    metricas,
    orden,
    telefonos_comun,
)
from scripts import predespliegue

RAIZ = Path(__file__).resolve().parents[2]
CARPETAS = ("app", "scripts", "migrations", "pruebas")
ABREN = {"create_async_engine", "create_engine", "create_pool", "async_engine_from_config"}
PLAZO_DE_LA_BASE = re.compile(r"(?:statement|lock|idle\w*|transaction)_timeout")


def _tablas() -> list[dict[str, str]]:
    """Las dos tablas de §10.4: archivo → su renglón."""
    documento = (RAIZ / "docs/plan/02_Arquitectura_v1.md").read_text(encoding="utf-8")
    seccion = documento.split("\n### 10.4 ")[1].split("\n## ")[0]
    tablas: list[dict[str, str]] = []
    for bloque in re.findall(r"(?:^\|.*\n)+", seccion, flags=re.MULTILINE):
        renglones = bloque.splitlines()[2:]
        tablas.append(
            {ruta: r for r in renglones for ruta in re.findall(r"`([\w/]+\.py)`", r.split("|")[2])}
        )
    assert len(tablas) == 2
    return tablas


def _codigo() -> Iterator[tuple[str, str]]:
    for carpeta in CARPETAS:
        for archivo in sorted((RAIZ / carpeta).rglob("*.py")):
            yield str(archivo.relative_to(RAIZ)), archivo.read_text(encoding="utf-8")


def _abre(nodo: ast.AST) -> bool:
    match nodo:
        case ast.Attribute(value=ast.Name(id="asyncpg" | "psycopg"), attr="connect"):
            return True
        case ast.Attribute(attr=nombre) | ast.Name(id=nombre):
            return nombre in ABREN
    return False


def _sin_plazo_para_conectar(arbol: ast.AST) -> bool:
    """Alguna de las llamadas que abren no dice cuánto espera."""
    for nodo in ast.walk(arbol):
        if isinstance(nodo, ast.Call) and _abre(nodo.func):
            pasa = {k.arg for k in nodo.keywords}
            for k in nodo.keywords:
                if k.arg == "connect_args" and isinstance(k.value, ast.Dict):
                    pasa |= {c.value for c in k.value.keys if isinstance(c, ast.Constant)}
            if not pasa & {"timeout", "async_creator_fn"}:
                return True
    return False


def test_quien_abre_una_conexion_esta_en_la_lista() -> None:
    abren = {
        ruta: arbol
        for ruta, codigo in _codigo()
        if any(map(_abre, ast.walk(arbol := ast.parse(codigo)))) and ruta != "app/db/conexion.py"
    }
    lista = _tablas()[0]
    assert abren.keys() == lista.keys()
    sin_plazo = {ruta for ruta, arbol in abren.items() if _sin_plazo_para_conectar(arbol)}
    assert sin_plazo == {ruta for ruta, renglon in lista.items() if "el de asyncpg" in renglon}
    assert not {ruta for ruta in sin_plazo if ruta.startswith(("app/", "migrations/"))}


def test_quien_se_pone_otro_plazo_esta_en_la_lista() -> None:
    ponen = {
        ruta
        for ruta, codigo in _codigo()
        if ruta.startswith("app/") and any(map(_pone_un_plazo, ast.walk(ast.parse(codigo))))
    }
    assert ponen - {"app/db/conexion.py"} == _tablas()[1].keys()


def _pone_un_plazo(nodo: ast.AST) -> bool:
    """`SET LOCAL …` o `set_config('…'`, en un texto o en un trozo de un texto con formato."""
    return (
        isinstance(nodo, ast.Constant)
        and isinstance(nodo.value, str)
        and re.search(rf"SET (?:LOCAL )?{PLAZO_DE_LA_BASE.pattern} |set_config\('", nodo.value)
        is not None
        and PLAZO_DE_LA_BASE.search(nodo.value) is not None
        and "\n" not in nodo.value  # un docstring lo cuenta, no lo pone
    )


def test_la_aplicacion_usa_el_motor_con_plazo() -> None:
    assert engine.dialect.name == "postgresql"
    lista = _tablas()[0]["app/db/database.py"]
    numeros = [f"{n:g} s" for n in (PLAZOS.conectar_s, PLAZOS.sentencia_base_s, PLAZOS.sentencia_s)]
    assert [n for n in [*numeros, f"{PLAZOS.instante_s:g} s"] if n not in lista] == []


def test_los_plazos_de_la_lista_son_los_del_codigo() -> None:
    abren, otros = _tablas()
    dice = {
        "app/services/avisos.py": (avisos.PLAZO_CONEXION_S, avisos.PLAZO_SONDEO_S),
        "app/services/alertas.py": (alertas.PLAZO_CONEXION_S, alertas.PLAZO_CONSULTA_S),
        "app/services/orden.py": (orden.PLAZO_CANDADO_COMENSAL_MS / 1000,),
        "app/services/bajas.py": (bajas.PLAZO_CANDADO_MS / 1000,),
        "app/services/correo_comprobado.py": (correo_comprobado.PLAZO_CANDADO_MS / 1000,),
        "app/services/telefonos_dueno.py": (telefonos_comun.PLAZO_CANDADO_MS / 1000,),
        "app/services/telefonos_personal.py": (telefonos_comun.PLAZO_CANDADO_MS / 1000,),
        "app/services/importaciones.py": (
            float(importaciones.PLAZO_CANDADO_CUOTA.removesuffix("s")),
        ),
        "app/services/analitica.py": (
            float(analitica.LOCK_TIMEOUT.removesuffix("s")),
            float(analitica.STATEMENT_TIMEOUT.removesuffix("ms")) / 1000,
        ),
        "app/services/metricas.py": (metricas.PLAZO_SENTENCIA_MS / 1000,),
        "app/core/idempotencia.py": (idempotencia.PLAZO_PURGA_SEGUNDOS,),
    }
    assert dice.keys() >= otros.keys()
    todos = abren | otros
    for ruta, plazos in dice.items():
        assert [p for p in plazos if f"{p:g} s" not in todos[ruta]] == [], ruta
    assert f"{alertas.CANDADO_QUIETO_S / 60:g} min" in abren["app/services/alertas.py"]
    mirada = predespliegue.PLAZO_DE_LA_MIRADA_SEGUNDOS
    assert f"{mirada:g} s para todo" in abren["scripts/predespliegue.py"]
    # Ninguno pasa del que la base pone a todos: ahí no serviría.
    assert (
        max(max(plazos) for ruta, plazos in dice.items() if ruta in otros) < PLAZOS.sentencia_base_s
    )


def test_los_plazos_se_llevan_bien_entre_si() -> None:
    # Una base viva contesta antes: quien no contesta no es lento. Un segundo de margen para que llegue.
    assert PLAZOS.sentencia_base_s + 1 <= PLAZOS.sentencia_s
    # Una escritura del comensal puede esperar su mesa dos veces seguidas (`orden.con_plazo_de_candado`).
    assert 2 * orden.PLAZO_CANDADO_COMENSAL_MS / 1000 < PLAZOS.sentencia_base_s
    # `/ready` cambia una conexión muerta por otra sin dar 503.
    assert PLAZOS.instante_s < salud.READY_TIMEOUT_SEGUNDOS
    # Lo más que retiene una mesa quien murió con ella tomada.
    assert PLAZOS.transaccion_quieta_s <= 10
    servidor = PLAZOS.ajustes_del_servidor()
    assert "0" not in servidor.values()  # para PostgreSQL, 0 es «sin plazo»


@pytest.mark.parametrize(
    "codigo",
    [
        "import asyncpg\nasync def f(conectar=asyncpg.connect): ...",
        "from sqlalchemy.ext import asyncio\nmotor = asyncio.create_async_engine('x')",
        "motor = create_engine('x', connect_args={'timeout': 1})",
    ],
)
def test_la_busqueda_encuentra_a_quien_abre(codigo: str) -> None:
    assert any(map(_abre, ast.walk(ast.parse(codigo))))
