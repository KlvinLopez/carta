"""Una base casi vacía, llena por SQL, y el plan que PostgreSQL le hace a una sentencia en ella (T-4.93).

Lo comparten la prueba (`tests/integration/test_dudas_y_listas_fijas.py`) y el generador del informe
(`docs/plan/perf/2026-12-25-plan-con-la-base-chica.py`). El plan se mira con `PREPARE` y `EXPLAIN
EXECUTE`, como manda asyncpg cada sentencia: un `EXPLAIN` con los parámetros enlazados se planea siempre
con sus valores puestos y no enseña el plan genérico.
"""

from __future__ import annotations

import itertools
import json
import statistics
import sys
from collections.abc import Iterator, Sequence
from typing import Any

from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

# Los de `tests/bd_pruebas.py`, que no se importa aquí: carga `app`, y el generador elige de qué checkout.
SERVIDORES_LOCALES = frozenset({"localhost", "127.0.0.1", "::1", "db", "postgres"})


def exigir_local(url: str | URL, entorno: str) -> None:
    """Aquí se crean, llenan y quitan bases: sólo en un servidor de esta máquina. Si no, sale con 2 antes de
    conectarse. Una URL con consulta (`?host=…`) puede llevar a otro servidor que el que se lee."""
    url = make_url(url)
    if url.host not in SERVIDORES_LOCALES:
        por_que = f"{url.host!r} no es un servidor de esta máquina"
    elif url.query:
        por_que = "la dirección de la base trae consulta (`?…`)"
    elif entorno not in ("desarrollo", "pruebas"):
        por_que = f"ENTORNO={entorno}"
    else:
        return
    print(f"Me niego a llenar una base: {por_que}.", file=sys.stderr)
    sys.exit(2)


