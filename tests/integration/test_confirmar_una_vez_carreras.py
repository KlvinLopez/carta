"""T-4.142: confirmar y «No voy a pedir» no dicen que no de lo que sí hicieron (AC-11.1, AC-11.5).

El navegador manda otra vez, solo, un `POST` cuya conexión se cae sin contestar, y quien no recibió la
respuesta vuelve a tocar. Aquí, lo que el teléfono promete en ese momento («no se manda dos veces»), contra
la base, y el cruce que lo rompía: una copia confirma, el personal cierra la cuenta y la otra consigue la
mesa. Con dos conexiones de verdad (`tests/carreras_pruebas.py`).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.services import ciclo, orden
from tests import carreras_pruebas
from tests.carreras_pruebas import corre, espera_a, sin_confirmar, terminan
from tests.comanda_pruebas import MesaReal, mesa_confirmada

CLAVE = "confirmar-9d2c7b14-51ea-4f0b-8c36-0a7e5d1b2f48"
Hace = Callable[[AsyncSession], Coroutine[Any, Any, orden.Confirmacion]]


@dataclass
class Escena:
    mesa: MesaReal
    motor: AsyncEngine

    async def ana(self, que: str, *, es_la_ultima: bool) -> Invitado:
        """Ana, con lo que le hace falta para tocar. Beto ya confirmó su platillo si ella es la última:
        con su toque sale la ronda. Si no, la ronda lo espera a él."""
        ana, beto = await self.mesa.comensal(), await self.mesa.comensal()
        if es_la_ultima:
            await self.mesa.agregar(beto)
            await self.mesa.confirmar(beto)
        if que == "confirmar":
            await self.mesa.agregar(ana)
        return ana

    async def una(self, hace: Hace) -> orden.Confirmacion:
        async with self.mesa.fabrica() as s:
            return await hace(s)

    async def cuantas(self, tabla: str, quien: Invitado) -> int:
        async with self.mesa.fabrica() as s:
            return int(
                await s.scalar(
                    text(f"SELECT count(*) FROM {tabla} WHERE sesion_id = :s"),
                    {"s": quien.sesion_id},
                )
                or 0
            )

    async def dueno(self) -> ciclo.AutorPersonal:
        async with self.mesa.fabrica() as s:
            usuario: UUID = (
                await s.execute(
                    text("SELECT usuario_id FROM operador_restaurante WHERE restaurante_id = :r"),
                    {"r": self.mesa.restaurante_id},
                )
            ).scalar_one()
        return ciclo.AutorPersonal(usuario_id=usuario)


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield Escena(mesa, motor_pruebas)


def _toca(que: str, quien: Invitado, clave: str = CLAVE) -> Hace:
    servicio = orden.confirmar if que == "confirmar" else orden.no_voy_a_pedir
    return lambda s: servicio(s, quien, clave=clave)


ACCIONES = pytest.mark.parametrize("que", ["confirmar", "no-voy-a-pedir"])


@pytest.mark.ac("AC-11.1")
@pytest.mark.ac("AC-11.5")
@ACCIONES
@pytest.mark.parametrize("como", ["cierran-la-cuenta", "liberan-la-mesa"])
async def test_si_el_personal_se_cruza_entre_las_dos_copias_dice_lo_que_paso(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str, como: str
) -> None:
    """La copia que esperaba la mesa la consigue cuando ya no se puede confirmar, y su orden sí se
    confirmó: contesta lo mismo que una repetición un instante después. Otra clave, en el mismo sitio,
    se rechaza."""
    ana = await escena.ana(que, es_la_ultima=False)
    dueno = await escena.dueno()
    rid = escena.mesa.restaurante_id

    async def personal(s: AsyncSession) -> None:
        if como == "cierran-la-cuenta":
            await ciclo.cerrar_cuenta_de_comensal(s, rid, ana.sesion_id, ana.miembro_id, dueno)
        else:
            await ciclo.liberar(s, rid, ana.sesion_id, dueno, con_cargos=True)

    async with (
        sin_confirmar(escena, monkeypatch, _toca(que, ana)) as una,
        corre(escena, personal) as cierre,
    ):
        await espera_a(escena, cierre.c, una.c)
        async with (
            corre(escena, _toca(que, ana)) as copia,
            corre(escena, _toca(que, ana, "otro-toque")) as otro,
        ):
            await espera_a(escena, copia.c, una.c, cierre.c, otro.c)
            await espera_a(escena, otro.c, una.c, cierre.c, copia.c)
            una.seguir.set()
            primera, del_personal, repetida, rechazado = await terminan(una, cierre, copia, otro)
    assert del_personal is None
    assert primera.repetida is False
    assert isinstance(rechazado, ErrorCarta)
    assert rechazado.codigo == (
        "CUENTA_CERRADA" if como == "cierran-la-cuenta" else "SESION_CERRADA"
    )

    assert repetida == await escena.una(_toca(que, ana))
    assert repetida.repetida is True
    assert repetida.cuerpo == primera.cuerpo
    assert repetida.cuerpo["estado"] == "confirmada"


@pytest.mark.ac("AC-11.1")
@pytest.mark.ac("AC-11.5")
@ACCIONES
@pytest.mark.parametrize("sale", [True, False], ids=["sale-la-ronda", "faltan-otros"])
@pytest.mark.parametrize("clave", [CLAVE, "otro-toque"], ids=["misma-clave", "otra-clave"])
async def test_tocar_otra_vez_no_lo_manda_dos_veces(
    escena: Escena, que: str, sale: bool, clave: str
) -> None:
    """Lo que el teléfono promete cuando no llega la respuesta. Vale también con otra clave: la que
    queda si la app se recargó entre los dos toques."""
    ana = await escena.ana(que, es_la_ultima=sale)
    primera = await escena.una(_toca(que, ana))
    assert primera.cuerpo["estado"] == ("enviada" if sale else "confirmada")
    antes = (await escena.cuantas("comanda", ana), await escena.cuantas("orden_personal", ana))
    assert antes == ((1, 2) if sale else (0, 1))

    if sale and clave != CLAVE:
        # El teléfono lee estos dos como «ya salió», no como un fallo.
        with pytest.raises(ErrorCarta) as error:
            await escena.una(_toca(que, ana, clave))
        ya_salio = {"confirmar": "SESION_YA_ENVIADA", "no-voy-a-pedir": "RONDA_YA_ENVIADA"}
        assert error.value.codigo == ya_salio[que]
    else:
        otra = await escena.una(_toca(que, ana, clave))
        assert (otra.cuerpo["id"], otra.cuerpo["estado"]) == (
            primera.cuerpo["id"],
            primera.cuerpo["estado"],
        )
    ahora = (await escena.cuantas("comanda", ana), await escena.cuantas("orden_personal", ana))
    assert ahora == antes


@pytest.mark.ac("AC-11.1")
@pytest.mark.ac("AC-11.5")
@ACCIONES
async def test_la_repeticion_no_espera_a_la_mesa(escena: Escena, que: str) -> None:
    """Con la mesa tomada por otra persona, quien repite recibe ya lo que se guardó."""
    ana = await escena.ana(que, es_la_ultima=False)
    primera = await escena.una(_toca(que, ana))
    async with carreras_pruebas.testigo(
        escena, "SELECT 1 FROM sesion_grupal WHERE id = :s FOR UPDATE", s=ana.sesion_id
    ):
        repetida = await asyncio.wait_for(escena.una(_toca(que, ana)), timeout=3)
    assert repetida == orden.Confirmacion(primera.cuerpo, repetida=True)
