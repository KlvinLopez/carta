"""El latido no espera a la base más de `PLAZO_LECTURA_LATIDO_S` (T-4.89, ADR-018 puntos 4 y 5).

El teléfono da por caída una línea que calla 40 s, contando con que el servidor habla tras 25. El
latido lee el estado antes de salir: con la base sin contestar esperaba lo que ella tardara, y todos
los teléfonos cerraban, leían y volvían a abrir a la vez.

Corren en un bucle con **su propio reloj** (`_BucleDePrueba`): cuando no queda nada por hacer, salta
al siguiente temporizador. Los segundos son los de verdad (25, 5, 40) y no dependen de la máquina."""

from __future__ import annotations

import asyncio
import gc
import json
import logging
import re
import selectors
from collections.abc import AsyncGenerator, Awaitable, Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest

from app.core.config import LATIDO_ADR_S, settings
from app.core.registro import request_id_actual
from app.services import avisos
from app.services.sesion import CacheEstados, Vuelo

EVENTOS = Path(__file__).resolve().parents[2] / "frontend/src/compartido/eventos"
CANAL = EVENTOS / "canal.ts"
MUCHOS = EVENTOS / "muchos-telefonos.test.ts"
# Lo que le queda al latido para cruzar la red y el intermediario antes de que el teléfono se canse.
MARGEN_DE_LLEGADA_S = 10
SILENCIO_CON_LA_BASE_PARADA_S = LATIDO_ADR_S + avisos.PLAZO_LECTURA_LATIDO_S


class _SinEspera(selectors.DefaultSelector):
    bucle: _BucleDePrueba

    def select(self, timeout: float | None = None) -> list[tuple[selectors.SelectorKey, int]]:
        if timeout is None:
            raise AssertionError("La prueba espera algo que nadie va a hacer.")
        self.bucle.hora += max(timeout, 0)
        return super().select(0)


class _BucleDePrueba(asyncio.SelectorEventLoop):
    def __init__(self) -> None:
        self.hora = 1000.0
        self.quejas: list[dict[str, Any]] = []
        selector = _SinEspera()
        selector.bucle = self
        super().__init__(selector)
        self.set_exception_handler(lambda _bucle, contexto: self.quejas.append(contexto))

    def time(self) -> float:
        # Mirar la hora también la mueve: con decimales, a los 25 s se leen 24.999… y quien pregunta
        # «¿cuánto falta?» recibe 0; con un reloj quieto preguntaría sin fin.
        self.hora += 1e-9
        return self.hora


@pytest.fixture(autouse=True)
def plazos_de_verdad(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", LATIDO_ADR_S)
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 100_000.0)


def _correr(prueba: Callable[[], Awaitable[None]]) -> None:
    async def con_quejas() -> None:
        await prueba()
        await asyncio.sleep(1)
        gc.collect()  # una tarea que falló y nadie recogió se queja al recogerla

    bucle: list[_BucleDePrueba] = []

    def fabrica() -> _BucleDePrueba:
        bucle.append(_BucleDePrueba())
        return bucle[0]

    with asyncio.Runner(loop_factory=fabrica) as corredor:
        corredor.run(con_quejas())
        assert bucle[0].quejas == []


def _hora() -> float:
    return asyncio.get_running_loop().time()


class Base:
    """Lo que tarda la base en contestar, y cuántas lecturas tiene abiertas."""

    def __init__(self, version: str = "v1") -> None:
        self.contesta = asyncio.Event()
        self.version: str | Exception = version
        self.pedidas = 0
        self.abiertas = 0
        self.mas_abiertas = 0
        self.canceladas = 0

    async def leer(self, _clave: UUID) -> str:
        self.pedidas += 1
        self.abiertas += 1
        self.mas_abiertas = max(self.mas_abiertas, self.abiertas)
        try:
            await self.contesta.wait()
        except asyncio.CancelledError:
            self.canceladas += 1
            raise
        finally:
            self.abiertas -= 1
        if isinstance(self.version, Exception):
            raise self.version
        return self.version

    def contestar_en(self, segundos: float) -> None:
        asyncio.get_running_loop().call_later(segundos, self.contesta.set)


