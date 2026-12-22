"""`EXPLAIN ANALYZE` de las consultas críticas (T-4.4): las que emiten de verdad las rutas calientes.

    ENTORNO=desarrollo DATABASE_URL=…/carta_carga_t44 \\
        uv run python -m pruebas.carga.explicar --manifiesto <manifiesto.json> --salida explicar.jsonl

Recorre, **en este proceso** (la app ASGI, con sus dependencias reales: aparato, persona, permisos,
memoria vaciada antes de cada ruta para que vaya a la base), las rutas calientes del comensal y del
personal sobre los restaurantes de carga del manifiesto (`scripts/sembrar_carga.py`), captura cada
sentencia SQL que emite cada ruta (evento `before_cursor_execute` del motor) y explica cada una con
`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` dentro de una transacción que se deshace (una escritura
explicada no deja nada; la que choca con una clave única se anota como no explicable).

Imprime una línea JSON por sentencia (ruta, resumen del SQL sin parámetros, tiempos de planeación y
de ejecución, nodos con `Seq Scan` y filas) y una final con el tamaño de la base (platillos,
sesiones, miembros, ítems, comandas). `informe.mjs` las cuenta: **ninguna consulta crítica pasa de
20 ms** (02 §10, verificación de T-4.4). Sólo contra una base local de carga (nombre con `carga`).

Con `--fase <nombre>` (T-4.30: el antes y el después de la foto del piso) las líneas salen como
`tipo: consulta_fase` y `base_fase` con su `fase` (las de T-4.4 no se cuentan dos veces) y, por
paso, una `tipo: sentencias` con las **ejecutadas** (con repeticiones) y las distintas. Con
`CARGA_RAIZ=<checkout>` la app se importa de ese checkout (el código de antes, en un
`git worktree` del commit base), como en `instrumentada.py`.
"""

from __future__ import annotations

import argparse
import asyncio
import contextvars
import hashlib
import json
import os
import re
import sys
from collections import Counter
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

if os.environ.get("CARGA_RAIZ"):
    sys.path.insert(0, str(Path(os.environ["CARGA_RAIZ"]).resolve()))

from httpx import ASGITransport, AsyncClient  # noqa: E402
from sqlalchemy import event, text  # noqa: E402

from app.core.config import settings  # noqa: E402

RUTA_ACTUAL: contextvars.ContextVar[str | None] = contextvars.ContextVar("ruta", default=None)
CAPTURADAS: dict[str, list[tuple[str, Any]]] = {}
EJECUTADAS: Counter[str] = Counter()  # por paso, con repeticiones (T-4.30)
LIMITE_MS = 20.0


def resumen_sql(sql: str) -> str:
    plano = re.sub(r"\s+", " ", sql).strip()
    return plano[:160]


def instalar_captura() -> None:
    from app.db.database import engine

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def capturar(  # noqa: PLR0913 — la firma la pone SQLAlchemy
        _conn: Any, _cursor: Any, statement: str, parameters: Any, _context: Any, executemany: bool
    ) -> None:
        ruta = RUTA_ACTUAL.get()
        if ruta is None or executemany:
            return
        cabeza = statement.lstrip().split(None, 1)[0].upper()
        if cabeza not in {"SELECT", "WITH", "UPDATE", "INSERT", "DELETE"}:
            return
        CAPTURADAS.setdefault(ruta, []).append((statement, parameters))
        EJECUTADAS[ruta] += 1


