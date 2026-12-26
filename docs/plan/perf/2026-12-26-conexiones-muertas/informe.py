"""Escribe `docs/plan/perf/2026-12-26-conexiones-muertas.md` con lo que hay en `salidas/` (T-4.94).

    uv run python docs/plan/perf/2026-12-26-conexiones-muertas/informe.py [--comprobar]

Ninguna cifra a mano: salen de las salidas o de las constantes del código. `--comprobar` no escribe: sale
con 1 si el informe no es el que se escribiría.
"""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
SALIDAS = AQUI / "salidas"
INFORME = AQUI.parent / "2026-12-26-conexiones-muertas.md"
sys.path.insert(0, str(RAIZ))

from app.api.salud import READY_TIMEOUT_SEGUNDOS  # noqa: E402
from app.db.conexion import _VUELTAS_DE_GRACIA, PLAZOS  # noqa: E402
from app.services import alertas, avisos, orden, sesion  # noqa: E402
from tests.vuelta_de_g1 import MARGEN, terminos  # noqa: E402

ANTES = "commit-2ff184b"
PRIMERA = "5137df1"  # la primera versión de T-4.94, la de un temporizador por viaje
SERVIDOR = {
    "antes": "`master`",
    "ahora": "**T-4.94**",
    "por-viaje": "Con un temporizador por viaje",
}
A_TOPE = (1, 2, 3)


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


def latidos(codigo: str, caso: str) -> dict[str, Any]:
    """La segunda corrida, la que se hizo con el código que se entrega. La primera queda en `salidas/`."""
    leido: dict[str, Any] = _json(f"latidos-{codigo}-{caso}-telefonos-corrida-2.json")
    return leido


# --- lo que ve la gente ------------------------------------------------------------------------------


