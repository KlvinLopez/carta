"""T-4.84: qué contesta un servidor de antes a los «No lo lleva» que manda el panel nuevo.

Tras una marcha atrás con una pestaña abierta, el panel reconoce esa respuesta y manda otra vez lo
mismo sin la clave (`frontend/src/admin/menu/marchaAtras.ts`): el menú se crea con todo lo corregido.
Aquí contesta **el código de la versión publicada**, en otro proceso (`tests/rollback_pruebas.py`).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from app.core.config import settings
from tests.bd_pruebas import RAIZ
from tests.rollback_pruebas import V020, codigo_de
from tests.sitios_pruebas import SITIO_PANEL, VARIABLES_DE_LOS_SITIOS

PLATILLO = {"nombre": "Esquites", "precio": 85, "alergenos": [], "etiquetas": []}
CARTA = {
    "moneda": "MXN",
    "avisos": [],
    "categorias": [
        {
            "nombre": "Entradas",
            "orden": 1,
            "platillos": [{"nombre": "Esquites", "precio": 85, "precio_confianza": "alta"}],
        }
    ],
}
HUEVO = {"alergeno": "huevo", "trozo": "Con mayonesa"}
CUERPOS = {
    "platillos": (PLATILLO, [HUEVO]),
    f"importaciones/{'0' * 8}-0000-4000-8000-{'0' * 12}/confirmar": (
        CARTA,
        [{**HUEVO, "categoria": 0, "platillo": 0}],
    ),
}

# Sin base ni arranque: el cuerpo se valida antes de entrar a la ruta.
_PREGUNTAR = """
import asyncio, json, sys
from pathlib import Path

import app
import httpx

raiz = Path(sys.argv[1]).resolve()
assert Path(app.__file__).resolve().is_relative_to(raiz), app.__file__

from app.api.admin.dependencias import operador_actual, restaurante_del_operador
from app.api.admin.importaciones import importacion_del_operador
from app.core.firebase import obtener_verificador
from app.db import get_db_session
from app.main import app as aplicacion


class Cualquiera:
    async def verificar(self, token):
        return type("Identidad", (), {"uid": "dueno"})()


aplicacion.dependency_overrides[obtener_verificador] = Cualquiera
for dependencia in (operador_actual, restaurante_del_operador, importacion_del_operador, get_db_session):
    aplicacion.dependency_overrides[dependencia] = lambda: None


async def preguntar():
    transporte = httpx.ASGITransport(app=aplicacion, raise_app_exceptions=False)
    dueno = {"Authorization": "Bearer x"}
    async with httpx.AsyncClient(
        transport=transporte, base_url=sys.argv[2], headers=dueno
    ) as cliente:
        salida = []
        for ruta, cuerpo in json.load(sys.stdin):
            r = await cliente.post(f"/api/v1/admin/restaurantes/1/{ruta}", json=cuerpo)
            salida.append([r.status_code, r.json()])
        print(json.dumps(salida))


asyncio.run(preguntar())
"""


def preguntar(raiz: Path, peticiones: list[tuple[str, dict[str, Any]]]) -> list[Any]:
    """Lo que contesta el código de `raiz` a cada petición del dueño."""
    proceso = subprocess.run(
        [sys.executable, "-c", _PREGUNTAR, str(raiz), f"http://{SITIO_PANEL}"],
        input=json.dumps(peticiones),
        capture_output=True,
        text=True,
        timeout=60,
        cwd=raiz.parent,  # fuera del repositorio: no lee el `.env` de quien prueba
        env={
            **os.environ,
            "PYTHONPATH": str(raiz),
            "ENTORNO": "pruebas",
            "SECRET_KEY": settings.SECRET_KEY,
            "FRONTEND_DIST": "/nonexistente",
            **VARIABLES_DE_LOS_SITIOS,
        },
    )
    assert proceso.returncode == 0, proceso.stderr
    respuesta: list[Any] = json.loads(proceso.stdout.splitlines()[-1])
    return respuesta


@pytest.mark.ac("AC-47.6")
def test_un_servidor_de_antes_rechaza_solo_la_clave_entera(tmp_path: Path) -> None:
    peticiones = [
        (ruta, cuerpo)
        for ruta, (sin_ella, respuestas) in CUERPOS.items()
        for cuerpo in ({**sin_ella, "no_lo_lleva": respuestas}, sin_ella)
    ]
    contestado = preguntar(codigo_de(V020, tmp_path / "codigo"), peticiones)
    panel = (RAIZ / "frontend/src/admin/menu/marchaAtras.ts").read_text(encoding="utf-8")
    for (con_ella, error), (sin_ella_estado, _) in zip(
        contestado[::2], contestado[1::2], strict=True
    ):
        assert con_ella == 422
        [unico] = error["error"]["detalles"]["errores"]
        assert (unico["campo"], unico["tipo"]) == ("body.no_lo_lleva", "extra_forbidden")
        assert f"'{unico['campo']}'" in panel and f"'{unico['tipo']}'" in panel
        # Sin ella, el mismo cuerpo pasa la validación (después falla: aquí no hay base).
        assert sin_ella_estado != 422
