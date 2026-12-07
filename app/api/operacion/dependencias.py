"""Dependencias del personal (T-3.4): quién opera, a partir de la cookie `carta_personal`.

- `personal_actual`: verifica la firma (401 sin cookie o con una mala) y **consulta la base en
  cada petición** (03 §2.1): persona activa de su restaurante, restaurante activo y cookie
  emitida en o después de `sesiones_desde` (AC-26.3). El rol sale de la fila.
- `permiso_requerido(permiso)`: la acción pasa por el punto único de permisos
  (`app.services.permisos.puede`, T-3.13); sin permiso, el 404 de una ruta que no existe
  (ADR-013, AC-36.3). Corre **antes** de validar la ruta y el cuerpo de la acción: a quien no
  tiene el permiso no se le revela ni el formato que espera.
- `liberar_permitido`: liberar con cargos sin pagar exige `liberar_con_cargos` (el permiso
  depende del cuerpo; FastAPI comparte el `cuerpo` con la ruta, sin cambiar el contrato).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import token_personal_de_peticion, verificar_token_personal
from app.db import get_db_session
from app.schemas.personal_op import LiberarMesa
from app.services import comanda, permisos
from app.services.comanda import PersonaActual


async def personal_actual(
    request: Request, sesion: AsyncSession = Depends(get_db_session)
) -> PersonaActual:
    token = token_personal_de_peticion(request)
    if token is None:
        raise ErrorCarta("SIN_CREDENCIAL", "Entra con tu nombre y tu PIN.", 401)
    return await comanda.persona_actual(sesion, verificar_token_personal(token))


def permiso_requerido(permiso: str) -> Callable[..., Awaitable[PersonaActual]]:
    """Dependencia de una ruta de `/op` que exige `permiso` (Spec 001 §5)."""
    if permiso not in permisos.PERMISOS:
        raise ValueError(f"Permiso desconocido: {permiso!r}")

    async def con_permiso(
        persona: PersonaActual = Depends(personal_actual),
        sesion: AsyncSession = Depends(get_db_session),
    ) -> PersonaActual:
        await permisos.exigir(sesion, persona, permiso)
        return persona

    con_permiso.permiso = permiso  # type: ignore[attr-defined]
    return con_permiso


async def liberar_permitido(
    cuerpo: LiberarMesa,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> PersonaActual:
    """Liberar sin cargos lo hace todo el personal; con cargos sin pagar, sólo quien tiene
    `liberar_con_cargos` (en la v1, sólo el dueño: AC-29.12, AC-36.3)."""
    if cuerpo.con_cargos:
        await permisos.exigir(sesion, persona, "liberar_con_cargos")
    return persona


liberar_permitido.permiso = "liberar_con_cargos"  # type: ignore[attr-defined]
