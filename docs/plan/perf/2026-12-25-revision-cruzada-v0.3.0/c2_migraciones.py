"""Cruce 2. Las migraciones 0005 a 0020 sobre una base con datos de v0.2.0.

    uv run python c2_migraciones.py tiempos      # cuánto tarda, y cuánto bloquea cada tabla
    uv run python c2_migraciones.py datos        # los datos de antes, ¿siguen igual?
    uv run python c2_migraciones.py trafico      # con la base grande y gente pidiendo
    uv run python c2_migraciones.py pendientes   # lo que pesan las rondas que v0.2.0 dejó sin atender, y qué dicen las métricas

La base la pone el servidor real de v0.2.0: dos restaurantes con todo lo que hace su aplicación
(`recorrido_v020`) y uno apagado. `llenar` añade historia por SQL con las formas que escribe v0.2.0:
mesas cerradas por el reloj, comandas que nadie atendió (v0.2.0 no tiene app del personal), y eventos.
"""

from __future__ import annotations

import asyncio
import importlib
import os
import subprocess
import sys
import threading
import time
from typing import Any

import c1_servidor_viejo
from comun import (
    ANTES, HOY, Comensal, Dueno, api, base_de_antes, base_nueva, ejecutar, entorno, entrar_al_piso, filas, predespliegue, valor,
)  # fmt: skip
from recorrido_v020 import recorrer

# (sesiones cerradas, eventos). Tamaños supuestos: nadie ha contado los de producción.
TAMANOS = {"como quedó": (0, 0), "chica": (500, 20_000), "mediana": (5_000, 200_000), "grande": (20_000, 1_000_000)}

LLENAR = """
SET session_replication_role = replica;
CREATE TEMP TABLE local AS
  SELECT m.id mesa_id, m.restaurante_id, row_number() OVER (ORDER BY m.id) - 1 n, count(*) OVER () total
  FROM mesa m JOIN restaurante r ON r.id = m.restaurante_id;
CREATE TEMP TABLE carta AS
  SELECT p.id, p.restaurante_id, p.precio, row_number() OVER (PARTITION BY p.restaurante_id ORDER BY p.id) - 1 n,
         count(*) OVER (PARTITION BY p.restaurante_id) total FROM platillo p;
CREATE TEMP TABLE s AS
  SELECT gen_random_uuid() id, l.mesa_id, l.restaurante_id, g, now() - interval '1 day' - g * interval '2 minutes' t
  FROM generate_series(1, {sesiones}) g JOIN local l ON l.n = g % l.total;
INSERT INTO sesion_grupal (id, mesa_id, restaurante_id, estado, inicio, fin, ultima_actividad_en)
  SELECT id, mesa_id, restaurante_id, 'cerrada', t, t + interval '4 hours', t + interval '1 hour' FROM s;
CREATE TEMP TABLE m AS
  SELECT gen_random_uuid() id, s.id sesion_id, s.restaurante_id, s.t, s.g, k FROM s, generate_series(1, 3) k;
INSERT INTO miembro_sesion (id, sesion_id, estado, alias, color_avatar, unido_en, retirado_en)
  SELECT id, sesion_id, CASE WHEN k = 3 AND g % 10 = 0 THEN 'retirado' ELSE 'activo' END, 'Comensal ' || k, '#4F1728', t,
         CASE WHEN k = 3 AND g % 10 = 0 THEN t END FROM m;
CREATE TEMP TABLE o AS
  SELECT gen_random_uuid() id, m.id miembro_id, m.sesion_id, m.restaurante_id, m.t, m.g, m.k,
         CASE WHEN g % 7 = 0 THEN 'armando' ELSE 'enviada' END estado FROM m WHERE NOT (k = 3 AND g % 10 = 0);
INSERT INTO orden_personal (id, sesion_id, miembro_id, estado, bloqueada, total, creada_en, confirmada_en)
  SELECT id, sesion_id, miembro_id, estado, estado <> 'armando', 100, t, CASE WHEN estado <> 'armando' THEN t END FROM o;
CREATE TEMP TABLE i AS
  SELECT gen_random_uuid() id, o.id orden_id, o.miembro_id, o.sesion_id, c.id platillo_id, c.precio, o.t
  FROM o, generate_series(1, 3) q JOIN LATERAL (SELECT 1) x ON true JOIN carta c ON true
  WHERE c.restaurante_id = o.restaurante_id AND c.n = (o.g + q) % c.total;
INSERT INTO item_orden (id, orden_id, platillo_id, cantidad, precio_unitario, subtotal, pedido_por_miembro_id)
  SELECT id, orden_id, platillo_id, 1, precio, precio, miembro_id FROM i;
INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id) SELECT id, sesion_id, miembro_id FROM i;
INSERT INTO comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, estado, total_estimado, num_comensales, creada_en)
  SELECT gen_random_uuid(), restaurante_id, mesa_id, id, 1, 'abierta', 300, 3, t FROM s WHERE g % 7 <> 0;
INSERT INTO comanda_orden (comanda_id, orden_id) SELECT c.id, o.id FROM comanda c JOIN o ON o.sesion_id = c.sesion_id WHERE o.estado = 'enviada';
INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, creada_en) SELECT restaurante_id, mesa_id, id, t FROM s WHERE g % 4 = 0;
INSERT INTO evento_analitica (restaurante_id, sesion_id, miembro_id, tipo, ip_hash, user_agent_fam, ocurrido_en)
  SELECT m.restaurante_id, m.sesion_id, m.id, (ARRAY['scan','menu_view','search','filter'])[1 + e.e % 4],
         md5(e.e::text) || md5(e.e::text), 'safari', m.t
  FROM generate_series(1, {eventos}) e JOIN (SELECT *, row_number() OVER () - 1 n FROM m) m ON m.n = e.e % (3 * {sesiones});
SET session_replication_role = origin;
"""


