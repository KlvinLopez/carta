"""Cruce 6. Cada ruta con cada credencial que no es la suya, y varias personas en el mismo navegador.

    uv run python c6_permisos.py

v0.3.0 con dos workers y dos restaurantes con todas las credenciales que existen: el pase del comensal, la
persona con su aparato, el aparato solo, la cookie del código, el pase de la línea del panel, el dueño, un gerente y
el enlace de un solo uso. Tres partes: (1) la matriz, que no puede abrir nada ni cambiar una fila; (2) la credencial
buena acompañada de las de las otras audiencias, que son de otro restaurante, y que tiene que contestar lo mismo que
sola; (3) las combinaciones con nombre.
"""

from __future__ import annotations

import collections
import json
import re
import threading

import httpx

from comun import HOY, Comensal, Dueno, Personal, api, base_nueva, codigo, ejecutar, entrar_al_piso, filas, host_de, predespliegue, restaurante, valor

CONTRATO = json.loads((HOY / "frontend/src/mocks/openapi.json").read_text())
RUTAS = [(m.upper(), r) for r, ops in CONTRATO["paths"].items() if r.startswith("/api/v1/") for m in ops]
PUBLICAS = {"/api/v1/p/menu/{slug}", "/api/v1/p/platillos/{platillo_id}", "/api/v1/p/mesa/ver", "/api/v1/p/sesion/entrar", "/api/v1/op/aparatos/codigo", "/api/v1/op/aparatos/pase/mirar", "/api/v1/op/aparatos/pase/canjear", "/api/v1/admin/correo/ver", "/api/v1/admin/correo/aceptar", "/api/v1/admin/correo/rechazar"}


def huella(url: str) -> dict[str, str]:
    """El contenido de cada tabla, menos lo que cuenta intentos o usos."""
    d = {}
    for f in filas(url, "SELECT relname t FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname NOT IN ('alembic_version', 'lote_analitica', 'visita_analitica', 'conteo_platillo_dia', 'codigo_aparato')"):
        d[f["t"]] = valor(url, "SELECT md5(coalesce(string_agg(x, '|' ORDER BY x), '')) FROM (SELECT (to_jsonb(t) - 'ultimo_uso_en' - 'intentos_fallidos' - 'ultimo_acceso_en' - 'ultima_actividad_en')::text x FROM {t} t) y".replace("{t}", f["t"]))
    return d


