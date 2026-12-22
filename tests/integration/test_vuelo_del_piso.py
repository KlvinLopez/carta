"""T-4.30: una lectura de la foto del piso sirve a las peticiones del mismo worker que llegan
mientras se hace, **sólo con la misma generación** (`comanda._foto_del_piso`).

Las reglas de la memoria de T-4.4 se conservan: la generación se toma **antes** de leer (un
aviso a mitad de la lectura no deja una foto vieja en la memoria y quien llega después de él no
espera la lectura vieja), sólo una foto recién leída rechaza (quien esperó una lectura ajena y
no pasa, relee él mismo), una lectura de la base (`de_la_base`) no espera a nadie, una lectura
que falla no le pasa su error a quien la esperaba y un restaurante no espera la lectura de otro.

`comanda.leer_foto` se sustituye por una lectura que espera una señal: así se decide el orden.
Ninguna prueba toca la base.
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

SESION: Any = object()  # la lectura sustituida no la usa


@pytest.fixture(autouse=True)
def con_memoria() -> Iterator[None]:
    """La memoria del piso con la vida de la escucha sana (60 s): con vida 0 nadie espera a
    nadie (las demás pruebas, `tests/conftest.py`)."""
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    servicio_comanda._en_curso.clear()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()
    servicio_comanda._en_curso.clear()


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
    assert servicio_comanda._en_curso == {}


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
    assert servicio_comanda._en_curso == {}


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
