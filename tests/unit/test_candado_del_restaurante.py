"""T-4.49 · guarda: nadie en `app/` toma la fila de un restaurante `FOR UPDATE`.

Casi todas las tablas apuntan a `restaurante`, y PostgreSQL revisa esa llave foránea tomando la
fila `FOR KEY SHARE`: un `FOR UPDATE` la hace esperar, y quien espera ya tiene otras filas en la
mano. Así, editar a alguien del personal mientras daba entrada a una mesa acababa en un abrazo
mortal y un 500 (`tests/integration/test_candado_personal_mesas_importaciones.py`). Con `FOR NO KEY
UPDATE` quienes cuentan se siguen esperando entre sí y las llaves foráneas pasan.

**Qué mira:** el árbol del código, sin comentarios ni docstrings. Toda llamada a
`.with_for_update(…)`, todo argumento `with_for_update=` (`sesion.get`, `sesion.refresh`) y toda
cadena con `FOR UPDATE`. Lo que no puede leer también falla: se dice la tabla con `of=`.

**Qué no ve** (`test_lo_que_la_guarda_no_ve`): el SQL que se arma pegando pedazos en variables, y el
candado que toma un `UPDATE` que cambia una columna de llave o un `DELETE` (ahí es el que toca).
"""

from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.db import models
from app.db.models import Restaurante

RAIZ = Path(__file__).resolve().parents[2]
TABLA = Restaurante.__tablename__

# (archivo, función) → por qué ahí sí. Sólo cabe quien borra la fila o le cambia la llave: a ese sí
# le tienen que esperar las llaves foráneas.
EXCEPCIONES: dict[tuple[str, str], str] = {}

QUE_HACER = (
    "Ese candado detiene a toda llave foránea hacia `restaurante` (entrar a una mesa, dar entrada, "
    "pedir) y se abraza con quien ya tenga una fila que él necesite: un 500. Usa "
    "`.with_for_update(key_share=True)` (`FOR NO KEY UPDATE`): dos que cuentan se siguen esperando "
    "entre sí y las llaves foráneas pasan. Si la consulta sólo lee el restaurante y bloquea otra "
    "tabla, dilo con `of=`. Sólo si borras la fila o cambias su llave va el candado completo, con "
    "su motivo en `EXCEPCIONES`."
)

TRAEN_TABLAS = {"select", "select_from", "join", "outerjoin", "join_from", "outerjoin_from"}
TRAEN_TABLAS |= {"aliased", "add_columns", "with_only_columns"}
CANDADO_SQL = re.compile(
    r"\bFOR\s+UPDATE\b(?:\s+OF\s+((?:[\w{}]+\s*,\s*)*[\w{}]+))?", re.IGNORECASE
)
UNA_TABLA = r"(?:ONLY\s+)?(?:\"?public\"?\.)?\"?(\w+)\"?(?:\s+(?:AS\s+)?(\w+))?"
SIN_GRUPOS = UNA_TABLA.replace("(\\w+)", "\\w+")
LISTA_SQL = re.compile(rf"\b(?:FROM|JOIN)\s+({SIN_GRUPOS}(?:\s*,\s*{SIN_GRUPOS})*)", re.IGNORECASE)


def _nombres_sql(texto: str) -> dict[str, str]:
    """Alias (y nombre) → tabla, de cada `FROM` y `JOIN` de una sentencia."""
    nombres: dict[str, str] = {}
    for lista in LISTA_SQL.findall(texto):
        for tabla, alias in re.findall(UNA_TABLA, lista, re.IGNORECASE):
            nombres |= {tabla.lower(): tabla.lower(), (alias or tabla).lower(): tabla.lower()}
    return nombres


def _modelo(nodo: ast.AST) -> str | None:
    """`Modelo`, `models.Modelo` o `Modelo.__table__` → su tabla (en `Modelo.columna`, el nodo de
    dentro)."""
    nombre = getattr(nodo, "id", None) or getattr(nodo, "attr", None)
    tabla = getattr(getattr(models, str(nombre), None), "__tablename__", None)
    return str(tabla) if tabla else None


