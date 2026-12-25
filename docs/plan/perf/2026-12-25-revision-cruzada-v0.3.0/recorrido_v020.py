"""Todo lo que hace la aplicación de v0.2.0 (panel del menú, teléfono del comensal), ruta por ruta.

`recorrer` lo hace contra un servidor y regresa `nombre → respuesta`. Las rutas son las de
`frontend/src` de v0.2.0; las de contrato, que esa versión contesta con 404, no se llaman.
"""

from __future__ import annotations

import json
import time
from typing import Any
from uuid import uuid4

import httpx

from comun import HOY, Api, Comensal, Dueno, codigo, ejecutar, filas, restaurante

FOTO = HOY / "tests" / "fixtures" / "fotos" / "churros.jpg"
PDF = HOY / "tests" / "fixtures" / "menus" / "taqueria-el-paso.pdf"
RESULTADO = {
    "moneda": "MXN",
    "avisos": [],
    "categorias": [
        {
            "nombre": "Postres",
            "orden": 0,
            "platillos": [
                {"nombre": "Flan", "precio": "55.00", "precio_confianza": "alta", "variantes": []}
            ],
        }
    ],
}


def primera_linea(comensal: Comensal, ruta: str = "/sesion/eventos") -> str:
    """El primer mensaje de la línea de avisos (`hola`) o el error."""
    cabeceras = {
        "Host": "pruebas",
        "Accept": "text/event-stream",
        "Cookie": "; ".join(f"{k}={v}" for k, v in comensal.cookies.items()),
    }
    url = f"{comensal.servidor.raiz}{comensal.prefijo}{ruta}"
    with comensal.http.stream("GET", url, headers=cabeceras, timeout=10) as r:
        if r.status_code != 200:
            r.read()
            return codigo(r)
        for linea in r.iter_lines():
            if linea.startswith("event:"):
                return f"200 {linea[6:].strip()}"
    return "200 sin mensajes"


def _esperar(dueno: Dueno, ruta: str) -> str:
    """La lectura del PDF no puede llegar a la API de Claude (`comun.entorno`): acaba en `error`."""
    limite = time.monotonic() + 60
    while True:
        estado = str(dueno.bien("GET", ruta)["estado"])
        if estado not in ("pendiente", "procesando") or time.monotonic() > limite:
            return estado
        time.sleep(0.2)


