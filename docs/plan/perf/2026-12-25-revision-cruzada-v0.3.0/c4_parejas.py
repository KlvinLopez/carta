"""Cruce 4, pareja por pareja: dos peticiones de tareas distintas sobre las mismas filas, a la vez.

    uv run python c4_parejas.py [vueltas] [1|2|3]    # sin parte, las catorce parejas; con ella, para correrlas a la vez

Cada pareja sale por dos conexiones reales, con pausas al azar entre sentencias, en mesas nuevas cada vuelta. Dice qué
contestó cada una y si PostgreSQL contó algún abrazo mortal en esa pareja.
"""

from __future__ import annotations

import collections
import json
import os
import random
import sys
import threading
import time
from pathlib import Path
from uuid import uuid4

from comun import HOY, Comensal, Dueno, api, base_nueva, codigo, ejecutar, entrar_al_piso, filas, predespliegue, restaurante, valor
from recorrido_v020 import FOTO, RESULTADO

VUELTAS = int(sys.argv[1]) if len(sys.argv) > 1 else 25
PARTE = {"1": slice(None, 6), "2": slice(6, 10), "3": slice(10, None)}.get(sys.argv[2] if len(sys.argv) > 2 else "", slice(None))


def main() -> None:
    url = base_nueva("c4p")
    predespliegue(url)
    with api(Path(os.environ.get("CRUCE_MUTADO") or HOY), url, workers=2, CRUCE_SIN_LIMITES="1") as s:
        ana = Dueno(s, "ana", ahora=True)
        ana.bien("GET", "/restaurantes")
        l = restaurante(ana, "La Ceiba", mesas=60, platillos=8)
        g, mesas, plats = f"/restaurantes/{l['id']}", iter(l["mesas"] * 40), l["platillos"]
        uno, dos = entrar_al_piso(ana, l, 0), entrar_al_piso(ana, l, 1)
        otra = Dueno(s, "ana", ahora=True)
        n = iter(range(10**6))

        def libre() -> dict:
            """Una mesa sin nadie."""
            m = next(mesas)
            ejecutar(url, "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE mesa_id = $1::uuid AND estado <> 'cerrada'", m["id"])
            return m

        def llave(m: dict, sesion=None) -> dict:
            e = uno.bien("POST", f"/mesas/{m['id']}/dar-entrada", {"sesion_id": sesion})
            return {"codigo_mesa": m["codigo_publico"], "cifras": e["cifras"]}

        def sentado(m: dict, pide: bool = False, confirma: bool = False) -> tuple[Comensal, str]:
            c, viva = Comensal(s), valor(url, "SELECT id::text FROM sesion_grupal WHERE mesa_id = $1::uuid AND estado <> 'cerrada'", m["id"])
            r = c.bien("POST", "/sesion/entrar", llave(m, viva))
            if pide:
                c.bien("POST", "/orden/items", {"platillo_id": plats[0], "cantidad": 1})
            if confirma:
                c.bien("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": str(uuid4())})
            viva = viva or valor(url, "SELECT id::text FROM sesion_grupal WHERE mesa_id = $1::uuid AND estado <> 'cerrada'", m["id"])
            return c, viva if r else ""

        ide = lambda: {"Idempotency-Key": str(uuid4())}  # noqa: E731
        item = lambda ses: valor(url, "SELECT i.id::text FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id WHERE o.sesion_id = $1::uuid LIMIT 1", ses)  # noqa: E731
        ronda = lambda ses: valor(url, "SELECT id::text FROM comanda WHERE sesion_id = $1::uuid LIMIT 1", ses)  # noqa: E731
        foto = lambda q, p: q.pedir("POST", f"/platillos/{p}/foto", files={"archivo": ("f.jpg", FOTO.read_bytes(), "image/jpeg")})  # noqa: E731
        renombra = lambda: otra.pedir("PATCH", f"/personal/{l['personal'][0]}", {"nombre": f"M{next(n)}"})  # noqa: E731

        def sentarse_y_dar():
            m = libre()
            k = llave(m)
            return lambda: Comensal(s).pedir("POST", "/sesion/entrar", k), lambda: dos.pedir("POST", f"/mesas/{m['id']}/dar-entrada", {"sesion_id": None})

        def agregar_y_dar():
            m = libre()
            c, _ = sentado(m)
            return lambda: c.pedir("POST", "/mesa/agregar"), lambda: dos.pedir("POST", f"/mesas/{m['id']}/dar-entrada", {"sesion_id": None})

        def cruzarse():
            a, b = libre(), libre()
            (x, sx), (y, sy) = sentado(a), sentado(b)
            sentado(a), sentado(b)
            ka, kb = llave(b, sy), llave(a, sx)
            return lambda: x.pedir("POST", "/sesion/entrar", {**ka, "cambiarme": True}, cabeceras=ide()), lambda: y.pedir("POST", "/sesion/entrar", {**kb, "cambiarme": True}, cabeceras=ide())

        def cambiarse_y_liberar():
            a, b = libre(), libre()
            (x, sx), (_, sy) = sentado(a), sentado(b)
            k = llave(b, sy)
            return lambda: x.pedir("POST", "/sesion/entrar", {**k, "cambiarme": True}, cabeceras=ide()), lambda: ana.pedir("POST", f"{g}/pedidos/mesas/{b['id']}/liberar", {"sesion_id": sy, "motivo": "no_habia_nadie"})

        def equipo_y_dar():
            m = libre()
            return renombra, lambda: uno.pedir("POST", f"/mesas/{m['id']}/dar-entrada", {"sesion_id": None})

        def equipo_y_cancelar():
            m = libre()
            _, ses = sentado(m, True, True)
            i = item(ses)
            return renombra, lambda: uno.pedir("POST", f"/items/{i}/cancelar", {"sesion_id": ses})

        def ajustes_y_dar():
            m, k = libre(), next(n)
            return lambda: ana.pedir("PATCH", g, {"slug": f"la-ceiba-{k}", "mesas_sin_movimiento": {"amarillo_min": 10, "rojo_min": 20, "revisar_min": 30 + k % 9, "cerrar_primero_min": 60}}), lambda: uno.pedir("POST", f"/mesas/{m['id']}/dar-entrada", {"sesion_id": None})

        def logo_y_foto(slug: bool):
            p, k = plats[1], next(n)
            foto(ana, p)
            ruta = valor(url, "SELECT foto_url FROM platillo WHERE id = $1::uuid", p)
            ana.bien("PATCH", g, {"logo_url": "https://img.example.com/" + ruta[ruta.index("publico/") if "publico/" in ruta else ruta.index("platillos/"):]})
            nuevo = {"logo_url": None, **({"slug": f"la-ceiba-l{k}"} if slug else {})}
            return lambda: ana.pedir("PATCH", g, nuevo), lambda: otra.pedir("DELETE", f"/platillos/{p}/foto")

        def importar_y_foto():
            i = str(uuid4())
            ejecutar(url, "INSERT INTO importacion_menu (id, restaurante_id, solicitado_por, archivo_url, archivo_tipo, estado, resultado, finalizado_en) SELECT $1::uuid, $2::uuid, id, 'x', 'application/pdf', 'listo', $3::text::jsonb, now() FROM usuario LIMIT 1", i, l["id"], json.dumps(RESULTADO))
            return lambda: ana.pedir("POST", f"{g}/importaciones/{i}/confirmar", RESULTADO), lambda: foto(otra, plats[2])

        def reordenar_y_editar():
            cat = l["categorias"][0]
            ids = [f[0] for f in filas(url, "SELECT id::text FROM platillo WHERE categoria_id = $1::uuid AND activo ORDER BY random()", cat)]
            return lambda: ana.pedir("POST", f"{g}/platillos/reordenar", {"ids": ids}), lambda: foto(otra, ids[0])

        def cancelar_y_atender():
            _, ses = sentado(libre(), True, True)
            i, c = item(ses), ronda(ses)
            return lambda: uno.pedir("POST", f"/items/{i}/cancelar", {"sesion_id": ses}), lambda: dos.pedir("POST", f"/comandas/{c}/atender")

        def tomar_y_pasar():
            m = libre()
            x, ses = sentado(m, True)
            y, _ = sentado(m)
            sentado(m)
            px, _, pz = (f[0] for f in filas(url, "SELECT id::text FROM miembro_sesion WHERE sesion_id = $1::uuid ORDER BY unido_en", ses))
            y.bien("POST", "/orden/no-voy-a-pedir", cabeceras=ide())
            uno.bien("POST", f"/miembros/{pz}/quitar", {"sesion_id": ses})
            x.bien("POST", "/orden/confirmar", cabeceras=ide())
            uno.bien("POST", f"/comandas/{ronda(ses)}/atender")
            uno.bien("POST", f"/miembros/{px}/flotante", {"sesion_id": ses})
            _, _ = sentado(m)
            destino = filas(url, "SELECT id::text FROM miembro_sesion WHERE sesion_id = $1::uuid ORDER BY unido_en DESC LIMIT 1", ses)[0][0]
            return lambda: y.pedir("POST", f"/miembros/{px}/tomar-cuenta", {"total_visto_centavos": 3500}), lambda: dos.pedir("POST", f"/miembros/{px}/pasar-cuenta", {"sesion_id": ses, "destino_miembro_id": destino})

        def agotar_y_agregar():
            c, _ = sentado(libre())
            return lambda: dos.pedir("POST", f"/platillos/{plats[3]}/disponible", {"disponible": next(n) % 2 == 0}), lambda: c.pedir("POST", "/orden/items", {"platillo_id": plats[3], "cantidad": 1})

        parejas = [
            ("sentarse con la llave × «Dar entrada» a la misma mesa libre", "T-4.22 × T-4.23", sentarse_y_dar),
            ("«Agregar a alguien» × «Dar entrada» de quien la vio libre", "T-4.22 × T-4.23", agregar_y_dar),
            ("dos personas se cruzan de mesa", "T-4.45", cruzarse),
            ("cambiarse a una mesa × «No había nadie» en esa mesa", "T-4.45 × T-4.23", cambiarse_y_liberar),
            ("editar al equipo × «Dar entrada»", "T-1.6 × T-4.23", equipo_y_dar),
            ("editar al equipo × cancelar un platillo", "T-1.6 × T-3.11", equipo_y_cancelar),
            ("ajustes (dirección y tiempos) × «Dar entrada»", "T-4.55 × T-4.23", ajustes_y_dar),
            ("quitar el logo × quitar la misma foto de un platillo", "T-4.44 × T-1.4", lambda: logo_y_foto(False)),
            ("quitar el logo y cambiar la dirección × quitar la misma foto", "T-4.44 × T-1.1", lambda: logo_y_foto(True)),
            ("confirmar una importación × subir una foto", "T-1.9 × T-4.44", importar_y_foto),
            ("reordenar platillos × subir una foto", "T-1.3 × T-4.44", reordenar_y_editar),
            ("cancelar un platillo × atender su ronda", "T-3.11 × T-4.19", cancelar_y_atender),
            ("un comensal paga la de otra persona × el personal la pasa a alguien más", "T-4.52 × T-3.11", tomar_y_pasar),
            ("«Agotado» × agregar ese platillo", "T-3.13 × T-3.1", agotar_y_agregar),
        ]
        cuenta = lambda: valor(url, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()")  # noqa: E731
        print(f"{VUELTAS} vueltas por pareja\n\n| Pareja | Tareas | La primera | La segunda | Abrazos |\n|---|---|---|---|---|")
        for que, tareas, preparar in parejas[PARTE]:
            antes, dicen = cuenta(), (collections.Counter(), collections.Counter())
            for _ in range(VUELTAS):
                f, h = preparar()
                # Una de las dos sale hasta 60 ms después, al azar: así se cruzan en todos los puntos.
                tarde = [0.0, random.random() * 0.06][:: random.choice((1, -1))]
                hilos = [threading.Thread(target=lambda i=i, x=x, t=tarde: (time.sleep(t[i]), dicen[i].update([codigo(x())]))) for i, x in enumerate((f, h))]
                [t.start() for t in hilos], [t.join() for t in hilos]
            time.sleep(1.3)  # PostgreSQL suma sus cuentas como mucho cada segundo
            print(f"| {que} | {tareas} | {' · '.join(f'{k} ×{v}' for k, v in dicen[0].most_common())} | {' · '.join(f'{k} ×{v}' for k, v in dicen[1].most_common())} | {cuenta() - antes} |", flush=True)
        print("\ntrazas:", s.texto().count("Traceback"), s.registro)


main()