class Lector:
    """Los candados completos de un archivo sobre `restaurante`, y los que no se dejan leer."""

    def __init__(self, archivo: str, codigo: str) -> None:
        self.archivo = archivo
        self.arbol = ast.parse(codigo)
        self.padre = {id(h): p for p in ast.walk(self.arbol) for h in ast.iter_child_nodes(p)}

    def _funciones(self, nodo: ast.AST) -> Iterator[ast.FunctionDef | ast.AsyncFunctionDef]:
        while (padre := self.padre.get(id(nodo))) is not None:
            if isinstance(padre, ast.FunctionDef | ast.AsyncFunctionDef):
                yield padre
            nodo = padre

    def _valores(self, nombre: ast.Name) -> list[ast.expr]:
        """Lo que se le asigna a una variable, o lo que regresa una función, en el alcance más
        cercano que la conozca."""
        for alcance in [*self._funciones(nombre), self.arbol]:
            valores: list[ast.expr] = []
            for n in ast.walk(alcance):
                if isinstance(n, ast.Assign):
                    if any(getattr(d, "id", None) == nombre.id for d in n.targets):
                        valores.append(n.value)
                elif isinstance(n, ast.AnnAssign | ast.NamedExpr):
                    if getattr(n.target, "id", None) == nombre.id and n.value is not None:
                        valores.append(n.value)
                elif isinstance(n, ast.FunctionDef) and n.name == nombre.id:
                    valores += [
                        r.value for r in ast.walk(n) if isinstance(r, ast.Return) and r.value
                    ]
            if valores:
                return valores
        return []

    def _tablas(self, nodo: ast.expr, vistas: frozenset[str] = frozenset()) -> set[str | None]:
        """Las tablas de una consulta; `None` por lo que no se puede leer. Cuenta las que se nombran
        en cualquier parte (un `where` con otra tabla también la mete al `FROM`) y sigue las
        variables sólo donde traen tablas: el principio de la cadena y `select`, `join`…"""
        tablas: set[str | None] = {t for n in ast.walk(nodo) if (t := _modelo(n))}
        traen: list[ast.expr] = []
        base = nodo
        while not isinstance(base, ast.Name):
            if isinstance(base, ast.Call):
                llama = getattr(base.func, "id", None) or getattr(base.func, "attr", None)
                if llama in TRAEN_TABLAS:
                    traen += base.args
                if isinstance(base.func, ast.Name) and llama in TRAEN_TABLAS:
                    break
                base = base.func
            elif isinstance(base, ast.Attribute | ast.Starred | ast.Await):
                base = base.value
            else:
                tablas.add(None)
                break
        else:
            traen.append(base)
        for n in traen:
            while isinstance(n, ast.Attribute | ast.Starred):
                n = n.value
            if not isinstance(n, ast.Name) or _modelo(n) or n.id in vistas or n.id == "models":
                continue
            valores = self._valores(n)
            if not valores:
                tablas.add(None)
            for valor in valores:
                tablas |= self._tablas(valor, vistas | {n.id})
        return tablas

    def _es_completo(self, argumentos: list[ast.keyword]) -> bool:
        """`FOR UPDATE` a secas, o puede llegar a serlo (`key_share=not exclusivo`)."""
        return not any(
            a.arg in {"key_share", "read"}
            and isinstance(a.value, ast.Constant)
            and a.value.value is True
            for a in argumentos
        )

    def _bloquea(self, n: ast.Call) -> set[str | None]:
        """Las tablas que `n` toma con el candado completo."""
        tablas: set[str | None] = set()
        if isinstance(n.func, ast.Attribute) and n.func.attr == "with_for_update":
            if self._es_completo(n.keywords):
                de = next((a.value for a in n.keywords if a.arg == "of"), None)
                if isinstance(de, ast.Tuple | ast.List):
                    for uno in de.elts:
                        tablas |= self._tablas(uno)
                else:
                    tablas |= self._tablas(de if de is not None else n.func.value)
        for a in n.keywords:
            if a.arg != "with_for_update":
                continue
            if isinstance(a.value, ast.Constant) and not a.value.value:
                continue  # `False` o `None`: sin candado
            opciones = [
                ast.keyword(arg=getattr(k, "value", None), value=v)
                for k, v in zip(
                    getattr(a.value, "keys", []), getattr(a.value, "values", []), strict=True
                )
            ] or getattr(a.value, "keywords", [])
            if self._es_completo(opciones):
                tabla = _modelo(n.args[0]) if n.args else None
                tablas.add(tabla)
        return tablas

    def _textos(self) -> Iterator[tuple[ast.expr, str]]:
        sueltas = {id(n.value) for n in ast.walk(self.arbol) if isinstance(n, ast.Expr)}
        en_f = {
            id(v) for n in ast.walk(self.arbol) if isinstance(n, ast.JoinedStr) for v in n.values
        }
        for n in ast.walk(self.arbol):
            if isinstance(n, ast.JoinedStr):
                partes = [str(v.value) if isinstance(v, ast.Constant) else "{}" for v in n.values]
                yield n, "".join(partes)
            elif isinstance(n, ast.Constant) and isinstance(n.value, str):
                if id(n) not in sueltas and id(n) not in en_f:
                    yield n, n.value

    def candados(self) -> tuple[list[str], list[str]]:
        """(los que toman `restaurante` completo, los que no se pudieron leer)."""
        malos: list[str] = []
        sin_leer: list[str] = []

        def anotar(nodo: ast.expr, tablas: set[str | None]) -> None:
            funcion = next((f.name for f in self._funciones(nodo)), "")
            donde = f"{self.archivo}:{nodo.lineno} ({funcion}): {ast.unparse(nodo)[:90]}"
            if TABLA in tablas:
                if (self.archivo, funcion) not in EXCEPCIONES:
                    malos.append(donde)
            elif None in tablas:
                sin_leer.append(donde)

        for n in ast.walk(self.arbol):
            if isinstance(n, ast.Call) and (tablas := self._bloquea(n)):
                anotar(n, tablas)
        for nodo, texto in self._textos():
            for candado in CANDADO_SQL.finditer(texto):
                nombres = _nombres_sql(texto)
                de = re.split(r"\s*,\s*", candado[1].lower()) if candado[1] else list(nombres)
                anotar(nodo, {nombres.get(uno) for uno in de} or {None})
        return malos, sin_leer


