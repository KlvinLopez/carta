"""Sesión de mesa del comensal (T-2.1): `POST /p/sesion/entrar`, `GET /p/sesion`,
`PATCH /p/miembro` y la línea de avisos `GET /p/sesion/eventos` (T-3.20, ADR-018). La lógica
vive en `app.services.sesion` y `app.services.avisos`; aquí sólo cookie y cabeceras.

Ninguna respuesta se guarda en el navegador ni en el borde (`Cache-Control: private,
no-store`, 02 §4). El sondeo de 3 s compara el `ETag` a mano: el cliente guarda el último y lo
manda en `If-None-Match`; con 304 conserva lo que ya pintó.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contrato import RespuestaEventos, respuestas_de_linea
from app.api.linea import RespuestaLinea
from app.api.publico import limites
from app.api.publico.eventos import origen_de
from app.api.publico.tope import RutaComensal, RutaEntrar
from app.core.errores import ErrorCarta
from app.core.seguridad import (
    COOKIE_ESPERA,
    Invitado,
    borrar_cookie_espera,
    cabecera_borrar_cookie_espera,
    cabecera_cookie_espera,
    emitir_token_espera,
    emitir_token_invitado,
    emitir_token_solicitud,
    invitado_actual,
    invitado_opcional,
    no_renovar,
    pase_caducado,
    pase_de_espera,
    pase_de_solicitud,
    poner_cookie_invitado,
    poner_cookie_solicitud,
)
from app.db import get_db_session
from app.schemas.ciclo import SolicitudEstado
from app.schemas.comun import errores
from app.schemas.linea import MensajeLinea
from app.schemas.sesion import (
    EntrarCuerpo,
    EntrarRespuesta,
    MesaDeSesion,
    MiembroCambios,
    MiembroRespuesta,
    RestauranteDeSesion,
    SesionEstado,
    SesionResumen,
)
from app.services import analitica, avisos, entrada
from app.services import sesion as servicio

SIN_CACHE = "private, no-store"
# La espera de la mesa por limpiar pregunta como la de una solicitud (ADR-018, punto 10).
PREGUNTAR_CADA_S = 5

# `entrar` acuña identidades: cuenta siempre en el cubo de la IP (`RutaEntrar`, T-2.3).
router_entrar = APIRouter(route_class=RutaEntrar)


def respuesta_de_solicitud(estado: entrada.EstadoSolicitud) -> SolicitudEstado:
    return SolicitudEstado(
        estado=estado.estado,  # type: ignore[arg-type]  # lista cerrada en la base (CHECK)
        motivo=estado.solicitud.motivo,  # type: ignore[arg-type]
        cierre=estado.solicitud.cierre,  # type: ignore[arg-type]  # CHECK `ck_solicitud_cierre`
        alias=estado.solicitud.alias,
        mesa_numero=estado.mesa_numero,
        restaurante_nombre=estado.restaurante.nombre,
        restaurante_slug=estado.restaurante.slug,
        vence_en=estado.solicitud.vence_en,
    )


@router_entrar.post(
    "/sesion/entrar",
    response_model=EntrarRespuesta,
    responses={
        202: {
            "model": SolicitudEstado,
            "description": (
                "Quedó (o ya estaba) una solicitud de entrada pendiente: no es miembro. Emite "
                "la cookie `carta_solicitud`; la pantalla de espera pregunta `GET /p/solicitud`."
            ),
        },
        **errores(403, 404, 409, 410),
    },
)
async def entrar(
    cuerpo: EntrarCuerpo,
    request: Request,
    response: Response,
    sesion: AsyncSession = Depends(get_db_session),
) -> EntrarRespuesta | JSONResponse:
    """Crea o reanuda la sesión de la mesa y emite la cookie `carta_invitado`: el pase caduca tras
    24 h sin usarse (AC-30.5) y cada uso lo renueva; con un pase caducado de un miembro de esta
    mesa, su cuenta anterior queda flotante y entra como persona nueva.

    404 `MESA_NO_ENCONTRADA` para un código desconocido, revocado o de una mesa o restaurante
    dados de baja, siempre con el mismo cuerpo (AC-01.3, AC-21.3). Una cookie vigente de un
    miembro de esta misma sesión lo reanuda siempre (AC-01.4); una vieja o ajena se ignora.

    **Ciclo de la mesa (Spec 001, T-3.10)**, para quien no es miembro, sin crear nada:
    409 `YA_EN_OTRA_MESA` si su cookie es de otra mesa abierta sin pagar (AC-34.1;
    `detalles`: `mesa_numero`, `restaurante`, `puede_cambiarse` (si `salir` no se negaría hoy
    por cargos; sólo lectura y sin candados), `puede_llamar` (falso si sólo trae el pase de una
    solicitud aprobada, sin cookie de invitado: `salir` y llamar darían 401) y `codigo_mesa`, el
    código de **su propia** mesa, que sólo sale aquí porque quien lo recibe ya es miembro vivo de
    ella y **nulo** si el dueño lo regeneró después de que entró; T-4.16); 409 `MESA_CERRANDO_CUENTA`
    con la cuenta de la
    mesa cerrada (AC-29.5); 409 `SESION_LLENA` en el máximo de comensales (AC-33.7); 403
    `RESTAURANTE_CERRADO` fuera de horario si el restaurante rechaza (AC-38.2); 409
    `MESA_OCUPADA` con el tope de solicitudes (AC-33.4).

    **Mesa pagada que nadie marcó limpia (AC-29.13–AC-29.15, T-3.25):** 409 `MESA_POR_LIMPIAR`
    («ya le avisamos a tu mesero; en cuanto la mesa esté lista, entras») con `detalles`:
    `mesa_numero`, `restaurante`, `espera_vence_en` (ISO 8601) y `preguntar_cada_s` (5), y la
    cookie `carta_espera`. No crea sesión, miembro ni solicitud: deja un aviso al personal (una
    llamada con `motivo = mesa_por_limpiar`, una por mesa mientras nadie la atienda). La pantalla
    de espera vuelve a llamar a esta misma ruta con el mismo `codigo_mesa` cada 5 s **sólo
    mientras se ve**: con la cookie no se repite el aviso; tras «mesa limpia» la llamada entra
    como un escaneo normal (200, o cualquiera de las respuestas de arriba). Pasado el plazo,
    409 `ESPERA_VENCIDA` («habla con tu mesero») **termina la espera y borra la cookie**: la
    pantalla deja de preguntar y cualquier llamada posterior es un escaneo nuevo. El plazo es
    una cortesía del teléfono, no un control: sin la cookie la espera empieza de nuevo. Fuera
    de horario con «rechazar», 403 `RESTAURANTE_CERRADO` sin aviso, también durante la espera. Con la entrada cerrada, la mesa 2 h en
    rojo (AC-30.9), fuera de horario o pasado el tope de personas nuevas desde la misma red en
    la misma mesa (`muchas_entradas`, AC-33.9), 409 `SOLICITUD_NECESARIA` (`detalles.motivo`) si falta `alias`; con `alias`, 202
    con la solicitud y la cookie `carta_solicitud` (AC-33.2). Los rechazos traen en
    `detalles.restaurante` el `slug` para mostrar el menú."""
    # También registra el evento `scan` (T-2.3), sin cambiar la descripción publicada.
    try:
        resultado = await entrada.entrar(
            sesion,
            cuerpo.codigo_mesa,
            invitado_opcional(request),
            alias=cuerpo.alias,
            pase=pase_de_solicitud(request),
            caducado=pase_caducado(request),
            espera=pase_de_espera(request),
            cubo=limites.ip_de_peticion(request),  # tope de personas nuevas por red (AC-33.9)
        )
    except ErrorCarta as error:
        if error.codigo == "ESPERA_VENCIDA":  # la espera terminó: se borra su cookie (B4)
            error.cabeceras["set-cookie"] = cabecera_borrar_cookie_espera()
        raise
    if isinstance(resultado, entrada.Espera):
        token_espera = emitir_token_espera(resultado.pase, resultado.vence_en)
        raise ErrorCarta(
            "MESA_POR_LIMPIAR",
            "Ya le avisamos a tu mesero; en cuanto la mesa esté lista, entras.",
            409,
            {
                "mesa_numero": resultado.mesa.numero,
                "restaurante": {
                    "nombre": resultado.restaurante.nombre,
                    "slug": resultado.restaurante.slug,
                },
                "espera_vence_en": resultado.vence_en.isoformat(),
                "preguntar_cada_s": PREGUNTAR_CADA_S,
            },
            cabeceras={"set-cookie": cabecera_cookie_espera(token_espera, resultado.vence_en)},
        )
    if isinstance(resultado, entrada.Pendiente):
        solicitud = resultado.solicitud
        estado = entrada.EstadoSolicitud(
            solicitud, "pendiente", resultado.mesa.numero, resultado.restaurante
        )
        cuerpo_202 = respuesta_de_solicitud(estado)
        pendiente = JSONResponse(
            cuerpo_202.model_dump(mode="json"),
            status_code=202,
            headers={"Cache-Control": SIN_CACHE},
        )
        token = emitir_token_solicitud(resultado.pase, solicitud.vence_en)
        poner_cookie_solicitud(pendiente, token, solicitud.vence_en)
        return pendiente
    poner_cookie_invitado(response, emitir_token_invitado(resultado.invitado))
    if request.cookies.get(COOKIE_ESPERA):  # la espera terminó: entró (AC-29.14)
        borrar_cookie_espera(response)
    response.headers["Cache-Control"] = SIN_CACHE
    mesa_id = resultado.mesa.id
    respuesta = EntrarRespuesta(
        sesion=SesionResumen(
            id=resultado.sesion.id,
            estado=resultado.sesion.estado,  # type: ignore[arg-type]  # viva: bloqueada viva
            mesa=MesaDeSesion.model_validate(resultado.mesa),
            restaurante=RestauranteDeSesion.model_validate(resultado.restaurante),
        ),
        miembro=MiembroRespuesta.model_validate(resultado.miembro),
    )
    # Evento `scan` (US-24): siempre el del miembro nuevo y, al reanudar, uno por miembro y
    # minuto (recargar la bienvenida no escribe una fila cada vez). Va al final, después del `commit()` de `entrar` y de leer todo lo que
    # la respuesta necesita: si la analítica falla, su `rollback()` expira las filas cargadas
    # y leerlas después sería E/S implícita (500 `MissingGreenlet`, regla 21 de `/pruebas`).
    nuevo_scan = limites.scan_por_miembro.intentar(str(respuesta.miembro.id)) is None
    if nuevo_scan or not resultado.reanudada:
        await analitica.registrar_scan(
            sesion,
            restaurante_id=respuesta.sesion.restaurante.id,
            mesa_id=mesa_id,
            sesion_id=respuesta.sesion.id,
            miembro_id=respuesta.miembro.id,
            origen=origen_de(request),
        )
    return respuesta


router = APIRouter(route_class=RutaComensal)
router.include_router(router_entrar)


@router.get(
    "/sesion",
    response_model=SesionEstado,
    responses={
        304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."},
        **errores(401, 403, 410),
    },
)
async def estado_de_sesion(
    request: Request,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Estado de la mesa para el sondeo de 3 s (AC-02.3), con `ETag`; 304 si no cambió. Con
    el estado en memoria (≤ 2 s) no consulta la base. 403 `FUERA_DE_LA_MESA` a quien el personal
    quitó o salió de la mesa (AC-31.1). 410 `SESION_CERRADA` cuando la sesión
    ya no está viva (la app muestra «la mesa se cerró» y deja de sondear)."""
    foto = await servicio.estado(sesion, invitado)
    servicio.exigir_lugar(foto, invitado.miembro_id)  # 403 al retirado, antes del 304 (T-3.8)
    etag = servicio.etag_del_miembro(foto, invitado.miembro_id)
    cabeceras = {"ETag": etag, "Cache-Control": SIN_CACHE}
    if servicio.coincide_etag(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=cabeceras)
    cuerpo = SesionEstado.model_validate(foto.cuerpo(invitado.miembro_id))
    return Response(
        content=cuerpo.model_dump_json(),
        media_type="application/json",
        headers=cabeceras,
    )


