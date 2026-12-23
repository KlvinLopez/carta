"""Ayudantes de las pruebas del personal (T-3.4): la cookie `carta_personal` sin pasar por el
PIN (el PIN real se prueba en `tests/integration/test_op_entrar.py`).

La hora de emisión es la de la base (`clock_timestamp()`), como la de `POST /op/entrar`:
dentro de la transacción de la prueba es posterior al `sesiones_desde` que puso la fábrica.
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_PERSONAL, CredencialPersonal, emitir_token_personal
from app.db import async_session
from app.db.models import PersonalRestaurante
from tests.aparato_pruebas import aparatos_de_prueba, galleta


def con_cookie_personal(token: str) -> dict[str, str]:
    return {"Cookie": f"{COOKIE_PERSONAL}={token}"}


def aparato_del_valor(valor: str) -> UUID:
    """El id del aparato (la autorización) de una cookie `carta_aparato` (`<id>.<secreto>`)."""
    return UUID(valor.partition(".")[0])


async def token_de(
    sesion: AsyncSession,
    persona: PersonalRestaurante,
    *,
    emitida_en: datetime | None = None,
    aparato_id: UUID | None = None,
) -> str:
    """El token de la persona, emitido con la autorización `aparato_id` o, sin ella, con la del
    aparato de prueba de su restaurante (el que pone el `cliente`; AC-41.13, T-4.15)."""
    if emitida_en is None:
        emitida_en = await sesion.scalar(select(func.clock_timestamp()))
        assert emitida_en is not None
    if aparato_id is None:
        aparato_id = aparato_del_valor(await aparatos_de_prueba.de(sesion, persona.restaurante_id))
    return emitir_token_personal(
        CredencialPersonal(persona.id, persona.restaurante_id, emitida_en, aparato_id)
    )


async def cabecera_de(sesion: AsyncSession, persona: PersonalRestaurante) -> dict[str, str]:
    """`Cookie` del personal para el `cliente` de la prueba, con la de un aparato autorizado de
    su restaurante (T-3.27, `tests/aparato_pruebas.py`)."""
    token = await token_de(sesion, persona)
    aparato = await aparatos_de_prueba.de(sesion, persona.restaurante_id)
    return {"Cookie": f"{COOKIE_PERSONAL}={token}; {galleta(aparato)}"}


async def fijar_permiso(
    sesion: AsyncSession, restaurante_id: UUID, rol: str, permiso: str, valor: bool
) -> None:
    """Deja una fila de `permiso_rol` en `valor` directo en la base, y confirma. En la aplicación
    el único valor que se mueve es el del interruptor del dueño (AC-36.8, T-4.46)."""
    await sesion.execute(
        text(
            "UPDATE permiso_rol SET permitido = :v "
            "WHERE restaurante_id = :r AND rol = CAST(:rol AS rol_personal) AND permiso = :p"
        ),
        {"v": valor, "r": restaurante_id, "rol": rol, "p": permiso},
    )
    await sesion.commit()


async def alguien_espera_un_candado(plazo: float = 5.0) -> None:
    """Hasta que `pg_locks` muestre una petición de candado sin conceder **de esta base**: una
    espera negativa sin `sleep` fijo (revisión de T-3.4, C3). Se filtra por la base del proceso
    que espera porque otros grupos de la suite corren contra el mismo servidor (T-4.35), y la
    columna `database` de `pg_locks` viene vacía en las esperas de `transactionid`."""
    bucle = asyncio.get_running_loop()
    limite = bucle.time() + plazo
    while True:
        async with async_session() as s:
            esperando = await s.scalar(
                text(
                    "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid "
                    "WHERE NOT l.granted AND a.datname = current_database()"
                )
            )
        if esperando:
            return
        assert bucle.time() < limite, "nadie esperó el candado"
        await asyncio.sleep(0.02)
