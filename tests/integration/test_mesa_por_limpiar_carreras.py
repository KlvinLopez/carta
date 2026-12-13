"""T-3.25: la espera de la mesa por limpiar con **dos conexiones reales** (skill /pruebas §3).

Datos confirmados de verdad (`comanda_pruebas.mesa_confirmada`, que borra todo al final). Para
fijar quién llega primero, una tercera conexión toma la sesión `FOR UPDATE`; las dos operaciones
se lanzan en orden y cada una espera el candado antes de soltarlo (como en
`test_ciclo_concurrencia.py`): cada prueba recorre las dos órdenes posibles.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.seguridad import Invitado
from app.db.models import ESTADOS_SESION_VIVA, PersonalRestaurante
from app.services import ciclo, entrada
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import hash_de_pin_de_prueba

Operacion = Callable[[AsyncSession], Awaitable[Any]]


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _pagada(mesa: MesaReal) -> tuple[Invitado, ciclo.AutorPersonal]:
    """Ana pide, le sirven, cierra y Marisol valida su pago: la mesa queda `pagada`."""
    async with mesa.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa.restaurante_id, nombre="Marisol", pin_hash=hash_de_pin_de_prueba()
        )
        s.add(persona)
        await s.commit()
        marisol = ciclo.AutorPersonal(personal_id=persona.id)
    ana = await mesa.comensal()
    await mesa.agregar(ana)
    await mesa.confirmar(ana)
    async with mesa.fabrica() as s:
        await s.execute(
            text(
                "UPDATE comanda SET estado = 'servida', atendida_en = now(), servida_en = now() "
                "WHERE sesion_id = :s"
            ),
            {"s": ana.sesion_id},
        )
        await s.commit()
    async with mesa.fabrica() as s:
        await ciclo.cerrar_mi_cuenta(s, ana)
    async with mesa.fabrica() as s:
        await ciclo.validar_pago(s, mesa.restaurante_id, ana.sesion_id, ana.miembro_id, marisol)
    return ana, marisol


async def _pid(s: AsyncSession) -> int:
    return int(await s.scalar(text("SELECT pg_backend_pid()")) or 0)


async def _esperar_bloqueo(fabrica: async_sessionmaker[AsyncSession], pid: int) -> None:
    async with fabrica() as s:
        for _ in range(500):
            esperando = await s.scalar(
                text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                {"pid": pid},
            )
            if esperando:
                return
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("la otra conexión nunca esperó el candado")


async def _en_orden(
    mesa: MesaReal, sesion_id: UUID, primera: Operacion, segunda: Operacion
) -> list[Any]:
    """Corre `primera` y `segunda` a la vez, cada una en su conexión; `primera` toma el candado
    de la sesión antes."""
    async with mesa.fabrica() as candado, mesa.fabrica() as a, mesa.fabrica() as b:
        await candado.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": sesion_id}
        )
        pid_a, pid_b = await _pid(a), await _pid(b)
        tarea_a = asyncio.create_task(primera(a))
        await _esperar_bloqueo(mesa.fabrica, pid_a)
        tarea_b = asyncio.create_task(segunda(b))
        await _esperar_bloqueo(mesa.fabrica, pid_b)
        await candado.commit()
        return list(
            await asyncio.wait_for(
                asyncio.gather(tarea_a, tarea_b, return_exceptions=True), timeout=15
            )
        )


async def _vivas(mesa: MesaReal) -> int:
    async with mesa.fabrica() as s:
        return int(
            await s.scalar(
                text(
                    "SELECT count(*) FROM sesion_grupal WHERE mesa_id = :m AND estado = ANY(:vivos)"
                ),
                {"m": mesa.mesa.id, "vivos": list(ESTADOS_SESION_VIVA)},
            )
            or 0
        )


async def _avisos(mesa: MesaReal) -> int:
    """Los avisos sin atender de la mesa en una sesión viva (los que ve el personal)."""
    async with mesa.fabrica() as s:
        return int(
            await s.scalar(
                text(
                    "SELECT count(*) FROM llamada_mesero l JOIN sesion_grupal g "
                    "ON g.id = l.sesion_id WHERE l.mesa_id = :m AND g.estado = ANY(:vivos) "
                    "AND l.motivo = 'mesa_por_limpiar' AND l.atendida_en IS NULL"
                ),
                {"m": mesa.mesa.id, "vivos": list(ESTADOS_SESION_VIVA)},
            )
            or 0
        )


@pytest.mark.ac("AC-29.14")
@pytest.mark.parametrize("primero", ["mesa_limpia", "pregunta"])
async def test_mesa_limpia_y_la_pregunta_de_la_espera_nunca_dejan_dos_sesiones_vivas(
    mesa_real: MesaReal, primero: str
) -> None:
    """INV-1: «mesa limpia» y la pregunta de Dani a la vez. Si limpia primero, Dani abre la
    sesión nueva; si pregunta primero, sigue esperando. Nunca dos sesiones vivas."""
    ana, marisol = await _pagada(mesa_real)
    async with mesa_real.fabrica() as s:
        espera = await entrada.entrar(s, mesa_real.mesa.codigo_publico)
    assert isinstance(espera, entrada.Espera)
    pase = espera.pase

    def limpia(s: AsyncSession) -> Awaitable[None]:
        return ciclo.mesa_limpia(s, mesa_real.restaurante_id, ana.sesion_id, marisol)

    def pregunta(s: AsyncSession) -> Awaitable[Any]:
        return entrada.entrar(s, mesa_real.mesa.codigo_publico, espera=pase)

    if primero == "mesa_limpia":
        resultado_limpia, resultado_pregunta = await _en_orden(
            mesa_real, ana.sesion_id, limpia, pregunta
        )
    else:
        resultado_pregunta, resultado_limpia = await _en_orden(
            mesa_real, ana.sesion_id, pregunta, limpia
        )
    assert resultado_limpia is None
    if primero == "mesa_limpia":
        assert isinstance(resultado_pregunta, entrada.Entrada)
        assert resultado_pregunta.sesion.id != ana.sesion_id
        assert resultado_pregunta.miembro.rol == "host"
        assert await _vivas(mesa_real) == 1
    else:
        assert isinstance(resultado_pregunta, entrada.Espera)
        assert await _vivas(mesa_real) == 0
    assert await _avisos(mesa_real) == 0  # la sesión pagada ya no es viva: no se lista


@pytest.mark.ac("AC-29.15")
async def test_dos_escaneos_a_la_vez_dejan_un_solo_aviso(mesa_real: MesaReal) -> None:
    """El aviso se decide bajo el candado de la sesión: dos escaneos simultáneos sin cookie
    (Dani y Eva) dejan uno."""
    ana, _ = await _pagada(mesa_real)

    def escanea(s: AsyncSession) -> Awaitable[Any]:
        return entrada.entrar(s, mesa_real.mesa.codigo_publico)

    resultados = await _en_orden(mesa_real, ana.sesion_id, escanea, escanea)
    assert all(isinstance(r, entrada.Espera) for r in resultados), resultados
    assert await _avisos(mesa_real) == 1
