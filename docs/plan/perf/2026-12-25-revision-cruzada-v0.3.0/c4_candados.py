"""Cruce 4. Qué filas bloquea cada ruta, en qué orden, y qué parejas podrían abrazarse.

    uv run python c4_candados.py grabar    # corre la suite de integración anotando el SQL (unos 10 min)
    uv run python c4_candados.py tabla     # ruta → candados en orden, y las parejas en orden contrario

`grabar` usa `scripts/pruebas_en_grupos.py` con la extensión `c4_traza`. `tabla` traduce cada sentencia
a candados de fila: los explícitos, los de `UPDATE`, `INSERT` (llave foránea: `FOR KEY SHARE` del padre) y
`DELETE`, y los que toman los disparadores, leídos del catálogo de una base migrada.
"""

from __future__ import annotations

import collections
import json
import os
import re
import subprocess
import sys

from comun import AQUI, HOY, TRABAJO, base_nueva, filas, migrar_a

TRAZA = TRABAJO / "traza"
KS, S, NKU, U, ADV = "KEY SHARE", "SHARE", "NO KEY UPDATE", "UPDATE", "consultivo"
CHOCA = {(KS, U), (S, NKU), (S, U), (NKU, NKU), (NKU, U), (U, U), (ADV, ADV)}
CORTO = {KS: "ks", S: "s", NKU: "nku", U: "U", ADV: "adv"}


def chocan(a: str, b: str) -> bool:
    return (a, b) in CHOCA or (b, a) in CHOCA


def grabar() -> None:
    TRAZA.mkdir(parents=True, exist_ok=True)
    entorno = {**os.environ, "PYTEST_ADDOPTS": "-p c4_traza", "PYTHONPATH": str(AQUI), "CRUCE_TRAZA": str(TRAZA / "t")}
    raise SystemExit(subprocess.run([sys.executable, "scripts/pruebas_en_grupos.py", "tests/integration"], cwd=HOY, env=entorno).returncode)


class Catalogo:
    def __init__(self) -> None:
        url = base_nueva("c4")
        migrar_a(url)
        self.tablas = {f["t"] for f in filas(url, "SELECT relname t FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace")}
        self.padres = collections.defaultdict(list)  # hija → [(columnas, padre)]
        for f in filas(url, """
            SELECT conrelid::regclass::text hija, confrelid::regclass::text padre,
                   ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = conrelid AND attnum = ANY(conkey)) cols
            FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace"""):
            self.padres[f["hija"]].append((set(f["cols"]), f["padre"]))
        self.llaves = collections.defaultdict(set)  # columnas que hacen de un UPDATE un candado completo
        for f in filas(url, """
            SELECT i.indrelid::regclass::text t, a.attname::text c FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indrelid::regclass::text = ANY($1)""", list(self.tablas)):
            self.llaves[f["t"]].add(f["c"])
        self.disparadores = collections.defaultdict(list)
        for f in filas(url, """
            SELECT t.tgrelid::regclass::text t, t.tgname::text n, t.tgtype tipo, p.proname::text fn, p.prosrc src
            FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal"""):
            for m in re.finditer(r"FROM\s+(\w+)[^;]*?FOR\s+(NO KEY UPDATE|KEY SHARE|SHARE|UPDATE)\b", f["src"], re.S | re.I):
                if m[1] in self.tablas:
                    cuando = {k for k, bit in (("INSERT", 4), ("DELETE", 8), ("UPDATE", 16)) if f["tipo"] & bit}
                    self.disparadores[f["t"]].append((cuando, m[1], m[2].upper(), f["n"]))

    def candados(self, sql: str) -> list[tuple[str, str, bool]]:
        """(tabla, fuerza, espera) de una sentencia, en su orden."""
        d: list[tuple[str, str, bool]] = []
        if "pg_advisory_xact_lock" in sql:
            d.append(("(consultivo)", ADV, True))
        for m in re.finditer(r"FOR (NO KEY UPDATE|KEY SHARE|SHARE|UPDATE)( OF ([\w, ]+?))?( SKIP LOCKED| NOWAIT)?(?=\)| \)|$|;| AS|,)", sql):
            antes = sql[: m.start()]
            nivel, i = 0, len(antes) - 1  # el SELECT de este mismo paréntesis
            while i >= 0 and not (antes[i] == "(" and nivel == 0):
                nivel += {")": 1, "(": -1}.get(antes[i], 0)
                i -= 1
            suyo = antes[i + 1 :]
            nombres = dict((a or t, t) for t, a in re.findall(r"(?:FROM|JOIN) (\w+)(?: AS (\w+))?", suyo) if t in self.tablas)
            pedidas = [x.strip() for x in m[3].split(",")] if m[3] else list(nombres)
            d += [(nombres.get(p, p), m[1], not m[4]) for p in pedidas]
        for orden in re.finditer(r"(?:^|\(|\) ?|, )(INSERT INTO|UPDATE|DELETE FROM) (\w+)([^;]*)", sql):
            que, t, resto = orden[1].split()[0], orden[2], orden[3]
            if t not in self.tablas:
                continue
            if que == "UPDATE":
                puestas = set(re.findall(r"(\w+) ?= ?", resto.split(" WHERE ")[0]))
                d.append((t, U if puestas & self.llaves[t] else NKU, True))
                d += [(p, KS, True) for cols, p in self.padres[t] if cols & puestas]
            elif que == "INSERT":
                puestas = set(re.findall(r"\w+", (re.match(r" ?\(([^)]*)\)", resto) or [0, ""])[1]))
                nulas = set((re.search(r"/\*nulas: (.*?)\*/", sql) or [0, ""])[1].split())
                d += [(p, KS, True) for cols, p in self.padres[t] if cols <= puestas and not cols & nulas]
                if t == "sesion_grupal":
                    d.append((t, U, True))  # recién nacida: nadie más la ve hasta que se confirma
            else:
                d.append((t, U, True))
            d += [(tabla, fuerza, True) for cuando, tabla, fuerza, _ in self.disparadores[t] if que in cuando]
        return d


