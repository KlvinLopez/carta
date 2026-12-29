"""Rutas del personal (T-3.4): entrar con PIN, salir, la línea de avisos del restaurante, mesas,
comandas, llamadas, «Agotado» y el resumen del turno. La lógica vive en
`app.services.comanda`; aquí sólo cookie, cabeceras y `ETag`.

Ninguna respuesta se guarda en el navegador ni en el borde (`Cache-Control: private,
no-store`). `restaurante_id` sale siempre de la cookie (regla dura 5); un recurso de otro
restaurante es 404 (regla dura 6).
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contrato import RespuestaEventos, respuestas_de_linea
from app.api.linea import CABECERA_VERSION, RespuestaLinea, version_esperada
from app.api.operacion.dependencias import (
    aparato_autorizado,
    permiso_requerido,
    personal_actual,
)
from app.api.operacion.limites import RutaEntrarOp, RutaOp, TopesDeEntrada
from app.api.publico.limites import ip_de_peticion
from app.core.config import settings
from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.seguridad import (
    borrar_cookie_personal,
    credencial_personal_opcional,
    emitir_token_personal,
    poner_cookie_personal,
    token_personal_de_peticion,
)
from app.db import get_db_session
from app.db.models import Restaurante
from app.schemas.comun import error_503, errores
from app.schemas.linea import MensajeLinea
from app.schemas.personal_op import (
    AvisoPersonal,
    ComandaOp,
    ComandasOp,
    DisponibleCuerpo,
    EntrarPersonal,
    LlamadaOp,
    MesaDetalleOp,
    MesasOp,
    PersonalDelRestaurante,
    PlatilloOp,
    ResumenTurno,
    SesionPersonal,
)
from app.services import aparatos, avisos, comanda
from app.services import sesion as servicio_sesion
from app.services.aparatos import AparatoVigente
from app.services.aviso_del_equipo import AvisoDelEquipo as AvisoArmado
from app.services.aviso_del_equipo import aviso_del_restaurante
from app.services.comanda import PersonaActual

SIN_CACHE = "private, no-store"
MAX_BUSQUEDA = 80
ERRORES_ACCION = (401, 403, 404, 409, 413, 422, 429)

router_entrar = APIRouter(route_class=RutaEntrarOp)
# Punto único de permisos (T-3.13, Spec 001 §5).
CON_MARCAR_AGOTADO = permiso_requerido("marcar_agotado")
CON_RESUMEN_TURNO = permiso_requerido("ver_resumen_turno")

router = APIRouter(route_class=RutaOp)


@router_entrar.post(
    "/entrar",
    response_model=SesionPersonal,
    summary="Entrar (o cambiar de persona) con PIN; cookie de 12 h",
    responses={
        **errores(401, 403, 404, 429),
        **error_503("`SERVICIO_OCUPADO`, con `Retry-After`: hay muchas entradas con PIN a la vez."),
    },
)
async def entrar(
    cuerpo: EntrarPersonal,
    request: Request,
    response: Response,
    aparato: AparatoVigente = Depends(aparato_autorizado),
    sesion: AsyncSession = Depends(get_db_session),
) -> SesionPersonal:
    """Comprueba el PIN y pone la cookie `carta_personal` (12 h, sólo para `/api/v1/op`).
    También sirve para **cambiar de persona** en una tablet compartida: la cookie nueva
    sustituye a la anterior y cada acción queda a nombre de quien entró (AC-39.4).

    401 `CREDENCIALES_INVALIDAS` con el mismo mensaje si el nombre o el PIN no son (AC-26.2);
    404 si el restaurante no existe; 429 `DEMASIADOS_INTENTOS` con `Retry-After` tras 5 fallos
    en un minuto desde la misma dirección, con demasiados fallos en el restaurante o con la
    persona bloqueada (bloqueo progresivo), sin comprobar el PIN.

    Sólo desde un aparato autorizado **para este restaurante** (T-3.27, AC-41.3, AC-41.9): si
    no, el 403 `APARATO_NO_AUTORIZADO` sin tocar la persona (ni el PIN, ni sus intentos)."""
    if cuerpo.slug != aparato.restaurante_slug:
        raise aparatos.rechazo()
    acceso = await comanda.entrar_con_pin(
        sesion,
        cuerpo.slug,
        cuerpo.personal_id,
        cuerpo.pin,
        TopesDeEntrada(ip_de_peticion(request)),
        aparato.id,
    )
    poner_cookie_personal(response, emitir_token_personal(acceso.credencial))
    response.headers["Cache-Control"] = SIN_CACHE
    return SesionPersonal.model_validate(await comanda.sesion_de_persona(sesion, acceso.persona))


router.include_router(router_entrar)


def _aviso_de(restaurante: Restaurante) -> AvisoArmado | None:
    return aviso_del_restaurante(
        settings,
        restaurante_id=restaurante.id,
        nombre=restaurante.nombre,
        direccion=restaurante.direccion,
        correo=restaurante.email,
    )


@router.get(
    "/personal/{slug}",
    response_model=PersonalDelRestaurante,
    # Sin aviso el campo no viaja: con los textos apagados la respuesta es la de siempre (AC-49.5).
    response_model_exclude_unset=True,
    summary="Nombres activos para la pantalla de entrada (sin PIN)",
    responses=errores(403, 404, 429),
)
async def personal_del_restaurante(
    slug: str,
    response: Response,
    aparato: AparatoVigente = Depends(aparato_autorizado),
    sesion: AsyncSession = Depends(get_db_session),
) -> PersonalDelRestaurante:
    """Los nombres del personal activo para elegir antes del PIN (AC-26.1), sólo en un aparato
    autorizado para **este** restaurante (AC-41.3, AC-41.9; enmienda de AC-26.1): si no, el 403
    `APARATO_NO_AUTORIZADO`, también si el `slug` no existe. Con los textos legales publicados
    lleva además el aviso corto del personal (AC-49.13)."""
    if slug != aparato.restaurante_slug:
        raise aparatos.rechazo()
    restaurante, personas = await comanda.personal_para_entrar(sesion, slug)
    response.headers["Cache-Control"] = SIN_CACHE
    cuerpo: dict[str, object] = {
        "restaurante_nombre": restaurante.nombre,
        "personas": [{"id": p.id, "nombre": p.nombre} for p in personas],
    }
    if aviso := _aviso_de(restaurante):
        cuerpo["aviso"] = AvisoPersonal(
            version=aviso.version, en_revision=aviso.en_revision, bloques=aviso.corto
        )
    return PersonalDelRestaurante.model_validate(cuerpo)


@router.get(
    "/personal/{slug}/aviso",
    response_model=AvisoPersonal,
    summary="El aviso de privacidad completo del personal",
    responses=errores(403, 404, 429),
)
async def aviso_completo_del_personal(
    slug: str,
    response: Response,
    aparato: AparatoVigente = Depends(aparato_autorizado),
    sesion: AsyncSession = Depends(get_db_session),
) -> AvisoPersonal:
    """El completo, al tocarlo (ADR-027 §4): lleva el correo del restaurante, así que pide lo mismo
    que la lista de nombres. Con los textos sin publicar, 404."""
    if slug != aparato.restaurante_slug:
        raise aparatos.rechazo()
    aviso = _aviso_de(await comanda.restaurante_por_slug(sesion, slug))
    if aviso is None:
        raise ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)
    response.headers["Cache-Control"] = SIN_CACHE
    return AvisoPersonal(
        version=aviso.version, en_revision=aviso.en_revision, bloques=aviso.completo
    )


@router.post("/salir", status_code=204, summary="Salir", responses=errores(401, 403))
async def salir(
    request: Request,
    aparato: AparatoVigente = Depends(aparato_autorizado),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Borra la cookie de este aparato, que deja de recibir los avisos del personal (AC-45.32). Para revocar todas
    las de una persona, el operador la da de baja o le reasigna el PIN (AC-26.3). Desde un aparato autorizado
    para el restaurante de la cookie (T-3.27): si no, el 403 del aparato, como toda ruta de `/op`. Sin cookie es
    401, y el aparato deja de recibir igual: la respuesta de «Entrar» pudo perderse con la sesión ya anotada."""
    credencial = credencial_personal_opcional(request)
    if credencial is not None and credencial.restaurante_id != aparato.restaurante_id:
        raise aparatos.rechazo()
    await aparatos.anotar_salida(sesion, aparato.id, credencial)
    if token_personal_de_peticion(request) is None:
        raise ErrorCarta("SIN_CREDENCIAL", "Entra con tu nombre y tu PIN.", 401)
    respuesta = Response(status_code=204, headers={"Cache-Control": SIN_CACHE})
    borrar_cookie_personal(respuesta)
    return respuesta


