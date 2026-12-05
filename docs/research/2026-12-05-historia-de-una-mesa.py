"""Historia de una mesa (5 de diciembre de 2026): todo lo que escribe en la base UNA mesa de tres comensales (Ana, Beto y Carla), de que
escanean el QR a «mesa limpia», paso por paso, con el esquema `0004_ciclo_de_la_mesa`. Salida: `2026-12-05-historia-de-una-mesa.json`, que lee
la página `docs/informes/2026-12-05-historia-de-una-mesa/` (ver `2026-12-05-historia-de-una-mesa.md`).

Uso (desde la raíz del repositorio; PostgreSQL local, `uv` y las dependencias del proyecto):
    uv run python docs/research/2026-12-05-historia-de-una-mesa.py [--conservar]

La contraseña de la base local sale del entorno: `PGPASSWORD` o, si no está, la de `DATABASE_URL_SYNC` que deja el hook de sesión. Nunca se
imprime ni se escribe.

Método (el de `2026-11-21-disco-por-registro.py`, ampliado):
  · crea una base NUEVA `carta_test_historia_<n>` en 127.0.0.1 (al terminar la borra con dropdb, salvo con --conservar; el guion se niega a tocar otra base), la migra con
    `alembic upgrade head` (hoy `0004_ciclo_de_la_mesa`), la siembra con `scripts/seed.py` y apaga el autovacuum de sus tablas para que
    las versiones viejas se queden donde las dejó cada UPDATE;
  · escribe la mesa con SQL, una transacción por cada acción de la app (como la hace o la hará el servicio), y mide cada fila con
    `pageinspect`: columnas (`pg_column_size`), cabecera y largo de la tupla (`heap_page_items`), relleno de alineación, entradas de
    índice (`bt_page_items`) y el puntero de línea;
  · cada UPDATE se mide aparte: la versión vieja que queda en la página hasta el vacuum (su tupla y su puntero de línea), si fue HOT
    (bit HEAP_HOT_UPDATED de la versión vieja) y, si no lo fue, las entradas de índice nuevas que apuntan a la versión nueva;
  · una segunda conexión hace `LISTEN carta_mesa, carta_restaurante` y cuenta los avisos (`NOTIFY` del disparador de T-3.0) que deja
    cada transacción al confirmar;
  · al final, tres experimentos en otras mesas del mismo restaurante: 500 líneas en una orden (decisión 1), una cancelación del personal
    (decisión 2) y una fila de referencia de `solicitud_entrada` y de `movimiento_cargo`.

Qué es medido y qué es supuesto: los bytes, los avisos y si un UPDATE fue HOT son medidos. Qué filas escribe cada paso es el código
vigente (T-2.1, T-2.3, T-3.1) o un SUPUESTO de cómo lo escribirán T-3.2, T-3.3, T-3.4 y T-3.8, que aún no existen: cada escritura lo dice
en `origen`. Cuántos toques hace cada comensal, las propinas y los platillos son el ejemplo, también supuestos.
"""

import asyncio
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import time
import uuid
from datetime import date
from pathlib import Path
from urllib.parse import unquote, urlparse

import asyncpg

RAIZ = Path(__file__).resolve().parents[2]
AQUI = Path(__file__).resolve().parent
VERSION = "2026-12-05-r1"
PREFIJO = "carta_test_historia_"
MAXALIGN = 8
PUNTERO_DE_LINEA = 4
HEAP_HOT_UPDATED = 0x4000
CANAL_CENTINELA = "historia_centinela"

_espec = importlib.util.spec_from_file_location(
    "entorno", AQUI / "2026-11-21-disco-por-registro-entorno.py"
)
entorno = importlib.util.module_from_spec(_espec)
_espec.loader.exec_module(entorno)
entorno.entorno_de_la_app(
    os.environ, ""
)  # aborta antes de crear nada si hay R2_* o CLOUDFLARE_* definidas


def contrasena():
    if os.environ.get("PGPASSWORD"):
        return os.environ["PGPASSWORD"]
    url = os.environ.get("DATABASE_URL_SYNC") or os.environ.get("DATABASE_URL")
    if not url:
        sys.exit("Defina PGPASSWORD (la contraseña de la base LOCAL) en el entorno.")
    return unquote(urlparse(url.replace("+asyncpg", "").replace("+psycopg", "")).password or "")


CLAVE = contrasena()


def alinear(x, a=MAXALIGN):
    return (x + a - 1) // a * a


async def conectar(base):
    if base != "postgres" and not base.startswith(PREFIJO):
        sys.exit(f"Base {base!r} rechazada: este guion sólo toca bases {PREFIJO}* locales")
    return await asyncpg.connect(
        host="127.0.0.1", port=5432, user="carta", password=CLAVE, database=base
    )


# ---------------------------------------------------------------------------------------------------- medición
async def indices_de(con, tabla):
    return await con.fetch(
        """select c.relname as nombre, i.indpred is not null as parcial
           from pg_index i join pg_class c on c.oid = i.indexrelid
           where i.indrelid = $1::regclass order by 1""",
        tabla,
    )


async def entrada_de_indice(con, indice, ctid):
    """Bytes de la entrada de `indice` que apunta a `ctid` (redondeada a 8 más 4 del puntero), o None si no hay."""
    bloques = await con.fetchval("select pg_relation_size($1::regclass) / 8192", indice)
    for b in range(1, bloques):
        fila = await con.fetchrow(
            f"select itemlen, tids from bt_page_items('{indice}', {b}) where ctid = '{ctid}'::tid or '{ctid}'::tid = any(tids)"
        )
        if fila:
            if fila["tids"] and len(fila["tids"]) > 1:
                return 6  # lista de TIDs deduplicada: cada TID extra cuesta 6 bytes
            return alinear(fila["itemlen"]) + PUNTERO_DE_LINEA
    return None


async def tupla(con, tabla, ctid):
    bloque, off = (int(x) for x in ctid.strip("()").split(","))
    return await con.fetchrow(
        f"select lp_len, t_hoff, t_infomask2 from heap_page_items(get_raw_page('{tabla}', {bloque})) where lp = {off}"
    )


async def medir_fila(con, tabla, ctid):
    """Mide la fila de `tabla` en `ctid`: columnas, cabecera, relleno, puntero e índices (como el guion del 21 de noviembre)."""
    cols = await con.fetch(
        """select a.attname, format_type(a.atttypid, a.atttypmod) as tipo, t.typalign::text as typalign, t.typlen
           from pg_attribute a join pg_type t on t.oid = a.atttypid
           where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum""",
        tabla,
    )
    sel = ", ".join(
        f'"{c["attname"]}"::text as "v{i}", coalesce(pg_column_size("{c["attname"]}"), -1) as "t{i}"'
        for i, c in enumerate(cols)
    )
    v = await con.fetchrow(f"select {sel} from {tabla} where ctid = '{ctid}'::tid")
    if v is None:
        sys.exit(f"{tabla}: no hay fila en {ctid}")
    t = await tupla(con, tabla, ctid)
    columnas, pos, rellenos = [], 0, 0
    for i, c in enumerate(cols):
        texto, tam = v[f"v{i}"], v[f"t{i}"]
        nulo = tam == -1
        relleno_antes = 0
        if not nulo:
            alin = {"c": 1, "s": 2, "i": 4, "d": 8}[c["typalign"]]
            if not (c["typlen"] == -1 and tam <= 127):
                relleno_antes = alinear(pos, alin) - pos
            pos += relleno_antes + tam
            rellenos += relleno_antes
        columnas.append(
            {
                "nombre": c["attname"],
                "tipo": c["tipo"],
                "valor": None if nulo else (texto if len(texto) <= 60 else texto[:57] + "..."),
                "bytes": 0 if nulo else tam,
            }
        )
    datos = t["lp_len"] - t["t_hoff"]
    suma = sum(c["bytes"] for c in columnas)
    if datos != suma + rellenos:
        sys.exit(
            f"{tabla}: la tupla mide {datos} bytes de datos y las columnas con su alineación suman {suma + rellenos}"
        )
    relleno = rellenos + alinear(t["lp_len"]) - t["lp_len"]
    indices = []
    for idx in await indices_de(con, tabla):
        b = await entrada_de_indice(con, idx["nombre"], ctid)
        if b is None:
            if not idx["parcial"]:
                sys.exit(f"{tabla}: no se encontró la entrada de {idx['nombre']} para {ctid}")
            continue  # índice parcial: la fila no entra
        indices.append({"nombre": idx["nombre"], "bytes": b})
    bytes_datos = t["t_hoff"] + suma + relleno + PUNTERO_DE_LINEA
    bytes_indices = sum(i["bytes"] for i in indices)
    return {
        "columnas": columnas,
        "cabecera_bytes": t["t_hoff"],
        "relleno_bytes": relleno,
        "bytes_datos": bytes_datos,
        "bytes_indices": bytes_indices,
        "bytes": bytes_datos + bytes_indices,
        "indices": indices,
    }


async def medir_update(con, tabla, viejo, nuevo):
    """Lo que deja un UPDATE hasta el vacuum: la versión vieja (tupla redondeada a 8 más su puntero de línea) y, si no fue HOT, una
    entrada nueva en cada índice que incluye a la versión nueva."""
    tv = await tupla(con, tabla, viejo)
    tn = await tupla(con, tabla, nuevo)
    hot = bool(tv["t_infomask2"] & HEAP_HOT_UPDATED)
    nuevos_idx = []
    if not hot:
        for idx in await indices_de(con, tabla):
            b = await entrada_de_indice(con, idx["nombre"], nuevo)
            if b is not None:
                nuevos_idx.append({"nombre": idx["nombre"], "bytes": b})
    vieja = alinear(tv["lp_len"]) + PUNTERO_DE_LINEA
    return {
        "hot": hot,
        "bytes_version_vieja": vieja,
        "bytes_version_nueva": alinear(tn["lp_len"]) + PUNTERO_DE_LINEA,
        "indices_nuevos": nuevos_idx,
        "bytes_indices_nuevos": sum(i["bytes"] for i in nuevos_idx),
        "bytes": vieja + sum(i["bytes"] for i in nuevos_idx),
    }