def main() -> None:
    url = base_nueva("c6")
    predespliegue(url)
    with api(HOY, url, workers=2, CRUCE_SIN_LIMITES="1") as s:
        ana, beto, gerente = Dueno(s, "ana", ahora=True), Dueno(s, "beto", ahora=True), Dueno(s, "gema", ahora=True)
        for d in (ana, beto, gerente):
            d.bien("GET", "/restaurantes")
        a, b = restaurante(ana, "La Ceiba"), restaurante(beto, "Fonda Beto")
        ejecutar(url, "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) SELECT id, $1::uuid, 'gerente' FROM usuario WHERE firebase_uid = 'gema'", a["id"])

        def credenciales(dueno: Dueno, local: dict) -> dict:
            mesero, capitan = entrar_al_piso(dueno, local), entrar_al_piso(dueno, local, 1)
            c = Comensal(s)
            e = mesero.bien("POST", f"/mesas/{local['mesas'][0]['id']}/dar-entrada", {"sesion_id": None})
            c.bien("POST", "/sesion/entrar", {"codigo_mesa": local["mesas"][0]["codigo_publico"], "cifras": e["cifras"]})
            c.bien("POST", "/orden/items", {"platillo_id": local["platillos"][0], "cantidad": 1})
            c.bien("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": "c6-" + local["slug"]})
            c.bien("POST", "/orden/items", {"platillo_id": local["platillos"][1], "cantidad": 1})
            c.bien("POST", "/llamar-mesero", cabeceras={"Idempotency-Key": "c6-ll-" + local["slug"]})
            dueno.bien("POST", f"/restaurantes/{local['id']}/linea")
            pide = Personal(s)
            pide.bien("POST", "/aparatos/codigo", {"slug": local["slug"]})
            def un(t: str) -> str:
                donde = "restaurante_id = $1::uuid" if "restaurante_id" in columnas[t] else "sesion_id IN (SELECT id FROM sesion_grupal WHERE restaurante_id = $1::uuid)" if "sesion_id" in columnas[t] else "orden_id IN (SELECT o.id FROM orden_personal o JOIN sesion_grupal g ON g.id = o.sesion_id WHERE g.restaurante_id = $1::uuid)"
                return valor(url, f"SELECT id::text FROM {t} WHERE {donde} LIMIT 1", local["id"])

            return {
                "mesero": mesero, "capitan": capitan, "comensal": c, "dueno": dueno, "pide": pide,
                "ids": {"rid": local["id"], "slug": local["slug"], "categoria_id": local["categorias"][0], "platillo_id": local["platillos"][0], "personal_id": local["personal"][0], "mesa_id": local["mesas"][0]["id"], "aparato_id": un("aparato_personal"), "comanda_id": un("comanda"), "llamada_id": un("llamada_mesero"), "miembro_id": un("miembro_sesion"), "item_id": un("item_orden"), "importacion_id": "00000000-0000-4000-8000-000000000001", "baja_id": "00000000-0000-4000-8000-000000000002"},
            }  # fmt: skip

        columnas = collections.defaultdict(set)
        for f in filas(url, "SELECT table_name::text t, column_name::text c FROM information_schema.columns WHERE table_schema = 'public'"):
            columnas[f["t"]].add(f["c"])
        A, B = credenciales(ana, a), credenciales(beto, b)

        ck = lambda q: dict(q.cookies)  # noqa: E731
        de = lambda d, n: {n: d[n]}  # noqa: E731
        inv, per, apa, cod = ck(A["comensal"]), de(ck(A["mesero"]), "carta_personal"), de(ck(A["mesero"]), "carta_aparato"), ck(A["pide"])
        lin = ck(ana)
        v = lambda d: next(iter(d.values()))  # noqa: E731
        nombres = ("carta_invitado", "carta_personal", "carta_aparato", "carta_aparato_codigo", "carta_linea_panel")
        portador = {"Authorization": "Bearer dueno:ana:ahora"}
        # (quién, cookies, cabeceras, audiencias donde sí es suya)
        quienes = [
            ("nadie", {}, {}, ()),
            ("comensal", inv, {}, ("p",)),
            ("persona sin su aparato", per, {}, ()),
            ("aparato sin persona", apa, {}, ("op/personal", "op/entrar", "op/salir")),
            ("quien espera su código", cod, {}, ()),
            ("persona con otro aparato del mismo restaurante", {**per, **de(ck(A["capitan"]), "carta_aparato")}, {}, ("op/personal", "op/entrar", "op/salir")),
            ("persona con el aparato de otro restaurante", {**per, **de(ck(B["mesero"]), "carta_aparato")}, {}, ("op/salir", "op/entrar")),
            ("pase de la línea del panel", lin, {}, ("admin/eventos",)),
            ("cada valor en las cookies de los demás", {n: v(d) for n, d in zip(nombres, (per, inv, lin, inv, per), strict=True)}, {}, ()),
            ("el pase del comensal como token del dueño", {}, {"Authorization": f"Bearer {v(inv)}"}, ()),
            ("la persona como token del dueño", {**apa}, {"Authorization": f"Bearer {v(per)}"}, ("op/personal", "op/entrar", "op/salir")),
            ("el dueño en la carta", {}, portador, ("admin",)),
            ("otro dueño", {}, {"Authorization": "Bearer dueno:beto:ahora"}, ("admin/restaurantes$", "admin/bajas$")),
        ]  # fmt: skip

        def llama(metodo: str, ruta: str, cookies: dict, cabeceras: dict, cuerpo=None) -> httpx.Response:
            real = re.sub(r"\{(\w+)\}", lambda m: A["ids"][m[1]], ruta)
            cab = {"Host": host_de(real), "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", **cabeceras}
            if cookies:
                cab["Cookie"] = "; ".join(f"{k}={x}" for k, x in cookies.items())
            if real.endswith("/eventos") and metodo == "GET" or "/admin/eventos/" in real:
                with httpx.stream(metodo, s.raiz + real, headers=cab, timeout=10, trust_env=False) as r:
                    if r.status_code != 200:
                        r.read()
                        return r
                    linea = next((x for x in r.iter_lines() if x.startswith("event:")), "")
                    return httpx.Response(401 if "fin" in linea else 200, json={"error": {"codigo": linea}})
            return httpx.request(metodo, s.raiz + real, headers=cab, json=cuerpo if metodo != "GET" else None, timeout=30, trust_env=False)

        antes = huella(url)
        print(f"## 1. La matriz: {len(RUTAS)} rutas × {len(quienes)} credenciales\n")
        abren, cuentas = [], {}
        for quien, cookies, cabeceras, suyas in quienes:
            c = cuentas[quien] = collections.Counter()
            for metodo, ruta in RUTAS:
                corta = ruta.removeprefix("/api/v1/")
                if ruta in PUBLICAS or any(re.match(x + ("" if x.endswith("$") else r"(/|$)"), corta) for x in suyas):
                    c["(suya o pública)"] += 1
                    continue
                r = llama(metodo, ruta, cookies, cabeceras, {})
                c[codigo(r)] += 1
                if r.status_code not in (401, 403, 404, 410):
                    abren.append((quien, metodo, corta, codigo(r)))
            print(f"- {quien}: {', '.join(f'{k} ×{n}' for k, n in c.most_common())}")
        print("\ncontestaron algo que no es un rechazo:", abren or "ninguna")
        ahora = huella(url)
        print("tablas que cambiaron:", [t for t in antes if antes[t] != ahora[t]] or "ninguna")

        print("\n## 2. La buena, sola y con las de las otras audiencias\n")
        otras = {"p": ck(B["comensal"]), "op": {**ck(B["capitan"]), **ck(B["pide"])}, "admin": ck(beto)}
        buenas = {"p": (inv, {}), "op": (ck(A["capitan"]), {}), "admin": (lin, portador)}
        distintas, iguales, cuantas = [], 0, collections.Counter()
        for metodo, ruta in RUTAS:
            if metodo != "GET":
                continue
            suya = ruta.split("/")[3]
            ck_, cab = buenas[suya]
            ajenas = {k: x for audiencia, d in otras.items() if audiencia != suya for k, x in d.items()}
            sola = llama(metodo, ruta, ck_, cab)
            junto = llama(metodo, ruta, {**ajenas, **ck_}, {**({"Authorization": "Bearer dueno:beto"} if not cab else {}), **cab})
            cuantas[codigo(sola)] += 1
            if (sola.status_code, limpio(sola)) == (junto.status_code, limpio(junto)):
                iguales += 1
            else:
                distintas.append((ruta, codigo(sola), codigo(junto)))
        print(f"{iguales} lecturas contestan lo mismo ({dict(cuantas)}); distintas: {distintas or 'ninguna'}")

        print("\n## 3. Combinaciones\n")
        di = lambda que, r: print(f"- {que}: {codigo(r) if isinstance(r, httpx.Response) else r}")  # noqa: E731
        g = f"/restaurantes/{a['id']}"
        for que, m, ruta, cuerpo in (("lee el restaurante", "GET", g, None), ("ve los aparatos", "GET", g + "/aparatos", None), ("pide un enlace para su teléfono", "POST", g + "/aparatos/pase", None), ("ve los pedidos", "GET", g + "/mesas-vivo", None), ("pide el pase de la línea", "POST", g + "/linea", None), ("da de baja", "POST", g + "/baja", {"nombre": "La Ceiba"}), ("cambia lo del capitán", "PUT", g + "/capitan-libera-con-cargos", {"activo": True}), ("ve lo liberado sin pago", "GET", g + "/liberadas-sin-pago", None)):  # fmt: skip
            di(f"el gerente {que}", gerente.pedir(m, ruta, cuerpo))
        di("el pase de la línea de Ana en la línea de Beto", llama_otra(s, lin, b["id"]))
        pase = ana.bien("POST", g + "/aparatos/pase")["enlace"].split("pase=")[1]
        uno = Personal(s)
        uno.cookies.update(ck(B["mesero"]))
        di("el enlace de La Ceiba con el slug de la fonda", uno.pedir("POST", "/aparatos/pase/canjear", {"pase": pase, "slug": b["slug"]}))
        di("mirarlo desde un teléfono de la fonda", uno.pedir("POST", "/aparatos/pase/mirar", {"pase": pase, "slug": a["slug"]}))
        di("    y sigue siendo de la fonda", uno.pedir("GET", "/mesas"))
        dos = [Personal(s) for _ in range(8)]
        rs: list = []
        hs = [threading.Thread(target=lambda p=p: rs.append(p.pedir("POST", "/aparatos/pase/canjear", {"pase": pase, "slug": a["slug"]}))) for p in dos]
        [h.start() for h in hs], [h.join() for h in hs]
        di("ocho teléfonos canjean el mismo enlace a la vez", dict(collections.Counter(codigo(r) for r in rs)))
        ganador = next(p for p in dos if "carta_aparato" in p.cookies)
        di("el que ganó, sin PIN, lee las mesas", ganador.pedir("GET", "/mesas"))
        ganador.bien("POST", "/entrar", {"slug": a["slug"], "personal_id": a["personal"][0], "pin": "4826"})
        vieja = ck(ganador)
        ana.bien("POST", f"/personal/{a['personal'][0]}/pin", {"pin": "7711"})
        di("con el PIN cambiado, el mismo teléfono", ganador.pedir("GET", "/mesas"))
        ganador.bien("POST", "/entrar", {"slug": a["slug"], "personal_id": a["personal"][0], "pin": "7711"})
        di("    con el nuevo", ganador.pedir("GET", "/mesas"))
        ganador.bien("POST", "/salir")
        fantasma = Personal(s)
        fantasma.cookies.update(vieja)
        di("    y una copia de la sesión de antes del cambio", fantasma.pedir("GET", "/mesas"))
        ultimo = valor(url, "SELECT id::text FROM aparato_personal WHERE restaurante_id = $1::uuid AND activo ORDER BY autorizado_en DESC LIMIT 1", a["id"])
        ana.bien("POST", f"{g}/aparatos/{ultimo}/baja")
        di("dado de baja el aparato, entrar con el PIN bueno", ganador.pedir("POST", "/entrar", {"slug": a["slug"], "personal_id": a["personal"][0], "pin": "7711"}))
        # El mismo navegador es comensal en la fonda y personal en La Ceiba, y el dueño abre el panel
        juntos = {**ck(A["capitan"]), **ck(B["comensal"]), **lin}
        di("un navegador que es capitán en La Ceiba y comensal en la fonda: su piso", llama("GET", "/api/v1/op/mesas", juntos, {}))
        r = llama("GET", "/api/v1/p/sesion", juntos, {})
        de_quien = valor(url, "SELECT r.slug FROM sesion_grupal g JOIN restaurante r ON r.id = g.restaurante_id WHERE g.id = $1::uuid", r.json()["id"]) if r.is_success else ""
        di("    y su mesa es de", f"{codigo(r)} {de_quien}")
        ejecutar(url, "UPDATE operador_restaurante SET activo = false WHERE rol = 'propietario' AND restaurante_id = $1::uuid", a["id"])
        di("Ana deja de ser dueña: su panel", ana.pedir("GET", g))
        di("    la línea con el pase que ya tenía", llama("GET", "/api/v1/admin/eventos/{rid}", lin, {}))
        di("    y su personal sigue", A["capitan"].pedir("GET", "/mesas"))
        print("\ntrazas:", s.texto().count("Traceback"), s.registro)


def limpio(r: httpx.Response) -> str:
    return re.sub(r'"(request_id|hora|vence_en|ahora)":\s*"[^"]*"', "", r.text)


def llama_otra(s, cookies: dict, rid: str) -> httpx.Response:
    ruta = f"/api/v1/admin/eventos/{rid}"
    return httpx.get(s.raiz + ruta, headers={"Host": host_de(ruta), "Cookie": "; ".join(f"{k}={x}" for k, x in cookies.items()), "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"}, timeout=10, trust_env=False)


main()
