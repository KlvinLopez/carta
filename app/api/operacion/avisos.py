"""Los avisos de comandas sin atender en los aparatos del personal (T-4.70, US-45, ADR-025 §10).

`router` son las rutas de la tarjeta «Activar avisos»: con aparato autorizado y persona, y cualquiera del
personal. Lo que se activa es **ese aparato**: ninguna recibe un id. **No tienen gemela en el panel**: el dueño
no opera desde un aparato autorizado y tiene los suyos en `/admin/avisos`.

`router_sin_sesion` es el acuse de su worker, que contesta también cuando la sesión de la persona ya terminó. No
pide aparato ni persona: quién lo enseñó va firmado dentro, y contesta lo mismo si no vale.

Sin `AVISOS_LLAVE` contestan 503 `AVISOS_NO_DISPONIBLES`, menos quitar. La lógica vive en `app.services.telefonos_personal`,
sin FastAPI.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion.dependencias import personal_actual
from app.api.operacion.limites import RutaOp, contar_prueba_de_aviso
from app.core import observabilidad
from app.core.errores import ErrorCarta
from app.core.webpush import Mensajero
from app.db import get_db_session
from app.schemas.avisos_dueno import AcuseEntrada, SuscripcionNavegador
from app.schemas.avisos_personal import AvisosDelAparato, EsteAparato, PruebaDelAparato
from app.schemas.comun import error_503, errores
from app.services import telefonos_personal
from app.services.comanda import PersonaActual
from app.services.telefonos_comun import DatosDelNavegador
from app.services.telefonos_dueno import obtener_mensajero


async def avisos_encendidos(
    mensajero: Mensajero | None = Depends(obtener_mensajero),
) -> Mensajero:
    if mensajero is None:
        raise ErrorCarta(
            "AVISOS_NO_DISPONIBLES", "Por ahora Carta no manda avisos al teléfono.", 503
        )
    return mensajero


APAGADOS = error_503("`AVISOS_NO_DISPONIBLES`: Carta no está mandando avisos al teléfono.")

router = APIRouter(prefix="/avisos", route_class=RutaOp, responses=errores(401, 403))


@router.post(
    "/este",
    response_model=AvisosDelAparato,
    responses=APAGADOS,
    summary="¿Este aparato recibe avisos?",
)
async def este_aparato(
    datos: EsteAparato,
    persona: PersonaActual = Depends(personal_actual),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> AvisosDelAparato:
    """Si a este aparato le va a sonar (AC-45.35), y con qué llave se suscribe su navegador. No cambia nada."""
    return AvisosDelAparato(
        recibe=await telefonos_personal.recibe(
            sesion,
            mensajero.llave,
            restaurante_id=persona.restaurante_id,
            aparato_id=persona.credencial.aparato_id,
            destino=datos.destino,
        ),
        llave_publica=mensajero.llave.publica,
    )


@router.post(
    "/activar",
    response_model=AvisosDelAparato,
    responses={**errores(409), **APAGADOS},
    summary="Activar los avisos en este aparato",
)
async def activar(
    datos: SuscripcionNavegador,
    persona: PersonaActual = Depends(personal_actual),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> AvisosDelAparato:
    """Después de que el navegador dio el permiso. Sustituye lo que este aparato tuviera; quien entre después
    en él recibe sin activarlos otra vez (AC-45.32). 409 `AVISOS_PIDEN_TU_PIN` (hay que entrar otra vez) o
    `SUSCRIPCION_NO_VALIDA` (hay que suscribirse otra vez)."""
    await telefonos_personal.activar(
        sesion,
        mensajero.llave,
        credencial=persona.credencial,
        datos=DatosDelNavegador(datos.destino, datos.p256dh, datos.auth),
    )
    return await este_aparato(EsteAparato(destino=datos.destino), persona, mensajero, sesion)


@router.post(
    "/prueba",
    response_model=PruebaDelAparato,
    responses={**errores(409), **APAGADOS},
    summary="Mandar un aviso de prueba a este aparato",
)
async def mandar_prueba(
    persona: PersonaActual = Depends(personal_actual),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> PruebaDelAparato:
    """409 `AVISOS_SIN_ACTIVAR` si no recibiría uno de verdad; 429 a las 20 en una hora."""
    contar_prueba_de_aviso(persona.credencial.aparato_id)
    salio = await telefonos_personal.mandar_prueba(
        sesion,
        mensajero,
        restaurante_id=persona.restaurante_id,
        aparato_id=persona.credencial.aparato_id,
    )
    return PruebaDelAparato(salio=salio.value)


@router.post("/quitar", response_model=AvisosDelAparato, summary="Quitar los avisos del aparato")
async def quitar(
    persona: PersonaActual = Depends(personal_actual),
    mensajero: Mensajero | None = Depends(obtener_mensajero),
    sesion: AsyncSession = Depends(get_db_session),
) -> AvisosDelAparato:
    """Este aparato deja de recibir, sea quien sea el que entre. Repetirlo contesta lo mismo. Con los avisos
    apagados también se puede, y `llave_publica` viene nula."""
    await telefonos_personal.quitar(
        sesion, restaurante_id=persona.restaurante_id, aparato_id=persona.credencial.aparato_id
    )
    return AvisosDelAparato(
        recibe=False, llave_publica=mensajero.llave.publica if mensajero is not None else None
    )


router_sin_sesion = APIRouter(
    prefix="/avisos",
    route_class=RutaOp,
    responses=APAGADOS,
    dependencies=[Depends(avisos_encendidos)],
)


@router_sin_sesion.post(
    "/acuse", status_code=status.HTTP_204_NO_CONTENT, summary="El aparato enseñó un aviso"
)
async def acuse(datos: AcuseEntrada, sesion: AsyncSession = Depends(get_db_session)) -> None:
    """Ese aparato no vuelve a sonar por esas comandas; los demás, sí (AC-45.31). Contesta lo mismo si el
    acuse no vale."""
    restaurante_id = await telefonos_personal.confirmar(sesion, datos.acuse)
    if restaurante_id is not None:
        observabilidad.etiquetar_restaurante(restaurante_id)