class Telefono:
    """Lo que llega por una línea, con la hora a la que llegó."""

    def __init__(self, registro: avisos.Registro, clave: UUID, version: Any = str) -> None:
        self.linea = registro.abrir(
            registro.mesa,
            clave,
            restaurante_id=uuid4(),
            identidad=uuid4(),
            ip=str(uuid4()),
            version=version,
            tope_restaurante=1500,
        )
        self.flujo: AsyncGenerator[bytes, None] = avisos.flujo(self.linea, "v1", reloj=_hora)
        self.empezo = _hora()

    async def mensaje(self) -> tuple[float, str, Any]:
        """Segundos desde que se abrió la línea, el evento y lo que dice."""
        crudo = (await anext(self.flujo)).decode()
        datos = json.loads(crudo.split("data: ", 1)[1])
        return round(_hora() - self.empezo, 3), datos["evento"], datos.get("etag")

    async def abrir(self) -> Telefono:
        assert (await self.mensaje())[1] == "hola"
        return self


def _registro(leer: Callable[..., Awaitable[Any]]) -> avisos.Registro:
    registro = avisos.Registro(reloj=_hora)
    registro.mesa.lector = leer
    return registro


def _turnos_libres(registro: avisos.Registro) -> int:
    return registro.lecturas._value


# ---------------------------------------------------------------------------
# Los números, atados
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.13")
def test_el_latido_sale_con_margen_antes_de_que_el_telefono_se_canse() -> None:
    """Silencio del servidor + plazo de la lectura + margen ≤ plazo del teléfono. Quien suba uno de
    los dos primeros, o baje el del teléfono, cae aquí."""
    hallada = re.search(r"PLAZO_SILENCIO_MS = ([\d_]+)", CANAL.read_text(encoding="utf-8"))
    assert hallada is not None, "canal.ts ya no declara PLAZO_SILENCIO_MS"
    del_telefono = int(hallada[1].replace("_", "")) / 1000
    assert SILENCIO_CON_LA_BASE_PARADA_S + MARGEN_DE_LLEGADA_S <= del_telefono


@pytest.mark.ac("AC-40.4")
def test_las_ventanas_con_que_se_simulan_muchos_telefonos_son_las_del_servidor() -> None:
    """`muchos-telefonos.test.ts` mide la estampida con la ventana de reconexión que mandaría este
    servidor. Es una copia: si la fórmula cambia, la prueba y el informe se rehacen."""
    hallada = re.search(r"VENTANA_S = \{([^}]+)\}", MUCHOS.read_text(encoding="utf-8"))
    assert hallada is not None, "muchos-telefonos.test.ts ya no declara VENTANA_S"
    copia = {int(k): int(v) for k, v in re.findall(r"(\d+): (\d+)", hallada[1])}
    registro = avisos.Registro()
    de_verdad = {}
    for lineas in copia:
        registro.total = lineas
        de_verdad[lineas] = registro.ventana_reconexion()
    assert len(copia) >= 5
    assert copia == de_verdad


# ---------------------------------------------------------------------------
# La base no contesta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.13")
@pytest.mark.ac("AC-40.3")
def test_con_la_base_parada_el_latido_sale_sin_version_y_a_su_hora() -> None:
    """Seis líneas con cuatro turnos de lectura: las dos que ni siquiera consiguieron turno también
    hablan. Y lo repiten cada vez mientras la base siga parada."""

    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        telefonos = [await Telefono(registro, uuid4()).abrir() for _ in range(6)]
        for vuelta in (1, 2, 3):
            llegaron = await asyncio.gather(*(t.mensaje() for t in telefonos))
            esperado = (vuelta * SILENCIO_CON_LA_BASE_PARADA_S, "latido", None)
            assert llegaron == [esperado] * 6
        for t in telefonos:
            await t.flujo.aclose()

    _correr(prueba)


@pytest.mark.ac("AC-40.13")
def test_con_la_base_parada_diez_minutos_no_se_acumulan_lecturas() -> None:
    """Como mucho una por línea y cuatro con conexión (los turnos); al irse las líneas, ninguna."""

    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        telefonos = [await Telefono(registro, uuid4()).abrir() for _ in range(6)]
        antes = len(asyncio.all_tasks())
        for _ in range(20):
            await asyncio.gather(*(t.mensaje() for t in telefonos))
            assert len(asyncio.all_tasks()) <= antes + len(telefonos)
        assert base.mas_abiertas == avisos.LECTURAS_SIMULTANEAS
        for t in telefonos:
            await t.flujo.aclose()
        await asyncio.sleep(0.001)
        assert base.abiertas == 0
        assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS
        assert len(asyncio.all_tasks()) == antes

    _correr(prueba)