@router.get(
    "/sesion/eventos",
    response_class=RespuestaEventos,
    response_model=None,
    summary="Línea de avisos de la mesa (`text/event-stream`): `hola`, `cambio`, `latido`, `fin`",
    responses=respuestas_de_linea(MensajeLinea, 401, 403, 410),
)
async def linea_de_la_mesa(
    request: Request,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Línea de avisos de la mesa (ADR-018). La mesa sale de la cookie: no hay parámetros.

    Primero `hola` con la versión vigente de quien escucha (el mismo `ETag` que daría
    `GET /p/sesion`) y la ventana de reconexión; después `cambio` con la versión nueva en cada
    aviso, un latido tras 25 s sin ningún otro mensaje, y `fin` si deja de ser de la mesa. Se
    cierra sola a los 10 min ± 20 % (`retry: 3000`: el navegador vuelve solo). 401 sin cookie
    o con la de otra mesa; 403 `LINEA_NO_PERMITIDA` para una navegación o una petición de otro
    sitio; un comensal retirado recibe sólo `fin` (sin `hola`); 410 `SESION_CERRADA` si la mesa
    se cerró (no abre línea); 429
    `DEMASIADAS_LINEAS` con `Retry-After` al pasar un tope de líneas (3 por comensal: la
    cuarta cierra la más antigua)."""
    # Una navegación o una petición de otro origen lleva la cookie `SameSite=Lax` (también
    # entre `staging.carta.cooking` y `carta.cooking`, que son el mismo *sitio*): tres de ellas
    # cerrarían la línea real con `fin` (`reemplazada`). Sólo el `EventSource` del mismo origen
    # (`same-origin` + `cors`) abre línea; sin estas cabeceras (navegadores viejos, pruebas)
    # se deja pasar.
    sitio = request.headers.get("sec-fetch-site")
    modo = request.headers.get("sec-fetch-mode")
    if (sitio is not None and sitio != "same-origin") or (modo is not None and modo != "cors"):
        raise ErrorCarta("LINEA_NO_PERMITIDA", "La línea de avisos sólo se abre desde la app.", 403)
    version = avisos.version_del_miembro(invitado.restaurante_id, invitado.miembro_id)
    try:
        version(await servicio.estado(sesion, invitado))
    except avisos.SinAcceso as sin_acceso:
        # Ya no vale (retirado): sólo `fin`, sin registrarla ni `hola` (AC-40.11).
        await sesion.close()
        no_renovar(request)  # ya no es de la mesa: su pase no se alarga (ronda de la maestra, B2)
        return RespuestaLinea(avisos.solo_fin(sin_acceso.motivo), al_cortar=lambda: None)
    registro = avisos.registro
    tope = await registro.tope_del_restaurante(sesion, invitado.restaurante_id)
    # Suscrita **antes** de leer el `hola`: un aviso entre la lectura y la suscripción no se
    # pierde (la segunda lectura casi siempre sale de la memoria).
    linea = registro.abrir(
        registro.mesa,
        invitado.sesion_id,
        restaurante_id=invitado.restaurante_id,
        identidad=invitado.miembro_id,
        ip=limites.ip_de_peticion(request),
        version=version,
        tope_restaurante=tope,
    )

    def soltar() -> None:
        """Idempotente: la línea sale del registro aunque su flujo nunca llegue a arrancar
        (el `finally` de `avisos.flujo` sólo corre si arrancó; revisión de T-3.20, ronda 3)."""
        linea.cerrar()
        registro.cerrar(linea)

    try:
        etag = version(await servicio.estado(sesion, invitado))
        # La línea dura minutos: no retiene una conexión del pool.
        await sesion.close()
    except avisos.SinAcceso as sin_acceso:
        soltar()
        await sesion.close()
        no_renovar(request)  # ya no es de la mesa: su pase no se alarga (ronda de la maestra, B2)
        return RespuestaLinea(avisos.solo_fin(sin_acceso.motivo), al_cortar=lambda: None)
    except BaseException:
        soltar()
        raise
    return RespuestaLinea(avisos.flujo(linea, etag), al_cortar=soltar)


@router.patch("/miembro", response_model=MiembroRespuesta, responses=errores(401, 410))
async def cambiar_alias(
    cuerpo: MiembroCambios,
    request: Request,
    response: Response,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> MiembroRespuesta:
    """Cambia el alias (1–24 caracteres, AC-03.2). Uno de la lista de bloqueo es 422
    `ALIAS_NO_PERMITIDO` y el anterior se conserva (AC-03.3)."""
    miembro = await servicio.cambiar_alias(sesion, invitado, cuerpo.alias)
    response.headers["Cache-Control"] = SIN_CACHE
    if miembro.estado == "retirado":
        no_renovar(request)  # ya no es de la mesa (ronda de la maestra, B2)
    return MiembroRespuesta.model_validate(miembro)
