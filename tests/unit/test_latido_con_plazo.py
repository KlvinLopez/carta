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
import re
import selectors
from collections.abc import AsyncGenerator, Awaitable, Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest

from app.core.config import LATIDO_ADR_S, settings
from app.services import avisos
from app.services.sesion import CacheEstados, Vuelo

CANAL = Path(__file__).resolve().parents[2] / "frontend/src/compartido/eventos/canal.ts"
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


@pytest.mark.ac("AC-40.4")
def test_una_conexion_que_no_contesta_nunca_se_suelta_al_acabar_la_vida_de_la_linea(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Diez minutos (± 20 %) como mucho: antes la línea se quedaba esperándola y ni siquiera se
    cerraba a su hora."""
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 600.0)

    async def prueba() -> None:
        base = Base()
        registro = _registro(base.leer)
        telefono = await Telefono(registro, uuid4()).abrir()
        with pytest.raises(StopAsyncIteration):
            while True:
                await telefono.mensaje()
        assert 480 <= _hora() - telefono.empezo <= 720
        await asyncio.sleep(0.001)
        assert (base.pedidas, base.abiertas) == (1, 0)
        assert _turnos_libres(registro) == avisos.LECTURAS_SIMULTANEAS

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


@pytest.mark.ac("AC-40.11")
def test_quien_ya_no_vale_se_entera_en_el_latido_siguiente() -> None:
    """Con la lectura vencida nadie decide nada; la siguiente que contesta sí."""

    async def prueba() -> None:
        base = Base()
        base.version = avisos.SinAcceso("sesion_cerrada")
        telefono = await Telefono(_registro(base.leer), uuid4()).abrir()
        base.contestar_en(40)
        assert (await telefono.mensaje())[1] == "latido"
        hora, evento, _ = await telefono.mensaje()
        assert (hora, evento) == (55, "fin")

    _correr(prueba)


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
