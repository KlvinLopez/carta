"""T-4.58 · las piezas del correo comprobado que no tocan la base (US-45, ADR-025 §7)."""

from __future__ import annotations

import html
import logging
import re
from uuid import UUID, uuid4

import pytest

from app.core import observabilidad
from app.core.config import settings
from app.services import alertas, aviso_de_baja, correo_comprobado
from app.services.alertas import Culpa, ErrorCorreo
from app.services.correo_comprobado import (
    INTENTOS_POR_MINUTO,
    Mandador,
    enlace_de,
    huellas,
    pase_de,
    redactar,
)
from tests.bd_pruebas import RAIZ
from tests.correo_pruebas import Resend, contesta

ID = UUID("00000000-0000-4000-8000-000000000001")


@pytest.mark.ac("AC-45.2")
@pytest.mark.parametrize(
    "otra", ["LUPE@Correo.Example", "  lupe@correo.example ", "Lupe@correo.example"]
)
def test_las_mayusculas_y_los_espacios_no_cambian_ninguna_huella(otra: str) -> None:
    assert huellas(otra) == huellas("lupe@correo.example")


@pytest.mark.ac("AC-45.4")
@pytest.mark.parametrize(
    ("una", "otra", "mismo_buzon"),
    [
        ("Lupe+1@correo.example", "lupe@correo.example", True),
        ("lupe+a+b@correo.example", "lupe+c@correo.example", True),
        # Gmail no da nombres de menos de 6 letras: ninguna de estas direcciones es de alguien.
        ("l.u.p.e@gmail.com", "lupe@gmail.com", True),
        ("lupe@googlemail.com", "Lu.pe+x@gmail.com", True),
        ("l.upe@correo.example", "lupe@correo.example", False),  # el punto sólo sobra en Gmail
        ("lupe@correo.example", "lupe@otro.example", False),
        ("+1@correo.example", "+2@correo.example", False),  # sin nombre antes del `+`
    ],
)
def test_la_huella_exacta_distingue_y_la_del_buzon_iguala(
    una: str, otra: str, mismo_buzon: bool
) -> None:
    a, b = huellas(una), huellas(otra)
    assert a is not None and b is not None
    assert a.exacta != b.exacta
    assert (a.buzon == b.buzon) is mismo_buzon


@pytest.mark.parametrize("texto", [None, "", "  ", "sin-arroba", "a@x.example, b@y.example"])
def test_lo_que_no_es_una_direccion_no_tiene_huella(texto: str | None) -> None:
    assert huellas(texto) is None


@pytest.mark.ac("AC-45.27")
def test_la_huella_no_es_la_de_la_direccion_sola(monkeypatch: pytest.MonkeyPatch) -> None:
    """Con un volcado de la base y sin la llave no se puede probar direcciones hasta dar con una."""
    antes = huellas("lupe@correo.example")
    assert antes is not None and antes.exacta != antes.buzon
    monkeypatch.setattr(settings, "SECRET_KEY", "x" * 48)
    ahora = huellas("lupe@correo.example")
    assert ahora is not None and ahora.exacta != antes.exacta and ahora.buzon != antes.buzon


@pytest.mark.ac("AC-45.27")
def test_el_pase_lo_tacha_sentry_y_va_despues_del_gato() -> None:
    pase = pase_de(uuid4(), ID, "h")
    assert re.fullmatch(r"[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}", pase)
    enlace = enlace_de(pase)
    assert enlace == f"https://{settings.DOMINIO}/admin/correo#{pase}"
    tachado = observabilidad._PALABRA_CODIGO.sub(observabilidad.TACHADO, f"falló {enlace}")
    assert not any(parte in tachado for parte in pase.split("."))


def test_el_pase_depende_del_envio_del_restaurante_y_de_la_direccion() -> None:
    envio, rid = uuid4(), uuid4()
    base = pase_de(envio, rid, "h")
    assert base == pase_de(envio, rid, "h")  # repetir un envío manda el mismo cuerpo
    otros = {pase_de(uuid4(), rid, "h"), pase_de(envio, uuid4(), "h"), pase_de(envio, rid, "i")}
    assert base.partition(".")[2] not in {o.partition(".")[2] for o in otros}