async def explicar(
    statement: str, parameters: Any, *, sin_secuencial: bool = False
) -> dict[str, Any]:
    """El plan de una sentencia. Con `sin_secuencial`, con `enable_seqscan = off`: si aun así
    queda un `Seq Scan`, no hay índice que la sirva; si no queda, el planificador leyó la tabla
    entera porque con la base de hoy le sale más barato (no falta un índice)."""
    from app.db.database import engine

    async with engine.connect() as conexion:
        transaccion = await conexion.begin()
        try:
            await conexion.execute(text("SET LOCAL statement_timeout = '10s'"))
            if sin_secuencial:
                await conexion.execute(text("SET LOCAL enable_seqscan = off"))
            fila = (
                await conexion.exec_driver_sql(
                    f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {statement}", parameters
                )
            ).scalar_one()
        except Exception as error:  # una clave única, un candado: se anota y se sigue
            return {"explicable": False, "error": type(error).__name__}
        finally:
            await transaccion.rollback()
    plan = (json.loads(fila) if isinstance(fila, str) else fila)[0]
    secuenciales: list[str] = []
    indices: list[str] = []
    filas_max = 0

    def recorrer(nodo: dict[str, Any]) -> None:
        nonlocal filas_max
        if nodo.get("Node Type") == "Seq Scan":
            secuenciales.append(f"{nodo.get('Relation Name')}:{nodo.get('Actual Rows')}")
        if nodo.get("Index Name") and nodo["Index Name"] not in indices:
            indices.append(nodo["Index Name"])
        filas_max = max(filas_max, int(nodo.get("Actual Rows", 0) or 0))
        for hijo in nodo.get("Plans", []):
            recorrer(hijo)

    recorrer(plan["Plan"])
    resultado: dict[str, Any] = {
        "explicable": True,
        "planeacion_ms": round(plan.get("Planning Time", 0.0), 3),
        "ejecucion_ms": round(plan.get("Execution Time", 0.0), 3),
        "nodo": plan["Plan"].get("Node Type"),
        "seq_scan": secuenciales,
        "indices": indices,
        "filas_max": filas_max,
        "bloques_leidos": plan["Plan"].get("Shared Read Blocks", 0),
    }
    if secuenciales and not sin_secuencial:
        otro = await explicar(statement, parameters, sin_secuencial=True)
        if otro.get("explicable"):
            resultado["seq_scan_sin_opcion"] = otro["seq_scan"]  # los que no tienen índice
            resultado["indices_sin_secuencial"] = otro["indices"]
            resultado["ejecucion_ms_con_indices"] = otro["ejecucion_ms"]
    return resultado


