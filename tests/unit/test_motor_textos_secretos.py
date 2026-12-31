"""Los tres datos de quien opera Carta no salen en el registro, en Sentry ni en un error
(AC-49.7, ADR-027 §3, T-4.112). Con excepciones de verdad y toda su cadena. Valores inventados."""

from __future__ import annotations

import json
import logging
import traceback
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import pytest
import sentry_sdk
from pydantic import SecretStr, ValidationError

from app.core import observabilidad, textos_legales
from app.core.config import Settings, settings
from app.core.datos_legales import datos_de_carta, tachar_datos
from app.core.registro import FormateadorJson
from tests.textos_pruebas import DATOS, ajustes, carpeta_legal
from tests.unit.test_observabilidad import TransporteEnMemoria

NOMBRE = "Persona Zzyzx Inventada"
# Con comillas en el primer renglón: Sentry corta en la primera, y lo de antes saldría si no se tacha.
# El número lleva letras que no son hexadecimales: con «4040» salía en la hora o en un `trace_id` del evento, y era un rojo falso.
DOMICILIO = 'Privada Imaginaria 40-ZQ "Bis"\nInterior "Quimera" 7\nColonia Niebla'
LUGAR = "Villa Ficticia, Estado Irreal"
# Ni el valor, ni uno de sus renglones, ni un pedazo que lo delate.
PEDAZOS = ("Zzyzx", "Imaginaria", "40-ZQ", "Quimera", "Niebla", "Villa Ficticia", "Irreal")


@pytest.fixture(autouse=True)
def con_datos(monkeypatch: pytest.MonkeyPatch) -> None:
    for variable, valor in (
        ("LEGAL_NOMBRE", NOMBRE),
        ("LEGAL_DOMICILIO", DOMICILIO),
        ("LEGAL_LUGAR", LUGAR),
    ):
        monkeypatch.setattr(settings, variable, SecretStr(valor))


@pytest.fixture
def sentry() -> Iterator[list[TransporteEnMemoria]]:
    creados: list[TransporteEnMemoria] = []

    class Anotado(TransporteEnMemoria):
        def __init__(self, options: Any = None) -> None:
            super().__init__(options)
            creados.append(self)

    observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=Anotado
    )
    try:
        yield creados
    finally:
        sentry_sdk.init()


def _sin_datos(salida: str) -> None:
    assert not [p for p in PEDAZOS if p in salida], salida


def _excepcion_con_los_datos() -> Exception:
    """Una cadena de verdad, con los datos en el mensaje, en `repr` y en la causa."""
    try:
        try:
            {}[DOMICILIO]
        except KeyError as causa:
            raise RuntimeError(f"no se armó para {NOMBRE} en {LUGAR!r}: {DOMICILIO}") from causa
    except RuntimeError as error:
        error.add_note(f"nota: {DOMICILIO!r}")
        return error
    raise AssertionError("no lanzó")


@pytest.mark.ac("AC-49.7")
def test_el_registro_no_escribe_los_datos_ni_dentro_de_un_extra_ni_en_la_traza() -> None:
    error = _excepcion_con_los_datos()
    registro = logging.LogRecord(
        "carta", logging.ERROR, __file__, 1, "fallo de %s: %r", (NOMBRE, DOMICILIO),
        (type(error), error, error.__traceback__),
    )  # fmt: skip
    registro.ruta = f"/x/{LUGAR}"
    registro.detalle = {"a": [DOMICILIO, {NOMBRE: LUGAR}], "b": error}
    linea = FormateadorJson().format(registro)

    _sin_datos(linea)
    escrito = json.loads(linea)
    assert "<dato>" in escrito["mensaje"] and "RuntimeError" in escrito["excepcion"]
    assert "KeyError" in escrito["excepcion"]  # toda la cadena sigue diciendo qué pasó


@pytest.mark.ac("AC-49.7")
@pytest.mark.parametrize("relleno", [0, 480, 495])
def test_a_sentry_no_llega_ningun_dato_ni_cortado(
    sentry: list[TransporteEnMemoria], relleno: int
) -> None:
    try:
        raise RuntimeError("x" * relleno + f" {DOMICILIO} {NOMBRE} {LUGAR}") from KeyError(LUGAR)
    except RuntimeError as error:
        sentry_sdk.capture_exception(error)
    try:
        raise _excepcion_con_los_datos()
    except RuntimeError:
        logging.getLogger("carta.prueba").exception("falló con %s", NOMBRE)

    eventos = [e for t in sentry for e in t.eventos]
    assert len(eventos) == 2
    todo = json.dumps(eventos, ensure_ascii=False, default=str)
    _sin_datos(todo)
    # Tampoco el principio de un dato partido por el tope de longitud.
    assert "Privada" not in todo and "Persona Zz" not in todo


