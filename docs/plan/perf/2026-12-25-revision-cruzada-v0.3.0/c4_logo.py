"""Cruce 4, dos parejas con el momento fijado: quitar el logo (y cambiar la dirección) × quitar esa misma foto del platillo,
y dos restaurantes que tienen de logo una foto del otro y lo quitan a la vez.

    uv run python c4_logo.py [vueltas]

El logo del restaurante es la foto de uno de sus platillos (su dirección, copiada). Una tercera conexión retiene la fila
de esa foto en `foto_por_borrar` hasta que las dos peticiones la esperan, y la suelta. Con y sin cambio de dirección.
"""

from __future__ import annotations

import asyncio
import collections
import sys
import threading
import time

import asyncpg

from comun import HOY, Dueno, api, base_nueva, codigo, predespliegue, restaurante, valor
from recorrido_v020 import FOTO

VUELTAS = int(sys.argv[1]) if len(sys.argv) > 1 else 10


async def vuelta(url: str, retiene: list[tuple[str, str]], una, otra, primero: str) -> list[str]:
    c = await asyncpg.connect(url.replace("+asyncpg", ""))
    t = c.transaction()
    await t.start()
    await c.executemany("INSERT INTO foto_por_borrar (bucket, clave, restaurante_id, desde) VALUES ('publico', $1, $2::uuid, now())", retiene)
    salio: list[str] = ["", ""]
    hilos = [threading.Thread(target=lambda i=i, x=x: salio.__setitem__(i, codigo(x()))) for i, x in enumerate((una, otra))]
    for h in hilos if primero == "logo" else hilos[::-1]:
        h.start()
        await asyncio.sleep(0.35)
    esperan = await c.fetchval("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
    await t.rollback()
    while any(h.is_alive() for h in hilos):
        await asyncio.sleep(0.05)
    await c.close()
    return [*salio, f"esperaban {esperan}"]


def main() -> None:
    url = base_nueva("c4l")
    predespliegue(url)
    with api(HOY, url, workers=2, CRUCE_SIN_LIMITES="1") as s:
        ana, otra = Dueno(s, "ana", ahora=True), Dueno(s, "ana", ahora=True)
        ana.bien("GET", "/restaurantes")
        l = restaurante(ana, "La Ceiba", mesas=2, platillos=2)
        g, p, n = f"/restaurantes/{l['id']}", l["platillos"][0], 0
        for que, slug in (("quitar el logo", False), ("quitar el logo y cambiar la dirección", True)):
            for primero in ("logo", "foto"):
                antes, dicen = valor(url, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"), collections.Counter()
                for _ in range(VUELTAS):
                    n += 1
                    with FOTO.open("rb") as f:
                        ana.bien("POST", f"/platillos/{p}/foto", files={"archivo": ("f.jpg", f, "image/jpeg")})
                    u = valor(url, "SELECT foto_url FROM platillo WHERE id = $1::uuid", p)
                    clave = u[u.index("platillos/") :]
                    ana.bien("PATCH", g, {"logo_url": f"https://img.example.com/{clave}"})
                    cuerpo = {"logo_url": None, **({"slug": f"la-ceiba-{n}"} if slug else {})}
                    r = asyncio.run(vuelta(url, [(clave, l["id"])], lambda: ana.pedir("PATCH", g, cuerpo), lambda: otra.pedir("DELETE", f"/platillos/{p}/foto"), primero))
                    dicen[" · ".join(r)] += 1
                    ana.bien("PATCH", g, {"logo_url": None})
                time.sleep(1.3)
                print(f"- {que}, llega primero {primero}: abrazos {valor(url, 'SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()') - antes} de {VUELTAS}; {dict(dicen)}", flush=True)
        m = restaurante(ana, "El Fresno", mesas=2, platillos=2)
        dos = [(l, f"/restaurantes/{l['id']}"), (m, f"/restaurantes/{m['id']}")]
        for slug in (False, True):
            antes, dicen = valor(url, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"), collections.Counter()
            for _ in range(VUELTAS):
                n += 1
                claves = []
                for r, _g in dos:
                    with FOTO.open("rb") as f:
                        ana.bien("POST", f"/platillos/{r['platillos'][0]}/foto", files={"archivo": ("f.jpg", f, "image/jpeg")})
                    u = valor(url, "SELECT foto_url FROM platillo WHERE id = $1::uuid", r["platillos"][0])
                    claves.append(u[u.index("platillos/") :])
                for (_r, ruta), clave in zip(dos, claves[::-1], strict=True):
                    ana.bien("PATCH", ruta, {"logo_url": f"https://img.example.com/{clave}"})
                cuerpos = [{"logo_url": None, **({"slug": f"cruzado-{k}-{n}"} if slug else {})} for k in "ab"]
                r = asyncio.run(vuelta(url, sorted((c, x["id"]) for c, (x, _g) in zip(claves, dos, strict=True)), lambda: ana.pedir("PATCH", dos[0][1], cuerpos[0]), lambda: otra.pedir("PATCH", dos[1][1], cuerpos[1]), "logo"))
                dicen[" · ".join(r)] += 1
            time.sleep(1.3)
            print(f"- dos restaurantes, cada uno con el logo del otro{' y cambio de dirección' if slug else ''}: abrazos {valor(url, 'SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()') - antes} de {VUELTAS}; {dict(dicen)}", flush=True)
        print("trazas:", s.texto().count("Traceback"), s.registro)


main()
