"""Ayudantes de las pruebas del personal (T-3.4): la cookie `carta_personal` sin pasar por el
PIN (el PIN real se prueba en `tests/integration/test_op_entrar.py`).

La hora de emisión es la de la base (`clock_timestamp()`), como la de `POST /op/entrar`:
dentro de la transacción de la prueba es posterior al `sesiones_desde` que puso la fábrica.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_PERSONAL, CredencialPersonal, emitir_token_personal
from app.db.models import PersonalRestaurante


def con_cookie_personal(token: str) -> dict[str, str]:
    return {"Cookie": f"{COOKIE_PERSONAL}={token}"}


async def token_de(
    sesion: AsyncSession, persona: PersonalRestaurante, *, emitida_en: datetime | None = None
) -> str:
    if emitida_en is None:
        emitida_en = await sesion.scalar(select(func.clock_timestamp()))
        assert emitida_en is not None
    return emitir_token_personal(CredencialPersonal(persona.id, persona.restaurante_id, emitida_en))


async def cabecera_de(sesion: AsyncSession, persona: PersonalRestaurante) -> dict[str, str]:
    """`Cookie` del personal para el `cliente` de la prueba."""
    return con_cookie_personal(await token_de(sesion, persona))
