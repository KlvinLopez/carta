"""Rutas de contrato del personal de la Fase 3 (T-3.0; ver `app/api/contrato.py`).

Las de T-3.4 ya son reales (`piso.py`). Las que quedan responden el 404 de una ruta que no
existe **después** de la cookie del personal (`personal_actual`: 401 sin ella), con el límite
de tasa y el tope de cuerpo de `/op` (`limites.RutaOp`). `ACCIONES_MESA` es la misma lista que
el panel del dueño monta bajo `/admin/restaurantes/{rid}/pedidos` (T-3.7): mismas acciones y
cuerpos, otra autenticación.

Cada acción ya pasa por el punto único de permisos (T-3.13, `PERMISO_DE_ACCION`): sin el
permiso, el mismo 404 **antes** de validar la ruta y el cuerpo. T-3.11 conserva la dependencia
al ponerlas reales.
"""

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter

from app.api.contrato import RutaDeContrato, registrar
from app.api.operacion.dependencias import (
    liberar_permitido,
    permiso_requerido,
    personal_actual,
)
from app.api.operacion.limites import RutaOp
from app.schemas.personal_op import (
    ComandaOp,
    EntradaMesa,
    LiberarMesa,
    LlamadaOp,
    MesaDetalleOp,
    PasarCuenta,
    SobreSesion,
)

ERRORES_OP = (401, 403, 404, 409, 413, 422, 429)


def _accion(
    ruta: str, tarea: str, resumen: str, cuerpo: type | None = SobreSesion
) -> RutaDeContrato:
    return RutaDeContrato(
        "post", ruta, tarea, resumen, cuerpo=cuerpo, respuesta=MesaDetalleOp, errores=ERRORES_OP
    )


# Comandas y llamadas: en `/op` son reales (T-3.4, `piso.py`); el panel del dueño las monta
# todavía como contrato bajo `/admin/restaurantes/{rid}/pedidos` (T-3.7).
ACCIONES_PISO = [
    RutaDeContrato(
        "post",
        "/comandas/{comanda_id}/atender",
        "T-3.4",
        "Atender una comanda",
        respuesta=ComandaOp,
        errores=ERRORES_OP,
    ),
    RutaDeContrato(
        "post",
        "/comandas/{comanda_id}/servir",
        "T-3.4",
        "Marcar una comanda servida",
        respuesta=ComandaOp,
        errores=ERRORES_OP,
    ),
    RutaDeContrato(
        "post",
        "/llamadas/{llamada_id}/atender",
        "T-3.4",
        "Atender una llamada",
        respuesta=LlamadaOp,
        errores=ERRORES_OP,
    ),
]

