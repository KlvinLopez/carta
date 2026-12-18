"""Las acciones del personal de la Fase 3 (contrato de T-3.0; ver `app/api/contrato.py`).

En `/op` ya son todas reales: las de T-3.4 en `piso.py` y las de T-3.11 en `mesa.py`. Aquí queda
la **definición** de cada acción (`ACCIONES_PISO`, `ACCIONES_MESA`), que el panel del dueño monta
todavía como contrato bajo `/admin/restaurantes/{rid}/pedidos` (T-3.7): mismas acciones y
cuerpos, otra autenticación; y el permiso de cada una (`PERMISO_DE_ACCION`, T-3.13) con su
dependencia (`guarda_de`), que `mesa.py` usa: sin el permiso, el mismo 404 **antes** de validar
la ruta y el cuerpo.
"""

from collections.abc import Callable
from typing import Any

from app.api.contrato import RutaDeContrato
from app.api.operacion.dependencias import (
    liberar_permitido,
    permiso_requerido,
    personal_actual,
)
from app.schemas.llave import DarEntrada, LlaveDada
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
        "/mesas/{mesa_id}/mandar-ronda",
        "T-3.11",
        "Mandar la ronda sin esperar a quien sigue armando (AC-12.6)",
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

# La llave de la mesa (contrato de T-4.22 para T-4.23, Spec 004): «Dar entrada» en `/op` y su
# gemela bajo los pedidos del dueño. Responde el 404 de una ruta inexistente después de la
# autenticación de su audiencia hasta que T-4.23 la implemente (y borre de aquí su declaración).
CONTRATO_DAR_ENTRADA = RutaDeContrato(
    "post",
    "/mesas/{mesa_id}/dar-entrada",
    "T-4.23",
    "«Dar entrada»: la llave de la mesa, 3 min, para sus lugares (AC-42.4, AC-42.10, AC-42.18). "
    "Cerrar primero (AC-42.18) lo decide el teléfono con lo que ya trae el piso: con la mesa "
    "`pagada` ofrece «Mesa limpia»; con `ultima_accion_en` más vieja que "
    "`ajustes_estatus.cerrar_primero_min`, «Liberar»; dar la entrada a esa misma sesión queda "
    "como secundaria. Con la cuenta de la mesa cerrada o pagada el servidor responde 409 "
    "`CERRAR_PRIMERO` (`detalles.estado`) y no da llave",
    cuerpo=DarEntrada,
    respuesta=LlaveDada,
    estado=201,
    errores=ERRORES_OP,
)
CONTRATO_OP = [CONTRATO_DAR_ENTRADA]

# Spec 001 §5: el permiso de cada acción. `None` = lo hace todo el personal («todo bien» no
# está en la tabla); `liberar` depende del cuerpo (`liberar_permitido`). «Perdió su lugar» es
# la salida de quitar a un comensal con cargos validados (AC-31.8): `quitar_comensal`.
PERMISO_DE_ACCION: dict[str, str | None] = {
    "/mesas/{mesa_id}/cuentas/cerrar": "cerrar_cuentas_mesa",
    "/mesas/{mesa_id}/limpia": "mesa_limpia",
    "/mesas/{mesa_id}/reabrir": "reabrir",
    "/mesas/{mesa_id}/liberar": None,
    "/mesas/{mesa_id}/todo-bien": None,
    "/mesas/{mesa_id}/mandar-ronda": None,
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


def guarda_de(ruta: str) -> Callable[..., Any]:
    """La dependencia de permiso de cada acción (T-3.13): `liberar_permitido` para liberar,
    `personal_actual` para lo que hace todo el personal y si no `permiso_requerido` (singleton
    por permiso: la ruta real de T-3.11 y la prueba de permisos usan la misma)."""
    if ruta == "/mesas/{mesa_id}/liberar":
        return liberar_permitido
    permiso = PERMISO_DE_ACCION[ruta]
    if permiso is None:
        return personal_actual
    if permiso not in _GUARDAS:
        _GUARDAS[permiso] = permiso_requerido(permiso)
    return _GUARDAS[permiso]


_GUARDAS: dict[str, Callable[..., Any]] = {}