@pytest.mark.ac("AC-40.13")
def test_mientras_no_conteste_no_se_pide_otra_ni_se_abren_mas_conexiones() -> None:
    """El latido siguiente espera **la misma** lectura. Soltarla y pedir otra deja su turno al
    siguiente, que abre otra conexión que tampoco contesta: con 300 líneas y la base 120 s parada
    se amontonaban cientos del lado de PostgreSQL (medido, informe de T-4.89)."""

    async def prueba() -> None:
        base = Base("v2")
        telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
        base.contestar_en(87)
        for vuelta in (1, 2):
            assert await telefono.mensaje() == (30 * vuelta, "latido", None)
            assert (base.pedidas, base.abiertas, base.canceladas) == (1, 1, 0)
        # El tercer latido sale a los 85 s, y la de los 25 le contesta a los 87.
        assert await telefono.mensaje() == (87, "latido", "v2")
        assert base.pedidas == 1
        assert await telefono.mensaje() == (112, "latido", "v2")
        assert base.pedidas == 2
        await telefono.flujo.aclose()

    _correr(prueba)


# ---------------------------------------------------------------------------
# La línea se acaba mientras el latido espera (AC-40.4)
# ---------------------------------------------------------------------------


def _con_vida(monkeypatch: pytest.MonkeyPatch, segundos: float) -> None:
    """La vida de la línea, sin azar: con él, esto fallaba en 2 de cada 100 corridas."""
    monkeypatch.setattr(avisos, "vida_de_linea", lambda _base: segundos)


async def _hasta_que_cierre(telefono: Telefono) -> tuple[list[tuple[float, str, Any]], float]:
    """Todo lo que llega, y a los cuántos segundos se cierra."""
    llegaron = []
    while True:
        try:
            llegaron.append(await telefono.mensaje())
        except StopAsyncIteration:
            return llegaron, _hora() - telefono.empezo