async def correr(manifiesto: dict[str, Any]) -> list[dict[str, Any]]:
    from app.main import app
    from app.services import avisos, cache_menu
    from app.services import sesion as servicio_sesion

    instalar_captura()
    transporte = ASGITransport(app=app, raise_app_exceptions=False)
    grande = max(manifiesto["restaurantes"], key=lambda r: len(r["mesas"]))
    piso = min(manifiesto["restaurantes"], key=lambda r: (len(r["mesas"]) < 6, len(r["mesas"])))

    def vaciar() -> None:
        servicio_sesion.cache_estados.vaciar()
        avisos.memoria_piso.vaciar()
        cache_menu.cache_menu.vaciar()

    async with AsyncClient(transport=transporte, base_url="http://localhost") as http:
        cookies_staff: dict[str, str] = {}

        async def paso(nombre: str, hacer: Callable[[], Awaitable[Any]]) -> Any:
            vaciar()
            ficha = RUTA_ACTUAL.set(nombre)
            try:
                return await hacer()
            finally:
                RUTA_ACTUAL.reset(ficha)

        async def entrar_staff(r: dict[str, Any]) -> dict[str, str]:
            persona = r["personal"][0]
            res = await http.post(
                "/api/v1/op/entrar",
                json={"slug": r["slug"], "personal_id": persona["id"], "pin": persona["pin"]},
                cookies={"carta_aparato": r["aparato"]},
            )
            assert res.status_code == 200, res.text
            return {"carta_aparato": r["aparato"], "carta_personal": res.cookies["carta_personal"]}

        cookies_staff = await paso("POST /op/entrar", lambda: entrar_staff(grande))
        mesa = grande["mesas"][0]

        async def dar() -> str:
            res = await http.post(
                f"/api/v1/op/mesas/{mesa['id']}/dar-entrada",
                json={"sesion_id": None},
                cookies=cookies_staff,
            )
            assert res.status_code == 201, res.text
            return str(res.json()["enlace"].split("#")[1])

        llave = await paso("POST /op/mesas/{id}/dar-entrada", dar)
        await paso(
            "POST /p/mesa/ver",
            lambda: http.post("/api/v1/p/mesa/ver", json={"codigo_mesa": mesa["codigo"]}),
        )
        menu = await paso(
            "GET /p/menu/{slug}", lambda: http.get(f"/api/v1/p/menu/{grande['slug']}")
        )
        platillo = menu.json()["categorias"][0]["platillos"][0]["id"]
        entrada = await paso(
            "POST /p/sesion/entrar",
            lambda: http.post("/api/v1/p/sesion/entrar", json={"llave": llave}),
        )
        assert entrada.status_code == 200, entrada.text
        comensal = {"carta_invitado": entrada.cookies["carta_invitado"]}
        await paso("GET /p/sesion", lambda: http.get("/api/v1/p/sesion", cookies=comensal))
        item = await paso(
            "POST /p/orden/items",
            lambda: http.post(
                "/api/v1/p/orden/items",
                json={"platillo_id": platillo, "cantidad": 1},
                cookies=comensal,
            ),
        )
        item_id = item.json()["items"][0]["id"]
        await paso(
            "PATCH /p/orden/items/{id}",
            lambda: http.patch(
                f"/api/v1/p/orden/items/{item_id}", json={"cantidad": 2}, cookies=comensal
            ),
        )
        await paso(
            "POST /p/orden/confirmar",
            lambda: http.post(
                "/api/v1/p/orden/confirmar",
                cookies=comensal,
                headers={"Idempotency-Key": f"explicar-{asyncio.get_running_loop().time()}"},
            ),
        )
        await paso(
            "POST /p/llamar-mesero",
            lambda: http.post("/api/v1/p/llamar-mesero", cookies=comensal),
        )
        await paso("GET /op/mesas", lambda: http.get("/api/v1/op/mesas", cookies=cookies_staff))
        comandas = await paso(
            "GET /op/comandas", lambda: http.get("/api/v1/op/comandas", cookies=cookies_staff)
        )

        async def vuelta() -> None:
            # Lo que hace una pantalla del personal tras cada aviso (T-3.6): las dos lecturas
            # seguidas, con la memoria vaciada sólo antes de la primera (T-4.30).
            await http.get("/api/v1/op/mesas", cookies=cookies_staff)
            await http.get("/api/v1/op/comandas", cookies=cookies_staff)

        await paso("GET /op/mesas + GET /op/comandas", vuelta)
        await paso(
            "GET /op/comandas?estado=servida",
            lambda: http.get("/api/v1/op/comandas?estado=servida", cookies=cookies_staff),
        )
        await paso(
            "GET /op/mesas/{id}",
            lambda: http.get(f"/api/v1/op/mesas/{mesa['id']}", cookies=cookies_staff),
        )
        mias = [c for c in comandas.json()["comandas"] if c["mesa_id"] == mesa["id"]]
        if mias:
            cid = mias[0]["id"]
            await paso(
                "POST /op/comandas/{id}/atender",
                lambda: http.post(f"/api/v1/op/comandas/{cid}/atender", cookies=cookies_staff),
            )
            await paso(
                "POST /op/comandas/{id}/servir",
                lambda: http.post(f"/api/v1/op/comandas/{cid}/servir", cookies=cookies_staff),
            )
        await paso(
            "POST /p/cuenta/cerrar",
            lambda: http.post(
                "/api/v1/p/cuenta/cerrar", json={"propina_centavos": 0}, cookies=comensal
            ),
        )
        # Un restaurante chico también (el de menos mesas, con al menos 6).
        cookies_chef = await entrar_staff(piso)
        await paso(
            f"GET /op/mesas ({len(piso['mesas'])} mesas)",
            lambda: http.get("/api/v1/op/mesas", cookies=cookies_chef),
        )

    # El trabajo de G1 (T-4.2): recorre `comanda` cada 5 min en el worker que tiene el candado
    # (nota de la integración de T-4.2 para T-4.4: si su plan la pone arriba, el índice parcial
    # es una migración del carril A).
    from app.db.database import async_session
    from app.services import alertas

    async def g1() -> None:
        async with async_session() as sesion:
            await alertas.comandas_sin_atender(sesion, settings.G1_UMBRAL_MINUTOS)

    ficha = RUTA_ACTUAL.set("G1 alertas.comandas_sin_atender")
    try:
        await g1()
    finally:
        RUTA_ACTUAL.reset(ficha)

    salida: list[dict[str, Any]] = []
    vistas: set[tuple[str, str]] = set()
    for ruta, sentencias in CAPTURADAS.items():
        for statement, parameters in sentencias:
            huella = hashlib.sha256(statement.encode()).hexdigest()[:12]
            if (ruta, huella) in vistas:
                continue
            vistas.add((ruta, huella))
            salida.append(
                {
                    "ruta": ruta,
                    "sql": huella,
                    "resumen": resumen_sql(statement),
                    **await explicar(statement, parameters),
                }
            )
    return salida


