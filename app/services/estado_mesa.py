"""Avance de la mesa por el estado de sus cuentas (T-3.8, Spec 001 §0). Sin FastAPI.

Vive aparte de `app.services.ciclo` porque lo usan también quienes cambian quién está en la mesa
(`app.services.entrada.salir`, y T-3.11 al quitar o pasar una cuenta), y `ciclo` importa `entrada`:
si alguien sale y con eso todas las cuentas que quedan están cerradas o pagadas, la mesa avanza en
la misma transacción (ronda de revisión de T-3.8, A2).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import MiembroSesion, SesionGrupal
from app.services import orden as servicio_orden
from app.services import sesion as servicio_sesion
from app.services.marcas import Autor, nueva_marca

ESTADOS_CUENTA_CERRADA = ("cuenta_cerrada", "pagada")


async def evaluar_mesa(
    sesion: AsyncSession, grupal: SesionGrupal, momento: datetime, autor: Autor | None
) -> None:
    """Avanza la mesa (nunca la regresa: eso es reabrir). **Exige el `FOR UPDATE` de la sesión.**

    Con todos los comensales en la mesa (no retirados) con la cuenta cerrada y ninguno flotante
    (AC-29.4, AC-31.8), «cuenta cerrada»; con todos pagados y sin cargos sin responsable,
    «pagada» (AC-29.8). Sin nadie en la mesa no cambia nada: una mesa vacía se libera. Deja la
    marca de cada paso con `autor` (`None`: el comensal)."""
    await sesion.flush()
    estados = [
        e
        for e in (
            await sesion.scalars(
                select(MiembroSesion.estado)
                .where(MiembroSesion.sesion_id == grupal.id)
                .execution_options(populate_existing=True)
            )
        ).all()
        if e != "retirado"
    ]
    if not estados or any(e not in ESTADOS_CUENTA_CERRADA for e in estados):
        return  # alguien pide o está flotante: la mesa sigue abierta
    if grupal.estado in servicio_sesion.ESTADOS_ABIERTOS:
        grupal.estado = "cuenta_cerrada"
        grupal.cuenta_cerrada_en = momento
        sesion.add(nueva_marca(grupal, "cuenta_cerrada_mesa", autor=autor))
    if grupal.estado == "cuenta_cerrada" and all(e == "pagada" for e in estados):
        consumo = await servicio_orden.consumo_por_miembro(sesion, grupal.id)
        if consumo.sin_responsable_centavos:
            return  # dinero sin dueño: la mesa no está pagada (se libera con permiso)
        grupal.estado = "pagada"
        grupal.pagada_en = momento
        sesion.add(nueva_marca(grupal, "mesa_pagada", autor=autor))
    await sesion.flush()
