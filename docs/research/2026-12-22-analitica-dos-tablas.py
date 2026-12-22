"""La analítica en dos tablas (T-4.28, ADR-022), medida otra vez sobre el esquema de `0014`: la visita por miembro y día del
restaurante (con la familia del navegador, sin segundos), el conteo por platillo y día, y los lotes recientes. Salida:
`2026-12-22-analitica-dos-tablas.json` (lo medido), `2026-12-22-analitica-dos-tablas.md` (el informe, escrito por este guion: ninguna
cifra a mano) y `2026-12-22-analitica-dos-tablas-medicion-bruta.json` (`pg_total_relation_size`, que no se compara entre corridas).

Uso (desde la raíz del repositorio; PostgreSQL local, `uv` y las dependencias del proyecto):
    uv run python docs/research/2026-12-22-analitica-dos-tablas.py

Es el generador de `2026-12-06-analitica-caso-real.py` (se importa, no se copia): el mismo comportamiento de los comensales
(`generar_dia`, con sus `SUPUESTOS`), los mismos navegadores, la misma base de medición (`carta_test_analitica_<n>`, nombre nuevo en
cada corrida; **no se borra**: el guion imprime su nombre al terminar) y la misma medición determinista del espacio (`bytes_de_tabla`:
tras `VACUUM FULL` y `REINDEX`, las tuplas del montón y las entradas de las hojas de cada índice, alineadas a 8 más 4 del puntero).

Qué hace:
  1. Crea la base, la migra con `alembic upgrade head` (debe quedar en `0014_analitica_en_dos_tablas`), la siembra con
     `scripts/seed.py` («La Ceiba») y apaga el autovacuum.
  2. **Camino real.** Un subproceso del propio guion (`--servicio`) corre el día 0 contra la API real en el mismo proceso (`httpx`
     sobre `ASGITransport`): el dueño da la llave de la mesa (`llaves.dar_del_personal`, T-4.22), cada comensal entra con ella
     (`POST /p/sesion/entrar`), manda sus lotes como `cola.ts` (`POST /p/eventos`, cada uno con su `lote_id`) y el dueño libera la mesa
     (`ciclo.liberar`). Ninguna fila de la analítica a mano: son las que escribe `analitica.registrar_lote`. Se cuentan los viajes a la
     base de cada lote.
  3. **Réplica.** El mismo comportamiento, escrito con `COPY` en `visita_medida`, `conteo_medido` y `lote_medido`, creadas con
     `LIKE … INCLUDING ALL` de las tablas reales (mismas columnas, CHECK e índices; sin las FK, que no ocupan espacio). El día 0 de la
     réplica tiene que ser lo que escribió la API (miembro por miembro, platillo por platillo, con las mismas tuplas y los mismos
     bytes); si no, el guion se detiene.
  4. **Escalas.** 1, 30, 390 (13 meses de 30 días, el techo del ADR-022: 8.88 MB, que se lee del JSON del 6 de diciembre) y 720 días
     (24 meses, la retención del ADR-022 punto 6). Los lotes viven 24 h: pesan un día.

Qué es medido y qué es supuesto: los bytes, las filas y los viajes son medidos; **el comportamiento de los comensales** es el supuesto
del 6 de diciembre (`SUPUESTOS` de aquel guion, con su origen y la forma de conseguir el dato real).
"""

import asyncio
import importlib.util
import json
import os
import subprocess
import sys
import uuid
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
AQUI = Path(__file__).resolve().parent
VERSION = "2026-12-22-r1"
NOMBRE = "2026-12-22-analitica-dos-tablas"
SALIDA = AQUI / f"{NOMBRE}.json"
SALIDA_BRUTA = AQUI / f"{NOMBRE}-medicion-bruta.json"
INFORME = AQUI / f"{NOMBRE}.md"
ANTERIOR = AQUI / "2026-12-06-analitica-caso-real.json"
CABEZA = "0014_analitica_en_dos_tablas"
ESPACIO = uuid.UUID("5d1e7c0a-0000-4000-8000-20261222a0a0")
DIA0 = date(2026, 12, 22)


