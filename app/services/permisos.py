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
- **Un solo valor se mueve** (AC-36.7, AC-36.8, decisión C10): si el **capitán** puede liberar una
  mesa con consumo sin cobrar. Lo lee `capitan_libera_con_cargos` y lo guarda
  `guardar_capitan_libera_con_cargos`, que no recibe ni el permiso ni el rol: no es un editor de
  permisos y no se generaliza (`tests/integration/test_permisos_personal.py` falla si otra función
  u otro módulo escribe en la tabla).
- **Un permiso que puede cambiar se vuelve a leer después del candado** de lo que la acción
  modifica: `exigir_tras_candado`, que usa `ciclo.liberar`.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from dataclasses import dataclass
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import and_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta, mensaje_por_http
from app.db.models import (
    PERMISOS_POR_ROL,
    PermisoRol,
    PersonalRestaurante,
    RolOperador,
    RolPersonal,
)

if TYPE_CHECKING:
    from app.services.comanda import PersonaActual

log = logging.getLogger("carta.permisos")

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


async def exigir_tras_candado(
    sesion: AsyncSession, restaurante_id: UUID, personal_id: UUID, permiso: str
) -> None:
    """El permiso de una persona, leído otra vez con la mesa ya bloqueada, o el 404 de `exigir`.

    La dependencia de la ruta lo leyó antes del candado: si la petición esperó y mientras tanto el
    dueño apagó el permiso (AC-36.8), o la persona dejó de ser capitán o la dieron de baja, esa
    respuesta ya no vale.

    **Van dos sentencias, en este orden.** La primera sólo toma `FOR SHARE` las filas de ese permiso
    (una por rol), y ahí puede esperar a quien lo está cambiando. La segunda, ya sin esperar, decide
    con el permiso, el rol y el alta **de ahora**. En una sola no vale: al despertar de una espera
    PostgreSQL relee la fila que tomó y no las que cruza con ella, y decidiría con la persona de
    antes de esperar. Quien llama repite además `entrada.autor_activo`, por el aparato.

    Las filas quedan tomadas hasta que la acción confirme: un cambio que llegue después espera
    (`guardar_…` toma la suya `FOR UPDATE`), así que nada se hace con un permiso que el panel ya dio
    por apagado. Varias acciones a la vez no se estorban. Orden de candados: sesión → permiso; quien
    cambia el permiso sólo toma la fila."""
    _validar(permiso)
    del_permiso = (PermisoRol.restaurante_id == restaurante_id, PermisoRol.permiso == permiso)
    await sesion.execute(
        select(PermisoRol.rol)
        .where(*del_permiso)
        .order_by(PermisoRol.rol)
        .with_for_update(read=True)
    )
    permitido = await sesion.scalar(
        select(PermisoRol.permitido)
        .join(
            PersonalRestaurante,
            and_(
                PersonalRestaurante.restaurante_id == PermisoRol.restaurante_id,
                PersonalRestaurante.rol == PermisoRol.rol,
            ),
        )
        .where(
            *del_permiso,
            PersonalRestaurante.id == personal_id,
            PersonalRestaurante.activo.is_(True),
        )
    )
    if permitido is not True:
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


# ---------------------------------------------------------------------------
# El interruptor del dueño (AC-36.8, T-4.46)
# ---------------------------------------------------------------------------

# La única fila que se mueve. Fija aquí: ni la ruta ni quien la llama eligen rol o permiso.
_ROL_DEL_INTERRUPTOR = RolPersonal.capitan
_PERMISO_DEL_INTERRUPTOR = "liberar_con_cargos"


async def capitan_libera_con_cargos(sesion: AsyncSession, restaurante_id: UUID) -> bool:
    """¿El dueño dejó que los capitanes liberen una mesa con consumo sin cobrar? Sin fila, no."""
    permitido = await sesion.scalar(
        select(PermisoRol.permitido).where(
            PermisoRol.restaurante_id == restaurante_id,
            PermisoRol.rol == _ROL_DEL_INTERRUPTOR,
            PermisoRol.permiso == _PERMISO_DEL_INTERRUPTOR,
        )
    )
    return permitido is True


async def guardar_capitan_libera_con_cargos(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, activo: bool
) -> bool:
    """Enciende o apaga el interruptor y confirma; regresa lo que quedó guardado.

    Toma la fila `FOR UPDATE` (y la crea si falta), y ya con ella vuelve a comprobar que quien lo
    pide siga siendo dueño activo del restaurante: si no, el 404 de siempre y nada cambia. De dos
    cambios a la vez queda el último. Guardar lo que ya estaba no escribe ni avisa al piso, y no se
    registra: el registro sólo dice los cambios de verdad, con quién (el id de su usuario, nunca su
    nombre ni su correo), a qué valor y en qué restaurante. El aviso al piso lo manda el disparador
    de la tabla (`tr_aviso_permiso_rol`)."""
    from app.services.operadores import restaurante_del_dueno  # `operadores` importa este módulo

    la_fila = (
        PermisoRol.restaurante_id == restaurante_id,
        PermisoRol.rol == _ROL_DEL_INTERRUPTOR,
        PermisoRol.permiso == _PERMISO_DEL_INTERRUPTOR,
    )
    con_candado = select(PermisoRol.permitido).where(*la_fila).with_for_update()
    try:
        antes = await sesion.scalar(con_candado)
        if antes is None:
            await sesion.execute(
                insert(PermisoRol)
                .values(
                    restaurante_id=restaurante_id,
                    rol=_ROL_DEL_INTERRUPTOR,
                    permiso=_PERMISO_DEL_INTERRUPTOR,
                    permitido=False,
                )
                .on_conflict_do_nothing()
            )
            antes = await sesion.scalar(con_candado)
        if await restaurante_del_dueno(sesion, usuario_id, restaurante_id) is None:
            raise sin_permiso()
        cambia = antes is not activo
        if cambia:
            await sesion.execute(update(PermisoRol).where(*la_fila).values(permitido=activo))
        await sesion.commit()
    except BaseException:
        await sesion.rollback()
        raise
    if cambia:
        log.info(
            "el usuario %s %s que el capitán libere mesas con consumo sin cobrar",
            usuario_id,
            "encendió" if activo else "apagó",
            extra={
                "restaurante_id": str(restaurante_id),
                "codigo": "CAPITAN_LIBERA_ENCENDIDO" if activo else "CAPITAN_LIBERA_APAGADO",
            },
        )
    return activo
