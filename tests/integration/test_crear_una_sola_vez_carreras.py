"""T-4.134 · dos altas a la vez con la misma `Idempotency-Key`, con **conexiones de verdad**.

El panel repite solo mientras la primera puede seguir su camino en el servidor. Las dos pasan la búsqueda de
antes del candado, porque ninguna ve lo que la otra no ha confirmado: la segunda tiene que volver a buscar con
la fila ya tomada (la de la cuenta para un restaurante, la del restaurante para las mesas). Sin esperas fijas:
`tests/carreras_pruebas.py`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.db.models import (
    AceptacionTerminos,
    ClaveIdempotencia,
    Mesa,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import mesas, operadores
from app.services.aceptaciones import Terminos
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import corre, espera_a, sin_confirmar, terminan

Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]
TERMINOS = Terminos(version=1, huella="a" * 64, pedida=1)
UNA, OTRA = "intento-uno", "intento-dos"


def _los_de_antes() -> Terminos | None:
    raise ErrorCarta("TERMINOS_CAMBIADOS", "Los términos cambiaron.", 409, {"vigente": 2})


@dataclass
class Escena:
    motor: AsyncEngine
    fabrica: async_sessionmaker[AsyncSession]
    rid: UUID
    lupe: UUID
    marca: str

    def restaurante(
        self, clave: str | None, acepta: Callable[[], Terminos | None] = lambda: TERMINOS
    ) -> Que:
        async def que(s: AsyncSession) -> operadores.Alta:
            usuario = await s.get(Usuario, self.lupe)
            assert usuario is not None
            datos = {"nombre": f"Fogón {self.marca}"}
            return await operadores.dar_de_alta(s, usuario, datos, acepta=acepta, clave=clave)

        return que

    def mesas(self, clave: str | None, cantidad: int = 3) -> Que:
        return lambda s: mesas.dar_de_alta(s, self.rid, cantidad, 4, clave=clave)

    async def cuenta(self, consulta: Any) -> int:
        async with self.fabrica() as s:
            return int(await s.scalar(consulta) or 0)

    async def nuevos(self) -> int:
        o = OperadorRestaurante
        return await self.cuenta(
            select(func.count()).where(o.usuario_id == self.lupe, o.restaurante_id != self.rid)
        )

    async def aceptadas(self) -> int:
        return await self.cuenta(
            select(func.count()).where(AceptacionTerminos.usuario_id == self.lupe)
        )

    async def cuantas_mesas(self) -> int:
        return await self.cuenta(select(func.count()).where(Mesa.restaurante_id == self.rid))


@pytest.fixture
async def escena(
    motor_pruebas: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Escena]:
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    marca = uuid4().hex[:12]
    async with fabrica() as s:
        r = Restaurante(nombre="La Ceiba", slug=f"una-vez-{marca}")
        lupe = Usuario(firebase_uid=f"una-vez-{marca}", provider="google")
        s.add_all([r, lupe])
        await s.flush()
        s.add(
            OperadorRestaurante(
                usuario_id=lupe.id, restaurante_id=r.id, rol=RolOperador.propietario
            )
        )
        await s.commit()
    e = Escena(motor_pruebas, fabrica, r.id, lupe.id, marca)
    try:
        yield e
    finally:
        async with fabrica() as s:
            suyos = list(
                await s.scalars(
                    select(OperadorRestaurante.restaurante_id).where(
                        OperadorRestaurante.usuario_id == e.lupe
                    )
                )
            )
            async with borrado_fisico(s):
                for tabla in ("aceptacion_terminos", "mesa"):
                    await s.execute(
                        text(f"DELETE FROM {tabla} WHERE restaurante_id = ANY(:r)"), {"r": suyos}
                    )
                await s.execute(text("DELETE FROM restaurante WHERE id = ANY(:r)"), {"r": suyos})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": e.lupe})
            ambitos = [f"crear_restaurante:{e.lupe}", f"crear_mesas:{e.rid}"]
            await s.execute(delete(ClaveIdempotencia).where(ClaveIdempotencia.ambito.in_(ambitos)))
            await s.commit()


async def _a_la_vez(e: Escena, parche: pytest.MonkeyPatch, primera: Que, segunda: Que) -> list[Any]:
    """`primera`, con todo escrito y sin confirmar, y `segunda` esperando su fila."""
    async with sin_confirmar(e, parche, primera) as una:
        async with corre(e, segunda) as otra:
            await espera_a(e, otra.c, una.c)
            una.seguir.set()
            return await terminan(una, otra)


@pytest.mark.ac("AC-49.17")
async def test_dos_altas_a_la_vez_con_la_misma_clave_son_un_restaurante(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    una, otra = await _a_la_vez(
        escena, monkeypatch, escena.restaurante(UNA), escena.restaurante(UNA)
    )
    assert (una.repetida, otra.repetida) == (False, True)
    assert una.restaurante.id == otra.restaurante.id
    assert (await escena.nuevos(), await escena.aceptadas()) == (1, 1)


@pytest.mark.ac("AC-49.17")
async def test_con_claves_distintas_son_dos_cada_uno_con_su_aceptacion(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El control de la prueba de arriba: lo que evita el doble es la clave, no el candado."""
    una, otra = await _a_la_vez(
        escena, monkeypatch, escena.restaurante(UNA), escena.restaurante(OTRA)
    )
    assert (una.repetida, otra.repetida) == (False, False)
    assert una.restaurante.id != otra.restaurante.id
    assert (await escena.nuevos(), await escena.aceptadas()) == (2, 2)


