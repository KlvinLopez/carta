"""T-0.3: el formateador JSON no pierde líneas y el filtro quita la traza duplicada de uvicorn."""

from __future__ import annotations

import json
import logging

import httpx
import pytest

from app.core.registro import (
    FiltroTrazaDuplicada,
    FormateadorJson,
    configurar_registro,
    request_id_actual,
)
from tests.push_pruebas import Navegador


def _registro(mensaje: str = "hola", **extra: object) -> logging.LogRecord:
    registro = logging.LogRecord("carta.prueba", logging.INFO, "x.py", 1, mensaje, (), None)
    for clave, valor in extra.items():
        setattr(registro, clave, valor)
    return registro


def test_linea_json_con_campos_extra_y_sin_ascii_forzado() -> None:
    linea = json.loads(
        FormateadorJson().format(_registro("petición ñ", metodo="GET", ruta="/x", estado=200))
    )
    assert linea["mensaje"] == "petición ñ"
    assert linea["nivel"] == "INFO" and linea["logger"] == "carta.prueba"
    assert (linea["metodo"], linea["ruta"], linea["estado"]) == ("GET", "/x", 200)
    assert linea["request_id"] is None
    assert "\\u00f1" not in FormateadorJson().format(_registro("ñ"))


def test_request_id_sale_de_la_variable_de_contexto() -> None:
    token = request_id_actual.set("rid-ctx")
    try:
        assert json.loads(FormateadorJson().format(_registro()))["request_id"] == "rid-ctx"
    finally:
        request_id_actual.reset(token)


def test_exc_info_va_en_excepcion() -> None:
    try:
        raise ValueError("detalle")
    except ValueError:
        registro = _registro("falló")
        registro.exc_info = __import__("sys").exc_info()
    linea = json.loads(FormateadorJson().format(registro))
    assert "ValueError: detalle" in linea["excepcion"]
    assert "Traceback" in linea["excepcion"]


class _Rebelde:
    def __str__(self) -> str:
        raise RuntimeError("no me serialices")


def test_valor_no_serializable_no_tira_la_linea() -> None:
    linea = json.loads(FormateadorJson().format(_registro(objeto=_Rebelde())))
    assert linea["objeto"].startswith("<class")


def test_estructura_circular_deja_una_linea_minima() -> None:
    circular: dict[str, object] = {}
    circular["yo"] = circular
    linea = json.loads(FormateadorJson().format(_registro("evento", ciclo=circular)))
    assert linea["mensaje"] == "evento"
    assert "error_formato" in linea
    assert "ciclo" not in linea


def test_filtro_descarta_la_traza_de_uvicorn_y_deja_el_resto() -> None:
    filtro = FiltroTrazaDuplicada()
    assert not filtro.filter(_registro("Exception in ASGI application"))
    assert filtro.filter(_registro("Application startup complete."))


@pytest.mark.ac("AC-45.27")
def test_una_llamada_que_sale_bien_no_deja_su_url_en_el_registro() -> None:
    """`httpx` escribe la URL de cada petición en `INFO`; la de un aviso es un secreto."""
    configurar_registro()
    lineas: list[str] = []

    class Junta(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            lineas.append(record.getMessage())

    junta, raiz = Junta(), logging.getLogger()
    raiz.addHandler(junta)
    try:
        with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(201))) as c:
            c.post("https://servicio.example/un-secreto")
        for nombre in ("httpx", "httpcore", "httpcore.http11", "httpcore.connection"):
            logging.getLogger(nombre).info("https://servicio.example/un-secreto")
            logging.getLogger(nombre).warning("esto sí")
    finally:
        raiz.removeHandler(junta)
    assert lineas == ["esto sí"] * 4


@pytest.mark.ac("AC-45.27")
@pytest.mark.parametrize("clase", ["android", "firefox", "iphone"])
def test_la_direccion_de_un_telefono_no_sale_ni_en_una_traza(clase: str) -> None:
    destino = Navegador.nuevo(clase).destino
    try:
        raise RuntimeError(f"nadie previó ({destino!r}, 'otra cosa')")
    except RuntimeError:
        import sys

        registro = _registro(f"falló con {destino} y siguió")
        registro.exc_info = sys.exc_info()
    texto = FormateadorJson().format(registro)
    assert destino.rsplit("/", 1)[1] not in texto and "https://" not in texto
    assert "falló con <aviso> y siguió" in texto and "otra cosa" in texto


@pytest.mark.ac("AC-45.27")
def test_ni_en_lo_que_va_aparte_del_mensaje() -> None:
    """La `ruta` la escribe quien pide, y salía en claro en la misma línea que el mensaje ya tachado."""
    destino = Navegador.nuevo().destino
    linea = FormateadorJson().format(
        _registro(
            f"GET /x/{destino}",
            ruta=f"/x/{destino}",
            otro=f"va a {destino}",
            error=RuntimeError(destino),
            estado=404,
        )
    )
    dicho = json.loads(linea)
    assert destino.rsplit("/", 1)[1] not in linea
    assert (dicho["mensaje"], dicho["ruta"]) == ("GET <aviso>", "<aviso>")
    assert (dicho["otro"], dicho["error"], dicho["estado"]) == ("va a <aviso>", "<aviso>", 404)
