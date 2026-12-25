"""`pruebas/carga/constantes.py` escribe las constantes que cita el informe de carga.

Ni mypy (`files = ["app", "scripts"]`) ni otra prueba miran `pruebas/carga/`: al mover dos
constantes de `comanda` a `sesion`, T-4.87 la dejó caída con `AttributeError` y la CI en verde."""

import json

from app.services import sesion
from pruebas.carga.constantes import constantes


def test_las_constantes_de_carga_se_leen_y_caben_en_una_linea_json() -> None:
    linea = json.loads(json.dumps(constantes()))

    assert linea["tipo"] == "constantes"
    assert linea["plazo_lectura_ajena_s"] == sesion.PLAZO_LECTURA_AJENA_S
    assert linea["esperas_por_peticion"] == sesion.ESPERAS_POR_PETICION
