"""Ráfaga de `GET /op/mesas` con un aviso a mitad (ronda 1 de revisión de T-4.30, punto 1).

    CARGA_SECRETO_BORDE=… uv run python -m pruebas.carga.rafaga \\
        --base http://localhost:8000 --manifiesto /ruta/fuera/del/repo/manifiesto.json \\
        --fase despues --commit <sha> >> datos.jsonl

Sólo contra una API **local** con un worker y el pool de la aplicación (10 + 10 por omisión), sobre
la base del manifiesto de `scripts/sembrar_carga.py`. Abre `--lineas` líneas `/op/eventos` en cada
uno de dos restaurantes (así el canal del restaurante lee la foto con cada aviso) y, en cada vuelta,
manda a la vez `--simultaneas` `GET /op/mesas` al restaurante objetivo y `--vecinas` al de al lado;
a los `--aviso-ms` del arranque de la vuelta, un `pg_notify('carta_restaurante', <objetivo>)`, lo
que manda el disparador con cada escritura: la foto de la memoria deja de valer a mitad de la ráfaga
y el canal la vuelve a leer en ese momento. Entre vueltas, `--pausa-s` (más que el intervalo de
lecturas del canal por restaurante, `avisos.INTERVALO_LECTURA_RESTAURANTE_S`). Con `--enfriar`,
otro aviso al empezar cada vuelta; pero entonces el canal lee al empezar y el aviso de la mitad le
llega dentro de su intervalo, así que su lectura sale cuando la ráfaga ya terminó y no se cruza con
ella (así no se reproduce lo de abajo).

Con `--version-inventada` (T-4.87), cada lectura dice que espera una versión que nadie tiene
(`X-Carta-Version`): ninguna copia de más de 0.25 s le sirve y todas van a la base a la vez.

Con la primera versión de T-4.30, quien iba a leer se anunciaba antes de tener conexión: el canal
quedaba de líder en la cola del pool y las peticiones que ya tenían la suya lo esperaban sin
soltarla, hasta el plazo del pool (5 s) y con 503 también en el restaurante de al lado. Imprime una
línea JSON `rafaga` por fase con los estados y los tiempos de cada restaurante; el informe la lee.
Nunca imprime el manifiesto, las cookies ni el secreto del borde.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import statistics
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

import asyncpg
import httpx

RUTA_MESAS = "/api/v1/op/mesas"
RUTA_LINEA = "/api/v1/op/eventos"


def _ip(n: int) -> str:
    return f"198.18.{(n // 250) % 250}.{n % 250 + 1}"  # 198.18.0.0/15: para pruebas (RFC 2544)


class Personal:
    """Una persona con su aparato y su cookie de PIN, y su IP de prueba."""

    def __init__(self, aparato: str, n: int) -> None:
        self.cookies = {"carta_aparato": aparato}
        self.ip = _ip(n)

    def cabeceras(self, secreto: str | None) -> dict[str, str]:
        h = {"cookie": "; ".join(f"{k}={v}" for k, v in self.cookies.items())}
        if secreto:
            h["x-carta-borde"] = secreto
            h["cf-connecting-ip"] = self.ip
        return h


async def entrar(
    http: httpx.AsyncClient, restaurante: dict[str, Any], secreto: str | None, desde: int
) -> list[Personal]:
    personas = []
    for i, persona in enumerate(restaurante["personal"]):
        p = Personal(restaurante["aparato"], desde + i)
        r = await http.post(
            "/api/v1/op/entrar",
            json={"slug": restaurante["slug"], "personal_id": persona["id"], "pin": persona["pin"]},
            headers=p.cabeceras(secreto),
        )
        if r.status_code != 200:
            raise SystemExit(f"no entró el personal de {restaurante['slug']}: {r.status_code}")
        valor = r.cookies.get("carta_personal")
        if not valor:
            raise SystemExit("la respuesta de entrar no trajo la cookie del personal")
        p.cookies["carta_personal"] = valor
        personas.append(p)
    return personas


async def linea(
    http: httpx.AsyncClient, p: Personal, secreto: str | None, fin: asyncio.Event
) -> None:
    h = {**p.cabeceras(secreto), "accept": "text/event-stream"}
    h.update({"sec-fetch-site": "same-origin", "sec-fetch-mode": "cors"})
    while not fin.is_set():
        try:
            async with http.stream("GET", RUTA_LINEA, headers=h, timeout=None) as r:
                async for _ in r.aiter_bytes():
                    if fin.is_set():
                        return
        except httpx.HTTPError:
            await asyncio.sleep(0.5)


async def una_lectura(
    http: httpx.AsyncClient, p: Personal, secreto: str | None, plazo: float, inventada: bool
) -> tuple[int, float]:
    h = p.cabeceras(secreto)
    if inventada:
        h["x-carta-version"] = f'"{secrets.token_hex(16)}"'
    t = time.perf_counter()
    try:
        r = await http.get(RUTA_MESAS, headers=h, timeout=plazo)
        estado = r.status_code
    except httpx.TimeoutException:
        estado = 0  # sin respuesta dentro del plazo
    return estado, (time.perf_counter() - t) * 1000


def resumen(lecturas: list[tuple[int, float]]) -> dict[str, Any]:
    ms = sorted(x for _, x in lecturas)
    p95 = ms[min(len(ms) - 1, int(round(0.95 * (len(ms) - 1))))] if ms else None
    return {
        "n": len(lecturas),
        "estados": dict(sorted(Counter(str(e) for e, _ in lecturas).items())),
        "p50_ms": round(statistics.median(ms), 1) if ms else None,
        "p95_ms": round(p95, 1) if p95 is not None else None,
        "max_ms": round(ms[-1], 1) if ms else None,
    }


async def principal(a: argparse.Namespace) -> None:
    manifiesto = json.loads(Path(a.manifiesto).read_text())
    if manifiesto.get("entorno") not in ("desarrollo", "pruebas"):
        raise SystemExit("la ráfaga sólo corre contra una base local de desarrollo o de pruebas")
    url = os.environ["DATABASE_URL"].replace("postgresql+asyncpg://", "postgresql://", 1)
    url = url.rsplit("/", 1)[0] + "/" + manifiesto["base"]
    secreto = os.environ.get("CARGA_SECRETO_BORDE") or None
    objetivo = manifiesto["restaurantes"][a.objetivo]
    vecino = manifiesto["restaurantes"][a.vecino]
    limites = httpx.Limits(max_connections=None, max_keepalive_connections=None)
    async with httpx.AsyncClient(base_url=a.base, limits=limites, timeout=a.plazo_s) as http:
        del_objetivo = await entrar(http, objetivo, secreto, 0)
        del_vecino = await entrar(http, vecino, secreto, 100)
        fin = asyncio.Event()
        lineas = [
            asyncio.create_task(linea(http, p, secreto, fin))
            for grupo in (del_objetivo, del_vecino)
            for p in (grupo * a.lineas)[: a.lineas]
        ]
        base = await asyncpg.connect(url)
        try:
            await asyncio.sleep(1.0)  # las líneas abiertas y su `hola`
            lecturas: dict[str, list[tuple[int, float]]] = {"objetivo": [], "vecino": []}
            inicio = time.perf_counter()
            for vuelta in range(a.vueltas):
                if a.enfriar:
                    await base.execute("SELECT pg_notify('carta_restaurante', $1)", objetivo["id"])
                    await base.execute("SELECT pg_notify('carta_restaurante', $1)", vecino["id"])
                tareas = [
                    asyncio.create_task(
                        una_lectura(
                            http,
                            del_objetivo[i % len(del_objetivo)],
                            secreto,
                            a.plazo_s,
                            a.version_inventada,
                        )
                    )
                    for i in range(a.simultaneas)
                ] + [
                    asyncio.create_task(
                        una_lectura(
                            http,
                            del_vecino[i % len(del_vecino)],
                            secreto,
                            a.plazo_s,
                            a.version_inventada,
                        )
                    )
                    for i in range(a.vecinas)
                ]
                await asyncio.sleep(a.aviso_ms / 1000)
                await base.execute("SELECT pg_notify('carta_restaurante', $1)", objetivo["id"])
                hechas = await asyncio.gather(*tareas)
                lecturas["objetivo"] += hechas[: a.simultaneas]
                lecturas["vecino"] += hechas[a.simultaneas :]
                print(f"vuelta {vuelta + 1}/{a.vueltas}", file=sys.stderr)
                await asyncio.sleep(a.pausa_s)
            duracion = time.perf_counter() - inicio
        finally:
            await base.close()
            fin.set()
            for t in lineas:
                t.cancel()
            await asyncio.gather(*lineas, return_exceptions=True)
    print(
        json.dumps(
            {
                "tipo": "rafaga",
                "fase": a.fase,
                "commit": a.commit,
                "simultaneas": a.simultaneas,
                "vecinas": a.vecinas,
                "vueltas": a.vueltas,
                "lineas": a.lineas,
                "aviso_ms": a.aviso_ms,
                "enfriar": a.enfriar,
                "version_inventada": a.version_inventada,
                "pausa_s": a.pausa_s,
                "plazo_s": a.plazo_s,
                "duracion_s": round(duracion, 1),
                "objetivo": resumen(lecturas["objetivo"]),
                "vecino": resumen(lecturas["vecino"]),
            },
            ensure_ascii=False,
        )
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0] if __doc__ else None)
    p.add_argument("--base", default="http://localhost:8000")
    p.add_argument("--manifiesto", required=True, help="el de sembrar_carga, fuera del repositorio")
    p.add_argument(
        "--objetivo", type=int, default=0, help="índice del restaurante en el manifiesto"
    )
    p.add_argument("--vecino", type=int, default=1, help="el de al lado, sin relación")
    p.add_argument("--simultaneas", type=int, default=40)
    p.add_argument("--vecinas", type=int, default=8)
    p.add_argument("--vueltas", type=int, default=16)
    p.add_argument("--lineas", type=int, default=6, help="líneas /op/eventos por restaurante")
    p.add_argument("--aviso-ms", type=float, default=15.0)
    p.add_argument("--pausa-s", type=float, default=2.0)
    p.add_argument("--enfriar", action="store_true", help="un aviso al empezar cada vuelta")
    p.add_argument(
        "--version-inventada", action="store_true", help="cada lectura espera una que no existe"
    )
    p.add_argument("--plazo-s", type=float, default=15.0)
    p.add_argument("--fase", required=True)
    p.add_argument("--commit", required=True)
    asyncio.run(principal(p.parse_args()))


if __name__ == "__main__":
    main()
