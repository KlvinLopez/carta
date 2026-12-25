"""T-4.30: una lectura de la foto del piso sirve a las peticiones del mismo worker que llegan
mientras se hace, **sólo con la misma generación** (`sesion.Vuelo`, desde T-4.87 también de la mesa).

Las reglas de la memoria de T-4.4 se conservan: la generación se toma **antes** de leer (un
aviso a mitad de la lectura no deja una foto vieja en la memoria y quien llega después de él no
espera la lectura vieja), sólo una foto recién leída rechaza (quien esperó una lectura ajena y
no pasa, relee él mismo), una lectura de la base (`de_la_base`) no espera a nadie, una lectura
que falla no le pasa su error a quien la esperaba y un restaurante no espera la lectura de otro.

Desde la ronda 1 de revisión: quien va a leer consigue su conexión **antes** de anunciarse
(nadie espera a quien espera el pool), la espera tiene plazo y quien vence ocupa el sitio de la
colgada, sólo se comparte con la escucha sana, cancelar a quien espera no cancela la lectura ni
a los demás y, si la lectura esperada falla, una sola lectura más sirve a todos.

`comanda.leer_foto` se sustituye por una lectura que espera una señal: así se decide el orden.
Ninguna prueba toca la base (la del pool de verdad está en `test_vuelo_del_piso_pool.py`).
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest

from app.services import avisos
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion


class SesionDoble:
    """La sesión que recibe `_foto_del_piso`: la lectura sustituida no la usa, pero quien va a
    leer pide antes su conexión (ronda 1 de T-4.30, punto 1). Con `cola`, `connection()` espera
    esa señal, como una petición en la cola del pool."""

    def __init__(self, cola: asyncio.Event | None = None) -> None:
        self.cola = cola
        self.conexiones = 0

    async def connection(self) -> None:
        if self.cola is not None:
            await self.cola.wait()
        self.conexiones += 1


SESION: Any = SesionDoble()


@pytest.fixture(autouse=True)
def con_memoria() -> Iterator[None]:
    """La memoria del piso con la vida de la escucha sana (60 s): con vida 0 nadie espera a
    nadie (las demás pruebas, `tests/conftest.py`)."""
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    servicio_comanda._vuelo.en_curso.clear()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()
    servicio_comanda._vuelo.en_curso.clear()


def _foto(rid: UUID, huella: str = "h", caduca_en: datetime | None = None) -> Any:
    return servicio_comanda.FotoRestaurante(
        restaurante_id=rid, restaurante={}, contenido={}, huella=huella, caduca_en=caduca_en
    )


class Lecturas:
    """`leer_foto` sustituida: cada lectura espera su señal y da la foto (o el error) que le
    toca, en orden."""

    def __init__(self, resultados: list[Any]) -> None:
        self.resultados = resultados
        self.hechas: list[UUID] = []
        self.senales: list[asyncio.Event] = []
        self.empezo = asyncio.Event()

    async def leer(self, _sesion: Any, rid: UUID) -> Any:
        n = len(self.hechas)
        self.hechas.append(rid)
        senal = asyncio.Event()
        self.senales.append(senal)
        self.empezo.set()
        await senal.wait()
        resultado = self.resultados[n]
        if isinstance(resultado, BaseException):
            raise resultado
        return resultado

    def soltar(self, n: int) -> None:
        self.senales[n].set()


async def _hasta_que(condicion: Any) -> None:
    for _ in range(200):
        if condicion():
            return
        await asyncio.sleep(0)
    raise AssertionError("no llegó")


async def _vueltas(n: int = 50) -> None:
    """Unas vueltas del bucle: todo lo que puede avanzar sin una señal ya avanzó."""
    for _ in range(n):
        await asyncio.sleep(0)


async def _con_el_reloj(condicion: Any) -> None:
    """Hasta que se cumple, con el reloj de verdad (el plazo de la espera vence así), 1 s como
    mucho."""
    for _ in range(100):
        if condicion():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("no llegó")


def _contar_esperas(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """Las lecturas ajenas que se esperaron, en orden: `esperable` da la que se espera justo
    antes de esperarla, así que se cuentan las esperas sin medir segundos."""
    esperadas: list[Any] = []
    original = servicio_comanda._vuelo.esperable

    def contada(memoria: Any, rid: UUID) -> Any:
        curso = original(memoria, rid)
        if curso is not None:
            esperadas.append(curso)
        return curso

    monkeypatch.setattr(servicio_comanda._vuelo, "esperable", contada)
    return esperadas


@pytest.fixture
def lecturas(monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    def poner(resultados: list[Any]) -> Lecturas:
        hechas = Lecturas(resultados)
        monkeypatch.setattr(servicio_comanda, "leer_foto", hechas.leer)
        return hechas

    yield poner


async def test_las_peticiones_que_llegan_durante_la_lectura_la_esperan(lecturas: Any) -> None:
    rid = uuid4()
    foto = _foto(rid)
    hechas = lecturas([foto])
    primera = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    otras = [asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid)) for _ in range(5)]
    await asyncio.sleep(0)
    hechas.soltar(0)
    assert await primera is foto
    assert all([await t is foto for t in otras])
    assert hechas.hechas == [rid]  # una sola lectura para las seis
    assert avisos.memoria_piso.obtener(rid) is foto
    assert servicio_comanda._vuelo.en_curso == {}


async def test_un_aviso_a_mitad_de_la_lectura_no_deja_la_foto_vieja_ni_la_espera_quien_llega_despues(
    lecturas: Any,
) -> None:
    rid = uuid4()
    vieja, nueva = _foto(rid, "vieja"), _foto(rid, "nueva")
    hechas = lecturas([vieja, nueva])
    antes = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    avisos.memoria_piso.invalidar(rid)  # el aviso (o una escritura de este worker)
    despues = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 2)  # no esperó la lectura vieja
    hechas.soltar(0)
    assert await antes is vieja
    assert avisos.memoria_piso.obtener(rid) is None  # la generación cambió: no se guarda
    hechas.soltar(1)
    assert await despues is nueva
    assert avisos.memoria_piso.obtener(rid) is nueva


async def test_vaciar_la_memoria_a_mitad_de_la_lectura_tampoco_deja_la_foto(
    lecturas: Any,
) -> None:
    rid = uuid4()
    hechas = lecturas([_foto(rid)])
    tarea = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    avisos.memoria_piso.vaciar()  # la escucha cayó o se recuperó
    hechas.soltar(0)
    await tarea
    assert avisos.memoria_piso.obtener(rid) is None


async def test_una_lectura_de_la_base_no_espera_a_nadie(lecturas: Any) -> None:
    rid = uuid4()
    primera, de_la_base = _foto(rid, "1"), _foto(rid, "2")
    hechas = lecturas([primera, de_la_base])
    tarea = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    releida = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid, de_la_base=True))
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    hechas.soltar(1)
    assert await releida is de_la_base
    hechas.soltar(0)
    assert await tarea is primera


async def test_quien_espero_una_lectura_ajena_y_no_pasa_relee_el_mismo(lecturas: Any) -> None:
    """Sólo una foto recién leída rechaza: la de la lectura que se esperó no lo es (un aparato
    recién autorizado no avisa, y la lectura en curso pudo empezar antes de autorizarlo)."""
    rid = uuid4()
    sin_el, con_el = _foto(rid, "sin"), _foto(rid, "con")
    hechas = lecturas([sin_el, con_el])

    def decidir(foto: Any) -> str:
        if foto.huella == "sin":
            raise avisos.SinAcceso("aparato_no_autorizado")
        return foto.huella

    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    espera = asyncio.create_task(servicio_comanda.decidir_con_el_piso(SESION, rid, decidir))
    await asyncio.sleep(0)
    hechas.soltar(0)
    assert await lider is sin_el
    await _hasta_que(lambda: len(hechas.hechas) == 2)  # relee de la base
    hechas.soltar(1)
    assert await espera == (con_el, "con")


async def test_quien_lee_el_mismo_y_no_pasa_no_relee(lecturas: Any) -> None:
    rid = uuid4()
    hechas = lecturas([_foto(rid, "sin")])

    def decidir(foto: Any) -> str:
        raise avisos.SinAcceso("credencial")

    tarea = asyncio.create_task(servicio_comanda.decidir_con_el_piso(SESION, rid, decidir))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    hechas.soltar(0)
    with pytest.raises(avisos.SinAcceso):
        await tarea
    assert len(hechas.hechas) == 1


async def test_una_lectura_que_falla_no_le_pasa_su_error_a_quien_la_esperaba(
    lecturas: Any,
) -> None:
    rid = uuid4()
    buena = _foto(rid)
    hechas = lecturas([RuntimeError("la base se cayó"), buena])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    espera = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await asyncio.sleep(0)
    hechas.soltar(0)
    with pytest.raises(RuntimeError):
        await lider
    await _hasta_que(lambda: len(hechas.hechas) == 2)  # lee la suya
    hechas.soltar(1)
    assert await espera is buena
    assert servicio_comanda._vuelo.en_curso == {}


async def test_una_lectura_cancelada_tampoco(lecturas: Any) -> None:
    rid = uuid4()
    buena = _foto(rid)
    hechas = lecturas([None, buena])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    espera = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await asyncio.sleep(0)
    lider.cancel()  # el cliente se fue a mitad de la lectura
    with pytest.raises(asyncio.CancelledError):
        await lider
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    hechas.soltar(1)
    assert await espera is buena


async def test_un_restaurante_no_espera_la_lectura_de_otro(lecturas: Any) -> None:
    a, b = uuid4(), uuid4()
    hechas = lecturas([_foto(a), _foto(b)])
    de_a = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, a))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    de_b = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, b))
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    hechas.soltar(0)
    hechas.soltar(1)
    assert (await de_a).restaurante_id == a
    assert (await de_b).restaurante_id == b


async def test_sin_vida_en_la_memoria_nadie_espera_a_nadie(lecturas: Any) -> None:
    avisos.memoria_piso.vida = 0.0
    rid = uuid4()
    hechas = lecturas([_foto(rid, "1"), _foto(rid, "2")])
    una = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    otra = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    hechas.soltar(0)
    hechas.soltar(1)
    assert (await una).huella == "1" and (await otra).huella == "2"


async def test_la_foto_compartida_no_vive_mas_alla_de_su_caduca_en(lecturas: Any) -> None:
    rid = uuid4()
    vence = datetime.now(UTC) + timedelta(seconds=30)
    hechas = lecturas([_foto(rid, caduca_en=vence)])
    tarea = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    hechas.soltar(0)
    await tarea
    entrada = avisos.memoria_piso._fotos[rid]
    assert entrada.expira - avisos.memoria_piso.reloj() <= 30.5  # no los 60 s de la memoria


async def test_quien_espera_el_pool_no_se_anuncia_y_no_hace_esperar_a_quien_ya_tiene_conexion(
    lecturas: Any,
) -> None:
    """Punto 1: el canal (sin conexión) hace cola en el pool sin anunciarse; la petición que ya
    tiene la suya lee sin esperarlo y, al salir el canal de la cola, éste toma la foto de la
    memoria sin leer."""
    rid = uuid4()
    foto = _foto(rid)
    hechas = lecturas([foto])
    cola = asyncio.Event()
    canal = asyncio.create_task(servicio_comanda.foto_del_piso(SesionDoble(cola), rid))
    await _vueltas()  # unas vueltas del bucle: el canal ya está en la cola
    assert servicio_comanda._vuelo.en_curso == {} and hechas.hechas == []
    peticion = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    hechas.soltar(0)
    assert await peticion is foto
    cola.set()  # la petición soltó su conexión
    assert await canal is foto
    assert hechas.hechas == [rid]  # el canal no volvió a leer


async def test_tras_la_cola_del_pool_espera_la_lectura_que_empezo_mientras(lecturas: Any) -> None:
    """Punto 1: tras la cola vuelve a mirar la lectura en curso (pudo pasar tiempo) y la espera
    en vez de leer otra vez."""
    rid = uuid4()
    foto = _foto(rid)
    hechas = lecturas([foto])
    cola = asyncio.Event()
    en_cola = asyncio.create_task(servicio_comanda.foto_del_piso(SesionDoble(cola), rid))
    await _vueltas()
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    cola.set()
    await _vueltas()
    hechas.soltar(0)
    assert await lider is foto and await en_cola is foto
    assert hechas.hechas == [rid]


async def test_un_lider_colgado_no_cuelga_a_los_que_llegan(
    lecturas: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Punto 2: la espera tiene plazo; al vencer, quien esperaba lee la suya y ocupa el sitio
    de la colgada: quien llega después la espera a ella, no a la colgada."""
    monkeypatch.setattr(servicio_sesion, "PLAZO_LECTURA_AJENA_S", 0.05)
    rid = uuid4()
    colgada, buena = _foto(rid, "colgada"), _foto(rid, "buena")
    hechas = lecturas([colgada, buena])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    espera = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _con_el_reloj(lambda: len(hechas.hechas) == 2)  # venció el plazo y leyó la suya
    despues = [asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid)) for _ in range(3)]
    await _vueltas()
    assert len(hechas.hechas) == 2  # esperan a la que ocupó el sitio
    hechas.soltar(1)
    assert await espera is buena
    assert all([await t is buena for t in despues])
    assert not lider.done()
    hechas.soltar(0)
    assert await lider is colgada  # la colgada termina sin estorbar ni borrar el sitio ajeno
    assert servicio_comanda._vuelo.en_curso == {}


