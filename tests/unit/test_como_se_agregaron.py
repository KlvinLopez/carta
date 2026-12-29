"""T-4.132: toda lista de platillos sale como se agregaron, o dice por qué va por `id`.

Hay dos clases de orden sobre `item_orden` y sobre su reparto. El que decide **qué ve una persona** usa
`como_se_agregaron()` (en SQL) o `lugar_en_la_lista()` (en Python). El que hace que **los candados se tomen
siempre igual**, o que una suma se arme por ítem, va por `id` y no se cambia: con otro orden, dos
transacciones se abrazan. Una consulta nueva que falte aquí hace fallar la prueba.

No ve un `sorted()` sobre ids sueltos (`correcciones.perdio_su_lugar`, que escribe por `id` un movimiento por
cargo) ni una lista **sin** orden: PostgreSQL no promete ninguno.
"""

from __future__ import annotations

import ast
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy.dialects import postgresql

from app.services.como_se_agregaron import como_se_agregaron, lugar_en_la_lista

RAIZ = Path(__file__).resolve().parents[2]
TABLAS = ("ItemOrden", "RepartoCargo")

POR_ITEM = "RepartoCargo.item_id, RepartoCargo.posicion, RepartoCargo.id"
SUMA = "ItemOrden.id, RepartoCargo.posicion, RepartoCargo.id"
# Las que no usan `como_se_agregaron()`: cuál, en qué orden va y por qué. Cambiar el orden de una también
# falla: el de un candado no es una preferencia.
OTRO_ORDEN = {
    # Candados
    ("correcciones.py", "_en_comandas", "ItemOrden.id"): "comandas `FOR SHARE`; ordena al salir",
    ("correcciones.py", "_mover_la_cuenta", "RepartoCargo.item_id"): "el reparto, `FOR UPDATE`",
    ("orden.py", "refrescar_precios", "ItemOrden.id"): "escribe cada ítem; ordena al salir",
    # Sumas y búsquedas por ítem: nadie ve el orden
    ("orden.py", "consumo_por_miembro", SUMA): "suma",
    ("metricas.py", "consulta_cargos", SUMA): "suma",
    ("ciclo.py", "_cuentas", POR_ITEM): "el reparto de cada ítem, por posición",
    # Dentro de cada pedido, como se agregó; lo que no tiene hora, por nombre, como salía.
    (
        "derechos.py",
        "_ficha_comensal",
        "OrdenPersonal.confirmada_en.nulls_last(), agregado_en, Platillo.nombre, "
        "ItemOrden.notas.nulls_last(), item_id",
    ): "la copia de sus datos",
}


def otros_ordenes(codigo: str) -> list[tuple[str, str]]:
    """Las que ordenan platillos sin `como_se_agregaron()` ni `lugar_en_la_lista()`: en qué función y con
    qué orden."""
    arbol = ast.parse(codigo)
    dentro_de = {hijo: nodo for nodo in ast.walk(arbol) for hijo in ast.iter_child_nodes(nodo)}

    def funcion(nodo: ast.AST) -> str:
        while nodo in dentro_de:
            nodo = dentro_de[nodo]
            if isinstance(nodo, ast.FunctionDef | ast.AsyncFunctionDef):
                return nodo.name
        return "<módulo>"

    halladas = []
    for nodo in ast.walk(arbol):
        orden = ""
        if isinstance(nodo, ast.Constant) and isinstance(nodo.value, str):
            mal = "FROM item_orden" in nodo.value and "ORDER BY" in nodo.value
        elif not isinstance(nodo, ast.Call):
            continue
        elif isinstance(nodo.func, ast.Attribute) and nodo.func.attr == "order_by":
            orden = ", ".join(ast.unparse(a) for a in nodo.args)
            # La consulta entera: `order_by` es el último eslabón, o casi, de `select(…).where(…)`.
            de_platillos = any(t in ast.unparse(nodo) for t in TABLAS)
            mal = de_platillos and "como_se_agregaron()" not in orden
        elif ast.unparse(nodo.func).endswith(("sorted", ".sort")):
            escrito = ast.unparse(nodo)
            mal = "item_id" in escrito and "lugar_en_la_lista" not in escrito
        else:
            continue
        if mal:
            halladas.append((funcion(nodo), orden))
    return halladas


def test_toda_lista_de_platillos_va_como_se_agregaron_o_dice_por_que_no() -> None:
    app = RAIZ / "app"
    halladas = [
        (str(archivo.relative_to(app)).removeprefix("services/"), *hallada)
        for archivo in app.rglob("*.py")
        for hallada in otros_ordenes(archivo.read_text(encoding="utf-8"))
    ]
    assert sorted(halladas) == sorted(OTRO_ORDEN)


@pytest.mark.parametrize(
    ("linea", "falla"),
    [
        ("select(ItemOrden).order_by(ItemOrden.id)", True),
        ("select(ItemOrden).where(x).order_by(ItemOrden.id).limit(3)", True),
        ("select(P.nombre).join(ItemOrden, y).order_by(P.nombre)", True),
        ("select(RepartoCargo).order_by(RepartoCargo.item_id)", True),
        ("select(ItemOrden).order_by(ItemOrden.agregado_en)", True),  # dos sin hora: al azar
        ("text('SELECT id FROM item_orden ORDER BY id')", True),
        ("sorted(items, key=lambda i: i.item_id)", True),
        ("items.sort(key=lambda i: i.item_id)", True),
        ("select(ItemOrden).order_by(*como_se_agregaron())", False),
        ("select(ItemOrden).order_by(M.unido_en, M.id, *como_se_agregaron())", False),
        ("sorted(items, key=lambda i: lugar_en_la_lista(i.agregado_en, i.item_id))", False),
        ("select(M).order_by(M.id)", False),
        ("select(ItemOrden.id).limit(1)", False),
    ],
)
def test_que_mira_la_regla(linea: str, falla: bool) -> None:
    halladas = otros_ordenes(f"def f():\n    {linea}\n")
    assert [funcion for funcion, _ in halladas] == (["f"] if falla else [])


def test_dice_en_que_orden_va_cada_una() -> None:
    codigo = "def f():\n    select(ItemOrden).order_by(ItemOrden.id, M.id).with_for_update()\n"
    assert otros_ordenes(codigo) == [("f", "ItemOrden.id, M.id")]


def test_sin_hora_va_delante_y_se_desempata_por_id() -> None:
    """En Python y en SQL, lo mismo: lo comprueban juntos las lecturas de
    `tests/integration/test_orden_de_los_platillos.py`."""
    temprano, tarde = (datetime(2026, 12, 29, 21, m, tzinfo=UTC) for m in (0, 5))
    uno, dos = UUID(int=1), UUID(int=2)
    filas = [(tarde, uno), (temprano, dos), (None, dos), (temprano, uno), (None, uno)]
    assert sorted(filas, key=lambda f: lugar_en_la_lista(*f)) == [
        (None, uno),
        (None, dos),
        (temprano, uno),
        (temprano, dos),
        (tarde, uno),
    ]
    sql = [str(e.compile(dialect=postgresql.dialect())) for e in como_se_agregaron()]  # type: ignore[no-untyped-call]
    assert sql == ["item_orden.agregado_en ASC NULLS FIRST", "item_orden.id ASC"]
