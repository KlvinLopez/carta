"""Las constantes del código que cita el informe de carga (revisión de T-4.4, M9): una línea JSON
`tipo: constantes` para el archivo de datos, de modo que `informe.mjs` nunca las escriba a mano.

    uv run python -m pruebas.carga.constantes >> <datos.jsonl>

Si una constante cambia, el informe que se regenere con datos nuevos lo dice; el de una medición
pasada conserva las constantes con las que se midió.
"""

from __future__ import annotations

import json

from app.core import errores
from app.core.config import settings
from app.db import database
from app.services import avisos, orden
from app.services import sesion as servicio_sesion


def constantes() -> dict[str, object]:
    return {
        "tipo": "constantes",
        "intervalo_mesa_s": avisos.INTERVALO_LECTURA_MESA_S,
        "intervalo_restaurante_s": avisos.INTERVALO_LECTURA_RESTAURANTE_S,
        "plazo_candado_ms": orden.PLAZO_CANDADO_COMENSAL_MS,
        "retry_after_ocupado_s": errores.RETRY_AFTER_OCUPADO_S,
        "max_por_worker": avisos.MAX_POR_WORKER,
        "max_por_ip": avisos.MAX_POR_IP,
        "fraccion_del_worker_por_restaurante": avisos.FRACCION_DEL_WORKER_POR_RESTAURANTE,
        "max_por_restaurante": avisos.MAX_POR_RESTAURANTE,
        "lineas_por_mesa_activa": avisos.LINEAS_POR_MESA_ACTIVA,
        "lineas_por_personal_activo": avisos.LINEAS_POR_PERSONAL_ACTIVO,
        "costo_apertura_s": avisos.COSTO_APERTURA_S,
        "nucleo_para_reconectar": avisos.NUCLEO_PARA_RECONECTAR,
        "sondeo_escucha_s": avisos.SONDEO_ESCUCHA_S,
        "plazo_sondeo_s": avisos.PLAZO_SONDEO_S,
        "vida_memoria_con_escucha_s": servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS,
        "vida_memoria_sin_escucha_s": servicio_sesion.VIDA_ESTADO_SEGUNDOS,
        "pool_size": settings.DB_POOL_SIZE,
        "pool_max_overflow": settings.DB_MAX_OVERFLOW,
        "pool_timeout_s": database.POOL_TIMEOUT_SEGUNDOS,
        # La lectura compartida de la foto del piso (ronda 1 de revisión de T-4.30).
        "plazo_lectura_ajena_s": servicio_sesion.PLAZO_LECTURA_AJENA_S,
        "esperas_por_peticion": servicio_sesion.ESPERAS_POR_PETICION,
    }


if __name__ == "__main__":
    print(json.dumps(constantes()))
