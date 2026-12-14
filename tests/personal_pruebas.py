"""Ayudantes de las pruebas del personal (T-3.4): la cookie `carta_personal` sin pasar por el
PIN (el PIN real se prueba en `tests/integration/test_op_entrar.py`).

La hora de emisión es la de la base (`clock_timestamp()`), como la de `POST /op/entrar`:
dentro de la transacción de la prueba es posterior al `sesiones_desde` que puso la fábrica.
"""

from __future__ import annotations

import asyncio
from datetime import datetime

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_PERSONAL, CredencialPersonal, emitir_token_personal
from app.db import async_session
from app.db.models import PersonalRestaurante
from tests.aparato_pruebas import aparatos_de_prueba, galleta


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
    """`Cookie` del personal para el `cliente` de la prueba, con la de un aparato autorizado de
    su restaurante (T-3.27, `tests/aparato_pruebas.py`)."""
    token = await token_de(sesion, persona)
    aparato = await aparatos_de_prueba.de(sesion, persona.restaurante_id)
    return {"Cookie": f"{COOKIE_PERSONAL}={token}; {galleta(aparato)}"}


async def alguien_espera_un_candado(plazo: float = 5.0) -> None:
    """Hasta que `pg_locks` muestre una petición de candado sin conceder: una espera negativa
    sin `sleep` fijo (revisión de T-3.4, C3)."""
    bucle = asyncio.get_running_loop()
    limite = bucle.time() + plazo
    while True:
        async with async_session() as s:
            esperando = await s.scalar(text("SELECT count(*) FROM pg_locks WHERE NOT granted"))
        if esperando:
            return
        assert bucle.time() < limite, "nadie esperó el candado"
        await asyncio.sleep(0.02)
