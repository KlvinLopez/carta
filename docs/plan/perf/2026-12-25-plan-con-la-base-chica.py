"""Qué le hace a cada consulta de la mesa mandar una lista de estados como parámetro cuando PostgreSQL
pasa al plan genérico, y cuánto se nota de punta a punta (T-4.93). Guarda lo medido en el `.json` de al
lado y con eso escribe el `.md`: ninguna cifra a mano.

    git worktree add --detach <fuera del repositorio>/antes c5645be8     # el código de antes
    P=docs/plan/perf/2026-12-25-plan-con-la-base-chica.py
    uv run python $P --planes --antes <fuera del repositorio>/antes
    uv run python $P --planes                                            # el de este checkout
    uv run python $P --rutas --antes <fuera del repositorio>/antes       # mide los dos, alternados
    uv run python $P                                                     # sólo escribe el informe

Crea sus propias bases junto a la de `DATABASE_URL` (`carta_test_plan_…`, migradas y llenas por SQL) y las
quita al terminar con `dropdb`; sólo en un servidor de esta máquina y con `ENTORNO` de desarrollo o de
pruebas: si no, sale con 2 sin conectarse. `--planes` llama a las funciones de verdad de `app/services/` y,
justo antes de que cada sentencia salga hacia la base, la explica en esa misma transacción
(`tests/planes_pruebas.py`): como la manda la aplicación, y con las listas de valores fijos escritas en el
SQL. `--rutas` levanta uvicorn con dos workers y pregunta por HTTP, sin forzar ningún plan y con lo de fuera
(correo, fotos, Sentry) vacío.
"""

import argparse
import asyncio
import contextlib
import hashlib
import itertools
import json
import os
import re
import secrets
import signal
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[3]


def _opcion(nombre):
    return sys.argv[sys.argv.index(nombre) + 1] if nombre in sys.argv else None


ANTES = Path(_opcion("--antes")).resolve() if _opcion("--antes") else None
CODIGO = ANTES if ANTES and "--planes" in sys.argv else RAIZ
ENTORNO = os.environ.get("ENTORNO", "desarrollo")  # el de quien lo corre: `--rutas` lo cambia abajo
sys.path.insert(0, str(RAIZ))
if "--rutas" in sys.argv:  # con lo que firma este proceso valida el servidor que levanta
    os.environ |= {
        "ENTORNO": "pruebas",
        "SECRET_KEY": secrets.token_urlsafe(48),
        "SECRETO_DEL_BORDE": secrets.token_urlsafe(48),
    }

import greenlet  # noqa: E402
import httpx  # noqa: E402
from sqlalchemy import event, text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402
from sqlalchemy.util import await_only  # noqa: E402

from tests.listas_fijas_pruebas import FUERA_DE_LA_MESA, SE_QUEDAN, del_codigo  # noqa: E402
from tests.planes_pruebas import (  # noqa: E402
    exigir_local,
    explicar,
    guardar_dudas,
    literal,
    preparar,
    sin_forzar,
)

sys.path.insert(0, str(CODIGO))  # `tests` ya salió de este checkout; `app` sale del que se mide

INFORME, DATOS = Path(__file__).with_suffix(".md"), Path(__file__).with_suffix(".json")
SERVIDOR = make_url(os.environ["DATABASE_URL"])
PREFIJO = "carta_test_plan_"
MEZCLAS = ("uno", "dos", "historial")
TAMANOS = (50, 300, 1000, 3000, 10000, 30000)
FINO = (100, 200, 400, 500, 600, 700, 800, 900)  # sólo `dudas_pendientes`: dónde deja de pasar
# Cuántas dudas hay guardadas y si la tabla está analizada: `autovacuum` no se despierta con menos de 50.
# Cada grupo, en su base: una vez analizada, la tabla ya no vuelve a estar como nueva.
CON_DUDAS = (((0, False), (10, False), (100, True), (1000, True)), ((0, True),))
VUELTAS = 5  # `EXPLAIN ANALYZE` por forma; se guarda la mediana
PARCIALES = {
    "uq_sesion_viva_por_mesa",
    "uq_orden_viva_por_miembro",
    "uq_llave_mesa_del_personal",
    "uq_llave_mesa_del_comensal",
    "idx_comanda_abierta",
    "idx_llamada_pendiente",
}
# Cuándo una consulta cambia: en alguna base, con el plan genérico tarda esto de más, o deja un índice
# parcial y lee estas filas de más. Lo demás se queda, con su motivo (`SE_QUEDAN`).
DE_MAS_MS, DE_MAS_FILAS = 1.0, 10

# ---------------------------------------------------------------------------
# Las bases
# ---------------------------------------------------------------------------


def _postgres(orden, *argumentos):
    """`createdb` o `dropdb` en el servidor de `DATABASE_URL`, sólo sobre las bases de este guion."""
    if not argumentos[-1].startswith(PREFIJO):
        sys.exit(f"{argumentos[-1]} no es una base de este guion.")
    # Sin las `PG*` de fuera: `PGHOSTADDR` o `PGSERVICE` llevarían la orden a otro servidor.
    entorno = {k: v for k, v in os.environ.items() if not k.startswith("PG")} | {
        "PGHOST": SERVIDOR.host or "127.0.0.1",
        "PGPORT": str(SERVIDOR.port or 5432),
        "PGUSER": SERVIDOR.username or "",
        "PGPASSWORD": SERVIDOR.password or "",
    }
    subprocess.run([orden, *argumentos], env=entorno, check=True)


def quitar(nombre):
    _postgres("dropdb", "--if-exists", "--force", nombre)


@contextlib.contextmanager
def migrada():
    """La base migrada de la que se copian las demás (`createdb --template`)."""
    nombre = f"{PREFIJO}{os.getpid()}_0"
    _postgres("createdb", "--template", "template0", nombre)
    try:
        url = SERVIDOR.set(database=nombre).render_as_string(hide_password=False)
        subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=RAIZ,
            env=os.environ | {"DATABASE_URL": url},
            check=True,
            capture_output=True,
        )
        yield nombre
    finally:
        quitar(nombre)


@contextlib.asynccontextmanager
async def base(plantilla, comensales, mezcla):
    nombre = f"{plantilla.removesuffix('_0')}_{comensales}_{mezcla}"
    _postgres("createdb", "--template", plantilla, nombre)
    try:
        await preparar(SERVIDOR.set(database=nombre), comensales, mezcla)
        yield SERVIDOR.set(database=nombre)
    finally:
        quitar(nombre)


