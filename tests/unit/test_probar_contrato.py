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


OCHO = [pc.Comensal(f"a={n}", f"propio-{n}", f"companero-{n}") for n in range(8)]


class Caso:
    def __init__(self, cabeceras: dict[str, str] | None = None, miembro: str | None = None) -> None:
        self.headers = cabeceras
        self.path_parameters = {} if miembro is None else {"miembro_id": miembro}


def test_las_cookies_se_turnan_en_cada_caso() -> None:
    """T-4.74: un solo comensal cabe en 120 por minuto; ocho, por turnos, no frenan la pasada."""
    antes_de_llamar = pc.turno_de_cookies(OCHO[:2])
    casos = [Caso(), Caso({"Idempotency-Key": "k"}), Caso({"Cookie": "inventada"})]
    for caso in casos:
        antes_de_llamar(None, caso, {})

    assert [caso.headers for caso in casos] == [
        {"Cookie": "a=0"},
        {"Idempotency-Key": "k", "Cookie": "a=1"},
        {"Cookie": "a=0"},
    ]


def test_el_miembro_de_la_ruta_es_por_turnos_uno_mismo_el_companero_o_el_generado() -> None:
    antes_de_llamar = pc.turno_de_cookies(OCHO[:2])
    generado = "00000000-0000-4000-8000-000000000001"
    casos = [Caso(miembro=generado), Caso(miembro="no-es-uuid"), Caso()]
    casos += [Caso(miembro=generado), Caso(miembro=generado), Caso(miembro=generado)]
    for caso in casos:
        antes_de_llamar(None, caso, {})

    assert [caso.path_parameters.get("miembro_id") for caso in casos] == [
        "propio-0",  # con la cookie del mismo comensal
        "no-es-uuid",  # un caso negativo se manda tal cual y no gasta turno
        None,
        "companero-1",
        generado,
        "propio-1",
    ]


class _Pasada:
    """En lugar de `schemathesis`: escribe el HAR que se le diga y dice que probó 20."""

    def __init__(self, orden: list[str], respuestas: list[tuple[str, int, str]]) -> None:
        informe = Path(orden[orden.index("--report-har-path") + 1])
        entradas = [
            {
                "request": {"url": f"http://127.0.0.1:8000{ruta}"},
                "response": {"status": estado, "content": {"text": texto}},
            }
            for ruta, estado, texto in respuestas
        ]
        informe.write_text(json.dumps({"log": {"entries": entradas}}), encoding="utf-8")
        self.stdout = iter(["  Tested: 20\n"])
        self.returncode = 0

    def __enter__(self) -> _Pasada:
        return self

    def __exit__(self, *_: object) -> None:
        return None


NO_LO_CONOZCO = "/api/v1/p/miembros/x/no-lo-conozco"
COMPLETA = [
    (NO_LO_CONOZCO, 409, '{"error":{"codigo":"SOBRE_TI_MISMO"}}'),
    (NO_LO_CONOZCO, 200, '{"resultado":"avisado"}'),
]


@pytest.mark.parametrize(
    ("respuestas", "bien"),
    [
        (COMPLETA, True),
        # Sin cookies todo es 401: la guarda va por la pasada, aunque no le lleguen comensales.
        ([*COMPLETA, ("/api/v1/p/sesion", 401, "")], False),
        (COMPLETA[:1], False),  # nunca llegó al compañero
        (COMPLETA[1:], False),  # nunca dijo «no lo conozco» de sí mismo
        # Cuenta el código, no sólo el 409; y el 200 de otra ruta no es el de «no lo conozco».
        ([(NO_LO_CONOZCO, 409, '{"error":{"codigo":"ENTRO_ANTES_QUE_TU"}}'), COMPLETA[1]], False),
        ([COMPLETA[0], ("/api/v1/p/sesion", 200, "{}")], False),
    ],
    ids=["completa", "rechazada", "sin_companero", "sin_uno_mismo", "otro_409", "200_de_otra_ruta"],
)
def test_la_pasada_con_sesion_se_juzga_por_lo_que_respondio(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    respuestas: list[tuple[str, int, str]],
    bien: bool,
) -> None:
    monkeypatch.setattr(pc.subprocess, "Popen", lambda orden, **_: _Pasada(orden, respuestas))
    paso = pc.correr(
        "http://127.0.0.1:8000",
        tmp_path / "openapi.json",
        "con sesión",
        host={},
        ejemplos=1,
        semilla=1,
        minimo=1,
        con_sesion=True,
    )
    assert paso is bien


def test_main_da_a_la_pasada_de_p_los_ocho_comensales_su_ip_y_el_ritmo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Contrato:
        content = b"{}"

        def raise_for_status(self) -> Contrato:
            return self

    pasadas: dict[str, tuple[tuple[str, ...], dict[str, object]]] = {}

    def correr(url: str, contrato: Path, titulo: str, *extra: str, **resto: object) -> bool:
        pasadas[titulo] = (extra, resto)
        return True

    for nombre in ("esperar_api", "exigir_direcciones", "exigir_desarrollo", "exigir_avisos"):
        monkeypatch.setattr(pc, nombre, lambda url: None)
    monkeypatch.setattr(pc, "datos_de_la_semilla", lambda: ("platillo", [("c", "l")] * 8))
    monkeypatch.setattr(pc, "sentar_comensales", lambda url, llaves: OCHO)
    monkeypatch.setattr(pc.httpx, "get", lambda *a, **k: Contrato())
    monkeypatch.setattr(pc, "correr", correr)
    monkeypatch.setattr(pc, "revisar_las_esperas", lambda registro: True)
    monkeypatch.setattr("sys.argv", ["probar_contrato"])

    assert pc.main() == 0

    ((extra, resto),) = [v for t, v in pasadas.items() if "cookie de invitado" in t]
    assert resto["comensales"] == OCHO and len({c.cookie for c in OCHO}) == pc.MIEMBROS == 8
    assert resto["con_sesion"] is True
    assert extra[extra.index("-H") + 1] == f"X-Forwarded-For: {pc.IP_DE_LOS_COMENSALES}"
    assert extra[extra.index("--rate-limit") + 1] == "880/m"
    assert extra[extra.index("--include-path-regex") + 1] == r"^/api/v1/p/"
    # Las otras no llevan comensales ni se juzgan como la de `/p`; salir usa el de la mesa 1.
    for titulo, (_, resto) in pasadas.items():
        if "cookie de invitado" not in titulo:
            assert "comensales" not in resto and "con_sesion" not in resto, titulo
    (salir,) = [extra for t, (extra, _) in pasadas.items() if "Salir" in t]
    assert salir[salir.index("-H") + 1] == f"Cookie: {OCHO[0].cookie}"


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
