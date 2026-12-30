"""T-4.61 · lo que la revisión decide sin la base: los plazos, el texto del correo y qué contesta el conducto
a cada notificación (ADR-025 §5). Con la base: `tests/integration/test_alertas.py`."""

from __future__ import annotations

import ast
import asyncio
import inspect
import logging
import selectors
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from app.core import webpush
from app.core.webpush import ErrorSuscripcion, Mensaje, Mensajero, Que, Resultado, Suscripcion
from app.db import async_session
from app.services import alertas, telefonos_comun, telefonos_dueno, telefonos_personal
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


def test_los_ultimos_diez_segundos_son_de_los_duenos() -> None:
    """Aunque el último envío a su personal tarde lo más que puede, a un dueño todavía le quedan 5 s. Y mientras
    acaban ésos, los dos turnos caben en las conexiones de un servicio."""
    assert alertas.RESERVA_DE_LOS_DUENOS_S == 10 == alertas.PLAZO_DEL_PERSONAL_S / 2
    assert alertas.RESERVA_DE_LOS_DUENOS_S >= 2 * webpush.PLAZO_S
    assert 2 * alertas.A_LA_VEZ <= webpush.CONEXIONES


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
    conducto = _Conducto(Servicio(contesta), vigilante, reloj["t"])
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
    conducto = _Conducto(servicio, vigilante, reloj["t"])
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
    conducto = _Conducto(servicio, vigilante, reloj["t"])
    await conducto.enviar(SUSCRIPCION, MENSAJE)
    vigilante._decir_que_fallo(conducto)
    assert caplog.records == []


@pytest.mark.ac("AC-45.16")
async def test_a_quien_pidio_esperar_se_le_contesta_sin_llamarlo(
    vigilante: Vigilante, reloj: dict[str, float]
) -> None:
    """Por su dirección: otro teléfono del mismo servicio recibe. La memoria guarda sólo su huella."""
    espera = Servicio(Resultado(Que.ESPERAR, webpush.Servicio.GOOGLE, "429", 600))
    await _Conducto(espera, vigilante, reloj["t"]).enviar(SUSCRIPCION, MENSAJE)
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
    conducto = _Conducto(servicio, vigilante, reloj["t"])
    reloj["t"] += 30
    assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is Que.NO_SE_LLAMO
    vigilante._decir_que_fallo(conducto)
    assert servicio.llamadas == 0 and caplog.records == []


async def test_como_mucho_ocho_notificaciones_a_la_vez_por_servicio(
    vigilante: Vigilante, reloj: dict[str, float]
) -> None:
    servicio = Servicio()
    conducto = _Conducto(servicio, vigilante, reloj["t"])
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
    conducto = _Conducto(servicio, vigilante, reloj["t"])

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
    conducto = _Conducto(servicio, vigilante, reloj["t"])
    assert await manda(bien, 1) == {Que.SALIO}


async def test_un_plazo_suelto_no_calla_el_evento_de_un_servicio_que_se_cae(
    vigilante: Vigilante, reloj: dict[str, float], caplog: pytest.LogCaptureFixture
) -> None:
    servicio = Servicio(Resultado(Que.QUIZA, webpush.Servicio.GOOGLE, "TimeoutError"))
    for veces in (1, 10, 10):
        conducto = _Conducto(servicio, vigilante, reloj["t"])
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


def _corre(escena: Callable[[_BucleSinEsperar], Coroutine[Any, Any, None]]) -> None:
    bucle = _BucleSinEsperar()
    try:
        bucle.run_until_complete(escena(bucle))
    finally:
        bucle.close()


