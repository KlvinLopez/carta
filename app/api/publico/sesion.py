"""Sesión de mesa del comensal (T-2.1): `POST /p/sesion/entrar`, `GET /p/sesion`,
`PATCH /p/miembro` y la línea de avisos `GET /p/sesion/eventos` (T-3.20, ADR-018). La lógica
vive en `app.services.sesion` y `app.services.avisos`; aquí sólo cookie y cabeceras.

Ninguna respuesta se guarda en el navegador ni en el borde (`Cache-Control: private,
no-store`, 02 §4). El sondeo de 3 s compara el `ETag` a mano: el cliente guarda el último y lo
manda en `If-None-Match`; con 304 conserva lo que ya pintó.
"""

from __future__ import annotations

import re
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contrato import MAX_IDEMPOTENCY_KEY, RespuestaEventos, respuestas_de_linea
from app.api.linea import RespuestaLinea, version_esperada
from app.api.publico import limites
from app.api.publico.tope import RutaComensal, RutaEntrar
from app.core import idempotencia, textos_legales
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.core.seguridad import (
    Invitado,
    emitir_token_invitado,
    invitado_actual,
    invitado_opcional,
    no_renovar,
    olvidar_anterior,
    pase_caducado,
    poner_cookie_invitado,
)
from app.db import get_db_session
from app.schemas.comun import error_503, errores
from app.schemas.linea import MensajeLinea
from app.schemas.llave import LlaveDada, MesaVista, RestauranteDeLaMesa, VerMesa
from app.schemas.sesion import (
    EntrarCuerpo,
    EntrarRespuesta,
    MesaDeSesion,
    MiembroCambios,
    MiembroRespuesta,
    NoLoConozcoRespuesta,
    RestauranteDeSesion,
    SesionEstado,
    SesionResumen,
)
from app.services import avisos, dudas, entrada, llaves, orden
from app.services import sesion as servicio

SIN_CACHE = "private, no-store"

# `entrar` acuña identidades: cuenta siempre en el cubo de la IP (`RutaEntrar`, T-2.3).
router_entrar = APIRouter(route_class=RutaEntrar)


@router_entrar.post(
    "/mesa/ver",
    response_model=MesaVista,
    responses=errores(404),
)
async def ver_mesa(
    cuerpo: VerMesa,
    request: Request,
    response: Response,
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaVista:
    """**Escanear el QR de una mesa** (AC-42.1): el restaurante para enseñar su menú, si está en
    horario y si la cookie es de un comensal de esta mesa. **No escribe nada**: no abre la mesa,
    no crea comensal, solicitud ni aviso, y responde lo mismo con la mesa libre, abierta, con la
    cuenta cerrada o con una llave en curso (AC-42.3). 404 `MESA_NO_ENCONTRADA` para un código
    desconocido, revocado o de una mesa o restaurante dados de baja, siempre igual (AC-01.3).
    Para pedir, `POST /p/sesion/entrar` con la llave."""
    vista = await entrada.ver(sesion, cuerpo.codigo_mesa, invitado_opcional(request))
    response.headers["Cache-Control"] = SIN_CACHE
    return MesaVista(
        mesa_numero=vista.mesa.numero,
        restaurante=RestauranteDeLaMesa(
            nombre=vista.restaurante.nombre, slug=vista.restaurante.slug
        ),
        abierto=vista.abierto,
        variante=vista.restaurante.variante_entrada,  # type: ignore[arg-type]  # CHECK
        soy_comensal=vista.soy_comensal,
    )


ClaveDeUnirse = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        max_length=MAX_IDEMPOTENCY_KEY,
        description=(
            "Una clave por intento de unirse (I1). Si la respuesta se pierde, repetir el intento "
            "con la misma clave devuelve la misma entrada y vuelve a emitir su pase (con "
            "`Idempotent-Replay: true`) sin gastar otro lugar de la llave; usa una clave nueva "
            "en cada intento nuevo (otras cifras u otra llave)."
        ),
    ),
]