def sembrada() -> str:
    """Dos restaurantes con vida y uno apagado, puestos por el servidor de v0.2.0."""
    url = base_de_antes("c2")
    with api(ANTES, url, workers=2) as viejo:
        hilos = [threading.Thread(target=recorrer, args=(viejo, uid)) for uid in ("uno", "dos", "apagado")]
        for h in hilos:
            h.start()
        for h in hilos:
            h.join()
    ejecutar(url, "UPDATE restaurante SET activo = false WHERE nombre = 'Fonda apagado'")
    return url


def llenar(url: str, tamano: str) -> None:
    sesiones, eventos = TAMANOS[tamano]
    if sesiones:
        ejecutar(url, LLENAR.format(sesiones=sesiones, eventos=eventos))
        asyncio.run(_vacuum(url))


def con_datos(tamano: str) -> str:
    url = sembrada()
    llenar(url, tamano)
    return url


async def _vacuum(url: str) -> None:
    import asyncpg
    from comun import llana

    con = await asyncpg.connect(llana(url))
    await con.execute("VACUUM ANALYZE")
    await con.close()


# ── Revisión por revisión, en la misma transacción única de migrations/env.py ────────────────

FUERZA = ["AccessShareLock", "RowShareLock", "RowExclusiveLock", "ShareUpdateExclusiveLock", "ShareLock", "ShareRowExclusiveLock", "ExclusiveLock", "AccessExclusiveLock"]  # fmt: skip


def por_revision(url: str) -> dict[str, Any]:
    """Corre en un proceso aparte (`_revisiones`) porque `app.core.config` se lee al importar."""
    r = subprocess.run(
        [sys.executable, __file__, "_revisiones"], cwd=HOY, env=entorno(HOY, url), capture_output=True, text=True,
    )
    if r.returncode:
        raise SystemExit(r.stderr[-3000:])
    return eval(r.stdout)  # noqa: S307 (lo escribió este mismo guion)


