"""Escribe `docs/plan/perf/2026-12-26-conexiones-muertas.md` con lo que hay en `salidas/` (T-4.94).

    uv run python docs/plan/perf/2026-12-26-conexiones-muertas/informe.py [--comprobar]

Ninguna cifra a mano: salen de las salidas o de las constantes del código. `--comprobar` no escribe: sale
con 1 si el informe no es el que se escribiría.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
SALIDAS = AQUI / "salidas"
INFORME = AQUI.parent / "2026-12-26-conexiones-muertas.md"
sys.path.insert(0, str(RAIZ))

from app.db.conexion import PLAZOS  # noqa: E402
from app.services import (  # noqa: E402
    alertas,
    fotos_sin_uso,
    purga_importaciones,
    sesion,
)

ANTES = "commit-2ff184b"


def _json(nombre: str) -> Any:
    return json.loads((SALIDAS / nombre).read_text(encoding="utf-8"))


def tabla(cabeza: list[str], filas: list[list[Any]]) -> str:
    renglones = [cabeza, ["---"] * len(cabeza), *filas]
    return "\n".join("| " + " | ".join(str(c) for c in r) + " |" for r in renglones)


def s(ms: float | None) -> str:
    return "—" if ms is None else f"{ms / 1000:.1f} s"


def entre(xs: list[float], unidad: str = "", formato: str = "g") -> str:
    a, b = format(min(xs), formato), format(max(xs), formato)
    return f"{a}{unidad}" if a == b else f"entre {a} y {b}{unidad}"


def latidos(codigo: str, caso: str) -> list[dict[str, Any]]:
    archivos = [f"latidos-{codigo}-{caso}-telefonos.json"]
    archivos += [f"latidos-{codigo}-{caso}-telefonos-corrida-2.json"]
    return [_json(a) for a in archivos]


# --- lo que ve la gente ------------------------------------------------------------------------------


def seccion_mueren() -> str:
    filas = []
    for codigo, nombre in ((ANTES, "`master`"), ("ahora", "**T-4.94**")):
        for n, m in enumerate(latidos(codigo, "mueren"), 1):
            linea = m["cambio_por_la_linea"]
            filas.append(
                [
                    nombre,
                    n,
                    f"{linea['lineas']} de {m['lineas']}",
                    s(linea["tardan_ms"]["mediana"]),
                    f"{m['ven_el_cambio']} de {m['lineas']}",
                    s(m["tardan_ms"]["mediana"]),
                    s(m["tardan_ms"]["ultimo"]),
                    m["lecturas_fallidas"],
                ]
            )
    cabeza = [
        "Servidor",
        "Corrida",
        "Líneas que avisan del cambio",
        "Avisan en (mediana)",
        "Teléfonos que lo ven",
        "Mediana",
        "El último",
        "Lecturas que fallan",
    ]
    return tabla(cabeza, filas)


def seccion_parada() -> str:
    filas = []
    for codigo, nombre in ((ANTES, "`master`"), ("ahora", "**T-4.94**")):
        for n, m in enumerate(latidos(codigo, "120"), 1):
            c = m["conexiones"]["con_la_base_parada"]
            filas.append(
                [
                    nombre,
                    n,
                    c["en_la_base"],
                    c["esperando"],
                    f"{m['lecturas_fallidas']} de {m['lecturas']}",
                    s(m["tardan_ms"]["mediana"]),
                    s(m["tardan_ms"]["ultimo"]),
                ]
            )
    cabeza = [
        "Servidor",
        "Corrida",
        "Conexiones que se encuentra PostgreSQL",
        "Esperando a la vez en la API",
        "Lecturas que fallan",
        "Ven el cambio al volver (mediana)",
        "El último",
    ]
    return tabla(cabeza, filas)


# --- los tres momentos -------------------------------------------------------------------------------


def _quien(r: dict[str, Any], mira: float) -> str:
    if r["estado"] is None:
        return f"sin respuesta a los {mira:g} s"
    codigo = f" `{r['codigo']}`" if r["codigo"] else ""
    return f"{r['estado']}{codigo} a los {r['s']} s"


def seccion_momentos() -> tuple[str, float]:
    filas = []
    mira = 0.0
    for red in ("mudo", "drop"):
        antes, ahora = _json(f"momentos-antes-{red}.json"), _json(f"momentos-ahora-{red}.json")
        mira = antes["mira_s"]
        for a, b in zip(antes["momentos"], ahora["momentos"], strict=True):
            assert a["momento"] == b["momento"]

            def suelta(m: dict[str, Any], mira: float = mira) -> str:
                return (
                    f"sigue tomada a los {mira:g} s"
                    if m["suelta_s"] is None
                    else f"{m['suelta_s']} s"
                )

            filas.append(
                [
                    {"mudo": "algo en medio no reenvía", "drop": "se traga los paquetes"}[red],
                    a["momento"],
                    suelta(a),
                    f"**{suelta(b)}**",
                    _quien(a["personal"], mira),
                    _quien(b["personal"], mira),
                    _quien(b["comensal"], mira),
                ]
            )
    cabeza = [
        "La red",
        "Muere…",
        "La mesa, `master`",
        "La mesa, T-4.94",
        "El personal, `master`",
        "El personal, T-4.94",
        "El comensal (igual en los dos)",
    ]
    return tabla(cabeza, filas), mira


# --- lo que no se corta ------------------------------------------------------------------------------


def seccion_sentencias() -> tuple[str, dict[str, Any], dict[str, Any]]:
    quieta, cargada = _json("sentencias-quieta.json"), _json("sentencias-cargada.json")
    assert quieta["pasos"].keys() == cargada["pasos"].keys()
    orden = sorted(quieta["pasos"], key=lambda p: -cargada["pasos"][p].get("la_mas_larga_ms", 0))
    filas = [
        [
            paso,
            quieta["pasos"][paso]["sentencias"],
            f"{quieta['pasos'][paso].get('la_mas_larga_ms', 0):,.0f} ms",
            f"{cargada['pasos'][paso].get('la_mas_larga_ms', 0):,.0f} ms",
            f"{cargada['pasos'][paso].get('la_mas_callada_ms', 0):,.0f} ms",
            f"{cargada['pasos'][paso].get('entero_s', 0):.1f} s",
        ]
        for paso in orden
    ]
    cabeza = [
        "Qué",
        "Sentencias",
        "La más larga, máquina quieta",
        "La más larga, a tope",
        "Lo más callada una transacción, a tope",
        "Entero, a tope",
    ]
    return tabla(cabeza, filas), quieta, cargada


def _cargas() -> dict[str, dict[str, Any]]:
    lineas = (SALIDAS / "carga.jsonl").read_text(encoding="utf-8").splitlines()
    return {(d := json.loads(linea))["etiqueta"]: d for linea in lineas}


def _margen(corrida: dict[str, Any], que: str) -> dict[str, float]:
    suyos = [m[que] for m in corrida["margenes"]]
    return {
        "plazo_s": suyos[0]["plazo_s"],
        "cuantas": sum(m["cuantas"] for m in suyos),
        "la_mas_larga_s": max(m["la_mas_larga_s"] for m in suyos),
    }


def seccion_margenes(cargas: dict[str, dict[str, Any]]) -> str:
    normal, a_tope = cargas["margen"], cargas["margen-a-tope"]
    nombres = {
        "instante": "`BEGIN`, `ROLLBACK` y la comprobación del pool",
        "sentencia": "Las demás sentencias",
        "callada": "Una transacción abierta sin pedir nada",
    }
    filas = []
    for que, nombre in nombres.items():
        n, t = _margen(normal, que), _margen(a_tope, que)
        filas.append(
            [
                nombre,
                f"{n['plazo_s']:g} s",
                f"{n['cuantas']:,}",
                f"{n['la_mas_larga_s'] * 1000:,.0f} ms",
                f"{t['cuantas']:,}",
                f"{t['la_mas_larga_s'] * 1000:,.0f} ms",
            ]
        )
    cabeza = ["Espera", "Plazo", "Cuántas", "La más larga", "Cuántas, a tope", "La más larga, a tope"]
    return tabla(cabeza, filas)


def seccion_carga(cargas: dict[str, dict[str, Any]]) -> str:
    filas = []
    for etiqueta in ("antes-1", "antes-2", "ahora-1", "ahora-2"):
        c = cargas[etiqueta]
        filas.append([etiqueta.replace("antes", "`master`").replace("ahora", "**T-4.94**"), *_resumen(c)])
    return tabla(["Corrida", *CABEZA_CARGA], filas)


CABEZA_CARGA: list[str] = []


def _resumen(c: dict[str, Any]) -> list[Any]:
    raise NotImplementedError


def seccion_pruebas(bloque: str) -> tuple[str, int]:
    renglones = (SALIDAS / f"pruebas-{bloque}.tsv").read_text(encoding="utf-8").splitlines()[1:]
    partes = [r.split("\t") for r in renglones if not r.startswith("(sin romper nada)")]
    assert all(int(p[1]) > 0 for p in partes), "una mutación que nadie nota"
    return tabla(
        ["Qué se rompió" if bloque == "rotos" else "Pruebas", "En rojo", "Pasan"],
        [[p[0], p[1], p[2]] for p in partes],
    ), sum(int(p[1]) for p in partes)