# ---------------------------------------------------------------------------------------------------- la historia
class Historia:
    def __init__(self, con, oyente):
        self.con = con
        self.oyente = oyente
        self.avisos = []
        self.pasos = []
        self.disparadores = {}  # tabla -> (eventos, columnas de UPDATE OF o None)
        self.sesion = (
            None  # sesión y restaurante de la mesa que se escribe: la carga esperada de los avisos
        )
        self.restaurante = None
        self._turno = 0
        self._centinela = {}

        def al_aviso(_c, _pid, canal, carga):
            self.avisos.append((canal, carga))

        def al_centinela(_c, _pid, _canal, carga):
            ev = self._centinela.get(carga)
            if ev is not None:
                ev.set()

        self._cb = al_aviso
        self._cb_centinela = al_centinela

    async def escuchar(self):
        await self.oyente.add_listener("carta_mesa", self._cb)
        await self.oyente.add_listener("carta_restaurante", self._cb)
        await self.oyente.add_listener(CANAL_CENTINELA, self._cb_centinela)
        # Los disparadores de avisos tal como están en el catálogo: tabla, eventos (INSERT, UPDATE, DELETE) y columnas de UPDATE OF.
        for r in await self.con.fetch(
            """select c.relname as tabla, t.tgtype,
                      (select array_agg(a.attname::text) from pg_attribute a where a.attrelid = t.tgrelid and a.attnum = any(t.tgattr)) as columnas
               from pg_trigger t join pg_class c on c.oid = t.tgrelid
               where t.tgname like 'tr_aviso_%' and not t.tgisinternal"""
        ):
            eventos = {
                e for bit, e in ((4, "INSERT"), (8, "DELETE"), (16, "UPDATE")) if r["tgtype"] & bit
            }
            self.disparadores[r["tabla"]] = (eventos, set(r["columnas"]) if r["columnas"] else None)

    def activa_aviso(self, tipo, tabla, sql):
        """¿Esta escritura activa el disparador de avisos de su tabla? Para un UPDATE, mira las columnas del SET contra UPDATE OF."""
        if tabla not in self.disparadores:
            return False
        eventos, columnas = self.disparadores[tabla]
        if tipo not in eventos:
            return False
        if tipo == "UPDATE" and columnas is not None:
            return bool(columnas_del_set(sql) & columnas)
        return True

    async def esperar_centinela(self, que="la operación anterior"):
        """Tras confirmar, un NOTIFY propio en otro canal: llega después de todos los avisos de las transacciones anteriores de
        esta conexión. Se espera a recibirlo en vez de dormir un tiempo fijo."""
        self._turno += 1
        token = str(self._turno)
        ev = self._centinela[token] = asyncio.Event()
        await self.con.execute(f"notify {CANAL_CENTINELA}, '{token}'")
        try:
            await asyncio.wait_for(ev.wait(), 10)
        except TimeoutError:
            sys.exit(f"No llegó el aviso centinela en 10 s después de «{que}»: la escucha de avisos no responde")
        del self._centinela[token]

    def comprobar_avisos(self, avisos, n_transacciones_que_avisan, que):
        """Cada transacción que activa un disparador manda exactamente un aviso por canal (pg_notify pliega los iguales), con el
        id de la sesión y del restaurante. Si el recuento difiere, el guion se detiene."""
        esperado = {
            ("carta_mesa", str(self.sesion)): n_transacciones_que_avisan,
            ("carta_restaurante", str(self.restaurante)): n_transacciones_que_avisan,
        }
        recibido = {}
        for a in avisos:
            recibido[a] = recibido.get(a, 0) + 1
        esperado = {k: v for k, v in esperado.items() if v}
        if recibido != esperado:
            sys.exit(f"Avisos de «{que}»: se esperaban {esperado} y llegaron {recibido}")

    def paso(self, id_, titulo, quien, que_pasa, fuera_del_disco, decision=None):
        p = {
            "id": id_,
            "titulo": titulo,
            "quien": quien,
            "que_pasa": que_pasa,
            "fuera_del_disco": fuera_del_disco,
            "decision": decision,
            "operaciones": [],
        }
        self.pasos.append(p)
        return p

    async def operacion(self, p, nombre, origen, escrituras):
        """Una transacción: `escrituras` es una lista de (tipo, tabla, categoría, etiqueta, sql, args); tipo INSERT o UPDATE.
        Los INSERT y UPDATE devuelven `ctid` (y los UPDATE, el `ctid` viejo lo lee antes la misma transacción)."""
        await (
            self.esperar_centinela()
        )  # vacía lo que aún venía en camino de escrituras anteriores, de esta conexión
        self.avisos.clear()
        resultado = []
        # Cada fila se mide en cuanto se escribe, dentro de la transacción: una fila que la misma transacción vuelve a cambiar
        # (la orden recién abierta cuyo total se recalcula) ya no es la versión visible al confirmar.
        avisa = any(
            self.activa_aviso(tipo, tabla, sql) for tipo, tabla, _c, _e, sql, _a, _d in escrituras
        )
        async with self.con.transaction():
            for tipo, tabla, cat, etiqueta, sql, args, donde in escrituras:
                if tipo == "INSERT":
                    for f in await self.con.fetch(sql + " returning ctid::text", *args):
                        m = await medir_fila(self.con, tabla, f["ctid"])
                        resultado.append(
                            {
                                "tipo": "INSERT",
                                "tabla": tabla,
                                "categoria": cat,
                                "fila": etiqueta,
                                **m,
                            }
                        )
                    continue
                viejos = {
                    r["id"]: r["ctid"]
                    for r in await self.con.fetch(
                        f"select id, ctid::text from {tabla} where {donde}",
                        *args[: donde.count("$")],
                    )
                }
                nuevos = await self.con.fetch(sql + " returning id, ctid::text", *args)
                if set(viejos) != {r["id"] for r in nuevos} or not nuevos:
                    sys.exit(f"UPDATE de {tabla} ({etiqueta}): no cambió lo que se esperaba")
                for r in nuevos:
                    m = await medir_update(self.con, tabla, viejos[r["id"]], r["ctid"])
                    resultado.append(
                        {"tipo": "UPDATE", "tabla": tabla, "categoria": cat, "fila": etiqueta, **m}
                    )
        await self.esperar_centinela(nombre)
        avisos = list(self.avisos)
        # C1: lo esperado y lo recibido se guardan en el JSON, aparte de la guarda: comprobar.mjs los vuelve a comparar.
        esperados = {"carta_mesa": 1, "carta_restaurante": 1} if avisa else {}
        self.comprobar_avisos(avisos, 1 if avisa else 0, nombre)
        por_canal = {}
        for canal, carga in avisos:
            por_canal.setdefault(canal, {"avisos": 0, "bytes_de_carga": 0})
            por_canal[canal]["avisos"] += 1
            por_canal[canal]["bytes_de_carga"] += len(carga.encode())
        op = {"nombre": nombre, "origen": origen, "escrituras": resultado, "avisos": por_canal, "avisos_esperados": esperados}
        p["operaciones"].append(op)
        return op


def retencion_de_03():
    """Lee la tabla de 03 §7: meses de sesiones y de analítica, horas de las claves de idempotencia y de las solicitudes."""
    texto = (RAIZ / "docs/plan/03_Datos_v1.md").read_text()
    sec = texto.split("## 7. Retención", 1)[1].split("## 8.", 1)[0]

    def celda(patron):
        m = re.search(patron, sec)
        if not m:
            sys.exit(f"03 §7 ya no dice {patron!r}: revisar el generador")
        return int(m.group(1))

    return {
        "meses_analitica": celda(r"\| `evento_analitica` \| (\d+) meses \|"),
        "meses_sesiones": celda(r"\| sesiones, órdenes, comandas \| (\d+) meses \|"),
        "horas_idempotencia": celda(r"\| `clave_idempotencia` \| (\d+) h \|"),
        "horas_solicitud": celda(r"\| `solicitud_entrada` \| (\d+) h después de vencer"),
    }


def archivar_en_04():
    """Las capacidades con la política vigente y archivando en R2, tal como las corrigió 04 §11 (fila «Maestra: tres lentes sobre la versión 12»)."""
    texto = (RAIZ / "docs/plan/04_Fases_y_Tareas.md").read_text()
    m = re.search(
        r"con la política vigente caben (\d+), archivando sólo la paga con la fila (\d+), y archivando las de todos los planes con la fila (\d+)",
        texto,
    )
    if not m:
        sys.exit(
            "04 §11 ya no tiene la corrección de la capacidad con archivo: revisar el generador"
        )
    return {
        "fuente": "04 §11, fila «Maestra: tres lentes sobre la versión 12» (20 de noviembre, modelo r15)",
        "politica_vigente": int(m.group(1)),
        "archivar_paga_con_fila": int(m.group(2)),
        "archivar_todos_con_fila": int(m.group(3)),
    }


RET = retencion_de_03()


# ---------------------------------------------------------------------------------------------------- lenguaje llano
# Lo que ve Calvin no lleva nombres internos: cada tabla, evento, marca, índice y columna tiene su nombre en español. Los nombres
# internos se quedan en el JSON (campos `tabla`, `tecnico`, `*_tecnico`) y la página sólo los muestra en un desplegable técnico.
TABLA_ES = {
    "sesion_grupal": (
        "Mesa",
        "La visita de la mesa: cuándo empezó, en qué estado va y cuándo terminó.",
    ),
    "miembro_sesion": (
        "Comensal",
        "Cada persona que entró a la mesa: su nombre visible, su color y su cuenta (cerrada, propina, pagada).",
    ),
    "orden_personal": ("Orden personal", "Lo que pide cada comensal: su estado y su total."),
    "item_orden": ("Línea de la orden", "Cada platillo pedido, con su precio congelado."),
    "reparto_cargo": (
        "Reparto del cargo",
        "A quién se le cobra cada línea (hoy siempre al 100 % a quien la pidió).",
    ),
    "comanda": (
        "Comanda",
        "El pedido de la mesa que recibe el personal: estado, total y quién lo atendió.",
    ),
    "comanda_orden": ("Enlace de la comanda", "Qué órdenes personales van en cada comanda."),
    "llamada_mesero": ("Llamada al mesero", "Cada vez que alguien pide que venga el mesero."),
    "marca_ciclo": (
        "Marca de tiempo",
        "La hora y el autor de cada paso del ciclo (primer escaneo, comanda, cuenta cerrada, pagada, limpia), sin datos personales.",
    ),
    "evento_analitica": (
        "Evento de analítica",
        "Un toque del comensal o una acción del servidor, para las métricas del restaurante.",
    ),
    "clave_idempotencia": (
        "Clave contra repeticiones",
        "La respuesta guardada de una acción, por si el teléfono la repite al fallar la red. Se borra a las 24 h.",
    ),
    "solicitud_entrada": (
        "Solicitud de entrada",
        "Alguien que pide entrar a una mesa con la entrada cerrada. Se borra al día de vencer.",
    ),
    "movimiento_cargo": (
        "Movimiento de cargo",
        "El registro de «pasar la cuenta» de un comensal a otro.",
    ),
}
EVENTO_ES = {
    "scan": "escaneo",
    "menu_view": "ver el menú",
    "dish_view": "ver un platillo",
    "search": "buscar",
    "filter": "filtrar",
    "item_add": "agregar",
    "order_confirm": "confirmar",
    "session_ready": "mesa lista",
    "staff_attend": "atender",
    "staff_serve": "servir",
    "waiter_call": "llamar al mesero",
}
MARCA_ES = {
    "primer_escaneo": "hora del primer escaneo",
    "comanda": "hora de la comanda",
    "cuenta_cerrada_comensal": "hora en que cerró su cuenta",
    "cuenta_cerrada_mesa": "hora de cuenta cerrada de la mesa",
    "pago_avisado": "hora del «ya pagué»",
    "pago_validado": "hora del pago validado",
    "mesa_pagada": "hora de mesa pagada",
    "mesa_limpia": "hora de mesa limpia",
    "item_cancelado": "hora de la línea cancelada",
}
INDICE_ES = {
    "pk_evento_analitica": "su llave",
    "idx_evento_mesa": "por mesa",
    "idx_evento_miembro": "por comensal",
    "idx_evento_platillo": "por platillo",
    "idx_evento_restaurante_fecha": "por restaurante y fecha",
    "idx_evento_sesion": "por visita",
    "idx_evento_tipo": "por tipo y fecha",
}
COLUMNA_ES = {
    "restaurante_id": "el restaurante",
    "mesa_id": "la mesa",
    "sesion_id": "la visita",
    "miembro_id": "el comensal",
    "ip_hash": "la huella de la red",
    "user_agent_fam": "el navegador",
}


def llano_op(op):
    """Nombre de la operación y etiquetas de sus escrituras con nombres en español; la tabla en español al lado de la interna."""
    for codigo, es in EVENTO_ES.items():
        op["nombre"] = op["nombre"].replace(f"`{codigo}`", f"«{es}»")
    for e in op["escrituras"]:
        e["tabla_es"] = TABLA_ES[e["tabla"]][0]
        if e["fila"].startswith("marca "):
            e["fila"] = MARCA_ES[e["fila"][len("marca ") :]]
        elif e["tabla"] == "evento_analitica":
            codigo, resto = e["fila"].split(" ", 1)
            e["fila"] = f"«{EVENTO_ES[codigo]}» {resto}"
    if re.search(r"`|\b[a-z]+_[a-z_]+\b", op["nombre"]):
        sys.exit(f"Operación con nombre interno a la vista: {op['nombre']}")


def capa_llana(salida, rp):
    for p in salida["pasos"]:
        for op in p["operaciones"]:
            llano_op(op)
    llano_op(salida["filas_de_referencia"])
    llano_op(salida["decisiones"]["cancelar_lo_confirmado"]["ejemplo_medido"]["cancelar"])
    salida["tablas"] = [
        {"tabla": t, "nombre": n, "que_guarda": q} for t, (n, q) in TABLA_ES.items()
    ]
    for c in salida["categorias"]:
        c["tablas_es"] = [TABLA_ES[t.split(" ")[0]][0] for t in c["tablas"]]
    a = salida["analitica"]
    a["tipos_es"] = {t: EVENTO_ES[t] for t in a["por_tipo"]}
    a["indices_es"] = [INDICE_ES[i] for i in a["indices"]]
    a["columnas_repetidas_es"] = [COLUMNA_ES[c] for c in a["columnas_repetidas"]]
    esc = rp["escalera"][0]
    salida["decisiones"]["historial_gratuito"]["capacidad"]["plan_de_hoy"] = (
        f"{esc['tamano'].split(' ')[0]}, con {esc['procesos']} procesos y {esc['disco_gb']} GB de disco"
    )