async def test_quien_vencio_el_plazo_no_vuelve_a_esperar_a_la_colgada_tras_su_conexion(
    lecturas: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Punto 2: al vencer el plazo, quien esperaba lee la suya. Tras conseguir su conexión no
    vuelve a esperar a la misma colgada, que sigue anunciada: tardaría dos plazos y no uno."""
    monkeypatch.setattr(servicio_sesion, "PLAZO_LECTURA_AJENA_S", 0.05)
    esperadas = _contar_esperas(monkeypatch)
    rid = uuid4()
    colgada, buena = _foto(rid, "colgada"), _foto(rid, "buena")
    hechas = lecturas([colgada, buena])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    la_colgada = servicio_comanda._vuelo.en_curso[rid]
    espera = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _con_el_reloj(lambda: len(hechas.hechas) == 2)
    assert esperadas == [la_colgada]  # una sola espera: un plazo
    hechas.soltar(1)
    assert await espera is buena
    hechas.soltar(0)
    assert await lider is colgada


@pytest.mark.parametrize("termina_con", ["foto", "error"])
async def test_la_colgada_que_por_fin_termina_no_borra_el_anuncio_de_quien_la_sustituyo(
    lecturas: Any, monkeypatch: pytest.MonkeyPatch, termina_con: str
) -> None:
    """Punto 2: la colgada termina mientras la lectura de quien ocupó su sitio sigue en curso.
    Su anuncio se queda y quien llega la espera a ella. Con un error la colgada no guarda nada
    en la memoria, así que quien llega leería una tercera vez si el anuncio se hubiera borrado."""
    monkeypatch.setattr(servicio_sesion, "PLAZO_LECTURA_AJENA_S", 0.05)
    rid = uuid4()
    colgada, buena = _foto(rid, "colgada"), _foto(rid, "buena")
    final = colgada if termina_con == "foto" else RuntimeError("tarde")
    hechas = lecturas([final, buena, _foto(rid, "tercera")])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    sustituta = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _con_el_reloj(lambda: len(hechas.hechas) == 2)
    anuncio = servicio_comanda._vuelo.en_curso[rid]
    hechas.soltar(0)  # la colgada termina antes que la sustituta
    if termina_con == "foto":
        assert await lider is colgada
    else:
        with pytest.raises(RuntimeError):
            await lider
    assert servicio_comanda._vuelo.en_curso.get(rid) is anuncio
    despues = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _vueltas()
    assert len(hechas.hechas) == 2  # quien llega no lee
    hechas.soltar(1)
    assert await sustituta is buena
    assert await despues is (colgada if termina_con == "foto" else buena)
    assert servicio_comanda._vuelo.en_curso == {}


async def test_con_la_escucha_caida_nadie_espera_a_nadie(lecturas: Any) -> None:
    """Punto 3: con la escucha caída la memoria vive 2 s y ningún aviso de otro worker llega:
    una lectura ajena puede ser anterior a una escritura de otro worker, así que no se comparte."""
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
    rid = uuid4()
    hechas = lecturas([_foto(rid, "1"), _foto(rid, "2")])
    una = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    otra = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    hechas.soltar(0)
    hechas.soltar(1)
    assert (await una).huella == "1" and (await otra).huella == "2"


async def test_cancelar_a_quien_espera_no_cancela_la_lectura_ni_a_los_demas(
    lecturas: Any,
) -> None:
    """Punto 4c: la espera protege la lectura ajena (`asyncio.shield`)."""
    rid = uuid4()
    foto = _foto(rid)
    hechas = lecturas([foto])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    se_va, se_queda = (
        asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid)) for _ in range(2)
    )
    await _vueltas()
    se_va.cancel()  # el cliente se fue mientras esperaba
    with pytest.raises(asyncio.CancelledError):
        await se_va
    hechas.soltar(0)
    assert await lider is foto
    assert await se_queda is foto
    assert hechas.hechas == [rid]


async def test_si_la_lectura_esperada_falla_una_sola_lectura_mas_sirve_a_todos(
    lecturas: Any,
) -> None:
    """Punto 5: los que esperaban dan una vuelta más; la primera ocupa el sitio y las demás la
    esperan (antes releían todas a la vez)."""
    rid = uuid4()
    buena = _foto(rid)
    hechas = lecturas([RuntimeError("la base se cayó"), buena])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    esperas = [asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid)) for _ in range(6)]
    await _vueltas()
    hechas.soltar(0)
    with pytest.raises(RuntimeError):
        await lider
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    await _vueltas()
    assert len(hechas.hechas) == 2  # una sola lectura más
    hechas.soltar(1)
    assert all([await t is buena for t in esperas])


async def test_tras_dos_lecturas_fallidas_cada_quien_lee_la_suya(lecturas: Any) -> None:
    """Punto 5: la vuelta más es una; si la segunda también falla, nadie espera una tercera."""
    rid = uuid4()
    hechas = lecturas([RuntimeError("1"), RuntimeError("2"), _foto(rid, "a"), _foto(rid, "b")])
    lider = asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid))
    await _hasta_que(lambda: len(hechas.hechas) == 1)
    esperas = [asyncio.create_task(servicio_comanda.foto_del_piso(SESION, rid)) for _ in range(3)]
    await _vueltas()
    hechas.soltar(0)
    with pytest.raises(RuntimeError):
        await lider
    await _hasta_que(lambda: len(hechas.hechas) == 2)
    hechas.soltar(1)  # la segunda (de una de las que esperaban) también falla
    await _hasta_que(lambda: len(hechas.hechas) == 4)  # las otras dos leen la suya
    hechas.soltar(2)
    hechas.soltar(3)
    resultados = await asyncio.gather(*esperas, return_exceptions=True)
    assert sum(isinstance(r, RuntimeError) for r in resultados) == 1
    assert sorted(r.huella for r in resultados if not isinstance(r, BaseException)) == ["a", "b"]
