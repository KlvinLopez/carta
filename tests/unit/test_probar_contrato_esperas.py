"""T-4.98: la prueba del contrato distingue un 503 que pide esperar de uno que no debía salir.

Con una API de mentira y `schemathesis` de verdad, por `probar_contrato.correr`: un 503 con la
envoltura, `Retry-After` y un código de la base se repite una vez tras esperar lo que pide; lo demás
es rojo como antes. Lo que se juzga del conjunto (cuántos hubo y si alguna ruta sólo contestó 503)
lo ve `revisar_las_esperas`.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from typing import Any, NamedTuple

import pytest

from app.db.conexion import PLAZOS
from app.db.database import POOL_TIMEOUT_SEGUNDOS
from scripts import probar_contrato as pc

A = "/api/v1/p/a"
B = "/api/v1/p/b"
OPERACION_A = f"GET {A}"
OPERACION_B = f"GET {B}"


class Contestacion(NamedTuple):
    estado: int
    codigo: str = ""
    retry_after: str | None = None


BIEN = Contestacion(200)


def ocupado(retry_after: str | None = "1", codigo: str = "SERVICIO_OCUPADO") -> Contestacion:
    return Contestacion(503, codigo, retry_after)


# `(método, ruta, cuántas van a esa ruta)` → qué contesta.
Guion = Callable[[str, str, int], Contestacion]


class ApiDeMentira:
    def __init__(self, metodos: dict[str, str], guion: Guion) -> None:
        self.metodos = metodos
        self.guion = guion
        self.horas: dict[str, list[float]] = {ruta: [] for ruta in metodos}
        api = self

        class Manejador(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def __getattr__(self, nombre: str) -> Callable[[], None]:
                if nombre.startswith("do_"):
                    return lambda: api.atender(self)
                raise AttributeError(nombre)

            def log_message(self, *_: object) -> None:
                return None

        self.servidor = ThreadingHTTPServer(("127.0.0.1", 0), Manejador)
        self.url = f"http://127.0.0.1:{self.servidor.server_address[1]}"
        threading.Thread(target=self.servidor.serve_forever, daemon=True).start()

    def atender(self, peticion: BaseHTTPRequestHandler) -> None:
        peticion.rfile.read(int(peticion.headers.get("Content-Length") or 0))
        ruta = peticion.path.split("?")[0]
        metodo = self.metodos.get(ruta)
        cabeceras = {"Content-Type": "application/json"}
        if metodo is None:
            estado, cuerpo = 404, {"error": {"codigo": "NO", "mensaje": "no"}}
        elif peticion.command != metodo:
            estado, cuerpo = 405, {"error": {"codigo": "NO", "mensaje": "no"}}
            cabeceras["Allow"] = metodo
        else:
            self.horas[ruta].append(time.monotonic())
            dice = self.guion(metodo, ruta, len(self.horas[ruta]))
            estado = dice.estado
            cuerpo = {} if estado == 200 else {"error": {"codigo": dice.codigo, "mensaje": "m"}}
            if dice.retry_after is not None:
                cabeceras["Retry-After"] = dice.retry_after
        texto = json.dumps(cuerpo).encode()
        peticion.send_response(estado)
        for nombre, valor in cabeceras.items():
            peticion.send_header(nombre, valor)
        peticion.send_header("Content-Length", str(len(texto)))
        peticion.end_headers()
        if peticion.command != "HEAD":
            peticion.wfile.write(texto)

    def contrato(self) -> dict[str, Any]:
        envoltura = {
            "description": "error",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Error"}}},
        }
        ok = {
            "description": "bien",
            "content": {"application/json": {"schema": {"type": "object"}}},
        }
        numero = {"name": "n", "in": "query", "required": False, "schema": {"type": "integer"}}
        return {
            "openapi": "3.1.0",
            "info": {"title": "de mentira", "version": "1"},
            "paths": {
                ruta: {
                    metodo.lower(): {
                        "parameters": [numero],
                        "responses": {"200": ok, "500": envoltura, "503": envoltura},
                    }
                }
                for ruta, metodo in self.metodos.items()
            },
            "components": {
                "schemas": {
                    "Error": {
                        "type": "object",
                        "required": ["error"],
                        "properties": {"error": {"type": "object"}},
                    }
                }
            },
        }

    def cerrar(self) -> None:
        self.servidor.shutdown()
        self.servidor.server_close()


class Pasada(NamedTuple):
    verde: bool
    api: ApiDeMentira
    registro: Path

    def anotado(self) -> list[dict[str, Any]]:
        return [json.loads(x) for x in self.registro.read_text(encoding="utf-8").splitlines()]

    def con_503(self) -> list[list[int]]:
        return [a["estados"] for a in self.anotado() if 503 in a["estados"]]


@pytest.fixture
def pasar(tmp_path: Path) -> Iterator[Callable[..., Pasada]]:
    abiertas: list[ApiDeMentira] = []

    def correr(guion: Guion, *, metodos: dict[str, str] | None = None, ejemplos: int = 5) -> Pasada:
        api = ApiDeMentira(metodos or {A: "GET", B: "GET"}, guion)
        abiertas.append(api)
        contrato = tmp_path / "openapi.json"
        contrato.write_text(json.dumps(api.contrato()), encoding="utf-8")
        verde = pc.correr(
            api.url,
            contrato,
            "de mentira",
            "--mode",
            "positive",
            host={},
            ejemplos=ejemplos,
            semilla=1,
            minimo=len(api.metodos),
        )
        return Pasada(verde, api, contrato.with_name(pc.ARCHIVO_ESPERAS))

    yield correr
    for api in abiertas:
        api.cerrar()


def la_primera_de_a(*contestaciones: Contestacion) -> Guion:
    """Las primeras peticiones de `A` contestan esto; las demás, bien."""

    def guion(metodo: str, ruta: str, vez: int) -> Contestacion:
        if ruta == A and vez <= len(contestaciones):
            return contestaciones[vez - 1]
        return BIEN

    return guion


def test_un_503_suelto_que_pide_esperar_se_repite_una_vez_y_queda_en_verde(
    pasar: Callable[..., Pasada], capsys: pytest.CaptureFixture[str]
) -> None:
    # Cuatro rutas para pasar de cien peticiones: una de cien no llega a más del 1 %.
    rutas = {ruta: "GET" for ruta in (A, B, "/api/v1/p/c", "/api/v1/p/d")}
    pasada = pasar(la_primera_de_a(ocupado("1")), metodos=rutas, ejemplos=150)

    assert pasada.verde
    assert pasada.con_503() == [[503, 200]]
    antes, despues = pasada.api.horas[A][:2]
    assert despues - antes >= 1  # esperó lo que pedía
    assert pc.revisar_las_esperas(pasada.registro)
    dicho = capsys.readouterr().out
    assert "503: 1 de " in dicho and f"{OPERACION_A} ×1" in dicho


def test_dos_seguidos_son_rojo(pasar: Callable[..., Pasada]) -> None:
    pasada = pasar(la_primera_de_a(ocupado("0"), ocupado("0")))

    assert not pasada.verde
    assert [503, 503] in pasada.con_503()


@pytest.mark.parametrize(
    "contestacion",
    [
        ocupado(None),
        ocupado("pronto"),
        ocupado("0", "ALMACEN_NO_DISPONIBLE"),
        ocupado("0", "AVISOS_NO_DISPONIBLES"),
        Contestacion(500, "BASE_NO_DISPONIBLE"),
        Contestacion(500, "SERVICIO_OCUPADO", "0"),
        Contestacion(502, "SERVICIO_OCUPADO", "0"),
        Contestacion(504, "SERVICIO_OCUPADO", "0"),
    ],
    ids=[
        "sin_retry_after",
        "retry_after_sin_segundos",
        "almacen",
        "avisos",
        "500_declarado",
        "500_ocupado",
        "502",
        "504",
    ],
)
def test_lo_demas_es_rojo_y_no_se_repite(
    pasar: Callable[..., Pasada], contestacion: Contestacion
) -> None:
    pasada = pasar(la_primera_de_a(contestacion))

    assert not pasada.verde
    fallidas = [a["estados"] for a in pasada.anotado() if a["estados"] != [200]]
    assert [contestacion.estado] in fallidas
    assert all(len(estados) == 1 for estados in fallidas)


@pytest.mark.parametrize(
    ("metodo", "codigo", "verde"),
    [
        ("POST", "SERVICIO_OCUPADO", True),
        ("GET", "BASE_NO_DISPONIBLE", True),
        # De una escritura que perdió la conexión no se sabe si se hizo: es un 500 (02 §10.4).
        ("POST", "BASE_NO_DISPONIBLE", False),
    ],
)
def test_que_codigos_se_repiten_segun_el_metodo(
    pasar: Callable[..., Pasada], metodo: str, codigo: str, verde: bool
) -> None:
    pasada = pasar(la_primera_de_a(ocupado("0", codigo)), metodos={A: metodo, B: "GET"})

    assert pasada.verde is verde


def test_el_dos_por_ciento_de_las_peticiones_es_rojo_aunque_cada_uno_pase_al_repetirlo(
    pasar: Callable[..., Pasada], capsys: pytest.CaptureFixture[str]
) -> None:
    def guion(metodo: str, ruta: str, vez: int) -> Contestacion:
        return ocupado("0") if vez % 50 == 10 else BIEN

    pasada = pasar(guion, ejemplos=150)

    assert pasada.verde
    peticiones = sum(len(a["estados"]) for a in pasada.anotado())
    assert 0.01 < len(pasada.con_503()) / peticiones < 0.04
    assert not pc.revisar_las_esperas(pasada.registro)
    assert "más del 1 %" in capsys.readouterr().err


def test_una_ruta_que_solo_contesta_503_es_rojo(
    pasar: Callable[..., Pasada], capsys: pytest.CaptureFixture[str]
) -> None:
    def guion(metodo: str, ruta: str, vez: int) -> Contestacion:
        return ocupado("0") if ruta == B else BIEN

    pasada = pasar(guion)

    assert not pasada.verde
    assert not pc.revisar_las_esperas(pasada.registro)
    assert f"sólo contestó 503: {OPERACION_B}" in capsys.readouterr().err


def test_con_la_espera_agotada_ya_no_repite_y_es_rojo(
    pasar: Callable[..., Pasada], capsys: pytest.CaptureFixture[str]
) -> None:
    """Lo que pide pasa del tope: ni espera ni repite."""
    antes = time.monotonic()
    pasada = pasar(la_primera_de_a(ocupado(str(pc.ESPERA_TOTAL_S + 1))))

    assert not pasada.verde
    assert pasada.con_503() == [[503]]
    assert time.monotonic() - antes < pc.ESPERA_TOTAL_S
    assert not pc.revisar_las_esperas(pasada.registro)
    assert "1 se quedaron sin repetir" in capsys.readouterr().err


def test_los_que_no_cupieron_en_la_espera_son_rojo_y_se_dicen(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Muy por debajo del 1 % y sin ruta muda: rojo igual, con cuántos y en qué rutas."""
    registro = _registro(tmp_path, *[(OPERACION_A, [200])] * 500, *[(OPERACION_B, [200])] * 500)
    with registro.open("a", encoding="utf-8") as archivo:
        for op in (OPERACION_A, OPERACION_A, OPERACION_B):
            anotada = {"op": op, "estados": [503], "espera": 0, "sin_repetir": True}
            archivo.write(json.dumps(anotada) + "\n")

    assert not pc.revisar_las_esperas(registro)
    dicho = capsys.readouterr().err
    assert "3 se quedaron sin repetir" in dicho and f"{pc.ESPERA_TOTAL_S} s" in dicho
    assert f"{OPERACION_A} ×2" in dicho and f"{OPERACION_B} ×1" in dicho


