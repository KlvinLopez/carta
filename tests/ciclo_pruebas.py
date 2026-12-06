"""Ayudantes de las pruebas del ciclo de la mesa (T-3.8): la cocina sirve una comanda (es de T-3.4,
aquí con SQL directo), quién del restaurante actúa, y una mesa con comensales que piden y confirman
la primera ronda con el servicio real."""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import Invitado
from app.db.models import MarcaCiclo, Mesa, MiembroSesion, SesionGrupal
from app.services import orden
from app.services import sesion as servicio_sesion
from app.services.entrada import AutorPersonal
from tests.orden_pruebas import comensal


async def servir_comandas(sesion: AsyncSession, sesion_id: UUID, estado: str = "servida") -> None:
    """Lo que hará la cocina con `POST /op/comandas/{id}/atender|servir` (T-3.4)."""
    servida = ", servida_en = now()" if estado == "servida" else ""
    await sesion.execute(
        text(
            f"UPDATE comanda SET estado = :e, atendida_en = now(){servida} "
            "WHERE sesion_id = :s AND estado = 'abierta'"
        ),
        {"e": estado, "s": sesion_id},
    )
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)


def de_personal(persona_id: UUID) -> AutorPersonal:
    return AutorPersonal(personal_id=persona_id)


def de_operador(usuario_id: UUID) -> AutorPersonal:
    return AutorPersonal(usuario_id=usuario_id)


@dataclass
class Mesa7:
    """La mesa con sus comensales ya en la primera ronda (pidieron, confirmaron y la comanda
    salió). `sesion_id` y `restaurante_id` para las acciones del personal."""

    sesion_id: UUID
    restaurante_id: UUID
    comensales: list[Invitado]


async def mesa_con_ronda(
    sesion: AsyncSession, mesa: Mesa, platillo_id: UUID, cuantos: int = 2, *, servir: bool = True
) -> Mesa7:
    restaurante_id = mesa.restaurante_id
    invitados = [await comensal(sesion, mesa) for _ in range(cuantos)]
    for invitado in invitados:
        await orden.agregar(sesion, invitado, platillo_id)
    for invitado in invitados:
        await orden.confirmar(sesion, invitado)
    if servir:
        await servir_comandas(sesion, invitados[0].sesion_id)
    return Mesa7(invitados[0].sesion_id, restaurante_id, invitados)


async def grupal(sesion: AsyncSession, sesion_id: UUID) -> SesionGrupal:
    fila = await sesion.scalar(
        select(SesionGrupal)
        .where(SesionGrupal.id == sesion_id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


async def miembro(sesion: AsyncSession, miembro_id: UUID) -> MiembroSesion:
    fila = await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == miembro_id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


async def marcas(sesion: AsyncSession, sesion_id: UUID) -> list[MarcaCiclo]:
    return list(
        (
            await sesion.scalars(
                select(MarcaCiclo)
                .where(MarcaCiclo.sesion_id == sesion_id)
                .order_by(MarcaCiclo.ocurrido_en, MarcaCiclo.id)
                .execution_options(populate_existing=True)
            )
        ).all()
    )
