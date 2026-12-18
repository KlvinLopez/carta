"""Nota 11 de la maestra en T-3.25 (hallazgo de revisión sobre T-3.11): las acciones del personal
de `app.services.entrada` (`todo_bien`, `cambiar_entrada`, `aprobar`, `rechazar`) vuelven a
comprobar a quien actúa **después** del candado, como `ciclo._del_personal`.

Con conexiones reales y datos confirmados (`comanda_pruebas.mesa_confirmada`): una conexión
tiene la fila que la acción bloquea (la sesión; en `rechazar`, la solicitud); Marisol espera;
otra la da de baja y confirma. Al soltar el candado, la acción da 404 y nada queda a su nombre.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import PersonalRestaurante
from app.services import entrada
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import crear_solicitud, hash_de_pin_de_prueba
from tests.personal_pruebas import alguien_espera_un_candado

Accion = Callable[[AsyncSession, entrada.AutorPersonal], Awaitable[Any]]


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _persona(mesa: MesaReal, nombre: str) -> UUID:
    async with mesa.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa.restaurante_id, nombre=nombre, pin_hash=hash_de_pin_de_prueba()
        )
        s.add(persona)
        await s.commit()
        return persona.id


async def _marcas_de(mesa: MesaReal, persona_id: UUID) -> int:
    async with mesa.fabrica() as s:
        return int(
            await s.scalar(
                text("SELECT count(*) FROM marca_ciclo WHERE autor_personal_id = :p"),
                {"p": persona_id},
            )
            or 0
        )


async def _con_solicitud(mesa: MesaReal, ernesto: UUID) -> tuple[UUID, UUID]:
    """Ana en la mesa con la entrada cerrada por Ernesto; Luis deja una solicitud."""
    ana = await mesa.comensal()
    async with mesa.fabrica() as s:
        await entrada.cambiar_entrada(
            s, mesa.restaurante_id, ana.sesion_id, True, entrada.AutorPersonal(personal_id=ernesto)
        )
    async with mesa.fabrica() as s:  # desde T-4.22 la escribe la fábrica (A14)
        solicitud = await crear_solicitud(
            s, mesa.mesa.id, mesa.restaurante_id, sesion_id=ana.sesion_id, alias="Luis"
        )
    return ana.sesion_id, solicitud.id


async def _con_baja_mientras_espera(
    mesa: MesaReal, persona_id: UUID, bloquear: str, fila: UUID, accion: Accion
) -> str:
    async with mesa.fabrica() as candado:
        await candado.execute(
            text(f"SELECT id FROM {bloquear} WHERE id = :f FOR UPDATE"), {"f": fila}
        )

        async def actuar() -> str:
            async with mesa.fabrica() as s:
                try:
                    await accion(s, entrada.AutorPersonal(personal_id=persona_id))
                except ErrorCarta as error:
                    return f"{error.http} {error.codigo}"
                return "200"

        tarea = asyncio.create_task(actuar())
        await alguien_espera_un_candado()
        async with mesa.fabrica() as baja:
            await baja.execute(
                text("UPDATE personal_restaurante SET activo = false WHERE id = :p"),
                {"p": persona_id},
            )
            await baja.commit()
        await candado.commit()
        return await asyncio.wait_for(tarea, timeout=15)


@pytest.mark.ac("AC-30.7")
async def test_todo_bien_de_quien_dan_de_baja_mientras_espera_es_404(mesa_real: MesaReal) -> None:
    marisol = await _persona(mesa_real, "Marisol")
    ana = await mesa_real.comensal()

    def accion(s: AsyncSession, autor: entrada.AutorPersonal) -> Awaitable[Any]:
        return entrada.todo_bien(s, mesa_real.restaurante_id, ana.sesion_id, autor)

    resultado = await _con_baja_mientras_espera(
        mesa_real, marisol, "sesion_grupal", ana.sesion_id, accion
    )
    assert resultado == "404 SESION_NO_ENCONTRADA"
    assert await _marcas_de(mesa_real, marisol) == 0


@pytest.mark.ac("AC-33.1")
async def test_cerrar_la_entrada_de_quien_dan_de_baja_mientras_espera_es_404(
    mesa_real: MesaReal,
) -> None:
    marisol = await _persona(mesa_real, "Marisol")
    ana = await mesa_real.comensal()

    def accion(s: AsyncSession, autor: entrada.AutorPersonal) -> Awaitable[Any]:
        return entrada.cambiar_entrada(s, mesa_real.restaurante_id, ana.sesion_id, True, autor)

    resultado = await _con_baja_mientras_espera(
        mesa_real, marisol, "sesion_grupal", ana.sesion_id, accion
    )
    assert resultado == "404 SESION_NO_ENCONTRADA"
    assert await _marcas_de(mesa_real, marisol) == 0
    async with mesa_real.fabrica() as s:
        cerrada = await s.scalar(
            text("SELECT entrada_cerrada FROM sesion_grupal WHERE id = :s"), {"s": ana.sesion_id}
        )
    assert cerrada is False


@pytest.mark.ac("AC-33.3")
@pytest.mark.parametrize("que", ["aprobar", "rechazar"])
async def test_resolver_una_solicitud_de_quien_dan_de_baja_mientras_espera_es_404(
    mesa_real: MesaReal, que: str
) -> None:
    """`aprobar` bloquea la sesión y después la solicitud; `rechazar`, sólo la solicitud."""
    marisol, ernesto = await _persona(mesa_real, "Marisol"), await _persona(mesa_real, "Ernesto")
    sesion_id, solicitud_id = await _con_solicitud(mesa_real, ernesto)
    servicio = entrada.aprobar if que == "aprobar" else entrada.rechazar

    def accion(s: AsyncSession, autor: entrada.AutorPersonal) -> Awaitable[Any]:
        return servicio(s, mesa_real.restaurante_id, solicitud_id, autor)

    tabla, fila = (
        ("sesion_grupal", sesion_id) if que == "aprobar" else ("solicitud_entrada", solicitud_id)
    )
    resultado = await _con_baja_mientras_espera(mesa_real, marisol, tabla, fila, accion)
    assert resultado == "404 SOLICITUD_NO_ENCONTRADA"
    async with mesa_real.fabrica() as s:
        estado, por, miembros = (
            await s.execute(
                text(
                    "SELECT estado, resuelta_por_personal_id, "
                    "(SELECT count(*) FROM miembro_sesion WHERE sesion_id = :s) "
                    "FROM solicitud_entrada WHERE id = :i"
                ),
                {"i": solicitud_id, "s": sesion_id},
            )
        ).one()
    assert (estado, por, miembros) == ("pendiente", None, 1)
    assert await _marcas_de(mesa_real, marisol) == 0
