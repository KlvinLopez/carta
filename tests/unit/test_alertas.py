"""T-4.61 · lo que la revisión decide sin la base: los plazos, el texto del correo y qué contesta el conducto
a cada notificación (ADR-025 §5). Con la base: `tests/integration/test_alertas.py`."""

from __future__ import annotations

import ast
import asyncio
import inspect
import logging
import selectors
from collections import Counter
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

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
        (ErrorSuscripcion(), Que.RECHAZADO, "google: suscripción dañada"),
        (RuntimeError(SUSCRIPCION.destino), Que.QUIZA, "google: RuntimeError"),
        (Resultado(Que.QUIZA, webpush.Servicio.GOOGLE, "503"), Que.QUIZA, "google: 503"),
        (Resultado(Que.RECHAZADO, webpush.Servicio.GOOGLE, "403"), Que.RECHAZADO, "google: 403"),
        (
            Resultado(Que.QUIZA, webpush.Servicio.GOOGLE, "ReadTimeout"),
            Que.QUIZA,
            "google: sin respuesta",
        ),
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
        assert caplog.records == []  # al cerrar la revisión, y uno solo
        vigilante._decir_que_fallo(conducto)
        vigilante._decir_que_fallo(conducto)
    [evento] = caplog.records
    assert evento.exc_info and dice in evento.getMessage() and "3 de 3" in evento.getMessage()
    salida = logging.Formatter("%(message)s").format(evento)
    assert SUSCRIPCION.destino not in salida and SUSCRIPCION.auth not in salida
    caplog.clear()
    reloj["t"] += alertas.PAUSA_DEL_EVENTO_S
    vigilante._olvidar_lo_viejo()
    vigilante._decir_que_fallo(conducto)
    assert len(caplog.records) == 1


async def test_a_una_direccion_que_no_es_de_la_lista_ni_se_le_llama(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture
) -> None:
    """Se comprueba al guardarla; si la lista cambia después, la de antes deja de valer."""
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    otra = Suscripcion("https://push.example/abc", SUSCRIPCION.p256dh, SUSCRIPCION.auth)
    assert (await conducto.enviar(otra, MENSAJE)).que is Que.RECHAZADO
    vigilante._decir_que_fallo(conducto)
    [evento] = caplog.records
    assert "1 de 1 envíos (ningún servicio: fuera de la lista)" in evento.getMessage()
    assert servicio.llamadas == 0


@pytest.mark.parametrize("que", [Que.SALIO, Que.YA_NO_EXISTE])
async def test_lo_que_no_es_un_fallo_no_es_un_evento(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture, que: Que
) -> None:
    servicio = Servicio(Resultado(que, webpush.Servicio.GOOGLE, "x"))
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    await conducto.enviar(SUSCRIPCION, MENSAJE)
    vigilante._decir_que_fallo(conducto)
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


async def test_pasado_el_corte_no_se_llama_a_nadie_ni_es_un_fallo_del_servicio(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture
) -> None:
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    reloj["t"] += 30
    assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is Que.NO_SE_LLAMO
    vigilante._decir_que_fallo(conducto)
    assert servicio.llamadas == 0 and caplog.records == []


async def test_como_mucho_ocho_notificaciones_a_la_vez_por_servicio(
    vigilante: Vigilante, reloj: dict[str, float]
) -> None:
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    varias = [Suscripcion(**Navegador.nuevo().datos) for _ in range(30)]
    await asyncio.gather(*(conducto.enviar(s, MENSAJE) for s in varias))
    assert (servicio.llamadas, servicio.maximo) == (30, alertas.A_LA_VEZ) == (30, 8)
    varias = [Suscripcion(**Navegador.nuevo(c).datos) for c in ("iphone", "firefox") * 10]
    await asyncio.gather(*(conducto.enviar(s, MENSAJE) for s in varias))
    assert servicio.maximo == 16


async def test_solo_ocho_plazos_vencidos_seguidos_apagan_un_servicio_y_por_una_revision(
    vigilante: Vigilante, reloj: dict[str, float]
) -> None:
    """Uno que contesta de vez en cuando se sigue llamando, y lo que no es un plazo vencido no cuenta. Con
    `ConnectTimeout`: también vale el de una conexión que no abre."""
    vence = Resultado(Que.QUIZA, webpush.Servicio.GOOGLE, "ConnectTimeout")
    bien = Resultado(Que.SALIO, webpush.Servicio.GOOGLE, "201")
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)

    async def manda(contesta: Resultado, veces: int, clase: str = "android") -> set[Que]:
        servicio.contesta = contesta
        suyas = [Suscripcion(**Navegador.nuevo(clase).datos) for _ in range(veces)]
        return {(await conducto.enviar(s, MENSAJE)).que for s in suyas}

    for otro in (bien, Resultado(Que.QUIZA, webpush.Servicio.GOOGLE, "503")):
        assert await manda(vence, 7) == {Que.QUIZA}
        assert await manda(otro, 1) == {otro.que}
    assert await manda(vence, 8) == {Que.QUIZA}
    assert await manda(bien, 1) == {Que.NO_SE_LLAMO}
    assert await manda(bien, 1, "iphone") == {Que.SALIO}
    conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
    assert await manda(bien, 1) == {Que.SALIO}


