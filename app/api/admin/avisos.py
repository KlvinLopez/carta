"""Los avisos al teléfono del dueño (T-4.59, US-45, ADR-025 §4).

`router` son las rutas del panel. Los teléfonos son de la **persona**: las que nombran un restaurante lo
usan para comprobar que es su dueña y para decirlo en la de prueba. `router_sin_sesion` son las de la página
de avisos del iPhone y del worker, que no tienen cuenta: pedir un código, «¿sigo conectado?» y el acuse.
Cuentan en el límite por IP de `/admin`, sólo aceptan escrituras de la dirección del panel y contestan lo
mismo ante lo que no existe.

Sin `AVISOS_LLAVE`, **ver los suyos, quitar uno y salir siguen** (al volver la llave, esos teléfonos suenan
otra vez); las demás contestan 503 `AVISOS_NO_DISPONIBLES` y no se guarda nada. La lógica vive en
`app.services.telefonos_dueno`, sin FastAPI.
"""

from __future__ import annotations

from functools import partial
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import DuenoActual, dueno_del_restaurante, operador_actual
from app.api.origen import comprobar_origen_del_panel
from app.api.publico.limites import ip_de_peticion
from app.core import observabilidad
from app.core.errores import ErrorCarta
from app.core.metricas import metricas
from app.core.webpush import Mensajero
from app.db import Usuario, get_db_session
from app.schemas.avisos_dueno import (
    AcuseEntrada,
    AvisosRespuesta,
    CodigoEscrito,
    CodigoRespuesta,
    DestinoNavegador,
    EsteTelefono,
    LlavePublica,
    NumeroEscrito,
    PruebaRespuesta,
    SigoRespuesta,
    SuscripcionNavegador,
    TelefonoRespuesta,
)
from app.schemas.comun import error_503, errores
from app.services import alertas, telefonos_dueno
from app.services.correo_comprobado import Mandador, obtener_mandador
from app.services.telefonos_dueno import DatosDelNavegador, Prueba, Telefono, obtener_mensajero


async def avisos_encendidos(
    mensajero: Mensajero | None = Depends(obtener_mensajero),
) -> Mensajero:
    if mensajero is None:
        raise ErrorCarta(
            "AVISOS_NO_DISPONIBLES", "Por ahora Carta no manda avisos al teléfono.", 503
        )
    return mensajero


APAGADOS = error_503("`AVISOS_NO_DISPONIBLES`: Carta no está mandando avisos al teléfono.")

router = APIRouter(prefix="/avisos")
T = "/{rid}/telefonos"


def _telefono(t: Telefono) -> TelefonoRespuesta:
    return TelefonoRespuesta(
        id=t.id,
        clase=t.clase,  # type: ignore[arg-type]
        estado=t.estado.value,
        conectado_en=t.conectado_en,
        confirmado_en=t.confirmado_en,
    )


def _prueba(p: Prueba) -> PruebaRespuesta:
    return PruebaRespuesta(
        salio=p.salio.value, telefono=_telefono(p.telefono) if p.telefono else None
    )


def _datos(s: SuscripcionNavegador) -> DatosDelNavegador:
    return DatosDelNavegador(s.destino, s.p256dh, s.auth)


@router.get("", response_model=AvisosRespuesta)
async def ver_avisos(
    usuario: Usuario = Depends(operador_actual),
    mensajero: Mensajero | None = Depends(obtener_mensajero),
    sesion: AsyncSession = Depends(get_db_session),
) -> AvisosRespuesta:
    """Los teléfonos de quien pregunta. Con los avisos apagados, `llave_publica` viene nula y sólo se puede
    quitar uno o salir."""
    llave = mensajero.llave if mensajero is not None else None
    telefonos = await telefonos_dueno.mis_telefonos(sesion, llave, usuario.id)
    return AvisosRespuesta(
        llave_publica=llave.publica if llave is not None else None,
        maximo=telefonos_dueno.MAX_TELEFONOS,
        telefonos=[_telefono(t) for t in telefonos],
    )


