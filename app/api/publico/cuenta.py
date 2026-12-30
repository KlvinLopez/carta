"""Mi cuenta del comensal (T-3.8; Spec 001 US-29, US-37): desglose, cerrar, propina y «ya pagué».

Las mismas rutas, métodos y esquemas que declaró T-3.0 (`contrato.py`, de donde salieron). La lógica
vive en `app.services.ciclo` (candados en su docstring); aquí sólo cookie, cabeceras y la forma de la
respuesta. Ninguna respuesta se guarda en el navegador ni en el borde (`Cache-Control: private,
no-store`); `GET /cuenta` lleva `ETag` y responde 304 si no cambió.

La propina es un **dato declarado** en centavos (AC-37.9): ningún cuerpo lleva precio, monto
cobrado ni descuento (AC-37.11). Las acciones del personal sobre la cuenta (validar el pago,
reabrir, cerrar por el comensal) son de T-3.11 en `/op`.

«Yo pago la de Ana» (`POST /miembros/{miembro_id}/tomar-cuenta`, T-4.52) es de
`app.services.correcciones`, que comparte con el personal la función que mueve una cuenta.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico.tope import RutaComensal
from app.core.seguridad import Invitado, invitado_actual, invitado_de_la_mesa
from app.db import get_db_session
from app.schemas.ciclo import CerrarMiCuenta, CuentaComensal, PropinaDeclarada, TomarCuenta
from app.schemas.comun import errores
from app.services import ciclo as servicio
from app.services import correcciones
from app.services import sesion as servicio_sesion

SIN_CACHE = "private, no-store"

router = APIRouter(route_class=RutaComensal)


def _cuenta(cuenta: CuentaComensal, response: Response) -> CuentaComensal:
    response.headers["Cache-Control"] = SIN_CACHE
    return cuenta


@router.get(
    "/cuenta",
    response_model=CuentaComensal,
    summary="Mi cuenta: partidas, consumo, propina declarada y total (AC-29.6)",
    responses={
        304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."},
        **errores(401, 403, 410, 422),
    },
)
async def mi_cuenta(
    request: Request,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Lo que el comensal debe: un **total estimado**, no un comprobante. Los miembros la siguen
    viendo con la mesa en «cuenta cerrada» o «pagada» (AC-29.5). 410 `SESION_CERRADA` con la mesa
    limpia o liberada (AC-28.2); 403 `FUERA_DE_LA_MESA` si el personal lo quitó."""
    resultado = await servicio.mi_cuenta(sesion, invitado)
    cabeceras = {"ETag": resultado.etag, "Cache-Control": SIN_CACHE}
    if servicio_sesion.coincide_etag(request.headers.get("if-none-match"), resultado.etag):
        return Response(status_code=304, headers=cabeceras)
    return Response(
        content=resultado.cuenta.model_dump_json(),
        media_type="application/json",
        headers=cabeceras,
    )


@router.post(
    "/cuenta/cerrar",
    response_model=CuentaComensal,
    summary="Cierro mi cuenta con mi propina declarada (AC-29.3, AC-37.5)",
    responses=errores(401, 403, 409, 410, 422),
)
async def cerrar_mi_cuenta(
    cuerpo: CerrarMiCuenta,
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> CuentaComensal:
    """Ya no agrego ni confirmo nada. Con platillos sin confirmar, 409 `PENDIENTES_SIN_CONFIRMAR`
    salvo que `pendientes` diga `confirmar` o `descartar`. Cerrarla otra vez devuelve la cuenta
    tal cual. Con la última cuenta de la mesa, la mesa pasa a «cuenta cerrada» (AC-29.4). 422
    `TOTAL_FUERA_DE_RANGO` si el consumo más la propina pasa del tope.

    409 `CUENTA_EN_LA_MESA` mientras la cuenta de alguien que ya no está siga en la mesa
    (AC-31.13): `detalles.cuentas` trae de cada una `miembro_id`, `alias` y `total_centavos`. Se
    responde antes que `PENDIENTES_SIN_CONFIRMAR` y no a quien ya había cerrado la suya."""
    cuenta = await servicio.cerrar_mi_cuenta(
        sesion,
        invitado,
        propina_centavos=cuerpo.propina_centavos,
        pendientes=cuerpo.pendientes,
    )
    return _cuenta(cuenta, response)


@router.put(
    "/cuenta/propina",
    response_model=CuentaComensal,
    summary="Cambio mi propina declarada hasta que el personal valide el pago (AC-37.8)",
    responses=errores(401, 403, 409, 410, 422),
)
async def cambiar_mi_propina(
    cuerpo: PropinaDeclarada,
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> CuentaComensal:
    """Con la cuenta cerrada y sin pago validado. 409 `CUENTA_ABIERTA` (se declara al cerrar) o
    `PAGO_YA_VALIDADO`; 422 si la propina es negativa o el total pasa del tope."""
    cuenta = await servicio.cambiar_mi_propina(sesion, invitado, cuerpo.propina_centavos)
    return _cuenta(cuenta, response)


@router.post(
    "/cuenta/ya-pague",
    response_model=CuentaComensal,
    summary="«Ya pagué»: un aviso al personal, no un pago (AC-29.7)",
    responses=errores(401, 403, 409, 410),
)
async def ya_pague(
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> CuentaComensal:
    """La cuenta sigue «por pagar» hasta que el personal valide el pago. 409 `CUENTA_ABIERTA` si
    la cuenta no está cerrada. Repetirlo no cambia nada."""
    cuenta = await servicio.avisar_pago(sesion, invitado)
    return _cuenta(cuenta, response)


@router.post(
    "/miembros/{miembro_id}/tomar-cuenta",
    response_model=CuentaComensal,
    summary="«Yo pago la de Ana»: me quedo con la cuenta que quedó en la mesa (AC-31.14)",
    responses=errores(401, 403, 404, 409, 410, 422),
)
async def tomar_cuenta(
    miembro_id: UUID,
    cuerpo: TomarCuenta,
    response: Response,
    invitado: Invitado = Depends(invitado_de_la_mesa),
    sesion: AsyncSession = Depends(get_db_session),
) -> CuentaComensal:
    """`miembro_id` y el total salen de `cuentas_en_la_mesa` de `GET /p/sesion`. Pasan todos sus
    cargos a mi cuenta, que es lo que se responde; si la mía ya estaba cerrada, sigue cerrada con
    el total nuevo y mi propina, que puedo cambiar (AC-31.16). Repetir la petición contesta mi
    cuenta sin mover nada otra vez.

    409 `TOTAL_CAMBIADO` si ya no suma lo que vi (`detalles.total_centavos`: lo que suma ahora);
    409 `CUENTA_YA_TOMADA` si la paga otra persona (`detalles.la_paga`: `miembro_id` y `alias`);
    409 `PAGO_YA_VALIDADO` si mi pago ya se validó; 404 `MIEMBRO_NO_ENCONTRADO` si no es una cuenta
    que quedó en esta mesa, sin decir por qué; 422 `TOTAL_FUERA_DE_RANGO` si la mía pasaría del
    tope; 403 `FUERA_DE_LA_MESA` si ya no estoy en la mesa. Ninguno mueve nada."""
    cuenta = await correcciones.tomar_cuenta(
        sesion, invitado, miembro_id, total_visto_centavos=cuerpo.total_visto_centavos
    )
    return _cuenta(cuenta, response)