# Tres comensales por mesa y diez mesas por restaurante. `uno`: la primera hora de la primera noche, todos
# en el mismo estado. `dos`: la mitad de las mesas ya se cerró, pagada. `historial`: dieciocho mesas
# vivas como mucho, dos libres y lo demás de otras noches, con todos los estados. Los disparadores corren: una
# orden se confirma después de tener sus ítems (INV-3).
SIEMBRA = """
CREATE TEMP TABLE s AS
  SELECT gen_random_uuid() AS id, k, {viva} AS viva, {lugar} AS puesto FROM generate_series(0, {sesiones} - 1) k;
CREATE TEMP TABLE r AS SELECT gen_random_uuid() AS id, n FROM generate_series(0, {restaurantes} - 1) n;
INSERT INTO restaurante (id, nombre, slug, variante_entrada)
  SELECT id, 'La nueva ' || n, 'la-nueva-' || n, 'comoda' FROM r;
INSERT INTO usuario (firebase_uid, provider, nombre_display)
  SELECT 'uid-' || n, 'google', 'Dueño ' || n FROM r;
INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol)
  SELECT u.id, r.id, 'propietario' FROM r JOIN usuario u ON u.firebase_uid = 'uid-' || n;
INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash, sesiones_desde)
  SELECT r.id, 'Mesero ' || i, '$argon2id$', now() - interval '1 day' FROM r, generate_series(1, 3) i;
INSERT INTO categoria_menu (restaurante_id, nombre) SELECT id, 'Tacos' FROM r;
INSERT INTO platillo (restaurante_id, categoria_id, nombre, precio)
  SELECT c.restaurante_id, c.id, 'Platillo ' || i, 60 FROM categoria_menu c, generate_series(1, 20) i;
CREATE TEMP TABLE m AS SELECT gen_random_uuid() AS id, r.id AS restaurante_id, r.n * 10 + i AS puesto, i
  FROM r, generate_series(0, 9) i;
INSERT INTO mesa (id, restaurante_id, numero, codigo_publico)
  SELECT id, restaurante_id, i + 1, replace(gen_random_uuid()::text, '-', '') FROM m;
INSERT INTO sesion_grupal (id, mesa_id, restaurante_id, estado, inicio, fin, ultima_actividad_en)
  SELECT s.id, m.id, m.restaurante_id, CASE WHEN viva THEN 'activa' ELSE 'cerrada' END,
         now() - CASE WHEN viva THEN interval '5 min' ELSE k * interval '1 hour' + interval '1 day' END,
         CASE WHEN NOT viva THEN now() - k * interval '1 hour' - interval '22 hours' END, now()
  FROM s JOIN m USING (puesto) ORDER BY k DESC;
CREATE TEMP TABLE c AS
  SELECT gen_random_uuid() AS id, sesion_id, viva, k * 3 + i AS k, i, {estado} AS estado
  FROM (SELECT s.id AS sesion_id, viva, k, i, k * 3 + i AS q FROM s, generate_series(0, 2) i) t;
INSERT INTO miembro_sesion (id, sesion_id, alias, color_avatar, rol, estado, unido_en, retirado_en,
                            cuenta_cerrada_en, pago_validado_en)
  SELECT id, sesion_id, 'Comensal ' || i, '#B8860B', CASE i WHEN 0 THEN 'host' ELSE 'miembro' END, estado,
         now() - interval '4 min' + i * interval '10 s', CASE WHEN estado = 'retirado' THEN now() END,
         CASE WHEN estado IN ('cuenta_cerrada', 'pagada') THEN now() END,
         CASE WHEN estado = 'pagada' THEN now() END
  FROM c ORDER BY k DESC;
CREATE TEMP TABLE o AS
  SELECT gen_random_uuid() AS id, sesion_id, c.id AS miembro_id, viva, k, e.estado
  FROM c, LATERAL (SELECT CASE WHEN viva THEN {orden_viva} ELSE 'enviada' END
                   UNION ALL SELECT 'enviada' WHERE viva AND {con_ronda}) e (estado);
CREATE TEMP TABLE i AS
  SELECT gen_random_uuid() AS id, o.id AS orden_id, o.sesion_id, o.miembro_id, p.id AS platillo_id, k,
         {cancelado} AS cancelado, op.usuario_id AS dueno
  FROM o CROSS JOIN generate_series(1, 2) n JOIN sesion_grupal g ON g.id = o.sesion_id
  JOIN operador_restaurante op USING (restaurante_id)
  JOIN platillo p ON p.restaurante_id = g.restaurante_id AND p.nombre = 'Platillo ' || (1 + (k * 2 + n) % 20);
{ordenes}INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, estado, creada_en, atendida_en, servida_en)
  SELECT g.restaurante_id, g.mesa_id, g.id, e.estado, g.inicio,
         CASE WHEN e.estado <> 'abierta' THEN g.inicio + interval '1 min' END,
         CASE WHEN e.estado = 'servida' THEN g.inicio + interval '2 min' END
  FROM s JOIN sesion_grupal g USING (id),
       LATERAL (SELECT (CASE WHEN NOT viva THEN 'servida' WHEN k % 2 = 0 THEN 'abierta' ELSE 'atendida' END
                       )::estado_comanda AS estado) e
  WHERE EXISTS (SELECT FROM o WHERE o.sesion_id = s.id AND o.estado = 'enviada') ORDER BY k DESC;
INSERT INTO comanda_orden (comanda_id, orden_id)
  SELECT comanda.id, o.id FROM o JOIN comanda USING (sesion_id) WHERE o.estado = 'enviada';
INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, atendida_en)
  SELECT restaurante_id, mesa_id, g.id, CASE WHEN NOT viva THEN g.fin END
  FROM s JOIN sesion_grupal g USING (id) WHERE k % 5 = 0;
INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, usuario_id, miembro_id, cifras_hash,
                        token_hash, cupo, creada_en, vence_en, sustituida_en)
  SELECT g.restaurante_id, g.mesa_id, g.id, d.por, CASE d.por WHEN 'operador' THEN op.usuario_id END,
         CASE d.por WHEN 'comensal' THEN (SELECT c.id FROM c WHERE c.sesion_id = g.id AND c.i = 1) END,
         encode(sha256(gen_random_uuid()::text::bytea), 'hex'),
         encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 4, g.inicio, g.inicio + interval '10 min',
         CASE WHEN NOT viva THEN g.fin END
  FROM s JOIN sesion_grupal g USING (id) JOIN operador_restaurante op USING (restaurante_id),
       (VALUES ('operador'), ('comensal')) d (por) ORDER BY k DESC;
"""

# Las que ya se enviaron y después las vivas: una persona arma una sola a la vez, y una orden no admite
# ítems una vez confirmada (INV-3).
# Un ítem nace vigente y se cancela después, con su autor.
ORDENES = """
INSERT INTO orden_personal (id, sesion_id, miembro_id, estado, bloqueada, total)
  SELECT id, sesion_id, miembro_id, 'armando', false, 120 FROM o WHERE {cuales} ORDER BY k DESC;
INSERT INTO item_orden (id, orden_id, platillo_id, cantidad, precio_unitario, subtotal,
                        pedido_por_miembro_id)
  SELECT i.id, orden_id, platillo_id, 1, 60, 60, i.miembro_id
  FROM i JOIN o ON o.id = i.orden_id WHERE {cuales} ORDER BY i.k DESC;
INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id)
  SELECT i.id, i.sesion_id, i.miembro_id FROM i JOIN o ON o.id = i.orden_id WHERE {cuales} ORDER BY i.k DESC;
UPDATE orden_personal p SET estado = o.estado, bloqueada = true, confirmada_en = now()
  FROM o WHERE o.id = p.id AND o.estado <> 'armando' AND {cuales};
UPDATE item_orden p SET estado = 'cancelado_personal', cancelado_en = now(), cancelado_por_usuario_id = i.dueno
  FROM i JOIN o ON o.id = i.orden_id WHERE i.id = p.id AND cancelado AND o.estado = 'enviada' AND {cuales};
"""