def columnas_del_set(sql):
    """Columnas que asigna un `update … set … where …` (sin lo que va entre paréntesis)."""
    cuerpo = sql.split(" set ", 1)[1].rsplit(" where ", 1)[0]
    while "(" in cuerpo:
        cuerpo = re.sub(r"\([^()]*\)", "", cuerpo)
    return {parte.split("=")[0].strip() for parte in cuerpo.split(",")}


def ins(tabla, cat, etiqueta, sql, *args):
    return ("INSERT", tabla, cat, etiqueta, sql, list(args), None)


def upd(tabla, cat, etiqueta, sql_set, donde, *args):
    """UPDATE tabla SET sql_set WHERE donde; los $n de `donde` van primero en `args`."""
    return (
        "UPDATE",
        tabla,
        cat,
        etiqueta,
        f"update {tabla} set {sql_set} where {donde}",
        list(args),
        donde,
    )


def VIGENTE(tarea, tecnico=None):
    """Escritura que ya hace el código vigente. `tarea` es lo que se ve; `tecnico`, la función que la hace (sólo en el detalle técnico)."""
    return {"tipo": "vigente", "tarea": tarea, "tecnico": tecnico}


def SUPUESTO(tarea, nota, tecnico=None):
    """Escritura de una tarea que aún no existe: `nota` en lenguaje llano; `tecnico`, la ruta o el detalle (sólo en el detalle técnico)."""
    return {"tipo": "supuesto", "tarea": tarea, "nota": nota, "tecnico": tecnico}