async def _revisiones() -> dict[str, Any]:
    from alembic.config import Config
    from alembic.operations import Operations
    from alembic.runtime.migration import MigrationContext
    from alembic.script import ScriptDirectory
    from sqlalchemy import event, text
    from sqlalchemy.ext.asyncio import create_async_engine

    guion = ScriptDirectory.from_config(Config(str(HOY / "alembic.ini")))
    motor = create_async_engine(os.environ["DATABASE_URL"])
    salida: dict[str, Any] = {"revisiones": [], "tablas": {}}

    def correr(con: Any) -> None:
        contexto = MigrationContext.configure(con)
        ahora = contexto.get_current_revision()
        viejas = {f[0] for f in con.execute(text("SELECT oid FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace"))}
        con.execute(text("SELECT pg_advisory_xact_lock(7245001)"))
        con.execute(text("SET LOCAL lock_timeout = '10s'"))
        lentas: list[tuple[float, str]] = []

        @event.listens_for(con, "before_cursor_execute")
        def antes(c: Any, cur: Any, sql: str, p: Any, ctx: Any, varios: bool) -> None:
            c.info["t"] = time.monotonic()

        @event.listens_for(con, "after_cursor_execute")
        def despues(c: Any, cur: Any, sql: str, p: Any, ctx: Any, varios: bool) -> None:
            lentas.append((time.monotonic() - c.info["t"], " ".join(sql.split())[:90]))

        tomado: dict[str, list[Any]] = {}
        pasos = list(reversed([r for r in guion.iterate_revisions("head", ahora)]))
        with Operations.context(contexto):
            for paso in pasos:
                lentas.clear()
                t0 = time.monotonic()
                paso.module.upgrade()
                t1 = time.monotonic()
                peor = max(lentas)
                salida["revisiones"].append((paso.revision, t1 - t0, *peor))
                for oid, tabla, modo in con.execute(text(
                    "SELECT l.relation, c.relname, l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation "
                    "WHERE l.pid = pg_backend_pid() AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND l.granted"
                )).all():
                    if oid not in viejas or FUERZA.index(modo) < FUERZA.index("ShareLock"):
                        continue
                    antes_ = tomado.get(tabla)
                    if antes_ is None or FUERZA.index(modo) > FUERZA.index(antes_[0]):
                        # Desde el principio de su revisión: por arriba del tiempo real.
                        tomado[tabla] = [modo, paso.revision, t0, antes_[3] if antes_ else t0]
        con.commit()
        fin = time.monotonic()
        salida["tablas"] = {t: (modo, rev, fin - desde, fin - primero) for t, (modo, rev, desde, primero) in tomado.items()}

    async with motor.connect() as con:
        await con.run_sync(correr)
    await motor.dispose()
    return salida


def tiempos() -> None:
    raiz = sembrada()
    bases = {t: base_nueva("c2d", raiz) for t in TAMANOS}  # las copias, de una en una
    hilos = [threading.Thread(target=llenar, args=(bases[t], t)) for t in TAMANOS]
    for h in hilos:
        h.start()
    for h in hilos:
        h.join()
    # Desde aquí, de una en una: los tiempos no se reparten la máquina.
    print("| Base | Tamaño | Filas: sesiones, ítems, eventos | `predespliegue.py`, 3 veces | Dentro de la transacción |\n|---|---|---|---|---|")
    detalle = ""
    for t in TAMANOS:
        url = bases[t]
        peso = valor(url, "SELECT pg_size_pretty(pg_database_size(current_database()))")
        n = [valor(url, f"SELECT count(*) FROM {x}") for x in ("sesion_grupal", "item_orden", "evento_analitica")]
        veces = []
        for _ in range(3):
            copia = base_nueva("c2p", url)
            salida, segundos, registro = predespliegue(copia)
            if salida or valor(copia, "SELECT version_num FROM alembic_version") != "0020_pase_del_aparato":
                raise SystemExit(registro[-2000:])
            veces.append(segundos)
        datos = por_revision(base_nueva("c2r", url))
        total = sum(r[1] for r in datos["revisiones"])
        print(f"| {t} | {peso} | {n[0]:,}, {n[1]:,}, {n[2]:,} | {', '.join(f'{v:.1f}' for v in veces)} s | {total:.2f} s |")
        detalle += f"\n### {t}: por revisión\n\n" + "\n".join(
            f"- {rev}: {s:.3f} s; lo más lento {p:.3f} s: `{sql}`" for rev, s, p, sql in datos["revisiones"] if s > 0.05
        )
        detalle += "\n\nCandados que chocan con escribir, en tablas que ya existían, hasta el COMMIT:\n\n" + "\n".join(
            f"- {tabla}: {modo} desde {rev} ({s:.2f} s)" + (f"; con uno menor desde {p:.2f} s antes del COMMIT" if p > s + 0.01 else "")
            for tabla, (modo, rev, s, p) in sorted(datos["tablas"].items(), key=lambda x: -x[1][2])
        ) + "\n"
    print(detalle)


