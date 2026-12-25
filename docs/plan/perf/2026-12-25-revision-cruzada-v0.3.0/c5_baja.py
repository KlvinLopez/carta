"""Cruce 5. Dar de baja un restaurante con todo abierto, y volver a abrirlo.

    uv run python c5_baja.py

v0.3.0 con dos workers. Ana tiene La Ceiba (la que se da de baja) y El Fresno; Beto, el suyo. Antes de la baja
se deja en marcha todo lo que otras tareas pueden tener a medias: líneas, códigos, enlaces, llaves, importaciones,
fotos por borrar, comandas sin servir de una mesa ya liberada y un correo por comprobar. Se pregunta por cada cosa
antes, durante y después.
"""

from __future__ import annotations

import json
import threading
import time

import httpx

from comun import HOY, Comensal, Dueno, Personal, api, base_nueva, codigo, ejecutar, entrar_al_piso, filas, host_de, predespliegue, restaurante, valor
from recorrido_v020 import FOTO, RESULTADO


class Linea(threading.Thread):
    """Una línea de eventos abierta como la abre el navegador; anota lo que llega y cuándo."""

    def __init__(self, quien, ruta: str) -> None:
        super().__init__(daemon=True)
        self.quien, self.ruta, self.dijo, self.nacio = quien, quien.prefijo + ruta, [], time.monotonic()
        self.start()

    def run(self) -> None:
        q = self.quien
        cab = {"Host": host_de(self.ruta), "Cookie": "; ".join(f"{k}={v}" for k, v in q.cookies.items()), "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "Accept": "text/event-stream"}
        try:
            with httpx.stream("GET", q.servidor.raiz + self.ruta, headers=cab, timeout=60, trust_env=False) as r:
                self.dijo.append((time.monotonic(), str(r.status_code)))
                evento = ""
                for linea in r.iter_lines():
                    if linea.startswith("event:"):
                        evento = linea[6:].strip()
                    elif linea.startswith("data:") and evento:
                        self.dijo.append((time.monotonic(), evento + (" " + linea[5:].strip()[:60] if evento == "fin" else "")))
                self.dijo.append((time.monotonic(), "cerrada"))
        except httpx.HTTPError as error:
            self.dijo.append((time.monotonic(), type(error).__name__))

    def desde(self, t: float) -> str:
        return ", ".join(f"{que} a los {cuando - t:.2f} s" for cuando, que in self.dijo if cuando >= t) or "nada"


def main() -> None:
    url = base_nueva("c5")
    predespliegue(url)
    with api(HOY, url, workers=2, CRUCE_SIN_LIMITES="1") as s:
        ana, beto = Dueno(s, "ana", ahora=True), Dueno(s, "beto", ahora=True)
        ana.bien("GET", "/restaurantes"), beto.bien("GET", "/restaurantes")
        ceiba, fresno, fonda = restaurante(ana, "La Ceiba"), restaurante(ana, "El Fresno"), restaurante(beto, "Fonda Beto")
        rid, base = ceiba["id"], f"/restaurantes/{ceiba['id']}"
        mesero, capitan = entrar_al_piso(ana, ceiba), entrar_al_piso(ana, ceiba, 1)
        otro = entrar_al_piso(ana, fresno)

        def sentar(piso: Personal, local: dict, n: int, c: Comensal | None = None, **mas) -> Comensal:
            c = c or Comensal(s)
            e = piso.bien("POST", f"/mesas/{local['mesas'][n]['id']}/dar-entrada", {"sesion_id": None})
            c.bien("POST", "/sesion/entrar", {"codigo_mesa": local["mesas"][n]["codigo_publico"], "cifras": e["cifras"], **mas})
            return c

        # ── Lo que queda en marcha ──
        fue = sentar(mesero, ceiba, 0)
        fue.bien("POST", "/orden/items", {"platillo_id": ceiba["platillos"][0], "cantidad": 1})
        fue.bien("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": "c5-confirmar-1"})
        fue.pedir("POST", "/llamar-mesero", cabeceras={"Idempotency-Key": "c5-llamar-1"})
        fue_antes = Comensal(s)
        fue_antes.cookies.update(fue.cookies)
        viva = valor(url, "SELECT id::text FROM sesion_grupal WHERE mesa_id = $1::uuid", ceiba["mesas"][0]["id"])
        print("con la mesa 1 abierta, la baja:", codigo(ana.pedir("POST", f"{base}/baja", {"nombre": "La Ceiba"})))
        ana.bien("POST", f"{base}/pedidos/mesas/{ceiba['mesas'][0]['id']}/liberar", {"sesion_id": viva, "con_cargos": True})
        vecino = sentar(otro, fresno, 0)
        de_beto = entrar_al_piso(beto, fonda)
        cliente = sentar(de_beto, fonda, 0)
        cliente.bien("POST", "/orden/items", {"platillo_id": fonda["platillos"][0], "cantidad": 1})
        llave = mesero.bien("POST", f"/mesas/{ceiba['mesas'][1]['id']}/dar-entrada", {"sesion_id": None})
        nuevo = Personal(s)
        cod = nuevo.bien("POST", "/aparatos/codigo", {"slug": ceiba["slug"]})["codigo"]
        aprobado = Personal(s)
        cod2 = aprobado.bien("POST", "/aparatos/codigo", {"slug": ceiba["slug"]})["codigo"]
        ana.bien("POST", f"{base}/aparatos", {"codigo": cod2, "nombre": "Sin recoger"})
        pase = ana.bien("POST", f"{base}/aparatos/pase")
        ana.bien("POST", f"/platillos/{ceiba['platillos'][0]}/foto", files={"archivo": ("f.jpg", FOTO.read_bytes(), "image/jpeg")})
        ana.bien("DELETE", f"/platillos/{ceiba['platillos'][0]}/foto")
        ana.bien("POST", f"/platillos/{ceiba['platillos'][1]}/foto", files={"archivo": ("f.jpg", FOTO.read_bytes(), "image/jpeg")})
        uid = valor(url, "SELECT usuario_id::text FROM operador_restaurante WHERE restaurante_id = $1::uuid", rid)
        for estado in ("procesando", "listo"):
            ejecutar(url, "INSERT INTO importacion_menu (restaurante_id, solicitado_por, archivo_url, archivo_tipo, estado, resultado, iniciado_en) VALUES ($1::uuid, $2::uuid, 'x', 'application/pdf', $3::text::estado_importacion, $4::text::jsonb, now())", rid, uid, estado, json.dumps(RESULTADO) if estado == "listo" else None)
        lista = valor(url, "SELECT id::text FROM importacion_menu WHERE estado = 'listo'")
        ana.bien("PATCH", base, {"email": "otra@ejemplo.test"})
        correo = codigo(ana.pedir("POST", f"{base}/correo/comprobacion"))
        ana.bien("POST", f"{base}/linea")
        suscrito = ana.cookies.copy()
        lineas = {"personal de La Ceiba": Linea(mesero, "/eventos"), "panel de La Ceiba": Linea(ana, f"/eventos/{rid}"), "personal de El Fresno": Linea(otro, "/eventos"), "comensal de El Fresno": Linea(vecino, "/sesion/eventos"), "personal de Fonda Beto": Linea(de_beto, "/eventos"), "comensal de Fonda Beto": Linea(cliente, "/sesion/eventos")}
        time.sleep(1)
        print("líneas abiertas:", {k: [q for _, q in v.dijo] for k, v in lineas.items()}, "· correo de comprobación:", correo)

        preguntas = [
            ("menú público", lambda: Comensal(s).pedir("GET", f"/menu/{ceiba['slug']}")),
            ("platillo público", lambda: Comensal(s).pedir("GET", f"/platillos/{ceiba['platillos'][1]}")),
            ("escanear la mesa 2", lambda: Comensal(s).pedir("POST", "/mesa/ver", {"codigo_mesa": ceiba["mesas"][1]["codigo_publico"]})),
            ("el pase de quien ya se fue: su estado", lambda: fue_antes.pedir("GET", "/sesion")),
            ("    y las visitas que manda", lambda: fue_antes.pedir("POST", "/eventos", {"eventos": [{"tipo": "menu_view"}]})),
            ("el mesero lee las mesas", lambda: mesero.pedir("GET", "/mesas")),
            ("el capitán lee el resumen", lambda: capitan.pedir("GET", "/resumen")),
            ("el mesero da entrada a la mesa 3", lambda: mesero.pedir("POST", f"/mesas/{ceiba['mesas'][2]['id']}/dar-entrada", {"sesion_id": None})),
            ("el mesero abre su línea", lambda: abre(mesero, mesero.cookies, "/eventos")),
            ("nombres para el PIN", lambda: mesero.pedir("GET", f"/personal/{ceiba['slug']}")),
            ("el aparato nuevo pregunta por su código", lambda: nuevo.pedir("GET", "/aparatos/codigo")),
            ("el dueño aprueba ese código", lambda: ana.pedir("POST", f"{base}/aparatos", {"codigo": cod, "nombre": "Nuevo"})),
            ("mirar el enlace «Usar este teléfono»", lambda: Personal(s).pedir("POST", "/aparatos/pase/mirar", {"pase": pase["enlace"].split("pase=")[1], "slug": ceiba["slug"]})),
            ("el panel lee el restaurante", lambda: ana.pedir("GET", base)),
            ("    sus pedidos", lambda: ana.pedir("GET", f"{base}/mesas-vivo")),
            ("    abre la línea con el pase de antes", lambda: abre(ana, suscrito, f"/eventos/{rid}")),
            ("    pide otro pase de línea", lambda: ana.pedir("POST", f"{base}/linea")),
            ("    cambia el precio de un platillo", lambda: ana.pedir("PATCH", f"/platillos/{ceiba['platillos'][2]}", {"precio": "77.00"})),
            ("    sube una foto", lambda: ana.pedir("POST", f"/platillos/{ceiba['platillos'][2]}/foto", files={"archivo": ("f.jpg", FOTO.read_bytes(), "image/jpeg")})),
            ("    regenera un QR", lambda: ana.pedir("POST", f"/mesas/{ceiba['mesas'][5]['id']}/regenerar-codigo")),
            ("    cambia un PIN", lambda: ana.pedir("POST", f"/personal/{ceiba['personal'][1]}/pin", {"pin": "9911"})),
            ("    pide comprobar el correo", lambda: ana.pedir("POST", f"{base}/correo/comprobacion")),
            ("el otro restaurante: su piso", lambda: otro.pedir("GET", "/mesas")),
            ("    su comensal", lambda: vecino.pedir("GET", "/sesion")),
            ("el de Beto: su panel", lambda: beto.pedir("GET", f"/restaurantes/{fonda['id']}")),
            ("    su piso", lambda: de_beto.pedir("GET", "/mesas")),
            ("    su comensal", lambda: cliente.pedir("GET", "/sesion")),
        ]

        def abre(quien, cookies, linea: str) -> httpx.Response:
            ruta = quien.prefijo + linea
            with httpx.stream("GET", s.raiz + ruta, headers={"Host": host_de(ruta), "Cookie": "; ".join(f"{k}={v}" for k, v in cookies.items()), "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"}, timeout=10, trust_env=False) as r:
                if r.status_code != 200:
                    return httpx.Response(r.status_code, content=r.read())
                return httpx.Response(299, text=next((x for x in r.iter_lines() if x.startswith("event:")), ""))

        def preguntar() -> list[str]:
            d = []
            for _, f in preguntas:
                rs = [f() for _ in range(2)]
                d.append(" / ".join(dict.fromkeys(codigo(r) + (f" {r.text}" if r.status_code == 299 else "") for r in rs)))
            return d

        for _ in range(12):  # para que los dos workers lo tengan guardado
            Comensal(s).bien("GET", f"/menu/{ceiba['slug']}")
        antes = {"menú": codigo(Comensal(s).pedir("GET", f"/menu/{ceiba['slug']}")), "piso": codigo(mesero.pedir("GET", "/mesas"))}
        fotos = lambda: filas(url, "SELECT clave, desde FROM foto_por_borrar WHERE restaurante_id = $1::uuid ORDER BY clave", rid)  # noqa: E731
        esperan = fotos()
        t = time.monotonic()
        r = ana.pedir("POST", f"{base}/baja", {"nombre": "la ceiba"})
        print("\nbaja:", codigo(r), f"en {time.monotonic() - t:.2f} s; antes:", antes)
        time.sleep(0.5)
        durante = preguntar()
        for _ in range(4):  # las altas que llegan tarde a un restaurante apagado
            ana.pedir("POST", f"{base}/mesas", {"cantidad": 1})
        fin_menu = None
        while time.monotonic() - t < 32:
            if any(Comensal(s).pedir("GET", f"/menu/{ceiba['slug']}").status_code == 200 for _ in range(4)):
                fin_menu = time.monotonic() - t
            time.sleep(0.5)
        print("líneas tras la baja:")
        for k, l in lineas.items():
            print(f"  {k}: {l.desde(t)}")
        print("el menú se sirvió por última vez:", f"a los {fin_menu:.1f} s" if fin_menu else "nunca más", "(otro worker lo guarda hasta 30 s)")
        print("importaciones:", [f[0] for f in filas(url, "SELECT estado::text FROM importacion_menu WHERE restaurante_id = $1::uuid ORDER BY 1", rid)])
        print("quien se fue de La Ceiba se sienta en El Fresno:", codigo(sentar(otro, fresno, 1, fue).pedir("GET", "/sesion")))
        print("Ana ve:", [x["nombre"] for x in ana.bien("GET", "/restaurantes")], "· sus bajas:", [x["nombre"] for x in ana.bien("GET", "/bajas")["bajas"]])
        baja = ana.bien("GET", "/bajas")["bajas"][0]["id"]
        print("Beto quiere reabrir la de Ana:", codigo(beto.pedir("POST", f"/bajas/{baja}/reabrir")))
        print("fotos por borrar, igual que antes de la baja:", fotos() == esperan, len(esperan))
        print("reabrir:", codigo(ana.pedir("POST", f"/bajas/{baja}/reabrir")))
        time.sleep(3)  # los trabajos de fondo pasan cada 2 s
        print("fotos por borrar, ya abierto:", "igual" if fotos() == esperan else "distinto", len(fotos()))
        time.sleep(0.5)
        despues = preguntar()
        print("\n| Qué se pide | Con la baja dada | Vuelto a abrir |\n|---|---|---|")
        for (que, _), d, a in zip(preguntas, durante, despues, strict=True):
            print(f"| {que.strip()} | {d} | {a} |")
        print("\nla llave de antes de la baja, ya abierto:", codigo(Comensal(s).pedir("POST", "/sesion/entrar", {"codigo_mesa": ceiba["mesas"][1]["codigo_publico"], "cifras": llave["cifras"]})))
        print("el aparato aprobado que nadie recogió:", codigo(aprobado.pedir("GET", "/aparatos/codigo")))
        print("la importación lista se confirma:", codigo(ana.pedir("POST", f"{base}/importaciones/{lista}/confirmar", RESULTADO)))
        print("otra baja enseguida:", codigo(ana.pedir("POST", f"{base}/baja", {"nombre": "La Ceiba"})))
        print("comandas que el personal todavía recibe de la mesa liberada:", mesero.pedir("GET", "/comandas").text.count('"secuencia"'))
        print("trazas:", s.texto().count("Traceback"), s.registro)


main()