# ---------------------------------------------------------------------------
# Los planes, sentencia por sentencia
# ---------------------------------------------------------------------------

_PUESTO = re.compile(r"\$(\d+)(::\w+)?")
_LISTA = re.compile(
    r"(\w+)\.(\w+) (?:(NOT IN|IN) \((\$\d+::\w+(?:, \$\d+::\w+)*)\)|(!=) (\$\d+::\w+))"
)
_ESCRITA = re.compile(r"(\w+\.\w+) (NOT IN|IN) \('\w+'(?:, '\w+')*\)")
_VALOR = r"(?:\$\d+(?:::\w+)?|'\w+')"


def listas_de(sql, parametros):
    """Las condiciones `columna IN (…)`, `NOT IN` y `!=` con valores fijos como parámetros: cómo se leen y los
    números de sus parámetros. Una lista de ids no cuenta: su columna es un id."""
    encontradas = []
    for tabla, columna, op, lista, _distinto, uno in _LISTA.findall(sql):
        if columna == "id" or columna.endswith(("_id", "_hash")):
            continue
        numeros = [int(n) for n, _ in _PUESTO.findall(lista or uno)]
        if all(isinstance(parametros[n - 1], str) for n in numeros):
            encontradas.append((f"{tabla}.{columna} {op or 'NOT IN'}", numeros))
    return encontradas


def con_valores(sql, parametros, numeros):
    """La misma sentencia con esos parámetros escritos en el SQL y los demás renumerados."""
    quedan, nuevo = [], {}

    def cambiar(hallado):
        n = int(hallado[1])
        if n in numeros:
            return literal(parametros[n - 1])
        if n not in nuevo:
            quedan.append(parametros[n - 1])
            nuevo[n] = len(quedan)
        return f"${nuevo[n]}{hallado[2] or ''}"

    return _PUESTO.sub(cambiar, sql), quedan


def forma(sql):
    """La sentencia sin lo que esta tarea cambia: una lista es `(…)` vaya como vaya, `!= x` es `NOT IN (x)` y
    los parámetros no llevan número. Dos códigos que sólo difieren en eso dan la misma."""
    s = re.sub(rf"(\w+\.\w+) != ({_VALOR})", r"\1 NOT IN (\2)", " ".join(sql.split()))
    s = re.sub(rf"\({_VALOR}(?:, {_VALOR})*\)", "(…)", s)
    s = re.sub(r"\((\w+\.\w+ NOT IN \(…\))\)", r"\1", s)
    return re.sub(r"\$\d+", "$", s)


def _de_donde():
    """`(archivo, función)` de `app/services/` que manda la sentencia: la corrutina que espera está en el
    greenlet de arriba."""
    padre = greenlet.getcurrent().parent
    cuadro = padre.gr_frame if padre else None
    while cuadro is not None:
        ruta = Path(cuadro.f_code.co_filename)
        if ruta.parent.name == "services":
            return ruta.stem, cuadro.f_code.co_name
        cuadro = cuadro.f_back
    return None


class Medidor:
    """Explica cada sentencia con una lista de valores fijos, justo antes de que salga."""

    def __init__(self, motor, solo=None):
        self.medidas, self.formas, self.solo = {}, set(), solo
        self.ocupado = False
        event.listen(motor.sync_engine, "before_cursor_execute", self.antes)

    def antes(self, conn, _cursor, sql, parametros, _contexto, varias):
        donde = _de_donde()
        if self.ocupado or donde is None or "SAVEPOINT" in sql:
            return
        self.formas.add((*donde, forma(sql)))
        parametrizadas = listas_de(sql, parametros) if not varias else []
        listas = [c for c, _ in parametrizadas] + [f"{c} {o}" for c, o in _ESCRITA.findall(sql)]
        if not listas or (self.solo and donde[1] != self.solo):
            return
        self.ocupado = True
        try:
            cruda = conn.connection.driver_connection
            numeros = {n for _, ns in parametrizadas for n in ns}
            medida = await_only(self.medir(cruda, sql, parametros, numeros))
        finally:
            self.ocupado = False
        clave = (*donde, forma(sql))
        # De varias llamadas, la que pide más mesas; si piden las mismas, la que lee más. La primera regla
        # escoge lo mismo en los dos códigos.
        pide = [len(parametros) - len(numeros), medida["generico"][1]]
        if clave not in self.medidas or self.medidas[clave]["pide"] < pide:
            self.medidas[clave] = medida | {
                "listas": sorted(listas),
                "manda": bool(parametrizadas),
                "pide": pide,
            }

    async def medir(self, cruda, sql, parametros, numeros):
        async def con(modo, *sentencia):
            p = await explicar(cruda, *sentencia, f"force_{modo}_plan", VUELTAS)
            return [p["ms"], p["filas"], sorted(PARCIALES & {*p["indices"]}), p["enteras"]]

        medida = {
            "generico": await con("generic", sql, parametros),
            "a_la_medida": await con("custom", sql, parametros),
            "solo": await sin_forzar(cruda, sql, parametros, VUELTAS),
        }
        if numeros:
            escrita = con_valores(sql, parametros, numeros)
            medida["escrita"] = await con("generic", *escrita)
            medida["escrita_solo"] = await sin_forzar(cruda, *escrita, VUELTAS)
        return medida


async def _de_la_base(c):
    """Una mesa viva con sus tres comensales, y lo que las llamadas necesitan de su restaurante."""
    rid, sid, mid, codigo = (
        await c.execute(
            text(
                "SELECT g.restaurante_id, g.id, g.mesa_id, m.codigo_publico FROM sesion_grupal g "
                "JOIN mesa m ON m.id = g.mesa_id WHERE g.estado = 'activa' "
                "ORDER BY g.restaurante_id, m.numero LIMIT 1"
            )
        )
    ).one()
    de = {"r": rid, "m": mid, "s": sid}
    otra = await c.scalar(
        text("SELECT id FROM mesa WHERE restaurante_id = :r AND id <> :m LIMIT 1"), de
    )
    libre = (
        await c.execute(
            text(
                "SELECT m.restaurante_id, m.id, o.usuario_id FROM mesa m JOIN operador_restaurante o "
                "USING (restaurante_id) WHERE NOT EXISTS (SELECT FROM sesion_grupal g WHERE "
                "g.mesa_id = m.id AND g.estado <> 'cerrada') LIMIT 1"
            )
        )
    ).first()
    uid = await c.scalar(
        text("SELECT usuario_id FROM operador_restaurante WHERE restaurante_id = :r"), de
    )
    miembros = await c.scalars(
        text("SELECT id FROM miembro_sesion WHERE sesion_id = :s ORDER BY unido_en"), de
    )
    return rid, sid, mid, codigo, otra, libre, uid, miembros.all()


