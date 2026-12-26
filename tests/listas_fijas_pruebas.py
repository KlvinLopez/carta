"""Qué listas de valores fijos manda cada consulta de la mesa (T-4.93), leído del código.

Lo comparten la regla (`tests/unit/test_listas_fijas.py`) y el generador del informe
(`docs/plan/perf/2026-12-25-plan-con-la-base-chica.py`): así «todas las consultas» es la misma
lista en los dos, y una nueva no se queda sin mirar en ninguno.
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
# Lo que corre en cada lectura o escritura de una mesa. Los siete del encargo de T-4.93 y los
# tres que esos llaman dentro de la misma transacción.
SERVICIOS = (
    "sesion",
    "ciclo",
    "comanda",
    "orden",
    "entrada",
    "llaves",
    "llamadas",
    "dudas",
    "estado_mesa",
    "correcciones",
)
ESCRITAS = {"en_fijos", "no_en_fijos"}  # `app/services/listas_fijas.py`
_DE_LISTA = {"in_": "IN", "not_in": "NOT IN", "notin_": "NOT IN"}


@dataclass(frozen=True)
class Sitio:
    """Una condición `columna IN / NOT IN / != valores` sobre una columna que no es un id."""

    archivo: str  # `sesion`
    funcion: str  # `dudas_pendientes`, o `<módulo>`
    columna: str  # `sobre.estado`
    operador: str  # `IN`, `NOT IN` o `!=`
    valores: str  # como están en el código
    linea: int
    escrita: bool  # con los valores en el SQL (`en_fijos` o `no_en_fijos`)

    @property
    def clave(self) -> tuple[str, str, str, str]:
        """Sin la línea ni los valores: lo que nombra una excepción."""
        return (self.archivo, self.funcion, self.columna, self.operador)


def _es_un_id(columna: ast.expr) -> bool:
    """Una lista de ids (o de huellas) sí es un parámetro: cambia en cada petición."""
    nombre = columna.attr if isinstance(columna, ast.Attribute) else ""
    return nombre == "id" or nombre.endswith(("_id", "_hash"))


def _alias(arbol: ast.AST) -> set[str]:
    """Los nombres que son una tabla con otro nombre (`por = aliased(MiembroSesion)`)."""
    return {
        destino.id
        for nodo in ast.walk(arbol)
        if isinstance(nodo, ast.Assign)
        and isinstance(nodo.value, ast.Call)
        and ast.unparse(nodo.value.func) == "aliased"
        for destino in nodo.targets
        if isinstance(destino, ast.Name)
    }


def _es_columna(nodo: ast.expr, alias: set[str]) -> bool:
    return (
        isinstance(nodo, ast.Attribute)
        and isinstance(nodo.value, ast.Name)
        and (nodo.value.id[:1].isupper() or nodo.value.id in alias)
    )


def _es_fijo(nodo: ast.expr) -> bool:
    """¿Es un valor del código? Un texto, una CONSTANTE o un miembro de un enumerado."""
    if isinstance(nodo, ast.Constant):
        return isinstance(nodo.value, str)
    ultimo = nodo.attr if isinstance(nodo, ast.Attribute) else getattr(nodo, "id", "")
    de_enumerado = (
        isinstance(nodo, ast.Attribute)
        and isinstance(nodo.value, ast.Name)
        and nodo.value.id[:1].isupper()
    )
    return ultimo.isupper() or de_enumerado


def es_constante(valores: str) -> bool:
    """¿Los valores de un sitio son una CONSTANTE del módulo (`ESTADOS_VIVOS`, `sesion.ESTADOS_VIVOS`) o una
    tupla de textos escrita ahí mismo?"""
    nodo = ast.parse(valores, mode="eval").body
    if isinstance(nodo, ast.Tuple):
        return all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in nodo.elts)
    if isinstance(nodo, ast.Attribute):
        return isinstance(nodo.value, ast.Name) and nodo.attr.isupper()
    return isinstance(nodo, ast.Name) and nodo.id.isupper()


def _con_funcion(arbol: ast.Module) -> Iterator[tuple[str, ast.AST]]:
    """Cada nodo con la función de primer nivel (o el método) en que está."""
    for nodo in arbol.body:
        dentro = [nodo]
        if isinstance(nodo, ast.ClassDef):
            dentro = list(nodo.body)
        for parte in dentro:
            es_funcion = isinstance(parte, ast.FunctionDef | ast.AsyncFunctionDef)
            nombre = parte.name if es_funcion else "<módulo>"  # type: ignore[attr-defined]
            for hijo in ast.walk(parte):
                yield nombre, hijo


def sitios(archivo: str, codigo: str) -> list[Sitio]:
    arbol = ast.parse(codigo)
    alias = _alias(arbol)
    encontrados: list[Sitio] = []
    for funcion, nodo in _con_funcion(arbol):
        if isinstance(nodo, ast.Call):
            nombre = nodo.func.attr if isinstance(nodo.func, ast.Attribute) else None
            suelto = nodo.func.id if isinstance(nodo.func, ast.Name) else None
            if nombre in _DE_LISTA and isinstance(nodo.func, ast.Attribute) and nodo.args:
                if _es_un_id(nodo.func.value):
                    continue
                columna, valores = nodo.func.value, nodo.args[0]
                operador, escrita = _DE_LISTA[nombre], False
            elif suelto in ESCRITAS and len(nodo.args) == 2:
                columna, valores = nodo.args
                operador, escrita = ("IN" if suelto == "en_fijos" else "NOT IN"), True
            else:
                continue
        elif (
            isinstance(nodo, ast.Compare)
            and len(nodo.ops) == 1
            and isinstance(nodo.ops[0], ast.NotEq)
            and _es_columna(nodo.left, alias)
            and not _es_un_id(nodo.left)
            and _es_fijo(nodo.comparators[0])
        ):
            columna, valores = nodo.left, nodo.comparators[0]
            operador, escrita = "!=", False
        else:
            continue
        encontrados.append(
            Sitio(
                archivo,
                funcion,
                ast.unparse(columna),
                operador,
                ast.unparse(valores),
                nodo.lineno,
                escrita,
            )
        )
    return sorted(encontrados, key=lambda s: s.linea)


def del_codigo(raiz: Path = RAIZ) -> list[Sitio]:
    """Todos los sitios de `SERVICIOS` en el checkout `raiz`."""
    return [
        sitio
        for archivo in SERVICIOS
        for sitio in sitios(
            archivo, (raiz / "app/services" / f"{archivo}.py").read_text(encoding="utf-8")
        )
    ]


# ---------------------------------------------------------------------------
# Lo que se queda como parámetro
# ---------------------------------------------------------------------------

_UNA_FILA = "busca por un id: lee las mismas filas de las dos formas"
_UNA_MESA = "lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas"
_UNA_PERSONA = "deja `uq_orden_viva_por_miembro`, pero lee las órdenes de una persona: una fila más"
_POR_LA_MESA = "deja `uq_sesion_viva_por_mesa`, pero entra por el id: lee las mismas filas"
_DUENOS = "los dueños de un restaurante: unas cuantas filas, y `ROLES_DUENO` se lee en cada llamada"

# `(archivo, función, columna, operador)` → cuántas listas de ésas van como parámetro y por qué. Las cifras
# están en el informe, que falla al escribirse si una de éstas cumple el criterio para cambiar. El número
# importa: en una función con dos iguales, una escrita y una no, volver atrás la escrita no cambia la clave.
SE_QUEDAN: dict[tuple[str, str, str, str], tuple[int, str]] = {
    ("sesion", "unirse", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("sesion", "_ordenes_vivas", "OrdenPersonal.estado", "IN"): (1, _UNA_MESA),
    ("ciclo", "_bloquear_viva", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("ciclo", "cuentas_en_la_mesa", "OrdenPersonal.estado", "IN"): (
        1,
        "con la base chica lee entera una tabla de cientos de filas; no llega a 1 ms y se quita sola",
    ),
    ("ciclo", "cerrar_cuentas_de_la_mesa", "MiembroSesion.estado", "IN"): (1, _UNA_MESA),
    ("ciclo", "_cuentas", "MiembroSesion.estado", "!="): (1, _UNA_MESA),
    ("ciclo", "_cuentas", "OrdenPersonal.estado", "IN"): (1, _UNA_MESA),
    ("ciclo", "mi_cuenta", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("comanda", "_sql_duenos", "OperadorRestaurante.rol", "IN"): (1, _DUENOS),
    ("comanda", "comandas_pendientes", "Comanda.estado", "IN"): (
        1,
        "el estado llega en la petición (`?estado=`): nunca se escribe en el SQL",
    ),
    ("comanda", "comandas_pendientes", "SesionGrupal.estado", "IN"): (
        1,
        "las llamadas sin atender: su índice parcial no nombra estados; con la base chica lee de más y no llega a 1 ms",
    ),
    ("comanda", "detalle_de_mesa", "MiembroSesion.estado", "!="): (1, _UNA_MESA),
    ("orden", "bloquear_para_pedir", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("orden", "orden_viva", "OrdenPersonal.estado", "IN"): (1, _UNA_PERSONA),
    ("orden", "mi_orden", "OrdenPersonal.estado", "IN"): (1, _UNA_PERSONA),
    ("orden", "_ordenes_vivas_bloqueadas", "OrdenPersonal.estado", "IN"): (1, _UNA_MESA),
    ("orden", "consumo_por_miembro", "OrdenPersonal.estado", "IN"): (1, _UNA_MESA),
    ("entrada", "_bloquear_viva", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("entrada", "_sin_lugar_para_otro", "MiembroSesion.estado", "NOT IN"): (1, _UNA_MESA),
    ("entrada", "_es_comensal_de", "MiembroSesion.estado", "NOT IN"): (1, _POR_LA_MESA),
    ("entrada", "_es_comensal_de", "SesionGrupal.estado", "IN"): (1, _POR_LA_MESA),
    ("entrada", "_en_otra_mesa", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("entrada", "_en_otra_mesa", "MiembroSesion.estado", "NOT IN"): (1, _UNA_FILA),
    ("entrada", "_miembro_en_lugar", "MiembroSesion.estado", "NOT IN"): (1, _UNA_FILA),
    ("entrada", "_ventana_abierta", "Comanda.estado", "IN"): (1, _UNA_MESA),
    ("entrada", "_la_misma_entrada", "SesionGrupal.estado", "IN"): (1, _POR_LA_MESA),
    ("entrada", "_la_misma_entrada", "MiembroSesion.estado", "NOT IN"): (1, _UNA_FILA),
    ("entrada", "_de_esta_mesa", "SesionGrupal.estado", "IN"): (1, _POR_LA_MESA),
    ("entrada", "autor_activo", "OperadorRestaurante.rol", "IN"): (1, _DUENOS),
    ("llaves", "dar_del_personal", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("llaves", "dador_vigente", "OperadorRestaurante.rol", "IN"): (1, _DUENOS),
    ("llaves", "dador_vigente", "MiembroSesion.estado", "IN"): (1, _UNA_FILA),
    ("llamadas", "_bloquear", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
    ("estado_mesa", "_estados_en_la_mesa", "MiembroSesion.estado", "!="): (1, _UNA_MESA),
}
