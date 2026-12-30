"""Mi orden del comensal (T-3.2, US-10, US-11, US-12): ítems, confirmar y deshacer.

Las mismas rutas, métodos y esquemas que declaró T-3.0 (`contrato.py`, de donde salieron). La
lógica vive en `app.services.orden` (protocolo de candados en su docstring); aquí sólo cookie,
cabeceras y la forma de la respuesta. Ninguna respuesta se guarda en el navegador ni en el borde
(`Cache-Control: private, no-store`).

`POST /orden/confirmar` y `POST /orden/no-voy-a-pedir` (T-3.23) aceptan `Idempotency-Key` (04_API_Spec §1.3): una repetición con la misma
clave devuelve la respuesta original con `Idempotent-Replay: true` (`app.core.idempotencia`). Una
clave de más de 200 caracteres es 422 (la declara el contrato); a la base sólo llega su SHA-256.
`POST /orden/items` también la acepta (T-4.140), y su repetición devuelve la orden como está ahora.

Toda escritura del comensal depende de `invitado_de_la_mesa` (T-4.146, AC-34.7): si el teléfono dice qué
sesión tenía a la vista (`X-Carta-Sesion`) y no es la de su pase, 409 `SESION_NO_VIGENTE` antes de buscar
la clave.
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contrato import MAX_IDEMPOTENCY_KEY
from app.api.publico.tope import RutaComensal
from app.core import idempotencia
from app.core.seguridad import Invitado, invitado_de_la_mesa
from app.db import get_db_session
from app.schemas.comun import errores
from app.schemas.orden import ItemCambios, ItemCrear, MiOrden
from app.services import orden as servicio
from app.services.orden import OrdenDeMiembro

SIN_CACHE = "private, no-store"

router = APIRouter(route_class=RutaComensal)

# 503 `SERVICIO_OCUPADO`: el plazo del candado de la mesa (T-4.4).
ERRORES_ITEMS = errores(401, 403, 404, 409, 410)
ERRORES_CONFIRMAR = errores(401, 403, 409, 410)

ClaveIdempotencia = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        max_length=MAX_IDEMPOTENCY_KEY,
        description=(
            "Una clave por intento, por comensal. Mientras sea una de sus tres últimas y tenga "
            "menos de 24 h, repetirla devuelve la respuesta guardada (con "
            "`Idempotent-Replay: true`) aunque la orden haya cambiado después, por ejemplo "
            "tras deshacer, y no cambia nada; pasado eso se trata como una petición nueva. Usa "
            "una clave nueva tras deshacer o editar."
        ),
    ),
]

ClaveDeAgregar = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        max_length=MAX_IDEMPOTENCY_KEY,
        description=(
            "Una clave por toque en «Agregar», por comensal. Mientras sea una de sus tres últimas y "
            "tenga menos de 24 h, repetirla no agrega nada, aunque el cuerpo sea otro: devuelve mi "
            "orden como está ahora, con `Idempotent-Replay: true`. Si lo que agregó ya se descartó "
            "(se cerró la cuenta o se liberó la mesa) o ya no estoy en la mesa, es una petición "
            "nueva. Un rechazo no se guarda. Sin ella, cada petición agrega."
        ),
    ),
]


def _mi_orden(orden: OrdenDeMiembro, response: Response) -> MiOrden:
    """La orden que tocó la escritura, leída en su misma transacción (revisión B1)."""
    response.headers["Cache-Control"] = SIN_CACHE
    return MiOrden.model_validate(orden, from_attributes=True)


@router.post(
    "/orden/items",
    response_model=MiOrden,
    status_code=201,
    summary="Agrega un platillo a mi orden (`Idempotency-Key`); el precio lo pone el servidor",
    responses={
        201: {
            "description": (
                "Mi orden con el platillo. Con una `Idempotency-Key` que ya agregó, mi orden como "
                "está ahora, sin agregar otro, y la cabecera `Idempotent-Replay: true`."
            )
        },
        **ERRORES_ITEMS,
    },
)
async def agregar_item(
    cuerpo: ItemCrear,
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
    idempotency_key: ClaveDeAgregar = None,
) -> MiOrden:
    """Agrega un platillo (cantidad 1–99, nota ≤ 140) a la orden que el comensal arma; la crea
    si no tiene, también tras una comanda (ronda nueva, AC-29.2). El precio se lee de la base
    (regla dura 4). Responde la orden con el subtotal recalculado (AC-10.2). 422
    `TOTAL_FUERA_DE_RANGO` si con esto la cuenta del comensal pasaría de 2 000 000 000 centavos
    (el tope de `CuentaComensal`, T-3.8)."""
    agregado = await servicio.agregar_y_leer(
        sesion,
        invitado,
        cuerpo.platillo_id,
        cuerpo.cantidad,
        cuerpo.notas,
        clave=idempotency_key or None,
    )
    if agregado.repetida:
        response.headers[idempotencia.CABECERA_REPETICION] = "true"
    return _mi_orden(agregado.orden, response)


@router.patch(
    "/orden/items/{item_id}",
    response_model=MiOrden,
    summary="Cambia cantidad o nota de un ítem de mi orden",
    responses=ERRORES_ITEMS,
)
async def cambiar_item(
    item_id: UUID,
    cuerpo: ItemCambios,
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> MiOrden:
    """Cambia la cantidad o la nota (`"notas": null` la borra; sin la llave, no cambia). Subir
    la cantidad por encima del tope de la cuenta es 422 `TOTAL_FUERA_DE_RANGO` (T-3.8)."""
    if "notas" in cuerpo.model_fields_set:
        orden = await servicio.modificar_y_leer(
            sesion, invitado, item_id, cantidad=cuerpo.cantidad, notas=cuerpo.notas
        )
    else:
        orden = await servicio.modificar_y_leer(sesion, invitado, item_id, cantidad=cuerpo.cantidad)
    return _mi_orden(orden, response)


@router.delete(
    "/orden/items/{item_id}",
    response_model=MiOrden,
    summary="Quita un ítem de mi orden",
    responses=ERRORES_ITEMS,
)
async def quitar_item(
    item_id: UUID,
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> MiOrden:
    """Quita el ítem de la orden que se arma; un ítem cancelado por el personal no se quita."""
    return _mi_orden(await servicio.quitar_y_leer(sesion, invitado, item_id), response)


@router.post(
    "/orden/confirmar",
    response_model=MiOrden,
    summary="Confirma mi orden (`Idempotency-Key`); si todos están listos sale la comanda",
    responses={
        200: {
            "description": (
                "La orden confirmada (o `enviada`, si con ella salió la comanda) con "
                "`cambios_de_precio`. Una repetición con la misma `Idempotency-Key` trae la "
                "cabecera `Idempotent-Replay: true` y el cuerpo original."
            )
        },
        **ERRORES_CONFIRMAR,
    },
)
async def confirmar(
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
    idempotency_key: ClaveIdempotencia = None,
) -> Response:
    """Confirma la orden: precios vigentes congelados (AC-10.4, AC-11.1), miembro `listo`; si con
    eso todos los que piden en la ronda están listos, crea la comanda de la mesa y la sesión
    pasa a `lista_para_enviar` (AC-12.1, AC-29.2). 409 `ORDEN_VACIA` (AC-11.2),
    `SESION_YA_ENVIADA` (la orden ya salió en una comanda: reintento tras perder la respuesta)
    o `PLATILLO_NO_DISPONIBLE` (`detalles.item_ids`); 403 `FUERA_DE_LA_MESA`; 409
    `CUENTA_CERRADA`; 410 `SESION_CERRADA`; 422 `TOTAL_FUERA_DE_RANGO` si con los precios
    vigentes la cuenta pasa del tope (T-3.8)."""
    resultado = await servicio.confirmar(sesion, invitado, clave=idempotency_key or None)
    return _confirmacion(resultado)


def _confirmacion(resultado: servicio.Confirmacion) -> Response:
    cabeceras = {"Cache-Control": SIN_CACHE}
    if resultado.repetida:
        cabeceras[idempotencia.CABECERA_REPETICION] = "true"
    return JSONResponse(resultado.cuerpo, headers=cabeceras)


@router.post(
    "/orden/no-voy-a-pedir",
    response_model=MiOrden,
    summary="«No voy a pedir» en la primera ronda (`Idempotency-Key`): cuento como listo",
    responses={
        200: {
            "description": (
                "Mi orden confirmada y vacía (`estado = confirmada`, sin ítems): cuento como "
                "listo. `enviada` si con esto salió la comanda de los demás (mi orden no entra "
                "en ella). Una repetición con la misma `Idempotency-Key` trae la cabecera "
                "`Idempotent-Replay: true` y el cuerpo original."
            )
        },
        **ERRORES_CONFIRMAR,
    },
)
async def no_voy_a_pedir(
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
    idempotency_key: ClaveIdempotencia = None,
) -> Response:
    """Sólo mientras la mesa no haya enviado ninguna comanda y mi orden no tenga ítems
    (AC-11.5): cuento como listo en «N de M listos» y para la ronda 1; `POST /orden/deshacer`
    lo revierte (AC-11.3). Si con esto todos están listos sale la comanda con las órdenes que
    tienen ítems; si nadie pidió nada, no hay comanda. 409 `RONDA_YA_ENVIADA` (la mesa ya mandó
    una comanda), `ORDEN_CON_PLATILLOS` (mi orden tiene ítems: se quitan o se confirma) o
    `CUENTA_CERRADA`; 403 `FUERA_DE_LA_MESA`; 410 `SESION_CERRADA`."""
    resultado = await servicio.no_voy_a_pedir(sesion, invitado, clave=idempotency_key or None)
    return _confirmacion(resultado)


@router.post(
    "/orden/deshacer",
    response_model=MiOrden,
    summary="Deshace mi confirmación mientras no haya comanda",
    responses=ERRORES_CONFIRMAR,
)
async def deshacer(
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> MiOrden:
    """La orden vuelve a armarse mientras no salió en una comanda (AC-11.3); si ya salió, 409
    `SESION_YA_ENVIADA` (para algo más, se pide otra ronda)."""
    return _mi_orden(await servicio.deshacer(sesion, invitado), response)