async def recorrer(motor, solo=None):
    """Llama a cada función de la mesa que tiene una lista fija. Cada llamada, en su transacción, que se
    deshace."""
    from app.core.seguridad import Invitado
    from app.db.models import Mesa, SesionGrupal
    from app.services import (
        analitica,
        ciclo,
        comanda,
        entrada,
        estado_mesa,
        llamadas,
        llaves,
        orden,
        sesion,
    )

    async with motor.connect() as c:
        rid, sid, mid, codigo, otra, libre, uid, (uno, dos, tres) = await _de_la_base(c)
        vivas = set(
            await c.scalars(
                text(
                    "SELECT id FROM sesion_grupal WHERE restaurante_id = :r AND estado = 'activa'"
                ),
                {"r": rid},
            )
        )
    invitado = Invitado(uno, sid, rid)
    dueno = entrada.AutorPersonal(usuario_id=uid)

    async def dar_y_usar(s):
        for llave in (
            await llaves.dar_del_personal(s, rid, mid, dueno, sesion_vista=sid),
            await llaves.dar_del_comensal(s, invitado),
        ):
            fila = await llaves.de_token(s, llave.token)
            await llaves.dador_vigente(s, fila, await s.get(SesionGrupal, sid))
        if libre is not None:
            suyo = entrada.AutorPersonal(usuario_id=libre.usuario_id)
            await llaves.dar_del_personal(
                s, libre.restaurante_id, libre.id, suyo, sesion_vista=None
            )

    async def con_flotante(s):
        for cambio in (
            "UPDATE miembro_sesion SET estado = 'flotante' WHERE id = :t",
            "UPDATE orden_personal SET estado = 'enviada', bloqueada = true WHERE miembro_id = :t",
        ):
            await s.execute(text(cambio), {"t": tres})
        await ciclo.cuentas_en_la_mesa(s, sid)
        grupal = await s.get(SesionGrupal, sid)
        await estado_mesa.evaluar_mesa(s, grupal, sesion.hora_actual(), None)

    async def en_la_mesa(s):
        grupal = await s.get(SesionGrupal, sid)
        await entrada._sin_lugar_para_otro(s, grupal, await entrada._ajustes(s, rid))
        await entrada._miembro_en_lugar(s, invitado, grupal)
        await entrada._ventana_abierta(s, grupal, sesion.hora_actual())
        await entrada._la_misma_entrada(s, sid, uno, (), await s.get(Mesa, mid), None)
        await entrada._en_otra_mesa(s, invitado, await s.get(Mesa, otra))
        await entrada._de_esta_mesa(s, invitado, mid, rid)
        await entrada._id_sesion_viva(s, mid)

    async def comandas(s):
        for estado in (None, "servida", "cancelada"):
            await comanda.comandas_pendientes(s, rid, estado)

    llamar = {
        "leer el estado": lambda s: sesion.leer_estado(s, sid),
        "unirse": lambda s: sesion.unirse(s, sid),
        "cerrar huérfanas": sesion.cerrar_huerfanas,
        "mi cuenta": lambda s: ciclo.mi_cuenta(s, invitado),
        "cerrar mi cuenta": lambda s: ciclo.cerrar_mi_cuenta(s, invitado, pendientes="descartar"),
        "cerrar las cuentas": lambda s: ciclo.cerrar_cuentas_de_la_mesa(s, rid, sid, dueno),
        "una cuenta en la mesa": con_flotante,
        "la foto del piso": lambda s: comanda.leer_foto(s, rid),
        "el detalle de la mesa": lambda s: comanda.detalle_de_mesa(s, rid, mid),
        "las comandas": comandas,
        "los teléfonos": lambda s: comanda._telefonos_en_la_mesa(s, vivas),
        "mi orden": lambda s: orden.mi_orden(s, invitado),
        "confirmar": lambda s: orden.confirmar(s, invitado),
        "ver la mesa": lambda s: entrada.ver(s, codigo, invitado),
        "en la mesa": en_la_mesa,
        "salir": lambda s: entrada.salir(s, Invitado(dos, sid, rid)),
        "la llave": dar_y_usar,
        "llamar": lambda s: llamadas.llamar(s, invitado),
        "los eventos del teléfono": lambda s: analitica._zona_del_miembro(
            s, restaurante_id=rid, sesion_id=sid, miembro_id=uno
        ),
    }
    if solo:
        llamar = {k: llamar[k] for k in ("leer el estado", "la foto del piso")}
    medidor = Medidor(motor, solo)
    for hacer in llamar.values():
        async with motor.connect() as c:
            exterior = await c.begin()
            await c.execute(text("SELECT 1"))
            async with AsyncSession(
                c, expire_on_commit=False, join_transaction_mode="create_savepoint"
            ) as s:
                try:
                    await hacer(s)
                except Exception as error:  # un 409 del servicio: lo que ya mandó cuenta
                    if type(error).__name__ != "ErrorCarta":
                        raise
            await exterior.rollback()
    return medidor


async def _las_dudas(url):
    """La consulta de las dudas de las mesas de un restaurante, en la base como está: `[ms, filas]` con el
    genérico forzado y `[ms, usó el genérico]` sin forzar."""
    motor = create_async_engine(url, poolclass=NullPool, connect_args={"statement_cache_size": 0})
    [medida] = (await recorrer(motor, "dudas_pendientes")).medidas.values()
    async with motor.connect() as c:
        filas = await c.scalar(text("SELECT reltuples FROM pg_class WHERE relname = 'duda_mesa'"))
    await motor.dispose()
    return {"generico": medida["generico"][:2], "solo": medida["solo"], "reltuples": filas}