class _Tarda(Servicio):
    """Contesta que salió, a los `segundos`. `maximo` es cuántos envíos llegó a tener en curso a la vez."""

    def __init__(self, segundos: float) -> None:
        super().__init__()
        self.segundos = segundos
        self.en_curso = self.maximo = 0

    async def enviar(self, suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
        self.en_curso += 1
        self.maximo = max(self.maximo, self.en_curso)
        await asyncio.sleep(self.segundos)
        self.en_curso -= 1
        return await super().enviar(suscripcion, mensaje)


class _Muchos:
    """Varios restaurantes con comandas que ya le tocan a su dueño, con `A_LA_VEZ` turnos: lo que `Sala` (los
    mismos caminos con la base, de uno en uno) no puede probar. Lo de verdad es la revisión, el conducto y
    `repartir`; lo falso, la base, el servicio y la hora."""

    def __init__(
        self, monkeypatch: pytest.MonkeyPatch, cuantos: int, aparatos: int, tarda: float
    ) -> None:
        self.lugares = [uuid4() for _ in range(cuantos)]
        self.aparatos = aparatos
        self.servicio = _Tarda(tarda)
        # Por revisión, cada envío que se empezó: en qué segundo, de qué restaurante y a quién.
        self.envios: list[list[tuple[float, int, str]]] = []
        ahora = datetime(2026, 12, 25, tzinfo=UTC)
        fila = SimpleNamespace(mesa=7, mesa_id=uuid4(), creada_en=ahora, confirmada=False)

        async def las_de(*_: Any) -> tuple[list[Any], datetime]:
            return [fila], ahora

        @asynccontextmanager
        async def sin_base(_: Vigilante) -> AsyncIterator[Any]:
            yield AsyncMock()

        async def al_personal(
            _: Any, mensajero: Mensajero, que: Any
        ) -> telefonos_personal.Avisados:
            envios = await self._reparte(mensajero, que.restaurante_id, "personal", self.aparatos)
            salieron = sum(e.resultado.que is Que.SALIO for e in envios)
            return telefonos_personal.Avisados(salieron, envios)

        async def al_dueno(_: Any, mensajero: Mensajero, que: Any) -> list[Any]:
            return await self._reparte(mensajero, que.restaurante_id, "dueño", 1)

        monkeypatch.setattr(alertas, "_las_de", las_de)
        monkeypatch.setattr(alertas, "anotar_vistas", AsyncMock())
        monkeypatch.setattr(Vigilante, "_sesion", sin_base)
        monkeypatch.setattr(telefonos_personal, "avisar_comandas", al_personal)
        monkeypatch.setattr(telefonos_dueno, "avisar_comandas", al_dueno)

    async def _reparte(self, por: Mensajero, de: UUID, quien: str, cuantos: int) -> list[Any]:
        """Un mensaje por teléfono; el tema dice de quién es, para saber cuándo se empezó."""
        mensaje = Mensaje(carga=b"{}", vida_s=240, tema=f"{self.lugares.index(de)} {quien}")
        contestaron = await telefonos_comun.repartir(por, [(SUSCRIPCION, mensaje)] * cuantos)
        return [SimpleNamespace(resultado=r) for r in contestaron]

    def revisa(self, veces: int) -> list[list[tuple[float, int, str]]]:
        async def todas(bucle: _BucleSinEsperar) -> None:
            enviar = self.servicio.enviar

            async def anota(suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
                lugar, quien = mensaje.tema.split()
                self.envios[-1].append((round(bucle.time() - empezo, 3), int(lugar), quien))
                return await enviar(suscripcion, mensaje)

            self.servicio.enviar = anota  # type: ignore[method-assign]
            vigilante = Vigilante(
                async_session, "", None, 10, mensajero=self.servicio, reloj=bucle.time
            )
            for _ in range(veces):
                empezo = bucle.time()
                self.envios.append([])
                await vigilante._notificar(self.lugares, alertas._Ronda(corte=empezo + 60))
                await asyncio.sleep(INTERVALO_CIERRE_SEGUNDOS)

        _corre(todas)
        return self.envios

    def veces(self, quien: str) -> list[int]:
        """En cuántas revisiones se le llamó a alguien así de cada restaurante."""
        por_revision = [{lugar for _, lugar, a in r if a == quien} for r in self.envios]
        return [sum(n in r for r in por_revision) for n in range(len(self.lugares))]


@pytest.mark.ac("AC-45.15")
@pytest.mark.parametrize("tarda", [1.5, 4.9])
def test_con_un_servicio_lento_a_todos_los_duenos_se_les_llama_en_cada_revision(
    monkeypatch: pytest.MonkeyPatch, tarda: float
) -> None:
    """Ocho restaurantes de 20 aparatos: el personal solo gastaría la revisión entera. En el segundo 20 se le
    deja de llamar y lo que queda es de los dueños, también del de quien no alcanzó turno para su personal."""
    muchos = _Muchos(monkeypatch, 8, 20, tarda)
    revisiones = muchos.revisa(4)
    assert muchos.veces("dueño") == [4] * 8
    for envios in revisiones:
        assert 20 - tarda <= max(cuando for cuando, _, quien in envios if quien == "personal") < 20


@pytest.mark.ac("AC-45.15")
def test_un_envio_al_personal_en_curso_no_ocupa_el_turno_de_un_dueno(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """En el segundo 19.6 salen ocho envíos al personal, que acaban en el 24.5. A los dueños se les llama en el
    20, sin esperarlos; sólo espera el del restaurante de esos ocho, que aún no sabe si a alguno le salió."""
    [envios] = _Muchos(monkeypatch, 8, 20, 4.9).revisa(1)
    en_curso = [lugar for cuando, lugar, _ in envios if cuando == 19.6]
    assert en_curso == [en_curso[0]] * 8
    duenos = [(cuando, lugar) for cuando, lugar, quien in envios if quien == "dueño"]
    assert [cuando for cuando, _ in duenos] == [20.0] * 7 + [24.5]
    assert duenos[-1][1] == en_curso[0]


@pytest.mark.ac("AC-45.15")
def test_un_dueno_en_la_fila_del_personal_pasa_a_su_turno_en_el_segundo_veinte() -> None:
    """Llega en el 19.5, detrás de ocho envíos al personal que acaban en el 23.9: no los espera, ni se queda
    sin turno por haber llegado antes de la reserva."""

    async def escena(bucle: _BucleSinEsperar) -> None:
        vigilante = Vigilante(async_session, "", None, 10, reloj=bucle.time)
        conducto = _Conducto(_Tarda(4.9), vigilante, bucle.time())
        await asyncio.sleep(19)
        async with asyncio.TaskGroup() as todos:
            for _ in range(8):
                todos.create_task(conducto.del_personal.enviar(SUSCRIPCION, MENSAJE))
            await asyncio.sleep(0.5)
            assert (await conducto.enviar(SUSCRIPCION, MENSAJE)).que is Que.SALIO
            assert bucle.time() == pytest.approx(20 + 4.9)

    _corre(escena)


@pytest.mark.ac("AC-45.15")
def test_en_la_reserva_hay_como_mucho_dos_turnos_en_curso_por_servicio() -> None:
    """El del personal que acaba y el de los dueños que empieza, aunque esperen cuarenta teléfonos de cada uno:
    con más no habría conexión para todos (`webpush.CONEXIONES`) y parecería que el servicio no contesta."""
    servicio = _Tarda(4.9)

    async def escena(bucle: _BucleSinEsperar) -> None:
        vigilante = Vigilante(async_session, "", None, 10, reloj=bucle.time)
        conducto = _Conducto(servicio, vigilante, bucle.time())
        await asyncio.sleep(19)
        async with asyncio.TaskGroup() as todos:
            for por in (conducto.del_personal, conducto):
                for _ in range(40):
                    todos.create_task(por.enviar(SUSCRIPCION, MENSAJE))
            await asyncio.sleep(0.5)
            assert servicio.maximo == alertas.A_LA_VEZ

    _corre(escena)
    assert servicio.maximo == 2 * alertas.A_LA_VEZ


@pytest.mark.ac("AC-45.15")
def test_con_varios_turnos_a_la_vez_ninguno_se_queda_siempre_sin_que_se_le_llame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A 4.9 s por envío alcanza para el personal de cinco. En la siguiente van primero los otros tres, aunque a
    su dueño sí se le haya llamado."""
    muchos = _Muchos(monkeypatch, 8, 20, 4.9)
    uno, dos, *_ = [{n for _, n, q in r if q == "personal"} for r in muchos.revisa(4)]
    assert uno == {0, 1, 2, 3, 4} and dos > {5, 6, 7}
    assert min(muchos.veces("personal")) == 2


@pytest.mark.ac("AC-45.15")
def test_con_un_servicio_rapido_la_reserva_no_cambia_nada(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ni cuántos envíos salen, ni cuándo, ni en qué orden: los dueños van en la misma fila que el personal, de
    ocho en ocho, y todo acaba antes de que empiece."""
    con = _Muchos(monkeypatch, 8, 20, 0.3).revisa(3)
    for envios in con:
        assert [cuando for cuando, *_ in envios] == [round(n // 8 * 0.3, 3) for n in range(8 * 21)]
    monkeypatch.setattr(alertas, "PLAZO_DEL_PERSONAL_S", alertas.PLAZO_DE_LAS_NOTIFICACIONES_S)
    assert _Muchos(monkeypatch, 8, 20, 0.3).revisa(3) == con


NADIE = {Que.NO_SE_LLAMO}


@pytest.mark.parametrize(
    ("personal", "dueno", "completo"),
    [
        (NADIE, NADIE, None),
        (NADIE, set(), None),
        (set(), NADIE, None),
        (NADIE, {Que.SALIO}, None),
        ({Que.SALIO}, NADIE, False),
        ({Que.SALIO, Que.NO_SE_LLAMO}, NADIE, False),
        ({Que.SALIO, Que.NO_SE_LLAMO}, {Que.QUIZA}, True),
        ({Que.SALIO}, {Que.SALIO, Que.NO_SE_LLAMO}, True),
        (set(), {Que.SALIO}, True),
        ({Que.SALIO}, set(), True),
        (set(), set(), True),
    ],
)
async def test_quien_conserva_su_lugar_en_la_fila(
    vigilante: Vigilante,
    monkeypatch: pytest.MonkeyPatch,
    personal: set[Que],
    dueno: set[Que],
    completo: bool | None,
) -> None:
    """`None`, y lo conserva: al que no se le llamó a nadie, o a nadie de su personal. `False`, a medias: al que
    sólo le faltó el dueño. Un conjunto vacío es que no había a quién."""
    monkeypatch.setattr(vigilante, "_al_personal", AsyncMock(return_value=personal))
    monkeypatch.setattr(vigilante, "_al_dueno", AsyncMock(return_value=dueno))
    conducto = _Conducto(Servicio(), vigilante, 0)
    assert await vigilante._su_turno(uuid4(), conducto, alertas._Ronda(corte=60)) is completo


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
