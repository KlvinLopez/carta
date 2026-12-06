"""Dependencias del personal (T-3.4): quién opera, a partir de la cookie `carta_personal`.

- `personal_actual`: verifica la firma (401 sin cookie o con una mala) y **consulta la base en
  cada petición** (03 §2.1): persona activa de su restaurante, restaurante activo y cookie
  emitida en o después de `sesiones_desde` (AC-26.3). El rol sale de la fila.
- `capitan_requerido`: las opciones del capitán (hoy, el resumen del turno); a un mesero, 404
  como una ruta que no existe (ADR-013, AC-26.4). La sustituye el punto único de permisos de
  T-3.13.
"""

from __future__ import annotations

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.seguridad import token_personal_de_peticion, verificar_token_personal
from app.db import get_db_session
from app.services import comanda
from app.services.comanda import PersonaActual


async def personal_actual(
    request: Request, sesion: AsyncSession = Depends(get_db_session)
) -> PersonaActual:
    token = token_personal_de_peticion(request)
    if token is None:
        raise ErrorCarta("SIN_CREDENCIAL", "Entra con tu nombre y tu PIN.", 401)
    return await comanda.persona_actual(sesion, verificar_token_personal(token))


async def capitan_requerido(
    persona: PersonaActual = Depends(personal_actual),
) -> PersonaActual:
    if not persona.es_capitan:
        raise ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)
    return persona