async def _segun_las_dudas(plantilla, comensales, medidas):
    """Llena `medidas`: `{dudas guardadas/tabla analizada: {comensales: medida}}`."""
    for grupo in CON_DUDAS:
        async with base(plantilla, comensales, "uno") as url:
            puestas = 0
            for cuantas, analizada in grupo:
                puestas += await guardar_dudas(url, cuantas - puestas, analizar=analizada)
                if puestas < cuantas:
                    break  # no caben: una por mesa
                en = medidas.setdefault(f"{cuantas}/{'si' if analizada else 'no'}", {})
                en[str(comensales)] = await _las_dudas(url)


async def planes():
    """Cada consulta con una lista fija: `{consulta: {comensales/mezcla: medida}}`; y la de las dudas, según
    cuántas haya guardadas."""
    consultas, formas, con_dudas = {}, set(), {}
    with migrada() as plantilla:
        for comensales, mezcla in itertools.product(sorted(TAMANOS + FINO), MEZCLAS):
            solo = "dudas_pendientes" if comensales in FINO else None
            print(comensales, mezcla, flush=True)
            async with base(plantilla, comensales, mezcla) as url:
                motor = create_async_engine(
                    url, poolclass=NullPool, connect_args={"statement_cache_size": 0}
                )
                medidor = await recorrer(motor, solo)
                async with motor.connect() as c:
                    version = await c.scalar(text("SHOW server_version"))
                await motor.dispose()
            if mezcla == "uno":
                await _segun_las_dudas(plantilla, comensales, con_dudas)
            if not solo:
                formas |= medidor.formas
            for (archivo, funcion, f), medida in medidor.medidas.items():
                clave = f"{archivo}.{funcion}#{hashlib.sha256(f.encode()).hexdigest()[:8]}"
                datos = consultas.setdefault(
                    clave, {"listas": medida.pop("listas"), "manda": medida.pop("manda"), "en": {}}
                )
                for sobra in ("listas", "manda", "pide"):
                    medida.pop(sobra, None)
                datos["en"][f"{comensales}/{mezcla}"] = medida
    huella = hashlib.sha256("\n".join(sorted(" ".join(f) for f in formas)).encode()).hexdigest()
    return {
        "consultas": consultas,
        "con_dudas": con_dudas,
        "sentencias": len(formas),
        "huella": huella,
        "pg": version,
    }


# ---------------------------------------------------------------------------
# De punta a punta: dos workers, por HTTP, sin forzar ningún plan
# ---------------------------------------------------------------------------

# La app sin memoria de estados (cada lectura va a la base) y que al apagarse cuenta con qué plan corrió
# cada sentencia en las conexiones de su pool.
ENVOLTURA = """
import json, os
from app.db.database import engine
from app.main import app as aplicacion
from app.services import avisos, sesion

sesion.VIDA_ESTADO_SEGUNDOS = sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS = 0.0
for memoria in (sesion.cache_estados, avisos.memoria_piso):
    memoria.vida = 0.0


async def contar():
    abiertas = [await engine.connect() for _ in range(engine.pool.checkedin())]
    filas = []
    for c in abiertas:
        cruda = (await c.get_raw_connection()).driver_connection
        filas += [list(f) for f in await cruda.fetch(
            "SELECT statement, generic_plans, custom_plans FROM pg_prepared_statements")]
    for c in abiertas:
        await c.close()
    with open(os.path.join(os.environ["MEDIDA"], f"{os.getpid()}.json"), "w") as f:
        json.dump(filas, f)


async def app(scope, receive, send):
    if scope["type"] != "lifespan":
        return await aplicacion(scope, receive, send)

    async def recibir():
        mensaje = await receive()
        if mensaje["type"] == "lifespan.shutdown":
            await contar()
        return mensaje

    await aplicacion(scope, recibir, send)
"""
A_LA_VEZ = 8  # lecturas simultáneas
LECTURAS = 2000  # por ruta y ronda
RONDAS = 3  # de cada código, alternadas


def lo_de_fuera():
    """Las variables que no deben llegar a la API que se mide (correo, fotos, Sentry…): la lista es la de los
    guiones de Chromium."""
    guiones = (RAIZ / "frontend/scripts/comun.mjs").read_text(encoding="utf-8")
    lista = re.search(r"const EN_BLANCO = \[(.*?)\];", guiones, re.S)
    claves = {*re.findall(r"'([A-Z0-9_]+)'", lista[1])} if lista else set()
    if "RESEND_API_KEY" not in claves:
        sys.exit("No encuentro EN_BLANCO en frontend/scripts/comun.mjs.")
    return claves | {k for k in os.environ if k.startswith("CLOUDFLARE_")}


def entorno_de_la_api(codigo, url, carpeta):
    """Lo de fuera va **vacío, no borrado**: `Settings` lee `.env` para toda variable que falte."""
    return (
        os.environ
        | dict.fromkeys(lo_de_fuera(), "")
        | {
            "SECRETO_DEL_BORDE": os.environ.get("SECRETO_DEL_BORDE", ""),  # lo puso `--rutas`
            "DATABASE_URL": url.render_as_string(hide_password=False),
            "PYTHONPATH": str(codigo),
            "MEDIDA": str(carpeta),
            "DOMINIO": "localhost",
            "DOMINIO_PANEL": "panel.localhost",
        }
    )


@contextlib.asynccontextmanager
async def servidor(codigo, url):
    """uvicorn con dos workers del código de `codigo`. Regresa su dirección y la carpeta con sus cuentas."""
    with tempfile.TemporaryDirectory() as carpeta:
        Path(carpeta, "medida.py").write_text(ENVOLTURA, encoding="utf-8")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            puerto = s.getsockname()[1]
        entorno = entorno_de_la_api(codigo, url, carpeta)
        orden = [sys.executable, "-m", "uvicorn", "medida:app", "--app-dir", carpeta]
        orden += ["--port", str(puerto), "--workers", "2", "--no-access-log"]
        # Fuera del repositorio: ninguno de los dos códigos lee un `.env`.
        proceso = subprocess.Popen(orden, cwd=carpeta, env=entorno, stdout=subprocess.DEVNULL)
        try:
            raiz = f"http://localhost:{puerto}"
            async with httpx.AsyncClient() as c:
                for _ in range(200):
                    with contextlib.suppress(httpx.TransportError):
                        if (await c.get(f"{raiz}/ready")).status_code == 200:
                            break
                    await asyncio.sleep(0.1)
                else:
                    sys.exit("El servidor no arrancó.")
            yield raiz, Path(carpeta), proceso
        finally:
            if proceso.poll() is None:
                proceso.send_signal(signal.SIGTERM)
                proceso.wait(30)


