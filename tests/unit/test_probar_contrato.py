"""T-4.9: la lista de operaciones que `scripts/probar_contrato.py` deja fuera es exactamente la que
dice, contra el contrato real (`app.openapi()`).

Antes se excluía con patrones sobre la ruta y atrapaban de más (`POST /p/eventos`, la analítica, y
`DELETE …/foto`). Ahora la lista es cerrada, por método y ruta; si aparece una línea SSE o una
subida `multipart` nueva, o una de las cinco desaparece o cambia de forma, esta prueba falla.

Con dos direcciones (T-4.41), además: cada tanda pide con el `Host` de su dirección, y una pasada
cuyas peticiones no llegaron a la API no puede quedar en verde.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from app.core.sitios import CARTA, PANEL, Sitios
from app.main import app
from scripts import probar_contrato as pc

METODOS = {"get", "post", "put", "patch", "delete"}


def _operaciones() -> dict[str, dict]:
    return {
        f"{metodo.upper()} {ruta}": operacion
        for ruta, operaciones in app.openapi()["paths"].items()
        for metodo, operacion in operaciones.items()
        if metodo in METODOS
    }


def _es_linea(operacion: dict) -> bool:
    return any(
        "text/event-stream" in (respuesta.get("content") or {})
        for respuesta in operacion.get("responses", {}).values()
    )


def _es_subida(operacion: dict) -> bool:
    contenido = operacion.get("requestBody", {}).get("content", {})
    return any("multipart" in tipo or "octet-stream" in tipo for tipo in contenido)


def test_las_lineas_y_las_subidas_del_contrato_son_exactamente_las_excluidas() -> None:
    operaciones = _operaciones()
    assert {n for n, o in operaciones.items() if _es_linea(o)} == set(pc.LINEAS_SSE)
    assert {n for n, o in operaciones.items() if _es_subida(o)} == set(pc.SUBIDAS)


def test_toda_operacion_excluida_existe_y_son_cinco() -> None:
    operaciones = _operaciones()
    assert len(pc.EXCLUIDAS) == 5 == len(set(pc.EXCLUIDAS))
    assert set(pc.EXCLUIDAS) <= set(operaciones)
    assert pc.SALIR in operaciones


def test_lo_que_los_patrones_viejos_atrapaban_de_mas_si_se_prueba() -> None:
    operaciones = _operaciones()
    for nombre in ("POST /api/v1/p/eventos", "DELETE /api/v1/admin/platillos/{platillo_id}/foto"):
        assert nombre in operaciones
        assert nombre not in pc.EXCLUIDAS


def test_las_comprobaciones_son_todas_menos_positive_data_acceptance() -> None:
    assert "positive_data_acceptance" not in pc.COMPROBACIONES
    assert len(set(pc.COMPROBACIONES)) == len(pc.COMPROBACIONES) == 13


def test_cada_tanda_prueba_las_rutas_de_su_direccion() -> None:
    sitios = Sitios("carta.test", "panel.carta.test")
    for ruta in app.openapi()["paths"]:
        existe_en = sitios.sitios_de_ruta(ruta)
        assert existe_en is not None
        del_panel = re.search(pc.RUTAS_DEL_PANEL, ruta) is not None
        # La tanda del panel lleva sólo lo del panel; la otra, lo que la carta sirve.
        assert (PANEL if del_panel else CARTA) in existe_en, ruta


@pytest.mark.parametrize(
    ("respuestas", "llego"),
    [
        ([("/api/v1/admin/restaurantes", 404), ("/api/v1/admin/x", 410)], False),
        ([("/health", 200), ("/api/v1/p/sesion", 404)], False),
        ([("/api/v1/p/sesion", 404), ("/api/v1/admin/restaurantes", 401)], True),
    ],
)
def test_una_pasada_que_no_llego_a_la_api_no_vale(
    tmp_path: Path, respuestas: list[tuple[str, int]], llego: bool
) -> None:
    informe = tmp_path / "pasada.har"
    entradas = [
        {"request": {"url": f"http://127.0.0.1:8000{ruta}"}, "response": {"status": estado}}
        for ruta, estado in respuestas
    ]
    informe.write_text(json.dumps({"log": {"entries": entradas}}), encoding="utf-8")
    assert pc.llego_a_la_api(informe) is llego


def test_las_cookies_se_turnan_en_cada_caso() -> None:
    """T-4.74: un solo comensal cabe en 120 por minuto; ocho, por turnos, no frenan la pasada."""

    class Caso:
        def __init__(self, cabeceras: dict[str, str] | None) -> None:
            self.headers = cabeceras

    antes_de_llamar = pc.turno_de_cookies(["a=1", "a=2"])
    casos = [Caso(None), Caso({"Idempotency-Key": "k"}), Caso({"Cookie": "inventada"})]
    for caso in casos:
        antes_de_llamar(None, caso, {})

    assert [caso.headers for caso in casos] == [
        {"Cookie": "a=1"},
        {"Idempotency-Key": "k", "Cookie": "a=2"},
        {"Cookie": "a=1"},
    ]


@pytest.mark.parametrize(
    ("estado", "codigo", "vale"),
    [
        (200, "", True),
        (401, "SESION_INVALIDA", False),
        (429, "DEMASIADAS_PETICIONES", False),
        (429, "LLAMADA_RECIENTE", True),  # un 429 del dominio sí es una respuesta probada
    ],
)
def test_una_pasada_con_cookie_que_la_puerta_rechazo_no_vale(
    tmp_path: Path, estado: int, codigo: str, vale: bool
) -> None:
    informe = tmp_path / "pasada.har"
    texto = json.dumps({"error": {"codigo": codigo}})
    respuesta = {"status": estado, "content": {"text": texto}}
    informe.write_text(json.dumps({"log": {"entries": [{"response": respuesta}]}}), "utf-8")
    assert pc.sin_rechazos_de_la_puerta(informe) is vale


def test_roto_a_proposito_en_la_parte_1() -> None:
    assert False, "T-4.74: roto a proposito"