@pytest.mark.ac("AC-45.1")
def test_el_correo_cita_el_nombre_escapa_el_html_y_lleva_un_solo_enlace() -> None:
    enlace = enlace_de(pase_de(ID, ID, "h"))
    texto, cuerpo = redactar('Entra a http://malo.example <img src=x> "ya"', "la-ceiba", enlace)
    assert re.findall(r"https?://\S+", texto) == [enlace]
    assert re.findall(r'href="([^"]*)"', cuerpo) == [enlace]
    assert "<img" not in cuerpo and "malo.example" not in cuerpo
    assert "(la-ceiba)" in texto and "(la-ceiba)" in cuerpo
    assert texto.startswith("Un restaurante que usa Carta")  # lo primero no lo escribe el dueño
    assert "Entra a" not in correo_comprobado.ASUNTO
    # Las dos versiones dicen lo mismo.
    plano = html.unescape(re.sub(r"<[^>]+>", "\n", cuerpo))
    for parrafo in texto.split("\n\n"):
        assert parrafo in plano or parrafo == enlace


async def test_el_html_viaja_solo_si_se_pide() -> None:
    resend = Resend()
    await resend.enviador.enviar("a@x.example", "A", "t", "c1")
    await resend.enviador.enviar("a@x.example", "A", "t", "c2", html="<p>t</p>")
    assert "html" not in resend.llegaron[0].cuerpo
    assert resend.llegaron[1].cuerpo["html"] == "<p>t</p>"


def test_el_freno_por_minuto_se_libera_solo() -> None:
    reloj = {"t": 0.0}
    mandador = Mandador(None, reloj=lambda: reloj["t"])
    assert not mandador.puede
    assert [mandador.tomar_turno() for _ in range(INTENTOS_POR_MINUTO + 1)] == [
        *[True] * INTENTOS_POR_MINUTO,
        False,
    ]
    reloj["t"] = 59.9
    assert not mandador.tomar_turno()
    reloj["t"] = 60.0
    assert mandador.tomar_turno()


@pytest.mark.ac("AC-45.27")
async def test_un_fallo_inesperado_no_lleva_la_direccion() -> None:
    class Rompe:
        async def enviar(self, para: str, *_: object, **__: object) -> None:
            raise RuntimeError(f"no pude con {para}")

    with pytest.raises(ErrorCorreo) as error:
        await Mandador(Rompe()).enviar("a@x.example", "t", "<p>", ID)
    assert error.value.pudo_salir and "x.example" not in str(error.value)
    assert error.value.__cause__ is None and error.value.__suppress_context__


def test_un_fallo_es_un_evento_por_hora_y_el_de_una_direccion_ninguno(
    caplog: pytest.LogCaptureFixture,
) -> None:
    reloj = {"t": 0.0}
    mandador = Mandador(None, reloj=lambda: reloj["t"])
    de_la_cuenta = ErrorCorreo("Resend respondió 401", culpa=Culpa.CUENTA)
    de_la_direccion = ErrorCorreo("Resend respondió 422", culpa=Culpa.DIRECCION)
    with caplog.at_level(logging.INFO, logger="carta.correo"):
        for error in (de_la_cuenta, de_la_cuenta, de_la_direccion):
            mandador.anotar_fallo(ID, error)
        reloj["t"] = alertas.PAUSA_DEL_EVENTO_S
        mandador.anotar_fallo(ID, de_la_cuenta)
    assert [bool(r.exc_info) for r in caplog.records] == [True, False, False, True]


async def test_la_clave_cambia_si_cambia_el_cuerpo() -> None:
    """Con la misma clave y otro cuerpo Resend contesta 409, y el correo no saldría nunca."""
    resend = Resend(fallas=[contesta(200, json={"id": "1"})])
    mandador = resend.mandador()
    await mandador.enviar("a@x.example", "t", "<p>uno</p>", ID)
    await mandador.enviar("a@x.example", "t", "<p>uno</p>", ID)
    await mandador.enviar("a@x.example", "t", "<p>dos</p>", ID)
    una, igual, otra = (r.clave for r in resend.llegaron)
    assert una == igual != otra


def test_la_cuenta_de_correos_al_dia_es_una_y_la_misma() -> None:
    """Punto 10 de T-4.58: lo que dicen los documentos sale de las constantes."""
    bajas = (
        aviso_de_baja.MAX_A_DUENOS
        + aviso_de_baja.MAX_A_DUENOS_SIN_COMANDAS
        + aviso_de_baja.MAX_A_OPERACION
    )
    resumenes = int(alertas.VENTANA_DEL_TOPE_S // alertas.PAUSA_RESUMEN_S)
    partes = (
        alertas.MAX_CORREOS_DEL_PROCESO,
        resumenes,
        correo_comprobado.ENTRE_TODOS,
        bajas,
    )
    assert partes == (80, 24, 15, 15) and sum(partes) == 134
    for ruta in (
        "app/services/alertas.py",
        "docs/mvp/adr/ADR-024-baja-de-un-restaurante.md",
        "docs/mvp/adr/ADR-025-avisos-fuera-del-panel.md",
        "deploy/railway/README.md",
    ):
        assert "134" in (RAIZ / ruta).read_text(encoding="utf-8"), ruta