async def _credenciales(url):
    """La cookie de cada comensal, y la de cada mesero con un aparato de su restaurante."""
    from app.core.seguridad import (
        CredencialPersonal,
        Invitado,
        emitir_token_invitado,
        emitir_token_personal,
    )
    from tests.aparato_pruebas import autorizar, galleta

    motor = create_async_engine(url, poolclass=NullPool)
    async with AsyncSession(motor, expire_on_commit=False) as s:
        comensales = [
            f"carta_invitado={emitir_token_invitado(Invitado(*f))}"
            for f in await s.execute(
                text(
                    "SELECT m.id, m.sesion_id, g.restaurante_id FROM miembro_sesion m "
                    "JOIN sesion_grupal g ON g.id = m.sesion_id WHERE g.estado = 'activa'"
                )
            )
        ]
        meseros, ahora = [], await s.scalar(text("SELECT clock_timestamp()"))
        for pid, rid in (
            await s.execute(text("SELECT id, restaurante_id FROM personal_restaurante"))
        ).all():
            aparato, valor = await autorizar(s, rid)
            token = emitir_token_personal(CredencialPersonal(pid, rid, ahora, aparato.id))
            meseros.append(f"carta_personal={token}; {galleta(valor)}")
    await motor.dispose()
    return {"GET /p/sesion": comensales, "GET /op/mesas": meseros}


async def _pedir(raiz, ruta, cookies):
    """`LECTURAS` de una ruta, `A_LA_VEZ`, cada una de una persona distinta: los milisegundos de cada una, y
    cuántas contestó cada worker. Cada lectura abre su conexión: con ocho fijas, el reparto entre los dos
    workers puede salir disparejo."""
    tiempos, workers, turno = [], Counter(), itertools.count()
    camino = "/api/v1" + ruta.removeprefix("GET ")
    sin_guardar = httpx.Limits(max_keepalive_connections=0)
    async with httpx.AsyncClient(base_url=raiz, timeout=60, limits=sin_guardar) as cliente:

        async def persona():
            while (n := next(turno)) < LECTURAS:
                quien = n % len(cookies)
                cabeceras = {
                    "Cookie": cookies[quien],
                    "X-Carta-Borde": os.environ["SECRETO_DEL_BORDE"],
                    "CF-Connecting-IP": f"198.51.100.{quien % 250 + 1}",
                }
                empezo = time.perf_counter()
                respuesta = await cliente.get(camino, headers=cabeceras)
                tiempos.append((time.perf_counter() - empezo) * 1000)
                workers[respuesta.headers["X-Carta-Worker"]] += 1
                if respuesta.status_code != 200:
                    sys.exit(f"{ruta}: {respuesta.status_code} {respuesta.text[:200]}")

        await asyncio.gather(*(persona() for _ in range(A_LA_VEZ)))
    return tiempos, workers


async def rutas():
    medidas = {}
    with migrada() as plantilla:
        for mezcla in ("uno", "historial"):
            comensales = 300 if mezcla == "uno" else 30000
            async with base(plantilla, comensales, mezcla) as url:
                cookies = await _credenciales(url)
                for _ronda, (cual, codigo) in itertools.product(
                    range(RONDAS), (("antes", ANTES), ("hoy", RAIZ))
                ):
                    for ruta in cookies:
                        async with servidor(codigo, url) as (raiz, carpeta, proceso):
                            tiempos, workers = await _pedir(raiz, ruta, cookies[ruta])
                            proceso.send_signal(signal.SIGTERM)
                            proceso.wait(30)
                            planes = [
                                f for a in carpeta.glob("*.json") for f in json.loads(a.read_text())
                            ]
                        dudas = [f for f in planes if "duda_mesa" in f[0]]
                        medida = {
                            "p50": round(statistics.median(tiempos), 1),
                            "p95": round(statistics.quantiles(tiempos, n=20)[-1], 1),
                            "dudas_genericas": sum(f[1] for f in dudas),
                            "dudas": sum(f[1] + f[2] for f in dudas),
                            "un_worker": round(100 * max(workers.values()) / LECTURAS),
                        }
                        print(comensales, mezcla, cual, ruta, medida, flush=True)
                        en = medidas.setdefault(f"{comensales}/{mezcla}", {})
                        en.setdefault(ruta, {}).setdefault(cual, []).append(medida)
    return {"a_la_vez": A_LA_VEZ, "lecturas": LECTURAS, "nucleos": os.cpu_count(), "en": medidas}


# ---------------------------------------------------------------------------
# El informe
# ---------------------------------------------------------------------------


# Dónde se ve cada lista: la función que manda la sentencia, si no es la que la escribe.
QUIEN_LA_MANDA = {("comanda", "_sql_duenos"): "leer_foto"}
TABLAS = {
    "SesionGrupal": "sesion_grupal",
    "MiembroSesion": "miembro_sesion",
    "OrdenPersonal": "orden_personal",
    "OperadorRestaurante": "operador_restaurante",
    "Comanda": "comanda",
    "LlaveMesa": "llave_mesa",
}
NOMBRES = {
    "uno": "un estado",
    "dos": "dos estados",
    "historial": "con historial",
}


def _base(clave):
    comensales, mezcla = clave.split("/")
    return f"{int(comensales):,}, {NOMBRES[mezcla]}"


def de_mas(medida):
    """Lo que el plan genérico cuesta de más con las listas como parámetros: `(ms, filas, índices perdidos)`."""
    como_va, escrita = medida["generico"], medida["escrita"]
    perdidos = sorted({*escrita[2]} - {*como_va[2]})
    return como_va[0] - escrita[0], como_va[1] - escrita[1], perdidos


def empeora(consulta):
    return any(
        ms >= DE_MAS_MS or (perdidos and filas >= DE_MAS_FILAS)
        for ms, filas, perdidos in map(de_mas, consulta["en"].values())
    )