def seccion_mueren() -> str:
    filas = []
    for codigo, nombre in ((ANTES, "`master`"), ("ahora", "**T-4.94**")):
        m = latidos(codigo, "mueren")
        linea = m["cambio_por_la_linea"]
        filas.append(
            [
                nombre,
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
        m = latidos(codigo, "120")
        c = m["conexiones"]["con_la_base_parada"]
        filas.append(
            [
                nombre,
                c["en_la_base"],
                c["esperando"],
                f"{m['lecturas_fallidas']:,} de {m['lecturas']:,}",
                s(m["tardan_ms"]["mediana"]),
                s(m["tardan_ms"]["ultimo"]),
            ]
        )
    cabeza = [
        "Servidor",
        "Conexiones que se encuentra PostgreSQL",
        "Esperando a la vez en la API",
        "Lecturas que fallan",
        "Ven el cambio al volver (mediana)",
        "El último",
    ]
    return tabla(cabeza, filas)


# --- los tres momentos -------------------------------------------------------------------------------


def _momentos() -> dict[str, dict[str, list[dict[str, Any]]]]:
    """momento → `antes`/`ahora` → lo de las dos redes."""
    salida: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for codigo in ("antes", "ahora"):
        for red in ("mudo", "drop"):
            for m in _json(f"momentos-{codigo}-{red}.json")["momentos"]:
                salida.setdefault(m["momento"], {}).setdefault(codigo, []).append(m)
    return salida


def seccion_momentos() -> str:
    mira = _json("momentos-antes-mudo.json")["mira_s"]
    filas = []
    for momento, m in _momentos().items():
        sueltas = {
            codigo: f"sigue tomada a los {mira:g} s"
            if any(x["suelta_s"] is None for x in m[codigo])
            else f"{max(x['suelta_s'] for x in m[codigo])} s"
            for codigo in ("antes", "ahora")
        }
        filas.append([momento.capitalize(), sueltas["antes"], f"**{sueltas['ahora']}**"])
    return tabla(
        ["El worker muere…", "`master`: la mesa se suelta", "T-4.94: la mesa se suelta"], filas
    )


def seccion_mientras() -> str:
    mira = _json("momentos-antes-mudo.json")["mira_s"]

    def dice(xs: list[dict[str, Any]]) -> str:
        if all(x["estado"] is None for x in xs):
            return f"sin respuesta a los {mira:g} s"
        estados = sorted(
            {f"{x['estado']}" + (f" `{x['codigo']}`" if x["codigo"] else "") for x in xs}
        )
        return f"{' o '.join(estados)}, {entre([x['s'] for x in xs], ' s')}"

    filas = [
        [
            momento.capitalize(),
            dice([x["comensal"] for x in m["antes"]]),
            dice([x["comensal"] for x in m["ahora"]]),
            dice([x["personal"] for x in m["antes"]]),
            dice([x["personal"] for x in m["ahora"]]),
        ]
        for momento, m in _momentos().items()
    ]
    cabeza = ["El worker muere…", "Comensal, `master`", "Comensal, T-4.94", "Personal, `master`"]
    return tabla([*cabeza, "Personal, T-4.94"], filas)


# --- lo que no se corta ------------------------------------------------------------------------------


def seccion_sentencias() -> tuple[str, dict[str, Any], dict[str, Any]]:
    quieta, cargada = _json("sentencias-quieta.json"), _json("sentencias-cargada.json")
    assert quieta["pasos"].keys() == cargada["pasos"].keys()
    por_larga = sorted(
        quieta["pasos"], key=lambda p: -cargada["pasos"][p].get("la_mas_larga_ms", 0)
    )
    filas = [
        [
            paso,
            quieta["pasos"][paso]["sentencias"],
            f"{quieta['pasos'][paso].get('la_mas_larga_ms', 0):,.0f} ms",
            f"{cargada['pasos'][paso].get('la_mas_larga_ms', 0):,.0f} ms",
            f"{cargada['pasos'][paso].get('la_mas_callada_ms', 0):,.0f} ms",
            f"{cargada['pasos'][paso].get('entero_s', 0):.1f} s",
        ]
        for paso in por_larga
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
    cabeza = [
        "Espera",
        "Plazo",
        "Cuántas",
        "La más larga",
        "Cuántas, a tope",
        "La más larga, a tope",
    ]
    return tabla(cabeza, filas)


def seccion_carga(cargas: dict[str, dict[str, Any]]) -> str:
    filas = []
    for etiqueta in ("antes-1", "antes-2", "ahora-1", "ahora-2"):
        c = cargas[etiqueta]
        codigo, corrida = etiqueta.split("-")
        filas.append(
            [
                SERVIDOR[codigo],
                corrida,
                f"{c['peticiones']:,}",
                c["errores_5xx_o_red"],
                f"{c['clases']['lectura']['p95']:,.0f} ms",
                f"{c['clases']['escritura']['p95']:,.0f} ms",
                f"{c['visible']['contenido']['p95']:,.0f} ms",
                f"{c['cpu']['api_pct_de_2_nucleos']:g} %",
                f"{c['cpu']['pg_pct_de_1_nucleo']:g} %",
            ]
        )
    cabeza = [
        "Servidor",
        "Corrida",
        "Peticiones",
        "5xx o red",
        "Lectura, p95",
        "Escritura, p95",
        "El comensal ve el cambio, p95",
        "CPU de la API (2 núcleos)",
        "CPU de PostgreSQL (1 núcleo)",
    ]
    return tabla(cabeza, filas)


def _de_503(c: dict[str, Any]) -> int:
    return sum(n for que, n in c["estados"].items() if que.endswith(" 503"))


MIDE: dict[str, Callable[[Any], float]] = {
    "los 503": _de_503,
    "el p95 de escritura": lambda c: float(c["clases"]["escritura"]["p95"]),
}


def _es_peor(cargas: dict[str, dict[str, Any]], codigo: str) -> str:
    """La regla, escrita antes de ver los números: la peor de `master` es mejor que la mejor del otro."""
    en = [
        que
        for que, mide in MIDE.items()
        if max(mide(cargas[f"antes-a-tope-{n}"]) for n in A_TOPE)
        < min(mide(cargas[f"{codigo}-a-tope-{n}"]) for n in A_TOPE)
    ]
    if en:
        return f"sale peor que `master` en {' y en '.join(en)}"
    return "se cruza con `master` en las dos medidas: no se demuestra ninguna diferencia"


def seccion_a_tope(cargas: dict[str, dict[str, Any]]) -> tuple[str, str]:
    filas = []
    for codigo, nombre in SERVIDOR.items():
        corridas = [cargas[f"{codigo}-a-tope-{n}"] for n in A_TOPE]

        def las_tres(mide: Callable[[Any], float], decimales: int, corridas: Any = corridas) -> str:
            return ", ".join(f"{n:,.{decimales}f}" for n in sorted(map(mide, corridas)))

        filas.append(
            [
                nombre,
                las_tres(lambda c: float(c["peticiones"]), 0),
                las_tres(_de_503, 0),
                las_tres(lambda c: c["clases"]["lectura"]["p95"] / 1000, 1) + " s",
                las_tres(lambda c: c["clases"]["escritura"]["p95"] / 1000, 1) + " s",
                las_tres(lambda c: c["visible"]["contenido"]["p95"] / 1000, 1) + " s",
            ]
        )
    cabeza = [
        "Servidor",
        "Peticiones",
        "Fallan con 503",
        "Lectura, p95",
        "Escritura, p95",
        "El comensal ve el cambio, p95",
    ]
    dice = (
        f"**T-4.94 {_es_peor(cargas, 'ahora')}.** Con un temporizador por viaje, "
        f"que era su primera versión, {_es_peor(cargas, 'por-viaje')}."
    )
    return tabla(cabeza, filas), dice


def seccion_costo() -> str:
    us = _json("costo.json")["mediana_us"]
    fases = {
        "sacarla": "Sacarla del pool (la comprueba, tres viajes)",
        "primera": "`BEGIN` y la primera sentencia",
        "otras_dos": "Otras dos sentencias",
        "confirmar": "`COMMIT` y devolverla",
        "reloj": "**Todo, de reloj**",
        "cpu": "Procesador del worker",
    }
    codigos = {
        "master": "`master`",
        "entero": "**T-4.94**",
        "por_viaje": "Con un temporizador por viaje",
    }
    filas = [[nombre, *(f"{us[v][que]} µs" for v in codigos)] for que, nombre in fases.items()]
    return tabla(["Fase", *codigos.values()], filas)


def seccion_pausas() -> tuple[str, dict[str, Any]]:
    """Una base viva que se detiene: cuántas transacciones fallan. Y con la base parada, las que se abren."""
    medido: dict[str, Any] = _json("pausas.json")
    filas = []
    for pausa in sorted({m["pausa_s"] for m in medido["pausas"]}):
        fila = [f"{pausa:g} s"]
        for codigo in ("antes", "ahora"):
            suyas = [m for m in medido["pausas"] if (m["pausa_s"], m["codigo"]) == (pausa, codigo)]
            fila += [
                ", ".join(f"{m['fallidas']}" for m in suyas),
                f"{sum(m['hechas'] for m in suyas) / len(suyas):,.0f}",
            ]
        filas.append(fila)
    cabeza = ["Cada pausa dura", "Fallan, `master`", "De", "Fallan, **T-4.94**", "De"]
    return tabla(cabeza, filas), medido


def seccion_pruebas(bloque: str) -> tuple[str, int]:
    renglones = (SALIDAS / f"pruebas-{bloque}.tsv").read_text(encoding="utf-8").splitlines()[1:]
    partes = [r.split("\t") for r in renglones if not r.startswith("(sin romper nada)")]
    assert all(int(p[1]) > 0 for p in partes), "una mutación que nadie nota"
    return tabla(
        ["Qué se rompió" if bloque == "rotos" else "Pruebas", "En rojo", "Pasan"],
        [[p[0], p[1], p[2]] for p in partes],
    ), sum(int(p[1]) for p in partes)


# --- el texto ----------------------------------------------------------------------------------------


def texto() -> str:
    mueren = {c: latidos(c, "mueren") for c in (ANTES, "ahora")}
    parada = {c: latidos(c, "120") for c in (ANTES, "ahora")}
    ultimo = {c: s(m["tardan_ms"]["ultimo"]) for c, m in mueren.items()}
    mediana = {c: s(m["tardan_ms"]["mediana"]) for c, m in mueren.items()}
    en_la_base = {c: m["conexiones"]["con_la_base_parada"]["en_la_base"] for c, m in parada.items()}
    sentencias, quieta, cargada = seccion_sentencias()
    larga = max(cargada["pasos"], key=lambda p: cargada["pasos"][p].get("la_mas_larga_ms", 0))
    larga_s = cargada["pasos"][larga]["la_mas_larga_ms"] / 1000
    callada = max(cargada["pasos"], key=lambda p: cargada["pasos"][p].get("la_mas_callada_ms", 0))
    callada_s = cargada["pasos"][callada]["la_mas_callada_ms"] / 1000
    base = cargada["base"]
    cargas = _cargas()
    a_tope = cargas["margen-a-tope"]
    registro = [cargas[e]["registro"] for e in ("ahora-1", "ahora-2", "margen", "margen-a-tope")]
    assert not any(sum(x.values()) for x in registro), "un plazo cortó algo legítimo: dilo"
    instante_a_tope = _margen(a_tope, "instante")["la_mas_larga_s"]
    tabla_a_tope, veredicto = seccion_a_tope(cargas)
    costo = _json("costo.json")["mediana_us"]
    pausas, pausado = seccion_pausas()
    abiertas = {(m["codigo"], m["se_van"]): m["abiertas"] for m in pausado["paradas"]}
    antes, en_rojo = seccion_pruebas("antes")
    rotos, _ = seccion_pruebas("rotos")
    red = (SALIDAS / "red.txt").read_text(encoding="utf-8").splitlines()
    assert red and all(linea.startswith("PASSED") for linea in red)
    entorno = _json("entorno.json")
    nucleo = _json("momentos-antes-drop.json")["nucleo"]
    solo_horas = (
        int(nucleo["tcp_keepalive_time"])
        + int(nucleo["tcp_keepalive_intvl"]) * int(nucleo["tcp_keepalive_probes"])
    ) / 3600
    cuenta = terminos()
    calla = sum(segundos for _, segundos in cuenta)
    p = PLAZOS
    master = ANTES.removeprefix("commit-")
    parada_s = parada["ahora"]["base_parada_s"]
    suelta_s = max(x["suelta_s"] for m in _momentos().values() for x in m["ahora"])
    instante_primera = _margen(_json(f"margen-a-tope-{PRIMERA}.json"), "instante")["la_mas_larga_s"]
    vueltas_de_pausas = len(pausado["pausas"]) // (
        2 * len({m["pausa_s"] for m in pausado["pausas"]})
    )
    comensal_s = orden.PLAZO_CANDADO_COMENSAL_MS / 1000
    normal = cargas["ahora-1"]
    restaurantes, dura_s = normal["params"]["restaurantes"], normal["duracion_s"]
    env = (RAIZ / "migrations/env.py").read_text(encoding="utf-8")
    [minutos_de_migrar] = re.findall(r'^STATEMENT_TIMEOUT = "(\d+)min"$', env, re.MULTILINE)
    ida = p.keepalive_idle_s + 3 * p.keepalive_cada_s
    minutos = alertas.CANDADO_QUIETO_S / 60
    return f"""# Conexiones a la base que mueren sin avisar (T-4.94)

26 de diciembre de 2026. **Lo escribe `2026-12-26-conexiones-muertas/informe.py`: no se edita a mano.** Medido en una máquina de {entorno["nucleos"]} núcleos con PostgreSQL {entorno["postgresql"]}; `master` es `{master}`.

## En corto

Una conexión con la base puede morir sin que nadie avise: el equipo de la base se cae, o algo en medio deja de reenviar. Hasta hoy el servidor la esperaba para siempre.

- **Mueren todas a la vez y la base sigue bien:** el teléfono ve el cambio en {mediana["ahora"]} (mediana) y el último en {ultimo["ahora"]}. Con `master`, {mediana[ANTES]} y {ultimo[ANTES]}.
- **Un worker muere con una mesa tomada:** la base la suelta en {suelta_s:.0f} s. Con `master` seguía tomada cuando se dejó de mirar.
- **Con la base parada {parada_s} s** se abren menos conexiones que antes: {en_la_base["ahora"]} frente a {en_la_base[ANTES]}.
- **No corta lo lento a propósito:** la sentencia legítima más larga, con {base["comensales"]:,} comensales de historial y la máquina a tope, tarda {larga_s:.1f} s de {p.sentencia_base_s:g} ({larga}).

## 1. Cómo se reproduce

De dos maneras, y ninguna le pide a la base que cierre (`pg_terminate_backend` avisa, y ése no es el caso):

- **Un cable que deja de reenviar** (`tests/cable_pruebas.py`): la API habla con la base por un intermediario que un día calla. TCP sigue contestando, así que para el sistema operativo las dos conexiones están sanas. Corre siempre, también en la CI.
- **La red tira los paquetes** (`tests/iptables_pruebas.py`): reglas `DROP` con los dos puertos de cada conexión de la prueba, que se quitan al terminar aunque falle. Pide ser root: corre a mano (`PONER_REGLAS_DE_IPTABLES=si uv run pytest -m red tests/red`) y en la CI sale contada como `deselected`.

## 2. Mueren todas las conexiones y la base sigue bien

`latidos.mjs … mueren telefonos`: {mueren["ahora"]["lineas"]} teléfonos con su línea abierta. Las conexiones de los dos workers mueren calladas y después cambia la mesa.

{seccion_mueren()}

El primero que pide se lleva el golpe: espera {p.instante_s:g} s (la comprobación del pool) y la petición sigue con otra conexión, sin error. Las que nacieron antes que ésa se tiran también.

## 3. La base parada {parada_s} s

{seccion_parada()}

Descubrir pronto que una conexión murió lleva a abrir otra, y con la base parada eso sería una por petición. Por eso, tras un silencio, cada worker prueba de una en una; las demás peticiones esperan lo que diga ésa.

## 4. Un worker muere con la mesa tomada

El worker desaparece con una transacción abierta y otra persona quiere escribir en la misma mesa. Se miró {_json("momentos-antes-mudo.json")["mira_s"]:g} s, con las dos maneras de la sección 1; en la tabla, la que más tardó de las dos.

{seccion_momentos()}

Mientras tanto, esto recibe quien escribe en esa mesa:

{seccion_mientras()}

- El **comensal** no cambia: su escritura espera la mesa {comensal_s:g} s y recibe un 503 (`orden.con_plazo_de_candado`).
- El **personal** esperaba sin límite. Ahora entra en cuanto la base suelta la mesa, o recibe un 503 a los {p.sentencia_base_s:g} s. Su pantalla dice «No sabemos si se aplicó. Revisa la mesa antes de repetirlo.», que vale para los dos casos.

Con `master`, la base no se enteraba hasta que lo hiciera el sistema operativo: con los valores de esta máquina, ≈ {solo_horas:.1f} h (`tcp_keepalive_time` + `intvl` × `probes`). Es una cuenta, no una medida.

## 5. Muere al confirmar

Nadie sabe si la base confirmó: la respuesta se perdió. Sale **500 `BASE_NO_DISPONIBLE`**, nunca un 4xx ni «no se hizo», y el teléfono repite con su `Idempotency-Key`. Se prueba en los dos casos, con la base que confirmó y con la que no se enteró: después de repetir hay una comanda, no dos ni ninguna (`test_muere_al_confirmar_y_el_telefono_repite_con_su_clave`).

**Una lectura es un 503 con `Retry-After`; una escritura, un 500 sin él.** Un 503 le dice al panel que no se aplicó nada; si se perdió la conexión en una escritura, eso no se sabe. El 500 es además lo que ya contestaba `master`, así que ninguna pantalla abierta con el código de antes cambia. `frontend/src/compartido/sin-base.test.tsx` pasa esa respuesta por los clientes de verdad: el comensal la reintenta con la misma clave, «Cambiarme a esta mesa» repite el mismo intento, el personal lee «No sabemos si se aplicó», y el PIN y el correo del panel no la dan por no hecha. Lleva su control: con un 503, esas dos pantallas sí.

**Lo contrario, con el plazo nuevo de {p.sentencia_base_s:g} s:** una sentencia cortada es 503 `SERVICIO_OCUPADO`, y la base la deshizo. Diría mal «no se hizo» si la ruta ya hubiera confirmado y sólo leyera algo para su respuesta. Se siguieron hasta el final las que el panel lee así (el alta y el PIN de una persona, aceptar y rechazar el correo, la baja y volver a abrir) y ninguna usa la base después de confirmar. Aprobar un aparato sí la usaba: el dueño habría leído un error con el aparato ya autorizado. Ahora arma su respuesta antes. `tests/integration/test_nada_tras_confirmar.py` lo vigila.

## 6. Lo que no se corta

Los plazos de cada quien, y quién usa la base sin llevarlos, están en [`02_Arquitectura_v1.md` §10.4](../02_Arquitectura_v1.md), y `tests/unit/test_plazos_de_la_base.py` los compara con el código. Las migraciones no los llevan (`tests/integration/test_plazos_de_las_migraciones.py`): su plazo es de {minutos_de_migrar} min por sentencia. Tampoco el respaldo ni la restauración, que usan `pg_dump` y `psql`, ni `reporte_semanal.py` y `fotos_sin_dueno.py`, que ya traían el suyo. Sí los llevan la semilla y la siembra de carga, que usan `async_session`.

**Las sentencias legítimas más largas.** Base de {base["mb"]:,} MB, que cabe entera en memoria, con {base["comensales"]:,} comensales, {base["platillos_pedidos"]:,} platillos pedidos y {base["sesiones"]:,} mesas de historial, cada trabajo con todo lo que puede llegar a tener atrasado. «A tope» es con {cargada["procesos_de_carga"]} procesos dando vueltas en {entorno["nucleos"]} núcleos: mientras corrían las sentencias, ellos ocuparon {cargada["nucleos_mientras_corren"]["carga"]:.1f} núcleos y PostgreSQL {cargada["nucleos_mientras_corren"]["postgresql"]:.1f}.

{sentencias}

La más larga ocupa {larga_s / p.sentencia_base_s:.0%} de los {p.sentencia_base_s:g} s, y la transacción que más calla ({callada}, {callada_s * 1000:,.0f} ms), {callada_s / p.transaccion_quieta_s:.1%} de los suyos. Ningún servicio necesita un plazo propio más largo. Quien ya se ponía uno más corto lo sigue ganando, porque `SET LOCAL` manda dentro de su transacción.

**Con la carga de T-4.4** ({restaurantes} restaurantes en «sábado»), cuánto se acerca cada espera a su plazo:

{seccion_margenes(cargas)}

A tope, con otros {a_tope["procesos_de_carga"]} procesos dando vueltas, la carga ocupó {a_tope["carga_nucleos"]:.1f} núcleos, la API {a_tope["cpu"]["api_pct_de_2_nucleos"] / 50:.1f} y PostgreSQL {a_tope["cpu"]["pg_pct_de_1_nucleo"] / 100:.1f}.

**Cuándo volver a mirar los {p.transaccion_quieta_s:g} s de una transacción callada:** si en staging o en el piloto alguna pasa de {p.transaccion_quieta_s / 2:g} s, o si se corta una sola sin que haya habido un corte de red. El registro lo dice con dos renglones: «una transacción pasó N s sin pedirle nada a la base», que sale desde los {p.transaccion_quieta_s / 2:g} s y no corta nada, y «la base cortó una transacción que llevaba N s sin pedirle nada».

**A tope, lo que contesta al instante llegó a {instante_a_tope:.1f} s de los {p.instante_s:g} de su plazo.** En otra corrida igual, con la primera versión de esta tarea, llegó a {instante_primera:.1f} s y tampoco se soltó ninguna conexión (`salidas/margen-a-tope-{PRIMERA}.json`). Lo lento no es la base sino el worker, que lee tarde una respuesta que ya había llegado. Para eso, al vencer un plazo se dan {_VUELTAS_DE_GRACIA} vueltas más del bucle antes de dar la conexión por muerta (`test_un_worker_atascado_no_mata_conexiones_sanas`; la que no contesta nunca se suelta igual, `test_un_worker_atascado_si_suelta_la_que_no_contesto_nunca`). En las {len(registro)} corridas con T-4.94, éstas y las de la sección 7, no hubo ninguna conexión suelta ni ninguna sentencia cortada.

**Una base viva que se detiene unos segundos puede perder alguna petición.** {pausado["clientes"]} clientes hacen transacciones cortas durante {pausado["dura_s"]:g} s, con una pausa cada {pausado["cada_s"]:g} (`pausas.py`, {vueltas_de_pausas} corridas). Con `master`, quien estaba en medio sólo tardaba. Ahora se suelta la conexión de quien esperaba un `BEGIN` o un `ROLLBACK` más de {p.instante_s:g} s, y esa petición recibe un error:

{pausas}

Sacar `BEGIN` de lo que se contesta al instante lo evitaría, y no se hace: la comprobación del pool también empieza con un `BEGIN`, y una conexión muerta tardaría {p.sentencia_s:g} s en notarse, más que los {READY_TIMEOUT_SEGUNDOS:g} s de `/ready`.

**Lo que los {p.sentencia_base_s:g} s no cortan:** un `COMMIT`, y un lote, donde cuenta cada fila por separado. Una base viva que tarde más de {p.sentencia_s:g} s en uno de los dos se daría por muerta, con el error de la sección 5. Hoy no pasa: nada se deja para comprobarlo al confirmar, y una migración que lo haga pone en rojo `tests/integration/test_plazos_de_las_migraciones.py`.

## 7. La carga normal no empeora

`carga.mjs --escenario sabado`, {restaurantes} restaurantes, {dura_s} s, alternando los dos servidores; entre ellos sólo cambia esta tarea (`{PRIMERA}` sobre `{master}`). Aquí van las dos corridas de cada uno porque se comparan por pares, y la diferencia entre dos iguales dice cuánto es ruido. En las secciones 2 y 3 la distancia es de varias veces, y va sólo la segunda, hecha con el código que se entrega.

{seccion_carga(cargas)}

**Con la máquina ahogada** ({a_tope["procesos_de_carga"]} procesos dando vueltas) el servidor se queda sin conexiones libres y contesta 503, como ya hacía. Si cada transacción retiene más su conexión, ahí se ve. {len(A_TOPE)} corridas de cada uno, alternadas (en la tabla, de menor a mayor), y una regla escrita antes de ver los números: uno sale peor si la peor corrida de `master` es mejor que la mejor suya, en los 503 o en el p95 de escritura.

{tabla_a_tope}

{veredicto} Estas {len(A_TOPE) * len(SERVIDOR)} corridas se hicieron para elegir entre las dos versiones, con una copia de cada una; la que se entrega lleva retoques posteriores, y lo que cuesta está en la tabla que sigue.

**Cuánto retiene una conexión cada transacción**, medido solo (`costo.py`: tres sentencias, mediana de {_json("costo.json")["vueltas"]} vueltas de {_json("costo.json")["transacciones"]:,}, alternadas):

{seccion_costo()}

Por eso hay una alarma por conexión: cada viaje sólo anota a qué hora vence. Quedan {costo["entero"]["reloj"] - costo["master"]["reloj"]} µs más que con `master` por transacción.

## 8. El candado de la vigilancia de comandas

Un solo worker revisa las comandas sin atender: el que tiene un candado de la base, en una conexión que calla entre una vuelta y la siguiente. Si ese worker desaparecía, nadie más revisaba hasta que el sistema operativo de la base se enterara. Ahora la base suelta el candado cuando esa conexión lleva {minutos:g} min callada (`idle_session_timeout`, sólo en ella) y otro worker lo toma en su vuelta siguiente: en el peor caso, {minutos + sesion.INTERVALO_CIERRE_SEGUNDOS / 60:g} min.

**Por qué {minutos:g}.** Con menos de lo que calla un worker sano, la base se lo quitaría en plena revisión y la misma comanda avisaría dos veces (reproducido con plazos cortos en `test_con_un_plazo_menor_que_la_revision_la_misma_comanda_suena_dos_veces`). Lo más que calla, con cada paso agotando su plazo:

{tabla(["Término", "Lo más que tarda"], [[q, f"{x:.0f} s"] for q, x in cuenta])}

Suma {calla:.0f} s ({calla / 60:.1f} min): caben {alertas.CANDADO_QUIETO_S / calla:.1f} veces. `tests/vuelta_de_g1.py` hace la cuenta con las constantes del código, y la prueba falla si deja de caber {MARGEN:g} veces [supuesto]. **Lo que no tiene plazo propio:** las purgas que borran por lotes repiten hasta terminar, y la cuenta les da una sentencia a cada una. En la sección 6 la que más tarda entera es de {max(x.get("entero_s", 0) for x in cargada["pasos"].values()):.1f} s.

No hay otro candado que se retenga entre vueltas. La escucha de los avisos también es una conexión larga, pero no retiene nada y se comprueba cada {avisos.SONDEO_ESCUCHA_S:g} s.

## 9. PostgreSQL 18

Producción corre la 18 y esto se midió con la {entorno["postgresql"].split(".")[0]}. Los nombres y lo que hace cada ajuste se leyeron en su documentación el 26 de diciembre de 2026: [`statement_timeout`, `idle_in_transaction_session_timeout` e `idle_session_timeout`](https://www.postgresql.org/docs/18/runtime-config-client.html), y [`tcp_keepalives_*` y `tcp_user_timeout`](https://www.postgresql.org/docs/18/runtime-config-connection.html). Existen todos con el mismo significado y los puede poner cada conexión. Que además se comporten igual lo dirá staging.

## 10. Las pruebas

**Con el código de `master`**, {en_rojo} en rojo (`mutaciones.py antes`). Las que pasan también antes vigilan que no se corte lo que ya iba bien.

{antes}

**Rompiendo el arreglo**, cada mutación la nota al menos una prueba (`mutaciones.py rotos`):

{rotos}

**Con `iptables`, a mano:** {len(red)} pasan y no queda ninguna regla.

## 11. Lo que no se midió y lo que queda

- **PostgreSQL 18 de verdad**, y la red y el disco de Railway. Una lectura que tenga que ir al disco tarda más que aquí.
- **Si todos los que esperan se van antes de {p.instante_s:g} s,** el worker no se entera de que la base calla y las conexiones crecen como con `master`: con {pausado["clientes"]} clientes que se van a los {pausado["se_van_s"]:g} s y vuelven, y la base parada {pausado["parada_s"]:g} s, se abren {abiertas["ahora", True]} (`master`, {abiertas["antes", True]}). Si esperan, {abiertas["ahora", False]}. No se conoce ningún camino del producto que lo haga.
- **Las horas que tarda el sistema operativo** en enterarse solo: es la cuenta de la sección 4.
- **Los plazos son un juicio [supuesto]**, acotado por lo medido: {p.instante_s:g} s para lo que se contesta al instante, menos que los {READY_TIMEOUT_SEGUNDOS:g} s de `/ready`; {p.sentencia_base_s:g} s por sentencia, más que los {2 * comensal_s:g} s que puede esperar una escritura del comensal; {p.sentencia_s:g} s para dar por muerta a una base que no contesta. El dato que falta es cuánto tardan en producción: si alguno se queda corto se verá en Sentry («plazo de sentencia vencido») y en el registro («la base cortó una transacción…»).
- **Una migración que muere callada** a mitad de su transacción retiene sus candados hasta que se entere el sistema operativo. No se tocó `migrations/`. Se arregla con `idle_in_transaction_session_timeout` en `env.py`.
- **La conexión del candado de la sección 8 no lleva *keepalives***: con ellos, un worker cuyo equipo desaparece soltaría el candado en ≈ {ida} s en vez de {minutos:g} min. No ayudan si lo de en medio sigue contestando a TCP.

## 12. Cómo se repite

Lo que tarda cada guion es aproximado, en esta máquina.

```bash
# La primera corrida de latidos.mjs está en salidas/, sin «corrida-2» en el nombre.
D=docs/plan/perf/2026-12-26-conexiones-muertas
SALIDAS=$D/salidas node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs <ahora|commit-2ff184b> <mueren|120> telefonos   # CORRIDA=2 la segunda vez
uv run python $D/momentos.py <antes|ahora> <mudo|drop>      # drop, como root
uv run python $D/sentencias.py <quieta|cargada>             # 3 a 5 min
uv run python $D/costo.py                                   # 4 min, sin nada más corriendo
DATABASE_URL=…/carta_carga_<algo> sh $D/carga.sh <manifiesto.json> <carpeta temporal>   # 85 min, igual; SOLO="<corrida> …" repite sólo ésas
uv run python $D/pausas.py                                  # 10 min, igual
uv run python $D/mutaciones.py <antes|rotos>
PONER_REGLAS_DE_IPTABLES=si uv run pytest -m red tests/red -q -rA | grep -E '^(PASSED|FAILED|ERROR)' > $D/salidas/red.txt   # como root
uv run python $D/informe.py
```
"""


def main() -> int:
    escrito = texto()
    if sys.argv[1:] == ["--comprobar"]:
        igual = INFORME.read_text(encoding="utf-8") == escrito
        print("igual" if igual else "el informe no es el que escribe su generador")
        return 0 if igual else 1
    INFORME.write_text(escrito, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
