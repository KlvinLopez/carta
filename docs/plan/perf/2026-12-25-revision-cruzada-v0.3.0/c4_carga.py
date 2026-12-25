"""Cruce 4, con conexiones de verdad: todas las escrituras de las tres audiencias a la vez sobre las
mismas pocas filas, y cuántos abrazos mortales cuenta PostgreSQL.

    uv run python c4_carga.py [segundos] [semilla]

v0.3.0 con dos workers, un restaurante de 4 mesas, 12 comensales, 2 personas del personal en 4 aparatos y el
dueño en 4 pestañas, sin límites por minuto (`CRUCE_SIN_LIMITES`) con los trabajos de fondo cada 2 s y una
pausa de 0 a 12 ms antes de la mitad de las sentencias. Cada hilo elige al azar. Con `CRUCE_MUTADO=<árbol>` corre otro código: así se comprueba que la carga sí encuentra un
abrazo cuando lo hay (`c4_control.sh`).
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

import httpx

from comun import HOY, Comensal, Dueno, api, base_nueva, codigo, ejecutar, entrar_al_piso, filas, predespliegue, restaurante, valor
from recorrido_v020 import FOTO, RESULTADO

SEGUNDOS = float(sys.argv[1]) if len(sys.argv) > 1 else 45
AZAR = int(sys.argv[2]) if len(sys.argv) > 2 else 1


class Carga:
    def __init__(self, servidor, url: str) -> None:
        self.servidor, self.url, self.alto = servidor, url, threading.Event()
        self.notas: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
        self.lenta: dict[str, float] = collections.defaultdict(float)
        self.candado = threading.Lock()
        self.turno: dict[str, threading.Lock] = collections.defaultdict(threading.Lock)  # la llave la usa quien la pidió
        self.dueno = Dueno(servidor, "ana", ahora=True)
        self.dueno.bien("GET", "/restaurantes")
        self.local = restaurante(self.dueno, "La Ceiba", mesas=4, platillos=8)
        self.rid, self.base = self.local["id"], f"/restaurantes/{self.local['id']}"
        self.pisos = [entrar_al_piso(self.dueno, self.local, i % 2) for i in range(4)]

    def hace(self, quien, que: str, metodo: str, ruta: str, cuerpo=None, **mas) -> httpx.Response | None:
        t = time.monotonic()
        try:
            r = quien.pedir(metodo, ruta, cuerpo, **mas)
            c = codigo(r)
        except httpx.HTTPError as error:
            r, c = None, type(error).__name__
        with self.candado:
            self.notas[que][c] += 1
            self.lenta[que] = max(self.lenta[que], time.monotonic() - t)
        return r

    def ids(self, sql: str, *p) -> list[str]:
        return [f[0] for f in filas(self.url, sql, *p)]

    # ── El comensal ──
    def sentarse(self, c: Comensal, mesa: dict, az: random.Random, **mas) -> bool:
        with self.turno[mesa["id"]]:
            return self._con_llave(c, mesa, az, **mas)

    def _con_llave(self, c: Comensal, mesa: dict, az: random.Random, **mas) -> bool:
        piso = az.choice(self.pisos)
        viva = self.ids("SELECT id::text FROM sesion_grupal WHERE mesa_id = $1::uuid AND estado <> 'cerrada' AND estado <> 'cancelada'", mesa["id"])
        e = self.hace(piso, "op dar-entrada", "POST", f"/mesas/{mesa['id']}/dar-entrada", {"sesion_id": viva[0] if viva else None})
        if e is None or not e.is_success:
            return False
        cambio = {"cambiarme": True} if mas else {}
        r = self.hace(c, "p cambiarme" if mas else "p entrar", "POST", "/sesion/entrar", {"codigo_mesa": self.qr(mesa), "cifras": e.json()["cifras"], **cambio}, **mas)
        return r is not None and r.is_success

    def qr(self, mesa: dict) -> str:
        return self.ids("SELECT codigo_publico FROM mesa WHERE id = $1::uuid", mesa["id"])[0]

    def comensal(self, mesa: dict, semilla: int) -> None:
        az, c, dentro = random.Random(semilla), Comensal(self.servidor), False
        while not self.alto.is_set():
            if not dentro:
                dentro = self.sentarse(c, mesa, az)
                time.sleep(0.05)
                continue
            clave = {"Idempotency-Key": str(uuid4())}
            que = az.choices(
                ["item", "patch", "quitar", "confirmar", "deshacer", "nada", "llamar", "cerrar", "propina", "pague", "salir", "cambiarme", "duda", "tomar", "alias", "eventos", "ver"],
                [9, 3, 3, 8, 3, 1, 2, 2, 1, 1, 1, 2, 1, 2, 1, 2, 3],
            )[0]
            mis = "SELECT i.id::text FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id JOIN sesion_grupal s ON s.id = o.sesion_id WHERE s.mesa_id = $1::uuid AND o.estado = 'armando' LIMIT 20"
            if que == "item":
                r = self.hace(c, "p agregar", "POST", "/orden/items", {"platillo_id": az.choice(self.local["platillos"]), "cantidad": az.randint(1, 2)})
            elif que in ("patch", "quitar"):
                hay = self.ids(mis, mesa["id"])
                if not hay:
                    continue
                r = self.hace(c, f"p {que} ítem", "PATCH" if que == "patch" else "DELETE", f"/orden/items/{az.choice(hay)}", {"cantidad": az.randint(1, 3)} if que == "patch" else None)
            elif que in ("confirmar", "deshacer", "nada"):
                r = self.hace(c, f"p {que}", "POST", {"confirmar": "/orden/confirmar", "deshacer": "/orden/deshacer", "nada": "/orden/no-voy-a-pedir"}[que], cabeceras=clave)
            elif que == "llamar":
                r = self.hace(c, "p llamar", "POST", "/llamar-mesero", cabeceras=clave)
            elif que == "cerrar":
                r = self.hace(c, "p cerrar cuenta", "POST", "/cuenta/cerrar", {"propina_centavos": 1000, "pendientes": az.choice(["confirmar", "descartar"])}, cabeceras=clave)
            elif que == "propina":
                r = self.hace(c, "p propina", "PUT", "/cuenta/propina", {"propina_centavos": az.randint(0, 5000)})
            elif que == "pague":
                r = self.hace(c, "p ya pagué", "POST", "/cuenta/ya-pague")
            elif que == "salir":
                r = self.hace(c, "p salir", "POST", "/mesa/salir")
            elif que == "cambiarme":
                otra = az.choice(self.local["mesas"])
                if self.sentarse(c, otra, az, cabeceras=clave):
                    mesa = otra
                continue
            elif que in ("duda", "tomar"):
                hay = self.ids("SELECT m.id::text FROM miembro_sesion m JOIN sesion_grupal s ON s.id = m.sesion_id WHERE s.mesa_id = $1::uuid AND s.estado <> 'cerrada'", mesa["id"])
                if not hay:
                    continue
                if que == "duda":
                    r = self.hace(c, "p no lo conozco", "POST", f"/miembros/{az.choice(hay)}/no-lo-conozco")
                else:
                    r = self.hace(c, "p tomar cuenta", "POST", f"/miembros/{az.choice(hay)}/tomar-cuenta", {"total_visto_centavos": 3500})
            elif que == "alias":
                r = self.hace(c, "p alias", "PATCH", "/miembro", {"alias": f"C{az.randint(1, 99)}"})
            elif que == "eventos":
                r = self.hace(c, "p eventos", "POST", "/eventos", {"lote_id": str(uuid4()), "eventos": [{"tipo": "menu_view"}, {"tipo": "dish_view", "platillo_id": az.choice(self.local["platillos"])}]})
            else:
                r = self.hace(c, "p GET sesión", "GET", "/sesion")
            if r is not None and r.status_code in (401, 403, 410) and "BLOQUEADA" not in r.text:
                dentro = False
            elif r is not None and "CUENTA_CERRADA" in r.text and az.random() < 0.3:
                c, dentro = Comensal(self.servidor), False  # llega otra persona a la mesa

    # ── El personal (y el dueño por su gemela) ──
    def piso(self, quien, pre: str, semilla: int) -> None:
        az = random.Random(semilla)
        while not self.alto.is_set():
            mesa = az.choice(self.local["mesas"])["id"]
            viva = self.ids("SELECT id::text FROM sesion_grupal WHERE mesa_id = $1::uuid AND estado NOT IN ('cerrada', 'cancelada')", mesa)
            if not viva:
                time.sleep(0.05)
                continue
            s = {"sesion_id": viva[0]}
            de = lambda t, extra="": self.ids(f"SELECT x.id::text FROM {t} x WHERE x.sesion_id = $1::uuid {extra}", viva[0])  # noqa: E731
            que = az.choices(["atender", "servir", "cancelar", "cerrar", "cerrar1", "reabrir", "reabrir1", "validar", "limpia", "liberar", "entrada", "quitar", "flotante", "pasar", "ronda", "bien", "llamada", "disponible", "leer"], [5, 5, 4, 1, 2, 1, 2, 3, 2, 1, 1, 2, 2, 2, 2, 1, 2, 2, 2])[0]  # fmt: skip
            miembros = de("miembro_sesion")
            n = f"{'op' if not pre else 'dueño'} {que}"
            if que in ("atender", "servir"):
                c = de("comanda", "AND x.estado IN ('abierta', 'atendida')")
                c and self.hace(quien, n, "POST", f"{pre}/comandas/{az.choice(c)}/{que}")
            elif que == "cancelar":
                i = self.ids("SELECT i.id::text FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id WHERE o.sesion_id = $1::uuid AND o.estado = 'enviada' AND i.estado = 'vigente'", viva[0])
                i and self.hace(quien, n, "POST", f"{pre}/items/{az.choice(i)}/cancelar", s)
            elif que in ("cerrar", "reabrir", "limpia", "ronda", "bien"):
                ruta = {"cerrar": "cuentas/cerrar", "ronda": "mandar-ronda", "bien": "todo-bien"}.get(que, que)
                self.hace(quien, n, "POST", f"{pre}/mesas/{mesa}/{ruta}", s)
            elif que == "liberar":
                self.hace(quien, n, "POST", f"{pre}/mesas/{mesa}/liberar", {**s, "con_cargos": bool(pre), **({"motivo": "no_habia_nadie"} if az.random() < 0.3 else {})})
            elif que == "entrada":
                self.hace(quien, n, "POST", f"{pre}/mesas/{mesa}/entrada", {**s, "cerrada": az.random() < 0.2})
            elif que in ("cerrar1", "reabrir1", "validar", "quitar", "flotante") and miembros:
                ruta = {"cerrar1": "cuenta/cerrar", "reabrir1": "cuenta/reabrir", "validar": "pago/validar"}.get(que, que)
                self.hace(quien, n, "POST", f"{pre}/miembros/{az.choice(miembros)}/{ruta}", s)
            elif que == "pasar" and len(miembros) > 1:
                a, b = az.sample(miembros, 2)
                self.hace(quien, n, "POST", f"{pre}/miembros/{a}/pasar-cuenta", {**s, "destino_miembro_id": b})
            elif que == "llamada":
                l = de("llamada_mesero", "AND x.atendida_en IS NULL")
                l and self.hace(quien, n, "POST", f"{pre}/llamadas/{az.choice(l)}/atender")
            elif que == "disponible" and not pre:
                self.hace(quien, n, "POST", f"/platillos/{az.choice(self.local['platillos'])}/disponible", {"disponible": az.random() < 0.9})
            elif que == "leer" and not pre:
                self.hace(quien, n, "GET", "/mesas")

    # ── El panel ──
    def panel(self, semilla: int) -> None:
        az, d = random.Random(semilla), Dueno(self.servidor, "ana", ahora=True)
        while not self.alto.is_set():
            que = az.choice(["restaurante", "tiempos", "slug", "logo", "mesas", "codigo", "regresar", "persona", "pin", "capitan", "categorias", "platillos", "platillo", "foto", "sinfoto", "importar", "aparato", "categoria"])
            plat, r = az.choice(self.local["platillos"]), None
            if que == "restaurante":
                self.hace(d, "panel nombre", "PATCH", self.base, {"telefono": f"55{az.randint(10**7, 10**8 - 1)}", "email": f"a{az.randint(1, 9)}@ejemplo.test"})
            elif que == "tiempos":
                x = az.randint(5, 20)
                self.hace(d, "panel tiempos", "PATCH", self.base, {"mesas_sin_movimiento": {"amarillo_min": x, "rojo_min": 2 * x, "revisar_min": 3 * x, "cerrar_primero_min": 4 * x}})
            elif que == "slug":
                self.hace(d, "panel slug", "PATCH", self.base, {"slug": az.choice(["la-ceiba", "la-ceiba-9"])})
            elif que == "logo":
                self.hace(d, "panel logo", "PATCH", self.base, {"logo_url": az.choice([None, "https://ejemplo.test/a.png"])})
            elif que == "mesas":
                if az.random() < 0.15:
                    self.hace(d, "panel crear mesas", "POST", f"{self.base}/mesas", {"cantidad": 1})
            elif que == "codigo":
                self.hace(d, "panel regenerar", "POST", f"/mesas/{az.choice(self.local['mesas'])['id']}/regenerar-codigo")
            elif que == "regresar":
                self.hace(d, "panel regresar mesa", "POST", f"{self.base}/pedidos/mesas/{az.choice(self.local['mesas'])['id']}/regresar")
            elif que == "persona":
                extra = self.ids("SELECT id::text FROM personal_restaurante WHERE restaurante_id = $1::uuid AND nombre LIKE 'Extra%'", self.rid)
                if len(extra) < 4:
                    self.hace(d, "panel alta persona", "POST", f"{self.base}/personal", {"nombre": f"Extra {az.randint(1, 10**6)}", "pin": "1234", "rol": "mesero"})
                else:
                    self.hace(d, "panel editar persona", "PATCH", f"/personal/{az.choice(extra)}", {"activo": az.random() < 0.6})
                quien = az.randrange(2)  # también a quien está atendiendo: cambia su nombre, no su sesión
                self.hace(d, "panel renombrar a quien atiende", "PATCH", f"/personal/{self.local['personal'][quien]}", {"nombre": f"{'MT'[quien]}{az.randint(1, 99)}"})
            elif que == "capitan":
                self.hace(d, "panel capitán libera", "PUT", f"{self.base}/capitan-libera-con-cargos", {"activo": az.random() < 0.5})
            elif que == "categorias":
                ids = self.ids("SELECT id::text FROM categoria_menu WHERE restaurante_id = $1::uuid AND activa", self.rid)
                az.shuffle(ids)
                self.hace(d, "panel reordenar categorías", "POST", f"{self.base}/categorias/reordenar", {"ids": ids})
            elif que == "platillos":
                cat = az.choice(self.local["categorias"])
                ids = self.ids("SELECT id::text FROM platillo WHERE categoria_id = $1::uuid AND activo", cat)
                az.shuffle(ids)
                self.hace(d, "panel reordenar platillos", "POST", f"{self.base}/platillos/reordenar", {"ids": ids})
            elif que == "platillo":
                self.hace(d, "panel editar platillo", "PATCH", f"/platillos/{plat}", {"precio": f"{az.randint(30, 90)}.00", "categoria_id": az.choice(self.local["categorias"])})
            elif que == "categoria":
                self.hace(d, "panel editar categoría", "PATCH", f"/categorias/{az.choice(self.local['categorias'])}", {"nombre": f"Cat {az.randint(1, 9)}"})
            elif que == "foto":
                self.hace(d, "panel foto", "POST", f"/platillos/{plat}/foto", files={"archivo": ("f.jpg", FOTO.read_bytes(), "image/jpeg")})
            elif que == "sinfoto":
                self.hace(d, "panel quitar foto", "DELETE", f"/platillos/{plat}/foto")
            elif que == "importar" and az.random() < 0.3:
                iid = str(uuid4())
                ejecutar(self.url, "INSERT INTO importacion_menu (id, restaurante_id, solicitado_por, archivo_url, archivo_tipo, estado, resultado, finalizado_en) SELECT $1::uuid, $2::uuid, id, 'x', 'application/pdf', 'listo', $3::text::jsonb, now() FROM usuario LIMIT 1", iid, self.rid, json.dumps(RESULTADO))
                self.hace(d, "panel confirmar importación", "POST", f"{self.base}/importaciones/{iid}/confirmar", RESULTADO)
            elif que == "aparato":
                a = self.ids("SELECT id::text FROM aparato_personal WHERE restaurante_id = $1::uuid AND activo ORDER BY autorizado_en DESC", self.rid)
                self.hace(d, "panel renombrar aparato", "PATCH", f"{self.base}/aparatos/{az.choice(a)}", {"nombre": f"T{az.randint(1, 99)}"})


def main() -> None:
    url = base_nueva("c4c")
    predespliegue(url)
    arbol = Path(os.environ.get("CRUCE_MUTADO") or HOY)
    with api(arbol, url, workers=2, CRUCE_SIN_LIMITES="1") as servidor:
        c = Carga(servidor, url)
        hilos = [threading.Thread(target=c.comensal, args=(m, AZAR * 100 + 10 * i + j)) for i, m in enumerate(c.local["mesas"]) for j in range(3)]
        hilos += [threading.Thread(target=c.piso, args=(p, "", AZAR * 1000 + i)) for i, p in enumerate(c.pisos)]
        hilos += [threading.Thread(target=c.piso, args=(Dueno(servidor, "ana", ahora=True), f"{c.base}/pedidos", AZAR * 2000))]
        hilos += [threading.Thread(target=c.panel, args=(AZAR * 3000 + i,)) for i in range(4)]
        for h in hilos:
            h.daemon = True
            h.start()
        time.sleep(SEGUNDOS)
        c.alto.set()
        for h in hilos:
            h.join(40)
        time.sleep(1.5)
        registro = servidor.texto()
        total = sum(sum(v.values()) for v in c.notas.values())
        print(f"{total:,} peticiones en {SEGUNDOS:.0f} s; {len(c.notas)} operaciones distintas; hilos que no volvieron: {sum(h.is_alive() for h in hilos)}")
        print("abrazos mortales que contó PostgreSQL:", valor(url, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"))
        print("trazas:", registro.count("Traceback"), "· 40P01 en el registro:", registro.count("deadlock detected"), "·", servidor.registro)
        malas = {k: {x: n for x, n in v.items() if x[:1] in "5R" or not x[:1].isdigit()} for k, v in c.notas.items()}
        print("5xx o sin respuesta:", {k: v for k, v in malas.items() if v} or "ninguna")
        print("platillos cuyo reparto no suma 100 %:", valor(url, "SELECT count(*) FROM (SELECT i.id FROM item_orden i LEFT JOIN reparto_cargo r ON r.item_id = i.id WHERE i.estado = 'vigente' GROUP BY i.id HAVING coalesce(sum(r.parte_pb), 0) <> 10000) x"), "· mesas con dos sesiones vivas:", valor(url, "SELECT count(*) FROM (SELECT 1 FROM sesion_grupal WHERE estado NOT IN ('cerrada', 'cancelada') GROUP BY mesa_id HAVING count(*) > 1) x"), "· comandas con el número repetido:", valor(url, "SELECT count(*) FROM (SELECT 1 FROM comanda GROUP BY sesion_id, secuencia HAVING count(*) > 1) x"))
        print("\n| Operación | Respuestas | La más lenta |\n|---|---|---|")
        for k in sorted(c.notas):
            print(f"| {k} | {', '.join(f'{x} ×{n}' for x, n in c.notas[k].most_common(6))} | {c.lenta[k]:.2f} s |")


main()