def comprobar(antes, hoy):
    """Lo que el informe afirma. Si algo no se cumple, no se escribe."""
    if (antes["sentencias"], antes["huella"]) != (hoy["sentencias"], hoy["huella"]):
        sys.exit("Alguna sentencia cambió en algo más que en cómo van sus listas.")
    a, h = antes["consultas"], hoy["consultas"]
    cambian = {k for k in a if a[k]["manda"] and not h[k]["manda"]}
    por_criterio = {k for k in a if a[k]["manda"] and empeora(a[k])}
    if cambian != por_criterio:
        sys.exit(f"No cambian las que dice el criterio: {sorted(cambian ^ por_criterio)}")
    if peores := [k for k in h if h[k]["manda"] and empeora(h[k])]:
        sys.exit(f"Se quedan como parámetro y empeoran: {peores}")
    return cambian


def las_que_se_quedan(hoy):
    """`(función, condición, motivo, medida más distinta, su base)` de cada excepción escrita."""
    filas, vistas = [], set()
    for (archivo, funcion, columna, operador), (_, motivo) in SE_QUEDAN.items():
        manda = QUIEN_LA_MANDA.get((archivo, funcion), funcion)
        tabla, campo = columna.split(".")
        lista = f"{TABLAS[tabla]}.{campo} {'NOT IN' if operador == '!=' else operador}"
        suyas = [
            k
            for k, q in hoy["consultas"].items()
            if q["manda"] and k.startswith(f"{archivo}.{manda}#") and lista in q["listas"]
        ]
        if not suyas:
            sys.exit(f"Sin medir: {archivo}.{funcion} · {lista}")
        vistas |= {*suyas}
        medidas = [(b, m) for k in suyas for b, m in hoy["consultas"][k]["en"].items()]
        cual, peor = max(medidas, key=lambda par: (de_mas(par[1])[1], de_mas(par[1])[0]))
        filas.append((f"{archivo}.{funcion}", f"{columna} {operador}", motivo, peor, cual))
    if sueltas := {k for k, q in hoy["consultas"].items() if q["manda"]} - vistas:
        sys.exit(f"Medidas y sin motivo escrito: {sorted(sueltas)}")
    return filas


def _rondas(medidas, que):
    valores = [m[que] for m in medidas]
    return f"{statistics.median(valores):.0f} ms ({min(valores):.0f}–{max(valores):.0f})"


def ms(valor):
    return f"{valor:.2f} ms"


def segun_las_dudas(antes, hoy):
    """La tabla de lo que cuesta la consulta según cuántas dudas haya guardadas, sin forzar el plan."""
    lineas = [
        "",
        "**Según cuántas dudas haya guardadas** (una por mesa como mucho, la mitad resueltas), con todos los comensales en un "
        "estado y **sin forzar el plan**: planear más ejecutar, en la base donde el código de antes tarda más.",
        "",
        "| Dudas guardadas | `duda_mesa` | Lo peor, antes | Hoy, en esa base | Antes cuesta 1 ms de más o más |",
        "|---|---|---|---|---|",
    ]
    for caso, en in sorted(antes.items(), key=lambda par: (int(par[0].split("/")[0]), par[0])):
        cuantas, analizada = caso.split("/")
        peor = max(en, key=lambda n: en[n]["solo"][0])
        caras = sorted(int(n) for n in en if en[n]["solo"][0] - hoy[caso][n]["solo"][0] >= 1)
        nunca = {m["reltuples"] for m in en.values()} == {-1}
        if nunca == (analizada == "si"):
            sys.exit(f"La tabla de las dudas no quedó como se dice: {caso}")
        lineas.append(
            f"| {int(cuantas):,} | {'nunca analizada' if nunca else 'analizada'} | {ms(en[peor]['solo'][0])} ({int(peor):,}) "
            f"| {ms(hoy[caso][peor]['solo'][0])} | {f'de {caras[0]:,} a {caras[-1]:,} comensales' if caras else 'en ninguna'} |"
        )
    vacia = max(m["solo"][0] for m in antes["0/si"].values())
    lineas += [
        "",
        f"**Para repetir la medida, no toques `duda_mesa`:** con un `VACUUM` de la tabla vacía, el código de antes ya no cruza y no pasa de "
        f"{ms(vacia)} en ningún tamaño. No es que el arreglo sobre: una base donde nadie ha guardado una duda está sin analizar, porque "
        "`autovacuum` no se despierta por una tabla sin cambios.",
    ]
    return lineas


def donde_no_ayuda(a, h, cambiadas):
    """De las que cambian, dónde hoy PostgreSQL sigue sin su índice o lee más que antes, con el genérico."""
    lineas = ["", "**Dónde no ayuda:**", ""]
    [huerfanas] = [k for k in cambiadas if k.startswith("sesion.cerrar_huerfanas#")]
    sin_indice = {b: m["generico"] for b, m in h[huerfanas]["en"].items() if not m["generico"][2]}
    b, (cuanto, filas, *_) = max(sin_indice.items(), key=lambda par: par[1][1])
    lineas.append(
        f"- `sesion.cerrar_huerfanas` usa su índice en {len(h[huerfanas]['en']) - len(sin_indice)} de las {len(h[huerfanas]['en'])} bases. En las demás lee tablas "
        f"enteras, como antes: lo peor, {ms(cuanto)} y {filas:,} filas con {_base(b)}. Su prueba le quita a PostgreSQL dos caminos "
        "(`seqscan` e `indexscan`) para ver que *puede* usarlo, no que lo elija."
    )
    for k in cambiadas:
        mas = [
            (es[0] - era[0], b, era, es)
            for b, m in h[k]["en"].items()
            for era, es in [(a[k]["en"][b]["generico"], m["generico"])]
            if es[1] - era[1] >= DE_MAS_FILAS
        ]
        if not mas:
            continue
        _, b, era, es = max(mas)
        tamanos = sorted({int(donde.split("/")[0]) for _, donde, *_ in mas})
        entre = f"{tamanos[0]:,}" if len(tamanos) == 1 else f"de {tamanos[0]:,} a {tamanos[-1]:,}"
        condiciones = ", ".join(f"`{x}`" for x in a[k]["listas"])
        entera = "; lee entera `sesion_grupal`" if "sesion_grupal" in es[3] else ""
        lineas.append(
            f"- `{k.split('#')[0]}` ({condiciones}) lee hoy más filas que antes en {len(mas)} de las {len(h[k]['en'])} bases ({entre} comensales{entera}). "
            f"La mayor diferencia de tiempo, con {_base(b)}: {ms(era[0])} y {era[1]:,} filas → {ms(es[0])} y {es[1]:,}. Se queda como está."
        )
    return lineas


