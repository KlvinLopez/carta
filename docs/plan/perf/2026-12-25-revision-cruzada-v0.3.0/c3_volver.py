"""Cruce 3. Rollback a v0.2.0 y vuelta a v0.3.0 con las filas que ni la guía ni su prueba nombran.

    uv run python c3_volver.py

`tests/integration/test_rollback_v020.py` ya recorre las mesas y las cuentas. Aquí, lo demás: el correo
comprobado, el horario, los tiempos, las fotos por borrar, el PIN y las personas, una importación a
medias, un restaurante dado de baja, uno que nace durante el Rollback, la analítica y las purgas.
Tres servidores de verdad, uno tras otro, sobre la misma base: v0.3.0, v0.2.0 y v0.3.0.
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path
from uuid import uuid4

from comun import (
    ANTES, HOY, TRABAJO, Comensal, Dueno, api, base_nueva, codigo, ejecutar, entorno, entrar_al_piso, filas,
    predespliegue, python_de, restaurante, valor,
)  # fmt: skip
from recorrido_v020 import FOTO, PDF, RESULTADO

ALMACEN = TRABAJO / f"almacen_c3_{int(time.time())}"
OTRA_FOTO = next(p for p in sorted((HOY / "tests/fixtures/fotos").glob("*.jpg")) if p.name != FOTO.name).read_bytes()


def dice(que: str, r) -> dict:
    cuerpo = r.json() if r.content and "json" in r.headers.get("content-type", "") else {}
    mensaje = cuerpo.get("error", {}).get("mensaje", "") if isinstance(cuerpo, dict) else ""
    print(f"- {que}: {codigo(r)}" + (f" «{mensaje}»" if mensaje else ""))
    return cuerpo


def archivos() -> list[str]:
    return sorted(str(p.relative_to(ALMACEN)) for p in ALMACEN.rglob("*") if p.is_file())


def main() -> None:
    url = base_nueva("c3")
    print("base nueva, predespliegue de v0.3.0: código", predespliegue(url)[0])
    mas = {"ALMACEN_LOCAL_RUTA": str(ALMACEN)}

    print("\n## 1. Con v0.3.0")
    with api(HOY, url, workers=2, **mas) as nuevo:
        dueno = Dueno(nuevo, "ana", ahora=True)
        dueno.bien("GET", "/restaurantes")
        local = restaurante(dueno, "La Ceiba")
        base, plat = f"/restaurantes/{local['id']}", local["platillos"][0]
        dueno.bien("PATCH", base, {
            "email": "ana@ejemplo.test", "variante_entrada": "comoda",
            "horario": {"zona_horaria": "America/Cancun", "horario": {"dias": {d: [{"abre": "00:00", "cierra": "23:59"}] for d in ("lun", "mar", "mie", "jue", "vie", "sab", "dom")}}},
            "mesas_sin_movimiento": {"amarillo_min": 15, "rojo_min": 30, "revisar_min": 60, "cerrar_primero_min": 90},
        })  # fmt: skip
        # Es el de su propia cuenta, ya verificado por quien le dio la sesión: Carta lo da por comprobado (T-4.58).
        print("correo:", dueno.bien("GET", f"{base}/correo")["estado"])
        foto = lambda datos: {"archivo": ("f.jpg", datos, "image/jpeg")}  # noqa: E731
        dueno.bien("POST", f"/platillos/{plat}/foto", files=foto(FOTO.read_bytes()))
        de_la_primera = set(archivos())
        dueno.bien("POST", f"/platillos/{plat}/foto", files=foto(OTRA_FOTO))
        de_la_segunda = set(archivos()) - de_la_primera
        print("fotos: la primera quedó por borrar:", valor(url, "SELECT count(*) FROM foto_por_borrar"), "filas;", len(archivos()), "archivos")
        mesero, otra = entrar_al_piso(dueno, local, 0), entrar_al_piso(dueno, local, 1)
        imp = dueno.bien("POST", f"{base}/importaciones", files={"archivo": ("c.pdf", PDF.read_bytes(), "application/pdf")})
        iid = imp.get("id") or imp.get("importacion_id")
        ejecutar(url, f"UPDATE importacion_menu SET estado = 'listo', error_mensaje = NULL, resultado = '{json.dumps(RESULTADO)}'::jsonb WHERE id = '{iid}'")
        cerrado = restaurante(dueno, "El que cerró", mesas=1, platillos=1)
        dice("la dueña da de baja otro restaurante", dueno.pedir("POST", f"/restaurantes/{cerrado['id']}/baja", {"nombre": "El que cerró"}))
        solo = Dueno(nuevo, "beto", ahora=True)
        solo.bien("GET", "/restaurantes")
        unico = restaurante(solo, "Fonda Beto", mesas=1, platillos=1)
        dice("Beto da de baja el único que tiene", solo.pedir("POST", f"/restaurantes/{unico['id']}/baja", {"nombre": "Fonda Beto"}))
        c = Comensal(nuevo)
        entrada = mesero.bien("POST", f"/mesas/{local['mesas'][0]['id']}/dar-entrada", {"sesion_id": None})
        c.bien("POST", "/sesion/entrar", {"codigo_mesa": local["mesas"][0]["codigo_publico"], "cifras": entrada["cifras"]})
        dice("un comensal ve el menú (lote con `lote_id`)", c.pedir("POST", "/eventos", {"lote_id": str(uuid4()), "eventos": [{"tipo": "menu_view"}]}))
        # Filas de hace días que v0.2.0 purga al encender.
        ejecutar(url, f"""INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, estado, creada_en, vence_en, resuelta_en)
            SELECT '{local['id']}', '{local['mesas'][1]['id']}', 'Vieja', 'muchas_entradas', 'vencida', now() - interval '3 days', now() - interval '2 days', now() - interval '2 days'""")  # fmt: skip
        visitas = valor(url, "SELECT coalesce(sum(veces_menu), 0) FROM visita_analitica")
        print("trazas:", nuevo.texto().count("Traceback"))

    print("\n## 2. Rollback: v0.2.0 sobre la misma base")
    r = subprocess.run([python_de(ANTES), "scripts/predespliegue.py"], cwd=ANTES, env=entorno(ANTES, url, **mas), capture_output=True, text=True)
    print("predespliegue de v0.2.0: código", r.returncode, "|", " ".join((r.stdout + r.stderr).split())[-230:])
    with api(ANTES, url, workers=2, **mas) as viejo:
        dueno, solo = Dueno(viejo, "ana"), Dueno(viejo, "beto")
        print("Ana ve:", [x["nombre"] for x in dueno.bien("GET", "/restaurantes")], "· Beto ve:", solo.bien("GET", "/restaurantes"))
        dice("Beto, sin restaurante, hace el alta otra vez con el mismo nombre", solo.pedir("POST", "/restaurantes", {"nombre": "Fonda Beto"}))
        dice("Ana cambia su teléfono", dueno.pedir("PATCH", base, {"telefono": "5512345678"}))
        dice("vuelve a subir la primera foto, que estaba por borrar", dueno.pedir("POST", f"/platillos/{plat}/foto", files=foto(FOTO.read_bytes())))
        dice("le cambia el PIN a Marisol", dueno.pedir("POST", f"/personal/{local['personal'][0]}/pin", {"pin": "7391"}))
        dice("da de baja a Tomás", dueno.pedir("PATCH", f"/personal/{local['personal'][1]}", {"activo": False}))
        dice("confirma la importación que dejó v0.3.0", dueno.pedir("POST", f"{base}/importaciones/{iid}/confirmar", RESULTADO))
        nuevo_local = restaurante(dueno, "Nace en el Rollback", mesas=1, platillos=1)
        v = Comensal(viejo)
        dice("alguien entra a una mesa libre", v.pedir("POST", "/sesion/entrar", {"codigo_mesa": local["mesas"][2]["codigo_publico"]}))
        dice("y ve el menú", v.pedir("POST", "/eventos", {"eventos": [{"tipo": "menu_view"}]}))
        dice("quien estaba sentado sigue", (setattr(c, "servidor", viejo), c.pedir("GET", "/sesion"))[1])
        print("solicitudes viejas tras las purgas:", valor(url, "SELECT count(*) FROM solicitud_entrada"))
        print("trazas:", viejo.texto().count("Traceback"))

    # Pasan 40 días: lo que estaba por borrar ya toca.
    ejecutar(url, "UPDATE foto_por_borrar SET desde = now() - interval '40 days'")
    hace = time.time() - 40 * 86_400
    for a in archivos():
        os.utime(ALMACEN / a, (hace, hace))
    antes = archivos()

    print("\n## 3. Otra vez v0.3.0")
    print("predespliegue: código", predespliegue(url)[0])
    with api(HOY, url, workers=2, **mas) as nuevo:
        dueno, solo = Dueno(nuevo, "ana", ahora=True), Dueno(nuevo, "beto", ahora=True)
        x = dueno.bien("GET", base)
        print("ajustes de Ana:", {k: x[k] for k in ("telefono", "email", "variante_entrada")}, x["horario"]["zona_horaria"], len(x["horario"]["horario"]["dias"]), "días", {k: v for k, v in x["mesas_sin_movimiento"].items() if k != "sonidos"})
        print("correo:", dueno.bien("GET", f"{base}/correo")["estado"])
        for _ in range(40):
            if not valor(url, "SELECT count(*) FROM foto_por_borrar"):
                break
            time.sleep(0.25)
        en_uso = valor(url, "SELECT foto_url FROM platillo WHERE id = $1::uuid", plat)
        quedan = archivos()
        print("fotos: borró", len(antes) - len(quedan), "archivos; quedan", len(quedan), "· por borrar:", valor(url, "SELECT count(*) FROM foto_por_borrar"))
        print("   la que usa el platillo sigue ahí:", any(q.endswith(Path(en_uso).name) for q in quedan))
        print("   de la segunda, que v0.2.0 cambió sin anotarla, siguen", len(de_la_segunda & set(quedan)), "de", len(de_la_segunda), "archivos y nadie los espera")
        for quien, nombre in ((mesero, "Marisol, con su sesión de antes"), (otra, "Tomás, con su sesión de antes")):
            quien.servidor = nuevo
            dice(nombre, quien.pedir("GET", "/mesas"))
        dice("Marisol con el PIN nuevo", mesero.pedir("POST", "/entrar", {"slug": local["slug"], "personal_id": local["personal"][0], "pin": "7391"}))
        dice("el restaurante que nació en el Rollback: el piso de su dueña", dueno.pedir("GET", f"/restaurantes/{nuevo_local['id']}/mesas-vivo"))
        nl = entrar_al_piso(dueno, nuevo_local, 0)
        dice("   y su personal entra", nl.pedir("GET", "/mesas"))
        dice("   y da entrada", nl.pedir("POST", f"/mesas/{nuevo_local['mesas'][0]['id']}/dar-entrada", {"sesion_id": None}))
        bajas = solo.bien("GET", "/bajas")
        bajas = bajas["bajas"] if isinstance(bajas, dict) else bajas
        print("Beto ve:", [(q["nombre"], q["slug"]) for q in solo.bien("GET", "/restaurantes")], "· sus bajas:", [b.get("nombre") for b in bajas])
        dice("   reabre el que dio de baja", solo.pedir("POST", f"/bajas/{bajas[0]['id']}/reabrir"))
        print("   y ahora ve:", [(q["nombre"], q["slug"]) for q in solo.bien("GET", "/restaurantes")])
        c.servidor = nuevo
        dice("quien estaba sentado desde el principio", c.pedir("GET", "/sesion"))
        v.servidor = nuevo
        dice("quien entró sin llave durante el Rollback", v.pedir("GET", "/sesion"))
        print("analítica: visitas del menú antes del Rollback", visitas, "y después", valor(url, "SELECT coalesce(sum(veces_menu), 0) FROM visita_analitica"), "(la de en medio quedó en evento_analitica:", valor(url, "SELECT count(*) FROM evento_analitica WHERE tipo = 'menu_view'"), ")")
        print("trazas:", nuevo.texto().count("Traceback"))


main()