@router.get(
    "/eventos",
    response_class=RespuestaEventos,
    response_model=None,
    summary="Línea de avisos del restaurante (`text/event-stream`)",
    responses=respuestas_de_linea(MensajeLinea, 401, 403, 404),
)
async def linea_del_restaurante(
    request: Request,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Línea de avisos del restaurante de la cookie (ADR-018), con las reglas de la del
    comensal: `hola` con el `ETag` de `GET /op/mesas` y la ventana de reconexión, `cambio` con
    la versión nueva en cada aviso del restaurante, latido tras 25 s de silencio y cierre a los
    10 min ± 20 % (`retry: 3000`). `fin` si la persona fue dada de baja
    (`persona_inactiva`), le cambiaron el PIN o el rol (`sesion_revocada`) o el restaurante
    quedó inactivo (`restaurante_inactivo`), en el siguiente aviso o latido (AC-40.11). 401 sin
    cookie válida; 403 `LINEA_NO_PERMITIDA` para una navegación o una petición de otro sitio;
    429 `DEMASIADAS_LINEAS` con `Retry-After` al pasar un tope de líneas (3 por persona: la
    cuarta cierra la más antigua)."""
    sitio = request.headers.get("sec-fetch-site")
    modo = request.headers.get("sec-fetch-mode")
    if (sitio is not None and sitio != "same-origin") or (modo is not None and modo != "cors"):
        raise ErrorCarta("LINEA_NO_PERMITIDA", "La línea de avisos sólo se abre desde la app.", 403)
    rid = persona.restaurante_id
    version = comanda.version_de(persona.credencial, persona.aparato_id)
    registro = avisos.registro
    tope = await registro.tope_del_restaurante(sesion, rid)
    # Suscrita **antes** de leer el `hola`: un aviso entre la lectura y la suscripción no se
    # pierde.
    linea = registro.abrir(
        registro.restaurante,
        rid,
        restaurante_id=rid,
        identidad=persona.id,
        ip=ip_de_peticion(request),
        version=version,
        tope_restaurante=tope,
    )

    def soltar() -> None:
        linea.cerrar()
        registro.cerrar(linea)

    try:
        _, etag = await comanda.decidir_con_el_piso(sesion, rid, version)
        await sesion.close()  # la línea dura minutos: no retiene una conexión del pool
    except avisos.SinAcceso as sin_acceso:
        soltar()
        await sesion.close()
        return RespuestaLinea(avisos.solo_fin(sin_acceso.motivo), al_cortar=lambda: None)
    except BaseException:
        soltar()
        raise
    return RespuestaLinea(avisos.flujo(linea, etag), al_cortar=soltar)


@router.get(
    "/mesas",
    response_model=MesasOp,
    summary="Mesas con su estado, tiempos y hora de la última acción",
    responses={
        304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."},
        **errores(401, 404, 429),
    },
)
async def mesas(
    request: Request,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Las mesas activas con su estado del ciclo, comensales, «listos», entrada cerrada,
    avisos de pago, llamadas, la última comanda y la hora de la última acción
    (AC-28.1), más quién opera y sus permisos (`yo`). El `ETag` es el mismo que anuncia la
    línea (`GET /op/eventos`); con `If-None-Match`, 304."""
    try:
        foto, etag = await comanda.decidir_con_el_piso(
            sesion,
            persona.restaurante_id,
            comanda.version_de(persona.credencial, persona.aparato_id),
            esperada=version_esperada(request),  # la que le anunció la línea (AC-40.2)
        )
    except avisos.SinAcceso as error:  # cambió entre la dependencia y la lectura
        if error.motivo == "aparato_no_autorizado":
            raise aparatos.rechazo() from error
        raise comanda.sesion_revocada() from error
    cabeceras = {"ETag": etag, "Cache-Control": SIN_CACHE}
    if servicio_sesion.coincide_etag(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=cabeceras)
    cuerpo = MesasOp.model_validate(foto.cuerpo(persona.id))
    return Response(
        content=cuerpo.model_dump_json(), media_type="application/json", headers=cabeceras
    )


@router.get(
    "/mesas/{mesa_id}",
    response_model=MesaDetalleOp,
    summary="Detalle de una mesa: comensales, cuentas, comandas",
    responses=errores(401, 404, 429),
)
async def detalle_de_mesa(
    mesa_id: UUID,
    response: Response,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """La mesa, sus comensales con su cuenta (AC-31.9: dos con el mismo alias se distinguen
    por `numero_alias`), sus comandas por comensal, sus llamadas y el historial del ciclo. 404 si
    es de otro restaurante."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.detalle_de_mesa(sesion, persona.restaurante_id, mesa_id)


@router.get(
    "/comandas",
    response_model=ComandasOp,
    summary="Comandas y llamadas pendientes",
    responses={
        304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."},
        **errores(401, 404, 429),
    },
)
async def comandas(
    request: Request,
    estado: Literal["abierta", "atendida", "servida"] | None = None,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Las comandas de la más antigua a la más nueva, con mesa, hora, comensales e ítems por
    comensal (AC-13.1), y aparte las llamadas sin atender (AC-14.1). Sin `estado`, las
    pendientes (`abierta` y `atendida`); con `servida`, las 50 más recientes. Con `ETag`."""
    cabeceras = {"Cache-Control": SIN_CACHE}
    if estado is None:
        # Las pendientes, de la memoria del piso (T-4.4). La pantalla dice qué versión le trajo
        # `GET /op/mesas`, y aquí se le dice de cuál son éstas (T-4.87).
        cuerpo, etag, del_piso = await comanda.comandas_del_piso(
            sesion,
            persona.restaurante_id,
            comanda.version_de(persona.credencial, persona.aparato_id),
            esperada=version_esperada(request),
        )
        cabeceras[CABECERA_VERSION] = del_piso
    else:
        cuerpo = await comanda.comandas_pendientes(sesion, persona.restaurante_id, estado)
        etag = comanda.etag_de(cuerpo)
    cabeceras["ETag"] = etag
    if servicio_sesion.coincide_etag(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=cabeceras)
    return Response(
        content=cuerpo.model_dump_json(), media_type="application/json", headers=cabeceras
    )


@router.post(
    "/comandas/{comanda_id}/atender",
    response_model=ComandaOp,
    summary="Atender una comanda",
    responses=errores(*ERRORES_ACCION),
)
async def atender(
    comanda_id: UUID,
    response: Response,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> ComandaOp:
    """Un toque: `abierta` → `atendida`, a nombre de quien la atiende (AC-13.3, AC-39.4).
    Repetirla responde la comanda como está; 409 `COMANDA_CANCELADA`; 404 si es ajena."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.atender(
        sesion, persona.restaurante_id, comanda_id, persona.id, aparato_id=persona.aparato_id
    )


@router.post(
    "/comandas/{comanda_id}/servir",
    response_model=ComandaOp,
    summary="Marcar una comanda servida",
    responses=errores(*ERRORES_ACCION),
)
async def servir(
    comanda_id: UUID,
    response: Response,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> ComandaOp:
    """→ `servida` (una abierta queda además atendida por quien sirve). Servir es lo que deja
    liberar la mesa sin pendientes (`MESA_CON_PENDIENTES`, T-3.8)."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.servir(
        sesion, persona.restaurante_id, comanda_id, persona.id, aparato_id=persona.aparato_id
    )


@router.post(
    "/llamadas/{llamada_id}/atender",
    response_model=LlamadaOp,
    summary="Atender una llamada",
    responses=errores(*ERRORES_ACCION),
)
async def atender_llamada(
    llamada_id: UUID,
    response: Response,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> LlamadaOp:
    """Marca la llamada atendida por quien la atiende (AC-14.1). 404 si es ajena."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.atender_llamada(
        sesion, persona.restaurante_id, llamada_id, persona.id, aparato_id=persona.aparato_id
    )


@router.get(
    "/platillos",
    response_model=list[PlatilloOp],
    summary="Búsqueda rápida de platillos para «Agotado»",
    responses=errores(401, 404, 429),
)
async def platillos(
    response: Response,
    q: Annotated[str | None, Query(max_length=MAX_BUSQUEDA)] = None,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> list[PlatilloOp]:
    """Los platillos activos cuyo nombre contiene `q`, sin acentos ni mayúsculas (US-27)."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.buscar_platillos(sesion, persona.restaurante_id, q)


@router.post(
    "/platillos/{platillo_id}/disponible",
    response_model=PlatilloOp,
    summary="Marcar agotado o de vuelta",
    responses=errores(*ERRORES_ACCION),
)
async def disponible(
    platillo_id: UUID,
    cuerpo: DisponibleCuerpo,
    response: Response,
    persona: PersonaActual = Depends(CON_MARCAR_AGOTADO),
    sesion: AsyncSession = Depends(get_db_session),
) -> PlatilloOp:
    """Agotado (`false`) o de vuelta (`true`), con quién y cuándo (AC-27.2); el menú del
    comensal lo refleja con un `ETag` nuevo (AC-27.1). Exige `marcar_agotado` (Spec 001 §5)."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.cambiar_disponible(
        sesion,
        persona.restaurante_id,
        platillo_id,
        cuerpo.disponible,
        persona.id,
        aparato_id=persona.aparato_id,
    )


@router.get(
    "/resumen",
    response_model=ResumenTurno,
    summary="Resumen del turno (capitán)",
    responses=errores(401, 404, 429),
)
async def resumen(
    response: Response,
    persona: PersonaActual = Depends(CON_RESUMEN_TURNO),
    sesion: AsyncSession = Depends(get_db_session),
) -> ResumenTurno:
    """Exige `ver_resumen_turno` (en la v1, el capitán: ADR-013 punto 3, AC-26.4); sin él,
    404 como una ruta que no existe (AC-36.3)."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.resumen_del_turno(sesion, persona.restaurante_id)
