"""Ayudantes de las pruebas de la orden (T-3.1): comensales en una mesa y cambios de estado que
el servicio lee pero no escribe (`cuenta_cerrada`, `pagada`, `retirado`, orden confirmada),
puestos con SQL directo como pide el brief."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import Invitado
from app.db.models import Mesa
from app.services import sesion as servicio_sesion


async def comensal(sesion: AsyncSession, mesa: Mesa) -> Invitado:
    """Un comensal nuevo en la sesión viva de la mesa (la abre si no hay). Confirma."""
    entrada = await servicio_sesion.entrar(sesion, mesa.codigo_publico)
    return entrada.invitado


async def cerrar_cuenta(
    sesion: AsyncSession, miembro_id: UUID, estado: str = "cuenta_cerrada"
) -> None:
    pago = ", pago_validado_en = now()" if estado == "pagada" else ""
    await sesion.execute(
        text(
            f"UPDATE miembro_sesion SET estado = :e, cuenta_cerrada_en = now(){pago} WHERE id = :m"
        ),
        {"e": estado, "m": miembro_id},
    )
    await sesion.commit()


async def poner_miembro(sesion: AsyncSession, miembro_id: UUID, estado: str) -> None:
    retiro = ", retirado_en = now()" if estado == "retirado" else ""
    await sesion.execute(
        text(f"UPDATE miembro_sesion SET estado = :e{retiro} WHERE id = :m"),
        {"e": estado, "m": miembro_id},
    )
    await sesion.commit()


async def poner_orden(sesion: AsyncSession, orden_id: UUID, estado: str) -> None:
    """`ck_orden_bloqueada_coherente`: estado y `bloqueada` en la misma sentencia."""
    confirmada = ", confirmada_en = now()" if estado != "armando" else ", confirmada_en = NULL"
    await sesion.execute(
        text(f"UPDATE orden_personal SET estado = :e, bloqueada = :b{confirmada} WHERE id = :o"),
        {"e": estado, "b": estado != "armando", "o": orden_id},
    )
    await sesion.commit()
