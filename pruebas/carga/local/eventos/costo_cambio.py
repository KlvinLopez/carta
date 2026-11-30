"""Costo de un `cambio` en el servidor (T-3.20): una lectura del estado de la mesa y el `ETag`
de cada línea, como hace `app.services.avisos.Canal` al recibir un aviso.

Sólo contra la base LOCAL (`carta_db` sembrada y con mesas de `sembrar_mesas.sh`; la medición
de líneas deja sesiones de 3 miembros). Mide CPU del proceso (no reloj de pared) por lectura,
con la memoria vacía (lo que paga el primer worker que recibe el aviso).

    uv run python pruebas/carga/local/eventos/costo_cambio.py --mesas 300 --vueltas 5
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time

from sqlalchemy import text

from app.db import async_session, close_db
from app.services import avisos
from app.services import sesion as servicio_sesion


async def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("--mesas", type=int, default=300)
    args.add_argument("--vueltas", type=int, default=5)
    opciones = args.parse_args()
    async with async_session() as sesion:
        filas = (
            await sesion.execute(
                text(
                    "SELECT s.id, s.restaurante_id, array_agg(m.id) FROM sesion_grupal s "
                    "JOIN miembro_sesion m ON m.sesion_id = s.id "
                    "WHERE s.estado IN ('activa', 'lista_para_enviar') "
                    "GROUP BY s.id HAVING count(*) >= 3 LIMIT :n"
                ),
                {"n": opciones.mesas},
            )
        ).all()
    lector = avisos.lector_de_mesa(async_session)
    for sesion_id, *_ in filas[:20]:  # calentar el pool y las sentencias preparadas
        await lector(sesion_id)
    lecturas = etags = 0.0
    n = 0
    for _ in range(opciones.vueltas):
        for sesion_id, restaurante_id, miembros in filas:
            servicio_sesion.cache_estados.invalidar(sesion_id)  # el aviso
            t0 = time.process_time()
            foto = await lector(sesion_id)
            t1 = time.process_time()
            for miembro in miembros:
                avisos.version_del_miembro(restaurante_id, miembro)(foto)
            t2 = time.process_time()
            lecturas += t1 - t0
            etags += t2 - t1
            n += 1
    await close_db()
    print(
        json.dumps(
            {
                "mesas": len(filas),
                "lecturas": n,
                "cpu_ms_por_lectura": round(lecturas * 1000 / n, 3),
                "cpu_ms_etags_por_mesa_de_3": round(etags * 1000 / n, 4),
            }
        )
    )


if __name__ == "__main__":
    asyncio.run(main())
