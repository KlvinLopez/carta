"""T-4.94: quien use la base tiene un plazo, y está en la lista (02_Arquitectura §10.4).

Se lee el código, no se corre. **Lo que no ve:** el nombre de un ajuste armado por partes
(`f"SET {cual} = …"`), un plazo puesto con `server_settings` o con `ALTER ROLE`, y un módulo o una función
que se guarda en una variable y se llama por ella.
"""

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
    derechos,
    importaciones,
    metricas,
    orden,
    telefonos_comun,
)
from scripts import aceptaciones as lista_de_duenos
from scripts import derechos as herramienta
from scripts import predespliegue

RAIZ = Path(__file__).resolve().parents[2]
CARPETAS = ("app", "scripts", "migrations", "pruebas")
ABREN = {"create_async_engine", "create_engine", "create_pool", "async_engine_from_config"}
DRIVERS = {"asyncpg", "psycopg"}
PLAZO_DE_LA_BASE = r"(?:statement|lock|idle\w*|transaction)_timeout"
PONE_UN_PLAZO = re.compile(
    rf"\bSET\s+(?:(?:LOCAL|SESSION)\s+)?{PLAZO_DE_LA_BASE}\s*(?:=|TO\b)"
    rf"|\bset_config\(\s*'{PLAZO_DE_LA_BASE}'",
    re.IGNORECASE,
)

# Se lee al importar: en cada prueba, `tests/conftest.py` pone uno holgado.
PLAZO_DEL_PRODUCTO_MS = orden.PLAZO_CANDADO_COMENSAL_MS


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


def _quienes_abren(arbol: ast.AST) -> list[ast.AST]:
    """Los nodos que nombran algo que abre una conexión, también si el archivo le puso otro nombre."""
    modulos, sueltos = set(DRIVERS), set(ABREN)
    for nodo in ast.walk(arbol):
        if isinstance(nodo, ast.Import):
            modulos |= {a.asname for a in nodo.names if a.asname and a.name in DRIVERS}
        elif isinstance(nodo, ast.ImportFrom):
            suyos = ABREN | ({"connect"} if nodo.module in DRIVERS else set())
            sueltos |= {a.asname or a.name for a in nodo.names if a.name in suyos}

    def abre(nodo: ast.AST) -> bool:
        match nodo:
            case ast.Attribute(value=ast.Name(id=modulo), attr="connect"):
                return modulo in modulos
            case ast.Attribute(attr=nombre):
                return nombre in ABREN
            case ast.Name(id=nombre):
                return nombre in sueltos
        return False

    return [nodo for nodo in ast.walk(arbol) if abre(nodo)]


def _sin_plazo_para_conectar(arbol: ast.AST) -> bool:
    """Alguna de las llamadas que abren no dice cuánto espera."""
    abren = _quienes_abren(arbol)
    for nodo in ast.walk(arbol):
        if isinstance(nodo, ast.Call) and nodo.func in abren:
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
        if _quienes_abren(arbol := ast.parse(codigo)) and ruta != "app/db/conexion.py"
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
        if ruta.startswith("app/") and _pone_un_plazo(ast.parse(codigo))
    }
    assert ponen - {"app/db/conexion.py"} == _tablas()[1].keys()