FUERZA = [KS, S, NKU, U]


CINCO = ("restaurante", "mesa", "sesion_grupal", "ajuste_restaurante", "foto_por_borrar")


def tabla() -> None:
    cat = Catalogo()
    print("Disparadores que bloquean filas:", sorted({(t, n, padre, f) for t, l in cat.disparadores.items() for _, padre, f, n in l}))
    grupos: dict[tuple, list[str]] = collections.defaultdict(list)
    for archivo in sorted(TRAZA.glob("t.*")):
        for linea in archivo.read_text().splitlines():
            try:
                pid, n, ruta, que = json.loads(linea)
            except ValueError:
                continue
            grupos[(archivo.name, pid, n, ruta)].append(que)
    memoria: dict[str, list] = {}
    ordenes: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    pares: dict[tuple, set[tuple]] = collections.defaultdict(set)  # pareja → (ruta, lo que ya tenía)
    for (_, _, _, ruta), pasos in grupos.items():
        ruta, modulo = ruta.split("|")
        audiencia = next((v for k, v in {"publico": "p", "operacion": "op", "admin": "admin"}.items() if f".{k}." in modulo), "?")
        ruta = ruta.replace(" ", f" {audiencia}", 1)
        tx: list[tuple[str, str, bool]] = []
        for que in [*pasos, "COMMIT"]:
            if que in ("COMMIT", "ROLLBACK"):
                visto: dict[str, str] = {}
                limpio = []
                for t, f, espera in tx:
                    if t in visto and (f == visto[t] or (f in FUERZA and FUERZA.index(f) <= FUERZA.index(visto[t]))):
                        continue
                    visto[t] = f
                    limpio.append((t, f, espera))
                if limpio:
                    ordenes[ruta][" → ".join(f"{t} {CORTO[f]}{'' if e else '*'}" for t, f, e in limpio)] += 1
                    for i, a in enumerate(limpio):
                        for b in limpio[i + 1 :]:
                            if a[0] != b[0]:
                                pares[(a[0], a[1], b[0], b[1], b[2])].add((ruta, frozenset(x[:2] for x in limpio[:i])))
                tx = []
            else:
                if que not in memoria:
                    memoria[que] = cat.candados(que)
                tx += memoria[que]
    print(f"\n{len(ordenes)} rutas con candados, {sum(len(v) for v in ordenes.values())} órdenes distintos, {len(grupos):,} peticiones anotadas\n")
    print("## Ruta → candados, en orden (el más largo que se vio)\n\nks = FOR KEY SHARE, s = FOR SHARE, nku = FOR NO KEY UPDATE, U = FOR UPDATE, adv = consultivo, * = SKIP LOCKED\n")
    for ruta in sorted(ordenes, key=lambda r: (r.split()[1], r)):
        print(f"- `{ruta}`: {max(ordenes[ruta], key=len)}")
    print("\n## Las cinco filas del encargo: cada orden visto entre ellas, y las rutas que lo siguen\n")
    cinco: dict[str, set[str]] = collections.defaultdict(set)
    for ruta, unos in ordenes.items():
        for orden in unos:
            solo = [x for x in orden.split(" → ") if x.split()[0] in CINCO]
            if len({x.split()[0] for x in solo}) > 1:
                cinco[" → ".join(solo)].add(ruta)
    for orden, rutas in sorted(cinco.items()):
        print(f"- {orden}: {', '.join(f'`{r}`' for r in sorted(rutas))}")
    print("\n## Parejas en orden contrario con candados que chocan\n")
    vistas, con_puerta = set(), 0
    for (a, fa, b, fb, eb), unas in sorted(pares.items(), key=lambda x: x[0]):
        for (c, fc, d, fd, ed), otras in sorted(pares.items(), key=lambda x: x[0]):
            if not (a == d and b == c and a < b and eb and ed and chocan(fa, fd) and chocan(fb, fc)):
                continue
            # Con un candado anterior que choca en las dos (la sesión de la mesa), una espera a la otra antes.
            sueltas = {(r, q) for r, antes in unas for q, antes2 in otras if not any(t == t2 and chocan(f, f2) for t, f in antes | {(a, fa)} for t2, f2 in antes2 | {(c, fc)})}
            if not sueltas:
                con_puerta += 1
                continue
            vistas.add((a, b))
            print(f"- **{a} {CORTO[fa]} → {b} {CORTO[fb]}** en {sorted({r for r, _ in sueltas})}\n  contra **{c} {CORTO[fc]} → {d} {CORTO[fd]}** en {sorted({q for _, q in sueltas})}")
    print(f"\n{con_puerta} parejas más van en orden contrario, pero las dos toman antes un mismo candado que choca")


if __name__ == "__main__":
    {"grabar": grabar, "tabla": tabla}[sys.argv[1]]()