def siembra(comensales: int, mezcla: str) -> str:
    sesiones = -(-comensales // 3)
    mitad = -(-sesiones // 2)
    vivas = {"uno": sesiones, "dos": mitad, "historial": min(18, mitad)}[mezcla]
    mesas = vivas + (2 if mezcla == "historial" else 0)  # dos libres, con su historial
    estado, orden_viva, con_ronda = {
        "uno": ("'activo'", "'armando'", "false"),
        "dos": ("CASE WHEN viva THEN 'activo' ELSE 'pagada' END", "'armando'", "false"),
        "historial": (
            """CASE WHEN viva THEN CASE q % 9 WHEN 7 THEN 'cuenta_cerrada' WHEN 8 THEN 'desconectado'
               ELSE 'activo' END ELSE CASE q % 10 WHEN 0 THEN 'retirado' WHEN 1 THEN 'flotante'
               WHEN 2 THEN 'activo' ELSE 'pagada' END END""",
            "CASE k % 3 WHEN 0 THEN 'confirmada' ELSE 'armando' END",
            "k % 2 = 0",
        ),
    }[mezcla]
    return SIEMBRA.format(
        viva=f"k < {vivas}",
        lugar=f"k % {mesas}",
        estado=estado,
        orden_viva=orden_viva,
        con_ronda=con_ronda,
        ordenes="".join(
            ORDENES.format(cuales=c) for c in ("o.estado = 'enviada'", "o.estado <> 'enviada'")
        ),
        sesiones=sesiones,
        restaurantes=max(2, -(-mesas // 10)),  # siempre con otro restaurante al lado
        cancelado="k % 15 = 0 AND n = 1" if mezcla == "historial" else "false",
    )


async def preparar(url: str | URL, comensales: int, mezcla: str) -> None:
    """Llena una base migrada y vacía, y la deja compacta y analizada. Las tablas sin filas se quedan sin
    analizar, como las deja `autovacuum`, que no se despierta por ellas."""
    from app.core.config import settings  # al llamar: el generador ya eligió de qué checkout

    exigir_local(url, settings.ENTORNO)
    motor = create_async_engine(url, poolclass=NullPool, isolation_level="AUTOCOMMIT")
    async with motor.connect() as c:
        cruda: Any = (await c.get_raw_connection()).driver_connection
        await cruda.execute(siembra(comensales, mezcla))
        # Sin las filas de antes de confirmar y de cancelar.
        await cruda.execute("VACUUM FULL orden_personal")
        await cruda.execute("VACUUM FULL item_orden")
        for (tabla,) in await cruda.fetch(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
        ):
            if await cruda.fetchval(f'SELECT EXISTS (SELECT FROM "{tabla}")'):
                await cruda.execute(f'VACUUM ANALYZE "{tabla}"')
    await motor.dispose()


async def guardar_dudas(url: str | URL, cuantas: int, *, analizar: bool) -> int:
    """Guarda `cuantas` dudas más en una base ya preparada, de una por mesa y la mitad resueltas, o las que
    quepan; y deja la tabla analizada o como la deja `autovacuum`, que no se despierta con menos de 50."""
    motor = create_async_engine(url, poolclass=NullPool, isolation_level="AUTOCOMMIT")
    async with motor.connect() as c:
        cruda: Any = (await c.get_raw_connection()).driver_connection
        guardadas: int = await cruda.fetchval(
            """WITH nuevas AS (
                 INSERT INTO duda_mesa (sesion_id, sobre_miembro_id, por_miembro_id, creada_en, resuelta_en)
                 SELECT sobre.sesion_id, sobre.id, por.id, now(),
                        CASE WHEN row_number() OVER (ORDER BY sobre.id) % 2 = 0 THEN now() END
                 FROM miembro_sesion sobre JOIN miembro_sesion por USING (sesion_id)
                 WHERE sobre.alias = 'Comensal 1' AND por.alias = 'Comensal 0'
                   AND NOT EXISTS (SELECT FROM duda_mesa d WHERE d.sobre_miembro_id = sobre.id)
                 ORDER BY sobre.id LIMIT $1 RETURNING 1)
               SELECT count(*) FROM nuevas""",
            cuantas,
        )
        if analizar:
            await cruda.execute("VACUUM ANALYZE duda_mesa")
    await motor.dispose()
    return guardadas


# ---------------------------------------------------------------------------
# El plan de una sentencia
# ---------------------------------------------------------------------------

_numero = itertools.count(1)


def literal(valor: Any) -> str:
    """Un parámetro de asyncpg escrito en el SQL (sólo para medir: nunca en `app/`)."""
    if valor is None:
        return "NULL"
    if isinstance(valor, bool | int | float):
        return str(valor)
    if isinstance(valor, list | tuple):
        return "'{" + ",".join(str(v) for v in valor) + "}'"
    return "'" + str(valor).replace("'", "''") + "'"


def _nodos(plan: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield plan
    for hijo in plan.get("Plans", []):
        yield from _nodos(hijo)


def _leer(salida: str | list[Any]) -> dict[str, Any]:
    """Lo que da `EXPLAIN (FORMAT JSON)`: SQLAlchemy ya lo entrega leído y asyncpg solo, como texto."""
    plan: dict[str, Any] = (json.loads(salida) if isinstance(salida, str) else salida)[0]
    return plan


def resumen(salida: str | list[Any]) -> dict[str, Any]:
    """De un `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`: milisegundos, bloques, filas leídas (las que pasan
    y las que se tiran), tablas recorridas enteras e índices usados."""
    plan = _leer(salida)
    nodos = list(_nodos(plan["Plan"]))
    tablas = [n for n in nodos if n.get("Relation Name") and n["Node Type"] != "ModifyTable"]
    leidas = sum(
        (
            n["Actual Rows"]
            + n.get("Rows Removed by Filter", 0)
            + n.get("Rows Removed by Index Recheck", 0)
        )
        * n["Actual Loops"]
        for n in tablas
    )
    return {
        "ms": plan["Execution Time"],
        "bloques": plan["Plan"]["Shared Hit Blocks"] + plan["Plan"]["Shared Read Blocks"],
        "filas": round(leidas),
        "enteras": sorted({n["Relation Name"] for n in tablas if n["Node Type"] == "Seq Scan"}),
        "indices": sorted({n["Index Name"] for n in nodos if n.get("Index Name")}),
    }


async def explicar(
    cruda: Any, sql: str, parametros: Sequence[Any], modo: str, vueltas: int = 1
) -> dict[str, Any]:
    """El plan de `sql` con `plan_cache_mode = modo`, sobre la conexión de asyncpg `cruda` y dentro de su
    transacción. Nada de lo que hace la sentencia se queda. Con varias vueltas, la mediana del tiempo."""
    nombre = f"medida_{next(_numero)}"
    argumentos = f"({', '.join(literal(p) for p in parametros)})" if parametros else ""
    await cruda.execute(f"PREPARE {nombre} AS {sql}")
    await cruda.execute(f"SAVEPOINT medida; SET LOCAL plan_cache_mode = {modo}")
    planes = []
    for _ in range(vueltas):
        await cruda.execute("SAVEPOINT vuelta")
        planes.append(
            resumen(
                await cruda.fetchval(
                    f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE {nombre}{argumentos}"
                )
            )
        )
        await cruda.execute("ROLLBACK TO SAVEPOINT vuelta")
    await cruda.execute(f"ROLLBACK TO SAVEPOINT medida; DEALLOCATE {nombre}")
    return planes[-1] | {"ms": round(statistics.median(p["ms"] for p in planes), 3)}


async def sin_forzar(
    cruda: Any, sql: str, parametros: Sequence[Any], vueltas: int
) -> tuple[float, bool]:
    """Lo que cuesta `sql` cuando PostgreSQL elige el plan: la mediana de planear más ejecutar después de las
    cinco primeras veces (que nunca usan el genérico), y si la última usó el genérico."""
    nombre = f"medida_{next(_numero)}"
    argumentos = f"({', '.join(literal(p) for p in parametros)})" if parametros else ""
    await cruda.execute(f"PREPARE {nombre} AS {sql}")
    tiempos = []
    for _ in range(5 + vueltas):
        await cruda.execute("SAVEPOINT vuelta")
        plan = _leer(
            await cruda.fetchval(f"EXPLAIN (ANALYZE, FORMAT JSON) EXECUTE {nombre}{argumentos}")
        )
        tiempos.append(plan["Planning Time"] + plan["Execution Time"])
        await cruda.execute("ROLLBACK TO SAVEPOINT vuelta")
    genericos: int = await cruda.fetchval(
        "SELECT generic_plans FROM pg_prepared_statements WHERE name = $1", nombre
    )
    await cruda.execute(f"DEALLOCATE {nombre}")
    return round(statistics.median(tiempos[5:]), 3), genericos >= vueltas