def test_nadie_toma_el_restaurante_con_el_candado_completo() -> None:
    malos: list[str] = []
    sin_leer: list[str] = []
    for ruta in sorted((RAIZ / "app").rglob("*.py")):
        m, s = Lector(str(ruta.relative_to(RAIZ)), ruta.read_text("utf-8")).candados()
        malos += m
        sin_leer += s
    assert not malos, "\n".join([f"`FOR UPDATE` sobre `{TABLA}`:", *malos, "", QUE_HACER])
    assert not sin_leer, "\n".join(
        ["No se puede leer qué tabla toma este `FOR UPDATE`. Dila con `of=`:", *sin_leer]
    )


def test_las_excepciones_siguen_haciendo_falta(monkeypatch: pytest.MonkeyPatch) -> None:
    escritas = dict(EXCEPCIONES)
    monkeypatch.setattr(f"{__name__}.EXCEPCIONES", {})
    for (archivo, funcion), motivo in escritas.items():
        malos, _ = Lector(archivo, (RAIZ / archivo).read_text("utf-8")).candados()
        assert motivo.strip() and any(f"({funcion})" in m for m in malos), (archivo, funcion)


def _de(codigo: str) -> tuple[int, int]:
    malos, sin_leer = Lector("app/services/x.py", codigo).candados()
    return len(malos), len(sin_leer)


