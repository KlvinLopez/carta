"""Cruce 2, después de migrar: qué hace la versión nueva con lo que dejó v0.2.0.

    uv run python c2_despues.py

En v0.2.0 se quedan cuatro mesas: dos con la ronda mandada hace 2 h (v0.2.0 no tiene app del personal:
nadie la atendió), una con un pedido a medias y otra que cerró su reloj de 3 h con consumo. Se migra,
arranca v0.3.0 y cada quien hace lo que haría a la mañana siguiente: la 1 y la 2 por el atajo «Liberar», y la 4 el
mesero solo, por el camino normal.
"""

from __future__ import annotations

import datetime
import subprocess
import sys
from uuid import uuid4

from comun import ANTES, HOY, Comensal, Dueno, api, base_de_antes, codigo, ejecutar, entorno, entrar_al_piso, filas, predespliegue, restaurante


def dice(que: str, r) -> dict:
    cuerpo = r.json() if r.content and "json" in r.headers.get("content-type", "") else {}
    mensaje = cuerpo.get("error", {}).get("mensaje", "") if isinstance(cuerpo, dict) else ""
    print(f"- {que}: {codigo(r)}" + (f" «{mensaje}»" if mensaje else ""))
    return cuerpo


def main() -> None:
    url = base_de_antes("c2v")
    with api(ANTES, url) as viejo:
        dueno = Dueno(viejo, "ana")
        dueno.bien("GET", "/restaurantes")
        local = restaurante(dueno, "La Ceiba vieja")
        dueno.bien("PATCH", f"/restaurantes/{local['id']}", {"email": "duena@example.com"})
        gente = []
        for i, mesa in enumerate(local["mesas"][:4]):
            c = Comensal(viejo)
            c.bien("POST", "/sesion/entrar", {"codigo_mesa": mesa["codigo_publico"]})
            c.bien("POST", "/orden/items", {"platillo_id": local["platillos"][i]})
            if i != 1:
                c.bien("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": str(uuid4())})
            gente.append(c)
        ejecutar(url, """
            UPDATE sesion_grupal SET inicio = now() - interval '150 min', ultima_actividad_en = now() - interval '140 min';
            UPDATE miembro_sesion SET unido_en = now() - interval '150 min';
            UPDATE comanda SET creada_en = now() - interval '140 min';
            UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE mesa_id = (SELECT id FROM mesa WHERE numero = 3)""")  # fmt: skip
    print("predespliegue.py: código", predespliegue(url)[0])
    with api(HOY, url, workers=2) as nuevo:
        dueno = Dueno(nuevo, "ana")
        base = f"/restaurantes/{local['id']}"
        print("\nLa dueña abre su panel:")
        dice("sus restaurantes", dueno.pedir("GET", "/restaurantes"))
        print("   resumen:", dice("el resumen", dueno.pedir("GET", f"{base}/resumen")))
        print("   ", dice("las liberadas sin cobrar", dueno.pedir("GET", f"{base}/liberadas-sin-pago")))
        print("   ", dice("su correo", dueno.pedir("GET", f"{base}/correo")))
        print("   aparatos autorizados:", len(dice("los aparatos", dueno.pedir("GET", f"{base}/aparatos"))["aparatos"]))
        print("\nEl personal, con el PIN que tenía en v0.2.0:")
        mesero, capitan = entrar_al_piso(dueno, local, 0), entrar_al_piso(dueno, local, 1)
        piso = dice("GET /op/mesas", mesero.pedir("GET", "/mesas"))["mesas"]
        for m in piso[:4]:
            print("   mesa", m["numero"], {k: m[k] for k in ("sesion_id", "estado_sesion", "total_miembros", "ultima_accion_en") if k in m} or list(m))
        print("   comandas por atender:", len(dice("GET /op/comandas", mesero.pedir("GET", "/comandas"))["comandas"]))
        for i, quien in enumerate(("con la ronda sin atender", "con el pedido a medias")):
            mesa, sid = local["mesas"][i]["id"], piso[i].get("sesion_id") or filas(url, "SELECT id::text FROM sesion_grupal WHERE mesa_id = $1::uuid AND estado <> 'cerrada'", local["mesas"][i]["id"])[0]["id"]
            print(f"\nLa mesa {i + 1}, {quien}, al llegar gente nueva:")
            r = Comensal(nuevo)
            print("   ", dice("escanea alguien nuevo", r.pedir("POST", "/mesa/ver", {"codigo_mesa": local["mesas"][i]["codigo_publico"]})))
            dice("el mesero toca «Dar entrada»", e := mesero.pedir("POST", f"/mesas/{mesa}/dar-entrada", {"sesion_id": sid}))
            if e.is_success:
                n = dice("y la persona nueva entra con las cifras", r.pedir("POST", "/sesion/entrar", {"codigo_mesa": local["mesas"][i]["codigo_publico"], "cifras": e.json()["cifras"]}))
                print("    entra a la mesa de", [x["alias"] for x in n.get("miembros", n.get("sesion", {}).get("miembros", []))])
            dice("el mesero toca «Liberar»", mesero.pedir("POST", f"/mesas/{mesa}/liberar", {"sesion_id": sid}))
            dice("el capitán", capitan.pedir("POST", f"/mesas/{mesa}/liberar", {"sesion_id": sid, "con_cargos": True}))
            dice("la dueña, con cargos", dueno.pedir("POST", f"{base}/pedidos/mesas/{mesa}/liberar", {"sesion_id": sid, "con_cargos": True}))
        mesa = local["mesas"][3]["id"]
        sid = next(m["sesion_id"] for m in piso if m["numero"] == 4)
        print("\nLa mesa 4, con la ronda sin atender, y el mesero por el camino normal:")
        dice("«Liberar»", mesero.pedir("POST", f"/mesas/{mesa}/liberar", {"sesion_id": sid}))
        d = dice("cierra las cuentas", mesero.pedir("POST", f"/mesas/{mesa}/cuentas/cerrar", {"sesion_id": sid}))
        for m in d["miembros"]:
            dice(f"valida el pago de {m['cuenta']['total_a_cobrar_centavos'] / 100:.2f}", mesero.pedir("POST", f"/miembros/{m['id']}/pago/validar", {"sesion_id": sid, "total_visto_centavos": m["cuenta"]["total_a_cobrar_centavos"]}))
        dice("«Mesa limpia»", mesero.pedir("POST", f"/mesas/{mesa}/limpia", {"sesion_id": sid}))
        for c in mesero.bien("GET", "/comandas")["comandas"]:
            if c["mesa_numero"] == 4:
                dice("atiende la ronda", mesero.pedir("POST", f"/comandas/{c['id']}/atender"))
                dice("la sirve", mesero.pedir("POST", f"/comandas/{c['id']}/servir"))
        dice("«Mesa limpia», otra vez", mesero.pedir("POST", f"/mesas/{mesa}/limpia", {"sesion_id": sid}))
        print("  liberadas sin cobrar:", [m["mesa"] for m in dueno.bien("GET", f"{base}/liberadas-sin-pago")["mesas"]])
        quedan = mesero.bien("GET", "/comandas")["comandas"]
        print("\nComandas pendientes con las cuatro mesas ya cerradas:", [(c["mesa_numero"], c["estado"]) for c in quedan])
        for c in quedan[:1]:
            dice("el mesero la atiende (ninguna pantalla se la enseña)", mesero.pedir("POST", f"/comandas/{c['id']}/atender"))
            dice("y la sirve", mesero.pedir("POST", f"/comandas/{c['id']}/servir"))
        print("quedan", len(mesero.bien("GET", "/comandas")["comandas"]))
        print("\nLa cookie de anoche:")
        for i, c in enumerate(gente):
            c.servidor = nuevo
            dice(f"el comensal de la mesa {i + 1} abre su teléfono", c.pedir("GET", "/sesion"))
            dice("   y vuelve a escanear", c.pedir("POST", "/sesion/entrar", {"codigo_mesa": local["mesas"][i]["codigo_publico"]}))
        print("\nLiberadas sin cobrar, ahora:", dueno.bien("GET", f"{base}/liberadas-sin-pago"))
        hoy = dueno.bien("GET", f"{base}/resumen")
        dias = f"desde={hoy['semana']['desde']}&hasta={hoy['hoy']['hasta']}"
        r = dueno.bien("GET", f"{base}/resumen?{dias}")
        print("\nLas métricas de esos días, con lo de v0.2.0 dentro:", {k: r["metricas"][k] for k in ("comandas", "g1_comandas_sin_atender")})
        print("La tarjeta del panel, sin rango:", {"metricas": hoy["metricas"]})
        semana = "{0}-W{1:02}".format(*datetime.date.fromisoformat(hoy["semana"]["desde"]).isocalendar())
        informe = subprocess.run([sys.executable, str(HOY / "scripts/reporte_semanal.py"), "--restaurante", local["slug"], "--semana", semana], env=entorno(HOY, url), capture_output=True, text=True, check=True).stdout
        print("El reporte semanal:", next(x for x in informe.splitlines() if "G1" in x))
        print("trazas en el registro:", nuevo.texto().count("Traceback"))


main()