def _cargar(nombre, ruta):
    espec = importlib.util.spec_from_file_location(nombre, ruta)
    mod = importlib.util.module_from_spec(espec)
    sys.modules[nombre] = mod
    espec.loader.exec_module(mod)
    return mod


caso = _cargar("analitica_caso_real", AQUI / "2026-12-06-analitica-caso-real.py")
MESES = (1 / caso.DIAS_MES, 1, caso.MESES_RETENCION, 24)  # 24 meses: ADR-022 punto 6
INSTANTES = tuple(round(m * caso.DIAS_MES) for m in MESES)  # días acumulados en que se mide
CAMPOS = {
    "menu_view": "veces_menu",
    "dish_view": "veces_platillo",
    "search": "veces_busqueda",
    "filter": "veces_filtro",
}


def lo_que_suma(miembro):
    """Lo que deja un comensal del generador en su visita: (menú, platillo, búsqueda, filtro) y los platillos que abrió."""
    veces = Counter(tipo for _t, tipo, _p in miembro["eventos"])
    platillos = [p for _t, tipo, p in miembro["eventos"] if tipo == "dish_view"]
    return tuple(veces[t] for t in CAMPOS), platillos


# ---------------------------------------------------------------------------------------------------- camino real: la API en el mismo proceso
async def servicio_real(url_bd, salida):
    os.environ["DATABASE_URL"] = url_bd
    os.environ["ENTORNO"] = "desarrollo"
    sys.path.insert(0, str(RAIZ))
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import event, select

    from app.api.publico import limites
    from app.db import async_session, engine
    from app.db.models import (
        CategoriaMenu,
        Mesa,
        OperadorRestaurante,
        Platillo,
        Restaurante,
        SesionGrupal,
    )
    from app.main import app
    from app.services import analitica, ciclo, llaves
    from app.services.entrada import AutorPersonal
    from app.services.sesion import ESTADOS_VIVOS

    viajes = {"activo": False, "n": 0, "commits": 0}
    por_lote = []

    def antes(*_a, **_k):
        if viajes["activo"]:
            viajes["n"] += 1

    def confirma(_c):
        if viajes["activo"]:
            viajes["commits"] += 1

    event.listen(engine.sync_engine, "before_cursor_execute", antes)
    event.listen(engine.sync_engine, "commit", confirma)
    original = analitica.registrar_lote

    async def contada(*a, **k):
        viajes.update(activo=True, n=0, commits=0)
        try:
            return await original(*a, **k)
        finally:
            viajes["activo"] = False
            por_lote.append((viajes["n"], viajes["commits"]))

    analitica.registrar_lote = contada

    async with async_session() as s:
        rest = (
            await s.execute(select(Restaurante).where(Restaurante.slug == "la-ceiba"))
        ).scalar_one()
        mesas = list(
            (
                await s.scalars(
                    select(Mesa)
                    .where(Mesa.restaurante_id == rest.id, Mesa.activa)
                    .order_by(Mesa.numero)
                )
            ).all()
        )
        platillos = list(
            (
                await s.execute(
                    select(Platillo.id, Platillo.nombre)
                    .join(CategoriaMenu, CategoriaMenu.id == Platillo.categoria_id)
                    .where(
                        Platillo.restaurante_id == rest.id,
                        Platillo.activo,
                        Platillo.disponible,
                        CategoriaMenu.activa,
                    )
                    .order_by(CategoriaMenu.orden, Platillo.orden)
                )
            ).all()
        )
        dueno = await s.scalar(
            select(OperadorRestaurante.usuario_id).where(
                OperadorRestaurante.restaurante_id == rest.id,
                OperadorRestaurante.activo,
                OperadorRestaurante.rol == "propietario",
            )
        )
    # El dueño da la llave y libera la mesa: el aparato del personal (ADR-019) lo comprueba la ruta de `/op`, no estos servicios.
    autor = AutorPersonal(usuario_id=dueno)
    instante = (
        datetime.now(UTC) - timedelta(minutes=1)
    ).isoformat()  # una hora fija: todo el día 0 cae en el mismo día local
    miembros, fallos, peticiones = [], [], Counter()
    for vis in caso.generar_dia(0, len(platillos)):
        limites.vaciar()
        mesa = mesas[vis["mesa_idx"]]
        async with async_session() as s:
            dada = await llaves.dar_del_personal(
                s, rest.id, mesa.id, autor, cupo=len(vis["miembros"])
            )
        clientes = []
        for m, mi in enumerate(vis["miembros"]):
            transporte = ASGITransport(app=app, client=(caso.ip_de(0, vis["visita"], m), 40000 + m))
            cli = AsyncClient(
                transport=transporte,
                base_url="https://carta.test/api/v1/p",
                headers={"User-Agent": caso.NAVEGADORES[mi["navegador"]][0]},
            )
            clientes.append(cli)
            r = await cli.post("/sesion/entrar", json={"llave": dada.token})
            peticiones["entrar"] += 1
            if r.status_code != 200:
                fallos.append(("entrar", r.status_code, r.text[:200]))
                continue
            miembros.append(
                {"visita": vis["visita"], "m": m, "miembro_id": r.json()["miembro"]["id"]}
            )
        for cli, mi in zip(clientes, vis["miembros"], strict=True):
            for lote in mi["lotes"]:
                eventos = []
                for _t, tipo, p in lote:
                    e = {"tipo": tipo, "ocurrido_en": instante}
                    if tipo == "dish_view":
                        e["platillo_id"] = str(platillos[p].id)
                    eventos.append(e)
                r = await cli.post(
                    "/eventos", json={"lote_id": str(uuid.uuid4()), "eventos": eventos}
                )
                peticiones["eventos"] += 1
                if r.status_code != 202:
                    fallos.append(("eventos", r.status_code, r.text[:200]))
            await cli.aclose()
        async with async_session() as s:
            sesion_id = await s.scalar(
                select(SesionGrupal.id).where(
                    SesionGrupal.mesa_id == mesa.id, SesionGrupal.estado.in_(ESTADOS_VIVOS)
                )
            )
        async with async_session() as s:
            await ciclo.liberar(s, rest.id, sesion_id, autor)
    await engine.dispose()
    Path(salida).write_text(
        json.dumps(
            {
                "peticiones": dict(peticiones),
                "fallos": fallos,
                "viajes_por_lote": por_lote,
                "miembros": miembros,
                "platillos": [{"id": str(p.id), "nombre": p.nombre} for p in platillos],
                "restaurante": str(rest.id),
                "zona_horaria": rest.zona_horaria,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__" and len(sys.argv) > 1 and sys.argv[1] == "--servicio":
    asyncio.run(servicio_real(sys.argv[2], sys.argv[3]))
    sys.exit(0)


# ====================================================================================================================================
# El orquestador
# ====================================================================================================================================
COLS_VISITA = [
    "miembro_id",
    "dia",
    "veces_menu",
    "veces_platillo",
    "veces_busqueda",
    "veces_filtro",
    "familia_navegador",
]
COLS_CONTEO = ["platillo_id", "dia", "restaurante_id", "vistas"]
REPLICAS = {
    "visita_medida": "visita_analitica",
    "conteo_medido": "conteo_platillo_dia",
    "lote_medido": "lote_analitica",
}


def filas_del_dia(dia, platillos, rest):
    """Las filas que deja el día `dia` en la visita y el conteo (identificadores fijos), y cuántos lotes manda."""
    fecha = DIA0 + timedelta(days=dia)
    visitas, conteo, lotes = [], Counter(), 0
    for vis in caso.generar_dia(dia, len(platillos)):
        for m, mi in enumerate(vis["miembros"]):
            veces, abiertos = lo_que_suma(mi)
            miembro = uuid.uuid5(ESPACIO, f"m{dia}-{vis['visita']}-{m}")
            visitas.append((miembro, fecha, *veces, caso.NAVEGADORES[mi["navegador"]][1]))
            conteo.update(platillos[p] for p in abiertos)
            lotes += len(mi["lotes"])
    return visitas, [(p, fecha, rest, n) for p, n in conteo.items()], lotes


async def largos_de_tupla(con, tabla):
    bloques = await con.fetchval("select pg_relation_size($1::regclass) / 8192", tabla)
    filas = await con.fetch(
        f"""select lp_len from generate_series(0, {bloques} - 1) b,
            lateral heap_page_items(get_raw_page('{tabla}', b::int)) where lp_flags = 1"""
    )
    return dict(sorted(Counter(r["lp_len"] for r in filas).items()))


async def indices_de(con, tabla):
    filas = await con.fetch(
        "select indexrelid::regclass::text as nombre, pg_get_indexdef(indexrelid) as def from pg_index where indrelid = $1::regclass",
        tabla,
    )
    return sorted(r["def"].split(" USING ", 1)[1] for r in filas)


async def main():
    caso.entorno.entorno_de_la_app(
        os.environ, ""
    )  # aborta antes de crear nada si hay R2_* o CLOUDFLARE_* definidas
    pg = await caso.conectar("postgres")
    n = 1
    while await pg.fetchval("select 1 from pg_database where datname = $1", f"{caso.PREFIJO}{n}"):
        n += 1
    base = f"{caso.PREFIJO}{n}"
    await pg.execute(f"create database {base}")
    await pg.close()
    url = caso.entorno.url_de_la_base(caso.CLAVE, base)
    entorno_app = caso.entorno.entorno_de_la_app(os.environ, url)
    for cmd in (
        ["uv", "run", "alembic", "upgrade", "head"],
        ["uv", "run", "python", "scripts/seed.py"],
    ):
        r = subprocess.run(cmd, cwd=RAIZ, env=entorno_app, capture_output=True, text=True)
        if r.returncode:
            sys.exit(
                f"{' '.join(cmd)} falló con código {r.returncode}"
            )  # sin la salida: el seed imprime el PIN de desarrollo
    con = await caso.conectar(base)
    await con.execute("create extension if not exists pageinspect")
    cabeza = await con.fetchval("select version_num from alembic_version")
    if cabeza != CABEZA:
        sys.exit(f"La base quedó en {cabeza}, no en {CABEZA}")
    version_pg = await con.fetchval("show server_version")
    for (t,) in await con.fetch("select tablename from pg_tables where schemaname = 'public'"):
        await con.execute(f'alter table "{t}" set (autovacuum_enabled = false)')

    # ---------------------------------------------------------------------------------------------- camino real
    tmp = Path(os.environ.get("TMPDIR", "/tmp")) / f"{base}-servicio.json"
    r = subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), "--servicio", url, str(tmp)],
        cwd=RAIZ,
        env=entorno_app,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if r.returncode or not tmp.exists():
        sys.exit(f"El camino real falló con código {r.returncode}")
    real = json.loads(tmp.read_text())
    tmp.unlink()
    if real["fallos"]:
        sys.exit(f"El camino real tuvo respuestas inesperadas: {real['fallos'][:3]}")
    platillos_reales = [uuid.UUID(p["id"]) for p in real["platillos"]]
    visitas0 = caso.generar_dia(0, len(platillos_reales))

    # Lo que escribió la API, miembro por miembro y platillo por platillo, contra lo que dice el comportamiento.
    escrito = {
        str(f["miembro_id"]): f
        for f in await con.fetch(
            f"select miembro_id, dia, {', '.join(COLS_VISITA[2:])} from visita_analitica"
        )
    }
    dias_reales = {f["dia"] for f in escrito.values()}
    if len(dias_reales) != 1 or len(escrito) != len(real["miembros"]):
        sys.exit(
            f"El camino real dejó {len(escrito)} visitas en {len(dias_reales)} días; se esperaban {len(real['miembros'])} en uno"
        )
    vistas_esperadas = Counter()
    for fila in real["miembros"]:
        mi = visitas0[fila["visita"]]["miembros"][fila["m"]]
        veces, abiertos = lo_que_suma(mi)
        vistas_esperadas.update(platillos_reales[p] for p in abiertos)
        f = escrito[fila["miembro_id"]]
        if (*veces, caso.NAVEGADORES[mi["navegador"]][1]) != tuple(f[c] for c in COLS_VISITA[2:]):
            sys.exit(
                f"La visita {fila['visita']}, comensal {fila['m']}: la API escribió {dict(f)}, el comportamiento dice {veces}"
            )
    vistas_reales = {
        r["platillo_id"]: r["vistas"]
        for r in await con.fetch("select platillo_id, vistas from conteo_platillo_dia")
    }
    if vistas_reales != dict(vistas_esperadas):
        sys.exit("El conteo de la API no es el del comportamiento")
    lotes_reales = await con.fetchval("select count(*) from lote_analitica")
    lotes_esperados = sum(len(mi["lotes"]) for v in visitas0 for mi in v["miembros"])
    if lotes_reales != lotes_esperados or real["peticiones"]["eventos"] != lotes_esperados:
        sys.exit(f"Lotes: la API guardó {lotes_reales} de {lotes_esperados}")
    viejas = await con.fetchval("select count(*) from evento_analitica")
    if viejas:
        sys.exit(f"La API escribió {viejas} filas en evento_analitica")

    # ---------------------------------------------------------------------------------------------- la réplica
    for replica, original in REPLICAS.items():
        await con.execute(f"create table {replica} (like {original} including all)")
        await con.execute(f"alter table {replica} set (autovacuum_enabled = false)")
    rest = uuid.uuid5(ESPACIO, "restaurante")
    platillos = [uuid.uuid5(ESPACIO, f"platillo{i}") for i in range(len(platillos_reales))]
    medido, bruto = {}, {}
    for dia in range(INSTANTES[-1]):
        visitas, conteo, lotes = filas_del_dia(dia, platillos, rest)
        await con.copy_records_to_table("visita_medida", records=visitas, columns=COLS_VISITA)
        await con.copy_records_to_table("conteo_medido", records=conteo, columns=COLS_CONTEO)
        if dia == 0:
            # Un lote por solicitud, cada uno con la hora de su transacción (como en la API: con una sola hora para todos,
            # el índice por `recibido_en` los deduplicaría y pesaría menos de lo que pesa).
            inicio = datetime(DIA0.year, DIA0.month, DIA0.day, tzinfo=UTC)
            claves = [
                (v["inicio_s"] + lote[-1][0], v["visita"], m, k)
                for v in visitas0
                for m, mi in enumerate(v["miembros"])
                for k, lote in enumerate(mi["lotes"])
            ]
            registros = [
                (
                    uuid.uuid5(ESPACIO, f"m0-{visita}-{m}"),
                    uuid.uuid5(ESPACIO, f"l0-{visita}-{m}-{k}"),
                    inicio + timedelta(seconds=segundo, microseconds=orden),  # nunca dos a la vez
                )
                for orden, (segundo, visita, m, k) in enumerate(sorted(claves))
            ]
            if len(registros) != lotes:
                sys.exit("La réplica de los lotes no tiene los lotes del día")
            await con.copy_records_to_table(
                "lote_medido", records=registros, columns=["miembro_id", "lote_id", "recibido_en"]
            )
            # El día 0 de la réplica es lo que escribió la API: mismas tuplas, mismos índices y mismos bytes.
            comparacion = {}
            for replica, original in REPLICAS.items():
                a, b = (
                    await caso.bytes_de_tabla(con, original),
                    await caso.bytes_de_tabla(con, replica),
                )
                tuplas_a, tuplas_b = (
                    await largos_de_tupla(con, original),
                    await largos_de_tupla(con, replica),
                )
                if (
                    tuplas_a != tuplas_b
                    or a["bytes"] != b["bytes"]
                    or await indices_de(con, original)
                    != [d.replace(replica, original) for d in await indices_de(con, replica)]
                ):
                    sys.exit(
                        f"{replica}: la réplica del día 0 no es lo que escribió la API ({a['bytes']} frente a {b['bytes']})"
                    )
                comparacion[original] = {
                    "filas": a["filas"],
                    "bytes": a["bytes"],
                    "largos_de_tupla": tuplas_a,
                }
            lote_dia = await caso.bytes_de_tabla(con, "lote_medido")
            bruto["lote_analitica"] = lote_dia.pop("_bruta")
        if dia + 1 in INSTANTES:
            medido[dia + 1] = {}
            for replica, original in (
                ("visita_medida", "visita_analitica"),
                ("conteo_medido", "conteo_platillo_dia"),
            ):
                m = await caso.bytes_de_tabla(con, replica)
                bruto.setdefault(str(dia + 1), {})[original] = m.pop("_bruta")
                m["indices"] = {k.replace(replica, original): v for k, v in m["indices"].items()}
                medido[dia + 1][original] = m
    await con.close()

    # ---------------------------------------------------------------------------------------------- lo que sale
    anterior = json.loads(ANTERIOR.read_text())
    techo = anterior["escenarios"]["fila_por_visita_y_platillo"]["por_instante"][
        str(caso.DIAS_RETENCION)
    ]["bytes"]
    por_instante = {
        str(d): {
            "dias": d,
            "meses": d / caso.DIAS_MES,
            "por_tabla": t,
            "bytes": sum(x["bytes"] for x in t.values()) + lote_dia["bytes"],
        }
        for d, t in medido.items()
    }
    a_13 = por_instante[str(caso.DIAS_RETENCION)]["bytes"]
    viajes = Counter(v for v, _c in real["viajes_por_lote"])
    salida = {
        "version": VERSION,
        "medido_con": {
            "postgresql": version_pg,
            "migracion": cabeza,
            "base": "carta_test_analitica_<n> (nombre nuevo en cada corrida; no se borra)",
            "generador_del_comportamiento": "docs/research/2026-12-06-analitica-caso-real.py (generar_dia, SUPUESTOS, NAVEGADORES)",
            "metodo": "bytes_de_tabla del mismo guion: tras VACUUM FULL y REINDEX, tuplas del montón y entradas de las hojas de los índices",
        },
        "caso": {
            "visitas_por_dia": caso.VISITAS_DIA,
            "comensales_por_dia": sum(len(v["miembros"]) for v in visitas0),
            "platillos_en_el_menu": len(platillos),
            "dias_por_mes": caso.DIAS_MES,
        },
        "supuestos": caso.SUPUESTOS,
        "camino_real": {
            "peticiones": real["peticiones"],
            "zona_horaria": real["zona_horaria"],
            "dia_0": comparacion,
            "replica_del_dia_0_igual": True,
            "filas_en_evento_analitica": 0,
            "viajes_por_lote": dict(sorted(viajes.items())),
            "commits_por_lote": dict(
                sorted(Counter(c for _v, c in real["viajes_por_lote"]).items())
            ),
        },
        "lotes_recientes": {"vigencia_h": 24, "lotes_de_un_dia": lotes_esperados, **lote_dia},
        "por_instante": por_instante,
        "techo": {
            "bytes": techo,
            "de": "2026-12-06-analitica-caso-real.json: escenarios.fila_por_visita_y_platillo.por_instante.390.bytes",
            "a_13_meses": a_13,
            "cabe": a_13 <= techo,
            "fraccion_del_techo": a_13 / techo,
        },
    }
    SALIDA.write_text(json.dumps(salida, ensure_ascii=False, indent=1, default=str) + "\n")
    SALIDA_BRUTA.write_text(json.dumps(bruto, ensure_ascii=False, indent=1, default=str) + "\n")
    INFORME.write_text(informe(salida))
    print(
        f"Listo: {SALIDA.name}, {INFORME.name}. Base de medición: {base} (no se borra; dropdb {base} para quitarla)."
    )
    if not salida["techo"]["cabe"]:
        sys.exit(f"No cabe: {a_13} bytes a 13 meses frente a un techo de {techo}")


def mb(x):
    return f"{x / 1e6:.2f} MB"


def _cuando(d):
    return "1 día" if d["dias"] == 1 else f"{d['meses']:g} {'mes' if d['meses'] == 1 else 'meses'}"


def informe(s):
    """El informe en Markdown, con las cifras del JSON (ninguna a mano)."""
    p, t, c = s["por_instante"], s["techo"], s["camino_real"]
    tablas = ("visita_analitica", "conteo_platillo_dia")
    filas = "\n".join(
        f"| {_cuando(d)} | "
        + " | ".join(
            f"{d['por_tabla'][x]['filas']:,} | {mb(d['por_tabla'][x]['bytes'])}" for x in tablas
        )
        + f" | {mb(d['bytes'])} |"
        for d in p.values()
    )
    v13 = p[str(caso.DIAS_RETENCION)]["por_tabla"]["visita_analitica"]
    ultimo = list(p.values())[-1]
    viajes = " y ".join(f"{v} en {n}" for v, n in c["viajes_por_lote"].items())
    commits = " y ".join(f"{v} en {n}" for v, n in c["commits_por_lote"].items())
    lotes = s["lotes_recientes"]
    caso_ = s["caso"]
    return f"""# La analítica en dos tablas, medida (T-4.28, ADR-022)

Generado por `{NOMBRE}.py` (versión `{s["version"]}`) sobre PostgreSQL {s["medido_con"]["postgresql"]}, con la base en
`{s["medido_con"]["migracion"]}`. Las cifras salen de `{NOMBRE}.json`: este archivo lo escribe el guion.

## Qué se midió

Un restaurante como La Ceiba (`scripts/seed.py`) con el comportamiento del 6 de diciembre
(`2026-12-06-analitica-caso-real.py`): {caso_["visitas_por_dia"]} visitas y {caso_["comensales_por_dia"]} comensales al día,
{caso_["platillos_en_el_menu"]} platillos en el menú y meses de {caso_["dias_por_mes"]} días. **El comportamiento es supuesto**
(`supuestos` del JSON, con su origen y cómo conseguir el dato real); los bytes, las filas y los viajes son medidos.

- **La visita** (`visita_analitica`): una fila por comensal y día del restaurante, con la familia del navegador y sin segundos.
- **El conteo** (`conteo_platillo_dia`): una fila por platillo abierto y día.
- **Los lotes recientes** (`lote_analitica`): viven {lotes["vigencia_h"]} h, así que pesan un día:
  {lotes["lotes_de_un_dia"]} lotes, {mb(lotes["bytes"])}.

El día 0 pasó por la API real: {c["peticiones"]["entrar"]} entradas con la llave y {c["peticiones"]["eventos"]} lotes con su
`lote_id`, en la zona `{c["zona_horaria"]}`. La réplica de ese día es idéntica a lo que escribió la API, miembro por miembro y
platillo por platillo, con las mismas tuplas y los mismos bytes. `evento_analitica` quedó sin filas.

Viajes a la base por lote: {viajes} (los de 6 abren algún platillo: leen los platillos válidos y suman al conteo). `commit` por
lote: {commits}.

## El peso

| historia | visitas | bytes de la visita | conteos | bytes del conteo | total con los lotes |
|---|---|---|---|---|---|
{filas}

A 13 meses pesa **{mb(t["a_13_meses"])}**, el {t["fraccion_del_techo"]:.1%} del techo de {mb(t["bytes"])} del ADR-022 (la forma
`fila_por_visita_y_platillo` medida el 6 de diciembre, que llevaba restaurante y segundos). **Cabe: {"sí" if t["cabe"] else "no"}.**
La visita ocupa {v13["bytes"] / v13["filas"]:.1f} bytes por fila (montón e índices). Con la retención del ADR-022
({_cuando(ultimo)}) pesa {mb(ultimo["bytes"])}.

## Cómo se mide

`bytes_de_tabla` del guion del 6 de diciembre: tras `VACUUM FULL` y `REINDEX`, la suma de las tuplas del montón y de las entradas
de las hojas de cada índice (alineadas a 8, más 4 del puntero de línea). No cuenta encabezados de página ni nodos internos.
`pg_total_relation_size` va en `{NOMBRE}-medicion-bruta.json` y no se compara entre corridas.

## Cómo se vuelve a correr

`uv run python docs/research/{NOMBRE}.py` desde la raíz, con PostgreSQL local. Crea una base `carta_test_analitica_<n>` nueva y no
la borra. `--informe` sólo reescribe este archivo desde el JSON.
"""


if __name__ == "__main__":
    if sys.argv[1:] == ["--informe"]:
        INFORME.write_text(informe(json.loads(SALIDA.read_text())))
        sys.exit(0)
    caso.CLAVE = caso.contrasena()
    asyncio.run(main())
