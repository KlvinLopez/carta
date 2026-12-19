"""Autenticación del operador y aislamiento por restaurante (US-15, AC-15.1 a AC-15.3).

- `identidad_firebase`: `Authorization: Bearer <ID token>` verificado por
  `app.core.firebase` (401 con la envoltura única si falta o no vale).
- `operador_actual`: la cuenta (`usuario`) del operador; se crea en su primer acceso. Todo
  el router de `/admin` depende de ella (AC-15.1).
- `restaurante_del_operador(rid)`: el restaurante de la ruta si el operador lo tiene
  asignado; si no existe o es ajeno, 404 idéntico (AC-15.3, regla dura 6). El
  `restaurante_id` sale de aquí, nunca del cuerpo (regla dura 5).
- `platillo_del_operador(platillo_id)` y `categoria_del_operador(categoria_id)`: lo mismo
  para las rutas por id de recurso (T-1.3).
- `dueno_del_restaurante(rid)` (T-3.7): el **único** sitio que construye `permisos.Dueno`, a
  partir del restaurante que el token deja ver con un rol de `permisos.ROLES_DUENO` (nunca del
  `rid` de la URL a secas). Para cualquier otro operador o restaurante, el mismo 404.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import observabilidad
from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.firebase import (
    IdentidadFirebase,
    VerificadorFirebase,
    obtener_verificador,
    sin_credencial,
)
from app.db import CategoriaMenu, Platillo, Restaurante, Usuario, get_db_session
from app.services import menu, operadores, permisos

# `auto_error=False`: el 401 lo da `identidad_firebase` con la envoltura única. Publica el
# esquema `bearer` en `/openapi.json` para que el frontend sepa cómo autenticarse.
esquema_bearer = HTTPBearer(
    auto_error=False,
    scheme_name="FirebaseIdToken",
    description="ID token de Firebase Auth del operador (Google o enlace por correo).",
)


def no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


async def identidad_firebase(
    request: Request,
    credenciales: HTTPAuthorizationCredentials | None = Depends(esquema_bearer),
    verificador: VerificadorFirebase = Depends(obtener_verificador),
) -> IdentidadFirebase:
    if credenciales is None or not credenciales.credentials.strip():
        raise sin_credencial("sin Authorization: Bearer")
    token = credenciales.credentials.strip()
    # El límite de `/admin` (`app.api.admin.limites`) ya verificó este mismo token: se reusa.
    ya = getattr(request.state, "identidad_firebase", None)
    if isinstance(ya, tuple) and ya[0] == token and isinstance(ya[1], IdentidadFirebase):
        return ya[1]
    return await verificador.verificar(token)


async def operador_actual(
    identidad: IdentidadFirebase = Depends(identidad_firebase),
    sesion: AsyncSession = Depends(get_db_session),
) -> Usuario:
    return await operadores.usuario_de_identidad(
        sesion, identidad.uid, identidad.proveedor, identidad.nombre
    )


async def restaurante_del_operador(
    rid: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Restaurante:
    restaurante = await operadores.restaurante_del_usuario(sesion, usuario.id, rid)
    if restaurante is None:
        raise no_encontrado()
    observabilidad.etiquetar_restaurante(restaurante.id)
    return restaurante


async def platillo_del_operador(
    platillo_id: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Platillo:
    platillo = await operadores.platillo_del_usuario(sesion, usuario.id, platillo_id)
    if platillo is None:
        raise no_encontrado()
    observabilidad.etiquetar_restaurante(platillo.restaurante_id)
    return platillo


async def categoria_del_operador(
    categoria_id: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> CategoriaMenu:
    categoria = await menu.categoria_del_usuario(sesion, usuario.id, categoria_id)
    if categoria is None:
        raise no_encontrado()
    observabilidad.etiquetar_restaurante(categoria.restaurante_id)
    return categoria


@dataclass(frozen=True)
class DuenoActual:
    """El dueño operando desde su panel (T-3.7): su cuenta, su restaurante y la capacidad
    `permisos.Dueno` con la que pasa por el punto único de permisos (T-3.13)."""

    usuario_id: UUID
    restaurante: Restaurante
    actor: permisos.Dueno


async def dueno_del_restaurante(
    rid: UUID,
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> DuenoActual:
    restaurante = await operadores.restaurante_del_dueno(sesion, usuario.id, rid)
    if restaurante is None:
        raise no_encontrado()
    observabilidad.etiquetar_restaurante(restaurante.id)
    return DuenoActual(
        usuario_id=usuario.id,
        restaurante=restaurante,
        actor=permisos.Dueno(restaurante_id=restaurante.id),
    )
