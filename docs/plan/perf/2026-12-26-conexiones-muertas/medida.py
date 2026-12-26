"""La API de siempre, anotando cuánto se acerca a cada plazo de la base (T-4.94).

    MARGENES=<carpeta> uvicorn medida:app --workers 2 --app-dir docs/plan/perf/2026-12-26-conexiones-muertas

Cada worker deja `<carpeta>/<pid>.json`: por plazo, cuántas esperas hubo y la más larga; y lo más que una
transacción abierta pasó sin pedirle nada a la base. Lo usa `carga.sh`.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[4]))

from app.db import conexion  # noqa: E402

PLAZOS = conexion.PLAZOS
ESPERAS = {
    PLAZOS.instante_s: {"plazo_s": PLAZOS.instante_s, "cuantas": 0, "la_mas_larga_s": 0.0},
    PLAZOS.sentencia_s: {"plazo_s": PLAZOS.sentencia_base_s, "cuantas": 0, "la_mas_larga_s": 0.0},
}
CALLADA = {"plazo_s": PLAZOS.transaccion_quieta_s, "cuantas": 0, "la_mas_larga_s": 0.0}


def _anotar(donde: dict[str, float], cuanto: float) -> None:
    donde["cuantas"] += 1
    donde["la_mas_larga_s"] = max(donde["la_mas_larga_s"], cuanto)


class _Medida(conexion._Guardia):
    __slots__ = ("_desde",)

    def __enter__(self) -> None:
        self._desde = time.monotonic()  # el reloj del bucle
        if self._conexion.is_in_transaction():
            _anotar(CALLADA, self._desde - self._conexion._contesto_en)
        super().__enter__()

    def __exit__(self, *args: Any) -> None:
        _anotar(ESPERAS[self._plazo], time.monotonic() - self._desde)
        super().__exit__(*args)


conexion._Guardia = _Medida  # type: ignore[misc]


def _volcar() -> None:
    destino = Path(os.environ["MARGENES"]) / f"{os.getpid()}.json"
    while True:
        time.sleep(2)
        texto = json.dumps(
            {
                "instante": ESPERAS[PLAZOS.instante_s],
                "sentencia": ESPERAS[PLAZOS.sentencia_s],
                "callada": CALLADA,
            }
        )
        destino.write_text(texto, encoding="utf-8")


threading.Thread(target=_volcar, daemon=True).start()

from app.main import app  # noqa: E402, F401