def recorrer(servidor: Api, uid: str) -> dict[str, str]:
    d: dict[str, str] = {}
    dueno = Dueno(servidor, uid)

    def anota(nombre: str, r: httpx.Response) -> Any:
        d[nombre] = codigo(r)
        try:
            return r.json()
        except ValueError:
            return {}

    local = restaurante(dueno, f"Fonda {uid}")
    rid = local["id"]
    base = f"/restaurantes/{rid}"
    anota("admin GET restaurantes", dueno.pedir("GET", "/restaurantes"))
    anota("admin PATCH restaurante", dueno.pedir("PATCH", base, {"telefono": "5512345678"}))
    anota("admin GET restaurante", dueno.pedir("GET", base))
    cat = anota("admin POST categoria", dueno.pedir("POST", f"{base}/categorias", {"nombre": "Sopas"}))
    anota("admin PATCH categoria", dueno.pedir("PATCH", f"/categorias/{cat['id']}", {"nombre": "Caldos"}))
    orden = [cat["id"], *local["categorias"]]
    anota("admin reordenar categorias", dueno.pedir("POST", f"{base}/categorias/reordenar", {"ids": orden}))
    plat = anota(
        "admin POST platillo",
        dueno.pedir("POST", f"{base}/platillos", {"nombre": "Caldo", "precio": "80.00", "categoria_id": cat["id"]}),
    )
    pid = plat["id"]
    anota("admin PATCH platillo", dueno.pedir("PATCH", f"/platillos/{pid}", {"disponible": False}))
    foto = {"archivo": ("f.jpg", FOTO.read_bytes(), "image/jpeg")}
    anota("admin POST foto", dueno.pedir("POST", f"/platillos/{pid}/foto", files=foto))
    anota("admin DELETE foto", dueno.pedir("DELETE", f"/platillos/{pid}/foto"))
    anota("admin GET platillos", dueno.pedir("GET", f"{base}/platillos"))
    tacos = local["platillos"][0::2]
    anota("admin reordenar platillos", dueno.pedir("POST", f"{base}/platillos/reordenar", {"ids": tacos[::-1]}))
    anota("admin DELETE platillo", dueno.pedir("DELETE", f"/platillos/{pid}"))
    anota("admin DELETE categoria", dueno.pedir("DELETE", f"/categorias/{cat['id']}"))
    anota("admin POST mesas", dueno.pedir("POST", f"{base}/mesas", {"cantidad": 1}))
    anota("admin GET mesas", dueno.pedir("GET", f"{base}/mesas"))
    anota("admin regenerar codigo", dueno.pedir("POST", f"/mesas/{local['mesas'][-1]['id']}/regenerar-codigo"))
    anota("admin QR en PDF", dueno.pedir("GET", f"{base}/mesas/qr.pdf"))
    anota("admin GET personal", dueno.pedir("GET", f"{base}/personal"))
    quien = local["personal"][0]
    anota("admin PATCH personal", dueno.pedir("PATCH", f"/personal/{quien}", {"activo": False}))
    anota("admin POST pin", dueno.pedir("POST", f"/personal/{quien}/pin", {"pin": "5937"}))
    imp = anota(
        "admin POST importacion",
        dueno.pedir("POST", f"{base}/importaciones", files={"archivo": ("c.pdf", PDF.read_bytes(), "application/pdf")}),
    )
    iid = imp.get("id") or imp.get("importacion_id")
    anota("admin GET importacion", dueno.pedir("GET", f"{base}/importaciones/{iid}"))
    d["admin importacion procesada"] = _esperar(dueno, f"{base}/importaciones/{iid}")
    anota("admin reintentar importacion", dueno.pedir("POST", f"{base}/importaciones/{iid}/reintentar"))
    d["admin importacion reintentada"] = _esperar(dueno, f"{base}/importaciones/{iid}")
    ejecutar(
        servidor.url,
        "UPDATE importacion_menu SET estado = 'listo', error_mensaje = NULL, "
        f"resultado = '{json.dumps(RESULTADO)}'::jsonb WHERE id = '{iid}'",
    )
    anota("admin confirmar importacion", dueno.pedir("POST", f"{base}/importaciones/{iid}/confirmar", RESULTADO))

    # El comensal: Ana y Beto en la mesa 1.
    qr = local["mesas"][0]["codigo_publico"]
    ana, beto = Comensal(servidor), Comensal(servidor)
    anota("p entrar", ana.pedir("POST", "/sesion/entrar", {"codigo_mesa": qr}))
    anota("p entrar (segundo)", beto.pedir("POST", "/sesion/entrar", {"codigo_mesa": qr}))
    anota("p reanudar", ana.pedir("POST", "/sesion/entrar", {"codigo_mesa": qr}))
    r = ana.pedir("GET", "/sesion")
    anota("p GET sesion", r)
    d["p GET sesion con ETag"] = codigo(ana.pedir("GET", "/sesion", cabeceras={"If-None-Match": r.headers["etag"]}))
    d["p linea de avisos"] = primera_linea(ana)
    anota("p PATCH miembro", ana.pedir("PATCH", "/miembro", {"alias": "Ana"}))
    anota("p menu", ana.pedir("GET", f"/menu/{local['slug']}"))
    anota("p platillo", ana.pedir("GET", f"/platillos/{tacos[0]}"))
    # Agregar responde el ítem o la orden según la versión: el id se lee de la base.
    anota("p POST item", ana.pedir("POST", "/orden/items", {"platillo_id": tacos[0], "cantidad": 2}))
    anota("p POST item (Beto)", beto.pedir("POST", "/orden/items", {"platillo_id": tacos[1], "notas": "sin cebolla"}))
    item = filas(
        servidor.url,
        "SELECT i.id::text FROM item_orden i JOIN platillo p ON p.id = i.platillo_id WHERE i.platillo_id = $1::uuid AND p.restaurante_id = $2::uuid",
        tacos[0], rid,
    )[0]["id"]  # fmt: skip
    anota("p PATCH item", ana.pedir("PATCH", f"/orden/items/{item}", {"cantidad": 3}))
    otro = {"platillo_id": tacos[2]}
    ana.bien("POST", "/orden/items", otro)
    sobra = filas(
        servidor.url,
        "SELECT i.id::text FROM item_orden i WHERE i.platillo_id = $1::uuid ORDER BY 1", tacos[2],
    )[0]["id"]  # fmt: skip
    anota("p DELETE item", ana.pedir("DELETE", f"/orden/items/{sobra}"))
    clave = {"Idempotency-Key": str(uuid4())}
    anota("p confirmar", ana.pedir("POST", "/orden/confirmar", cabeceras=clave))
    anota("p deshacer", ana.pedir("POST", "/orden/deshacer"))
    anota("p confirmar otra vez", ana.pedir("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": str(uuid4())}))
    anota("p confirmar (Beto): sale la comanda", beto.pedir("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": str(uuid4())}))
    d["  comandas en la base"] = str(
        filas(servidor.url, "SELECT count(*) n FROM comanda c JOIN sesion_grupal s ON s.id = c.sesion_id WHERE s.restaurante_id = $1::uuid", rid)[0]["n"]
    )
    anota("p llamar al mesero", ana.pedir("POST", "/llamar-mesero", cabeceras={"Idempotency-Key": str(uuid4())}))
    lote = {"eventos": [{"tipo": "menu_view"}, {"tipo": "dish_view", "platillo_id": tacos[0]}, {"tipo": "search"}, {"tipo": "filter"}]}
    anota("p eventos", ana.pedir("POST", "/eventos", lote))
    anota("p segunda ronda: POST item", ana.pedir("POST", "/orden/items", {"platillo_id": tacos[1]}))
    anota("p segunda ronda: confirmar", ana.pedir("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": str(uuid4())}))
    return d


def tabla(columnas: dict[str, dict[str, str]]) -> str:
    """Markdown: una fila por paso, una columna por corrida; las filas que cambian llevan ⚠."""
    nombres = list(columnas)
    pasos: list[str] = list(dict.fromkeys(p for c in columnas.values() for p in c))
    salida = ["| Paso | " + " | ".join(nombres) + " |", "|---|" + "---|" * len(nombres)]
    for p in pasos:
        v = [columnas[n].get(p, "—") for n in nombres]
        salida.append(f"| {'⚠ ' if len(set(v)) > 1 else ''}{p} | " + " | ".join(v) + " |")
    return "\n".join(salida)
