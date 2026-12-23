"""T-4.55: Ajustes le dice al dueño, antes de guardar, lo mismo que le contestaría el servidor.

La pantalla compara los tiempos por su cuenta (`frontend/src/admin/ajustes/sinMovimientoDatos.ts`), y
el servidor los vuelve a comparar con lo guardado. Dos copias de una frase se separan solas: aquí se
atan las palabras, el tope y los valores de fábrica.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.db.models import AjusteRestaurante
from app.schemas.sin_movimiento import MAX_MINUTOS, MENSAJE_MINUTOS
from app.services import sin_movimiento

FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "src"
PANTALLA = (FRONTEND / "admin/ajustes/sinMovimientoDatos.ts").read_text(encoding="utf-8")
SIMULADO = (FRONTEND / "mocks/sinMovimientoSimulado.ts").read_text(encoding="utf-8")


@pytest.mark.ac("AC-30.15")
def test_la_pantalla_y_el_servidor_dicen_lo_mismo() -> None:
    zonas = re.findall(r"clave: '(\w+)',\s+nombre: '([^']+)',\s+tras: '([^']+)'", PANTALLA)
    assert zonas == [(z.clave, z.nombre, z.tras) for z in sin_movimiento.ZONAS]
    assert f"MENSAJE_MINUTOS = '{MENSAJE_MINUTOS}'" in PANTALLA
    assert f"MAX_MINUTOS = {MAX_MINUTOS};" in PANTALLA
    # La frase del orden, con las palabras de la pantalla puestas en la del servidor.
    plantilla = re.search(r"minutos: number\) =>\s+`([^`]+)`", PANTALLA)
    assert plantilla is not None
    iguales = {z.columna_min: 40 for z in sin_movimiento.ZONAS}
    errores = sin_movimiento.errores_de_orden(iguales)
    assert len(errores) == 3
    for antes, zona, error in zip(
        sin_movimiento.ZONAS, sin_movimiento.ZONAS[1:], errores, strict=False
    ):
        dicho = plantilla[1].replace("${nombre}", zona.nombre).replace("${tras}", antes.tras)
        assert error["mensaje"] == dicho.replace("${minutos}", "40")


@pytest.mark.ac("AC-30.15")
def test_los_valores_de_fabrica_son_los_mismos_en_todas_partes() -> None:
    """El servicio (si faltara la fila), la base (`server_default`) y el simulador del panel."""
    de_fabrica = sin_movimiento.de_fabrica()
    columnas = AjusteRestaurante.__table__.columns
    for zona in sin_movimiento.ZONAS:
        minutos = de_fabrica[f"{zona.clave}_min"]
        suena = de_fabrica["sonidos"][zona.clave]
        assert str(columnas[zona.columna_min].server_default.arg) == str(minutos)
        assert str(columnas[zona.columna_sonido].server_default.arg) == str(suena).lower()
        assert f"{zona.clave}_min: {minutos}," in SIMULADO
        assert re.search(rf"\b{zona.clave}: {str(suena).lower()}\b", SIMULADO)