@router.post(
    T,
    response_model=PruebaRespuesta,
    status_code=status.HTTP_201_CREATED,
    responses={**errores(409), **APAGADOS},
)
async def activar(
    datos: SuscripcionNavegador,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> PruebaRespuesta:
    """«Activar en este teléfono», en un Android (AC-45.8). Le manda la de prueba y queda conectado cuando la
    confirma. 409 `SUSCRIPCION_NO_VALIDA` (la dirección no es de un Android, o no se puede usar: hay que
    suscribirse otra vez) o `DEMASIADOS_TELEFONOS`."""
    return _prueba(
        await telefonos_dueno.activar(
            sesion,
            mensajero,
            usuario_id=dueno.usuario_id,
            restaurante_id=dueno.restaurante.id,
            datos=_datos(datos),
        )
    )


@router.post(f"{T}/codigo", response_model=PruebaRespuesta, responses={**errores(409), **APAGADOS})
async def escribir_codigo(
    datos: CodigoEscrito,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> PruebaRespuesta:
    """El código que enseña el iPhone (AC-45.10): le manda una de prueba con un número. 409
    `CODIGO_NO_VALIDO` o `DEMASIADOS_TELEFONOS`; 429 `DEMASIADOS_INTENTOS`."""
    return _prueba(
        await telefonos_dueno.escribir_codigo(
            sesion,
            mensajero,
            usuario_id=dueno.usuario_id,
            restaurante_id=dueno.restaurante.id,
            codigo=datos.codigo,
        )
    )


@router.post(
    f"{T}/{{telefono_id}}/numero",
    response_model=TelefonoRespuesta,
    responses={**errores(409), **APAGADOS},
)
async def escribir_numero(
    telefono_id: UUID,
    datos: NumeroEscrito,
    tareas: BackgroundTasks,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    mensajero: Mensajero = Depends(avisos_encendidos),
    mandador: Mandador = Depends(obtener_mandador),
    sesion: AsyncSession = Depends(get_db_session),
) -> TelefonoRespuesta:
    """El número que le llegó al iPhone: con él queda conectado (AC-45.10). 409 `NUMERO_INCORRECTO` con
    `detalles.quedan` (en 0 hay que pedir otro código) o `DEMASIADOS_TELEFONOS`."""
    usuario_id = dueno.usuario_id
    telefono, se_conecto = await telefonos_dueno.escribir_numero(
        sesion,
        mensajero.llave,
        usuario_id=usuario_id,
        telefono_id=telefono_id,
        numero=datos.numero,
    )
    if se_conecto:
        _avisar_que_se_conecto(tareas, sesion, mensajero, mandador, usuario_id, telefono_id)
    return _telefono(telefono)


def _avisar_que_se_conecto(
    tareas: BackgroundTasks,
    sesion: AsyncSession,
    mensajero: Mensajero,
    mandador: Mandador,
    usuario_id: UUID,
    telefono_id: UUID,
) -> None:
    # La sesión de la petición sigue abierta mientras corren sus tareas, y ya confirmó: no retiene conexión.
    tareas.add_task(
        telefonos_dueno.en_segundo_plano,
        "avisar que se conectó otro teléfono",
        partial(
            telefonos_dueno.avisar_que_se_conecto,
            sesion,
            mensajero,
            mandador,
            usuario_id=usuario_id,
            telefono_id=telefono_id,
        ),
    )


@router.post(f"{T}/{{telefono_id}}/prueba", response_model=PruebaRespuesta, responses=APAGADOS)
async def mandar_prueba(
    telefono_id: UUID,
    dueno: DuenoActual = Depends(dueno_del_restaurante),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> PruebaRespuesta:
    """«Mandar una de prueba». A uno que espera su número se lo repite y le da otros 10 minutos. No confirma
    ninguna comanda. 429 `DEMASIADOS_INTENTOS` a las 20 en una hora."""
    return _prueba(
        await telefonos_dueno.mandar_prueba(
            sesion,
            mensajero,
            usuario_id=dueno.usuario_id,
            restaurante_id=dueno.restaurante.id,
            telefono_id=telefono_id,
        )
    )


@router.delete("/telefonos/{telefono_id}", status_code=status.HTTP_204_NO_CONTENT)
async def quitar(
    telefono_id: UUID,
    tareas: BackgroundTasks,
    usuario: Usuario = Depends(operador_actual),
    mensajero: Mensajero | None = Depends(obtener_mensajero),
    sesion: AsyncSession = Depends(get_db_session),
) -> None:
    """«Quitar» uno propio. Le llega un último aviso (AC-45.23), si los avisos no están apagados."""
    despedir = await telefonos_dueno.quitar(
        sesion, mensajero, usuario_id=usuario.id, telefono_id=telefono_id
    )
    if despedir and mensajero is not None:
        tareas.add_task(
            telefonos_dueno.en_segundo_plano,
            "despedir a un teléfono",
            partial(telefonos_dueno.avisar_que_se_quito, sesion, mensajero, despedir),
        )


@router.post("/este", response_model=EsteTelefono, responses=APAGADOS)
async def este_telefono(
    datos: DestinoNavegador,
    usuario: Usuario = Depends(operador_actual),
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> EsteTelefono:
    """Si este navegador sigue conectado a esta cuenta (AC-45.24). No cambia nada."""
    telefono_id = await telefonos_dueno.este_telefono(
        sesion, mensajero.llave, datos.destino, usuario.id
    )
    return EsteTelefono(conectado=telefono_id is not None, telefono_id=telefono_id)


@router.post("/salir", status_code=status.HTTP_204_NO_CONTENT)
async def salir(datos: DestinoNavegador, sesion: AsyncSession = Depends(get_db_session)) -> None:
    """Quita este navegador, con cualquier cuenta: «Salir», o entró otra persona (AC-45.21). Contesta lo
    mismo si no estaba."""
    await telefonos_dueno.quitar_este(sesion, datos.destino)


# ============================================================================
# La página de avisos y su worker, sin sesión
# ============================================================================

router_sin_sesion = APIRouter(
    prefix="/avisos",
    tags=["avisos"],
    responses={**errores(400, 403, 408, 413, 422, 429), **APAGADOS},
    dependencies=[Depends(comprobar_origen_del_panel), Depends(avisos_encendidos)],
)


@router_sin_sesion.get("/llave", response_model=LlavePublica)
async def llave(mensajero: Mensajero = Depends(avisos_encendidos)) -> LlavePublica:
    """Con la que se suscribe el navegador. Es pública."""
    return LlavePublica(llave_publica=mensajero.llave.publica)


@router_sin_sesion.post(
    "/codigo",
    response_model=CodigoRespuesta,
    status_code=status.HTTP_201_CREATED,
    responses=errores(409),
)
async def pedir_codigo(
    request: Request,
    datos: SuscripcionNavegador,
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> CodigoRespuesta:
    """El código de un iPhone (AC-45.9): vale 10 minutos y una vez. Todavía no recibe nada. 409
    `DEMASIADOS_CODIGOS` o `SUSCRIPCION_NO_VALIDA`."""
    codigo = await telefonos_dueno.pedir_codigo(
        sesion, mensajero.llave, datos=_datos(datos), ip=ip_de_peticion(request)
    )
    return CodigoRespuesta(codigo=codigo.codigo, vence_en_s=codigo.vence_en_s)


@router_sin_sesion.post("/sigo", response_model=SigoRespuesta)
async def sigo_conectado(
    datos: DestinoNavegador,
    mensajero: Mensajero = Depends(avisos_encendidos),
    sesion: AsyncSession = Depends(get_db_session),
) -> SigoRespuesta:
    """«¿Sigo conectado?» (AC-45.24), con la dirección propia: sí o no, y nada más."""
    return SigoRespuesta(
        conectado=await telefonos_dueno.sigue_conectado(sesion, mensajero.llave, datos.destino)
    )


@router_sin_sesion.post("/acuse", status_code=status.HTTP_204_NO_CONTENT)
async def acuse(
    datos: AcuseEntrada,
    tareas: BackgroundTasks,
    mensajero: Mensajero = Depends(avisos_encendidos),
    mandador: Mandador = Depends(obtener_mandador),
    sesion: AsyncSession = Depends(get_db_session),
) -> None:
    """El teléfono enseñó un aviso. Contesta lo mismo si el acuse no vale."""
    confirmado = await telefonos_dueno.confirmar(sesion, mensajero.llave, datos.acuse)
    if confirmado is None:
        return
    observabilidad.etiquetar_restaurante(confirmado.acuse.restaurante_id)
    acuse = confirmado.acuse
    if acuse.tipo is telefonos_dueno.Tipo.COMANDAS:
        await alertas.anotar_confirmadas(sesion, acuse.restaurante_id, acuse.revisada_en)
        metricas.contar_avisos("dueno", "confirmadas")
    if confirmado.se_conecto:
        _avisar_que_se_conecto(
            tareas,
            sesion,
            mensajero,
            mandador,
            confirmado.usuario_id,
            confirmado.acuse.telefono_id,
        )


__all__ = ["avisos_encendidos", "router", "router_sin_sesion"]