async def tamano() -> dict[str, int]:
    from app.db.database import engine

    async with engine.connect() as conexion:
        filas = (
            await conexion.execute(
                text(
                    "SELECT (SELECT count(*) FROM platillo), (SELECT count(*) FROM sesion_grupal), "
                    "(SELECT count(*) FROM miembro_sesion), (SELECT count(*) FROM item_orden), "
                    "(SELECT count(*) FROM comanda), (SELECT count(*) FROM mesa), "
                    "(SELECT count(*) FROM restaurante), (SELECT count(*) FROM evento_analitica)"
                )
            )
        ).one()
    claves = ("platillos", "sesiones", "miembros", "items", "comandas", "mesas", "restaurantes")
    return dict(zip((*claves, "eventos"), (int(x) for x in filas), strict=True))


async def principal(rutas: list[str], salida: str, fase: str | None = None) -> None:
    from app.db.database import close_db

    manifiesto: dict[str, Any] = {"restaurantes": []}
    for ruta in rutas:
        with open(ruta, encoding="utf-8") as archivo:
            manifiesto["restaurantes"] += json.load(archivo)["restaurantes"]
    try:
        filas = await correr(manifiesto)
        explicadas = [f for f in filas if f.get("explicable")]
        consulta = {"tipo": "consulta"} if fase is None else {"tipo": "consulta_fase", "fase": fase}
        lineas = [json.dumps({**consulta, **fila}, ensure_ascii=False) for fila in filas]
        if fase is not None:
            distintas = Counter(fila["ruta"] for fila in filas)
            lineas += [
                json.dumps(
                    {
                        "tipo": "sentencias",
                        "fase": fase,
                        "ruta": ruta,
                        "ejecutadas": EJECUTADAS[ruta],
                        "distintas": distintas[ruta],
                    },
                    ensure_ascii=False,
                )
                for ruta in EJECUTADAS
            ]
        lineas.append(
            json.dumps(
                {
                    **({"tipo": "base"} if fase is None else {"tipo": "base_fase", "fase": fase}),
                    **(await tamano()),
                    "consultas": len(filas),
                    "explicadas": len(explicadas),
                    "max_ejecucion_ms": max((f["ejecucion_ms"] for f in explicadas), default=0),
                    "limite_ms": LIMITE_MS,
                },
                ensure_ascii=False,
            )
        )
        # A un archivo: la app del proceso escribe su registro de peticiones en la salida.
        with open(salida, "w", encoding="utf-8") as archivo:
            archivo.write("\n".join(lineas) + "\n")
    finally:
        await close_db()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0] if __doc__ else None)
    p.add_argument("--manifiesto", required=True, action="append", help="uno o más")
    p.add_argument("--salida", required=True, help="las líneas JSON")
    p.add_argument("--fase", help="antes o después de un cambio (T-4.30): otro tipo de línea")
    a = p.parse_args(argv)
    base = urlsplit(settings.DATABASE_URL).path.lstrip("/")
    if settings.ENTORNO != "desarrollo" or "carga" not in base:
        print("explicar: sólo con ENTORNO=desarrollo y una base de carga.", file=sys.stderr)
        return 2
    asyncio.run(principal(a.manifiesto, a.salida, a.fase))
    return 0


if __name__ == "__main__":
    sys.exit(main())
