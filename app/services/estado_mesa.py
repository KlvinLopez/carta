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
    marca de cada paso con `autor` (`None`: el comensal).

    Antes sale de la mesa toda cuenta que se quedó en ella y ya no suma nada (T-4.52)."""
    await sesion.flush()
    estados = await _estados_en_la_mesa(sesion, grupal)
    if "flotante" in estados and await _sacar_las_cuentas_en_cero(sesion, grupal, momento):
        estados = await _estados_en_la_mesa(sesion, grupal)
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


async def _estados_en_la_mesa(sesion: AsyncSession, grupal: SesionGrupal) -> list[str]:
    estados = await sesion.scalars(
        select(MiembroSesion.estado).where(
            MiembroSesion.sesion_id == grupal.id, MiembroSesion.estado != "retirado"
        )
    )
    return list(estados.all())


async def _sacar_las_cuentas_en_cero(
    sesion: AsyncSession, grupal: SesionGrupal, momento: datetime
) -> bool:
    """Una cuenta que quedó en la mesa y ya no suma nada sale sola (T-4.52): se le canceló lo
    último que debía, o todo lo suyo cuesta $0. Es la regla de AC-30.5 («sin consumo sale; con
    consumo se queda») aplicada también después: si se quedara, la mesa pediría «alguien tiene que
    pagar $0» y el personal no tendría cómo quitarla (`quitar` no admite a quien ya no está). La
    marca es del sistema. `True` si salió alguna."""
    from app.services import ciclo  # aquí: `ciclo` importa este módulo

    deben = {c.miembro_id for c in await ciclo.cuentas_en_la_mesa(sesion, grupal.id)}
    en_cero = [
        m
        for m in (
            await sesion.scalars(
                select(MiembroSesion)
                .where(MiembroSesion.sesion_id == grupal.id, MiembroSesion.estado == "flotante")
                .execution_options(populate_existing=True)
            )
        ).all()
        if m.id not in deben
    ]
    for miembro in en_cero:
        miembro.estado = "retirado"
        miembro.retirado_en = momento
        sesion.add(nueva_marca(grupal, "comensal_retirado", miembro_id=miembro.id, sistema=True))
    await sesion.flush()
    return bool(en_cero)
