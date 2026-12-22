"""Cuánto cuestan las consultas de `app/services/metricas.py` con volumen (T-4.6). Escribe
`2026-12-22-metricas-del-restaurante.md`: ninguna cifra a mano.

    createdb carta_carga_metricas          # el nombre tiene que llevar `carga`
    export ENTORNO=desarrollo DATABASE_URL=postgresql+asyncpg://…/carta_carga_metricas
    uv run alembic upgrade head
    uv run python scripts/sembrar_carga.py --restaurantes 11 --mesas 40 --personal 1 --platillos 100 \\
        --salida <fuera del repositorio>/manifiesto.json
    uv run python docs/plan/perf/2026-12-22-metricas-del-restaurante.py --sembrar --medir

`--sembrar` añade el historial por SQL (sólo en una base sin mesas usadas); `--medir` mide y escribe el
informe. Los restaurantes, las mesas y los platillos los crean los servicios reales; el historial son
filas sintéticas con las mismas columnas que escribe la aplicación.
"""

import argparse
import asyncio
import re
import sys
import time
from datetime import timedelta
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(RAIZ))

from sqlalchemy import event, func, select, text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.db.models import Comanda, Restaurante, SesionGrupal  # noqa: E402
from app.services import metricas as m  # noqa: E402

INFORME = Path(__file__).with_suffix(".md")
GRANDE, CHICO = "carga-001", "carga-002"
DIAS = 730  # 24 meses: lo que se guarda (ADR-020)
MESAS_CHICO = 6  # las del plan Chef; el grande usa sus 40
TURNOS, PERSONAS, RONDAS, PIEZAS = 3, 3, 2, 3  # por mesa y día, por mesa, por mesa, por comanda [supuesto]
VUELTAS = 7

HISTORIAL = f"""
SET session_replication_role = replica;
CREATE TEMP TABLE mesas AS SELECT * FROM (
  SELECT m.id, m.restaurante_id, r.slug,
         row_number() OVER (PARTITION BY m.restaurante_id ORDER BY m.numero) AS k
  FROM mesa m JOIN restaurante r ON r.id = m.restaurante_id) t
  WHERE slug = '{GRANDE}' OR k <= {MESAS_CHICO};
CREATE TEMP TABLE platos AS SELECT id, restaurante_id,
  row_number() OVER (PARTITION BY restaurante_id ORDER BY id) - 1 AS k FROM platillo;
CREATE TEMP TABLE s AS SELECT gen_random_uuid() AS id, m.id AS mesa_id, m.restaurante_id,
    date_trunc('day', now()) - d * interval '1 day' + (19 + t * 3) * interval '1 hour'
      + random() * interval '90 min' AS inicio
  FROM mesas m, generate_series(0, {DIAS - 1}) d, generate_series(0, {TURNOS - 1}) t;
INSERT INTO sesion_grupal (id, mesa_id, restaurante_id, estado, inicio, fin, ultima_actividad_en)
  SELECT id, mesa_id, restaurante_id, 'cerrada', inicio, inicio + interval '80 min', inicio
  FROM s ORDER BY inicio;
CREATE TEMP TABLE mi AS SELECT gen_random_uuid() AS id, s.id AS sesion_id, s.inicio, n
  FROM s, generate_series(1, {PERSONAS}) n;
CREATE INDEX ON mi (sesion_id, n);
INSERT INTO miembro_sesion (id, sesion_id, rol, estado, unido_en)
  SELECT id, sesion_id, 'miembro', 'activo', inicio + n * interval '2 min' FROM mi ORDER BY inicio;
INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, veces_busqueda, veces_filtro)
  SELECT id, inicio::date, 1, (random() * 4)::int, 0, 0 FROM mi ORDER BY inicio;
CREATE TEMP TABLE c AS SELECT gen_random_uuid() AS id, gen_random_uuid() AS orden_id, s.id AS sesion_id,
    s.mesa_id, s.restaurante_id, n, s.inicio + n * interval '15 min' AS creada_en,
    random() < 0.02 AS cancelada
  FROM s, generate_series(1, {RONDAS}) n;
INSERT INTO comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, estado, creada_en, atendida_en, servida_en)
  SELECT id, restaurante_id, mesa_id, sesion_id, n,
         (CASE WHEN cancelada THEN 'cancelada' ELSE 'servida' END)::estado_comanda, creada_en,
         CASE WHEN NOT cancelada THEN creada_en + interval '4 min' END,
         CASE WHEN NOT cancelada THEN creada_en + interval '20 min' END
  FROM c ORDER BY creada_en;
INSERT INTO orden_personal (id, sesion_id, miembro_id, estado, bloqueada, creada_en, confirmada_en)
  SELECT c.orden_id, c.sesion_id, mi.id, 'enviada', true, c.creada_en, c.creada_en
  FROM c JOIN mi ON mi.sesion_id = c.sesion_id AND mi.n = c.n ORDER BY c.creada_en;
INSERT INTO comanda_orden (comanda_id, orden_id) SELECT id, orden_id FROM c ORDER BY creada_en;
INSERT INTO item_orden (orden_id, platillo_id, cantidad, precio_unitario, subtotal, estado, cancelado_en)
  SELECT c.orden_id, p.id, 1, 10, 10, CASE WHEN cancelada THEN 'cancelado_personal' ELSE 'vigente' END,
         CASE WHEN cancelada THEN c.creada_en + interval '5 min' END
  FROM c CROSS JOIN generate_series(1, {PIEZAS}) i
  JOIN platos p ON p.restaurante_id = c.restaurante_id AND p.k = abs(hashtext(c.id::text || i)) % 50
  ORDER BY c.creada_en;
INSERT INTO conteo_platillo_dia (platillo_id, dia, restaurante_id, vistas)
  SELECT p.id, (now() - d * interval '1 day')::date, p.restaurante_id, 1 + (random() * 30)::int
  FROM platos p, generate_series(0, {DIAS - 1}) d ORDER BY 2;
RESET session_replication_role;
"""
INDICES = (
    "CREATE INDEX t46_sesion ON sesion_grupal (restaurante_id, inicio)",
    "CREATE INDEX t46_comanda ON comanda (restaurante_id, creada_en)",
)