# Sin `max_length` ni patrón a propósito: una cabecera rara no puede dejar a nadie fuera de su mesa.
ConteoDelAviso = Annotated[
    str | None,
    Header(
        alias="X-Carta-Conteo",
        description=(
            "`aviso/<n>`: la versión del aviso corto (`GET /p/textos`) que este teléfono le "
            "enseñó a la persona. Con los textos publicados y sin ella (o con otra cosa) entra "
            "igual y no se cuenta entre quienes llegan desde la red del local. Con los textos sin "
            "publicar no se mira."
        ),
    ),
]
_AVISO_ENSENADO = re.compile(r"aviso/[1-9][0-9]{0,8}")


def _vio_el_aviso(conteo: str | None) -> bool:
    """Si a esta persona se le puede contar (AC-49.11, ADR-027 §4). Vale cualquier versión: quien
    tenía la pantalla abierta cuando cambió vio la de antes, y la vio."""
    if not textos_legales.publicacion(settings).publicados:
        return True
    return conteo is not None and _AVISO_ENSENADO.fullmatch(conteo) is not None


@router_entrar.post(
    "/sesion/entrar",
    response_model=EntrarRespuesta,
    responses={
        **errores(403, 404, 409, 410),
        **error_503(
            "`SERVICIO_OCUPADO` sin `Retry-After`: otra petición cambió de mesa a esta persona "
            "mientras ésta esperaba; no cambió nada."
        ),
    },
)
async def entrar(
    cuerpo: EntrarCuerpo,
    request: Request,
    response: Response,
    clave: ClaveDeUnirse = None,
    conteo: ConteoDelAviso = None,
    sesion: AsyncSession = Depends(get_db_session),
) -> EntrarRespuesta:
    """**Unirse a la mesa** (Spec 004, ADR-021) y emitir la cookie `carta_invitado`: el pase
    caduca tras 24 h sin usarse (AC-30.5) y cada uso lo renueva; con un pase caducado de un
    miembro de esta mesa, su cuenta anterior queda flotante y entra como persona nueva.

    Con el QR de una llave (`llave`) entra a la mesa de quien la dio, sea cual sea el QR que
    escaneó; con sus cifras (`cifras` y `codigo_mesa`), a la mesa de ese QR (AC-42.6). Lo que
    armó antes (`orden`) sube a su orden con el precio de la base; lo que no subió sale en
    `no_subieron`. La primera persona abre la mesa (AC-29.1) y la de la llave del personal queda
    como anfitriona (AC-42.7). Sin llave, `codigo_mesa` sólo reanuda a un comensal de esta mesa
    (AC-01.4) o une por la ventana de la variante cómoda (AC-42.13).

    Errores, sin crear nada y sin avisar a nadie (AC-42.12):
    409 `LLAVE_NECESARIA` (sin llave donde hace falta: variante segura, fuera de horario, mesa
    marcada, entrada cerrada, ventana vencida o tope por red; `detalles.restaurante` con el
    `slug` para seguir viendo el menú); 409 `CODIGO_INCORRECTO` («Ese código no es»: cifras que
    no meten a nadie, siempre igual, AC-42.3; cinco seguidas en la mesa apagan las cifras de sus
    llaves, nunca su QR, AC-42.8); 409 `LLAVE_VENCIDA` (el QR de una llave vencida, sin lugares o
    sustituida, AC-42.9); 409 `YA_EN_OTRA_MESA` si su cookie es de otra mesa abierta sin pagar
    (AC-34.1; `detalles`: `mesa_numero`, `restaurante`, `puede_cambiarse` (si `salir` no se
    negaría hoy por cargos; sólo lectura) y `puede_llamar`; sin el código de la mesa: «Seguir en
    la mesa N» vuelve con el pase); 409 `MESA_CERRANDO_CUENTA` con la cuenta de la mesa cerrada
    (AC-29.5); 409 `SESION_LLENA` en el máximo de comensales (AC-33.7); 404
    `MESA_NO_ENCONTRADA` para un código de mesa que no existe.

    **«Cambiarme a esta mesa»** (`cambiarme: true`, AC-34.6): si sigue en otra mesa, en lugar de
    `YA_EN_OTRA_MESA` sale de ella y entra a ésta **en una sola transacción**; a quien está libre
    no le cambia nada. Se comprueba primero esta mesa y luego si puede dejar la suya (409
    `CARGOS_SIN_PAGAR`, el de `POST /p/mesa/salir`). Con cualquier error se queda en la suya como
    estaba, con lo confirmado, su pase y la llave sin gastar (sólo se cuenta el código
    equivocado). `SESION_LLENA` y `MESA_CERRANDO_CUENTA` traen aquí `detalles.mesa_numero`, el de
    la mesa que no la aceptó. Todo rechazo (4xx) de esta ruta trae `detalles.sigue_en_mesa`, el
    número de la mesa en la que **sigue**, leído después de rechazarla; sin él ya no está en ninguna
    (la suya se cerró, o validaron su pago) y nada le asegura su lugar de antes. 503
    `SERVICIO_OCUPADO` si otra acción tiene ocupada alguna de las dos mesas, o si con este pase ya se
    cambió y usó el nuevo mientras esta petición esperaba: ésta no cambió nada. Si la respuesta se
    pierde, el pase de la mesa que dejó recibe la misma entrada al repetir, con la misma clave o con
    otra, hasta que se lee la mesa nueva con el pase nuevo (`GET /p/sesion`): desde ahí el de antes
    ya no vale por él.

    `Idempotency-Key` (I1 de la ronda 1): si la respuesta se pierde y el teléfono repite el
    intento con la misma clave, recibe la misma entrada y su pase otra vez, sin gastar otro
    lugar de la llave ni crear otro comensal.

    `X-Carta-Conteo` dice qué versión del aviso de privacidad vio. Nunca decide si entra."""
    resultado = await entrada.entrar(
        sesion,
        cuerpo.codigo_mesa,
        invitado_opcional(request),
        cifras=cuerpo.cifras,
        llave=cuerpo.llave,
        caducado=pase_caducado(request),
        cubo=(cubo := limites.ip_de_peticion(request)),  # tope de la ventana (AC-33.9)
        red=limites.red_confiable(cubo),  # red del local (AC-42.25)
        contar_en_la_red=_vio_el_aviso(conteo),
        minutos_menu=cuerpo.minutos_menu,
        armados=[
            orden.Armado(item.platillo_id, item.cantidad, item.notas) for item in cuerpo.orden
        ],
        clave=clave,
        cambiarme=cuerpo.cambiarme,
    )
    poner_cookie_invitado(response, emitir_token_invitado(resultado.invitado))
    response.headers["Cache-Control"] = SIN_CACHE
    respuesta = EntrarRespuesta(
        sesion=SesionResumen(
            id=resultado.sesion.id,
            estado=resultado.sesion.estado,  # type: ignore[arg-type]  # viva: bloqueada viva
            mesa=MesaDeSesion.model_validate(resultado.mesa),
            restaurante=RestauranteDeSesion.model_validate(resultado.restaurante),
        ),
        miembro=MiembroRespuesta.model_validate(resultado.miembro),
    )
    # Lo armado ya subió dentro de la transacción de la entrada (B1, I5 de la ronda 1).
    respuesta.no_subieron.extend(resultado.no_subieron)
    if resultado.repetida:
        response.headers[idempotencia.CABECERA_REPETICION] = "true"
    # Sin evento `scan` desde T-4.28 (ADR-022 punto 3): la entrada a la mesa ya está en
    # `miembro_sesion` (`unido_en`, `via_entrada`).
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
    el estado en memoria (≤ 2 s) no consulta la base, salvo la primera lectura tras entrar con el
    pase de otra mesa: ésa hace que el de antes deje de valer (AC-34.6). 403 `FUERA_DE_LA_MESA` a
    quien el personal quitó o salió de la mesa (AC-31.1). 410 `SESION_CERRADA` cuando la sesión ya no
    está viva (la app muestra «la mesa se cerró» y deja de sondear)."""
    if invitado.anterior is not None:
        # Primera lectura tras cambiarse de mesa: el pase de antes deja de valer (T-4.45).
        await entrada.olvidar_el_cambio(sesion, invitado.anterior, invitado.miembro_id)
        olvidar_anterior(request, invitado)
    # La versión que le anunció la línea: si la memoria no la trae, se lee la base (AC-40.2).
    foto = await servicio.estado(sesion, invitado, esperada=version_esperada(request))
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


@router.patch("/miembro", response_model=MiembroRespuesta, responses=errores(401, 403, 410))
async def cambiar_alias(
    cuerpo: MiembroCambios,
    response: Response,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> MiembroRespuesta:
    """Cambia el alias (1–24 caracteres, AC-03.2), sin el «●» con que Carta numera a dos personas
    con el mismo nombre. Uno de la lista de bloqueo es 422 `ALIAS_NO_PERMITIDO` y el anterior se
    conserva (AC-03.3). Quien ya no está en la mesa no lo cambia: 403 `FUERA_DE_LA_MESA`."""
    miembro = await servicio.cambiar_alias(sesion, invitado, cuerpo.alias)
    response.headers["Cache-Control"] = SIN_CACHE
    return MiembroRespuesta.model_validate(miembro)


@router.post(
    "/miembros/{miembro_id}/no-lo-conozco",
    response_model=NoLoConozcoRespuesta,
    summary=(
        "«No lo conozco»: avisa al personal y pregunta a los demás; el segundo que lo confirma "
        "lo saca, si no responde por nada (AC-42.16, AC-42.17)"
    ),
    # 503: el plazo del candado de la mesa (`ciclo._del_comensal`, T-4.4).
    responses=errores(401, 403, 404, 409, 410),
)
async def no_lo_conozco(
    miembro_id: UUID,
    response: Response,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> NoLoConozcoRespuesta:
    """El primer comensal que lo dice avisa al personal de la mesa y pregunta a los demás
    (`avisado`); quien ya lo dijo de esa persona, `ya_avisado`; el segundo que lo confirma la saca
    con las reglas de «quitar» (`retirado`, y su línea recibe el `fin` `retirado` de siempre) o,
    si responde por algo de una comanda o ya cerró su cuenta, la deja al personal
    (`con_el_personal`). 409 `SOBRE_TI_MISMO`; 404 `MIEMBRO_NO_ENCONTRADO` si esa persona ya no
    está en la mesa o es de otra; 409 `ENTRO_ANTES_QUE_TU` si entró a la mesa antes que quien lo
    dice, o a la vez, para avisar y para confirmar (AC-42.27), sin guardar nada; 403
    `FUERA_DE_LA_MESA` si quien lo dice ya no está; 410 si la mesa se cerró."""
    resultado = await dudas.no_lo_conozco(sesion, invitado, miembro_id)
    response.headers["Cache-Control"] = SIN_CACHE
    return NoLoConozcoRespuesta(resultado=resultado)


@router.post(
    "/mesa/agregar",
    response_model=LlaveDada,
    status_code=201,
    responses=errores(401, 403, 409, 410, 429),
)
async def agregar_a_alguien(
    response: Response,
    invitado: Invitado = Depends(invitado_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> LlaveDada:
    """**«Agregar a alguien»** (AC-42.5): una llave para una persona, 2 min [supuesto], que el
    comensal enseña en su pantalla; una nueva sustituye a la suya anterior. Las cifras y el
    enlace del QR sólo salen aquí (AC-42.11): el teléfono no los guarda. Vale fuera de horario
    (lectura 13). 409 `CUENTA_CERRADA` con la cuenta de la mesa cerrada o pagada; 409
    `ENTRADA_CERRADA` si el personal cerró la entrada (sólo su llave mete a alguien, lectura 8);
    403 `FUERA_DE_LA_MESA` si ya no está en la mesa; 410 si la mesa se cerró; 429
    `DEMASIADAS_PETICIONES` con `Retry-After` si pide otra antes de 10 s [supuesto] (M3)."""
    clave = str(invitado.miembro_id)
    espera = limites.agregar_por_miembro.espera(clave)
    if espera is not None:
        raise limites.demasiadas(espera)
    dada = await llaves.dar_del_comensal(sesion, invitado)
    limites.agregar_por_miembro.anotar(clave)  # sólo cuenta la llave que sí se dio
    response.headers["Cache-Control"] = SIN_CACHE
    return LlaveDada(
        cifras=dada.cifras,
        enlace=dada.enlace,
        vence_en=dada.vence_en,
        cupo=dada.cupo,
        entradas=dada.entradas,
        mesa_numero=dada.mesa_numero,
    )