@pytest.mark.ac("AC-40.4")
@pytest.mark.parametrize(
    ("vida", "cambio_a_los"),
    [(480, None), (600, None), (714.9, None), (716, None), (719.9, None), (720, None), (720, 4.9)],
)
def test_una_conexion_que_no_contesta_nunca_se_suelta_al_acabar_la_vida_de_la_linea(
    vida: float, cambio_a_los: float | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Y la línea se cierra a su hora, no cuando el latido se canse de esperar. El último empieza a los
    715 s; con un `cambio` a los 4.9 s, a los 719.9, y cerraba a los 724.9: pasados los 12 minutos."""
    _con_vida(monkeypatch, vida)

    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        telefono = await Telefono(registro, uuid4()).abrir()
        if cambio_a_los is not None:
            asyncio.get_running_loop().call_later(cambio_a_los, telefono.linea.avisar_cambio, "v2")
        _, cerro = await _hasta_que_cierre(telefono)
        assert cerro == pytest.approx(vida, abs=0.001)
        await asyncio.sleep(0.001)
        assert (base.pedidas, base.abiertas) == (1, 0)
        assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS

    _correr(prueba)


@pytest.mark.ac("AC-40.4")
@pytest.mark.parametrize(
    ("vida", "tarda", "ultimo"),
    [
        (25.5, 0.2, (25.2, "latido", "v2")),  # contesta a tiempo: sale como siempre
        (25.5, 2, None),  # la base está sana, sólo que a la línea le queda medio segundo
        (30, 4.9, (29.9, "latido", "v2")),
        (29.9, 4.95, None),
    ],
)
def test_con_la_base_sana_un_latido_del_final_no_retrasa_el_cierre_ni_da_una_falsa_alarma(
    vida: float,
    tarda: float,
    ultimo: tuple[float, str, str] | None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Si la línea se acaba antes de que la lectura conteste no sale ningún latido: uno sin versión no
    le diría nada a nadie, y en el registro contaría como una base que no contesta en 5 s."""
    caplog.set_level(logging.WARNING, logger=avisos.log.name)
    _con_vida(monkeypatch, vida)

    async def prueba() -> None:
        antes = len(asyncio.all_tasks())
        registro = _registro(BaseLenta(tarda).leer)
        telefono = await Telefono(registro, uuid4(), lambda _foto: "v2").abrir()
        llegaron, cerro = await _hasta_que_cierre(telefono)
        assert llegaron == ([] if ultimo is None else [ultimo])
        assert cerro == pytest.approx(vida, abs=0.001)
        await asyncio.sleep(0.001)
        assert len(asyncio.all_tasks()) == antes  # ninguna lectura abierta
        assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS

    _correr(prueba)
    assert _renglones(caplog) == []


@pytest.mark.ac("AC-40.4")
@pytest.mark.ac("AC-40.13")
@pytest.mark.parametrize("cambio_a_los", [None, 4.9, 12.3, 26, 29.9])
def test_entre_el_ultimo_mensaje_y_el_cierre_no_pasan_mas_de_treinta_segundos(
    cambio_a_los: float | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El último latido puede no salir, así que el teléfono espera el cierre desde el mensaje anterior.
    Con la base parada los mensajes van cada 30 s: aquí la línea acaba en cada medio segundo de una
    vuelta entera, y un `cambio` corre la vuelta. A los 40 s la daría por caída."""

    async def prueba() -> None:
        for medio in range(61):
            vida = 60 + medio / 2
            _con_vida(monkeypatch, vida)
            telefono = await Telefono(_registro(Base().leer), uuid4()).abrir()
            if cambio_a_los is not None:
                bucle = asyncio.get_running_loop()
                bucle.call_later(cambio_a_los, telefono.linea.avisar_cambio, "v2")
            llegaron, cerro = await _hasta_que_cierre(telefono)
            assert cerro == pytest.approx(vida, abs=0.001)
            assert cerro - llegaron[-1][0] <= 30.001

    _correr(prueba)


@pytest.mark.ac("AC-40.4")
@pytest.mark.parametrize("contesta_a_los", [26.9999, 27, 27.0001, 28])
@pytest.mark.parametrize(
    "contesta",
    ["v2", avisos.SinAcceso("retirado"), RuntimeError("la conexión se cortó")],
    ids=["version", "ya-no-vale", "falla"],
)
def test_la_lectura_a_medias_no_deja_nada_aunque_conteste_al_cerrarse_la_linea(
    contesta: str | Exception, contesta_a_los: float, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La línea se cierra a los 27 s, con el latido esperando desde los 25; la base contesta justo
    antes, a la vez, justo después o un segundo más tarde."""
    _con_vida(monkeypatch, 27)

    async def prueba() -> None:
        antes = len(asyncio.all_tasks())
        base = Base()
        base.version = contesta
        registro = _registro(base.leer)
        telefono = await Telefono(registro, uuid4()).abrir()
        base.contestar_en(contesta_a_los)
        llegaron, cerro = await _hasta_que_cierre(telefono)
        assert cerro == pytest.approx(27, abs=0.001)
        if contesta_a_los > 27:
            assert llegaron == []
        await asyncio.sleep(0.001)
        assert (base.pedidas, base.abiertas) == (1, 0)
        assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS
        assert len(asyncio.all_tasks()) == antes
        assert registro.total == 0

    _correr(prueba)


@pytest.mark.ac("AC-40.4")
def test_lo_que_llega_mientras_la_linea_se_acaba_sale_antes_de_cerrar(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _con_vida(monkeypatch, 27)

    async def prueba() -> None:
        for avisar, sale in (
            (lambda linea: linea.avisar_cambio("v3"), ("cambio", "v3")),
            (lambda linea: linea.terminar("retirado"), ("fin", None)),
        ):
            telefono = await Telefono(_registro(Base().leer), uuid4()).abrir()
            asyncio.get_running_loop().call_later(26, avisar, telefono.linea)
            llegaron, cerro = await _hasta_que_cierre(telefono)
            assert llegaron == [(27, *sale)]
            assert cerro == pytest.approx(27, abs=0.001)

    _correr(prueba)


@pytest.mark.ac("AC-40.13")
def test_al_volver_la_base_el_latido_vuelve_a_llevar_la_version() -> None:
    """La lectura que se quedó esperando termina sola y suelta su turno. Que falle tampoco se nota."""

    async def prueba() -> None:
        for final in ("v2", RuntimeError("la conexión se cortó")):
            base = Base()
            base.version = final
            registro = _registro(base.leer)
            telefono = await Telefono(registro, uuid4()).abrir()
            base.contestar_en(40)
            assert await telefono.mensaje() == (30, "latido", None)
            siguiente = asyncio.ensure_future(telefono.mensaje())
            await asyncio.sleep(11)
            assert (base.pedidas, base.abiertas, base.canceladas) == (1, 0, 0)
            assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS
            base.version = "v2"
            assert await siguiente == (55, "latido", "v2")
            await telefono.flujo.aclose()

    _correr(prueba)


# ---------------------------------------------------------------------------
# Lo que no cambia
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.3")
def test_una_lectura_lenta_que_llega_a_tiempo_lleva_la_version() -> None:
    async def prueba() -> None:
        base = Base("v2")
        telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
        base.contestar_en(LATIDO_ADR_S + avisos.PLAZO_LECTURA_LATIDO_S - 0.5)
        assert await telefono.mensaje() == (29.5, "latido", "v2")
        assert await telefono.mensaje() == (54.5, "latido", "v2")
        assert base.pedidas == 2  # una por latido, como antes
        await telefono.flujo.aclose()

    _correr(prueba)


@pytest.mark.ac("AC-40.3")
def test_vencer_el_plazo_de_una_linea_no_corta_la_lectura_que_otra_espera() -> None:
    """El piso se lee una vez para quien coincida (`sesion.Vuelo`, T-4.30). La primera línea lee
    y se cansa a los 30 s; la segunda, que esperaba esa misma lectura desde los 29, la recibe a los
    30.5. Si el plazo la cancelara, la segunda tendría que empezar otra."""

    async def prueba() -> None:
        base = Base("v2")
        memoria: CacheEstados[Any] = CacheEstados(clave="mesa", maximo=10)
        memoria.vida = 60.0
        vuelo: Vuelo[Any] = Vuelo()
        conexion = SimpleNamespace(connection=lambda: asyncio.sleep(0))

        async def de_la_base(_sesion: Any, clave: UUID) -> Any:
            return SimpleNamespace(mesa=clave, version=await base.leer(clave))

        async def lector(clave: UUID) -> Any:
            foto, _ = await vuelo.foto(cast(Any, conexion), memoria, clave, de_la_base)
            return foto

        registro = _registro(lector)
        mesa = uuid4()
        primera = await Telefono(registro, mesa, lambda foto: foto.version).abrir()
        esperando = asyncio.ensure_future(primera.mensaje())
        await asyncio.sleep(4)
        segunda = await Telefono(registro, mesa, lambda foto: foto.version).abrir()
        la_otra = asyncio.ensure_future(segunda.mensaje())
        base.contestar_en(26.5)
        assert await esperando == (30, "latido", None)
        assert await la_otra == (26.5, "latido", "v2")
        assert (base.pedidas, base.canceladas) == (1, 0)
        for t in (primera, segunda):
            await t.flujo.aclose()

    _correr(prueba)


@pytest.mark.ac("AC-40.11")
def test_un_fin_que_llega_mientras_se_espera_sale_al_acabar_la_espera_y_sin_latido() -> None:
    """Igual que antes con la base contestando; con la base parada, al vencer el plazo y no cuando
    ella vuelva."""

    async def prueba() -> None:
        for contesta_a_los, sale_a_los in ((27, 27), (500, 30)):
            base = Base()
            telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
            base.contestar_en(contesta_a_los)
            asyncio.get_running_loop().call_later(26, telefono.linea.terminar, "retirado")
            hora, evento, _ = await telefono.mensaje()
            assert (hora, evento) == (sale_a_los, "fin")
            with pytest.raises(StopAsyncIteration):
                await telefono.mensaje()
            await asyncio.sleep(0.001)
            assert base.abiertas == 0

    _correr(prueba)


# ---------------------------------------------------------------------------
# Quien ya no vale, con lecturas más lentas que el plazo (AC-40.11)
# ---------------------------------------------------------------------------


class BaseLenta:
    """Cada lectura tarda `tarda` segundos. La foto es la hora a la que terminó; con `memoria`, la
    que no se pide a la base sale al instante."""

    def __init__(self, tarda: float, *, memoria: bool = False) -> None:
        self.tarda = tarda
        self.memoria = memoria
        self.falla: Exception | None = None

    async def leer(self, _clave: UUID, *, de_la_base: bool = False) -> float:
        if de_la_base or not self.memoria:
            await asyncio.sleep(self.tarda)
            if self.falla is not None:
                raise self.falla
        return _hora()


def _revocado_a_los(segundos: float) -> tuple[Callable[[float], str], Callable[[], None]]:
    """La versión de quien deja de valer a los `segundos`, sin que salga ningún aviso. La comparten las
    tres audiencias: cada una lanza `SinAcceso` desde aquí con su motivo."""
    desde = [float("inf")]

    def version(foto: float) -> str:
        if foto >= desde[0]:
            raise avisos.SinAcceso("retirado")
        return "v2"

    return version, lambda: desde.__setitem__(0, _hora() + segundos)


@pytest.mark.ac("AC-40.11")
@pytest.mark.parametrize("memoria", [False, True], ids=["sin-memoria", "con-memoria"])
@pytest.mark.parametrize("tarda", [2.6, 4.9, 5.1, 12, 40])
def test_a_quien_ya_no_vale_le_llega_el_fin_en_cuanto_lo_dice_la_lectura(
    tarda: float, memoria: bool
) -> None:
    """Un rechazo cuesta dos lecturas (la foto, y otra de la base que lo confirma), así que con 2.6 s
    cada una ya se pasa del plazo. Lo que tarde de más sólo retrasa el `fin`: antes, la lectura
    acababa entre dos latidos, su respuesta se tiraba y el siguiente pedía otra, hasta el final de la
    vida de la línea."""

    async def prueba() -> None:
        version, revocar = _revocado_a_los(10)
        telefono = Telefono(_registro(BaseLenta(tarda, memoria=memoria).leer), uuid4(), version)
        await telefono.abrir()
        revocar()
        llegaron = [await telefono.mensaje()]
        while llegaron[-1][1] != "fin":
            assert llegaron[-1][1:] == ("latido", None)  # ni un dato mientras tanto
            llegaron.append(await telefono.mensaje())
        lecturas = 1 if memoria else 2
        assert llegaron[-1][0] == pytest.approx(LATIDO_ADR_S + lecturas * tarda)
        with pytest.raises(StopAsyncIteration):
            await telefono.mensaje()

    _correr(prueba)


@pytest.mark.ac("AC-40.11")
@pytest.mark.parametrize("tarda", [4.9, 5.1, 12])
def test_si_lo_que_ya_no_vale_es_la_mesa_el_fin_sale_igual(tarda: float) -> None:
    """Aquí lo dice la propia lectura (410 → `sesion_cerrada`), sin segunda vuelta."""

    async def prueba() -> None:
        base = BaseLenta(tarda)
        base.falla = avisos.SinAcceso("sesion_cerrada")
        telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
        ultimo = await telefono.mensaje()
        while ultimo[1] != "fin":
            ultimo = await telefono.mensaje()
        assert ultimo[0] == pytest.approx(LATIDO_ADR_S + tarda)

    _correr(prueba)


@pytest.mark.ac("AC-40.11")
@pytest.mark.parametrize(
    "falla", [None, RuntimeError("la conexión se cortó")], ids=["bien", "falla"]
)
@pytest.mark.parametrize("tarda", [4.9, 5.1, 12, 40])
def test_quien_si_vale_no_recibe_fin_por_una_lectura_lenta_ni_por_una_que_falla(
    tarda: float, falla: Exception | None
) -> None:
    async def prueba() -> None:
        base = BaseLenta(tarda)
        base.falla = falla
        telefono = await Telefono(_registro(base.leer), uuid4(), lambda _foto: "v2").abrir()
        for _ in range(8):
            assert (await telefono.mensaje())[1] == "latido"
        await telefono.flujo.aclose()

    _correr(prueba)


@pytest.mark.ac("AC-40.11")
def test_una_linea_cerrada_no_se_despierta_por_su_ultima_lectura() -> None:
    """La lectura contesta «ya no vale» justo cuando el teléfono se fue."""

    async def prueba() -> None:
        async def leer(_clave: UUID) -> str:
            try:
                await asyncio.sleep(500)
            except asyncio.CancelledError:
                raise avisos.SinAcceso("retirado") from None
            return "v2"

        telefono = await Telefono(_registro(leer), uuid4()).abrir()
        assert (await telefono.mensaje())[1] == "latido"
        telefono.linea.cerrar()
        telefono.linea._despertar.clear()
        await asyncio.sleep(1)
        assert telefono.linea.tomar_fin() is None
        assert not telefono.linea._despertar.is_set()
        with pytest.raises(StopAsyncIteration):
            await telefono.mensaje()

    _correr(prueba)


@pytest.mark.ac("AC-40.2")
@pytest.mark.ac("AC-40.3")
def test_una_lectura_de_antes_de_un_cambio_ya_mandado_no_da_su_version() -> None:
    """La lectura de los 25 s se queda esperando; a los 40 sale un `cambio` con `v3`; el latido de los
    65 espera esa misma lectura, que a los 67 contesta `v2`. Anunciarla sería volver atrás."""

    async def prueba() -> None:
        base = Base("v2")
        telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
        base.contestar_en(67)
        asyncio.get_running_loop().call_later(40, telefono.linea.avisar_cambio, "v3")
        assert await telefono.mensaje() == (30, "latido", None)
        assert await telefono.mensaje() == (40, "cambio", "v3")
        assert await telefono.mensaje() == (67, "latido", None)
        base.version = "v3"
        assert await telefono.mensaje() == (92, "latido", "v3")
        await telefono.flujo.aclose()

    _correr(prueba)


# ---------------------------------------------------------------------------
# El teléfono se va
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.3")
def test_si_el_telefono_se_va_mientras_se_espera_su_lectura_se_suelta() -> None:
    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        telefono = await Telefono(registro, uuid4()).abrir()
        esperando = asyncio.ensure_future(telefono.mensaje())
        await asyncio.sleep(27)
        assert base.abiertas == 1
        esperando.cancel()
        with pytest.raises(asyncio.CancelledError):
            await esperando
        await asyncio.sleep(0.001)
        assert (base.abiertas, base.canceladas) == (0, 1)
        assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS
        assert registro.total == 0

    _correr(prueba)


@pytest.mark.ac("AC-40.3")
def test_al_irse_el_telefono_la_lectura_se_cancela_una_vez_y_el_flujo_acaba_en_orden() -> None:
    """Se va el teléfono, y la línea la cierran dos: el vigía de la conexión (`RespuestaLinea`) y el
    final del flujo. Una segunda cancelación cae mientras SQLAlchemy está soltando la conexión, y deja
    un error con traza. Y nadie canceló a quien manda la línea: su flujo acaba, no revienta."""

    async def prueba() -> None:
        cancelaciones = []

        async def leer(_clave: UUID) -> str:
            try:
                await asyncio.sleep(500)
            except asyncio.CancelledError:
                cancelaciones.append("la lectura")
                try:
                    await asyncio.sleep(2)  # lo que tarda en soltar la conexión
                except asyncio.CancelledError:
                    cancelaciones.append("al soltar la conexión")
                raise
            return "v2"

        registro = _registro(leer)
        for espera in (27, 40):  # con el latido esperándola, y ya fuera del plazo
            cancelaciones.clear()
            telefono = await Telefono(registro, uuid4()).abrir()
            if espera > 30:
                assert (await telefono.mensaje())[1] == "latido"
            siguiente = asyncio.ensure_future(telefono.mensaje())
            await asyncio.sleep(espera - (_hora() - telefono.empezo))
            telefono.linea.cerrar()
            registro.cerrar(telefono.linea)
            with pytest.raises(StopAsyncIteration):
                await siguiente
            telefono.linea.cerrar()
            await asyncio.sleep(5)
            assert cancelaciones == ["la lectura"]
            assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS

    _correr(prueba)


# ---------------------------------------------------------------------------
# Lo que queda en el registro
# ---------------------------------------------------------------------------


def _renglones(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if "sin versión" in r.getMessage()]


def test_con_la_base_parada_sale_un_renglon_cada_diez_segundos_y_no_uno_por_latido(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Seis mil líneas daban doscientos por segundo justo cuando hace falta leer el registro. El
    primero sale al instante; los demás, contados y por qué, cada diez segundos; y el último grupo
    sale aunque ya no quede ninguna línea."""
    caplog.set_level(logging.WARNING, logger=avisos.log.name)

    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        telefonos, esperando = [], []
        for _ in range(12):
            telefonos.append(await Telefono(registro, uuid4()).abrir())
            esperando.append(asyncio.ensure_future(telefonos[-1].mensaje()))
            await asyncio.sleep(1.1)  # los latidos, de los 30 a los 42.1
        await asyncio.sleep(telefonos[0].empezo + 30.5 - _hora())
        assert len(_renglones(caplog)) == 1
        await asyncio.gather(*esperando)
        for t in telefonos:
            await t.flujo.aclose()
        await asyncio.sleep(30)

    _correr(prueba)
    assert _renglones(caplog) == [
        "avisos: latidos sin versión: 1 (sin respuesta en 5 s: 1)",
        "avisos: latidos sin versión: 9 (sin respuesta en 5 s: 9)",
        "avisos: latidos sin versión: 2 (sin respuesta en 5 s: 2)",
    ]


def test_el_renglon_cuenta_aparte_lo_que_no_contesta_y_cada_tipo_de_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING, logger=avisos.log.name)

    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        bien_y_mal = {
            uuid4(): None,
            uuid4(): RuntimeError("secreto"),
            uuid4(): RuntimeError("secreto"),
            uuid4(): OSError("secreto"),
        }

        async def leer(clave: UUID) -> str:
            falla = bien_y_mal[clave]
            if falla is None:
                return await base.leer(clave)
            await asyncio.sleep(1)
            raise falla

        registro.mesa.lector = leer
        telefonos = [await Telefono(registro, clave).abrir() for clave in bien_y_mal]
        await asyncio.gather(*(t.mensaje() for t in telefonos))
        for t in telefonos:
            await t.flujo.aclose()
        registro.detener()  # el worker se apaga antes de los diez segundos: el grupo sale igual

    _correr(prueba)
    primero, segundo = _renglones(caplog)
    assert primero == "avisos: latidos sin versión: 1 (RuntimeError: 1)"
    assert segundo.startswith("avisos: latidos sin versión: 3 (")
    assert set(segundo[segundo.index("(") + 1 : -1].split(", ")) == {
        "RuntimeError: 1",
        "OSError: 1",
        "sin respuesta en 5 s: 1",
    }
    assert "secreto" not in caplog.text


@pytest.mark.ac("AC-40.3")
def test_si_la_base_falla_dentro_del_plazo_el_latido_no_repite_la_version_de_antes() -> None:
    """La anterior también sería una versión, y el teléfono la daría por la de ahora: vería «al día»
    lo que nadie pudo mirar. Sale sin ninguna, y el siguiente ya la lleva."""

    async def prueba() -> None:
        base = Base("v2")
        falla = True

        async def leer(clave: UUID) -> str:
            if falla:
                await asyncio.sleep(1)
                raise OSError("la conexión se cortó")
            return await base.leer(clave)

        base.contesta.set()
        telefono = await Telefono(_registro(leer), uuid4()).abrir()
        assert telefono.linea.ultimo_etag == "v1"
        assert await telefono.mensaje() == (26, "latido", None)
        falla = False
        assert await telefono.mensaje() == (51, "latido", "v2")
        await telefono.flujo.aclose()

    _correr(prueba)


def test_el_renglon_de_todos_no_lleva_la_peticion_de_nadie(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Lo arranca el latido de una línea y habla de las de todo el worker: con el `request_id` de
    esa petición (y su `restaurante_id`, en Sentry) señalaría a quien no es."""
    caplog.set_level(logging.WARNING, logger=avisos.log.name)
    peticiones: list[str | None] = []

    class DeQuien(logging.Filter):
        def filter(self, record: logging.LogRecord) -> bool:
            peticiones.append(request_id_actual.get())
            return True

    de_quien = DeQuien()
    avisos.log.addFilter(de_quien)

    async def prueba() -> None:
        cuenta = avisos.LatidosSinVersion()
        ficha = request_id_actual.set("la-primera-linea")
        cuenta.anotar("sin respuesta en 5 s")
        cuenta.anotar("sin respuesta en 5 s")
        request_id_actual.reset(ficha)
        await asyncio.sleep(avisos.REGISTRO_LATIDOS_S + 1)

    try:
        _correr(prueba)
    finally:
        avisos.log.removeFilter(de_quien)
    assert len(_renglones(caplog)) == 2
    assert peticiones == ["la-primera-linea", None]  # el primero sí es suyo: el de su latido


def test_con_la_base_sana_no_se_escribe_nada(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING, logger=avisos.log.name)

    async def prueba() -> None:
        base = Base("v2")
        base.contesta.set()
        telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
        for _ in range(3):
            assert (await telefono.mensaje())[1:] == ("latido", "v2")
        await telefono.flujo.aclose()

    _correr(prueba)
    assert _renglones(caplog) == []