async def test_un_plazo_suelto_no_calla_el_evento_de_un_servicio_que_se_cae(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture
) -> None:
    servicio = Servicio(Resultado(Que.QUIZA, webpush.Servicio.GOOGLE, "TimeoutError"))
    for veces in (1, 10, 10):
        conducto = _Conducto(servicio, vigilante, reloj["t"] + 30)
        for _ in range(veces):
            await conducto.enviar(SUSCRIPCION, MENSAJE)
        vigilante._decir_que_fallo(conducto)
    assert [r.getMessage().split("aceptó ")[1] for r in caplog.records] == [
        "1 de 1 envíos (google: sin respuesta)",
        "10 de 10 envíos (google: no contesta)",
    ]


class _SinEsperar(selectors.DefaultSelector):
    """En vez de esperar, adelanta la hora: un plazo de 30 s se prueba de verdad y no tarda."""

    ahora = 0.0

    def select(self, timeout: float | None = None) -> list[tuple[selectors.SelectorKey, int]]:
        self.ahora += max(timeout or 0.0, 0.0)
        return super().select(0)


class _BucleSinEsperar(asyncio.SelectorEventLoop):
    def __init__(self) -> None:
        self._hora = _SinEsperar()
        super().__init__(self._hora)

    def time(self) -> float:
        return self._hora.ahora


class _Lento(Servicio):
    async def enviar(self, suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
        await asyncio.sleep(5)
        return await super().enviar(suscripcion, mensaje)


@pytest.mark.ac("AC-45.15")
def test_con_varios_turnos_a_la_vez_ninguno_se_queda_siempre_sin_que_se_le_llame() -> None:
    """Ocho restaurantes de 20 aparatos y un servicio que tarda 5 s en cada envío: en 30 s caben 48 de 168, y
    a dos no se les llama a nadie. En la siguiente van ellos primero, no los que se quedaron a medias. Con
    `A_LA_VEZ` turnos, que es lo que `Sala` (test_alertas.py de integración) no puede probar."""
    lugares = [uuid4() for _ in range(8)]
    llamado: Counter[UUID] = Counter()

    async def revisiones(bucle: _BucleSinEsperar) -> None:
        vigilante = Vigilante(async_session, "", None, 10, mensajero=_Lento(), reloj=bucle.time)

        async def al_personal(lugar: UUID, conducto: _Conducto, _: alertas._Ronda) -> set[Que]:
            envios = [(SUSCRIPCION, MENSAJE)] * 20
            contestaron = {r.que for r in await telefonos_comun.repartir(conducto, envios)}
            llamado[lugar] += contestaron != {Que.NO_SE_LLAMO}
            return contestaron

        async def al_dueno(_: UUID, conducto: _Conducto, __: alertas._Ronda) -> set[Que]:
            return {(await conducto.enviar(SUSCRIPCION, MENSAJE)).que}

        vigilante._al_personal = al_personal  # type: ignore[method-assign, assignment]
        vigilante._al_dueno = al_dueno  # type: ignore[method-assign, assignment]
        for _ in range(4):
            empezo = bucle.time()
            await vigilante._notificar(lugares, alertas._Ronda(corte=empezo + 60))
            assert 30 <= bucle.time() - empezo <= 35  # el tiempo se acabó: si no, no prueba nada
            await asyncio.sleep(INTERVALO_CIERRE_SEGUNDOS)

    bucle = _BucleSinEsperar()
    try:
        bucle.run_until_complete(revisiones(bucle))
    finally:
        bucle.close()
    assert [llamado[lugar] for lugar in lugares] == [4, 4, 4, 4, 2, 2, 2, 2]


def test_la_revision_solo_llega_a_la_base_por_su_puerta() -> None:
    """`Vigilante._sesion` pone el plazo de las consultas: una sesión abierta sin pasar por ahí puede quedarse
    esperando para siempre."""
    [clase] = [
        n
        for n in ast.parse(inspect.getsource(alertas)).body
        if isinstance(n, ast.ClassDef) and n.name == "Vigilante"
    ]
    usan = {
        metodo.name
        for metodo in clase.body
        if isinstance(metodo, ast.FunctionDef | ast.AsyncFunctionDef)
        for n in ast.walk(metodo)
        if isinstance(n, ast.Attribute) and n.attr == "fabrica"
    }
    assert usan == {"__init__", "_sesion"}