@pytest.mark.ac("AC-49.17", "AC-49.20")
async def test_el_rechazo_por_los_terminos_espera_a_saber_si_ya_se_creo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cambia el día con la primera a punto de confirmar. Un 409 en ese momento le diría al panel que no se
    hizo, y un instante después el restaurante existe."""
    una, otra = await _a_la_vez(
        escena, monkeypatch, escena.restaurante(UNA), escena.restaurante(UNA, _los_de_antes)
    )
    assert not isinstance(otra, ErrorCarta), otra
    assert (otra.repetida, otra.restaurante.id) == (True, una.restaurante.id)
    assert (await escena.nuevos(), await escena.aceptadas()) == (1, 1)


@pytest.mark.ac("AC-49.17")
async def test_si_la_primera_no_llego_a_confirmar_la_segunda_crea(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def se_cae(s: AsyncSession) -> None:
        await escena.restaurante(UNA)(s)

    async with sin_confirmar(escena, monkeypatch, se_cae) as una:
        async with corre(escena, escena.restaurante(UNA)) as otra:
            await espera_a(escena, otra.c, una.c)
            una.tarea.cancel()  # el worker se fue: la base deshace lo suyo al cerrar la conexión
            await una.c.s.rollback()
            [alta] = await terminan(otra)
    assert not alta.repetida
    assert (await escena.nuevos(), await escena.aceptadas()) == (1, 1)


@pytest.mark.ac("AC-21.1")
async def test_dos_altas_de_mesas_a_la_vez_con_la_misma_clave_son_una(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    una, otra = await _a_la_vez(escena, monkeypatch, escena.mesas(UNA), escena.mesas(UNA, 5))
    assert (una.repetida, otra.repetida) == (False, True)
    assert [m.id for m in una.mesas] == [m.id for m in otra.mesas]
    assert await escena.cuantas_mesas() == 3


@pytest.mark.ac("AC-21.1")
async def test_dos_altas_de_mesas_con_claves_distintas_son_dos(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    una, otra = await _a_la_vez(escena, monkeypatch, escena.mesas(UNA), escena.mesas(OTRA, 5))
    assert (una.repetida, otra.repetida) == (False, False)
    assert [m.numero for m in [*una.mesas, *otra.mesas]] == list(range(1, 9))


@pytest.mark.ac("AC-49.17", "AC-21.1")
@pytest.mark.parametrize("que", ["restaurante", "mesas"])
async def test_si_la_primera_llena_el_tope_la_segunda_no_recibe_un_no(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    """Era la última que cabía. El tope, mirado antes que la clave, le diría al panel que no se hizo."""
    monkeypatch.setattr(operadores.settings, "MAX_RESTAURANTES_POR_CUENTA", 2)
    monkeypatch.setattr(mesas, "MAX_MESAS_ACTIVAS", 3)
    pide = escena.restaurante if que == "restaurante" else escena.mesas
    una, otra = await _a_la_vez(escena, monkeypatch, pide(UNA), pide(UNA))
    assert not isinstance(otra, ErrorCarta), otra
    assert (una.repetida, otra.repetida) == (False, True)
    async with escena.fabrica() as s:
        with pytest.raises(ErrorCarta):  # el tope sí estaba lleno
            await pide(OTRA)(s)