def _pone_un_plazo(arbol: ast.AST) -> bool:
    """En un texto o en un trozo de un texto con formato. Un docstring lo cuenta, no lo pone."""
    nodos = list(ast.walk(arbol))
    cuentan = {id(n.value) for n in nodos if isinstance(n, ast.Expr)}
    return any(
        isinstance(n, ast.Constant)
        and isinstance(n.value, str)
        and id(n) not in cuentan
        and PONE_UN_PLAZO.search(n.value)
        for n in nodos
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
        "app/services/orden.py": (PLAZO_DEL_PRODUCTO_MS / 1000,),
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
        "app/services/derechos.py": (
            derechos.PLAZO_TANDA_MS / 1000,
            derechos.PLAZO_CANDADO_MS / 1000,
        ),
        "scripts/aceptaciones.py": (
            lista_de_duenos.CONEXION_TIMEOUT_S,
            lista_de_duenos.PLAZO_SENTENCIA_MS / 1000,
        ),
        "scripts/derechos.py": (herramienta.CONEXION_TIMEOUT_S, derechos.PLAZO_SENTENCIA_MS / 1000),
    }
    assert dice.keys() >= otros.keys() and dice.keys() <= abren.keys() | otros.keys()
    for ruta, plazos in dice.items():
        # La vigilancia de G1 está en las dos: la conexión de su candado y sus consultas.
        for tabla in (t for t in (abren, otros) if ruta in t):
            assert [p for p in plazos if f"{p:g} s" not in tabla[ruta]] == [], ruta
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
    assert 2 * PLAZO_DEL_PRODUCTO_MS / 1000 < PLAZOS.sentencia_base_s
    # `/ready` cambia una conexión muerta por otra sin dar 503.
    assert PLAZOS.instante_s < salud.READY_TIMEOUT_SEGUNDOS
    # Lo más que retiene una mesa quien murió con ella tomada.
    assert PLAZOS.transaccion_quieta_s <= 10
    servidor = PLAZOS.ajustes_del_servidor()
    assert "0" not in servidor.values()  # para PostgreSQL, 0 es «sin plazo»


def test_los_ajustes_que_pone_la_base_son_estos() -> None:
    """Sin los *keepalives*, la base conserva horas las que murieron sin transacción, y nada más lo nota."""
    assert PLAZOS.ajustes_del_servidor() == {
        "statement_timeout": "10000",
        "idle_in_transaction_session_timeout": "10000",
        "tcp_keepalives_idle": "30",
        "tcp_keepalives_interval": "10",
        "tcp_keepalives_count": "3",
        "tcp_user_timeout": "60000",
    }


@pytest.mark.parametrize(
    "codigo",
    [
        "import asyncpg\nasync def f(conectar=asyncpg.connect): ...",
        "from sqlalchemy.ext import asyncio\nmotor = asyncio.create_async_engine('x')",
        "motor = create_engine('x', connect_args={'timeout': 1})",
        "from asyncpg import connect\nc = connect('x')",
        "from asyncpg import connect as abrir\nc = abrir('x')",
        "import asyncpg as pg\nc = pg.connect('x')",
        "from sqlalchemy import create_engine as motor_de\nmotor = motor_de('x')",
    ],
)
def test_la_busqueda_encuentra_a_quien_abre(codigo: str) -> None:
    arbol = ast.parse(codigo)
    assert _quienes_abren(arbol)
    assert _sin_plazo_para_conectar(arbol) == (
        "timeout" not in codigo and "(conectar=" not in codigo
    )


@pytest.mark.parametrize(
    "sql",
    [
        "SET LOCAL statement_timeout = '5s'",
        "SET SESSION statement_timeout = 0",
        "set local lock_timeout = '1s'",
        "SET statement_timeout=0",
        "SET idle_in_transaction_session_timeout TO 0",
        "\n  SELECT 1;\n  SET LOCAL\n    lock_timeout = '1s'\n",
        "SELECT set_config('lock_timeout', :v, true)",
        "SELECT SET_CONFIG( 'transaction_timeout', '0', true)",
    ],
)
def test_la_busqueda_encuentra_a_quien_se_pone_un_plazo(sql: str) -> None:
    assert _pone_un_plazo(ast.parse(f"await sesion.execute(text({sql!r}))"))
    assert _pone_un_plazo(ast.parse(f"sql = f{sql + ' {x}'!r}"))
    assert not _pone_un_plazo(ast.parse(f"def f():\n    {sql!r}"))


def test_la_busqueda_no_se_confunde_con_quien_lo_lee() -> None:
    lee = "text(\"SELECT current_setting('lock_timeout')\"), 'SHOW statement_timeout'"
    assert not _pone_un_plazo(ast.parse(lee))
    assert not _quienes_abren(ast.parse("import asyncpg\nfrom x import connect\nconnect()"))
