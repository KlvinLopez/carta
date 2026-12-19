"""Rutas del personal sobre una mesa (T-3.11): ciclo, entrada y correcciones (Spec 001 US-12,
US-29, US-31, US-33). La lógica vive en `app.services.{ciclo,entrada,correcciones}`; aquí sólo la
cookie, el permiso y la respuesta.

**Permisos** (T-3.13): cada ruta declara la dependencia de su acción (`contrato.guarda_de`, la
misma que la prueba de permisos recorre): sin el permiso, el 404 de una ruta inexistente antes de
validar la ruta y el cuerpo. `liberar` comprueba `liberar_con_cargos` sólo si el cuerpo lo pide y
pasa **ese mismo** `con_cargos` al servicio.

**La sesión que se ve.** Las acciones llevan en el cuerpo la sesión que la persona está viendo:
si no es de este restaurante, o no es de la mesa de la ruta, 404 (regla dura 6); si ya no es la
viva, 409 `SESION_NO_VIGENTE` (ADR-017 punto 11). Quién actúa sale de la cookie (regla dura 5),
nunca del cuerpo. Toda acción responde el detalle de la mesa al día (`MesaDetalleOp`), sin caché.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion.contrato import ERRORES_OP, guarda_de
from app.api.operacion.limites import RutaOp
from app.db import get_db_session
from app.db.models import SesionGrupal
from app.schemas.comun import errores
from app.schemas.personal_op import (
    EntradaMesa,
    LiberarMesa,
    MesaDetalleOp,
    PasarCuenta,
    SobreSesion,
)
from app.services import ciclo, comanda, correcciones, entrada
from app.services.comanda import PersonaActual

SIN_CACHE = "private, no-store"

router = APIRouter(route_class=RutaOp)

# Una dependencia por acción, como singleton del módulo (B008).
CON_CERRAR_CUENTAS = guarda_de("/mesas/{mesa_id}/cuentas/cerrar")
CON_MESA_LIMPIA = guarda_de("/mesas/{mesa_id}/limpia")
CON_REABRIR = guarda_de("/mesas/{mesa_id}/reabrir")
CON_LIBERAR = guarda_de("/mesas/{mesa_id}/liberar")
CON_TODO_BIEN = guarda_de("/mesas/{mesa_id}/todo-bien")
CON_MANDAR_RONDA = guarda_de("/mesas/{mesa_id}/mandar-ronda")
CON_ENTRADA = guarda_de("/mesas/{mesa_id}/entrada")
CON_CERRAR_CUENTA = guarda_de("/miembros/{miembro_id}/cuenta/cerrar")
CON_REABRIR_CUENTA = guarda_de("/miembros/{miembro_id}/cuenta/reabrir")
CON_VALIDAR_PAGO = guarda_de("/miembros/{miembro_id}/pago/validar")
CON_QUITAR = guarda_de("/miembros/{miembro_id}/quitar")
CON_FLOTANTE = guarda_de("/miembros/{miembro_id}/flotante")
CON_PASAR_CUENTA = guarda_de("/miembros/{miembro_id}/pasar-cuenta")
CON_CANCELAR = guarda_de("/items/{item_id}/cancelar")
CON_APROBAR = guarda_de("/solicitudes/{solicitud_id}/aprobar")
CON_RECHAZAR = guarda_de("/solicitudes/{solicitud_id}/rechazar")

RESPUESTAS = errores(*ERRORES_OP)


def _autor(persona: PersonaActual) -> entrada.AutorPersonal:
    return entrada.AutorPersonal(personal_id=persona.id, aparato_id=persona.aparato_id)


async def _mesa_de_la_sesion(sesion: AsyncSession, restaurante_id: UUID, sesion_id: UUID) -> UUID:
    """La mesa de la sesión que se ve; 404 si la sesión no existe o es de otro restaurante."""
    mesa_id = await sesion.scalar(
        select(SesionGrupal.mesa_id).where(
            SesionGrupal.id == sesion_id, SesionGrupal.restaurante_id == restaurante_id
        )
    )
    if mesa_id is None:
        raise ciclo.sesion_no_encontrada()
    return mesa_id


async def _de_esta_mesa(
    sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID, sesion_id: UUID
) -> None:
    """404 si la sesión no es de la mesa de la ruta (ni de este restaurante)."""
    if await _mesa_de_la_sesion(sesion, restaurante_id, sesion_id) != mesa_id:
        raise ciclo.sesion_no_encontrada()


async def _detalle(
    response: Response, sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID
) -> MesaDetalleOp:
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.detalle_de_mesa(sesion, restaurante_id, mesa_id)


# ---------------------------------------------------------------------------
# Ciclo de la mesa (US-29, US-30, US-12)
# ---------------------------------------------------------------------------


@router.post(
    "/mesas/{mesa_id}/cuentas/cerrar",
    response_model=MesaDetalleOp,
    summary="Cerrar las cuentas de toda la mesa (atajo, AC-29.4)",
    responses=RESPUESTAS,
)
async def cerrar_cuentas_de_la_mesa(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_CERRAR_CUENTAS),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Cierra de una vez la cuenta de cada comensal que sigue pidiendo, descartando lo que no
    confirmó, con quién y cuándo en cada una; la mesa pasa a «cuenta cerrada» (AC-29.4). 409
    `MESA_CON_PENDIENTES` con una cuenta flotante (AC-31.8). Exige `cerrar_cuentas_mesa`."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.cerrar_cuentas_de_la_mesa(sesion, rid, cuerpo.sesion_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/mesas/{mesa_id}/limpia",
    response_model=MesaDetalleOp,
    summary="Mesa limpia: termina la sesión y libera a todos (AC-29.9)",
    responses=RESPUESTAS,
)
async def mesa_limpia(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_MESA_LIMPIA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Sobre una mesa «pagada» sin pendientes: termina la sesión y libera a la vez la mesa y a
    cada comensal (AC-29.9). Si algo falta, 409 `MESA_CON_PENDIENTES` con lo que falta en
    `detalles` (AC-29.10); con la sesión de antes, 409 `SESION_NO_VIGENTE`. Exige
    `mesa_limpia`."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.mesa_limpia(sesion, rid, cuerpo.sesion_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/mesas/{mesa_id}/reabrir",
    response_model=MesaDetalleOp,
    summary="Reabrir la mesa antes de «pagada» (AC-29.11)",
    responses=RESPUESTAS,
)
async def reabrir_mesa(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_REABRIR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Vuelve a «abierta» una mesa en «cuenta cerrada» y levanta el candado; las cuentas se
    reabren una por una. 409 `MESA_PAGADA` con la mesa pagada. Exige `reabrir`."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.reabrir_mesa(sesion, rid, cuerpo.sesion_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/mesas/{mesa_id}/liberar",
    response_model=MesaDetalleOp,
    summary="Liberar la mesa; con cargos, sólo con permiso (AC-29.12)",
    responses=RESPUESTAS,
)
async def liberar(
    mesa_id: UUID,
    cuerpo: LiberarMesa,
    response: Response,
    persona: PersonaActual = Depends(CON_LIBERAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Sin cargos sin pagar la libera cualquiera; con cargos, 409 `CARGOS_SIN_PAGAR` salvo
    `con_cargos`, que exige `liberar_con_cargos` (sin él, 404) y la deja «liberada sin pago
    verificado» (AC-29.12). Con una ronda sin servir y sin `con_cargos`, 409
    `MESA_CON_PENDIENTES`. Con `motivo = no_habia_nadie`, además marca la mesa hasta que el
    dueño la regrese (AC-42.20)."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.liberar(
        sesion,
        rid,
        cuerpo.sesion_id,
        _autor(persona),
        con_cargos=cuerpo.con_cargos,
        no_habia_nadie=cuerpo.motivo == "no_habia_nadie",
    )
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/mesas/{mesa_id}/todo-bien",
    response_model=MesaDetalleOp,
    summary="«Todo bien con la mesa»: cuenta como acción (AC-30.7)",
    responses=RESPUESTAS,
)
async def todo_bien(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_TODO_BIEN),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """El personal revisó la mesa: cuenta como una acción y el estatus vuelve a verde
    (AC-30.7). Todo el personal."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await entrada.todo_bien(sesion, rid, cuerpo.sesion_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/mesas/{mesa_id}/mandar-ronda",
    response_model=MesaDetalleOp,
    summary="Mandar la ronda sin esperar a quien sigue armando (AC-12.6)",
    responses=RESPUESTAS,
)
async def mandar_ronda(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_MANDAR_RONDA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Crea la comanda con las órdenes confirmadas con platillos; las que se arman se quedan
    para la ronda siguiente. 409 `SIN_ORDENES_CONFIRMADAS` sin ninguna (nunca una comanda
    vacía). Todo el personal (no está en la tabla de la Spec 001 §5)."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.mandar_ronda(sesion, rid, cuerpo.sesion_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


# ---------------------------------------------------------------------------
# Entrada de la mesa (US-33)
# ---------------------------------------------------------------------------


@router.post(
    "/mesas/{mesa_id}/entrada",
    response_model=MesaDetalleOp,
    summary="Cerrar o abrir la entrada de la mesa (AC-33.1, AC-33.5)",
    responses=RESPUESTAS,
)
async def cambiar_entrada(
    mesa_id: UUID,
    cuerpo: EntradaMesa,
    response: Response,
    persona: PersonaActual = Depends(CON_ENTRADA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Con la entrada cerrada, quien no es miembro deja una solicitud; los miembros siguen
    entrando y pidiendo (AC-33.1). Abrirla vuelve a admitir directo (AC-33.5). Exige
    `cambiar_entrada` (en la v1, capitán y dueño)."""
    rid = persona.restaurante_id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await entrada.cambiar_entrada(sesion, rid, cuerpo.sesion_id, cuerpo.cerrada, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/solicitudes/{solicitud_id}/aprobar",
    response_model=MesaDetalleOp,
    summary="Aprobar una solicitud de entrada (AC-33.3)",
    responses=RESPUESTAS,
)
async def aprobar(
    solicitud_id: UUID,
    response: Response,
    persona: PersonaActual = Depends(CON_APROBAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """La persona pasa a ser miembro de la mesa con su alias (AC-33.3); su teléfono entra solo.
    409 `MESA_CERRANDO_CUENTA` o `SESION_LLENA` (la solicitud sigue pendiente), 409
    `SOLICITUD_VENCIDA` o `SOLICITUD_RESUELTA`. Exige `resolver_solicitud`."""
    rid = persona.restaurante_id
    solicitud = await entrada.aprobar(sesion, rid, solicitud_id, _autor(persona))
    return await _detalle(response, sesion, rid, solicitud.mesa_id)


@router.post(
    "/solicitudes/{solicitud_id}/rechazar",
    response_model=MesaDetalleOp,
    summary="Rechazar una solicitud de entrada (AC-33.3)",
    responses=RESPUESTAS,
)
async def rechazar(
    solicitud_id: UUID,
    response: Response,
    persona: PersonaActual = Depends(CON_RECHAZAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """La persona ve un mensaje neutro en su espera (AC-33.3). Exige `resolver_solicitud`."""
    rid = persona.restaurante_id
    solicitud = await entrada.rechazar(sesion, rid, solicitud_id, _autor(persona))
    return await _detalle(response, sesion, rid, solicitud.mesa_id)


# ---------------------------------------------------------------------------
# Cuenta de un comensal y correcciones (US-29, US-31)
# ---------------------------------------------------------------------------


@router.post(
    "/miembros/{miembro_id}/cuenta/cerrar",
    response_model=MesaDetalleOp,
    summary="Cerrar la cuenta de un comensal por él (AC-31.3)",
    responses=RESPUESTAS,
)
async def cerrar_cuenta(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_CERRAR_CUENTA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Queda quién y cuándo, y el comensal lo ve al volver (AC-31.3); lo que no confirmó se
    descarta. Exige `cerrar_cuenta_comensal`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await ciclo.cerrar_cuenta_de_comensal(
        sesion, rid, cuerpo.sesion_id, miembro_id, _autor(persona)
    )
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/miembros/{miembro_id}/cuenta/reabrir",
    response_model=MesaDetalleOp,
    summary="Reabrir la cuenta de un comensal (AC-29.11)",
    responses=RESPUESTAS,
)
async def reabrir_cuenta(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_REABRIR_CUENTA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Vuelve a pedir; si la mesa estaba en «cuenta cerrada», vuelve a «abierta». 409
    `PAGO_YA_VALIDADO` o `MESA_PAGADA`. Exige `reabrir`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await ciclo.reabrir_cuenta(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/miembros/{miembro_id}/pago/validar",
    response_model=MesaDetalleOp,
    summary="Validar el pago; la propina se anota a quien valida (AC-29.8, AC-37.7)",
    responses=RESPUESTAS,
)
async def validar_pago(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_VALIDAR_PAGO),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """La cuenta queda «pagada» con hora y quién validó; con la última, la mesa pasa a
    «pagada» (AC-29.8). 409 `CUENTA_ABIERTA` o `PAGO_YA_VALIDADO`. Exige `validar_pago`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await ciclo.validar_pago(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/miembros/{miembro_id}/quitar",
    response_model=MesaDetalleOp,
    summary="Quitar a un comensal sin cargos (AC-31.1)",
    responses=RESPUESTAS,
)
async def quitar(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_QUITAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Pierde el acceso (su línea recibe `fin`), se descarta lo que no llegó a la cocina y queda
    su registro (AC-31.1). 409 `CARGOS_POR_CANCELAR` o `CARGOS_VALIDADOS` con las opciones en
    `detalles` (AC-31.2). Exige `quitar_comensal`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.quitar(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/miembros/{miembro_id}/flotante",
    response_model=MesaDetalleOp,
    summary="«Perdió su lugar»: su cuenta queda flotante (AC-31.8)",
    responses=RESPUESTAS,
)
async def flotante(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_FLOTANTE),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Su cuenta sigue contando y la mesa no se cierra hasta pasarla (AC-31.8). 409
    `SIN_CARGOS` si no tiene platillos en la cocina. Exige `quitar_comensal`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.perdio_su_lugar(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/miembros/{miembro_id}/pasar-cuenta",
    response_model=MesaDetalleOp,
    summary="Pasar la cuenta a otro comensal (AC-31.7)",
    responses=RESPUESTAS,
)
async def pasar_cuenta(
    miembro_id: UUID,
    cuerpo: PasarCuenta,
    response: Response,
    persona: PersonaActual = Depends(CON_PASAR_CUENTA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Mueve todos sus cargos al destino sin pedirle aceptación, retira al origen y deja el
    movimiento con quién y cuándo (AC-31.7). 409 `DESTINO_NO_DISPONIBLE`; 422
    `MISMO_COMENSAL`; 422 `TOTAL_FUERA_DE_RANGO` si la cuenta del destino pasaría del tope. Exige `pasar_cuenta`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.pasar_cuenta(
        sesion, rid, cuerpo.sesion_id, miembro_id, cuerpo.destino_miembro_id, _autor(persona)
    )
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    "/items/{item_id}/cancelar",
    response_model=MesaDetalleOp,
    summary="Cancelar un ítem que la cocina no empezó (AC-31.5)",
    responses=RESPUESTAS,
)
async def cancelar_item(
    item_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    persona: PersonaActual = Depends(CON_CANCELAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Queda «cancelado por el personal» con quién y cuándo, no desaparece (AC-31.5). 409
    `PAGO_YA_VALIDADO` o `CUENTA_CERRADA` si quien responde por él ya pagó o cerró su cuenta
    (se reabre antes); 409 `COCINA_YA_EMPEZO` con la comanda atendida o servida; 409 `ITEM_SIN_COMANDA` si no ha
    salido a la cocina. Exige `cancelar_item`."""
    rid = persona.restaurante_id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.cancelar_item(sesion, rid, cuerpo.sesion_id, item_id, _autor(persona))
    return await _detalle(response, sesion, rid, mesa_id)