@pytest.mark.parametrize(
    "codigo",
    [
        # Los cuatro de T-4.49, como estaban.
        "s.scalar(select(Restaurante.id).where(Restaurante.id == r).with_for_update())",
        "s.scalar(select(Restaurante).where(Restaurante.id == r).with_for_update(nowait=True))",
        "select(models.Restaurante).with_for_update(skip_locked=True)",
        "select(Restaurante).with_for_update().execution_options(populate_existing=True)",
        # Puede llegar a ser el completo.
        "select(Restaurante.id).with_for_update(key_share=not exclusivo)",
        "select(Restaurante.id).with_for_update(key_share=False)",
        # Lo mete al `FROM` otra tabla, y nadie dijo `of=`.
        "select(Mesa).join(Restaurante).with_for_update()",
        "select(Mesa).where(Mesa.restaurante_id == Restaurante.id).with_for_update()",
        "select(Mesa).join(Restaurante).with_for_update(of=Restaurante)",
        "select(Mesa).join(Restaurante).with_for_update(of=(Mesa, Restaurante))",
        # En una variable, un alias o una función del archivo.
        "def f():\n q = select(Restaurante)\n q = q.where(x)\n return q.with_for_update()",
        "def f():\n r = aliased(Restaurante)\n return select(r.id).with_for_update()",
        "def base():\n return select(Restaurante)\ndef f():\n return base().with_for_update()",
        # Sin construir la consulta.
        "s.get(Restaurante, r, with_for_update=True)",
        "s.get(Restaurante, r, with_for_update={'nowait': True})",
        # En SQL.
        "text('SELECT 1 FROM restaurante WHERE id = :r FOR UPDATE')",
        "text('select 1 from public.restaurante r join mesa m on true for update of m, r')",
        "text(f'SELECT {c} FROM restaurante FOR UPDATE NOWAIT')",
        "text('SELECT id, nombre FROM mesa, restaurante WHERE activo FOR UPDATE')",
    ],
)
def test_la_guarda_ve(codigo: str) -> None:
    assert _de(codigo) == (1, 0)


@pytest.mark.parametrize(
    "codigo",
    [
        "select(Restaurante.id).where(Restaurante.id == r).with_for_update(key_share=True)",
        "select(Restaurante.id).with_for_update(read=True)",  # `FOR SHARE`
        "select(Restaurante.id).with_for_update(read=True, key_share=True)",
        "select(Restaurante)",
        # Otra tabla: el restaurante sólo se lee.
        "select(Mesa).where(Mesa.restaurante_id == restaurante_id).with_for_update()",
        "select(SesionGrupal).join(Restaurante).with_for_update(of=SesionGrupal)",
        "def f():\n r = s.get(Restaurante, x)\n return select(Mesa).where(Mesa.id == r.m)"
        ".with_for_update()",
        "s.get(Restaurante, r, with_for_update={'key_share': True})",
        "s.get(Restaurante, r, with_for_update=False)",
        "s.get(Mesa, m, with_for_update=True)",
        "text('SELECT 1 FROM restaurante WHERE id = :r FOR NO KEY UPDATE')",
        "text('SELECT 1 FROM mesa m JOIN restaurante r ON true FOR UPDATE OF m')",
        "text('SELECT restaurante_id FROM mesa FOR UPDATE')",
        "def f():\n '''El restaurante va `FOR UPDATE`: FROM restaurante FOR UPDATE.'''",
    ],
)
def test_la_guarda_deja_pasar(codigo: str) -> None:
    assert _de(codigo) == (0, 0)


@pytest.mark.parametrize(
    "codigo",
    [
        "def f(consulta):\n return consulta.with_for_update()",
        "otro_modulo.consulta().with_for_update()",
        "s.refresh(fila, with_for_update=True)",
        "text(f'SELECT 1 FROM mesa FOR UPDATE OF {tabla}')",
    ],
)
def test_lo_que_no_puede_leer_tambien_falla(codigo: str) -> None:
    assert _de(codigo) == (0, 1)


@pytest.mark.parametrize(
    "codigo",
    [
        "def f():\n fin = ' FOR ' + 'UPDATE'\n return text('SELECT 1 FROM restaurante' + fin)",
        "update(Restaurante).values(id=nuevo)",
        "text('DELETE FROM restaurante WHERE id = :r')",
    ],
)
def test_lo_que_la_guarda_no_ve(codigo: str) -> None:
    """Los puntos ciegos, escritos: si alguno se cierra, esta prueba avisa y se quita de aquí."""
    assert _de(codigo) == (0, 0)


def test_el_mensaje_dice_que_usar_y_por_que() -> None:
    for parte in ("key_share=True", "FOR NO KEY UPDATE", "llave foránea", "of=", "EXCEPCIONES"):
        assert parte in QUE_HACER
