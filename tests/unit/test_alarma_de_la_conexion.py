"""T-4.94: una alarma por conexión, y no una por viaje a la base (02_Arquitectura §10.4).

Con un reloj de mentira, porque aquí importa el orden y no la velocidad de la máquina. Que asyncpg y
SQLAlchemy pasen por aquí lo prueba `tests/integration/test_conexion_muerta.py`.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import asyncpg
import pytest

from app.db.conexion import _VUELTAS_DE_GRACIA, ConexionConPlazo, Plazos, Puerta

PLAZOS = Plazos(instante_s=2.0, sentencia_s=12.0)


class Cita:
    def __init__(self, cuando: float, hacer: Callable[[], None]) -> None:
        self.cuando, self.hacer, self.cancelada = cuando, hacer, False

    def cancel(self) -> None:
        self.cancelada = True


class Reloj:
    """Lo que la conexión usa del bucle de asyncio. El tiempo sólo pasa cuando la prueba lo dice."""

    def __init__(self) -> None:
        self.ahora, self.sonaron = 0.0, 0
        self._citas: list[Cita] = []

    def time(self) -> float:
        return self.ahora

    def call_at(self, cuando: float, hacer: Callable[[], None]) -> Cita:
        self._citas.append(Cita(cuando, hacer))
        return self._citas[-1]

    def call_soon(self, hacer: Callable[[], None]) -> Cita:
        return self.call_at(self.ahora, hacer)

    @property
    def puestas(self) -> list[float]:
        return sorted(c.cuando for c in self._citas if not c.cancelada)

    def vuelta(self) -> None:
        """Una vuelta del bucle: suena lo que ya tocaba, y no lo que se ponga mientras."""
        tocan = [c for c in self._citas if c.cuando <= self.ahora]
        self._citas = [c for c in self._citas if c.cuando > self.ahora]
        for cita in tocan:
            if not cita.cancelada:
                self.sonaron += 1
                cita.hacer()

    def hasta(self, momento: float) -> None:
        """Un worker sin atascos: cada alarma suena a su hora."""
        while self.puestas and self.puestas[0] <= momento:
            self.ahora = max(self.ahora, self.puestas[0])
            self.vuelta()
        self.ahora = momento


class Conexion(ConexionConPlazo):
    """La de verdad, sin red."""

    def __init__(self, reloj: Reloj) -> None:
        self._loop: Any = reloj
        self.soltada_en: float | None = None
        self.presentar(Puerta(PLAZOS))

    def __del__(self) -> None: ...

    def add_termination_listener(self, callback: Any) -> None: ...

    def is_closed(self) -> bool:
        return self.soltada_en is not None

    def is_in_transaction(self) -> bool:
        return False

    def dar_por_muerta(self, plazo: float) -> None:
        self.soltada_en = self._loop.time()


@pytest.fixture
def reloj() -> Reloj:
    return Reloj()


@pytest.fixture
def conexion(reloj: Reloj) -> Conexion:
    return Conexion(reloj)


def test_un_viaje_corto_adelanta_la_alarma_de_uno_largo(reloj: Reloj, conexion: Conexion) -> None:
    """Un `BEGIN` que muere después de una sentencia no espera los 12 s de la sentencia."""
    with conexion.en(PLAZOS.sentencia_s):
        reloj.hasta(1.0)
    with conexion.en(PLAZOS.instante_s):
        reloj.hasta(2.9)
        assert not conexion.is_closed()
        reloj.hasta(20.0)
    assert conexion.soltada_en == 3.0


def test_en_el_pool_suena_una_vez_y_no_se_repite(reloj: Reloj, conexion: Conexion) -> None:
    for _ in range(100):
        with conexion.en(PLAZOS.instante_s):
            reloj.hasta(reloj.ahora + 0.001)
    assert len(reloj.puestas) == 1  # cien viajes, una alarma
    reloj.hasta(3600.0)
    assert (reloj.sonaron, reloj.puestas) == (1, [])
    assert not conexion.is_closed()
    # Y quien la saque del pool después tiene su plazo.
    with conexion.en(PLAZOS.instante_s):
        reloj.hasta(3700.0)
    assert conexion.soltada_en == 3602.0


def test_al_cerrarse_se_quita(reloj: Reloj, conexion: Conexion) -> None:
    with conexion.en(PLAZOS.instante_s):
        pass
    assert reloj.puestas
    conexion._protocol = None
    conexion._se_cerro()
    assert not reloj.puestas


@pytest.mark.parametrize("el_segundo_sale_en", [1.95, 2.0, 2.05])
def test_la_alarma_de_un_viaje_que_ya_contesto_no_corta_el_siguiente(
    reloj: Reloj, conexion: Conexion, el_segundo_sale_en: float
) -> None:
    """La del primero suena a los 2 s: antes de que salga el segundo, a la vez o después."""
    with conexion.en(PLAZOS.instante_s):
        reloj.hasta(1.9)
    reloj.hasta(el_segundo_sale_en)
    with conexion.en(PLAZOS.instante_s):
        reloj.hasta(el_segundo_sale_en + 1.9)
        assert not conexion.is_closed()
        reloj.hasta(20.0)
    assert conexion.soltada_en == pytest.approx(el_segundo_sale_en + PLAZOS.instante_s)


def test_las_vueltas_de_gracia_se_cuentan_desde_que_vence_el_viaje(
    reloj: Reloj, conexion: Conexion
) -> None:
    """El worker se atasca con la alarma de otro viaje puesta: al volver, éste tiene todas las suyas."""
    with conexion.en(PLAZOS.instante_s):
        pass
    reloj.hasta(1.0)
    with conexion.en(PLAZOS.instante_s):
        reloj.hasta(2.5)  # suena la del primero, y al segundo todavía le queda
        reloj.ahora = 9.0
        for _ in range(_VUELTAS_DE_GRACIA):
            reloj.vuelta()
            assert not conexion.is_closed()
        reloj.vuelta()
    assert conexion.soltada_en == 9.0


def test_un_viaje_no_gasta_las_vueltas_del_siguiente(reloj: Reloj, conexion: Conexion) -> None:
    for _ in range(3):
        with conexion.en(PLAZOS.instante_s):
            reloj.ahora += 5.0  # atascado: la respuesta llega en la última vuelta
            for _ in range(_VUELTAS_DE_GRACIA):
                reloj.vuelta()
        assert not conexion.is_closed()


def test_quien_usa_una_conexion_ocupada_no_le_quita_el_plazo_al_primero(
    reloj: Reloj, conexion: Conexion
) -> None:
    """asyncpg se lo niega en el momento, y el primero sigue esperando."""
    with conexion.en(PLAZOS.sentencia_s):
        reloj.hasta(1.0)
        with pytest.raises(asyncpg.InterfaceError), conexion.en(PLAZOS.instante_s):
            raise asyncpg.InterfaceError("another operation is in progress")
        reloj.hasta(11.9)
        assert not conexion.is_closed()
        reloj.hasta(30.0)
    assert conexion.soltada_en == 12.0