# ── ¿Cambió algún dato? ──────────────────────────────────────────────────────────────────────


def huellas(url: str, columnas: dict[str, list[str]]) -> dict[str, str]:
    d = {}
    for tabla, cols in columnas.items():
        fila = ", ".join(f'"{c}"' for c in cols)
        d[tabla] = valor(url, f"SELECT count(*) || ' ' || coalesce(md5(string_agg(h, '' ORDER BY h)), '') FROM (SELECT md5(ROW({fila})::text) h FROM {tabla}) x")
    return d


def datos() -> None:
    url = con_datos("chica")
    columnas: dict[str, list[str]] = {}
    for f in filas(url, "SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'alembic_version' ORDER BY 1, ordinal_position"):
        columnas.setdefault(f["t"], []).append(f["c"])
    antes = huellas(url, columnas)
    salida, _, registro = predespliegue(url)
    print("predespliegue.py:", salida, registro[-300:] if salida else "")
    despues = huellas(url, columnas)
    distintas = [t for t in columnas if antes[t] != despues[t]]
    print(f"{len(columnas)} tablas de v0.2.0 comparadas columna por columna; distintas: {distintas or 'ninguna'}")
    for t in distintas:
        for c in columnas[t]:
            q = f'SELECT count(*) FROM {t} WHERE "{c}" IS NOT NULL'
            print(f"   {t}.{c}: con valor después {valor(url, q)}")
    print("ultima_accion_en igual a ultima_actividad_en en todas:", valor(url, "SELECT bool_and(ultima_accion_en = ultima_actividad_en) FROM sesion_grupal"))
    print("ajuste_restaurante por restaurante:", [tuple(f) for f in filas(url, "SELECT r.nombre, r.activo, r.variante_entrada, (to_jsonb(a) - 'restaurante_id')::text FROM restaurante r LEFT JOIN ajuste_restaurante a ON a.restaurante_id = r.id ORDER BY 1")])
    print("permisos por restaurante:", [tuple(f) for f in filas(url, "SELECT r.nombre, count(p.permiso) FROM restaurante r LEFT JOIN permiso_rol p ON p.restaurante_id = r.id GROUP BY 1 ORDER BY 1")])
    limpia = base_nueva("c2z")
    predespliegue(limpia)
    print("esquema igual al de una base nueva:", esquema(url) == esquema(limpia))


def esquema(url: str) -> str:
    from comun import llana

    r = subprocess.run(["pg_dump", "--schema-only", "--no-owner", llana(url)], capture_output=True, text=True, check=True)
    return "\n".join(x for x in r.stdout.splitlines() if x and not x.startswith(("--", "\\")))


# ── Con gente ────────────────────────────────────────────────────────────────────────────────


def trafico() -> None:
    """La vuelta del cruce 1 sobre la base grande: quien pide espera lo que dura el bloqueo."""
    url = con_datos("grande")
    c1_servidor_viejo.base_de_antes = lambda _: url
    textos: list[str] = []
    c1_servidor_viejo.una_vuelta(1, textos)
    print("\n".join(textos))


