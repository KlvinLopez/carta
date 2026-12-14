"""Permisos por rol: el **punto único** del servidor (T-3.13, Spec 001 §5, ADR-017 punto 7).

Toda acción del personal y del dueño que la tabla de §5 nombra pasa por `puede`, que lee la
tabla `permiso_rol` sembrada por restaurante (`tr_restaurante_siembra`, AC-36.4) en **cada**
llamada: un cambio en la tabla se aplica en la acción siguiente, sin reiniciar la sesión de
12 h (costura de AC-36.5, v1.1). Ninguna ruta decide permisos por su cuenta: las de `/op`
declaran el suyo con `app.api.operacion.dependencias.permiso_requerido` y las de T-3.11 que
dependen del cuerpo (liberar con cargos) llaman a `exigir`.

- **Dueño** (`Dueno`): puede todo y no tiene filas (AC-36.6); opera desde su panel (T-3.7).
- **Personal** (`PersonaActual`): lo que diga la fila de su rol; sin fila, no puede (una
  tabla incompleta niega, nunca concede).
- **Sin permiso → 404** `RECURSO_NO_ENCONTRADO`, el mismo de una ruta que no existe
  (ADR-013, AC-36.3).
- **No hay escritura**: en la v1 los valores no se editan (AC-36.7); este módulo sólo lee.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta, mensaje_por_http
from app.db.models import PERMISOS_POR_ROL, PermisoRol, RolOperador

if TYPE_CHECKING:
    from app.services.comanda import PersonaActual

# El orden de la Spec 001 §5, el mismo que publica `SesionPersonal.permisos`.
PERMISOS: tuple[str, ...] = tuple(PERMISOS_POR_ROL)


# Qué roles de `operador_restaurante.rol` cuentan como «dueño» en la Spec 001 §5 (T-3.7).
# **Decisión de la maestra pendiente de Calvin** (pregunta abierta de T-3.13 en 04 §11): sólo el
# `propietario`. Un `gerente` o `carta_ops` no opera desde el panel: las rutas de pedidos y la del
# pase de línea le responden el 404 de una ruta que no existe. Admitir otro rol es añadirlo aquí
# (lo leen la dependencia del panel, `entrada.autor_activo` y la foto del piso;
# `tests/integration/test_admin_pedidos.py` lo vigila).
ROLES_DUENO: frozenset[RolOperador] = frozenset({RolOperador.propietario})


@dataclass(frozen=True)
class Dueno:
    """El operador del restaurante actuando desde su panel (T-3.7): todos los permisos."""

    restaurante_id: UUID


# Evaluado sólo al usarlo como tipo (PEP 695): `comanda` importa este módulo.
type Actor = PersonaActual | Dueno


def sin_permiso() -> ErrorCarta:
    """El 404 de una ruta que no existe (ADR-013): no revela que la acción existe."""
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


def _validar(permiso: str) -> None:
    if permiso not in PERMISOS_POR_ROL:
        # Un error de programación, no del usuario: nunca se concede un permiso desconocido.
        raise ValueError(f"Permiso desconocido: {permiso!r}")


async def puede(sesion: AsyncSession, actor: Actor, permiso: str) -> bool:
    """¿Puede `actor` hacer `permiso` en su restaurante? Lee la tabla en cada llamada."""
    _validar(permiso)
    if isinstance(actor, Dueno):
        return True
    permitido = await sesion.scalar(
        select(PermisoRol.permitido).where(
            PermisoRol.restaurante_id == actor.restaurante_id,
            PermisoRol.rol == actor.rol,
            PermisoRol.permiso == permiso,
        )
    )
    return permitido is True


async def exigir(sesion: AsyncSession, actor: Actor, permiso: str) -> None:
    """`puede` o el 404 de una ruta que no existe."""
    if not await puede(sesion, actor, permiso):
        raise sin_permiso()


async def concedidos_por_rol(sesion: AsyncSession, restaurante_id: UUID) -> dict[str, list[str]]:
    """Los permisos concedidos a cada rol del restaurante, en el orden de §5 (para
    `SesionPersonal.permisos`, que la app usa sólo para esconder botones)."""
    filas = await sesion.execute(
        select(PermisoRol.rol, PermisoRol.permiso).where(
            PermisoRol.restaurante_id == restaurante_id, PermisoRol.permitido.is_(True)
        )
    )
    por_rol: dict[str, set[str]] = defaultdict(set)
    for rol, permiso in filas.all():
        por_rol[str(rol.value if hasattr(rol, "value") else rol)].add(permiso)
    return {rol: [p for p in PERMISOS if p in concedidos] for rol, concedidos in por_rol.items()}
