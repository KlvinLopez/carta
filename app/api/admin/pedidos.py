"""Pedidos en vivo desde el panel del dueño (T-3.7, US-36, AC-36.6, AC-39.2).

La misma vista y las mismas acciones del personal (`GET /op/mesas`, `GET /op/comandas`, T-3.4 y
T-3.11) bajo `/admin/restaurantes/{rid}`, con el token del operador en lugar de la cookie y el
aparato: el dueño no usa aparato (ADR-019) y no tiene fila en el personal (Spec 001
[ACLARAR-6]). La lógica es la de los mismos servicios (`comanda`, `ciclo`, `entrada`,
`correcciones`) con el dueño como autor (`AutorPersonal(usuario_id=...)`, `aparato_id = None`):
lo que cierra, valida (su propina validada queda a su nombre) o limpia queda a su nombre.

**Quién es dueño:** `dueno_del_restaurante` (`app/api/admin/dependencias.py`), el único sitio
que construye `permisos.Dueno`; para un rol que no está en `permisos.ROLES_DUENO` o un
restaurante ajeno, el mismo 404 de una ruta que no existe (reglas duras 5 y 6). Cada acción
pasa por el punto único de permisos (`permisos.exigir`), que al dueño le concede todo.

**La línea** (`POST /restaurantes/{rid}/linea` y `GET /admin/eventos`, ADR-018 punto 9): el
token se canjea por el pase de línea (`app.core.seguridad`, cookie que sólo viaja a
`/api/v1/admin/eventos`). La línea revalida en cada aviso y latido que el usuario siga siendo
dueño activo del restaurante (`comanda.version_del_dueno`) y, si no, manda `fin` con
`acceso_revocado` y se cierra. Ningún aviso lleva datos de negocio: para leer, `mesas-vivo` con
el token.

Ninguna respuesta se guarda en el navegador ni en el borde (`Cache-Control: private, no-store`).
"""

from __future__ import annotations

import contextlib
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import DuenoActual, dueno_del_restaurante
from app.api.admin.subidas import ruta_con_tope
from app.api.contrato import (
    PLAZO_CUERPO,
    TOPE_CUERPO,
    RespuestaEventos,
    respuestas_de_linea,
)
from app.api.linea import CABECERA_VERSION, RespuestaLinea, version_esperada
from app.api.operacion import llave
from app.api.operacion.contrato import ERRORES_OP, PERMISO_DE_ACCION
from app.api.operacion.mesa import _de_esta_mesa, _mesa_de_la_sesion
from app.api.origen import METODOS_SEGUROS
from app.api.publico.limites import ip_de_peticion
from app.core import observabilidad
from app.core.errores import ErrorCarta
from app.core.seguridad import (
    PaseLinea,
    emitir_pase_linea,
    pase_linea_de_peticion,
    poner_cookie_linea_panel,
)
from app.db import get_db_session
from app.schemas.comun import errores
from app.schemas.linea import MensajeLinea
from app.schemas.llave import DarEntrada, LlaveDada
from app.schemas.personal_op import (
    ComandaOp,
    ComandasOp,
    EntradaMesa,
    LiberarMesa,
    LlamadaOp,
    MesaDetalleOp,
    MesasDueno,
    PasarCuenta,
    SobreSesion,
    ValidarPago,
)
from app.services import avisos, ciclo, comanda, correcciones, entrada, llaves, permisos
from app.services import sesion as servicio_sesion

SIN_CACHE = "private, no-store"
RESPUESTAS = errores(*ERRORES_OP)
P = "/restaurantes/{rid}/pedidos"

_RutaConTope = ruta_con_tope(TOPE_CUERPO, PLAZO_CUERPO)


class RutaPedidos(_RutaConTope):  # type: ignore[misc,valid-type]
    """Las rutas del dueño sobre el piso: tras una escritura, la memoria del piso de este worker
    olvida el restaurante de la ruta (T-4.4), como `RutaOp` con el personal."""

    def get_route_handler(self) -> Callable[[Request], Awaitable[Response]]:
        con_tope = super().get_route_handler()

        async def manejador(request: Request) -> Response:
            respuesta = await con_tope(request)
            rid = request.path_params.get("rid")
            if request.method not in METODOS_SEGUROS and rid is not None:
                with contextlib.suppress(ValueError):
                    avisos.memoria_piso.invalidar(UUID(str(rid)))
            return respuesta

        return manejador


