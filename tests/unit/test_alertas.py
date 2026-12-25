"""T-4.61 · lo que la revisión decide sin la base: los plazos, el texto del correo y qué contesta el conducto
a cada notificación (ADR-025 §5). Con la base: `tests/integration/test_alertas.py`."""

from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from typing import Any
from uuid import uuid4

import pytest

from app.core import webpush
from app.core.webpush import ErrorSuscripcion, Mensaje, Mensajero, Que, Resultado, Suscripcion
from app.db import async_session
from app.services import alertas, telefonos_comun
from app.services.alertas import ComandaSinAtender, Vigilante, _Conducto, redactar
from app.services.sesion import INTERVALO_CIERRE_SEGUNDOS
from tests.push_pruebas import Navegador, llave_nueva

SUSCRIPCION = Suscripcion(**Navegador.nuevo().datos)
MENSAJE = Mensaje(carga=b"{}", vida_s=240, tema="x")


class Servicio(Mensajero):
    """Un `Mensajero` que contesta lo que se le diga, sin red."""

    def __init__(self, contesta: Any = None) -> None:
        self.llave = llave_nueva()
        self.contesta = contesta or Resultado(Que.SALIO, webpush.Servicio.GOOGLE, "201")
        self.llamadas = 0
        self.a_la_vez = self.maximo = 0

    async def enviar(self, suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
        self.llamadas += 1
        self.a_la_vez += 1
        self.maximo = max(self.maximo, self.a_la_vez)
        await asyncio.sleep(0)
        self.a_la_vez -= 1
        if isinstance(self.contesta, Exception):
            raise self.contesta
        assert isinstance(self.contesta, Resultado)
        return self.contesta


@pytest.fixture
def reloj() -> dict[str, float]:
    return {"t": 1000.0}


@pytest.fixture
def vigilante(reloj: dict[str, float]) -> Vigilante:
    return Vigilante(async_session, "", None, 10, reloj=lambda: reloj["t"])


@pytest.mark.ac("AC-45.15")
def test_el_correo_espera_lo_que_vive_la_notificacion_y_cabe_en_una_revision() -> None:
    """Ni antes de que venza en su servicio ni después de la revisión siguiente (cada 5 minutos)."""
    vive = timedelta(seconds=telefonos_comun.VIDA_DE_UN_AVISO_S)
    cada = timedelta(seconds=INTERVALO_CIERRE_SEGUNDOS)
    assert alertas.ESPERA_DEL_CORREO == vive < cada
    assert alertas.PLAZO_DE_LAS_NOTIFICACIONES_S * 2 == alertas.PLAZO_DE_LA_RONDA_S
    assert alertas.PLAZO_DE_LA_RONDA_S < cada.total_seconds()


def test_al_dueno_despues_que_al_personal_y_la_fila_dura_mas_que_los_avisos() -> None:
    assert alertas.UMBRAL_DEL_DUENO_MINUTOS == 25 < alertas.VENTANA_MAXIMA_HORAS * 60
    assert alertas.SE_PURGA_A_LAS_HORAS == 48 > alertas.VENTANA_MAXIMA_HORAS


@pytest.mark.parametrize("motivo", [None, *set(alertas.POR_QUE_EL_CORREO.values())])
def test_el_correo_dice_por_que_llega(motivo: str | None) -> None:
    una = ComandaSinAtender(uuid4(), uuid4(), "La Ceiba", 7, 1, 12)
    _, texto = redactar("La Ceiba", "la-ceiba", [una], 1, 10, motivo)
    [linea] = [renglon for renglon in texto.splitlines() if renglon.startswith("Por qué te llega")]
    antes = f"Por qué te llega: {motivo} Este" if motivo else "Por qué te llega: este"
    assert linea.startswith(f"{antes} correo está en el panel de Carta")


# --- El conducto ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("contesta", "que", "dice"),
    [
        (ErrorSuscripcion(), Que.RECHAZADO, "fuera de la lista"),
        (RuntimeError(SUSCRIPCION.destino), Que.QUIZA, "RuntimeError"),
        (Resultado(Que.QUIZA, webpush.Servicio.MOZILLA, "503"), Que.QUIZA, "mozilla: 503"),
        (Resultado(Que.RECHAZADO, webpush.Servicio.APPLE, "403"), Que.RECHAZADO, "apple: 403"),
    ],
)
async def test_un_fallo_es_un_resultado_y_un_evento_por_hora_sin_la_direccion(
    vigilante: Vigilante,
    reloj: dict[str, float],
    caplog: pytest.LogCaptureFixture,
    contesta: Any,
    que: Que,
    dice: str,
) -> None:
    conducto = _Conducto(Servicio(contesta), vigilante, reloj["t"] + 30)
    with caplog.at_level(logging.DEBUG):
        for _ in range(3):
            assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is que
    [evento] = caplog.records
    assert evento.exc_info and dice in evento.getMessage()
    salida = logging.Formatter("%(message)s").format(evento)
    assert SUSCRIPCION.destino not in salida and SUSCRIPCION.auth not in salida
    caplog.clear()
    reloj["t"] += alertas.PAUSA_DEL_EVENTO_S
    vigilante._olvidar_lo_viejo()
    await _Conducto(Servicio(contesta), vigilante, reloj["t"] + 30).enviar(SUSCRIPCION, MENSAJE)
    assert len(caplog.records) == 1


@pytest.mark.parametrize("que", [Que.SALIO, Que.YA_NO_EXISTE])
async def test_lo_que_no_es_un_fallo_no_es_un_evento(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture, que: Que
) -> None:
    servicio = Servicio(Resultado(que, webpush.Servicio.GOOGLE, "x"))
    await _Conducto(servicio, vigilante, reloj["t"] + 30).enviar(SUSCRIPCION, MENSAJE)
    assert caplog.records == []


@pytest.mark.ac("AC-45.16")
async def test_a_quien_pidio_esperar_se_le_contesta_sin_llamarlo(
    vigilante: Vigilante, reloj: dict[str, float]
) -> None:
    """Por su dirección: otro teléfono del mismo servicio recibe. La memoria guarda sólo su huella."""
    espera = Servicio(Resultado(Que.ESPERAR, webpush.Servicio.GOOGLE, "429", 600))
    await _Conducto(espera, vigilante, reloj["t"] + 30).enviar(SUSCRIPCION, MENSAJE)
    assert SUSCRIPCION.destino not in repr(vigilante._esperan)
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 10_000)
    assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is Que.ESPERAR
    assert servicio.llamadas == 0
    otra = Suscripcion(**Navegador.nuevo().datos)
    assert (await conducto.enviar(otra, MENSAJE)).que is Que.SALIO
    reloj["t"] += 600
    assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is Que.SALIO


async def test_pasado_el_corte_no_se_llama_a_nadie_ni_se_da_por_rechazado(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture
) -> None:
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    reloj["t"] += 30
    assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is Que.QUIZA
    assert servicio.llamadas == 0 and caplog.records == []


async def test_como_mucho_ocho_notificaciones_a_la_vez_entre_todos(
    vigilante: Vigilante, reloj: dict[str, float]
) -> None:
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    varias = [Suscripcion(**Navegador.nuevo().datos) for _ in range(30)]
    await asyncio.gather(*(conducto.enviar(s, MENSAJE) for s in varias))
    assert (servicio.llamadas, servicio.maximo) == (30, alertas.A_LA_VEZ) == (30, 8)