def escribir(datos):
    antes, hoy, http = datos["planes_antes"], datos["planes_hoy"], datos["rutas"]
    cambian = comprobar(antes, hoy)
    a, h = antes["consultas"], hoy["consultas"]
    [dudas] = [k for k in cambian if k.startswith("sesion.dudas_pendientes#")]
    otras = sorted(cambian - {dudas})
    cruza = {
        int(b.split("/")[0]) for b, m in a[dudas]["en"].items() if m["generico"][1] >= DE_MAS_FILAS
    }
    entera = {int(b.split("/")[0]) for b, m in a[dudas]["en"].items() if de_mas(m)[0] >= DE_MAS_MS}
    tamanos = sorted({int(b.split("/")[0]) for b in a[dudas]["en"]})
    ultimo = max(entera)
    siguiente = tamanos[tamanos.index(ultimo) + 1]
    peor_base, peor = max(a[dudas]["en"].items(), key=lambda par: par[1]["solo"][0])
    ahorro, ahorro_en, ahorro_base = max(
        (m["solo"][0] - h[k]["en"][b]["solo"][0], k, b)
        for k in otras
        for b, m in a[k]["en"].items()
    )

    bases = len(TAMANOS) * len(MEZCLAS)
    cortas = {k.split("#")[0]: len(q["en"]) for k, q in a.items() if len(q["en"]) < bases}
    cortas.pop("sesion.dudas_pendientes", None)
    menos = "".join(
        f"; una de `{k}` sólo en {n}, donde hay una mesa libre" for k, n in sorted(cortas.items())
    )

    def dos(m, cual="generico"):
        return f"{ms(m[cual][0])} · {m[cual][1]:,}"

    lineas = [
        "# Leer una mesa con la base casi vacía (T-4.93)",
        "",
        f"Escrito por `{Path(__file__).name}` con lo medido en `{DATOS.name}`, sobre PostgreSQL {hoy['pg'].split()[0]} en la "
        f"máquina de la sesión de nube ({http['nucleos']} núcleos). **No es Railway**, y producción corre PostgreSQL 18: "
        "sirve para comparar el antes y el después, no como latencia de producción.",
        "",
        "**Qué pasaba.** `columna.not_in(ESTADOS)` mandaba cada estado como un parámetro. Una conexión que repite la "
        "sentencia puede pasar, desde la sexta vez, al plan genérico, que se hace sin saber qué valores son. Si la columna "
        "tiene uno o dos valores distintos, PostgreSQL calcula que `NOT IN` no deja pasar a nadie y elige cruzar tablas "
        "enteras. Y sin los valores no puede usar un índice parcial que los nombra. Escritos en el SQL "
        "(`app/services/listas_fijas.py`) no pasa ninguna de las dos.",
        "",
        "## De punta a punta",
        "",
        f"uvicorn con dos workers y {http['a_la_vez']} lecturas a la vez, cada una de otra persona; {http['lecturas']:,} por "
        f"ruta y ronda, {RONDAS} rondas de cada código, alternadas. **Sin forzar ningún plan.** La memoria de estados y la del "
        "piso van sin vida para que cada lectura llegue a la base; en producción esa memoria evita parte de ellas (cuántas, "
        "no se midió). Cada celda es la mediana de las rondas (y entre cuáles quedaron). La última columna es de la consulta "
        "de las dudas: cuántas ejecuciones usaron el plan genérico, de las que se pudieron contar al apagar.",
        "",
        "| Comensales en la base | Ruta | Código | Mediana | p95 | Plan genérico |",
        "|---|---|---|---|---|---|",
    ]
    for b, por_ruta in sorted(http["en"].items(), key=lambda par: int(par[0].split("/")[0])):
        for ruta, por_codigo in sorted(por_ruta.items(), reverse=True):
            for cual in ("antes", "hoy"):
                rondas = por_codigo[cual]
                genericas, todas = (sum(m[x] for m in rondas) for x in ("dudas_genericas", "dudas"))
                lineas.append(
                    f"| {_base(b)} | `{ruta}` | {cual} | {_rondas(rondas, 'p50')} | {_rondas(rondas, 'p95')} "
                    f"| {genericas:,} de {todas:,} |"
                )
    p50 = {
        (b, ruta, cual): [m["p50"] for m in rondas]
        for b, por_ruta in http["en"].items()
        for ruta, por_codigo in por_ruta.items()
        for cual, rondas in por_codigo.items()
    }
    casos = sorted({(b, ruta) for b, ruta, _ in p50}, key=lambda x: (int(x[0].split("/")[0]), x[1]))
    repartos = [
        m["un_worker"]
        for por_ruta in http["en"].values()
        for por_codigo in por_ruta.values()
        for rondas in por_codigo.values()
        for m in rondas
    ]
    disparejo = max(max(v) / min(v) for v in p50.values())
    # Baja si la peor ronda de hoy gana a la mejor de antes por más de lo que difieren dos rondas iguales.
    baja = [(b, r) for b, r in casos if max(p50[b, r, "hoy"]) * disparejo < min(p50[b, r, "antes"])]
    sin_demostrar = [x for x in casos if x not in baja]

    def nombrar(cuales):
        return " y ".join(f"`{r}` con {_base(b)}" for b, r in cuales) or "ninguna"

    lineas += [
        "",
        f"**Baja:** {nombrar(baja)}. **No se demuestra mejora:** {nombrar(sin_demostrar)}; lo que cambia es menos de lo que "
        f"difieren dos rondas del mismo código, hasta {disparejo:.1f} veces (los robots, la API y la base comparten la máquina). "
        f"El worker más cargado contestó entre {min(repartos)} y {max(repartos)} % de su ronda.",
    ]
    lineas += [
        "",
        "## Las dudas de la mesa (`sesion.dudas_pendientes`), por tamaño",
        "",
        f"`PREPARE` y `EXPLAIN (ANALYZE) EXECUTE`, mediana de {VUELTAS} vueltas: milisegundos de ejecución y filas leídas con el plan "
        "genérico forzado, antes → hoy. `duda_mesa` está vacía **y nunca analizada**, como mientras nadie guarde una duda; más abajo, con otras.",
        "",
        "| Comensales en la base | " + " | ".join(n.capitalize() for n in NOMBRES.values()) + " |",
        "|---|---|---|---|",
    ]
    for comensales in tamanos:
        celdas = []
        for mezcla in MEZCLAS:
            b = f"{comensales}/{mezcla}"
            celdas.append(f"{dos(a[dudas]['en'][b])} → {dos(h[dudas]['en'][b])}")
        lineas.append(f"| {comensales:,} | " + " | ".join(celdas) + " |")
    lineas += [
        "",
        f"**Dónde deja de pasar, sin dudas guardadas o con unas pocas:** con {ultimo:,} comensales todavía cruza a todos con todos y con {siguiente:,} ya no; hasta "
        f"{max(cruza):,} sigue leyendo la tabla entera una vez. Sin forzar nada, PostgreSQL elige ese mismo plan por sí solo: lo peor, planear más ejecutar, es "
        f"{ms(peor['solo'][0])} con {_base(peor_base)}, y hoy {ms(h[dudas]['en'][peor_base]['solo'][0])}. Con historial (los seis estados en la "
        "tabla) no pasa en ningún tamaño medido.",
        *segun_las_dudas(antes["con_dudas"], hoy["con_dudas"]),
        "",
        "## Las demás que cambian",
        "",
        f"Se recorrieron las {len(a)} consultas con listas fijas que mandan las funciones de la mesa, en {bases} bases ({len(TAMANOS)} tamaños y tres "
        f"mezclas){menos}. "
        f"Cambia la que, en alguna base y con el plan genérico, tarda {DE_MAS_MS:.0f} ms de más, o pierde un índice parcial y lee "
        f"{DE_MAS_FILAS} filas de más. Se enseña la base con más diferencia de filas.",
        "",
        "| Consulta | Base | Antes (forzado) | Hoy (forzado) | Sin forzar: antes → hoy | Índice que vuelve a usar |",
        "|---|---|---|---|---|---|",
    ]
    for k in otras:
        b, m = max(a[k]["en"].items(), key=lambda par: de_mas(par[1])[1])
        n = h[k]["en"][b]
        vuelve = ", ".join(f"`{i}`" for i in sorted({*n["generico"][2]} - {*m["generico"][2]}))
        listas = ", ".join(f"`{x}`" for x in a[k]["listas"])
        lineas.append(
            f"| `{k.split('#')[0]}` · {listas} | {_base(b)} | {dos(m)} | {dos(n)} "
            f"| {ms(m['solo'][0])} → {ms(n['solo'][0])} | {vuelve or 'ninguno'} |"
        )
    lineas += [
        "",
        f"**Aquí se gana poco.** Sin forzar, PostgreSQL casi siempre se da cuenta de que el genérico sale caro y vuelve a planear "
        f"en cada llamada: lo que se quita es ese trabajo. La mayor diferencia es de {ms(ahorro)} (`{ahorro_en.split('#')[0]}`, {_base(ahorro_base)}). "
        "`sesion.cerrar_huerfanas` corre cada cinco minutos, no en cada lectura. Lo que de verdad pesaba era la consulta de las dudas.",
        *donde_no_ayuda(a, h, otras),
        "",
        "## Las que se quedan como parámetro",
        "",
        "Milisegundos y filas con el plan genérico forzado, como van y escritas en el SQL, en la base con más diferencia. La "
        "regla (`tests/unit/test_listas_fijas.py`) falla si entra otra sin su motivo.",
        "",
        "| Función | Condición | Como va | Escrita | Base | Por qué se queda |",
        "|---|---|---|---|---|---|",
    ]
    for funcion, condicion, motivo, m, b in las_que_se_quedan(hoy):
        lineas.append(
            f"| `{funcion}` | `{condicion}` | {dos(m)} | {dos(m, 'escrita')} | {_base(b)} | {motivo} |"
        )
    escritas = sum(s.escrita for s in del_codigo())
    lineas += [
        "",
        "## Qué no cambió",
        "",
        f"- Las {hoy['sentencias']} sentencias distintas que mandan esas funciones, con sus candados, son las mismas antes y después salvo por "
        "cómo van las listas: el generador compara los dos conjuntos y no escribe este informe si alguna difiere. Hoy hay "
        f"{escritas} listas escritas en el SQL.",
        "- Lo que contesta cada consulta cambiada lo fija `tests/integration/test_dudas_y_listas_fijas.py`, con todos los estados y otro restaurante al lado.",
        "- Una lista de ids sigue siendo un parámetro, y también `?estado=` de las comandas, que llega en la petición.",
        "",
        "## Qué no cubre",
        "",
        f"- **Otras {sum(n for n, _ in FUERA_DE_LA_MESA.values())} condiciones con una lista fija no corren en la mesa** (bajas, correos, importaciones, resumen del panel): la regla las ve y "
        "tienen su motivo en `FUERA_DE_LA_MESA`, pero **aquí no se midieron**.",
        "- **La regla no ve `==` con un valor fijo**, que también va como parámetro y deja al plan genérico sin su índice parcial: "
        '`ItemOrden.estado == "vigente"` en la foto del piso, `alertas.comandas_sin_atender`, `procesador.tomar`, `bajas.py` y `?estado=abierta`. '
        "No se cambiaron ni se midieron aquí. Las demás formas que no ve están en el docstring de `tests/listas_fijas_pruebas.py`.",
        "",
    ]
    INFORME.write_text("\n".join(lineas), encoding="utf-8")


if __name__ == "__main__":
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument("--planes", action="store_true")
    a.add_argument("--rutas", action="store_true")
    a.add_argument("--antes", metavar="CARPETA")
    n = a.parse_args()
    datos = json.loads(DATOS.read_text(encoding="utf-8")) if DATOS.exists() else {}
    if n.planes or n.rutas:
        exigir_local(SERVIDOR, ENTORNO)
    if n.planes:
        datos["planes_antes" if n.antes else "planes_hoy"] = asyncio.run(planes())
    if n.rutas:
        if not n.antes:
            sys.exit("--rutas compara dos códigos: di dónde está el de antes con --antes.")
        datos["rutas"] = asyncio.run(rutas())
    if n.planes or n.rutas:
        DATOS.write_text(json.dumps(datos, ensure_ascii=False, sort_keys=True) + "\n", "utf-8")
    elif {"planes_antes", "planes_hoy", "rutas"} <= datos.keys():
        escribir(datos)
    else:
        sys.exit("Falta medir: `--planes --antes X`, `--planes` y `--rutas --antes X`.")
