"""Qué listas de valores fijos manda cada consulta (T-4.93), leído del código de todo `app/`.

Lo comparten la regla (`tests/unit/test_listas_fijas.py`) y el generador del informe
(`docs/plan/perf/2026-12-25-plan-con-la-base-chica.py`): así «todas las consultas» es la misma
lista en los dos, y una nueva no se queda sin mirar en ninguno.

**Qué ve:** `in_`, `not_in`, `notin_` y `!=` (también al revés, `'x' != columna`) contra un valor del
código, en una columna que no es un id, escrita `Modelo.columna`, `models.Modelo.columna` o con un alias de
`aliased`. **Qué no ve:** `==` con un valor fijo (`ItemOrden.estado == "vigente"`), que también deja sin su
índice parcial al plan genérico; `or_(columna == …, columna == …)`, `not_(…)`, `is_distinct_from`,
`op("IN")`, `__table__.c.columna` y el SQL escrito a mano con `text`.
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
MODULO = (
    "listas_fijas"  # `app/services/listas_fijas.py`, el único sitio que escribe valores en el SQL
)
ESCRITAS = {"en_fijos", "no_en_fijos"}
_DE_LISTA = {"in_": "IN", "not_in": "NOT IN", "notin_": "NOT IN"}


@dataclass(frozen=True)
class Sitio:
    """Una condición `columna IN / NOT IN / != valores` sobre una columna que no es un id."""

    archivo: str  # `sesion` si es un servicio; si no, su ruta en `app/` (`core/idempotencia`)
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
    """Una lista de ids, de huellas o de códigos sí es un parámetro: cambia en cada petición."""
    nombre = columna.attr if isinstance(columna, ast.Attribute) else ""
    return nombre in ("id", "clave", "codigo_publico") or nombre.endswith(("_id", "_hash"))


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
    """`Modelo.columna`, `models.Modelo.columna` o `alias.columna`."""
    if not isinstance(nodo, ast.Attribute):
        return False
    if isinstance(nodo.value, ast.Attribute):
        return isinstance(nodo.value.value, ast.Name) and nodo.value.attr[:1].isupper()
    return isinstance(nodo.value, ast.Name) and (
        nodo.value.id[:1].isupper() or nodo.value.id in alias
    )


def _es_fijo(nodo: ast.expr) -> bool:
    """¿Es un valor del código? Un texto, una CONSTANTE o un miembro de un enumerado."""
    if isinstance(nodo, ast.Constant):
        return isinstance(nodo.value, str)
    ultimo = nodo.attr if isinstance(nodo, ast.Attribute) else getattr(nodo, "id", "")
    return ultimo.isupper() or _es_columna(nodo, set())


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
                consulta = isinstance(nodo.args[0], ast.Call) and "select" in ast.unparse(
                    nodo.args[0].func
                )
                if _es_un_id(nodo.func.value) or consulta:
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
        ):
            de_un_lado_o_del_otro = [
                (columna, valor)
                for columna, valor in (
                    (nodo.left, nodo.comparators[0]),
                    (nodo.comparators[0], nodo.left),
                )
                if _es_columna(columna, alias) and not _es_un_id(columna) and _es_fijo(valor)
            ]
            if not de_un_lado_o_del_otro:
                continue
            columna, valores = de_un_lado_o_del_otro[0]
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


def archivos(raiz: Path = RAIZ) -> Iterator[tuple[str, str]]:
    """`(nombre, código)` de cada archivo de `app/`, menos el que escribe los valores."""
    for ruta in sorted((raiz / "app").rglob("*.py")):
        if ruta.stem == MODULO:
            continue
        es_servicio = ruta.parent == raiz / "app/services"
        nombre = ruta.stem if es_servicio else str(ruta.relative_to(raiz / "app").with_suffix(""))
        yield nombre, ruta.read_text(encoding="utf-8")


def del_codigo(raiz: Path = RAIZ) -> list[Sitio]:
    """Todos los sitios de `app/` en el checkout `raiz`."""
    return [sitio for nombre, codigo in archivos(raiz) for sitio in sitios(nombre, codigo)]


# ---------------------------------------------------------------------------
# Cómo se llama a `en_fijos` y `no_en_fijos`
# ---------------------------------------------------------------------------


def _de_arriba(arbol: ast.Module) -> tuple[set[str], set[str]]:
    """Los nombres que sólo se definen en el nivel del módulo, y cuáles de ellos son módulos de `app/`."""
    nombres: set[str] = set()
    modulos: set[str] = set()
    propios: set[int] = set()
    for nodo in arbol.body:
        if isinstance(nodo, ast.ImportFrom):
            propios.add(id(nodo))
            carpeta = RAIZ / (nodo.module or "").replace(".", "/")
            for a in nodo.names:
                nombres.add(a.asname or a.name)
                if (carpeta / f"{a.name}.py").is_file():
                    modulos.add(a.asname or a.name)
        elif isinstance(nodo, ast.Assign | ast.AnnAssign):
            destinos = nodo.targets if isinstance(nodo, ast.Assign) else [nodo.target]
            for destino in destinos:
                if isinstance(destino, ast.Name):
                    nombres.add(destino.id)
                    propios.add(id(destino))
    dentro: set[str] = set()
    for nodo in ast.walk(arbol):
        if id(nodo) in propios:
            continue
        if isinstance(nodo, ast.Name) and not isinstance(nodo.ctx, ast.Load):
            dentro.add(nodo.id)
        elif isinstance(nodo, ast.arg):
            dentro.add(nodo.arg)
        elif isinstance(nodo, ast.Import | ast.ImportFrom):
            dentro |= {a.asname or a.name for a in nodo.names}
        elif isinstance(nodo, ast.Global | ast.Nonlocal):
            dentro |= {*nodo.names}
    return nombres - dentro, modulos - dentro


def _es_constante(nodo: ast.expr, nombres: set[str], modulos: set[str]) -> bool:
    """Una CONSTANTE del módulo (`ESTADOS_VIVOS`), la de otro módulo de `app/` (`sesion.ESTADOS_VIVOS`) o una
    tupla de textos escrita ahí mismo."""
    if isinstance(nodo, ast.Tuple):
        return all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in nodo.elts)
    if isinstance(nodo, ast.Attribute):
        return isinstance(nodo.value, ast.Name) and nodo.value.id in modulos and nodo.attr.isupper()
    return isinstance(nodo, ast.Name) and nodo.id in nombres and nodo.id.isupper()


def mal_llamadas(codigo: str) -> list[str]:
    """Cada uso de `en_fijos` o `no_en_fijos` que podría dejar pasar un valor que no es del código, o que la
    regla no sabría ver: se importan con su nombre y se llaman con la columna y una constante."""
    arbol = ast.parse(codigo)
    nombres, modulos = _de_arriba(arbol)
    faltas, buenas = [], set()
    for nodo in ast.walk(arbol):
        if isinstance(nodo, ast.Import):
            if any(MODULO in a.name for a in nodo.names):
                faltas.append((nodo.lineno, "importa el módulo entero"))
        elif isinstance(nodo, ast.ImportFrom):
            if (nodo.module or "").endswith(MODULO):
                if any(a.name not in ESCRITAS or a.asname for a in nodo.names):
                    faltas.append((nodo.lineno, "importa con otro nombre, o algo que es de dentro"))
            elif any(a.name == MODULO for a in nodo.names):
                faltas.append((nodo.lineno, "importa el módulo entero"))
        elif (
            isinstance(nodo, ast.Call)
            and isinstance(nodo.func, ast.Name)
            and nodo.func.id in ESCRITAS
        ):
            buenas.add(id(nodo.func))
            if len(nodo.args) != 2 or nodo.keywords:
                faltas.append((nodo.lineno, "no lleva la columna y los valores, en ese orden"))
            elif not _es_constante(nodo.args[1], nombres, modulos):
                faltas.append((nodo.lineno, "los valores no son una constante del módulo"))
    for nodo in ast.walk(arbol):
        suelto = isinstance(nodo, ast.Name) and nodo.id in ESCRITAS and id(nodo) not in buenas
        if suelto or (isinstance(nodo, ast.Attribute) and nodo.attr in ESCRITAS):
            faltas.append((nodo.lineno, "se usa sin llamarla por su nombre"))  # type: ignore[attr-defined]
    faltas += [
        (n, "`literal_execute` sólo va en `listas_fijas.py`")
        for n, linea in enumerate(codigo.splitlines(), start=1)
        if "literal_execute" in linea
    ]
    return [f"{linea}: {falta}" for linea, falta in sorted(faltas)]


# ---------------------------------------------------------------------------
# Lo que se queda como parámetro
# ---------------------------------------------------------------------------

_UNA_FILA = "busca por un id: lee las mismas filas de las dos formas"
_UNA_MESA = "lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas"
_UNA_PERSONA = "deja `uq_orden_viva_por_miembro`, pero lee las órdenes de una persona: una fila más"
_POR_LA_MESA = "deja `uq_sesion_viva_por_mesa`, pero entra por el id: lee las mismas filas"
_DUENOS = "los dueños de un restaurante: unas cuantas filas, y `ROLES_DUENO` se lee en cada llamada"

# Las de la mesa. `(archivo, función, columna, operador)` → cuántas listas de ésas van como parámetro y por
# qué. Las cifras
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
    ("analitica", "_zona_del_miembro", "MiembroSesion.estado", "!="): (1, _UNA_FILA),
    ("analitica", "_zona_del_miembro", "SesionGrupal.estado", "IN"): (1, _UNA_FILA),
}

# Las que no corren al leer ni al escribir una mesa. El informe **no las mide**: si una pasa a correr en la
# mesa, se mide y cambia de lista.
_CORREO = "el correo o el teléfono de un dueño: busca por la cuenta o por el restaurante"
_PANEL = "el panel del dueño: busca por la cuenta y el restaurante"
_BAJA = "dar de baja un restaurante: una vez, y sólo lo de ese restaurante"
_IMPORTACION = "importar una carta: sólo al subirla, al reintentarla o al ver las que siguen"
_PURGA = "la purga de importaciones, en el trabajo periódico"
FUERA_DE_LA_MESA: dict[tuple[str, str, str, str], tuple[int, str]] = {
    ("aceptaciones", "de_sus_restaurantes", "OperadorRestaurante.rol", "IN"): (1, _PANEL),
    ("aceptaciones", "todos", "OperadorRestaurante.rol", "IN"): (
        1,
        "la lista de a quién escribirle, que alguien de Carta pide a mano: lee todos los restaurantes",
    ),
    ("alertas", "leer_destino", "OperadorRestaurante.rol", "IN"): (1, _CORREO),
    ("bajas", "_del_propietario", "OperadorRestaurante.rol", "IN"): (1, _BAJA),
    ("bajas", "_exigir_mesas_cerradas", "SesionGrupal.estado", "IN"): (1, _BAJA),
    ("bajas", "dar_de_baja", "ImportacionMenu.estado", "IN"): (1, _BAJA),
    ("correo_comprobado", "columnas_del_correo", "OperadorRestaurante.rol", "IN"): (1, _CORREO),
    ("correo_comprobado", "_es_dueno", "OperadorRestaurante.rol", "IN"): (1, _CORREO),
    ("correo_comprobado", "_por_atender", "OperadorRestaurante.rol", "IN"): (1, _CORREO),
    ("correo_comprobado", "_apartar_otro_telefono", "OperadorRestaurante.rol", "IN"): (1, _CORREO),
    ("derechos", "_sus_restaurantes", "otro.c.rol", "IN"): (
        1,
        "el comando que quita los datos de una persona (T-4.108): lo corre alguien a mano",
    ),
    ("importaciones", "contar_en_curso", "ImportacionMenu.estado", "IN"): (1, _IMPORTACION),
    ("importaciones", "_en_la_ventana", "ImportacionMenu.estado", "IN"): (1, _IMPORTACION),
    ("importaciones", "exigir_cuota_del_dia", "ImportacionMenu.estado", "IN"): (1, _IMPORTACION),
    ("metricas", "consulta_cargos", "OrdenPersonal.estado", "IN"): (
        1,
        "el resumen del panel: busca por los ids de las sesiones liberadas sin cobrar",
    ),
    ("operadores", "restaurante_del_dueno", "OperadorRestaurante.rol", "IN"): (1, _PANEL),
    ("purga_importaciones", "_sin_confirmar_vencida", "ImportacionMenu.estado", "!="): (2, _PURGA),
    ("purga_importaciones", "contar_sin_confirmar", "ImportacionMenu.estado", "!="): (1, _PURGA),
    ("telefonos_dueno", "_es_de_un_dueno", "OperadorRestaurante.rol", "IN"): (1, _CORREO),
}