def pendientes() -> None:
    """Qué baja un teléfono del personal con las rondas viejas sin atender, leyendo como `usePiso` (con `If-None-Match`):
    la primera vez, tras un cambio que no toca la lista y tras uno que sí. Y lo que dicen de esos días las métricas."""
    raiz = sembrada()
    print("| Rondas de v0.2.0 sin atender | Primera carga | Marcar algo agotado | Atender o servir una | G1 de esos días |\n|---|---|---|---|---|")
    detalle = "\n`GET /op/comandas` tras otros cambios del piso:\n"
    for por_local in (0, 100, 250, 1000):
        url = base_nueva("c2n", raiz)
        if por_local:
            ejecutar(url, LLENAR.format(sesiones=por_local * 3 * 7 // 6, eventos=1))
            asyncio.run(_vacuum(url))
        predespliegue(url)
        with api(HOY, url, workers=1) as nuevo:
            dueno = Dueno(nuevo, "uno")
            f = filas(url, "SELECT id::text, slug FROM restaurante WHERE nombre = 'Fonda uno'")[0]
            gente = [x["id"] for x in filas(url, "SELECT id::text FROM personal_restaurante WHERE restaurante_id = $1::uuid ORDER BY nombre", f["id"])]
            mesero = entrar_al_piso(dueno, {"id": f["id"], "slug": f["slug"], "personal": gente}, 1)
            plat = mesero.bien("GET", "/platillos")
            plat = (plat["platillos"] if isinstance(plat, dict) else plat)[0]["id"]
            etag = ""

            def leer() -> tuple[int, int, float]:
                """Primero las mesas y después las comandas, como la pantalla."""
                nonlocal etag
                mesero.bien("GET", "/mesas")
                t = time.monotonic()
                r = mesero.pedir("GET", "/comandas", cabeceras={"If-None-Match": etag} if etag else {})
                etag = r.headers["etag"]
                return r.status_code, len(r.content), (time.monotonic() - t) * 1000

            def di(lecturas: list[tuple[int, int, float]]) -> str:
                codigos = "/".join(sorted({str(x[0]) for x in lecturas}))
                medio = sorted(lecturas, key=lambda x: x[2])[len(lecturas) // 2]
                return f"{codigos}, {max(x[1] for x in lecturas) / 1024:,.0f} KB, {medio[2]:.0f} ms"

            primera = mesero.bien("GET", "/comandas")["comandas"]
            n = valor(url, "SELECT count(*) FROM comanda WHERE restaurante_id = $1::uuid", f["id"])
            desde = valor(url, "SELECT (min(creada_en) - interval '1 day')::date::text FROM comanda WHERE restaurante_id = $1::uuid", f["id"])
            m = dueno.bien("GET", f"/restaurantes/{f['id']}/resumen?desde={desde}&hasta={valor(url, 'SELECT now()::date::text')}")["metricas"]
            carga = leer()
            no_toca, si_toca = [], []
            for i in range(5):
                mesero.bien("POST", f"/platillos/{plat}/disponible", {"disponible": bool(i % 2)})
                no_toca.append(leer())
            for c in primera[:2]:
                for accion in ("atender", "servir"):
                    mesero.bien("POST", f"/comandas/{c['id']}/{accion}")
                    si_toca.append(leer())
            mesa = filas(url, "SELECT id::text, codigo_publico FROM mesa m WHERE restaurante_id = $1::uuid AND activa AND NOT EXISTS (SELECT 1 FROM sesion_grupal g WHERE g.mesa_id = m.id AND g.estado <> 'cerrada') ORDER BY numero LIMIT 1", f["id"])[0]
            ana, otros = Comensal(nuevo), []
            cifras = mesero.bien("POST", f"/mesas/{mesa['id']}/dar-entrada", {"sesion_id": None})["cifras"]
            leer()
            for que, hacer in (
                ("alguien se sienta", lambda: ana.bien("POST", "/sesion/entrar", {"codigo_mesa": mesa["codigo_publico"], "cifras": cifras})),
                ("agrega un platillo", lambda: ana.bien("POST", "/orden/items", {"platillo_id": filas(url, "SELECT id::text FROM platillo WHERE restaurante_id = $1::uuid AND activo AND disponible LIMIT 1", f["id"])[0]["id"]})),
                ("llama al mesero", lambda: ana.bien("POST", "/llamar-mesero")),
                ("sale su ronda", lambda: ana.bien("POST", "/orden/confirmar", cabeceras={"Idempotency-Key": "c2-pendientes-1"})),
            ):
                hacer()
                time.sleep(0.3)
                otros.append(f"{que}: {di([leer()])}")
            detalle += f"\n- Con {len(primera):,}: " + " · ".join(otros)
            print(f"| {len(primera):,} de {n:,} | {di([carga])} | {di(no_toca)} | {di(si_toca)} | {m['g1_comandas_sin_atender']} de {m['comandas']} |")
    print(detalle)


if __name__ == "__main__":
    if sys.argv[1:] == ["_revisiones"]:
        print(repr(asyncio.run(_revisiones())))
    else:
        {"tiempos": tiempos, "datos": datos, "trafico": trafico, "pendientes": pendientes}[sys.argv[1]]()