async def main():
    # ------------------------------------------------------------------------------------------------ base nueva
    pg = await conectar("postgres")
    n = 1
    while await pg.fetchval("select 1 from pg_database where datname = $1", f"{PREFIJO}{n}"):
        n += 1
    BASE = f"{PREFIJO}{n}"
    await pg.execute(f"create database {BASE}")
    BASE_CREADA.append(BASE)
    await pg.close()
    url = entorno.url_de_la_base(CLAVE, BASE)
    entorno_app = entorno.entorno_de_la_app(os.environ, url)
    for cmd in (
        ["uv", "run", "alembic", "upgrade", "head"],
        ["uv", "run", "python", "scripts/seed.py"],
    ):
        r = subprocess.run(cmd, cwd=RAIZ, env=entorno_app, capture_output=True, text=True)
        if r.returncode:
            sys.exit(
                f"{' '.join(cmd)} falló con código {r.returncode}"
            )  # sin la salida: el seed imprime el PIN de desarrollo
    con = await conectar(BASE)
    oyente = await conectar(BASE)
    await con.execute("create extension if not exists pageinspect")
    await con.execute("create extension if not exists pgstattuple")
    cabeza = await con.fetchval("select version_num from alembic_version")
    version_pg = await con.fetchval("show server_version")
    for (t,) in await con.fetch("select tablename from pg_tables where schemaname = 'public'"):
        await con.execute(f'alter table "{t}" set (autovacuum_enabled = false)')

    REST = await con.fetchval("select id from restaurante where slug = 'la-ceiba'")
    MESAS = [
        r["id"]
        for r in await con.fetch(
            "select id from mesa where restaurante_id = $1 and activa order by numero limit 3", REST
        )
    ]
    MESA = MESAS[0]
    MESERO = await con.fetchval(
        "select id from personal_restaurante where restaurante_id = $1 and activo and rol = 'mesero' order by nombre limit 1",
        REST,
    )
    PLATILLOS = await con.fetch(
        """select p.id, p.nombre, p.precio from platillo p join categoria_menu c on c.id = p.categoria_id
           where p.restaurante_id = $1 and p.activo and p.disponible and c.activa order by c.orden, p.orden limit 9""",
        REST,
    )
    TABLAS_DE_LA_MESA = [
        "sesion_grupal",
        "miembro_sesion",
        "orden_personal",
        "item_orden",
        "reparto_cargo",
        "comanda",
        "comanda_orden",
        "llamada_mesero",
        "marca_ciclo",
        "evento_analitica",
        "clave_idempotencia",
    ]

    async def muertas():
        return {
            t: dict(
                await con.fetchrow(
                    "select dead_tuple_count, dead_tuple_len, tuple_count from pgstattuple($1)", t
                )
            )
            for t in TABLAS_DE_LA_MESA
        }

    muertas_antes = await muertas()
    h = Historia(con, oyente)
    await h.escuchar()
    ids = {}
    NOMBRES = {"A": ("Ana", "#4F1728"), "B": ("Beto", "#B8860B"), "C": ("Carla", "#6B2D3E")}
    HUELLA = {
        "A": hashlib.sha256(b"ana").hexdigest(),
        "B": hashlib.sha256(b"beto").hexdigest(),
        "C": hashlib.sha256(b"carla").hexdigest(),
    }
    NAVEGADOR = {"A": "Safari", "B": "Chrome", "C": "Safari"}

    def evento(quien, tipo, platillo=None, etiqueta=None, miembro=True):
        return ins(
            "evento_analitica",
            "analitica",
            etiqueta or f"{tipo} de {NOMBRES[quien][0]}",
            """insert into evento_analitica (restaurante_id, mesa_id, sesion_id, miembro_id, platillo_id, tipo, ip_hash, user_agent_fam)
               values ($1, $2, $3, $4, $5, $6, $7, $8)""",
            REST,
            MESA,
            ids["sesion"],
            ids[f"miembro_{quien}"] if miembro else None,
            platillo,
            tipo,
            HUELLA[quien] if miembro else None,
            NAVEGADOR[quien] if miembro else None,
        )

    def evento_personal(tipo):
        return ins(
            "evento_analitica",
            "analitica",
            f"{tipo} (personal)",
            "insert into evento_analitica (restaurante_id, mesa_id, sesion_id, tipo) values ($1, $2, $3, $4)",
            REST,
            MESA,
            ids["sesion"],
            tipo,
        )

    def ultima_actividad(cat="mesa"):
        return upd(
            "sesion_grupal",
            cat,
            "última actividad de la mesa",
            "ultima_actividad_en = now()",
            "id = $1",
            ids["sesion"],
        )

    def marca(paso, autor, quien=None, comanda=None):
        return ins(
            "marca_ciclo",
            "cuenta",
            f"marca {paso}",
            """insert into marca_ciclo (restaurante_id, sesion_id, miembro_id, comanda_id, paso, autor, autor_personal_id)
               values ($1, $2, $3, $4, $5, $6, $7)""",
            REST,
            ids["sesion"],
            ids[f"miembro_{quien}"] if quien else None,
            comanda,
            paso,
            autor,
            MESERO if autor == "personal" else None,
        )

    FUERA_ENTRAR = (
        "Cada teléfono recibe su pase de invitado y abre su línea de avisos con el servidor. Cada vez que la base guarda algo de la mesa, "
        "manda un aviso que sólo dice «cambió la mesa tal» (sin datos del negocio). El servidor lo recibe, olvida lo que tenía guardado "
        "en memoria de esa mesa, la vuelve a leer una sola vez y avisa a cada teléfono, que pide sólo lo que cambió."
    )

    # ------------------------------------------------------------------------------------------------ p1: llegan y escanean
    p = h.paso(
        "p1",
        "Escanean y entran",
        "Ana, Beto y Carla",
        "Ana escanea el QR de la mesa: se abre la visita de la mesa y ella entra como primera comensal. Beto y Carla escanean el mismo QR y entran a la misma visita. Cada escaneo deja un evento de analítica «escaneo».",
        FUERA_ENTRAR,
    )
    ids["sesion"] = uuid.uuid4()
    h.sesion, h.restaurante = ids["sesion"], REST

    async def entra(quien, numero):
        alias, color = NOMBRES[quien]
        ids[f"miembro_{quien}"] = uuid.uuid4()
        esc = []
        if (
            numero == 1
        ):  # `entrar` crea la sesión (en un savepoint) y el miembro en la misma transacción
            esc.append(
                ins(
                    "sesion_grupal",
                    "mesa",
                    "la visita de la mesa",
                    "insert into sesion_grupal (id, mesa_id, restaurante_id) values ($1, $2, $3)",
                    ids["sesion"],
                    MESA,
                    REST,
                )
            )
        esc.append(
            ins(
                "miembro_sesion",
                "mesa",
                f"{alias}, comensal",
                "insert into miembro_sesion (id, sesion_id, rol, alias, color_avatar) values ($1, $2, $3, $4, $5)",
                ids[f"miembro_{quien}"],
                ids["sesion"],
                "host" if numero == 1 else "miembro",
                f"Comensal {numero}",
                color,
            )
        )
        if numero > 1:
            esc.append(ultima_actividad())
        await h.operacion(
            p,
            f"{alias} entra" + (": se abre la mesa" if numero == 1 else " a la mesa"),
            VIGENTE("T-2.1", "sesion.entrar"),
            esc,
        )
        if numero == 1:
            await h.operacion(
                p,
                "Se guarda la hora del primer escaneo",
                SUPUESTO(
                    "T-3.8 o T-3.10",
                    "AC-29.1 y AC-35.1 piden la hora del primer escaneo; aún no hay código que la escriba. Supuesto: se guarda en un paso propio justo después de abrir la mesa (si va en el mismo, son dos avisos menos).",
                ),
                [marca("primer_escaneo", "comensal", quien)],
            )
        await h.operacion(
            p,
            f"Evento `scan` de {alias}",
            VIGENTE("T-2.3", "analitica.registrar_scan, su propia transacción"),
            [evento(quien, "scan")],
        )

    await entra("A", 1)
    await entra("B", 2)
    await entra("C", 3)

    # ------------------------------------------------------------------------------------------------ p2: ponen su nombre
    p = h.paso(
        "p2",
        "Ponen su nombre",
        "Ana, Beto y Carla",
        "Cada quien cambia «Comensal N» por su nombre. Son dos cambios: el del comensal y el de la hora de última actividad de la mesa. No nace ninguna fila nueva, pero cada cambio deja la versión vieja de la fila guardada hasta la limpieza (vacuum).",
        "Cada cambio de nombre manda un aviso: los otros dos teléfonos ven el nombre nuevo.",
    )
    for quien in "ABC":
        alias = NOMBRES[quien][0]
        await h.operacion(
            p,
            f"{alias} pone su nombre",
            VIGENTE("T-2.1", "sesion.cambiar_alias"),
            [
                upd(
                    "miembro_sesion",
                    "mesa",
                    f"nombre de {alias}",
                    "alias = $2",
                    "id = $1",
                    ids[f"miembro_{quien}"],
                    alias,
                ),
                ultima_actividad(),
            ],
        )

    # ------------------------------------------------------------------------------------------------ p3: ven el menú
    p = h.paso(
        "p3",
        "Ven el menú, buscan y filtran",
        "Ana, Beto y Carla",
        "Los tres abren el menú; Ana busca, Beto filtra por alérgenos y cada quien abre dos platillos. El menú no escribe nada: es público y se sirve de la memoria. Lo único que llega al disco son los eventos de analítica, en un lote por teléfono.",
        "El menú sale de la memoria del servidor (se renueva cada 30 s), de la red de Cloudflare o de la copia guardada en el propio teléfono: no toca la base. Los filtros de alérgenos viven sólo en el teléfono (regla 10): el evento «filtrar» no dice cuáles. El teléfono junta sus eventos y los manda juntos cada 5 s. La analítica no manda avisos: no cambia lo que ve nadie.",
    )
    TOQUES = {
        "A": [("menu_view", None), ("search", None), ("dish_view", 0), ("dish_view", 1)],
        "B": [("menu_view", None), ("filter", None), ("dish_view", 3), ("dish_view", 4)],
        "C": [("menu_view", None), ("dish_view", 6), ("dish_view", 7)],
    }
    for quien in "ABC":
        await h.operacion(
            p,
            f"Lote de eventos del teléfono de {NOMBRES[quien][0]}",
            VIGENTE("T-2.3 y T-2.5", "analitica.registrar_lote"),
            [
                evento(quien, t, PLATILLOS[i]["id"] if i is not None else None)
                for t, i in TOQUES[quien]
            ],
        )

    # ------------------------------------------------------------------------------------------------ p4: arman su orden
    p = h.paso(
        "p4",
        "Arman su orden",
        "Ana, Beto y Carla",
        "Cada quien agrega tres platillos a su orden personal. Cada «agregar» se guarda de una sola vez: la línea con su precio leído de la base, su reparto al 100 %, el total de la orden recalculado y la última actividad de la mesa. La primera vez se abre la orden.",
        "Cada «agregar» manda un aviso a la mesa y al restaurante: los otros teléfonos ven «Ana está armando». El evento de analítica «agregar» lo escribirá el servidor, no el teléfono.",
        decision="tope_de_lineas",
    )
    PIDE = {"A": [0, 1, 2], "B": [3, 4, 5], "C": [6, 7, 8]}
    NOTAS = {6: "Sin cebolla"}
    for quien in "ABC":
        alias = NOMBRES[quien][0]
        ids[f"orden_{quien}"] = uuid.uuid4()
        for k, i in enumerate(PIDE[quien]):
            pl = PLATILLOS[i]
            item_id = uuid.uuid4()
            esc = []
            if k == 0:  # la primera línea abre la orden (`orden._orden_armando`)
                esc.append(
                    ins(
                        "orden_personal",
                        "pedido",
                        f"orden de {alias}",
                        "insert into orden_personal (id, sesion_id, miembro_id, estado, bloqueada, total) values ($1, $2, $3, 'armando', false, 0)",
                        ids[f"orden_{quien}"],
                        ids["sesion"],
                        ids[f"miembro_{quien}"],
                    )
                )
            esc += [
                ins(
                    "item_orden",
                    "pedido",
                    f"línea: {pl['nombre']}",
                    """insert into item_orden (id, orden_id, platillo_id, cantidad, notas, precio_unitario, subtotal, pedido_por_miembro_id, origen, estado)
                       select $1, $2, p.id, 1, $4, p.precio, p.precio, $5, 'comensal', 'vigente' from platillo p where p.id = $3""",
                    item_id,
                    ids[f"orden_{quien}"],
                    pl["id"],
                    NOTAS.get(i),
                    ids[f"miembro_{quien}"],
                ),
                ins(
                    "reparto_cargo",
                    "pedido",
                    f"reparto al 100 %: {pl['nombre']}",
                    "insert into reparto_cargo (item_id, sesion_id, miembro_id, parte_pb, posicion) values ($1, $2, $3, 10000, 1)",
                    item_id,
                    ids["sesion"],
                    ids[f"miembro_{quien}"],
                ),
                upd(
                    "orden_personal",
                    "pedido",
                    f"total de la orden de {alias}",
                    "total = (select coalesce(sum(subtotal), 0) from item_orden where orden_id = $1 and estado = 'vigente')",
                    "id = $1",
                    ids[f"orden_{quien}"],
                ),
                ultima_actividad("pedido"),
            ]
            await h.operacion(
                p,
                f"{alias} agrega {pl['nombre']}",
                VIGENTE("T-3.1 (la ruta es de T-3.2)", "orden.agregar"),
                esc,
            )
            await h.operacion(
                p,
                f"Evento `item_add` de {alias}",
                SUPUESTO(
                    "T-3.2",
                    "01 §7 lo lista como evento que escribe el servidor; hoy nadie lo escribe. Supuesto: se guarda aparte, como el de escaneo.",
                    "item_add",
                ),
                [evento(quien, "item_add", pl["id"])],
            )

    # ------------------------------------------------------------------------------------------------ p5: confirman
    def mi_orden_json(quien):
        return con.fetchval(
            """select json_build_object('id', o.id, 'estado', 'confirmada', 'subtotal', o.total::text,
                 'items', (select json_agg(json_build_object('id', i.id, 'platillo_id', i.platillo_id, 'nombre', p.nombre, 'cantidad', i.cantidad,
                   'notas', i.notas, 'precio_unitario', i.precio_unitario::text, 'subtotal', i.subtotal::text) order by p.nombre)
                   from item_orden i join platillo p on p.id = i.platillo_id where i.orden_id = o.id))::text
               from orden_personal o where o.id = $1""",
            ids[f"orden_{quien}"],
        )

    async def confirmar(p, quien, extra=None):
        alias = NOMBRES[quien][0]
        respuesta = await mi_orden_json(quien)
        esc = [
            upd(
                "orden_personal",
                "pedido",
                f"orden de {alias} confirmada",
                "estado = 'confirmada', bloqueada = true, confirmada_en = now()",
                "id = $1",
                ids[f"orden_{quien}"],
            ),
            ins(
                "clave_idempotencia",
                "transitorio",
                f"clave de «confirmar» de {alias}",
                "insert into clave_idempotencia (ambito, clave, estado_http, respuesta) values ($1, $2, 200, $3::jsonb)",
                f"orden_confirmar:{ids[f'miembro_{quien}']}",
                hashlib.sha256(f"clave-{alias}".encode()).hexdigest(),
                respuesta,
            ),
        ]
        nota = ""
        if extra is None:
            esc.append(ultima_actividad("pedido"))
        else:
            esc += extra
            nota = " Como es la última orden, en el mismo paso la mesa pasa a «lista para enviar», nace la comanda con su número y las órdenes pasan a «enviada» (supuesto); T-3.2 decidirá si la mesa vuelve a «abierta» para la siguiente ronda (sería otro cambio)."
        await h.operacion(
            p,
            f"{alias} confirma su orden" + (" y sale la comanda" if extra else ""),
            SUPUESTO(
                "T-3.2",
                "Confirmar cierra la orden con sus precios congelados y guarda la respuesta 24 h con una clave contra repeticiones: si el teléfono reintenta, recibe lo mismo sin confirmar dos veces."
                + nota,
                "POST /p/orden/confirmar con Idempotency-Key (hash SHA-256); la respuesta guardada sigue la forma de MiOrden",
            ),
            esc,
        )

    p = h.paso(
        "p5",
        "Confirman",
        "Ana y Beto",
        "Ana y Beto confirman su orden: queda bloqueada con sus precios congelados (INV-3). La respuesta se guarda con la clave de idempotencia por si el teléfono reintenta: dura 24 h y después se purga.",
        "La mesa ve «2 de 3 listos». Cada confirmación avisa a la mesa y al restaurante. Si la red corta y el teléfono reintenta con la misma clave, recibe la respuesta guardada sin confirmar dos veces.",
    )
    for quien in "AB":
        await confirmar(p, quien)
        await h.operacion(
            p,
            f"Evento `order_confirm` de {NOMBRES[quien][0]}",
            SUPUESTO("T-3.2", "Evento del servidor (01 §7); hoy nadie lo escribe."),
            [evento(quien, "order_confirm")],
        )

    # ------------------------------------------------------------------------------------------------ p6: sale la comanda
    p = h.paso(
        "p6",
        "Sale la comanda",
        "Carla",
        "Carla confirma la última orden. En el mismo paso la mesa pasa a «lista para enviar», nace la comanda con su número y su total estimado, se enlaza con las tres órdenes y queda la marca de tiempo «comanda».",
        "La comanda llega al teléfono del mesero por su línea de avisos, sin que su teléfono tenga que preguntar cada 5 s. Los tres teléfonos ven «comanda enviada».",
    )
    total = await con.fetchval(
        "select sum(total) from orden_personal where sesion_id = $1", ids["sesion"]
    )
    ids["comanda"] = uuid.uuid4()
    await confirmar(
        p,
        "C",
        extra=[
            upd(
                "sesion_grupal",
                "cocina",
                "la mesa pasa a «lista para enviar»",
                "estado = 'lista_para_enviar', ultima_actividad_en = now()",
                "id = $1",
                ids["sesion"],
            ),
            ins(
                "comanda",
                "cocina",
                "la comanda",
                "insert into comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, total_estimado, num_comensales) values ($1, $2, $3, $4, 1, $5, 3)",
                ids["comanda"],
                REST,
                MESA,
                ids["sesion"],
                total,
            ),
            *[
                ins(
                    "comanda_orden",
                    "cocina",
                    f"enlace con la orden de {NOMBRES[q][0]}",
                    "insert into comanda_orden (comanda_id, orden_id) values ($1, $2)",
                    ids["comanda"],
                    ids[f"orden_{q}"],
                )
                for q in "ABC"
            ],
            upd(
                "orden_personal",
                "pedido",
                "las tres órdenes pasan a «enviada»",
                "estado = 'enviada'",
                "sesion_id = $1",
                ids["sesion"],
            ),
            marca("comanda", "sistema", comanda=ids["comanda"]),
        ],
    )
    await h.operacion(
        p,
        "Eventos `order_confirm` y `session_ready`",
        SUPUESTO("T-3.2", "Eventos del servidor (01 §7); hoy nadie los escribe."),
        [evento("C", "order_confirm"), evento_personal("session_ready")],
    )

    # ------------------------------------------------------------------------------------------------ p7: atiende y sirve
    p = h.paso(
        "p7",
        "El mesero la atiende y la sirve",
        "El mesero",
        "El mesero toca «atender» (la cocina empieza) y, cuando sale el platillo, «servida». Son dos cambios de la misma comanda. Como cambian datos que están en índices (el estado, que decide si la comanda aparece en la lista de pendientes, y quién la atendió), no son cambios ligeros: cada uno deja además entradas de índice nuevas.",
        "Cada cambio avisa a la mesa y al restaurante: los comensales ven «en cocina» y luego «servida»; los demás meseros lo ven en su lista.",
        decision="cancelar_lo_confirmado",
    )
    await h.operacion(
        p,
        "El mesero atiende la comanda",
        SUPUESTO(
            "T-3.4",
            "El botón «atender» del mesero; hoy no existe.",
            "POST /op/comandas/{id}/atender",
        ),
        [
            upd(
                "comanda",
                "cocina",
                "comanda atendida",
                "estado = 'atendida', atendida_en = now(), atendida_por_personal_id = $2",
                "id = $1",
                ids["comanda"],
                MESERO,
            )
        ],
    )
    await h.operacion(
        p,
        "Evento `staff_attend`",
        SUPUESTO("T-3.4", "Evento del servidor (01 §7)."),
        [evento_personal("staff_attend")],
    )
    await h.operacion(
        p,
        "El mesero la sirve",
        SUPUESTO(
            "T-3.4",
            "El botón «servida» del mesero; hoy no existe.",
            "POST /op/comandas/{id}/servir",
        ),
        [
            upd(
                "comanda",
                "cocina",
                "comanda servida",
                "estado = 'servida', servida_en = now()",
                "id = $1",
                ids["comanda"],
            )
        ],
    )
    await h.operacion(
        p,
        "Evento `staff_serve`",
        SUPUESTO("T-3.4", "Evento del servidor (01 §7)."),
        [evento_personal("staff_serve")],
    )

    # ------------------------------------------------------------------------------------------------ p8: llaman al mesero
    p = h.paso(
        "p8",
        "Llaman al mesero",
        "Beto",
        "Beto pide que venga el mesero (otra salsa). Nace una llamada con su clave de idempotencia; cuando el mesero llega la marca atendida.",
        "La llamada suena en el teléfono del mesero por su línea, con el aviso del restaurante. Una segunda llamada antes de 60 s responde 429 (T-3.3) y no escribe nada.",
    )
    await h.operacion(
        p,
        "Beto llama al mesero",
        SUPUESTO(
            "T-3.3",
            "El botón «llamar al mesero», con clave contra repeticiones: la tabla existe desde la Fase 2, pero el botón aún no.",
            "POST /p/llamar-mesero con Idempotency-Key; supuesto: la respuesta guardada es LlamadaRespuesta",
        ),
        [
            ins(
                "llamada_mesero",
                "servicio",
                "llamada de Beto",
                "insert into llamada_mesero (restaurante_id, mesa_id, sesion_id, miembro_id) values ($1, $2, $3, $4)",
                REST,
                MESA,
                ids["sesion"],
                ids["miembro_B"],
            ),
            ins(
                "clave_idempotencia",
                "transitorio",
                "clave de «llamar» de Beto",
                "insert into clave_idempotencia (ambito, clave, estado_http, respuesta) values ($1, $2, 201, $3::jsonb)",
                f"llamar_mesero:{ids['miembro_B']}",
                hashlib.sha256(b"llamada-beto").hexdigest(),
                json.dumps(
                    {
                        "id": "00000000-0000-4000-8000-000000000000",
                        "creada_en": "2026-12-05T21:40:00.000000Z",
                    }
                ),
            ),
            ultima_actividad("servicio"),
        ],
    )
    await h.operacion(
        p,
        "Evento `waiter_call`",
        SUPUESTO("T-3.3", "Evento del servidor (01 §7)."),
        [evento("B", "waiter_call")],
    )
    ids["llamada"] = await con.fetchval(
        "select id from llamada_mesero where sesion_id = $1", ids["sesion"]
    )
    await h.operacion(
        p,
        "El mesero atiende la llamada",
        SUPUESTO(
            "T-3.4",
            "El mesero marca la llamada como atendida; hoy no existe.",
            "POST /op/llamadas/{id}/atender",
        ),
        [
            upd(
                "llamada_mesero",
                "servicio",
                "llamada atendida",
                "atendida_en = now(), atendida_por_personal_id = $2",
                "id = $1",
                ids["llamada"],
                MESERO,
            )
        ],
    )

    # ------------------------------------------------------------------------------------------------ p9: cierran su cuenta
    p = h.paso(
        "p9",
        "Cierran su cuenta con propina",
        "Ana, Beto y Carla",
        "Cada quien cierra su cuenta y declara su propina (en centavos, sin cobrarla: US-37). Su fila de comensal cambia a «cuenta cerrada» y queda una marca de tiempo sin datos personales. Cuando cierra la última, la mesa entera pasa a «cuenta cerrada».",
        "Cada cierre avisa: el mesero ve el desglose y el total a cobrar (consumo + propina declarada). Con la mesa en «cuenta cerrada» nadie nuevo entra (AC-29.5).",
        decision="rollback_v010",
    )
    PROPINA = {"A": 10, "B": 15, "C": 0}  # por ciento del consumo: supuesto del ejemplo
    for quien in "ABC":
        alias = NOMBRES[quien][0]
        consumo = await con.fetchval(
            "select total from orden_personal where id = $1", ids[f"orden_{quien}"]
        )
        centavos = int(round(float(consumo) * PROPINA[quien]))  # consumo en pesos × % = centavos
        esc = [
            upd(
                "miembro_sesion",
                "cuenta",
                f"cuenta de {alias} cerrada (propina {PROPINA[quien]} %)",
                "estado = 'cuenta_cerrada', cuenta_cerrada_en = now(), propina_centavos = $2",
                "id = $1",
                ids[f"miembro_{quien}"],
                centavos,
            ),
            marca("cuenta_cerrada_comensal", "comensal", quien),
        ]
        if quien == "C":
            esc += [
                upd(
                    "sesion_grupal",
                    "cuenta",
                    "la mesa pasa a «cuenta cerrada»",
                    "estado = 'cuenta_cerrada', cuenta_cerrada_en = now(), ultima_actividad_en = now()",
                    "id = $1",
                    ids["sesion"],
                ),
                marca("cuenta_cerrada_mesa", "sistema"),
            ]
        else:
            esc.append(ultima_actividad("cuenta"))
        await h.operacion(
            p,
            f"{alias} cierra su cuenta",
            SUPUESTO(
                "T-3.8",
                "El servicio del ciclo de la mesa, que aún no existe.",
                "app/services/ciclo.py, bajo FOR UPDATE de la sesión (INV-11)",
            ),
            esc,
        )

    # ------------------------------------------------------------------------------------------------ p10: ya pagué
    p = h.paso(
        "p10",
        "«Ya pagué»",
        "Ana, Beto y Carla",
        "Cada quien paga con el mesero (efectivo, tarjeta en su terminal o transferencia: fuera de la app) y toca «ya pagué». Es sólo un aviso: la cuenta no está pagada hasta que el mesero la valide.",
        "El aviso aparece en la lista «Por cobrar» del mesero, por su línea.",
    )
    for quien in "ABC":
        alias = NOMBRES[quien][0]
        await h.operacion(
            p,
            f"{alias} avisa «ya pagué»",
            SUPUESTO("T-3.8", "AC-29.7: el aviso es informativo."),
            [
                upd(
                    "miembro_sesion",
                    "cuenta",
                    f"aviso de pago de {alias}",
                    "aviso_pagado_en = now()",
                    "id = $1",
                    ids[f"miembro_{quien}"],
                ),
                marca("pago_avisado", "comensal", quien),
            ],
        )

    # ------------------------------------------------------------------------------------------------ p11 y p12: valida pagos, mesa pagada
    async def validar(p, quien, ultima=False):
        alias = NOMBRES[quien][0]
        esc = [
            upd(
                "miembro_sesion",
                "cuenta",
                f"pago de {alias} validado",
                "estado = 'pagada', pago_validado_en = now(), pago_validado_por_personal_id = $2",
                "id = $1",
                ids[f"miembro_{quien}"],
                MESERO,
            ),
            marca("pago_validado", "personal", quien),
        ]
        if ultima:
            esc += [
                upd(
                    "sesion_grupal",
                    "cuenta",
                    "la mesa pasa a «pagada»",
                    "estado = 'pagada', pagada_en = now(), ultima_actividad_en = now()",
                    "id = $1",
                    ids["sesion"],
                ),
                marca("mesa_pagada", "personal"),
            ]
        else:
            esc.append(ultima_actividad("cuenta"))
        await h.operacion(
            p,
            f"El mesero valida el pago de {alias}",
            SUPUESTO("T-3.8", "AC-29.8 y AC-37.7: la propina queda anotada a quien valida."),
            esc,
        )

    p = h.paso(
        "p11",
        "El mesero valida los pagos",
        "El mesero",
        "El mesero confirma que recibió el pago de Ana y el de Beto. La fila de cada comensal guarda quién validó y cuándo; la propina declarada queda anotada a ese mesero.",
        "Cada validación avisa; el teléfono de Ana dice «pagado».",
    )
    await validar(p, "A")
    await validar(p, "B")
    p = h.paso(
        "p12",
        "Mesa pagada",
        "El mesero",
        "Con la validación del pago de Carla ya no queda ninguna cuenta por cobrar: en el mismo paso la mesa pasa a «pagada» y queda su marca de tiempo. Desde aquí ya no se puede reabrir (AC-29.11).",
        "El mesero ve la mesa en «pagada», lista para levantarla.",
    )
    await validar(p, "C", ultima=True)

    # ------------------------------------------------------------------------------------------------ p13: mesa limpia
    p = h.paso(
        "p13",
        "Mesa limpia",
        "El mesero",
        "El mesero levanta la mesa y toca «mesa limpia»: la visita termina («cerrada», con hora y autor), los tres pases dejan de valer y la mesa queda libre para el siguiente grupo, que no verá nada de éste. Desde aquí todo lo escrito es historial: sólo se lee, hasta que lo purgue la retención.",
        f"La línea de avisos de cada teléfono recibe «fin» y se cierra. Las claves de idempotencia se purgan a las {RET['horas_idempotencia']} h. Las filas de la mesa se quedan {RET['meses_sesiones']} meses y los eventos {RET['meses_analitica']} (03 §7).",
        decision="historial_gratuito",
    )
    await h.operacion(
        p,
        "El mesero marca «mesa limpia»",
        SUPUESTO(
            "T-3.8",
            "«Limpia» es el «cerrada» de siempre (03 §2.4); sólo se puede sin comandas abiertas ni cuentas sin pagar (AC-29.10).",
        ),
        [
            upd(
                "sesion_grupal",
                "mesa",
                "la visita termina («mesa limpia»)",
                "estado = 'cerrada', fin = now(), cerrada_por_personal_id = $2",
                "id = $1",
                ids["sesion"],
                MESERO,
            ),
            marca("mesa_limpia", "personal"),
        ],
    )

    # ------------------------------------------------------------------------------------------------ comprobación con pgstattuple y vacuum
    muertas_despues = await muertas()
    updates_por_tabla = {}
    for paso_ in h.pasos:
        for op_ in paso_["operaciones"]:
            for e in op_["escrituras"]:
                if e["tipo"] == "UPDATE":
                    u = updates_por_tabla.setdefault(
                        e["tabla"], {"updates": 0, "bytes_tupla_vieja": 0}
                    )
                    u["updates"] += 1
                    u["bytes_tupla_vieja"] += e["bytes_version_vieja"] - PUNTERO_DE_LINEA
    comprobacion = []
    for t in TABLAS_DE_LA_MESA:
        comprobacion.append(
            {
                "tabla": t,
                "updates_medidos": updates_por_tabla.get(t, {}).get("updates", 0),
                "versiones_muertas_pgstattuple": muertas_despues[t]["dead_tuple_count"]
                - muertas_antes[t]["dead_tuple_count"],
                "bytes_tupla_vieja_medidos_redondeados_a_8": updates_por_tabla.get(t, {}).get(
                    "bytes_tupla_vieja", 0
                ),
                "bytes_muertos_pgstattuple_sin_redondeo": muertas_despues[t]["dead_tuple_len"]
                - muertas_antes[t]["dead_tuple_len"],
            }
        )
    for t in TABLAS_DE_LA_MESA:
        await con.execute(f"vacuum {t}")
    tras_vacuum = await muertas()
    comprobacion_updates = {
        "que": "Cada cambio deja una versión vieja de su fila. Otra herramienta de la base, que lee las páginas, cuenta las mismas en cada tabla (antes y después de la mesa, sin limpieza de por medio).",
        "que_tecnico": "pgstattuple, dead_tuple_count antes y después de la mesa; dead_tuple_len suma el largo sin redondear a 8.",
        "por_tabla": comprobacion,
        "cuadra": all(
            c["updates_medidos"] == c["versiones_muertas_pgstattuple"] for c in comprobacion
        ),
        "versiones_muertas_tras_vacuum": sum(v["dead_tuple_count"] for v in tras_vacuum.values()),
    }
    if not comprobacion_updates["cuadra"]:
        sys.exit(
            "Las versiones muertas de pgstattuple no cuadran con los UPDATE medidos: "
            + json.dumps(comprobacion, default=str)
        )

    # ------------------------------------------------------------------------------------------------ formas alternativas de la analítica
    eventos = await con.fetch(
        "select tipo, miembro_id, platillo_id from evento_analitica where sesion_id = $1 order by id",
        ids["sesion"],
    )
    await con.execute(
        """create table evento_dia (restaurante_id uuid not null, dia date not null, tipo smallint not null, platillo_id uuid not null, n integer not null,
           primary key (restaurante_id, dia, tipo, platillo_id))"""
    )
    await con.execute(
        """create table visita_comensal (restaurante_id uuid not null, dia date not null, miembro_id uuid not null,
           menu_n smallint not null, menu_seg smallint not null, platillo_n smallint not null, platillo_seg smallint not null,
           busqueda_n smallint not null, busqueda_seg smallint not null, primary key (restaurante_id, dia, miembro_id))"""
    )
    TIPOS = sorted({e["tipo"] for e in eventos})
    CODIGO = {t: i + 1 for i, t in enumerate(TIPOS)}
    CERO = "00000000-0000-0000-0000-000000000000"
    claves = {}
    for e in eventos:
        k = (CODIGO[e["tipo"]], str(e["platillo_id"] or CERO))
        claves[k] = claves.get(k, 0) + 1
    hoy = date.today()
    filas_dia = []
    for (tipo, platillo), cuenta in sorted(claves.items()):
        r = await con.fetchrow(
            "insert into evento_dia values ($1, $2, $3, $4::uuid, $5) returning ctid::text",
            REST,
            hoy,
            tipo,
            platillo,
            cuenta,
        )
        filas_dia.append(await medir_fila(con, "evento_dia", r["ctid"]))
    filas_visita = []
    for quien, valores in {
        "A": (1, 140, 2, 95, 1, 20),
        "B": (1, 160, 2, 80, 0, 0),
        "C": (1, 180, 2, 120, 0, 0),
    }.items():
        r = await con.fetchrow(
            "insert into visita_comensal values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ctid::text",
            REST,
            hoy,
            ids[f"miembro_{quien}"],
            *valores,
        )
        filas_visita.append(await medir_fila(con, "visita_comensal", r["ctid"]))

    # ------------------------------------------------------------------------------------------------ experimentos en otras mesas
    async def mesa_nueva(mesa):
        sid = await con.fetchval(
            "insert into sesion_grupal (mesa_id, restaurante_id) values ($1, $2) returning id",
            mesa,
            REST,
        )
        mid = await con.fetchval(
            "insert into miembro_sesion (sesion_id, rol, alias, color_avatar) values ($1, 'host', 'Prueba', '#4F1728') returning id",
            sid,
        )
        oid = await con.fetchval(
            "insert into orden_personal (sesion_id, miembro_id) values ($1, $2) returning id",
            sid,
            mid,
        )
        return sid, mid, oid

    async def tamano(tablas):
        return sum(
            [await con.fetchval("select pg_total_relation_size($1::regclass)", t) for t in tablas]
        )

    # (1) 500 líneas: cada una, una transacción como `orden.agregar`
    lineas_story = [
        e
        for p_ in h.pasos
        for op_ in p_["operaciones"]
        for e in op_["escrituras"]
        if e["tipo"] == "INSERT" and e["tabla"] in ("item_orden", "reparto_cargo")
    ]
    bytes_por_linea = round(sum(e["bytes"] for e in lineas_story) / (len(lineas_story) / 2))
    sid, mid, oid = await mesa_nueva(MESAS[1])
    TABLAS_500 = ["item_orden", "reparto_cargo", "orden_personal", "sesion_grupal"]
    for t in TABLAS_500:  # punto de partida igual en cada corrida: sin versiones muertas ni huecos pendientes de recuperar
        await con.execute(f"vacuum {t}")
    h.sesion = sid
    antes = {t: await tamano([t]) for t in TABLAS_500}
    await h.esperar_centinela()
    h.avisos.clear()
    t0 = time.monotonic()
    for _ in range(500):
        async with con.transaction():
            iid = await con.fetchval(
                """insert into item_orden (orden_id, platillo_id, cantidad, precio_unitario, subtotal, pedido_por_miembro_id)
                   select $1, p.id, 1, p.precio, p.precio, $3 from platillo p where p.id = $2 returning id""",
                oid,
                PLATILLOS[0]["id"],
                mid,
            )
            await con.execute(
                "insert into reparto_cargo (item_id, sesion_id, miembro_id) values ($1, $2, $3)",
                iid,
                sid,
                mid,
            )
            await con.execute(
                "update orden_personal set total = (select sum(subtotal) from item_orden where orden_id = $1 and estado = 'vigente') where id = $1",
                oid,
            )
            await con.execute(
                "update sesion_grupal set ultima_actividad_en = now() where id = $1", sid
            )
    segundos_sql = time.monotonic() - t0
    await h.esperar_centinela("las 500 líneas")
    avisos_500 = len(h.avisos)
    h.comprobar_avisos(
        list(h.avisos), 500, "500 líneas"
    )  # cada línea avisa una vez por canal (la línea y su reparto)
    despues = {t: await tamano([t]) for t in TABLAS_500}
    muertas_500 = {
        t: dict(await con.fetchrow("select dead_tuple_count, tuple_count from pgstattuple($1)", t))
        for t in TABLAS_500
    }
    experimento_500 = {
        "lineas": 500,
        "bytes_por_linea_medidos": bytes_por_linea,
        "bytes_500_lineas_medidos": 500 * bytes_por_linea,
        "crecimiento_bytes_por_tabla": {t: despues[t] - antes[t] for t in TABLAS_500},
        "crecimiento_bytes": sum(despues[t] - antes[t] for t in TABLAS_500),
        "avisos_notify": avisos_500,
        "segundos_solo_sql_local": round(segundos_sql, 2),
        "no_reproducibles": ["segundos_solo_sql_local", "versiones_muertas_al_terminar_pgstattuple"],
        "versiones_muertas_al_terminar_pgstattuple": {
            t: muertas_500[t]["dead_tuple_count"] for t in TABLAS_500
        },
        "nota": "bytes_por_linea_medidos: la línea y su reparto de esta mesa, fila por fila (promedio de las 9). crecimiento_bytes: lo que crecieron las tablas con sus índices (pg_total_relation_size, en páginas enteras de 8 KiB) al escribir 500 líneas, una transacción por línea como `orden.agregar` (línea, reparto, total y última actividad), después de un VACUUM de las cuatro tablas para que cada corrida parta igual. Crece menos que bytes_500_lineas_medidos porque las filas nuevas llenan primero los huecos libres de las páginas que ya había. segundos_solo_sql_local depende de la máquina y versiones_muertas_al_terminar_pgstattuple de cuándo poda la base las páginas (16 y 51 en una corrida, 10 y 12 en otra, aun con el VACUUM previo): ninguno de los dos es reproducible y la página no los muestra. Sólo SQL local, sin HTTP ni límite de tasa: no es la cifra de 5.6 s de la revisión de T-3.1, que pasó por la API. La orden y la sesión reciben 500 UPDATE cada una pero no crecen: PostgreSQL poda las versiones muertas de una página llena al volver a usarla (poda HOT), así que de las 500 quedan las que cuenta pgstattuple al terminar.",
    }

    # (2) el personal cancela una línea confirmada (comanda abierta)
    sid, mid, oid = await mesa_nueva(MESAS[2])
    items = []
    for pl in PLATILLOS[:2]:
        iid = await con.fetchval(
            """insert into item_orden (orden_id, platillo_id, precio_unitario, subtotal, pedido_por_miembro_id)
               select $1, p.id, p.precio, p.precio, $3 from platillo p where p.id = $2 returning id""",
            oid,
            pl["id"],
            mid,
        )
        await con.execute(
            "insert into reparto_cargo (item_id, sesion_id, miembro_id) values ($1, $2, $3)",
            iid,
            sid,
            mid,
        )
        items.append(iid)
    await con.execute(
        "update orden_personal set estado = 'confirmada', bloqueada = true, confirmada_en = now(), total = (select sum(subtotal) from item_orden where orden_id = $1) where id = $1",
        oid,
    )
    cid = await con.fetchval(
        "insert into comanda (restaurante_id, mesa_id, sesion_id, total_estimado) values ($1, $2, $3, 0) returning id",
        REST,
        MESAS[2],
        sid,
    )
    await con.execute("insert into comanda_orden values ($1, $2)", cid, oid)
    sesion_guardada = ids["sesion"]
    ids["sesion"] = sid
    h.sesion = sid
    p_cancel = {"id": "x_cancelar", "operaciones": []}
    op_cancel = await h.operacion(
        p_cancel,
        "El mesero cancela una línea confirmada cuya comanda la cocina no empezó",
        SUPUESTO(
            "T-3.11",
            "La línea no desaparece: queda «cancelada por el personal» con quién y cuándo. Supuesto: en el mismo paso se recalcula el total de la orden y queda la marca de tiempo «línea cancelada».",
            "app/services/correcciones.py; INV-3 ajustada en 0004",
        ),
        [
            upd(
                "item_orden",
                "pedido",
                "línea cancelada por el personal",
                "estado = 'cancelado_personal', cancelado_en = now(), cancelado_por_personal_id = $2",
                "id = $1",
                items[0],
                MESERO,
            ),
            upd(
                "orden_personal",
                "pedido",
                "total de la orden sin la línea",
                "total = (select coalesce(sum(subtotal), 0) from item_orden where orden_id = $1 and estado = 'vigente')",
                "id = $1",
                oid,
            ),
            ins(
                "marca_ciclo",
                "cuenta",
                "marca item_cancelado",
                "insert into marca_ciclo (restaurante_id, sesion_id, miembro_id, paso, autor, autor_personal_id) values ($1, $2, $3, 'item_cancelado', 'personal', $4)",
                REST,
                sid,
                mid,
                MESERO,
            ),
        ],
    )
    # Y lo que la base rechaza hoy: cancelar en una orden que se arma
    rechazo = None
    mid_b = await con.fetchval(
        "insert into miembro_sesion (sesion_id, alias) values ($1, 'Prueba 2') returning id", sid
    )
    oid2 = await con.fetchval(
        "insert into orden_personal (sesion_id, miembro_id) values ($1, $2) returning id",
        sid,
        mid_b,
    )
    iid2 = await con.fetchval(
        "insert into item_orden (orden_id, platillo_id, precio_unitario, subtotal, pedido_por_miembro_id) select $1, p.id, p.precio, p.precio, $3 from platillo p where p.id = $2 returning id",
        oid2,
        PLATILLOS[0]["id"],
        mid_b,
    )
    try:
        async with con.transaction():
            await con.execute(
                "update item_orden set estado = 'cancelado_personal', cancelado_en = now(), cancelado_por_personal_id = $2 where id = $1",
                iid2,
                MESERO,
            )
    except asyncpg.PostgresError as e:
        rechazo = {"sqlstate": e.sqlstate, "mensaje": str(e).split("\n")[0][:200]}

    # (3) filas de referencia que esta mesa no escribe
    mid_c = await con.fetchval(
        "insert into miembro_sesion (sesion_id, alias) values ($1, 'Prueba 3') returning id", sid
    )
    p_ref = {"id": "x_referencia", "operaciones": []}
    op_ref = await h.operacion(
        p_ref,
        "Filas de referencia (no ocurren en la mesa de Ana, Beto y Carla)",
        SUPUESTO(
            "T-3.10 y T-3.11",
            "Una solicitud de entrada con la entrada cerrada (alias de 5 letras, vence a los 10 min) y un movimiento «pasar la cuenta» de un comensal a otro.",
        ),
        [
            ins(
                "solicitud_entrada",
                "transitorio",
                "solicitud de entrada (entrada cerrada)",
                "insert into solicitud_entrada (restaurante_id, mesa_id, sesion_id, alias, motivo, vence_en) values ($1, $2, $3, 'Diego', 'entrada_cerrada', now() + interval '10 minutes')",
                REST,
                MESAS[2],
                sid,
            ),
            ins(
                "movimiento_cargo",
                "cuenta",
                "movimiento «pasar la cuenta»",
                "insert into movimiento_cargo (sesion_id, tipo, de_miembro_id, a_miembro_id, propuesto_por_personal_id) values ($1, 'pasar_cuenta', $2, $3, $4)",
                sid,
                mid_b,
                mid_c,
                MESERO,
            ),
        ],
    )
    ids["sesion"] = sesion_guardada
    h.sesion = sesion_guardada

    # ------------------------------------------------------------------------------------------------ armado del JSON
    pasos = h.pasos
    CATS = ["mesa", "pedido", "cocina", "servicio", "cuenta", "analitica", "transitorio"]
    acumulado = {c: {"insert": 0, "update": 0, "filas": 0, "updates": 0} for c in CATS}
    for p in pasos:
        tot = {c: {"insert": 0, "update": 0, "filas": 0, "updates": 0} for c in CATS}
        avisos = {}
        for op in p["operaciones"]:
            op["bytes_insert"] = sum(e["bytes"] for e in op["escrituras"] if e["tipo"] == "INSERT")
            op["bytes_update"] = sum(e["bytes"] for e in op["escrituras"] if e["tipo"] == "UPDATE")
            for e in op["escrituras"]:
                t = tot[e["categoria"]]
                if e["tipo"] == "INSERT":
                    t["insert"] += e["bytes"]
                    t["filas"] += 1
                else:
                    t["update"] += e["bytes"]
                    t["updates"] += 1
            for canal, d in op["avisos"].items():
                avisos[canal] = avisos.get(canal, 0) + d["avisos"]
        for c in CATS:
            for k in acumulado[c]:
                acumulado[c][k] += tot[c][k]
        p["totales_por_categoria"] = tot
        p["acumulado_por_categoria"] = json.loads(json.dumps(acumulado))
        p["avisos_por_canal"] = avisos
        p["bytes_insert"] = sum(tot[c]["insert"] for c in CATS)
        p["bytes_update"] = sum(tot[c]["update"] for c in CATS)
        p["acumulado_bytes_insert"] = sum(acumulado[c]["insert"] for c in CATS)
        p["acumulado_bytes_update"] = sum(acumulado[c]["update"] for c in CATS)
        p["acumulado_avisos"] = (
            pasos[pasos.index(p) - 1]["acumulado_avisos"] if pasos.index(p) else 0
        ) + sum(avisos.values())

    ops_todas = [op for p in pasos for op in p["operaciones"]] + [op_cancel, op_ref]
    recibidos = sum(sum(d["avisos"] for d in op["avisos"].values()) for op in ops_todas)
    esperados_t = sum(sum(op["avisos_esperados"].values()) for op in ops_todas)
    comprobacion_avisos = {
        "que": "En cada operación, los avisos recibidos por canal son exactamente los que deben salir según los disparadores de la base (uno por canal si alguna escritura activa uno, ninguno si no).",
        "operaciones": len(ops_todas),
        "avisos_esperados": esperados_t,
        "avisos_recibidos": recibidos,
        "cuadra": all({c: d["avisos"] for c, d in op["avisos"].items()} == op["avisos_esperados"] for op in ops_todas)
        and avisos_500 == 2 * 500,
        "experimento_500": {"esperados": 2 * 500, "recibidos": avisos_500},
    }
    todas = [e for p in pasos for op in p["operaciones"] for e in op["escrituras"]]
    ins_ = [e for e in todas if e["tipo"] == "INSERT"]
    upd_ = [e for e in todas if e["tipo"] == "UPDATE"]
    eventos_filas = [e for e in ins_ if e["tabla"] == "evento_analitica"]
    bytes_insert = sum(e["bytes"] for e in ins_)
    bytes_analitica = sum(e["bytes"] for e in eventos_filas)
    delta_vivas = sum(e["bytes_version_nueva"] - e["bytes_version_vieja"] for e in upd_)
    bytes_insert_sin_transitorios = sum(e["bytes"] for e in ins_ if e["categoria"] != "transitorio")
    resumen = {
        "filas_insertadas": len(ins_),
        "bytes_insert": bytes_insert,
        "updates": len(upd_),
        "updates_hot": sum(1 for e in upd_ if e["hot"]),
        "bytes_update": sum(e["bytes"] for e in upd_),
        "bytes_update_indices_nuevos": sum(e["bytes_indices_nuevos"] for e in upd_),
        "avisos_notify": sum(sum(p["avisos_por_canal"].values()) for p in pasos),
        "transacciones": sum(len(p["operaciones"]) for p in pasos),
        "bytes_transitorios": sum(e["bytes"] for e in ins_ if e["categoria"] == "transitorio"),
        "bytes_que_se_quedan": bytes_insert_sin_transitorios,
        "bytes_analitica": bytes_analitica,
        "parte_analitica_de_lo_que_se_queda": bytes_analitica / bytes_insert_sin_transitorios,
        "por_categoria": acumulado,
        "parte_de_lo_que_se_queda_por_categoria": {
            c: acumulado[c]["insert"] / bytes_insert_sin_transitorios
            for c in CATS
            if c != "transitorio"
        },
        "bytes_mesa_sin_analitica": bytes_insert_sin_transitorios - bytes_analitica,
        # Lo que queda vivo al final: cada fila con su última versión. Un UPDATE cambia el largo de la tupla viva de nueva − vieja
        # (los cambios de una misma fila se encadenan); sus entradas de índice vivas siguen siendo una por índice.
        "bytes_cambio_por_updates_en_las_filas_vivas": delta_vivas,
        "bytes_vivos_al_final": bytes_insert_sin_transitorios + delta_vivas,
        "parte_analitica_de_lo_vivo": bytes_analitica
        / (bytes_insert_sin_transitorios + delta_vivas),
    }
    ev = {
        "eventos": len(eventos_filas),
        "por_tipo": {},
        "bytes": bytes_analitica,
        "bytes_por_evento": bytes_analitica / len(eventos_filas),
        "tupla_por_evento": sum(e["bytes_datos"] for e in eventos_filas) / len(eventos_filas),
        "indices_por_evento": sum(e["bytes_indices"] for e in eventos_filas) / len(eventos_filas),
        "entradas_de_indice_por_evento": sorted({len(e["indices"]) for e in eventos_filas}),
        "indices": [i["nombre"] for i in eventos_filas[0]["indices"]],
        "columnas_repetidas": [
            "restaurante_id",
            "mesa_id",
            "sesion_id",
            "miembro_id",
            "ip_hash",
            "user_agent_fam",
        ],
        "ejemplo": eventos_filas[0],
    }
    for e in eventos_filas:
        tipo = next(c["valor"] for c in e["columnas"] if c["nombre"] == "tipo")
        ev["por_tipo"][tipo] = ev["por_tipo"].get(tipo, 0) + 1
    repetidos = 0
    for e in eventos_filas:
        repetidos += sum(
            c["bytes"] for c in e["columnas"] if c["nombre"] in ev["columnas_repetidas"]
        )
    ev["bytes_de_columnas_repetidas"] = repetidos
    alternativas = {
        "contar_por_dia": {
            "nombre": "Contar por día",
            "estado": "propuesta (la tabla evento_dia no existe en el modelo; se creó en la base de medición)",
            "filas": len(filas_dia),
            "bytes": sum(f["bytes"] for f in filas_dia),
            "actualizaciones_en_un_dia_con_trafico": len(eventos_filas) - len(filas_dia),
            "nota": "Una fila por (restaurante, día, tipo, platillo) con un contador; la mesa es la primera del día, así que cada contador es una fila nueva. En un día con tráfico los contadores ya existen y cada evento es un UPDATE (deja una versión vieja hasta el vacuum) en vez de una fila nueva.",
            "pierde": "Quién hizo qué y en qué orden: sólo quedan conteos por día, tipo y platillo.",
        },
        "fila_por_visita": {
            "nombre": "Fila por visita de comensal",
            "estado": "propuesta (la tabla visita_comensal no existe en el modelo; se creó en la base de medición)",
            "filas": len(filas_visita),
            "bytes": sum(f["bytes"] for f in filas_visita),
            "nota": "El teléfono arma una sola fila al terminar: cuántas veces y cuántos segundos en el menú, en un platillo y en la búsqueda. Sin filtros por comensal (regla 10) ni platillo visto. Los eventos de la orden, la comanda y el personal ya están en sus propias tablas (comanda, marcas de tiempo).",
            "pierde": "Qué platillo se vio y el orden de los toques; si el teléfono se cierra antes, la visita no queda.",
        },
    }
    for a in alternativas.values():
        a["frente_a_hoy"] = a["bytes"] / bytes_analitica - 1
        a["mesa_entera_frente_a_hoy"] = (
            bytes_insert_sin_transitorios - bytes_analitica + a["bytes"]
        ) / bytes_insert_sin_transitorios - 1

    # ------------------------------------------------------------------------------------------------ capacidad y retención (de los informes)
    rp = json.loads((AQUI / "2026-11-14-recursos-y-palancas.json").read_text())
    pc = json.loads((AQUI / "2026-11-21-plan-chef.json").read_text())
    nov = json.loads((AQUI / "2026-11-21-disco-por-registro.json").read_text())
    # La retención y las cifras de archivar se leen de los documentos, no se escriben aquí.
    cap4 = archivar_en_04()
    if cap4["politica_vigente"] != rp["kpi_restaurantes_que_caben"]["sin_palancas"]["recomendado"]:
        sys.exit("La capacidad con la política vigente de 04 §11 y la del modelo r16 no coinciden")
    agregada = rp["kpi_restaurantes_que_caben"]["con_agregada_por_dia"]
    treinta = pc["despues_plan_chef_21_nov"]["capacidad"]["propuesta_30_dias"]["con_avisos"]
    if (
        "30 días" not in agregada["nombre"]
    ):  # el KPI «con agregada por día» parte del gratuito a 30 días (palancas de recursos.mjs)
        sys.exit(
            "El KPI con la analítica por día ya no dice que parte del gratuito a 30 días: revisar el rótulo"
        )
    capacidad = {
        "fuente": "docs/research/2026-11-14-recursos-y-palancas.json (modelo 2026-11-21-r16) y 2026-11-21-plan-chef.json",
        "version_del_modelo": rp.get("version") or pc.get("version"),
        "plan_que_se_paga_hoy": rp["escalera"][0]["tamano"],
        "politica_vigente": rp["kpi_restaurantes_que_caben"]["sin_palancas"]["recomendado"],
        "propuesta_30_dias": treinta,
        "sin_purga_12_meses": pc["despues_plan_chef_21_nov"]["capacidad"]["sin_purga_12_meses"],
        "con_30_dias_y_analitica_por_dia": agregada["recomendado"],
        "por_meses_de_historial": [
            {
                "etiqueta": d["etiqueta"],
                "mb_por_restaurante": d["mb_por_restaurante"],
                "restaurantes": d["restaurantes_por_disco"],
            }
            for d in rp["disco_por_historial"]
        ],
        "archivar_con_la_politica_vigente": cap4,
        "archivar": [
            {
                "id": x["id"],
                "nombre": x["nombre"],
                "riesgo": x["riesgo"],
                "regla_que_toca": x["regla_que_toca"],
                "medido": x["medido"],
            }
            for x in rp["palancas_catalogo"]
            if x["id"]
            in (
                "archivar_sesiones_de_paga",
                "archivar_sesiones_de_todos_los_planes",
                "historial_gratuito_30_dias",
            )
        ],
        "nota": "La capacidad usa el promedio a escala (una copia de 180,000 eventos, donde la base junta las entradas de índice repetidas), no la suma de esta mesa suelta; la conciliación está en la medición del 21 de noviembre.",
    }
    noviembre = {
        "fuente": "docs/research/2026-11-21-disco-por-registro.json",
        "mesa_sin_analitica": nov["bytes_de_la_mesa_sin_analitica"],
        "analitica": nov["formas"][0]["bytes_analitica"],
        "eventos": len(nov["formas"][0]["tablas"][0]["filas"]),
        "informe_por_mesa": nov["diferencia_con_el_informe"]["informe_bytes"],
    }
    m, a, hh = RET["meses_sesiones"], RET["meses_analitica"], RET["horas_idempotencia"]
    retencion = {
        "fuente": "03 §7 (leído por el generador)",
        **RET,
        "categorias": {
            "mesa": f"{m} meses (sesiones), después purga",
            "pedido": f"{m} meses (órdenes), después purga",
            "cocina": f"{m} meses (comandas), después purga",
            "servicio": f"{m} meses (cae con la sesión), después purga",
            "cuenta": f"{m} meses (cae con la sesión), después purga",
            "analitica": f"{a} meses, con agregación diaria, después purga",
            "transitorio": f"{hh} h (claves de idempotencia; solicitudes {RET['horas_solicitud']} h después de vencer)",
        },
        "hoy_nada_purga": True,
    }
    decisiones = {
        "tope_de_lineas": {
            "titulo": "Tope de líneas por orden personal",
            "paso": "p4",
            "fuente": "04 §11, fila «Maestra (integración de T-3.1)» del 30 de noviembre; brief de T-3.2, nota (5)",
            "contexto": "Hoy una orden personal no tiene tope de líneas: la revisión de T-3.1 metió 500 líneas a $0 en 5.6 s, frenadas sólo por el límite de 120 peticiones por minuto. Cada línea escribe su fila, su reparto, el total de la orden y la última actividad de la mesa, y avisa a la mesa.",
            "ejemplo_medido": experimento_500,
            "opciones": [
                "Sin tope: lo frena sólo el límite de peticiones (120 por minuto por comensal).",
                "Un tope fijo por orden personal, con un mensaje claro al pasarlo.",
                "Un tope en los ajustes de cada restaurante, que Calvin cambia sin migración.",
            ],
            "recomendacion": None,
            "sin_recomendacion": "Sin cifra recomendada: la cifra es de Calvin (04 §11 y nota (5) del brief de T-3.2). El ejemplo medido muestra lo que cuesta hoy no tener tope; las líneas por orden de una noche real están en «datos por conseguir».",
        },
        "cancelar_lo_confirmado": {
            "titulo": "El personal sólo cancela lo confirmado",
            "paso": "p7",
            "fuente": "04 §11, fila «T-3.0 (ronda 3 de revisión del PR 49)» y pendiente (2) de la fila «Pendientes al cierre de la sesión maestra de la ola 3·1» del 30 de noviembre; Spec 001, AC-31.5",
            "contexto": "Desde la ronda 3 de T-3.0 la base sólo deja cancelar una línea de una orden confirmada cuya comanda la cocina no empezó; en una orden que se arma la línea se quita (la quita el comensal). Falta que Calvin lo confirme; lo implementa T-3.11.",
            "ejemplo_medido": {"cancelar": op_cancel, "rechazo_en_una_orden_que_se_arma": rechazo},
            "nota_del_ejemplo": "Este experimento es un supuesto de T-3.11, que aún no existe: cambia la línea y el total de la orden y deja la marca de tiempo «línea cancelada». Antes de que el personal cancele o mueva cargos, la revisión de T-3.1 pide una migración (que la base impida borrar una línea cancelada y repartir un cargo más allá del 100 %) o la justificación de por qué no.",
            "opciones": [
                "Confirmar: el personal cancela sólo lo confirmado con la cocina sin empezar; en una orden que se arma, la quita el comensal.",
                "Propuesta de esta investigación, no está en ningún documento: dejar que el personal también quite líneas de una orden que se arma (sin rastro de quién; hoy la base lo impide y pediría otra migración).",
            ],
            "recomendacion": "Confirmar: es lo que ya hace la base desde la ronda 3 de T-3.0 y lo que pide AC-31.5 (lo cancelado no desaparece: queda «cancelado por el personal» con quién y cuándo).",
        },
        "rollback_v010": {
            "titulo": "¿Se mantiene el rollback a v0.1.0?",
            "paso": "p9",
            "fuente": "04 §11, fila «Maestra (integración de T-3.0)» del 24 de noviembre; brief de T-3.8, nota (c)",
            "contexto": "El esquema 0004 es compatible con v0.1.0, pero las filas con «cuenta cerrada», «pagada» o «retirado» no: con la base en 0004 y una de esas filas, el escaneo de v0.1.0 responde «mesa cerrada» (410) tras 5 intentos fallidos de abrir la mesa y el cierre por inactividad no la libera; con 3 comensales retirados de 12, «mesa llena».",
            "estados_que_v010_no_conoce": sorted(
                {
                    f"{TABLA_ES[e['tabla']][0]}: {e['fila']}"
                    for p in pasos
                    for op in p["operaciones"]
                    for e in op["escrituras"]
                    if e["tipo"] == "UPDATE"
                    and (
                        "cuenta cerrada" in e["fila"]
                        or "pagad" in e["fila"]
                        or "validado" in e["fila"]
                        or "cerrada (propina" in e["fila"]
                    )
                }
            ),
            "opciones": [
                "Mantenerlo con un paso previo documentado y probado antes de volver atrás: las mesas en «cuenta cerrada» o «pagada» vuelven a «abierta» y los comensales a «activo», como si se bajara la migración 0004 sólo para los estados. Lo escribiría T-3.8 en la guía de despliegue (deploy/README.md §4).",
                "Declarar que desde la versión con T-3.8 el rollback sólo va a esa versión o a una posterior.",
            ],
            "recomendacion": "La que dio la coordinación del plan el 24 de noviembre: mantenerlo con el paso previo documentado y probado.",
        },
        "historial_gratuito": {
            "titulo": "Historial del plan gratuito",
            "paso": "p13",
            "fuente": "04 §11, filas del 20 al 23 de noviembre (ronda 12, «Maestra: tres lentes sobre la versión 12», plan Chef y pendientes al cierre de los planos); 03 §7",
            "contexto": f"Con la política vigente (03 §7), que es el caso base, todo lo que escribió esta mesa se queda {m} meses en línea y su analítica {a}, en todos los planes. Hoy nada purga. El disco es lo primero que se llena: con lo que se paga hoy caben {capacidad['politica_vigente']} restaurantes registrados.",
            "capacidad": capacidad,
            "opciones": [
                f"Mantener 03 §7 ({m} meses de sesiones y {a} de analítica en todos los planes): caben {cap4['politica_vigente']}.",
                f"Recortar el historial del gratuito a 30 días, con archivo descargable de lo anterior: caben {treinta}.",
                f"Archivar en R2 las sesiones cerradas de más de 3 meses (no es borrar: lo viejo se vuelve a leer de R2), con la analítica como fila por comensal: sólo las de paga, caben {cap4['archivar_paga_con_fila']}; las de todos los planes, {cap4['archivar_todos_con_fila']} (cifras del modelo r15 en 04 §11; r16 no las recalculó).",
            ],
            "recomendacion": None,
            "sin_recomendacion": "Sin recomendación. La que dio la coordinación del plan el 20 de noviembre (archivar más la fila por comensal) se apoyaba en una cuenta que la fila «Maestra: tres lentes sobre la versión 12» corrigió como falsa. Cualquier opción distinta de mantener 03 §7 cambia ese documento y pide ADR (reglas 8 y 9).",
        },
    }
    salida = {
        "version": VERSION,
        "fecha": date.today().isoformat(),
        "generador": "docs/research/2026-12-05-historia-de-una-mesa.py",
        "base_de_medicion": BASE,
        "esquema": cabeza,
        "postgresql": version_pg,
        "ejemplo": {
            "restaurante": "La Ceiba (datos de desarrollo de scripts/seed.py)",
            "comensales": [NOMBRES[q][0] for q in "ABC"],
            "platillos": [{"nombre": x["nombre"], "precio": str(x["precio"])} for x in PLATILLOS],
            "propinas_por_ciento": {NOMBRES[q][0]: PROPINA[q] for q in "ABC"},
            "toques": {NOMBRES[q][0]: [t for t, _ in TOQUES[q]] for q in "ABC"},
            "nota": "Los nombres, los toques en el menú, los platillos elegidos y las propinas son el ejemplo (supuestos); los bytes y los avisos se miden.",
        },
        "metodo": [
            "Se crea una base nueva con el esquema de hoy y los datos de prueba de La Ceiba, y la mesa se escribe acción por acción, como lo hace (o lo hará) la app.",
            "Cada fila nueva se mide byte por byte: su encabezado, cada uno de sus datos, el relleno que pone la base para alinearlos y una entrada en cada índice que la incluye.",
            "Cada cambio se mide aparte: cuánto ocupa la versión vieja que se queda guardada hasta la limpieza y, si no fue un cambio ligero, cuánto ocupan sus entradas de índice nuevas. Al final se cuentan las versiones viejas con otra herramienta de la base y deben ser exactamente tantas como cambios.",
            "Una segunda conexión escucha los avisos. Después de cada paso se espera una señal propia que llega detrás de todos los avisos de ese paso, y el número de avisos se compara con el que debía salir según los disparadores de la base.",
        ],
        "metodo_tecnico": [
            "Base nueva migrada con alembic (esquema 0004_ciclo_de_la_mesa) y sembrada con scripts/seed.py; autovacuum apagado en sus tablas.",
            "Cada acción de la app es una transacción. Cada fila insertada se mide con pageinspect: cabecera (t_hoff), columnas (pg_column_size), relleno de alineación, 4 bytes del puntero de línea y una entrada en cada índice que la incluye (bt_page_items, redondeada a 8 más 4 de su puntero).",
            "Cada UPDATE se mide aparte: deja la versión vieja de la fila en la página hasta el vacuum (su tupla redondeada a 8 más su puntero de línea). Si el UPDATE no es HOT (cambia una columna con índice o no cabe en la página), además deja una entrada nueva en cada índice. HOT se lee del bit HEAP_HOT_UPDATED de la versión vieja.",
            "Una segunda conexión escucha carta_mesa y carta_restaurante y cuenta los NOTIFY que deja cada transacción al confirmar. PostgreSQL junta en uno los avisos iguales (mismo canal y misma carga) de una transacción.",
            "Los id nuevos se generan en el guion (uuid4) para que cada acción quepa en una sola transacción, como en el servicio; el tamaño de un uuid no depende de quién lo genera.",
        ],
        "categorias": [
            {
                "id": "mesa",
                "nombre": "Mesa e identidad",
                "tablas": ["sesion_grupal", "miembro_sesion"],
            },
            {
                "id": "pedido",
                "nombre": "Pedido",
                "tablas": ["orden_personal", "item_orden", "reparto_cargo"],
            },
            {"id": "cocina", "nombre": "Cocina", "tablas": ["comanda", "comanda_orden"]},
            {"id": "servicio", "nombre": "Servicio", "tablas": ["llamada_mesero"]},
            {
                "id": "cuenta",
                "nombre": "Cuenta y cobro",
                "tablas": [
                    "miembro_sesion (columnas de cuenta)",
                    "marca_ciclo",
                    "movimiento_cargo",
                ],
            },
            {"id": "analitica", "nombre": "Analítica", "tablas": ["evento_analitica"]},
            {
                "id": "transitorio",
                "nombre": "Transitorios (se purgan)",
                "tablas": ["clave_idempotencia", "solicitud_entrada"],
            },
        ],
        "pasos": pasos,
        "resumen": resumen,
        "analitica": ev,
        "alternativas_de_analitica": alternativas,
        "filas_de_referencia": op_ref,
        "retencion": retencion,
        "decisiones": decisiones,
        "noviembre": noviembre,
        "comprobacion_updates": comprobacion_updates,
        "comprobacion_avisos": comprobacion_avisos,
        "fuera_del_disco_no_medido": [
            "Cuánta memoria del servidor ocupa lo que guarda de cada mesa: no se midió. Se guarda 60 s mientras los avisos funcionan.",
            "Cuántos mensajes recibe cada teléfono por aviso: depende de cuántos teléfonos y procesos del servidor haya; la regla (ADR-018) es una lectura por mesa y por proceso en cada aviso, y un mensaje a cada teléfono si su versión cambió.",
            "Cuánto ocupa a escala: en una mesa suelta cada entrada de índice se paga entera; con miles de mesas la base junta las iguales. La capacidad usa el promedio de una copia de 180,000 eventos.",
        ],
        "datos_por_conseguir": [
            {
                "dato": f"Filas y bytes de cada operación supuesta ({sum(1 for p_ in pasos for o in p_['operaciones'] if o['origen']['tipo'] == 'supuesto')} en esta mesa), cuando exista su tarea (T-3.2, T-3.3, T-3.4, T-3.8, T-3.10, T-3.11)",
                "como": "Medir otra vez la mesa con el servicio real en lugar de las escrituras hechas a mano de este generador, y comparar paso por paso.",
            },
            {
                "dato": "Toques reales por comensal (menú, búsqueda, filtros, platillos vistos)",
                "como": "Contar los eventos de analítica por visita en el piloto.",
            },
            {
                "dato": "Líneas por orden personal en una noche real (para el tope de la decisión 1)",
                "como": "Contar las líneas de cada orden en el piloto y ver el 1 % más largo.",
            },
            {
                "dato": "Cuántas versiones viejas deja una noche y cuánto tarda la limpieza automática en recuperarlas",
                "como": "Mirar en staging, después de una noche del piloto, las versiones viejas por tabla y la hora de la última limpieza.",
            },
            {
                "dato": "Cuánta memoria del servidor ocupa una mesa",
                "como": "Medir en staging lo que guarda el servidor de una mesa llena (12 comensales).",
            },
            {
                "dato": "Cuántos restaurantes caben si se archiva en R2, con la retención de hoy",
                "como": f"Recalcular el modelo de escenarios con esa opción; la versión anterior del modelo dio {cap4['archivar_paga_con_fila']} y {cap4['archivar_todos_con_fila']} (04 §11) y la actual no lo recalculó.",
            },
        ],
    }
    capa_llana(salida, rp)
    destino = Path(os.environ.get("CARTA_SALIDA", AQUI)) / "2026-12-05-historia-de-una-mesa.json"
    destino.write_text(json.dumps(salida, ensure_ascii=False, indent=1, default=str) + "\n")
    await con.close()
    await oyente.close()
    print(
        json.dumps(
            {
                "base": BASE,
                "esquema": cabeza,
                **{k: v for k, v in resumen.items() if k != "por_categoria"},
            },
            default=str,
        )
    )


BASE_CREADA = []


def borrar_base():
    """La base de medición es desechable: se borra al terminar (también si el guion se detiene), con `dropdb --force`, sólo
    si su nombre empieza con el prefijo. Con --conservar se queda para inspeccionarla."""
    for base in BASE_CREADA:
        if base.startswith(PREFIJO):
            subprocess.run(
                [
                    "dropdb",
                    "--if-exists",
                    "--force",
                    "-h",
                    "127.0.0.1",
                    "-p",
                    "5432",
                    "-U",
                    "carta",
                    base,
                ],
                env={**entorno.entorno_psql(os.environ), "PGPASSWORD": CLAVE},
                check=False,
            )


try:
    asyncio.run(main())
finally:
    if "--conservar" not in sys.argv:
        borrar_base()