@pytest.mark.ac("AC-49.7")
def test_tachar_reconoce_las_formas_en_que_un_dato_se_escribe() -> None:
    formas = (
        DOMICILIO,
        repr(DOMICILIO),
        json.dumps(DOMICILIO),
        json.dumps(DOMICILIO, ensure_ascii=False),
        DOMICILIO.replace("\n", ", "),
        DOMICILIO.splitlines()[1],
    )
    for forma in formas:
        _sin_datos(tachar_datos(f"antes {forma} después"))
    assert tachar_datos("nada que tachar") == "nada que tachar"


@pytest.mark.ac("AC-49.7")
def test_una_ciudad_dentro_del_domicilio_no_deja_el_resto_a_la_vista(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Se tacha de la forma más larga a la más corta: al revés saldría la calle."""
    completo = f"Calle Zzyzx 22, {LUGAR}"
    monkeypatch.setattr(settings, "LEGAL_DOMICILIO", SecretStr(completo))
    assert tachar_datos(f"antes {completo} después") == "antes <dato> después"


@pytest.mark.ac("AC-49.7")
def test_un_dato_con_acentos_escrito_en_json_tambien_se_tacha(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    nombre = "Peñón Ñandú Ficticio"
    monkeypatch.setattr(settings, "LEGAL_NOMBRE", SecretStr(nombre))
    escrito = json.dumps({"n": nombre})  # con `\u00f1`, como lo escribe quien no pide otra cosa
    assert "\\u00f1" in escrito
    assert tachar_datos(escrito) == '{"n": "<dato>"}'


@pytest.mark.ac("AC-49.7")
def test_la_linea_de_un_registro_que_no_se_puede_escribir_tampoco_lleva_datos() -> None:
    class Rota(dict[str, int]):
        def items(self) -> Any:
            raise RuntimeError(f"no se pudo con {NOMBRE}")

    hondo: Any = Rota(a=1)
    for _ in range(5):  # más abajo de donde llega el tachado de un `extra`
        hondo = [hondo]
    registro = logging.LogRecord("carta", logging.ERROR, __file__, 1, "fallo", (), None)
    registro.detalle = hondo
    escrito = json.loads(FormateadorJson().format(registro))
    assert escrito["error_formato"] == "RuntimeError: no se pudo con <dato>"


def test_sin_datos_puestos_no_se_tacha_nada(monkeypatch: pytest.MonkeyPatch) -> None:
    for variable in ("LEGAL_NOMBRE", "LEGAL_DOMICILIO", "LEGAL_LUGAR"):
        monkeypatch.setattr(settings, variable, None)
    assert tachar_datos(DOMICILIO) == DOMICILIO


@pytest.mark.ac("AC-49.7")
@pytest.mark.parametrize(
    "malos",
    [
        {"G1_UMBRAL_MINUTOS": "no-es-un-numero"},
        {"ENTORNO": "staging"},  # le faltan variables: falla el validador del modelo entero
        {"DOMINIO": "https://con esquema"},
    ],
)
def test_un_fallo_de_los_ajustes_no_cita_ningun_dato(malos: dict[str, str]) -> None:
    with pytest.raises(ValidationError) as atrapado:
        Settings(
            _env_file=None,
            LEGAL_NOMBRE=NOMBRE,
            LEGAL_DOMICILIO=DOMICILIO,
            LEGAL_LUGAR=LUGAR,
            **malos,  # type: ignore[arg-type]
        )
    _sin_datos("".join(traceback.format_exception(atrapado.value)) + repr(atrapado.value))


@pytest.mark.ac("AC-49.7")
def test_los_ajustes_y_la_publicacion_no_ensenan_los_datos_al_escribirse(tmp_path: Path) -> None:
    los_ajustes = ajustes(LEGAL_NOMBRE=NOMBRE, LEGAL_DOMICILIO=DOMICILIO, LEGAL_LUGAR=LUGAR)
    _sin_datos(repr(los_ajustes) + str(los_ajustes) + los_ajustes.model_dump_json())
    publicacion = textos_legales.publicacion(los_ajustes, date(2027, 3, 1))
    assert publicacion.publicados
    _sin_datos(repr(publicacion))


@pytest.mark.ac("AC-49.7")
def test_un_texto_que_no_se_puede_leer_lo_dice_sin_citar_un_dato(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    carpeta = carpeta_legal(tmp_path)
    (carpeta / "acerca.md").write_text("[DOMICILIO] y *mal*.\n", encoding="utf-8")
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", carpeta)
    textos_legales.olvidar()
    los_ajustes = ajustes(LEGAL_NOMBRE=NOMBRE, LEGAL_DOMICILIO=DOMICILIO, LEGAL_LUGAR=LUGAR)
    with caplog.at_level(logging.DEBUG):
        textos_legales.registrar_estado(los_ajustes)
    textos_legales.olvidar()
    (registro,) = caplog.records
    assert "acerca" in registro.getMessage()
    _sin_datos(registro.getMessage())
    datos, faltan, no_valen = datos_de_carta(los_ajustes)
    assert (faltan, no_valen) == ([], []) and datos["DOMICILIO"].startswith("Privada")


def test_los_datos_de_las_pruebas_son_inventados() -> None:
    assert all(any(p in v for p in ("Prueba", "Ejemplo", "Ficticia")) for v in DATOS.values())