async def sembrar(motor):
    # Cada orden es su propia transacción: `VACUUM` no corre dentro de otra.
    async with motor.execution_options(isolation_level="AUTOCOMMIT").connect() as c:
        if await c.scalar(select(func.count()).select_from(SesionGrupal)):
            sys.exit("Esta base ya tiene mesas usadas: usa una nueva.")
        cruda = (await c.get_raw_connection()).driver_connection
        await cruda.execute(HISTORIAL)
        await cruda.execute("VACUUM ANALYZE")


async def explicar(c, sentencia):
    """(ms de ejecución, tablas leídas enteras) de una sentencia, tal como la manda el servicio."""
    c.info["explicar"] = True
    plan = "\n".join(f[0] for f in (await c.execute(sentencia)).all())
    c.info["explicar"] = False
    ms = float(re.search(r"Execution Time: ([\d.]+) ms", plan)[1])
    enteras = sorted(set(re.findall(r"Seq Scan on (\w+)", plan)) - {"categoria_menu"})
    return ms, enteras


def _mediana(valores):
    return sorted(valores)[len(valores) // 2]


async def por_consulta(motor):
    filas = []
    async with motor.connect() as c:
        await c.execute(text("SET jit = off"))  # como `metricas._lectura`
        ahora = await c.scalar(select(func.now()))
        for slug in (GRANDE, CHICO):
            rid, zona = (
                await c.execute(select(Restaurante.id, Restaurante.zona_horaria).where(Restaurante.slug == slug))
            ).one()
            hasta = m.dia_del_restaurante(ahora, zona) - timedelta(days=1)
            for dias in (7, m.MAX_DIAS_RANGO):
                desde = hasta - timedelta(days=dias - 1)
                inicio, fin = m.limites(zona, desde, hasta)
                corte, _ = m.limites(zona, hasta, hasta)
                consultas = {
                    "Las tres cuentas": m.consulta_cuentas(rid, inicio, corte, fin),
                    "M1–M4": m.consulta_mesas(rid, inicio, fin),
                    "G1": m.consulta_g1(rid, inicio, fin, ahora, timedelta(minutes=10)),
                    "Platillos (reporte)": m.consulta_platillos(rid, desde, hasta, inicio, fin),
                    "Entradas por hora (reporte)": m.consulta_entradas(rid, inicio, fin),
                }
                for nombre, sentencia in consultas.items():
                    medidas = [await explicar(c, sentencia) for _ in range(VUELTAS)]
                    filas.append((slug, dias, nombre, _mediana([ms for ms, _ in medidas]), medidas[-1][1]))
    return filas


async def de_punta_a_punta(motor, con_indices):
    """Lo que tarda cada llamada entera del servicio. Con índices: se crean en una transacción que se deshace."""
    filas = {}
    async with motor.connect() as c:
        if con_indices:
            for sentencia in (*INDICES, "ANALYZE sesion_grupal, comanda"):
                await c.execute(text(sentencia))
        async with AsyncSession(c) as s:
            for slug in (GRANDE, CHICO):
                rid, zona = (
                    await s.execute(select(Restaurante.id, Restaurante.zona_horaria).where(Restaurante.slug == slug))
                ).one()
                hoy = m.dia_del_restaurante(await s.scalar(select(func.now())), zona)
                ayer = hoy - timedelta(days=1)
                llamadas = {
                    "La tarjeta del panel": lambda: m.resumen(s, rid, zona),
                    f"La ruta con {m.MAX_DIAS_RANGO} días": lambda: m.resumen(
                        s, rid, zona, desde=ayer - timedelta(days=m.MAX_DIAS_RANGO - 1), hasta=ayer
                    ),
                    "El reporte de una semana": lambda: m.reporte(s, rid, zona, ayer - timedelta(days=6), ayer),
                }
                for nombre, llamar in llamadas.items():
                    tiempos = []
                    for _ in range(VUELTAS):
                        antes = time.perf_counter()
                        await llamar()
                        tiempos.append((time.perf_counter() - antes) * 1000)
                    filas[slug, nombre] = (_mediana(tiempos), max(tiempos))
        await c.rollback()
    return filas


async def medir(motor):
    async with motor.connect() as c:
        version = await c.scalar(text("SHOW server_version"))
        cabeza = await c.scalar(text("SELECT version_num FROM alembic_version"))
        cuantas = {}
        for slug in (GRANDE, CHICO):
            rid = await c.scalar(select(Restaurante.id).where(Restaurante.slug == slug))
            cuantas[slug] = [
                await c.scalar(select(func.count()).select_from(t).where(t.restaurante_id == rid))
                for t in (SesionGrupal, Comanda)
            ]
        tablas = ("sesion_grupal", "miembro_sesion", "visita_analitica", "comanda", "item_orden", "conteo_platillo_dia")
        totales = {t: await c.scalar(text(f"SELECT count(*) FROM {t}")) for t in tablas}
    consultas = await por_consulta(motor)
    hoy_es, con = await de_punta_a_punta(motor, False), await de_punta_a_punta(motor, True)
    quien = {
        GRANDE: f"40 mesas ({cuantas[GRANDE][0]:,} sesiones y {cuantas[GRANDE][1]:,} comandas)",
        CHICO: f"{MESAS_CHICO} mesas ({cuantas[CHICO][0]:,} sesiones y {cuantas[CHICO][1]:,} comandas)",
    }
    corto = {GRANDE: "40 mesas", CHICO: f"{MESAS_CHICO} mesas"}
    peor = max(ms for *_, ms, _ in consultas)
    lineas = [
        "# Lo que cuestan las métricas del restaurante (T-4.6)",
        "",
        f"Escrito por `{Path(__file__).name}` sobre PostgreSQL {version}, base en `{cabeza}`, en la máquina de la sesión de nube. "
        f"Cada cifra es la mediana de {VUELTAS} vueltas con la memoria caliente. **No es Railway:** sirve para comparar formas y ver qué "
        "índice usa cada consulta, no como latencia de producción.",
        "",
        f"**El volumen.** {DIAS} días de historial de 11 restaurantes: uno de {quien[GRANDE]} y diez de {quien[CHICO]} cada uno. "
        f"Por mesa y día, {TURNOS} grupos de {PERSONAS} personas con {RONDAS} comandas de {PIEZAS} piezas [supuesto]. En total: "
        + ", ".join(f"{n:,} filas en `{t}`" for t, n in totales.items())
        + ".",
        "",
        "## Cada consulta (`EXPLAIN (ANALYZE, BUFFERS)`)",
        "",
        "| Restaurante | Días | Consulta | Tiempo | Tablas que lee enteras |",
        "|---|---|---|---|---|",
        *(f"| {corto[s]} | {d} | {n} | {ms:.0f} ms | {', '.join(f'`{t}`' for t in e) or 'ninguna'} |" for s, d, n, ms, e in consultas),
        "",
        f"La más lenta tarda {peor:.0f} ms y el plazo por sentencia es de {m.PLAZO_SENTENCIA_MS:,} ms (`PLAZO_SENTENCIA_MS`). "
        "Una tabla leída entera es una elección del planificador cuando el rango toca una parte grande de ella; el filtro por "
        "restaurante va siempre. `categoria_menu` no se cuenta: cabe en pocas páginas.",
        "",
        "## Cada llamada, hoy y con dos índices que no existen",
        "",
        "Los dos índices (`sesion_grupal (restaurante_id, inicio)` y `comanda (restaurante_id, creada_en)`) se crean en una "
        "transacción que se deshace.",
        "",
        "| Restaurante | Llamada | Hoy: mediana (peor) | Con los índices |",
        "|---|---|---|---|",
        *(f"| {corto[s]} | {n} | {a:.0f} ms ({b:.0f}) | {con[s, n][0]:.0f} ms ({con[s, n][1]:.0f}) |" for (s, n), (a, b) in hoy_es.items()),
        "",
    ]
    INFORME.write_text("\n".join(lineas), encoding="utf-8")
    print(f"Escrito {INFORME.relative_to(RAIZ)}")


async def principal(a):
    if settings.ENTORNO != "desarrollo" or "carga" not in (make_url(settings.DATABASE_URL).database or ""):
        sys.exit("Sólo con ENTORNO=desarrollo y una base con `carga` en el nombre.")
    motor = create_async_engine(settings.DATABASE_URL, poolclass=NullPool)

    @event.listens_for(motor.sync_engine, "before_cursor_execute", retval=True)
    def _antes(conexion, _cursor, sentencia, parametros, _contexto, _muchos):
        prefijo = "EXPLAIN (ANALYZE, BUFFERS) " if conexion.info.get("explicar") else ""
        return prefijo + sentencia, parametros

    if a.sembrar:
        await sembrar(motor)
    if a.medir:
        await medir(motor)
    await motor.dispose()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--sembrar", action="store_true")
    p.add_argument("--medir", action="store_true")
    asyncio.run(principal(p.parse_args()))