# Ciclo, entrada y correcciones (T-3.11 sobre los servicios de T-3.8, T-3.10 y T-3.12). Todas
# llevan la sesión que se está viendo y responden el detalle de la mesa al día.
ACCIONES_MESA = [
    _accion(
        "/mesas/{mesa_id}/cuentas/cerrar",
        "T-3.11",
        "Cerrar las cuentas de toda la mesa (atajo, AC-29.4)",
    ),
    _accion(
        "/mesas/{mesa_id}/limpia",
        "T-3.11",
        "Mesa limpia: termina la sesión y libera a todos (AC-29.9)",
    ),
    _accion("/mesas/{mesa_id}/reabrir", "T-3.11", "Reabrir la mesa antes de «pagada» (AC-29.11)"),
    _accion(
        "/mesas/{mesa_id}/liberar",
        "T-3.11",
        "Liberar la mesa; con cargos, sólo con permiso (AC-29.12)",
        LiberarMesa,
    ),
    _accion(
        "/mesas/{mesa_id}/todo-bien",
        "T-3.11",
        "«Todo bien con la mesa»: cuenta como acción (AC-30.7)",
    ),
    _accion(
        "/mesas/{mesa_id}/entrada",
        "T-3.11",
        "Cerrar o abrir la entrada de la mesa (AC-33.1, AC-33.5)",
        EntradaMesa,
    ),
    _accion(
        "/miembros/{miembro_id}/cuenta/cerrar",
        "T-3.11",
        "Cerrar la cuenta de un comensal por él (AC-31.3)",
    ),
    _accion(
        "/miembros/{miembro_id}/cuenta/reabrir",
        "T-3.11",
        "Reabrir la cuenta de un comensal (AC-29.11)",
    ),
    _accion(
        "/miembros/{miembro_id}/pago/validar",
        "T-3.11",
        "Validar el pago; la propina se anota a quien valida (AC-29.8, AC-37.7)",
    ),
    _accion("/miembros/{miembro_id}/quitar", "T-3.11", "Quitar a un comensal sin cargos (AC-31.1)"),
    _accion(
        "/miembros/{miembro_id}/flotante",
        "T-3.11",
        "«Perdió su lugar»: su cuenta queda flotante (AC-31.8)",
    ),
    _accion(
        "/miembros/{miembro_id}/pasar-cuenta",
        "T-3.11",
        "Pasar la cuenta a otro comensal (AC-31.7)",
        PasarCuenta,
    ),
    _accion(
        "/items/{item_id}/cancelar", "T-3.11", "Cancelar un ítem que la cocina no empezó (AC-31.5)"
    ),
    _accion(
        "/solicitudes/{solicitud_id}/aprobar",
        "T-3.11",
        "Aprobar una solicitud de entrada (AC-33.3)",
        None,
    ),
    _accion(
        "/solicitudes/{solicitud_id}/rechazar",
        "T-3.11",
        "Rechazar una solicitud de entrada (AC-33.3)",
        None,
    ),
]

RUTAS_PERSONAL = [*ACCIONES_MESA]

# Spec 001 §5: el permiso de cada acción. `None` = lo hace todo el personal («todo bien» no
# está en la tabla); `liberar` depende del cuerpo (`liberar_permitido`). «Perdió su lugar» es
# la salida de quitar a un comensal con cargos validados (AC-31.8): `quitar_comensal`.
PERMISO_DE_ACCION: dict[str, str | None] = {
    "/mesas/{mesa_id}/cuentas/cerrar": "cerrar_cuentas_mesa",
    "/mesas/{mesa_id}/limpia": "mesa_limpia",
    "/mesas/{mesa_id}/reabrir": "reabrir",
    "/mesas/{mesa_id}/liberar": None,
    "/mesas/{mesa_id}/todo-bien": None,
    "/mesas/{mesa_id}/entrada": "cambiar_entrada",
    "/miembros/{miembro_id}/cuenta/cerrar": "cerrar_cuenta_comensal",
    "/miembros/{miembro_id}/cuenta/reabrir": "reabrir",
    "/miembros/{miembro_id}/pago/validar": "validar_pago",
    "/miembros/{miembro_id}/quitar": "quitar_comensal",
    "/miembros/{miembro_id}/flotante": "quitar_comensal",
    "/miembros/{miembro_id}/pasar-cuenta": "pasar_cuenta",
    "/items/{item_id}/cancelar": "cancelar_item",
    "/solicitudes/{solicitud_id}/aprobar": "resolver_solicitud",
    "/solicitudes/{solicitud_id}/rechazar": "resolver_solicitud",
}
assert set(PERMISO_DE_ACCION) == {r.ruta for r in RUTAS_PERSONAL}

# Todos sus cuerpos miden menos de 1 KB: el tope corta por `Content-Length` sin leer (413) y el
# *chunked* al pasarlo (ronda de revisión de T-3.0, B4). Mismo tope que el comensal.
router = APIRouter(route_class=RutaOp)
for _definicion in RUTAS_PERSONAL:
    _guarda: Callable[..., Any]
    _permiso = PERMISO_DE_ACCION[_definicion.ruta]
    if _definicion.ruta == "/mesas/{mesa_id}/liberar":
        _guarda = liberar_permitido
    elif _permiso is None:
        _guarda = personal_actual
    else:
        _guarda = permiso_requerido(_permiso)
    registrar(router, [_definicion], dependencias=[_guarda])
