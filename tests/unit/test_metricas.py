"""T-4.2: métricas de la API en memoria (ventana de 5 minutos, plantilla de ruta)."""

from __future__ import annotations

import json
import logging

import pytest

from app.core.metricas import (
    MAX_CLAVES,
    REBANADA_SEGUNDOS,
    RESERVA_5XX,
    VENTANA_SEGUNDOS,
    Metricas,
    borde_alto,
    cajon_de,
)
from app.core.peticion import PLANTILLA_SIN_RUTA, PLANTILLA_SPA, plantilla_de


class Reloj:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def nuevo() -> tuple[Metricas, Reloj]:
    reloj = Reloj()
    return Metricas(reloj), reloj


def test_cuenta_peticiones_por_metodo_ruta_y_estado() -> None:
    m, _ = nuevo()
    for estado in (200, 200, 404):
        m.registrar("GET", "/api/v1/p/menu/{slug}", estado, 5.0)
    m.registrar("POST", "/api/v1/p/orden/confirmar", 200, 40.0)
    foto = m.instantanea()
    assert {(p["metodo"], p["ruta"], p["estado"]): p["n"] for p in foto["peticiones"]} == {
        ("GET", "/api/v1/p/menu/{slug}", 200): 2,
        ("GET", "/api/v1/p/menu/{slug}", 404): 1,
        ("POST", "/api/v1/p/orden/confirmar", 200): 1,
    }
    assert foto["ventana_s"] == 300


def test_percentiles_con_un_error_de_a_lo_sumo_10_por_ciento_y_sin_subestimar() -> None:
    m, _ = nuevo()
    # 100 peticiones de 1 a 100 ms: p50 = 50, p95 = 95, p99 = 99 (sobre los valores exactos).
    for ms in range(1, 101):
        m.registrar("GET", "/x", 200, float(ms))
    [lat] = m.instantanea()["latencias"]
    assert lat["n"] == 100
    for clave, exacto in (("p50_ms", 50), ("p95_ms", 95), ("p99_ms", 99)):
        assert exacto <= lat[clave] <= exacto * 1.1 + 0.01, (clave, lat[clave])


def test_la_ventana_olvida_lo_de_hace_mas_de_5_minutos() -> None:
    m, reloj = nuevo()
    m.registrar("GET", "/viejo", 200, 1.0)
    reloj.t += VENTANA_SEGUNDOS - 1
    m.registrar("GET", "/reciente", 200, 1.0)
    assert {p["ruta"] for p in m.instantanea()["peticiones"]} == {"/viejo", "/reciente"}
    reloj.t += REBANADA_SEGUNDOS + 1  # /viejo ya cumplió 5 minutos
    assert {p["ruta"] for p in m.instantanea()["peticiones"]} == {"/reciente"}
    reloj.t += VENTANA_SEGUNDOS
    assert m.instantanea()["peticiones"] == []


def test_la_memoria_esta_acotada() -> None:
    m, _ = nuevo()
    for i in range(MAX_CLAVES + 300):
        m.registrar("GET", f"/ruta/{i}", 200, 1.0)
    foto = m.instantanea()
    assert len(foto["peticiones"]) <= MAX_CLAVES + 1
    assert sum(p["n"] for p in foto["peticiones"]) == MAX_CLAVES + 300
    assert any(p["ruta"] == "otras" for p in foto["peticiones"])


def test_un_metodo_raro_cuenta_como_otro() -> None:
    m, _ = nuevo()
    m.registrar("PROPFIND", "/x", 405, 1.0)
    assert m.instantanea()["peticiones"][0]["metodo"] == "OTRO"


def test_los_avisos_se_cuentan_sin_nombrar_a_nadie() -> None:
    m = Metricas()
    m.contar_avisos("personal", "enviadas", 2)
    m.contar_avisos("dueno", "enviadas", 3)
    m.contar_avisos("dueno", "confirmadas")
    m.contar_avisos("dueno", "por_correo")
    assert m.instantanea()["avisos"] == {
        "personal": {"enviadas": 2, "confirmadas": 0},
        "dueno": {"enviadas": 3, "confirmadas": 1, "por_correo": 1},
    }


def test_la_instantanea_es_json() -> None:
    m, _ = nuevo()
    m.registrar("GET", "/x", 200, 1.5)
    json.dumps(m.instantanea())


def test_cajones_crecen_10_por_ciento_y_cubren_los_plazos_del_servidor() -> None:
    assert cajon_de(0.05) == 0
    assert borde_alto(cajon_de(250.0)) >= 250.0
    assert borde_alto(cajon_de(250.0)) <= 250.0 * 1.1
    assert borde_alto(cajon_de(170_000.0)) >= 170_000.0  # el plazo de la importación (170 s)


