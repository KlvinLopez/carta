"""Cuánto se queda tomada una mesa cuando el worker que la tenía desaparece sin avisar (T-4.94).

    python docs/plan/perf/2026-12-26-conexiones-muertas/momentos.py <ahora|commit-SHA> <mudo|drop>

- `mudo`: algo en medio sigue contestando a TCP y deja de reenviar (`tests/cable_pruebas.py`).
- `drop`: la red se traga los paquetes de esa conexión (`iptables`; pide ser root).

Tres momentos, cada uno con su mesa y a la vez: entre dos sentencias, con una sentencia corriendo y mientras
la conexión espera la mesa, que otro tiene. Desde que muere se mide cuándo la suelta la base y qué recibe
quien la toca mientras: un comensal que llama al mesero y una persona del personal que da entrada.

Corre la aplicación de ese commit en este proceso, contra la base de pruebas, y escribe un JSON en
`salidas/`. Mira `MIRA_S` segundos como mucho: lo que siga tomado se anota `null`.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
MIRA_S = 45.0
MOMENTOS = ("entre dos sentencias", "con una sentencia corriendo", "esperando la mesa")


async def medir(codigo: str, red: str) -> list[dict[str, Any]]:
    os.environ["ENTORNO"] = "pruebas"
    from app.core.config import settings
    from tests.bd_pruebas import url_de_pruebas
    from tests.cable_pruebas import cable_a
    from tests.iptables_pruebas import Red
    from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL

    settings.DOMINIO, settings.DOMINIO_PANEL = SITIO_CARTA, SITIO_PANEL
    async with cable_a(url_de_pruebas()) as cable:
        settings.DATABASE_URL = cable.url if red == "mudo" else url_de_pruebas()
        # Sólo ahora: importar cualquier `app.db` crea el motor con la URL de ese momento.
        from tests.llave_pruebas import borrar_duenos_creados

        paquetes = Red(5432) if red == "drop" else None

        def matar(puerto: int) -> None:
            if paquetes is not None:
                paquetes.tragarse(puerto)
            else:
                assert cable.matar(la_base_se_entera=False, puerto_de_la_app=puerto) == 1

        if paquetes is not None:
            paquetes.limpiar()
        try:
            return list(await asyncio.gather(*[_un_momento(m, matar) for m in MOMENTOS]))
        finally:
            if paquetes is not None:
                paquetes.limpiar()
            await asyncio.wait_for(borrar_duenos_creados(), 20)


async def _un_momento(momento: str, matar: Any) -> dict[str, Any]:
    """Con su mesa, que se borra también si la medida falla o no termina: quedarse en la base de pruebas
    pone en rojo las pruebas que cuentan restaurantes."""
    import asyncpg
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from tests.avisos_pruebas import MesaConfirmada
    from tests.bd_pruebas import url_de_pruebas
    from tests.comanda_pruebas import borrar_restaurante

    mesa = await MesaConfirmada.crear()
    pids: list[int] = []
    try:
        return await asyncio.wait_for(_medir(momento, matar, mesa, pids), MIRA_S + 30)
    finally:
        # Lo que siga vivo del lado de la base se corta: tiene la mesa tomada y no dejaría borrarla.
        directa = await asyncpg.connect(url_de_pruebas().replace("+asyncpg", ""))
        for pid in pids:
            await directa.execute("SELECT pg_terminate_backend($1)", pid)
        await directa.close()
        motor = create_async_engine(url_de_pruebas())  # ni el cable ni el pool que se midió
        await borrar_restaurante(async_sessionmaker(motor), mesa.restaurante)
        await motor.dispose()


async def _medir(momento: str, matar: Any, mesa: Any, pids: list[int]) -> dict[str, Any]:
    import asyncpg
    from sqlalchemy import text

    from app.db import async_session, engine
    from app.db.models import Restaurante
    from tests import fabricas
    from tests.avisos_pruebas import cliente_confirmado, con_cookie, entrar
    from tests.bd_pruebas import url_de_pruebas
    from tests.personal_pruebas import con_cookie_personal, token_de

    mesa_id, _ = mesa.mesas[0]
    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        personal = await token_de(s, await fabricas.crear_personal(s, restaurante))
    http = await cliente_confirmado()
    comensal = await entrar(http, mesa.codigo)
    vista = await http.get("/api/v1/p/sesion", headers=con_cookie(comensal))
    sesion_id = vista.json()["id"]
    directa = url_de_pruebas().replace("+asyncpg", "")
    mira, otro = await asyncpg.connect(directa), await asyncpg.connect(directa)
    tomar = "SELECT 1 FROM sesion_grupal WHERE id = $1 FOR UPDATE"

    async def recibe(
        metodo: str, ruta: str, cabeceras: dict[str, str], cuerpo: Any
    ) -> dict[str, Any]:
        desde = time.monotonic()
        try:
            r = await asyncio.wait_for(
                http.request(metodo, ruta, headers=cabeceras, json=cuerpo), MIRA_S
            )
        except TimeoutError:
            return {"estado": None, "codigo": None, "s": None}
        codigo = r.json()["error"]["codigo"] if r.status_code >= 400 else None
        return {"estado": r.status_code, "codigo": codigo, "s": round(time.monotonic() - desde, 1)}

    async def se_suelta(desde: float) -> float | None:
        while (pasan := time.monotonic() - desde) < MIRA_S:
            with contextlib.suppress(asyncpg.LockNotAvailableError):
                if await mira.fetchval(f"{tomar} NOWAIT", sesion_id):
                    return round(pasan, 1)
            await asyncio.sleep(0.1)
        return None

    quien = await engine.connect()
    cruda = (await quien.get_raw_connection()).driver_connection
    assert cruda is not None
    puerto = cruda._transport.get_extra_info("sockname")[1]
    pids.append(cruda.get_server_pid())
    fila = text(tomar.replace("$1", ":s"))
    suya: asyncio.Task[Any] | None = None
    if momento == "esperando la mesa":
        await otro.execute("BEGIN")
        await otro.fetchval(tomar, sesion_id)
        suya = asyncio.create_task(quien.execute(fila, {"s": sesion_id}))
    else:
        await quien.execute(fila, {"s": sesion_id})
        if momento == "con una sentencia corriendo":
            suya = asyncio.create_task(quien.execute(text("SELECT pg_sleep(1)")))
    await asyncio.sleep(0.3)
    matar(puerto)
    murio = time.monotonic()
    if momento == "esperando la mesa":
        await asyncio.sleep(0.5)
        await otro.execute("ROLLBACK")  # se la deja a quien ya no está
        await asyncio.sleep(0.1)
    with contextlib.suppress(asyncpg.LockNotAvailableError):
        assert not await mira.fetchval(f"{tomar} NOWAIT", sesion_id), "nadie tenía la mesa"
    suelta, del_comensal, del_personal = await asyncio.gather(
        se_suelta(murio),
        recibe("POST", "/api/v1/p/llamar-mesero", con_cookie(comensal), None),
        recibe(
            "POST",
            f"/api/v1/op/mesas/{mesa_id}/dar-entrada",
            con_cookie_personal(personal),
            {"sesion_id": sesion_id},
        ),
    )
    cruda.terminate()
    if suya is not None:
        with contextlib.suppress(Exception):
            await asyncio.wait_for(suya, 5)
    for c in (mira, otro):
        await c.close()
    await http.aclose()
    with contextlib.suppress(Exception):
        await quien.invalidate()
        await quien.close()
    return {
        "momento": momento,
        "suelta_s": suelta,
        "comensal": del_comensal,
        "personal": del_personal,
    }


def main() -> int:
    codigo, red = sys.argv[1:]
    if red not in ("mudo", "drop"):
        raise SystemExit(__doc__)
    commit = re.fullmatch(r"commit-([0-9a-f]{7,40})", codigo)
    with tempfile.TemporaryDirectory(prefix="carta-momentos-") as arbol:
        if commit:
            tar = subprocess.run(
                ["git", "archive", commit[1], "app"], cwd=RAIZ, check=True, capture_output=True
            )
            subprocess.run(["tar", "-x", "-C", arbol], input=tar.stdout, check=True)
        elif codigo != "ahora":
            raise SystemExit(__doc__)
        sys.path[:0] = [arbol, str(RAIZ)] if commit else [str(RAIZ)]
        momentos = asyncio.run(medir(codigo, red))
    versiones = {
        k: Path(f"/proc/sys/net/ipv4/{k}").read_text().strip()
        for k in (
            "tcp_keepalive_time",
            "tcp_keepalive_intvl",
            "tcp_keepalive_probes",
            "tcp_retries2",
        )
    }
    salida = {
        "codigo": codigo,
        "red": red,
        "mira_s": MIRA_S,
        "nucleo": versiones,
        "momentos": momentos,
    }
    (AQUI / "salidas" / f"momentos-{'antes' if commit else 'ahora'}-{red}.json").write_text(
        json.dumps(salida, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print(json.dumps(salida, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