router = APIRouter(route_class=RutaPedidos)
# Sin el token: `GET /admin/eventos` abre con el pase (`EventSource` no manda `Authorization`).
router_linea = APIRouter(tags=["operador"])


def _guarda(permiso: str | None) -> Callable[..., Awaitable[DuenoActual]]:
    """El permiso de la acción por el punto único (T-3.13); al dueño se le concede todo."""

    async def con_permiso(
        dueno: DuenoActual = Depends(dueno_del_restaurante),
        sesion: AsyncSession = Depends(get_db_session),
    ) -> DuenoActual:
        if permiso is not None:
            await permisos.exigir(sesion, dueno.actor, permiso)
        return dueno

    con_permiso.permiso = permiso  # type: ignore[attr-defined]
    return con_permiso


async def _liberar_permitido(
    cuerpo: LiberarMesa,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> DuenoActual:
    if cuerpo.con_cargos:
        await permisos.exigir(sesion, dueno.actor, "liberar_con_cargos")
    return dueno


_liberar_permitido.permiso = "liberar_con_cargos"  # type: ignore[attr-defined]

_GUARDAS: dict[str, Callable[..., Any]] = {}


def guarda_del_dueno(ruta: str) -> Callable[..., Any]:
    """La dependencia de cada acción del panel; la misma que recorre la prueba de permisos."""
    if ruta == "/mesas/{mesa_id}/liberar":
        return _liberar_permitido
    if ruta not in _GUARDAS:
        _GUARDAS[ruta] = _guarda(PERMISO_DE_ACCION[ruta])
    return _GUARDAS[ruta]


def _autor(dueno: DuenoActual) -> entrada.AutorPersonal:
    return entrada.AutorPersonal(usuario_id=dueno.usuario_id)


async def _detalle(
    response: Response, sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID
) -> MesaDetalleOp:
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.detalle_de_mesa(sesion, restaurante_id, mesa_id)


def _sin_acceso_de_lectura(error: avisos.SinAcceso) -> ErrorCarta:
    # Dejó de ser dueño o el restaurante cerró entre la dependencia y la lectura: el 404 de
    # siempre (ADR-013).
    del error
    return ErrorCarta("RECURSO_NO_ENCONTRADO", "No encontramos lo que buscas.", 404)


# ---------------------------------------------------------------------------
# Lecturas
# ---------------------------------------------------------------------------


@router.get(
    "/restaurantes/{rid}/mesas-vivo",
    response_model=MesasDueno,
    summary="Mesas en vivo, como `GET /op/mesas` (AC-36.6)",
    responses={
        304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."},
        **errores(429),
    },
)
async def mesas_vivo(
    request: Request,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Lo mismo que ve el personal, con `yo.persona = null`, todos los permisos y si a alguien del
    personal le sonaría ahora un aviso (`personal_recibe`). El `ETag` es
    la versión que anuncia `GET /admin/eventos`; con `If-None-Match`, 304."""
    rid = dueno.restaurante.id
    try:
        foto, etag = await comanda.decidir_con_el_piso(
            sesion,
            rid,
            comanda.version_de_dueno(rid, dueno.usuario_id),
            esperada=version_esperada(request),
        )
    except avisos.SinAcceso as error:
        raise _sin_acceso_de_lectura(error) from error
    cabeceras = {"ETag": etag, "Cache-Control": SIN_CACHE}
    if servicio_sesion.coincide_etag(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=cabeceras)
    cuerpo = MesasDueno.model_validate(foto.cuerpo_del_dueno())
    return Response(
        content=cuerpo.model_dump_json(), media_type="application/json", headers=cabeceras
    )


@router.get(
    "/restaurantes/{rid}/mesas-vivo/{mesa_id}",
    response_model=MesaDetalleOp,
    summary="Detalle de una mesa en vivo",
)
async def detalle_vivo(
    mesa_id: UUID,
    response: Response,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Como `GET /op/mesas/{mesa_id}`; 404 si la mesa es de otro restaurante."""
    return await _detalle(response, sesion, dueno.restaurante.id, mesa_id)


@router.get(
    "/restaurantes/{rid}/comandas",
    response_model=ComandasOp,
    summary="Comandas y llamadas pendientes",
    responses={304: {"description": "Sin cambios desde el `ETag` de `If-None-Match`."}},
)
async def comandas(
    request: Request,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> Response:
    """Las pendientes (`abierta` y `atendida`) y las llamadas sin atender, como
    `GET /op/comandas`. Con `ETag`."""
    # De la memoria del piso (T-4.4) y diciendo de qué versión son, como `GET /op/comandas`.
    rid = dueno.restaurante.id
    cuerpo, etag, del_piso = await comanda.comandas_del_piso(
        sesion,
        rid,
        comanda.version_de_dueno(rid, dueno.usuario_id),
        esperada=version_esperada(request),
    )
    cabeceras = {"ETag": etag, "Cache-Control": SIN_CACHE, CABECERA_VERSION: del_piso}
    if servicio_sesion.coincide_etag(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=cabeceras)
    return Response(
        content=cuerpo.model_dump_json(), media_type="application/json", headers=cabeceras
    )


# ---------------------------------------------------------------------------
# La línea del panel (ADR-018 punto 9)
# ---------------------------------------------------------------------------


@router.post(
    "/restaurantes/{rid}/linea",
    status_code=204,
    summary="Canjea el token por el pase de la línea del panel (cookie de vida corta)",
    responses=errores(429),
)
async def canjear_pase(dueno: DuenoActual = Depends(dueno_del_restaurante)) -> Response:
    """Pone la cookie `carta_linea_panel` (`HttpOnly; Secure; SameSite=Strict;
    Path=/api/v1/admin/eventos/<rid>`, 30 min [supuesto]) para **su** restaurante: sólo con un
    token de dueño válido; otro restaurante o un operador que no es dueño, 404. El panel lo pide
    antes de abrir la línea y lo renueva con el token cada 15 min mientras la tenga abierta."""
    respuesta = Response(status_code=204, headers={"Cache-Control": SIN_CACHE})
    poner_cookie_linea_panel(
        respuesta,
        emitir_pase_linea(
            PaseLinea(usuario_id=dueno.usuario_id, restaurante_id=dueno.restaurante.id)
        ),
        dueno.restaurante.id,
    )
    return respuesta


@router_linea.get(
    "/eventos/{rid}",
    response_class=RespuestaEventos,
    response_model=None,
    summary="Línea de avisos del panel del dueño (`text/event-stream`), con el pase de línea",
    responses=respuestas_de_linea(MensajeLinea, 401, 403, 404),
)
async def linea_del_panel(
    rid: UUID, request: Request, sesion: AsyncSession = Depends(get_db_session)
) -> Response:
    """Las reglas de `GET /op/eventos`: `hola` con el `ETag` de `mesas-vivo`, `cambio` con cada
    aviso del restaurante, latido tras 25 s de silencio y cierre a los 10 min ± 20 %. Abre
    **sólo** con el pase de línea (401 sin él, vencido o de otra audiencia). El `{rid}` de la ruta
    sólo elige qué cookie manda el navegador (una por restaurante, enmienda del ADR-018 §9): si no
    es el del pase firmado, el mismo 401 que sin pase (con varias cookies del mismo nombre vale la
    que valida, ADR-023 §3); el restaurante sale del pase (regla 5). `fin` con `acceso_revocado` si el
    usuario deja de ser dueño activo del restaurante (en el siguiente aviso o latido, también al
    abrir) y `restaurante_inactivo` si el restaurante cierra. 403 `LINEA_NO_PERMITIDA` para una
    navegación o una petición de otro sitio; 429 `DEMASIADAS_LINEAS` al pasar un tope."""
    sitio = request.headers.get("sec-fetch-site")
    modo = request.headers.get("sec-fetch-mode")
    if (sitio is not None and sitio != "same-origin") or (modo is not None and modo != "cors"):
        raise ErrorCarta("LINEA_NO_PERMITIDA", "La línea de avisos sólo se abre desde la app.", 403)
    pase = pase_linea_de_peticion(request, rid)
    rid = pase.restaurante_id
    observabilidad.etiquetar_restaurante(rid)  # el del pase firmado, no el de la ruta
    version = comanda.version_de_dueno(rid, pase.usuario_id)
    registro = avisos.registro
    # El dueño no cuenta en «2 × personal activo»: sus líneas caben aparte (hasta 3 por
    # identidad y worker), también en un restaurante sin mesas ni personal.
    tope = await registro.tope_del_restaurante(sesion, rid) + avisos.MAX_POR_IDENTIDAD
    linea = registro.abrir(
        registro.restaurante,
        rid,
        restaurante_id=rid,
        identidad=pase.usuario_id,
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


# ---------------------------------------------------------------------------
# Comandas y llamadas (las de `piso.py`)
# ---------------------------------------------------------------------------


@router.post(
    f"{P}/comandas/{{comanda_id}}/atender",
    response_model=ComandaOp,
    summary="Atender una comanda",
    responses=RESPUESTAS,
)
async def atender(
    comanda_id: UUID,
    response: Response,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> ComandaOp:
    """`abierta` → `atendida`, con el dueño como quien atendió (`atendida_por`, AC-13.6)."""
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.atender(
        sesion, dueno.restaurante.id, comanda_id, None, usuario_id=dueno.usuario_id
    )


@router.post(
    f"{P}/comandas/{{comanda_id}}/servir",
    response_model=ComandaOp,
    summary="Marcar una comanda servida",
    responses=RESPUESTAS,
)
async def servir(
    comanda_id: UUID,
    response: Response,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> ComandaOp:
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.servir(
        sesion, dueno.restaurante.id, comanda_id, None, usuario_id=dueno.usuario_id
    )


@router.post(
    f"{P}/llamadas/{{llamada_id}}/atender",
    response_model=LlamadaOp,
    summary="Atender una llamada",
    responses=RESPUESTAS,
)
async def atender_llamada(
    llamada_id: UUID,
    response: Response,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> LlamadaOp:
    response.headers["Cache-Control"] = SIN_CACHE
    return await comanda.atender_llamada(
        sesion, dueno.restaurante.id, llamada_id, None, usuario_id=dueno.usuario_id
    )


# ---------------------------------------------------------------------------
# Ciclo, entrada y correcciones (las de `mesa.py`)
# ---------------------------------------------------------------------------

CON_CERRAR_CUENTAS = guarda_del_dueno("/mesas/{mesa_id}/cuentas/cerrar")
CON_MESA_LIMPIA = guarda_del_dueno("/mesas/{mesa_id}/limpia")
CON_REABRIR = guarda_del_dueno("/mesas/{mesa_id}/reabrir")
CON_LIBERAR = guarda_del_dueno("/mesas/{mesa_id}/liberar")
CON_TODO_BIEN = guarda_del_dueno("/mesas/{mesa_id}/todo-bien")
CON_MANDAR_RONDA = guarda_del_dueno("/mesas/{mesa_id}/mandar-ronda")
CON_ENTRADA = guarda_del_dueno("/mesas/{mesa_id}/entrada")
CON_CERRAR_CUENTA = guarda_del_dueno("/miembros/{miembro_id}/cuenta/cerrar")
CON_REABRIR_CUENTA = guarda_del_dueno("/miembros/{miembro_id}/cuenta/reabrir")
CON_VALIDAR_PAGO = guarda_del_dueno("/miembros/{miembro_id}/pago/validar")
CON_QUITAR = guarda_del_dueno("/miembros/{miembro_id}/quitar")
CON_FLOTANTE = guarda_del_dueno("/miembros/{miembro_id}/flotante")
CON_PASAR_CUENTA = guarda_del_dueno("/miembros/{miembro_id}/pasar-cuenta")
CON_CANCELAR = guarda_del_dueno("/items/{item_id}/cancelar")


@router.post(
    f"{P}/mesas/{{mesa_id}}/cuentas/cerrar",
    response_model=MesaDetalleOp,
    summary="Cerrar las cuentas de toda la mesa (atajo, AC-29.4)",
    responses=RESPUESTAS,
)
async def cerrar_cuentas_de_la_mesa(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_CERRAR_CUENTAS),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.cerrar_cuentas_de_la_mesa(sesion, rid, cuerpo.sesion_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/mesas/{{mesa_id}}/limpia",
    response_model=MesaDetalleOp,
    summary="Mesa limpia: termina la sesión y libera a todos (AC-29.9)",
    responses=RESPUESTAS,
)
async def mesa_limpia(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_MESA_LIMPIA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.mesa_limpia(sesion, rid, cuerpo.sesion_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/mesas/{{mesa_id}}/reabrir",
    response_model=MesaDetalleOp,
    summary="Reabrir la mesa antes de «pagada» (AC-29.11)",
    responses=RESPUESTAS,
)
async def reabrir_mesa(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_REABRIR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.reabrir_mesa(sesion, rid, cuerpo.sesion_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/mesas/{{mesa_id}}/liberar",
    response_model=MesaDetalleOp,
    summary="Liberar la mesa; con cargos, sólo con permiso (AC-29.12)",
    responses=RESPUESTAS,
)
async def liberar(
    mesa_id: UUID,
    cuerpo: LiberarMesa,
    response: Response,
    dueno: DuenoActual = Depends(CON_LIBERAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Con consumo sin pagar o una ronda sin servir, 409 salvo `con_cargos`: el dueño puede todo
    (AC-36.6). Con consumo sin pagar queda «liberada sin pago verificado» (AC-29.12)."""
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.liberar(
        sesion,
        rid,
        cuerpo.sesion_id,
        _autor(dueno),
        con_cargos=cuerpo.con_cargos,
        no_habia_nadie=cuerpo.motivo == "no_habia_nadie",
    )
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/mesas/{{mesa_id}}/todo-bien",
    response_model=MesaDetalleOp,
    summary="«Todo bien con la mesa»: cuenta como acción (AC-30.7)",
    responses=RESPUESTAS,
)
async def todo_bien(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_TODO_BIEN),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await entrada.todo_bien(sesion, rid, cuerpo.sesion_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/mesas/{{mesa_id}}/mandar-ronda",
    response_model=MesaDetalleOp,
    summary="Mandar la ronda sin esperar a quien sigue armando (AC-12.6)",
    responses=RESPUESTAS,
)
async def mandar_ronda(
    mesa_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_MANDAR_RONDA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await ciclo.mandar_ronda(sesion, rid, cuerpo.sesion_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/mesas/{{mesa_id}}/entrada",
    response_model=MesaDetalleOp,
    summary="Cerrar o abrir la entrada de la mesa (AC-33.1)",
    responses=RESPUESTAS,
)
async def cambiar_entrada(
    mesa_id: UUID,
    cuerpo: EntradaMesa,
    response: Response,
    dueno: DuenoActual = Depends(CON_ENTRADA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    await _de_esta_mesa(sesion, rid, mesa_id, cuerpo.sesion_id)
    await entrada.cambiar_entrada(sesion, rid, cuerpo.sesion_id, cuerpo.cerrada, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/miembros/{{miembro_id}}/cuenta/cerrar",
    response_model=MesaDetalleOp,
    summary="Cerrar la cuenta de un comensal por él (AC-31.3)",
    responses=RESPUESTAS,
)
async def cerrar_cuenta(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_CERRAR_CUENTA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await ciclo.cerrar_cuenta_de_comensal(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/miembros/{{miembro_id}}/cuenta/reabrir",
    response_model=MesaDetalleOp,
    summary="Reabrir la cuenta de un comensal (AC-29.11)",
    responses=RESPUESTAS,
)
async def reabrir_cuenta(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_REABRIR_CUENTA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await ciclo.reabrir_cuenta(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/miembros/{{miembro_id}}/pago/validar",
    response_model=MesaDetalleOp,
    summary="Validar el pago; la propina se anota a quien valida (AC-29.8, AC-37.7)",
    responses=RESPUESTAS,
)
async def validar_pago(
    miembro_id: UUID,
    cuerpo: ValidarPago,
    response: Response,
    dueno: DuenoActual = Depends(CON_VALIDAR_PAGO),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """La propina validada queda a nombre del dueño (`pago_validado_por_usuario_id`). 409
    `TOTAL_CAMBIADO` si `total_visto_centavos` ya no es el total a cobrar (AC-29.16)."""
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await ciclo.validar_pago(
        sesion,
        rid,
        cuerpo.sesion_id,
        miembro_id,
        _autor(dueno),
        total_visto_centavos=cuerpo.total_visto_centavos,
    )
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/miembros/{{miembro_id}}/quitar",
    response_model=MesaDetalleOp,
    summary="Quitar a un comensal sin cargos (AC-31.1)",
    responses=RESPUESTAS,
)
async def quitar(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_QUITAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.quitar(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/miembros/{{miembro_id}}/flotante",
    response_model=MesaDetalleOp,
    summary="«Perdió su lugar»: su cuenta queda flotante (AC-31.8)",
    responses=RESPUESTAS,
)
async def flotante(
    miembro_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_FLOTANTE),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.perdio_su_lugar(sesion, rid, cuerpo.sesion_id, miembro_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/miembros/{{miembro_id}}/pasar-cuenta",
    response_model=MesaDetalleOp,
    summary="Pasar la cuenta a otro comensal (AC-31.7)",
    responses=RESPUESTAS,
)
async def pasar_cuenta(
    miembro_id: UUID,
    cuerpo: PasarCuenta,
    response: Response,
    dueno: DuenoActual = Depends(CON_PASAR_CUENTA),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.pasar_cuenta(
        sesion, rid, cuerpo.sesion_id, miembro_id, cuerpo.destino_miembro_id, _autor(dueno)
    )
    return await _detalle(response, sesion, rid, mesa_id)


@router.post(
    f"{P}/items/{{item_id}}/cancelar",
    response_model=MesaDetalleOp,
    summary="Cancelar un ítem que la cocina no empezó (AC-31.5)",
    responses=RESPUESTAS,
)
async def cancelar_item(
    item_id: UUID,
    cuerpo: SobreSesion,
    response: Response,
    dueno: DuenoActual = Depends(CON_CANCELAR),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    rid = dueno.restaurante.id
    mesa_id = await _mesa_de_la_sesion(sesion, rid, cuerpo.sesion_id)
    await correcciones.cancelar_item(sesion, rid, cuerpo.sesion_id, item_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)


# ---------------------------------------------------------------------------
# La llave de la mesa (T-4.23, Spec 004): «Dar entrada» y regresar una mesa marcada
# ---------------------------------------------------------------------------


@router.post(
    f"{P}/mesas/{{mesa_id}}/dar-entrada",
    response_model=LlaveDada,
    status_code=201,
    summary=llave.RESUMEN,
    responses=RESPUESTAS,
)
async def dar_entrada(
    mesa_id: UUID,
    cuerpo: DarEntrada,
    response: Response,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> LlaveDada:
    """La gemela de `POST /op/mesas/{mesa_id}/dar-entrada` desde los pedidos en vivo (AC-42.10):
    las mismas reglas (cerrar primero, la sesión que se ve), con el dueño como quien la da."""
    rid = dueno.restaurante.id
    vista = await llave.sesion_vista_de_la_mesa(sesion, rid, mesa_id, cuerpo)
    dada = await llaves.dar_del_personal(
        sesion, rid, mesa_id, _autor(dueno), cupo=cuerpo.cupo, sesion_vista=vista
    )
    return llave.respuesta_de_llave(dada, response)


@router.post(
    f"{P}/mesas/{{mesa_id}}/regresar",
    response_model=MesaDetalleOp,
    summary="Regresar una mesa marcada con «No había nadie»: sólo el dueño (AC-42.20)",
    responses=RESPUESTAS,
)
async def regresar(
    mesa_id: UUID,
    response: Response,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    sesion: AsyncSession = Depends(get_db_session),
) -> MesaDetalleOp:
    """Quita la marca de «No había nadie»: la mesa vuelve a admitir la ventana de la variante
    cómoda (AC-42.13, AC-42.20). Sólo el dueño (`permisos.ROLES_DUENO`); el personal no tiene
    esta ruta. Sin marca no hace nada."""
    rid = dueno.restaurante.id
    await ciclo.regresar_mesa(sesion, rid, mesa_id, _autor(dueno))
    return await _detalle(response, sesion, rid, mesa_id)