class _Ruta:
    path = "/api/v1/p/menu/{slug}"


@pytest.mark.parametrize(
    ("scope", "estado", "esperado"),
    [
        ({"route": _Ruta(), "path": "/api/v1/p/menu/la-ceiba"}, 200, "/api/v1/p/menu/{slug}"),
        ({"path": "/assets/index-abc.js", "method": "GET"}, 200, "/assets/*"),
        ({"path": "/panel-assets/panel-abc.js", "method": "GET"}, 200, "/panel-assets/*"),
        ({"path": "/fonts/dm-sans.woff2", "method": "GET"}, 200, "/fonts/*"),
        ({"path": "/m/Ab3dEf6hIj9lMn0pQr2tUv", "method": "GET"}, 200, PLANTILLA_SPA),
        ({"path": "/wp-admin/setup.php", "method": "GET"}, 404, PLANTILLA_SIN_RUTA),
        ({"path": "/otra", "method": "POST"}, 405, PLANTILLA_SIN_RUTA),
    ],
)
def test_plantilla_de_la_ruta(scope: dict[str, object], estado: int, esperado: str) -> None:
    assert plantilla_de(scope, estado) == esperado  # type: ignore[arg-type]


def test_el_formateador_copia_plantilla_y_restaurante() -> None:
    from app.core.registro import FormateadorJson

    registro = logging.LogRecord("carta.peticion", logging.INFO, "", 0, "GET /x 200", (), None)
    registro.plantilla = "/api/v1/p/menu/{slug}"  # type: ignore[attr-defined]
    registro.restaurante_id = "rid"  # type: ignore[attr-defined]
    linea = json.loads(FormateadorJson().format(registro))
    assert linea["plantilla"] == "/api/v1/p/menu/{slug}"
    assert linea["restaurante_id"] == "rid"


def test_un_500_de_verdad_no_cae_en_otras_aunque_los_405_llenen_las_claves() -> None:
    m, _ = nuevo()
    for i in range(MAX_CLAVES + 182):
        m.registrar("POST", f"/ruta/{i}", 405, 1.0)
    m.registrar("GET", "/api/v1/p/menu/{slug}", 500, 20.0)
    cuentas = {(p["metodo"], p["ruta"], p["estado"]): p["n"] for p in m.instantanea()["peticiones"]}
    assert cuentas[("GET", "/api/v1/p/menu/{slug}", 500)] == 1
    assert cuentas[("otras", "otras", 0)] == 182  # lo que no cupo de los 405


def test_los_500_tienen_su_propio_tope_y_sus_otras() -> None:
    m, _ = nuevo()
    for i in range(RESERVA_5XX + 7):
        m.registrar("GET", f"/ruta/{i}", 500, 1.0)
    foto = m.instantanea()
    assert sum(p["n"] for p in foto["peticiones"]) == RESERVA_5XX + 7
    assert any(
        (p["metodo"], p["ruta"], p["estado"]) == ("otras", "otras", 599) and p["n"] == 7
        for p in foto["peticiones"]
    )


def test_la_duracion_de_una_linea_de_avisos_no_entra_al_p95_de_su_ruta() -> None:
    m, _ = nuevo()
    for _ in range(99):
        m.registrar("GET", "/api/v1/p/sesion/eventos", 200, 2.0)
    for _ in range(5):
        m.registrar("GET", "/api/v1/p/sesion/eventos", 200, 600_000.0, sse=True)
    lat = {(x["metodo"], x["ruta"]): x for x in m.instantanea()["latencias"]}
    assert lat[("GET", "/api/v1/p/sesion/eventos")]["p99_ms"] < 10
    assert lat[("SSE", "/api/v1/p/sesion/eventos")]["p50_ms"] >= 600_000
    cuentas = {(p["metodo"], p["estado"]): p["n"] for p in m.instantanea()["peticiones"]}
    assert cuentas[("GET", 200)] == 104  # las líneas siguen contando como peticiones


@pytest.mark.parametrize("estado", [408, 413, 429])
def test_lo_que_responde_un_middleware_no_se_mezcla_con_las_rutas_inventadas(estado: int) -> None:
    assert (
        plantilla_de({"path": "/api/v1/admin/restaurantes", "method": "POST"}, estado)
        == "<middleware>"
    )  # type: ignore[arg-type]
    assert plantilla_de({"path": "/wp-admin", "method": "GET"}, 404) == PLANTILLA_SIN_RUTA  # type: ignore[arg-type]
