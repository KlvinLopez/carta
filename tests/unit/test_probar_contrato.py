"""T-4.9: la lista de operaciones que `scripts/probar_contrato.py` deja fuera es exactamente la que
dice, contra el contrato real (`app.openapi()`).

Antes se excluía con patrones sobre la ruta y atrapaban de más (`POST /p/eventos`, la analítica, y
`DELETE …/foto`). Ahora la lista es cerrada, por método y ruta; si aparece una línea SSE o una
subida `multipart` nueva, o una de las cinco desaparece o cambia de forma, esta prueba falla.
"""

from __future__ import annotations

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