def test_varias_esperas_seguidas_del_mismo_proceso_se_suman(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """El tope también cuenta lo que este proceso va esperando, no sólo lo que dejó otra pasada."""
    esperado: list[float] = []
    monkeypatch.setattr(pc.time, "sleep", esperado.append)
    cada_una = pc.ESPERA_TOTAL_S // 2 - 5  # caben dos; la tercera no
    enviadas = 0

    def enviar(transporte: object, case: object) -> object:
        nonlocal enviadas
        enviadas += 1
        ocupada = enviadas % 2 == 1  # la primera de cada petición
        return SimpleNamespace(
            status_code=503 if ocupada else 200,
            request=SimpleNamespace(method="GET"),
            headers={"retry-after": [str(cada_una)]},
            content=b'{"error":{"codigo":"SERVICIO_OCUPADO","mensaje":"m"}}',
        )

    send = pc.repetir_las_esperas(enviar, tmp_path / pc.ARCHIVO_ESPERAS)
    caso = SimpleNamespace(operation=SimpleNamespace(path=A))
    estados = [send(None, caso).status_code for _ in range(3)]

    assert estados == [200, 200, 503]
    assert esperado == [cada_una, cada_una]


def test_el_tope_de_espera_es_de_toda_la_corrida(
    pasar: Callable[..., Pasada], tmp_path: Path
) -> None:
    """Las cuatro pasadas van en procesos distintos y comparten el tope."""
    gastado = {"op": "GET /api/v1/p/otra", "estados": [503, 200], "espera": pc.ESPERA_TOTAL_S}
    (tmp_path / pc.ARCHIVO_ESPERAS).write_text(json.dumps(gastado) + "\n", encoding="utf-8")

    pasada = pasar(la_primera_de_a(ocupado("1")))

    assert not pasada.verde
    assert [503] in pasada.con_503()


def _registro(tmp_path: Path, *entradas: tuple[str, list[int]]) -> Path:
    registro = tmp_path / pc.ARCHIVO_ESPERAS
    registro.write_text(
        "".join(json.dumps({"op": op, "estados": e, "espera": 0}) + "\n" for op, e in entradas),
        encoding="utf-8",
    )
    return registro


@pytest.mark.parametrize(("sueltos", "vale"), [(0, True), (1, True), (2, False)])
def test_mas_del_uno_por_ciento_es_rojo(tmp_path: Path, sueltos: int, vale: bool) -> None:
    """1 de 100 peticiones vale; 2 de 100, no. Cada reintento cuenta como petición."""
    repetidas = [(OPERACION_A, [503, 200])] * sueltos
    bien = [(OPERACION_A, [200])] * (100 - 2 * sueltos)
    assert pc.revisar_las_esperas(_registro(tmp_path, *repetidas, *bien)) is vale


def test_la_ruta_muda_es_rojo_aunque_no_llegue_al_uno_por_ciento(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bien = [(OPERACION_A, [200])] * 500
    assert not pc.revisar_las_esperas(_registro(tmp_path, *bien, (OPERACION_B, [503])))
    assert f"sólo contestó 503: {OPERACION_B}" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("de_entrada", "suyas", "vale"),
    [
        (3, 3, False),
        (3, 6, False),  # la mitad
        (3, 7, True),  # menos de la mitad
        (2, 2, True),  # dos no bastan
        (2, 4, True),
        (8, 16, False),
    ],
)
def test_la_ruta_que_falla_de_entrada_es_rojo_aunque_al_repetir_conteste(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    de_entrada: int,
    suyas: int,
    vale: bool,
) -> None:
    """En el total de la corrida se diluye: se mira cada operación."""
    otras = [(OPERACION_B, [200])] * 5000
    a = [(OPERACION_A, [503, 200])] * de_entrada + [(OPERACION_A, [200])] * (suyas - de_entrada)

    assert pc.revisar_las_esperas(_registro(tmp_path, *otras, *a)) is vale
    dicho = capsys.readouterr().err
    assert (f"{OPERACION_A} ({de_entrada} de {suyas})" in dicho) is not vale


def test_el_plazo_de_cada_peticion_alcanza_para_el_503_mas_lento() -> None:
    """Esperar una conexión libre, comprobarla (muerta), abrir otra, empezar, una sentencia que no
    contesta y deshacer: antes de eso no se abandona la respuesta."""
    peor = POOL_TIMEOUT_SEGUNDOS + PLAZOS.conectar_s + 3 * PLAZOS.instante_s + PLAZOS.sentencia_s
    assert peor > PLAZOS.sentencia_base_s
    assert pc.PLAZO_DE_PETICION_S > peor


def test_un_503_que_tarda_mas_de_diez_segundos_llega_y_se_repite(
    pasar: Callable[..., Pasada],
) -> None:
    """La base corta una sentencia a los 10 s, lo mismo que espera `schemathesis` si no se le dice
    otra cosa: sin más plazo ese 503 es un «Network Error»."""

    def guion(metodo: str, ruta: str, vez: int) -> Contestacion:
        if ruta == A and vez == 1:
            time.sleep(PLAZOS.sentencia_base_s + 1)
            return ocupado("0")
        return BIEN

    pasada = pasar(guion)

    assert pasada.verde
    assert pasada.con_503() == [[503, 200]]


def test_sin_nada_anotado_es_rojo(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    """Si el reintento no se puso en `schemathesis`, no se sabe cuántos hubo."""
    assert not pc.revisar_las_esperas(tmp_path / pc.ARCHIVO_ESPERAS)
    assert "no se anotó ninguna petición" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("cuerpo", "pide"),
    [
        (b'{"error":{"codigo":"SERVICIO_OCUPADO","mensaje":"m"}}', 2),
        (b'{"error":{"codigo":"SERVICIO_OCUPADO"}}', None),  # sin la envoltura entera
        (b'{"detail":"SERVICIO_OCUPADO"}', None),
        (b"Service Unavailable", None),
        (b"", None),
    ],
)
def test_solo_la_envoltura_de_carta_pide_esperar(cuerpo: bytes, pide: int | None) -> None:
    assert pc.segundos_que_pide("GET", 503, {"retry-after": ["2"]}, cuerpo) == pide


@pytest.mark.parametrize(("juicio", "codigo"), [(True, 0), (False, 1)])
def test_main_juzga_las_esperas_de_todas_las_pasadas(
    monkeypatch: pytest.MonkeyPatch, juicio: bool, codigo: int
) -> None:
    class Contrato:
        content = b"{}"

        def raise_for_status(self) -> Contrato:
            return self

    registros: set[Path] = set()
    juzgados: list[Path] = []

    def correr(url: str, contrato: Path, titulo: str, *extra: str, **resto: object) -> bool:
        registros.add(contrato.with_name(pc.ARCHIVO_ESPERAS))
        return True

    def revisar(registro: Path) -> bool:
        juzgados.append(registro)
        return juicio

    for nombre in ("esperar_api", "exigir_direcciones", "exigir_desarrollo", "exigir_avisos"):
        monkeypatch.setattr(pc, nombre, lambda url: None)
    monkeypatch.setattr(pc, "datos_de_la_semilla", lambda: ("platillo", [("c", "l")] * 8))
    monkeypatch.setattr(pc, "sentar_comensales", lambda url, llaves: [pc.Comensal("c", "a", "b")])
    monkeypatch.setattr(pc.httpx, "get", lambda *a, **k: Contrato())
    monkeypatch.setattr(pc, "correr", correr)
    monkeypatch.setattr(pc, "revisar_las_esperas", revisar)
    monkeypatch.setattr("sys.argv", ["probar_contrato"])

    assert pc.main() == codigo
    assert set(juzgados) == registros and len(juzgados) == 1
