"""Cuenta en el registro de la API (la salida de uvicorn con los logs JSON de la app) de una cola de
corridas lo que el informe de T-4.4 necesita y escribe una línea JSON `tipo: registro`:

    python3 -I pruebas/carga/registro.py <api.log> <datos.jsonl> <hora ISO del arranque de la API>

Las corridas que cubre son las de `datos.jsonl` que empezaron después de esa hora. Cuenta las caídas
de la escucha (aparte las de un worker que se apaga: salen menos de 2 s después de su «Waiting for
application shutdown.»), los plazos de candado vencidos, el pool lleno y las respuestas 5xx."""

import json
import re
import sys
from datetime import datetime

registro, datos, desde = sys.argv[1], sys.argv[2], sys.argv[3]


def _seg(ts: str) -> float:
    return datetime.fromisoformat(ts).timestamp()


cuentas = {
    "escucha_caida": 0,
    "escucha_caida_al_apagar": 0,
    "plazo_candado": 0,
    "pool_lleno": 0,
    "respuestas_5xx": 0,
    "lineas_log": 0,
}
primero = ultimo = None
apagado = None  # hora del último «Waiting for application shutdown.»
with open(registro, encoding="utf-8", errors="replace") as f:
    for linea in f:
        if not linea.startswith("{"):
            continue
        try:
            d = json.loads(linea)
        except ValueError:
            continue
        cuentas["lineas_log"] += 1
        ts = d.get("ts")
        primero = primero or ts
        ultimo = ts or ultimo
        m = d.get("mensaje", "")
        if m.startswith("Waiting for application shutdown"):
            apagado = ts
        elif "escucha de avisos caída" in m:
            # La escucha que se cierra con su worker al apagarse (lifespan) no es una caída.
            al_apagar = apagado is not None and _seg(ts) - _seg(apagado) < 2
            cuentas["escucha_caida_al_apagar" if al_apagar else "escucha_caida"] += 1
        elif m.startswith("plazo de candado vencido"):
            cuentas["plazo_candado"] += 1
        elif m.startswith("pool de conexiones lleno"):
            cuentas["pool_lleno"] += 1
        elif re.match(r"^[A-Z]+ /\S* 5\d\d$", m):
            cuentas["respuestas_5xx"] += 1
corridas = []
with open(datos, encoding="utf-8") as f:
    for linea in f:
        d = json.loads(linea)
        if d.get("escenario") and d.get("inicio", "") >= desde:
            corridas.append(d["etiqueta"])
print(
    json.dumps(
        {"tipo": "registro", "desde": primero, "hasta": ultimo, "corridas": corridas, **cuentas}
    )
)
