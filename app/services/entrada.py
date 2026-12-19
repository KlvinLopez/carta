"""Entrada de la mesa (T-3.10, Spec 001: US-29, US-33, US-34, US-38; desde T-4.22, Spec 004:
US-42, la llave de la mesa, ADR-021). Sin FastAPI (regla dura 2).

**Ver no es entrar** (`ver`, AC-42.1–AC-42.3): escanear el QR de una mesa sólo lee: el
restaurante para enseñar su menú, si está en horario y si la cookie es de un miembro de esta
mesa. No crea sesión, miembro, solicitud ni aviso y responde lo mismo en cualquier estado de la
mesa. Un código sin forma válida, revocado, de baja o desconocido es el mismo 404.

**Unirse** (`entrar`), en este orden:

1. **La llave** (`app.services.llaves`): el QR de una llave mete a la mesa de quien la dio, sin
   importar el QR escaneado; las cifras, a la mesa de `codigo` (lectura 1). Lo que no mete a
   nadie responde siempre lo mismo (`CODIGO_INCORRECTO` o `LLAVE_VENCIDA`, AC-42.9).
2. **Una mesa a la vez** (AC-34.1–AC-34.3): si la cookie de invitado es de un comensal que sigue
   en **otra** mesa viva sin pagar, 409 `YA_EN_OTRA_MESA`; nada se crea ni se mueve. Sale al
   unirse, no al escanear (lectura 11), y ya no trae el código de su mesa (A5).
3. **Sesión viva de la mesa**, bloqueada con `FOR NO KEY UPDATE` volviendo a comprobar que sigue
   viva (INV-11 extendida). Un miembro de esta sesión con cookie se **reanuda** siempre
   (AC-01.4), aunque la entrada esté cerrada, la mesa llena, fuera de horario o con la cuenta
   cerrada (AC-29.5, AC-33.1, AC-38.6), sin gastar la llave que traiga.
4. **Persona nueva:** necesita una llave vigente (bloqueada **después** de la sesión, con quien la
   dio comprobado otra vez, `llaves.dador_vigente`) o, en la **variante cómoda** del
   restaurante, la ventana de la mesa nueva (AC-42.13: libre, o abierta hace menos de 20 min y
   sin comanda atendida, sin marca, con la entrada abierta, en horario y bajo el tope por red).
   Si no, 409 `LLAVE_NECESARIA`, siempre igual y sin tomar candados cuando no hay nada que
   reanudar (AC-42.3, AC-42.12). Con la llave: la sesión de la llave tiene que ser la viva; con
   la cuenta de la mesa cerrada, 409 `MESA_CERRANDO_CUENTA` (candado, AC-29.5); en el máximo de
   comensales, 409 `SESION_LLENA` (AC-33.7); con la entrada cerrada sólo vale la llave del
   personal (lectura 8). Fuera de horario la llave vale y la ventana no (AC-42.26). La mesa
   libre se abre con la primera persona que entra (AC-29.1, AC-42.7), que queda como anfitriona.
   Se guardan la vía (cifras, QR o ventana), los minutos que miró el menú quien la abre
   (AC-42.24) y el conteo de la red del local (AC-42.25).

**Nada de fuera llega a una persona** (A14, AC-42.12): desde T-4.22 `entrar` ya no crea
solicitudes de entrada (entrada cerrada, 2 h en rojo, tope por red, fuera de horario) ni el
aviso de la mesa pagada sin limpiar. Lo que todavía las muestra, aprueba y rechaza
(`estado_de_solicitud`, `aprobar`, `rechazar`, `pendientes`, `terminar_solicitudes_de_la_sesion`,
`purgar_solicitudes`) sigue hasta que T-4.26 lo retire.

**Resolver** (`aprobar`, `rechazar`) y **cerrar o abrir la entrada** (`cambiar_entrada`) los
llama el personal (rutas de T-3.11, con el permiso de T-3.13). Todo recurso de otro restaurante
es 404 (regla dura 6).

**Salir de la mesa** (`salir`, AC-34.4): sin cargos validados sin pagar (ítems vigentes de los
que responde en una comanda que la cocina ya atendió) ni platillos vigentes suyos en una comanda
que el personal aún no sirve (`abierta` o `atendida`, enmienda del 6 de diciembre, T-3.24), el
comensal queda `retirado` y libre para otra mesa, y la ronda se vuelve a evaluar bajo el
`FOR UPDATE` de la sesión (si era el último que faltaba, sale la comanda con las órdenes ya
confirmadas, nunca con una sin confirmar); con ellos, 409 `CARGOS_SIN_PAGAR` con el nombre del
restaurante.

**Regenerar el código** conserva la sesión y la entrada cerrada (AC-33.6): la sesión no
depende del código, sólo la mesa (decisión de T-2.1).

**Horario** (`en_horario`, AC-38.1, AC-38.4–AC-38.6): en la zona del restaurante; un tramo que
cierra antes de abrir cierra en la madrugada del día siguiente; sin horario se admite siempre.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotencia
from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado, PaseSolicitud
from app.db.models import (
    ESTADOS_SESION_VIVA,
    AjusteRestaurante,
    AparatoPersonal,
    Comanda,
    ComandaOrden,
    EntradaPorRed,
    ItemOrden,
    LlaveMesa,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OperadorRestaurante,
    OrdenPersonal,
    PersonalRestaurante,
    RepartoCargo,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
)
from app.schemas.horario import DiaSemana, Horario
from app.services import aparatos, estado_mesa, llaves, mesas, orden, tope_entradas
from app.services import sesion as servicio_sesion
from app.services.analitica import hash_ip
from app.services.marcas import nueva_marca
from app.services.permisos import ROLES_DUENO
from app.services.sesion import ESTADOS_MIEMBRO_SIN_LUGAR, Entrada

log = logging.getLogger("carta.entrada")

ESTADOS_CUENTA_CERRADA_MESA = ("cuenta_cerrada", "pagada")
# Libre para otra mesa (AC-34.3): sin lugar en la suya o con su pago validado.
ESTADOS_MIEMBRO_LIBRE = (*ESTADOS_MIEMBRO_SIN_LUGAR, "pagada")
# Un comensal que sigue pidiendo (su cuenta abierta): lo único que un pase caducado suelta.
ESTADOS_MIEMBRO_PIDIENDO = ("activo", "desconectado")
# Una comanda que la cocina ya procesó: sus ítems vigentes son cargos validados (Spec 001 §4).
ESTADOS_COMANDA_VALIDADA = ("atendida", "servida")
# Lo que impide salir (AC-34.4, enmendado el 6 de diciembre, T-3.24): cargos validados sin
# pagar o platillos que el personal aún no sirve. Una comanda `cancelada` no responde por nada.
ESTADOS_COMANDA_IMPIDE_SALIR = ("abierta", "atendida", "servida")
# Tope duro de filas de `miembro_sesion` por sesión, en **todos** los estados (ronda de revisión,
# A1): «entrar → salir» deja un retirado por vuelta y el tope de la mesa no los cuenta.
# [Supuesto: 3 × el máximo de comensales (36 con 12); se ajusta con las filas por sesión, p99,
# del piloto (04 §11, datos por conseguir).]
FACTOR_FILAS_POR_SESION = 3
DIAS: tuple[DiaSemana, ...] = ("lun", "mar", "mie", "jue", "vie", "sab", "dom")
RETENCION_SOLICITUD = timedelta(hours=24)  # 03 §7
LOTE_PURGA = 500
# Espacio del candado consultivo de las solicitudes de un restaurante (no hay otro en Carta).
MAX_MINUTOS_MENU = 120  # AC-42.24


# ---------------------------------------------------------------------------
# Errores
# ---------------------------------------------------------------------------


def _del_restaurante(restaurante: Restaurante) -> dict[str, Any]:
    return {"restaurante": {"nombre": restaurante.nombre, "slug": restaurante.slug}}


def _candado(restaurante: Restaurante) -> ErrorCarta:
    return ErrorCarta(
        "MESA_CERRANDO_CUENTA",
        "Esta mesa está cerrando su cuenta; habla con tu mesero.",
        409,
        _del_restaurante(restaurante),
    )


def _llena(restaurante: Restaurante) -> ErrorCarta:
    return ErrorCarta(
        "SESION_LLENA",
        "Esta mesa está llena; habla con tu mesero.",
        409,
        _del_restaurante(restaurante),
    )


def _solicitud_no_encontrada() -> ErrorCarta:
    return ErrorCarta("SOLICITUD_NO_ENCONTRADA", "No encontramos esta solicitud.", 404)


def _solicitud_vencida() -> ErrorCarta:
    return ErrorCarta("SOLICITUD_VENCIDA", "Esta solicitud ya venció.", 409)


def _sesion_no_vigente() -> ErrorCarta:
    return ErrorCarta(
        "SESION_NO_VIGENTE", "Esa mesa ya cambió; vuelve a abrirla para ver su estado.", 409
    )


# ---------------------------------------------------------------------------
# Horario (AC-38.1, AC-38.4, AC-38.5)
# ---------------------------------------------------------------------------


def _minutos(hora: str) -> int:
    horas, minutos = hora.split(":")
    return int(horas) * 60 + int(minutos)


def en_horario(horarios: dict[str, Any], zona: str, ahora: datetime) -> bool:
    """¿Abierto a esta hora en la zona del restaurante? Sin horario (`{}`), siempre. Un
    horario o una zona ilegibles (el editor de T-3.19 los valida al guardar) admiten, como
    sin horario, y quedan en el log: nunca dejan a nadie fuera por un dato roto."""
    if not horarios:
        return True
    try:
        horario = Horario.model_validate(horarios)
        local = ahora.astimezone(ZoneInfo(zona))
    except (ValueError, KeyError) as error:
        log.warning("horario ilegible; se admite como sin horario (%s)", type(error).__name__)
        return True
    minuto = local.hour * 60 + local.minute
    hoy, ayer = DIAS[local.weekday()], DIAS[(local.weekday() - 1) % 7]
    for tramo in horario.dias.get(hoy, []):
        abre, cierra = _minutos(tramo.abre), _minutos(tramo.cierra)
        if abre <= minuto < cierra or (cierra < abre and minuto >= abre):
            return True
    for tramo in horario.dias.get(ayer, []):
        abre, cierra = _minutos(tramo.abre), _minutos(tramo.cierra)
        if cierra < abre and minuto < cierra:  # la madrugada del tramo de ayer
            return True
    return False


# ---------------------------------------------------------------------------
# Lecturas y candados
# ---------------------------------------------------------------------------


async def _ajustes(sesion: AsyncSession, restaurante_id: UUID) -> AjusteRestaurante:
    """La fila de ajustes (la siembra `tr_restaurante_siembra`); sin ella, los del piloto."""
    ajustes = await sesion.get(AjusteRestaurante, restaurante_id)
    return ajustes or AjusteRestaurante(
        restaurante_id=restaurante_id,
        max_comensales=servicio_sesion.MAX_MIEMBROS,
        solicitudes_por_mesa=5,
        solicitudes_por_restaurante=20,
        vigencia_solicitud_min=10,
    )


async def _id_sesion_viva(sesion: AsyncSession, mesa_id: UUID) -> UUID | None:
    return await sesion.scalar(
        select(SesionGrupal.id).where(
            SesionGrupal.mesa_id == mesa_id, SesionGrupal.estado.in_(ESTADOS_SESION_VIVA)
        )
    )


async def _bloquear_viva(
    sesion: AsyncSession, sesion_id: UUID, *, exclusivo: bool = False
) -> SesionGrupal | None:
    """`FOR NO KEY UPDATE` de la sesión **si sigue viva** (cualquiera de los cuatro estados;
    la condición se reevalúa tras esperar el candado, INV-11). `None` si ya no lo está o si su
    mesa o su restaurante se dieron de baja."""
    return await sesion.scalar(
        select(SesionGrupal)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.id == sesion_id,
            SesionGrupal.estado.in_(ESTADOS_SESION_VIVA),
            Mesa.activa.is_(True),
            Restaurante.activo.is_(True),
        )
        .with_for_update(key_share=not exclusivo, of=SesionGrupal)
        .execution_options(populate_existing=True)
    )


async def _sesion_de_la_mesa(
    sesion: AsyncSession, mesa: Mesa, momento: datetime, *, crear: bool, exclusivo: bool = False
) -> tuple[SesionGrupal | None, bool]:
    """La sesión viva de la mesa, ya bloqueada, y si se acaba de crear. Sin sesión y sin
    `crear`, `(None, False)`. Las vueltas cubren a quien la cierra o la crea a la vez."""
    for _ in range(servicio_sesion.MAX_VUELTAS_ENTRAR):
        creada = False
        sesion_id = await _id_sesion_viva(sesion, mesa.id)
        if sesion_id is None:
            if not crear:
                return None, False
            sesion_id = await servicio_sesion.crear_sesion(sesion, mesa, momento)
            if sesion_id is None:
                continue
            creada = True
        grupal = await _bloquear_viva(sesion, sesion_id, exclusivo=exclusivo)
        if grupal is None:
            log.info("entrar: la sesión %s se cerró mientras entraba; se busca otra", sesion_id)
            continue
        return grupal, creada
    raise servicio_sesion.sesion_cerrada()


async def _sin_lugar_para_otro(
    sesion: AsyncSession, grupal: SesionGrupal, ajustes: AjusteRestaurante
) -> bool:
    """¿La mesa ya no admite a nadie más? En su máximo de comensales en lugar (AC-33.7) o en el
    tope duro de filas de la sesión, contando retirados y flotantes (A1). Con la sesión
    bloqueada."""
    en_lugar, filas = (
        await sesion.execute(
            select(
                func.count().filter(MiembroSesion.estado.not_in(ESTADOS_MIEMBRO_SIN_LUGAR)),
                func.count(),
            ).where(MiembroSesion.sesion_id == grupal.id)
        )
    ).one()
    return bool(
        en_lugar >= ajustes.max_comensales
        or filas >= FACTOR_FILAS_POR_SESION * ajustes.max_comensales
    )


def _marca(
    grupal: SesionGrupal,
    paso: str,
    *,
    miembro_id: UUID | None = None,
    autor: AutorPersonal | None = None,
) -> MarcaCiclo:
    return MarcaCiclo(
        restaurante_id=grupal.restaurante_id,
        sesion_id=grupal.id,
        miembro_id=miembro_id,
        paso=paso,
        autor=autor.tipo if autor else "comensal",
        autor_personal_id=autor.personal_id if autor else None,
        autor_usuario_id=autor.usuario_id if autor else None,
        # `ocurrido_en` lo fija la base (`tr_marca_ciclo_inmutable`, AC-35.1).
    )


async def _hora_de_entrada(sesion: AsyncSession, grupal: SesionGrupal) -> datetime:
    """`unido_en` del miembro nuevo, con la sesión **ya bloqueada** (A1 de la ronda 1 de T-4.27):
    su orden es el orden en que cada quien entró a la mesa, no el orden en que empezó su petición,
    y con él se decide de quién se puede dudar (AC-42.27). Es el reloj leído aquí (de Python, como
    `codigo_revocado_en` de `mesas.py`) o, si no pasa del `unido_en` más alto de la sesión (otro
    worker con el reloj atrasado), ese más 1 µs. Quien entró antes ya confirmó y soltó el candado,
    así que esta lectura lo ve. La `momento` de la petición, aunque una prueba la inyecte, no
    cuenta aquí."""
    hora = servicio_sesion.hora_actual()
    ultima = await sesion.scalar(
        select(func.max(MiembroSesion.unido_en)).where(MiembroSesion.sesion_id == grupal.id)
    )
    if ultima is not None and hora <= ultima:
        return ultima + timedelta(microseconds=1)
    return hora


async def _miembro_nuevo(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    *,
    alias: str | None = None,
) -> MiembroSesion:
    """El miembro nuevo (con la sesión bloqueada y el tope ya comprobado), con su hora de entrada
    (`_hora_de_entrada`) y, si es el primero de la sesión, la marca del primer escaneo (AC-29.1,
    AC-35.1)."""
    miembro = await servicio_sesion.nuevo_miembro(
        sesion, grupal, await _hora_de_entrada(sesion, grupal)
    )
    if alias is not None:
        miembro.alias = alias
    await sesion.flush()
    if miembro.rol == "host":
        sesion.add(_marca(grupal, "primer_escaneo", miembro_id=miembro.id))
    return miembro


# ---------------------------------------------------------------------------
# Pase y estatus (T-3.12, US-30)
# ---------------------------------------------------------------------------


def minutos_para_cerrar_primero(estatus_rojo_min: int, rojo_aprobacion_min: int) -> int:
    """Minutos sin acciones desde los que la mesa lleva «2 h en rojo»: entra en rojo a los
    `estatus_rojo_min` (AC-30.6) y lleva ahí `rojo_aprobacion_min` (2 h en el piloto): con los
    valores del piloto, 40 + 120. Lo publica el piso (`AjustesEstatus.cerrar_primero_min`,
    T-4.23): con eso el teléfono ofrece primero «Liberar» al tocar «Dar entrada» (AC-42.18)."""
    return estatus_rojo_min + rojo_aprobacion_min


async def _dos_horas_en_rojo(
    sesion: AsyncSession, grupal: SesionGrupal, ajustes: AjusteRestaurante, momento: datetime
) -> bool:
    """¿La mesa lleva «2 h en rojo» (`minutos_para_cerrar_primero`)? Nada más mira este reloj
    (AC-30.8). El servidor ya no decide nada con esto (desde T-4.22 escanear no deja solicitudes
    y, con T-4.23, «cerrar primero» una sesión en rojo lo ofrece el teléfono con
    `cerrar_primero_min`, AC-42.18); queda como la definición de la frontera, que prueba
    `test_la_frontera_de_las_dos_horas_en_rojo_es_exacta` contra la misma función que publica el
    piso."""
    ultima = (await servicio_sesion.ultimas_acciones(sesion, [grupal.id])).get(grupal.id)
    if ultima is None:
        return False
    umbral = timedelta(
        minutes=minutos_para_cerrar_primero(ajustes.estatus_rojo_min, ajustes.rojo_aprobacion_min)
    )
    return momento - ultima > umbral


async def _soltar_pase_caducado(
    sesion: AsyncSession, caducado: Invitado | None, grupal: SesionGrupal, momento: datetime
) -> None:
    """Quien vuelve con un pase que pasó 24 h sin usarse entra como persona nueva (AC-30.5).
    Si su miembro de **esta** sesión sigue pidiendo (`activo` o `desconectado`), deja de estar en
    la mesa: `flotante` si responde por algún platillo vigente de una comanda (su cuenta sigue
    contando y el personal la pasa, AC-31.8), `retirado` si no responde por nada (una cuenta
    vacía flotante impediría «mesa limpia» sin nada que cobrar). Lo demás como `salir`: su orden
    confirmada y sin enviar vuelve a `armando`, se reevalúa la ronda y la mesa. Una cuenta
    cerrada o pagada no se toca: ya la lleva el personal. **Exige el `FOR UPDATE` de la
    sesión.** La marca es del sistema. Sólo cuando la persona entra directo (con una solicitud
    no se toca nada, AC-30.9).

    **Límites aceptados (ronda de la maestra):** (C1) renovar el pase no revoca sus copias: una
    copia de la cookie de hace más de 24 h deja flotante (o retirado) a su dueño aunque él la usó
    hace segundos; (C2) dos `entrar` a la vez con el mismo pase caducado crean dos miembros (el
    segundo, fantasma), como dos escaneos sin cookie."""
    if caducado is None or caducado.sesion_id != grupal.id:
        return
    if caducado.restaurante_id != grupal.restaurante_id:
        return
    miembro = await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == caducado.miembro_id, MiembroSesion.sesion_id == grupal.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if miembro is None or miembro.estado not in ESTADOS_MIEMBRO_PIDIENDO:
        return
    if await _lo_que_impide_salir(sesion, miembro.id) is not None:
        miembro.estado = "flotante"
        paso = "comensal_flotante"
    else:
        miembro.estado = "retirado"
        miembro.retirado_en = momento
        paso = "comensal_retirado"
    sesion.add(nueva_marca(grupal, paso, miembro_id=miembro.id, sistema=True))
    grupal.ultima_actividad_en = momento
    await sesion.execute(
        update(OrdenPersonal)
        .where(
            OrdenPersonal.miembro_id == miembro.id,
            OrdenPersonal.sesion_id == grupal.id,
            OrdenPersonal.estado == "confirmada",
        )
        .values(estado="armando", bloqueada=False, confirmada_en=None)
        .execution_options(synchronize_session=False)
    )
    await sesion.flush()
    await orden.enviar_si_todos_listos(sesion, grupal, ahora=momento)
    await estado_mesa.evaluar_mesa(sesion, grupal, momento, None)


async def todo_bien(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> datetime:
    """«Todo bien con la mesa» (AC-30.7): el personal la revisó y cuenta como una acción; el
    estatus vuelve a verde y el recordatorio se reinicia (los calcula el teléfono). Deja la
    marca `todo_bien` con su autor y resuelve los «No lo conozco» pendientes de la mesa (T-4.23:
    el personal decidió que todos se quedan). 404 si la sesión es de otro restaurante o no existe; 409
    `SESION_NO_VIGENTE` si ya no es la viva. Devuelve la hora de la última acción. Confirma.
    La ruta del personal la monta T-3.11."""
    momento = ahora or servicio_sesion.hora_actual()
    try:
        propia = await sesion.scalar(
            select(SesionGrupal.id).where(
                SesionGrupal.id == sesion_id, SesionGrupal.restaurante_id == restaurante_id
            )
        )
        if propia is None:
            raise ErrorCarta("SESION_NO_ENCONTRADA", "No encontramos esa mesa.", 404)
        grupal = await _bloquear_viva(sesion, sesion_id)
        if grupal is None:
            raise _sesion_no_vigente()
        if not await autor_activo(sesion, restaurante_id, autor):
            raise _mesa_no_encontrada()
        sesion.add(_marca(grupal, "todo_bien", autor=autor))
        grupal.ultima_actividad_en = momento
        # El personal fue y decidió que todos se quedan: los «No lo conozco» pendientes dejan de
        # salir (T-4.23, AC-42.16).
        await servicio_sesion.resolver_dudas(sesion, grupal.id)
        await sesion.flush()
        ultima = (await servicio_sesion.ultimas_acciones(sesion, [grupal.id]))[grupal.id]
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    servicio_sesion.cache_estados.invalidar(sesion_id)
    return ultima


# ---------------------------------------------------------------------------
# Ver la mesa (AC-42.1–AC-42.3): no escribe nada
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MesaVista:
    """Lo que ve quien escanea el QR de una mesa (`ver`): el menú del restaurante y nada del
    estado de la mesa (AC-42.3). `soy_comensal` sólo es verdadero para la cookie de un miembro que
    sigue en la sesión viva de **esta** mesa: es la de su dueño, que ya la conoce."""

    mesa: Mesa
    restaurante: Restaurante
    abierto: bool
    soy_comensal: bool


async def _mesa_del_codigo(sesion: AsyncSession, codigo: str) -> tuple[Mesa, Restaurante]:
    """La mesa activa del código y su restaurante; si no, el mismo 404 de siempre (AC-01.3)."""
    if not servicio_sesion.FORMA_CODIGO.fullmatch(codigo):
        raise servicio_sesion.no_encontrada()
    mesa = await mesas.mesa_por_codigo(sesion, codigo)
    if mesa is None:
        raise servicio_sesion.no_encontrada()
    restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
    if restaurante is None:  # la FK lo impide; por si acaso, el mismo 404
        raise servicio_sesion.no_encontrada()
    return mesa, restaurante


async def ver(
    sesion: AsyncSession,
    codigo: str,
    invitado: Invitado | None = None,
    *,
    ahora: datetime | None = None,
) -> MesaVista:
    """Escanear el QR de una mesa (AC-42.1): sólo lee. No abre la mesa, no crea sesión,
    miembro, solicitud ni aviso, no bloquea nada y responde lo mismo con la mesa libre, abierta,
    con la cuenta cerrada o con una llave en curso (AC-42.3). Fuera de horario dice `abierto =
    false` para que el teléfono muestre «estamos cerrados» con el menú (AC-42.26)."""
    momento = ahora or servicio_sesion.hora_actual()
    mesa, restaurante = await _mesa_del_codigo(sesion, codigo)
    soy_comensal = False
    if invitado is not None and invitado.restaurante_id == mesa.restaurante_id:
        soy_comensal = (
            await sesion.scalar(
                select(MiembroSesion.id)
                .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
                .where(
                    MiembroSesion.id == invitado.miembro_id,
                    MiembroSesion.sesion_id == invitado.sesion_id,
                    MiembroSesion.estado.not_in(ESTADOS_MIEMBRO_SIN_LUGAR),
                    SesionGrupal.mesa_id == mesa.id,
                    SesionGrupal.estado.in_(ESTADOS_SESION_VIVA),
                )
            )
        ) is not None
    abierto = en_horario(restaurante.horarios, restaurante.zona_horaria, momento)
    return MesaVista(mesa, restaurante, abierto, soy_comensal)


# ---------------------------------------------------------------------------
# Unirse (AC-29.1, AC-29.5, AC-33.7, AC-34.1–AC-34.3, AC-42.6–AC-42.9, AC-42.12–AC-42.14,
# AC-42.23–AC-42.26)
# ---------------------------------------------------------------------------


def _pase_aprobado(solicitud: SolicitudEntrada | None) -> Invitado | None:
    """El invitado que crea una solicitud aprobada (su miembro y su sesión), o `None`."""
    if solicitud is None or solicitud.estado != "aprobada":
        return None
    if solicitud.miembro_id is None or solicitud.sesion_id is None:
        return None
    return Invitado(solicitud.miembro_id, solicitud.sesion_id, solicitud.restaurante_id)


async def _no_esta_en_otra_mesa(
    sesion: AsyncSession, invitado: Invitado | None, mesa: Mesa
) -> None:
    """409 `YA_EN_OTRA_MESA` si la cookie de invitado es de un comensal que sigue en otra mesa
    viva sin pagar (AC-34.1). Sale **al unirse**, nunca al escanear (lectura 11 de la Spec 004):
    escanear otra mesa sólo enseña su menú. `puede_cambiarse` es una pista para «Cambiarme a
    esta mesa» (sólo lectura y sin candados, T-4.16; `salir` decide de verdad) y «Seguir en la
    mesa N» vuelve con el pase (A5): el 409 ya no trae el código de la mesa, que dejó de ser una
    credencial."""
    if invitado is None:
        return
    fila = (
        await sesion.execute(
            select(Mesa.numero, Restaurante.nombre, Restaurante.slug)
            .select_from(MiembroSesion)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
            .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
            .where(
                MiembroSesion.id == invitado.miembro_id,
                MiembroSesion.sesion_id == invitado.sesion_id,
                SesionGrupal.restaurante_id == invitado.restaurante_id,
                SesionGrupal.estado.in_(ESTADOS_SESION_VIVA),
                SesionGrupal.mesa_id != mesa.id,
                MiembroSesion.estado.not_in(ESTADOS_MIEMBRO_LIBRE),
                Mesa.activa.is_(True),
                Restaurante.activo.is_(True),
            )
        )
    ).first()
    if fila is None:
        return
    numero, nombre, slug = fila
    puede_cambiarse = (
        await _lo_que_impide_salir(sesion, invitado.miembro_id, bloquear=False) is None
    )
    raise ErrorCarta(
        "YA_EN_OTRA_MESA",
        f"Ya estás en la mesa {numero} de {nombre}.",
        409,
        {
            "mesa_numero": numero,
            "restaurante": {"nombre": nombre, "slug": slug},
            "puede_cambiarse": puede_cambiarse,
            "puede_llamar": True,
        },
    )


async def _miembro_en_lugar(
    sesion: AsyncSession, candidato: Invitado | None, grupal: SesionGrupal
) -> MiembroSesion | None:
    """El miembro del candidato si es de **esta** sesión y sigue en la mesa (compara miembro y
    sesión, nunca sólo la sesión: A3)."""
    if candidato is None or candidato.sesion_id != grupal.id:
        return None
    return await sesion.scalar(
        select(MiembroSesion).where(
            MiembroSesion.id == candidato.miembro_id,
            MiembroSesion.sesion_id == grupal.id,
            MiembroSesion.estado.not_in(ESTADOS_MIEMBRO_SIN_LUGAR),
        )
    )


async def _ventana_abierta(sesion: AsyncSession, grupal: SesionGrupal, momento: datetime) -> bool:
    """¿La mesa sigue «nueva» para la variante cómoda (AC-42.13)? Abierta hace menos de
    `llaves.VENTANA_COMODA`, todavía pidiendo, sin la entrada cerrada y sin ninguna comanda que
    el personal ya atendió. Con la sesión bloqueada."""
    if grupal.estado not in servicio_sesion.ESTADOS_ABIERTOS or grupal.entrada_cerrada:
        return False
    if momento - grupal.inicio >= llaves.VENTANA_COMODA:
        return False
    atendida = await sesion.scalar(
        select(Comanda.id)
        .where(Comanda.sesion_id == grupal.id, Comanda.estado.in_(ESTADOS_COMANDA_VALIDADA))
        .limit(1)
    )
    return atendida is None


async def _mesa_marcada(sesion: AsyncSession, mesa_id: UUID) -> bool:
    """¿La mesa está marcada con «No había nadie» (AC-42.20)? Una sentencia nueva, sin candado
    (READ COMMITTED: ve lo que confirmó quien tenía la sesión)."""
    marcada = await sesion.scalar(select(Mesa.marcada_en).where(Mesa.id == mesa_id))
    return marcada is not None


def _minutos_menu(minutos: int | None) -> int | None:
    """AC-42.24: lo que dice el teléfono, acotado a [0, 120]."""
    if minutos is None:
        return None
    return max(0, min(int(minutos), MAX_MINUTOS_MENU))


async def _contar_red(
    sesion: AsyncSession, restaurante: Restaurante, red: str | None, momento: datetime
) -> None:
    """AC-42.25 (lectura 10): suma una persona unida al día del restaurante y, si su red pública
    es la de alguno de sus aparatos autorizados (comparada por la huella del día, nunca por la
    dirección), una desde el local. `red` es `None` sin una IP confiable (cubo `DIRECTO`)."""
    desde_el_local = 0
    if red is not None:
        # La sal de `hash_ip` cambia con el día UTC (a las 18:00 en México): el aparato pudo
        # guardar su huella con la sal de ayer y no renovarla hasta 5 min después (I9 de la
        # ronda 1). Se compara con las dos.
        hoy = momento.astimezone(UTC).date()
        huellas = [hash_ip(red, dia=hoy), hash_ip(red, dia=hoy - timedelta(days=1))]
        encontrado = await sesion.scalar(
            select(AparatoPersonal.id)
            .where(
                AparatoPersonal.restaurante_id == restaurante.id,
                AparatoPersonal.red_hash.in_(huellas),
                AparatoPersonal.activo.is_(True),
                AparatoPersonal.ultimo_uso_en > func.clock_timestamp() - aparatos.SIN_USO,
            )
            .limit(1)
        )
        desde_el_local = int(encontrado is not None)
    try:
        dia = momento.astimezone(ZoneInfo(restaurante.zona_horaria)).date()
    except (ValueError, KeyError):
        dia = momento.astimezone(UTC).date()
    nueva = pg_insert(EntradaPorRed).values(
        restaurante_id=restaurante.id, dia=dia, unidos=1, desde_el_local=desde_el_local
    )
    await sesion.execute(
        nueva.on_conflict_do_update(
            index_elements=[EntradaPorRed.restaurante_id, EntradaPorRed.dia],
            set_={
                "unidos": EntradaPorRed.unidos + 1,
                "desde_el_local": EntradaPorRed.desde_el_local + nueva.excluded.desde_el_local,
            },
        )
    )


OPERACION_UNIRSE = "unirse"


def _ambito_de_la_repeticion(base: UUID, clave: str) -> str:
    """El ámbito de una `Idempotency-Key` de unirse (I1 de la ronda 1). Todavía no hay miembro
    al que atarla: se ata a la llave usada (o a la mesa, en la ventana de la variante cómoda) y a
    la propia clave, así que cada intento tiene su ámbito y el recorte a
    `idempotencia.MAX_CLAVES_POR_AMBITO` no borra el de otra persona que entró con la misma
    llave. Sólo la repite quien tiene la llave **y** la clave de ese intento."""
    return idempotencia.ambito(OPERACION_UNIRSE, uuid5(base, idempotencia.huella(clave)))


async def _repeticion(
    sesion: AsyncSession,
    ambito_: str | None,
    clave: str | None,
    mesa: Mesa,
    restaurante: Restaurante,
) -> Entrada | None:
    """La entrada que ya hizo este intento (misma clave), si su miembro sigue en la mesa de una
    sesión viva: se devuelve tal cual, sin gastar otro lugar, y la ruta vuelve a emitir el pase
    de ese miembro. Si ya no está, `None` y la petición sigue como nueva."""
    if ambito_ is None or clave is None:
        return None
    guardada = await idempotencia.buscar(sesion, ambito_, clave)
    if guardada is None:
        return None
    try:
        sesion_id = UUID(str(guardada.respuesta["sesion_id"]))
        miembro_id = UUID(str(guardada.respuesta["miembro_id"]))
        no_subieron = tuple(UUID(str(x)) for x in guardada.respuesta.get("no_subieron", []))
    except (KeyError, TypeError, ValueError):
        return None
    grupal = await sesion.scalar(
        select(SesionGrupal).where(
            SesionGrupal.id == sesion_id,
            SesionGrupal.mesa_id == mesa.id,
            SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
        )
    )
    if grupal is None:
        return None
    miembro = await sesion.scalar(
        select(MiembroSesion).where(
            MiembroSesion.id == miembro_id,
            MiembroSesion.sesion_id == grupal.id,
            MiembroSesion.estado.not_in(ESTADOS_MIEMBRO_SIN_LUGAR),
        )
    )
    if miembro is None:
        return None
    return Entrada(
        grupal, miembro, mesa, restaurante, reanudada=True, no_subieron=no_subieron, repetida=True
    )


async def _de_esta_mesa(sesion: AsyncSession, invitado: Invitado | None, mesa: Mesa) -> bool:
    """¿La cookie es de una sesión viva de **esta** mesa? Sin candado: sólo decide si vale la
    pena tomar el de la sesión para reanudar (M2 de la ronda 1; AC-42.12: sin nada que reanudar,
    ningún candado)."""
    if invitado is None or invitado.restaurante_id != mesa.restaurante_id:
        return False
    encontrada = await sesion.scalar(
        select(SesionGrupal.id).where(
            SesionGrupal.id == invitado.sesion_id,
            SesionGrupal.mesa_id == mesa.id,
            SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
        )
    )
    return encontrada is not None


async def entrar(
    sesion: AsyncSession,
    codigo: str | None,
    invitado: Invitado | None = None,
    *,
    cifras: str | None = None,
    llave: str | None = None,
    caducado: Invitado | None = None,
    cubo: str | None = None,
    red: str | None = None,
    minutos_menu: int | None = None,
    armados: Sequence[orden.Armado] = (),
    clave: str | None = None,
    ahora: datetime | None = None,
) -> Entrada:
    """Unirse a la mesa (Spec 004): el miembro nuevo o el reanudado; si no, un `ErrorCarta`
    sin haber creado nada. Confirma lo que crea. Nunca crea solicitudes ni avisos (A14).

    El orden importa (ronda 1 de la revisión):

    1. La mesa: la de la llave del QR (`llave`, en cualquier estado: vale sin importar el QR
       escaneado, AC-42.6) o la del `codigo` escaneado.
    2. Una mesa a la vez (AC-34.1), antes de tocar ninguna llave.
    3. **Reanudar** (AC-01.4): quien ya está dentro de esta mesa reanuda aunque traiga una llave
       que ya no vale, sin gastarla ni contar un intento de cifras (I2).
    4. **La repetición** del mismo intento (`clave`, la `Idempotency-Key`; I1): devuelve la
       misma entrada sin gastar otro lugar.
    5. La llave: `llave` o `cifras` (contra las llaves de la mesa de `codigo`, lectura 1); sin
       ninguna, sólo la ventana de la variante cómoda (AC-42.13); si no, 409
       `LLAVE_NECESARIA`.
    6. La sesión, la llave bloqueada, quien la dio y las reglas de la mesa; el miembro nuevo y
       lo `armados` que subió, en **una** transacción (B1, I5).

    - `caducado` es lo que afirma un pase con la firma buena que pasó 24 h sin usarse (AC-30.5):
      si su miembro sigue pidiendo en esta mesa y la persona se **une** (con llave o por la
      ventana), su cuenta queda flotante (o retirado) y entra como nueva; sin unirse no se toca
      nada (AC-30.9, reescrito).
    - `cubo` es el cubo de IP de la petición, para el tope de personas nuevas por red y mesa,
      que ahora sólo cierra la ventana de la variante cómoda (AC-33.9, reescrito); `red`, el
      mismo cubo si es una IP confiable, para el conteo de la red del local (AC-42.25).
    - `minutos_menu`: lo que el teléfono dice que miró el menú; se guarda si abre la mesa."""
    momento = ahora or servicio_sesion.hora_actual()
    candidata: LlaveMesa | None = None
    if llave is not None:
        candidata = await llaves.de_token(sesion, llave)
        if candidata is None:
            raise llaves.llave_vencida()
        mesa = await sesion.scalar(
            select(Mesa)
            .join(Restaurante, Restaurante.id == Mesa.restaurante_id)
            .where(
                Mesa.id == candidata.mesa_id, Mesa.activa.is_(True), Restaurante.activo.is_(True)
            )
        )
        if mesa is None:
            raise llaves.llave_vencida()
        restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
        assert restaurante is not None
    else:
        if codigo is None:
            raise servicio_sesion.no_encontrada()
        mesa, restaurante = await _mesa_del_codigo(sesion, codigo)
    try:
        await _no_esta_en_otra_mesa(sesion, invitado, mesa)
        return await _entrar(
            sesion,
            mesa,
            restaurante,
            invitado,
            llave,
            candidata,
            cifras,
            caducado,
            cubo,
            red,
            minutos_menu,
            armados,
            clave,
            momento,
        )
    except ErrorCarta:
        await sesion.rollback()  # suelta los candados; los detalles ya se armaron
        raise


async def _entrar(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    invitado: Invitado | None,
    llave: str | None,
    candidata: LlaveMesa | None,
    cifras: str | None,
    caducado: Invitado | None,
    cubo: str | None,
    red: str | None,
    minutos_menu: int | None,
    armados: Sequence[orden.Armado],
    clave: str | None,
    momento: datetime,
) -> Entrada:
    abierto = en_horario(restaurante.horarios, restaurante.zona_horaria, momento)
    con_llave = llave is not None or cifras is not None
    # La ventana de la variante cómoda (AC-42.13): nunca fuera de horario (AC-42.26) ni con la
    # mesa marcada (AC-42.20). Lo que depende de la sesión se decide con ella bloqueada.
    ventana = (
        not con_llave
        and restaurante.variante_entrada == "comoda"
        and abierto
        and mesa.marcada_en is None
    )
    puede_reanudar = await _de_esta_mesa(sesion, invitado, mesa)
    if not con_llave and not ventana and not puede_reanudar:
        # Sin llave, sin ventana y sin nada que reanudar: la misma respuesta en cualquier estado
        # de la mesa y sin tomar ningún candado (AC-42.3, AC-42.12).
        raise llaves.llave_necesaria(restaurante)
    # Un pase caducado de esta mesa puede soltar a su miembro y completar la ronda de los demás
    # (`orden.enviar_si_todos_listos` exige el `FOR UPDATE` de la sesión): se toma desde ya.
    exclusivo = caducado is not None
    grupal: SesionGrupal | None = None
    if puede_reanudar:
        # Reanudar (AC-01.4), decidido con la sesión viva en la mano (A3): siempre, aunque la
        # mesa esté cerrada, llena o fuera de horario, y **antes** de mirar la llave que traiga
        # (I2): ni se gasta ni cuenta un intento de cifras.
        grupal, _ = await _sesion_de_la_mesa(
            sesion, mesa, momento, crear=False, exclusivo=exclusivo
        )
        if grupal is not None:
            miembro = await _miembro_en_lugar(sesion, invitado, grupal)
            if miembro is not None:
                # Reanudar mueve `ultima_actividad_en` pero no una acción de la mesa: no
                # mueve su estatus ni despierta a nadie (T-3.12, migración `0006`).
                await servicio_sesion.mover_actividad_sin_accion(sesion, grupal, momento)
                await sesion.commit()
                servicio_sesion.cache_estados.invalidar(grupal.id)
                return Entrada(grupal, miembro, mesa, restaurante, reanudada=True)

    # La repetición de este intento (I1): antes de validar la llave, que la primera vez pudo
    # gastar su último lugar.
    base: UUID | None = None
    if candidata is None and cifras is not None:
        candidata = await llaves.reciente_por_cifras(sesion, mesa, cifras)
    if candidata is not None:
        base = candidata.id
    elif ventana:
        base = mesa.id
    ambito_ = _ambito_de_la_repeticion(base, clave) if base is not None and clave else None
    repetida = await _repeticion(sesion, ambito_, clave, mesa, restaurante)
    if repetida is not None:
        if sesion.in_transaction():
            await sesion.commit()  # suelta el candado de la sesión, si se tomó
        return repetida

    usada: LlaveMesa | None = None
    via: llaves.Via | None = None
    if llave is not None:
        usada, via = await llaves.por_token(sesion, llave), "qr"
    elif cifras is not None:
        usada, via = await llaves.por_cifras(sesion, mesa, cifras), "cifras"  # confirma un fallo
    if usada is None and not ventana:
        raise llaves.llave_necesaria(restaurante)
    ajustes = await _ajustes(sesion, restaurante.id)
    if grupal is None:
        grupal, _ = await _sesion_de_la_mesa(
            sesion, mesa, momento, crear=False, exclusivo=exclusivo
        )
    if usada is None and grupal is not None and not await _ventana_abierta(sesion, grupal, momento):
        raise llaves.llave_necesaria(restaurante)
    creada = False
    if grupal is None:
        # La mesa libre se abre aquí (AC-29.1). Con una llave, **antes** de bloquearla: dos
        # personas con la misma llave y la mesa libre se encuentran en la misma sesión (la
        # segunda espera a la primera en el índice de INV-1 y relee la suya). Si después la llave
        # no vale, el `rollback()` deshace la sesión (I4).
        grupal, creada = await _sesion_de_la_mesa(
            sesion, mesa, momento, crear=True, exclusivo=exclusivo
        )
        assert grupal is not None  # con `crear` la crea o lanza 410
        if not creada and usada is None and not await _ventana_abierta(sesion, grupal, momento):
            raise llaves.llave_necesaria(restaurante)  # otra persona la abrió a la vez
    if usada is not None:
        assert via is not None
        # La llave, **después** del candado de la sesión y decidida con su fila bloqueada.
        bloqueada = await llaves.bloquear_vigente(sesion, usada.id, via)
        if bloqueada is None:
            raise llaves.no_vale(via)
        usada = bloqueada
        if usada.sesion_id is not None and usada.sesion_id != grupal.id:
            raise llaves.no_vale(via)  # la sesión para la que se dio ya se cerró
        if not await llaves.dador_vigente(sesion, usada, grupal):
            raise llaves.no_vale(via)
    if usada is None and await _mesa_marcada(sesion, mesa.id):
        # La marca se vuelve a leer después del candado de la sesión (nota 4 de la ronda de
        # T-4.22, T-4.23): «Liberar» con «No había nadie» marca la mesa en la misma transacción
        # que cierra la sesión que esta entrada esperaba; la lectura del principio ya es vieja.
        raise llaves.llave_necesaria(restaurante)
    if grupal.estado in ESTADOS_CUENTA_CERRADA_MESA:
        raise _candado(restaurante)  # AC-29.5, AC-42.7: sólo lo ve quien trae una llave válida
    if grupal.entrada_cerrada and (usada is None or usada.dada_por == "comensal"):
        # Con la entrada cerrada sólo la llave del personal mete a alguien (lectura 8).
        raise llaves.llave_necesaria(restaurante) if usada is None else llaves.no_vale(via or "qr")
    # Tope de personas nuevas por red y mesa (AC-33.9, reescrito): sólo cierra la ventana de
    # la variante cómoda; con una llave nadie queda fuera por él (AC-42.12). Quien abre la mesa
    # no cuenta. Comprobar y anotar son una sola llamada sin `await`; si la entrada no crea a
    # nadie, la reserva se devuelve.
    reserva: tope_entradas.Reserva | None = None
    if usada is None and cubo is not None and not creada:
        reserva = tope_entradas.tope.reservar(cubo, mesa.id)
        if reserva is None:
            raise llaves.llave_necesaria(restaurante)
    try:
        return await _persona_nueva(
            sesion,
            mesa,
            restaurante,
            grupal,
            usada,
            via,
            caducado,
            red,
            _minutos_menu(minutos_menu) if creada else None,
            ajustes,
            armados,
            (ambito_, clave) if ambito_ is not None and clave is not None else None,
            momento,
        )
    except BaseException:
        if reserva is not None:
            tope_entradas.tope.soltar(reserva)
        raise


async def _persona_nueva(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    grupal: SesionGrupal,
    usada: LlaveMesa | None,
    via: llaves.Via | None,
    caducado: Invitado | None,
    red: str | None,
    minutos_menu: int | None,
    ajustes: AjusteRestaurante,
    armados: Sequence[orden.Armado],
    repeticion: tuple[str, str] | None,
    momento: datetime,
) -> Entrada:
    """La persona se une con todo ya decidido: el miembro nuevo, la llave descontada, el conteo
    de la red, lo armado y la clave de la repetición, en **una** transacción (B1, I5): una
    entrada confirmada siempre llega con su pase, y un ítem que no sube no la deshace."""
    # Pase caducado de un miembro de esta mesa (AC-30.5): antes de contar lugares, porque
    # soltarlo libera el suyo. Si con eso la mesa avanzó a «cuenta cerrada», el candado deshace
    # todo.
    await _soltar_pase_caducado(sesion, caducado, grupal, momento)
    if grupal.estado in ESTADOS_CUENTA_CERRADA_MESA:
        raise _candado(restaurante)
    if await _sin_lugar_para_otro(sesion, grupal, ajustes):
        raise _llena(restaurante)
    miembro = await _miembro_nuevo(sesion, grupal)
    miembro.via_entrada = via or "ventana"
    if miembro.rol == "host":
        miembro.minutos_menu = minutos_menu
    if usada is not None:
        assert via is not None
        llaves.consumir(usada, via, grupal.id)
    grupal.ultima_actividad_en = momento
    await _contar_red(sesion, restaurante, red, momento)
    await sesion.flush()
    no_subieron = await orden.subir_lo_armado(
        sesion, orden.Contexto(grupal, miembro), armados, ahora=momento
    )
    if repeticion is not None:
        await idempotencia.guardar(
            sesion,
            repeticion[0],
            repeticion[1],
            200,
            {
                "sesion_id": str(grupal.id),
                "miembro_id": str(miembro.id),
                "no_subieron": [str(x) for x in no_subieron],
            },
        )
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(grupal.id)
    return Entrada(
        grupal, miembro, mesa, restaurante, reanudada=False, no_subieron=tuple(no_subieron)
    )


async def terminar_solicitudes_de_la_sesion(
    sesion: AsyncSession, grupal: SesionGrupal, momento: datetime, autor: AutorPersonal
) -> int:
    """El personal cierra la sesión («Liberar» o «Mesa limpia», AC-33.11): las solicitudes
    `pendiente` **de esa sesión** que siguen en plazo quedan `vencida` con `cierre =
    'mesa_liberada'`, a nombre de quien cerró. Quien pidió lee «La mesa ya está libre» y entra a
    una sesión nueva con un escaneo normal; el personal deja de verlas.

    Corre dentro de la transacción de `ciclo._terminar`, que ya tiene la sesión `FOR UPDATE`:
    el `UPDATE` bloquea las solicitudes **después** de la sesión. Es el orden de todo lo que
    bloquea una solicitud y después toca su sesión: `entrar` y `aprobar` (la sesión viva y
    después la solicitud) y `rechazar` (`FOR KEY SHARE` de la sesión de la solicitud antes de
    bloquearla). Las de otra sesión (y las de una mesa libre, sin `sesion_id`) no cambian; las
    que ya pasaron su plazo las marca `purgar_solicitudes`, porque esa persona ya leyó «venció».

    La hora: `momento` se tomó antes del candado, y una solicitud que `entrar` confirmó
    mientras este cierre esperaba la sesión puede ser más nueva; `resuelta_en` nunca queda antes
    de `creada_en` (como en `aprobar`). Devuelve cuántas terminó."""
    resultado = await sesion.execute(
        update(SolicitudEntrada)
        .where(
            SolicitudEntrada.sesion_id == grupal.id,
            # Defensa en profundidad: INV-10 (FK compuesta) ya ata la sesión a su restaurante.
            SolicitudEntrada.restaurante_id == grupal.restaurante_id,
            SolicitudEntrada.estado == "pendiente",
            SolicitudEntrada.vence_en > momento,
        )
        .values(
            estado="vencida",
            cierre="mesa_liberada",
            resuelta_en=func.greatest(momento, SolicitudEntrada.creada_en),
            resuelta_por_personal_id=autor.personal_id,
            resuelta_por_usuario_id=autor.usuario_id,
        )
        .execution_options(synchronize_session=False)
    )
    return int(getattr(resultado, "rowcount", 0) or 0)


# ---------------------------------------------------------------------------
# Estado de una solicitud (`GET /p/solicitud`)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EstadoSolicitud:
    solicitud: SolicitudEntrada
    estado: str  # el de la fila, o `vencida` si sigue pendiente después de `vence_en`
    mesa_numero: int
    restaurante: Restaurante
    # El miembro de la solicitud aprobada sigue en la mesa y su sesión sigue viva.
    miembro_vigente: bool = False

    @property
    def invitado(self) -> Invitado | None:
        """Aprobada: el pase de invitado del miembro que se creó al aprobarla, **sólo** si ese
        miembro sigue en la mesa y su sesión viva (A2: a un retirado, o con la mesa ya
        cerrada, no se le vuelve a emitir). El cuerpo puede seguir diciendo `aprobada`."""
        if self.estado != "aprobada" or not self.miembro_vigente:
            return None
        return _pase_aprobado(self.solicitud)


async def estado_de_solicitud(
    sesion: AsyncSession, pase: PaseSolicitud | None, *, ahora: datetime | None = None
) -> EstadoSolicitud:
    """El estado de la solicitud de la cookie; 404 sin cookie válida, con la de otra solicitud
    (su mesa no coincide), o si la mesa o el restaurante se dieron de baja. Sólo lee."""
    if pase is None:
        raise _solicitud_no_encontrada()
    fila = (
        await sesion.execute(
            select(SolicitudEntrada, Mesa.numero, Restaurante)
            .join(Mesa, Mesa.id == SolicitudEntrada.mesa_id)
            .join(Restaurante, Restaurante.id == SolicitudEntrada.restaurante_id)
            .where(
                SolicitudEntrada.id == pase.solicitud_id,
                SolicitudEntrada.mesa_id == pase.mesa_id,
                Mesa.activa.is_(True),
                Restaurante.activo.is_(True),
            )
        )
    ).first()
    if fila is None:
        raise _solicitud_no_encontrada()
    solicitud, numero, restaurante = fila
    momento = ahora or servicio_sesion.hora_actual()
    estado = solicitud.estado
    if estado == "pendiente" and solicitud.vence_en <= momento:
        estado = "vencida"
    vigente = False
    aprobado = _pase_aprobado(solicitud)
    if aprobado is not None:
        vigente = (
            await sesion.scalar(
                select(MiembroSesion.id)
                .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
                .where(
                    MiembroSesion.id == aprobado.miembro_id,
                    MiembroSesion.sesion_id == aprobado.sesion_id,
                    MiembroSesion.estado.not_in(ESTADOS_MIEMBRO_SIN_LUGAR),
                    SesionGrupal.estado.in_(ESTADOS_SESION_VIVA),
                )
            )
        ) is not None
    return EstadoSolicitud(solicitud, estado, numero, restaurante, vigente)


# ---------------------------------------------------------------------------
# Personal: resolver solicitudes y cerrar la entrada (rutas de T-3.11)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class AutorPersonal:
    """Quién del restaurante actúa: una persona del personal o un operador (el dueño). Sale
    del token en la ruta (regla dura 5), nunca del cuerpo."""

    personal_id: UUID | None = None
    usuario_id: UUID | None = None
    # El aparato autorizado desde el que actúa la persona (T-3.27, ADR-019); el operador no
    # usa aparato (opera desde su panel).
    aparato_id: UUID | None = None

    def __post_init__(self) -> None:
        if (self.personal_id is None) == (self.usuario_id is None):
            raise ValueError("Un autor es una persona del personal o un operador, no ambos.")
        if self.aparato_id is not None and self.personal_id is None:
            raise ValueError("Sólo el personal actúa desde un aparato.")

    @property
    def tipo(self) -> Literal["personal", "operador"]:
        return "personal" if self.personal_id is not None else "operador"


async def autor_activo(sesion: AsyncSession, restaurante_id: UUID, autor: AutorPersonal) -> bool:
    """¿Quien actúa sigue siendo personal activo u operador activo de este restaurante? Toda
    acción del personal lo vuelve a preguntar **después** de tomar su candado (ronda de revisión
    de T-3.11, C1; nota 11 de la maestra en T-3.25): si la dieron de baja mientras su petición
    esperaba, nada queda a su nombre y la acción da 404. Lo comparte `ciclo._del_personal`.

    Desde T-3.27 pregunta también por su **aparato**: si lo dieron de baja (o venció) mientras
    la petición esperaba, lanza el mismo `aparatos.rechazo()` que la entrada de `/op` y no queda
    nada hecho (nota 11 de la maestra)."""
    if autor.aparato_id is not None and not await aparatos.autorizacion_vigente(
        sesion, autor.aparato_id, restaurante_id
    ):
        raise aparatos.rechazo()
    if autor.personal_id is not None:
        consulta = select(PersonalRestaurante.id).where(
            PersonalRestaurante.id == autor.personal_id,
            PersonalRestaurante.restaurante_id == restaurante_id,
            PersonalRestaurante.activo.is_(True),
        )
    else:
        # El operador actúa como dueño (T-3.7): sólo los roles de `permisos.ROLES_DUENO`.
        consulta = select(OperadorRestaurante.id).where(
            OperadorRestaurante.usuario_id == autor.usuario_id,
            OperadorRestaurante.restaurante_id == restaurante_id,
            OperadorRestaurante.activo.is_(True),
            OperadorRestaurante.rol.in_(ROLES_DUENO),
        )
    return await sesion.scalar(consulta) is not None


def _mesa_no_encontrada() -> ErrorCarta:
    return ErrorCarta("SESION_NO_ENCONTRADA", "No encontramos esa mesa.", 404)


async def _solicitud_para_resolver(
    sesion: AsyncSession, restaurante_id: UUID, solicitud_id: UUID, momento: datetime
) -> SolicitudEntrada:
    """`FOR UPDATE` de la solicitud pendiente y vigente; 404 si es de otro restaurante."""
    solicitud = await sesion.scalar(
        select(SolicitudEntrada)
        .where(
            SolicitudEntrada.id == solicitud_id, SolicitudEntrada.restaurante_id == restaurante_id
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if solicitud is None:
        raise _solicitud_no_encontrada()
    if solicitud.cierre is not None:
        # AC-33.11: la terminó el cierre de su sesión. Lo mismo que respondía antes de T-4.18
        # el A4 de `aprobar` (se pidió para una sesión que ya se cerró).
        raise _solicitud_vencida()
    if solicitud.estado != "pendiente":
        raise ErrorCarta("SOLICITUD_RESUELTA", "Esta solicitud ya se resolvió.", 409)
    if solicitud.vence_en <= momento:
        raise _solicitud_vencida()
    return solicitud


def _resolver(
    solicitud: SolicitudEntrada, estado: str, autor: AutorPersonal, momento: datetime
) -> None:
    solicitud.estado = estado
    solicitud.resuelta_en = momento
    solicitud.resuelta_por_personal_id = autor.personal_id
    solicitud.resuelta_por_usuario_id = autor.usuario_id


async def aprobar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    solicitud_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> SolicitudEntrada:
    """La persona de la solicitud pasa a ser miembro de la sesión viva de su mesa (la crea si
    no hay) con su alias (AC-33.3). Respeta el candado y el tope de la mesa: 409
    `MESA_CERRANDO_CUENTA` o `SESION_LLENA` y la solicitud sigue pendiente. Confirma."""
    momento = ahora or servicio_sesion.hora_actual()
    try:
        vista = await sesion.scalar(
            select(SolicitudEntrada).where(
                SolicitudEntrada.id == solicitud_id,
                SolicitudEntrada.restaurante_id == restaurante_id,
            )
        )
        if vista is None:
            raise _solicitud_no_encontrada()
        mesa = await sesion.scalar(
            select(Mesa).where(Mesa.id == vista.mesa_id, Mesa.activa.is_(True))
        )
        restaurante = await sesion.get(Restaurante, restaurante_id)
        if mesa is None or restaurante is None or not restaurante.activo:
            raise _solicitud_no_encontrada()
        # Orden de candados: sesión y después solicitud, como `entrar` (sesión y después
        # el candado consultivo de las solicitudes). Sólo se abre la mesa para una solicitud
        # que se pidió con la mesa libre (fuera de horario).
        grupal, _ = await _sesion_de_la_mesa(sesion, mesa, momento, crear=vista.sesion_id is None)
        solicitud = await _solicitud_para_resolver(sesion, restaurante_id, solicitud_id, momento)
        if not await autor_activo(sesion, restaurante_id, autor):
            raise _solicitud_no_encontrada()  # el `rollback()` deshace la mesa que abrió
        if solicitud.sesion_id is not None and (grupal is None or grupal.id != solicitud.sesion_id):
            # A4: se pidió para una sesión que ya se cerró; no entra a la del grupo siguiente,
            # que nunca la vio. Queda vencida (se confirma antes de responder el 409).
            solicitud.estado = "vencida"
            solicitud.resuelta_en = max(momento, solicitud.creada_en + timedelta(microseconds=1))
            await sesion.commit()
            raise _solicitud_vencida()
        assert grupal is not None
        if grupal.estado in ESTADOS_CUENTA_CERRADA_MESA:
            raise _candado(restaurante)
        ajustes = await _ajustes(sesion, restaurante_id)
        if await _sin_lugar_para_otro(sesion, grupal, ajustes):
            raise _llena(restaurante)
        miembro = await _miembro_nuevo(sesion, grupal, alias=solicitud.alias)
        _resolver(solicitud, "aprobada", autor, momento)
        solicitud.sesion_id = grupal.id
        solicitud.miembro_id = miembro.id
        sesion.add(_marca(grupal, "solicitud_aprobada", miembro_id=miembro.id, autor=autor))
        grupal.ultima_actividad_en = momento
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    servicio_sesion.cache_estados.invalidar(grupal.id)
    return solicitud


async def rechazar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    solicitud_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> SolicitudEntrada:
    """Rechaza la solicitud: la persona ve el mensaje neutro (AC-33.3). Confirma.

    Orden de candados: sesión y después solicitud (ronda de revisión de T-4.18, A1). La marca
    `solicitud_rechazada` lleva FK a `sesion_grupal` y pide `FOR KEY SHARE` de la sesión; si se
    pidiera después de bloquear la solicitud, chocaría con `ciclo._terminar` («Liberar», «Mesa
    limpia»), que tiene la sesión `FOR UPDATE` y espera la solicitud. Ese mismo candado se toma
    aquí antes, en cualquier estado de la sesión: un cierre en curso termina primero y la
    solicitud se ve con su `cierre` (409 `SOLICITUD_VENCIDA`)."""
    momento = ahora or servicio_sesion.hora_actual()
    try:
        sesion_de_la_solicitud = await sesion.scalar(
            select(SolicitudEntrada.sesion_id).where(
                SolicitudEntrada.id == solicitud_id,
                SolicitudEntrada.restaurante_id == restaurante_id,
            )
        )
        if sesion_de_la_solicitud is not None:
            await sesion.execute(
                select(SesionGrupal.id)
                .where(SesionGrupal.id == sesion_de_la_solicitud)
                # `FOR KEY SHARE` (en SQLAlchemy, `read=True` y `key_share=True`; sin `read` es
                # `FOR NO KEY UPDATE` y esperaría a cualquier comensal que esté pidiendo).
                .with_for_update(read=True, key_share=True)
            )
        solicitud = await _solicitud_para_resolver(sesion, restaurante_id, solicitud_id, momento)
        if not await autor_activo(sesion, restaurante_id, autor):
            raise _solicitud_no_encontrada()
        _resolver(solicitud, "rechazada", autor, momento)
        if solicitud.sesion_id is not None:
            grupal = await sesion.get(SesionGrupal, solicitud.sesion_id)
            if grupal is not None:
                sesion.add(_marca(grupal, "solicitud_rechazada", autor=autor))
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    return solicitud


async def cambiar_entrada(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    cerrada: bool,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> SesionGrupal:
    """Cierra o abre la entrada de la mesa que el personal está viendo (AC-33.1, AC-33.5):
    los miembros siguen entrando y pidiendo. 404 si la sesión es de otro restaurante; 409
    `SESION_NO_VIGENTE` si ya no es la viva. Repetir lo mismo no deja otra marca. Confirma."""
    momento = ahora or servicio_sesion.hora_actual()
    try:
        propia = await sesion.scalar(
            select(SesionGrupal.id).where(
                SesionGrupal.id == sesion_id, SesionGrupal.restaurante_id == restaurante_id
            )
        )
        if propia is None:
            raise ErrorCarta("SESION_NO_ENCONTRADA", "No encontramos esa mesa.", 404)
        grupal = await _bloquear_viva(sesion, sesion_id)
        if grupal is None:
            raise _sesion_no_vigente()
        if not await autor_activo(sesion, restaurante_id, autor):
            raise _mesa_no_encontrada()
        if grupal.entrada_cerrada != cerrada:
            grupal.entrada_cerrada = cerrada
            paso = "entrada_cerrada" if cerrada else "entrada_abierta"
            sesion.add(_marca(grupal, paso, autor=autor))
            grupal.ultima_actividad_en = momento  # una acción del personal
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    servicio_sesion.cache_estados.invalidar(grupal.id)
    return grupal


async def pendientes(
    sesion: AsyncSession, restaurante_id: UUID, *, ahora: datetime | None = None
) -> list[tuple[SolicitudEntrada, int]]:
    """Las solicitudes pendientes y vigentes del restaurante con el número de su mesa, de la
    más antigua a la más nueva (AC-33.8; la lista del personal la monta T-3.11)."""
    momento = ahora or servicio_sesion.hora_actual()
    filas = await sesion.execute(
        select(SolicitudEntrada, Mesa.numero)
        .join(Mesa, Mesa.id == SolicitudEntrada.mesa_id)
        .where(
            SolicitudEntrada.restaurante_id == restaurante_id,
            SolicitudEntrada.estado == "pendiente",
            SolicitudEntrada.vence_en > momento,
        )
        .order_by(SolicitudEntrada.creada_en, SolicitudEntrada.id)
    )
    return [(s, n) for s, n in filas.all()]


# ---------------------------------------------------------------------------
# Salir de la mesa (AC-34.4)
# ---------------------------------------------------------------------------


async def salir(sesion: AsyncSession, invitado: Invitado, *, ahora: datetime | None = None) -> None:
    """El comensal suelta su lugar y queda `retirado` (libre para otra mesa). 409
    `CARGOS_SIN_PAGAR` si responde por cargos validados sin pagar o por platillos que el personal
    aún no sirve (T-3.24); 410 si la mesa ya se cerró; 401 si la cookie no es de un miembro de
    la sesión. Idempotente. Confirma."""
    momento = ahora or servicio_sesion.hora_actual()
    try:
        # `FOR UPDATE`, como confirmar: al salir puede completarse la ronda y salir la comanda
        # (`orden.enviar_si_todos_listos` exige ese candado para la `secuencia`).
        grupal = await _bloquear_viva(sesion, invitado.sesion_id, exclusivo=True)
        if grupal is None:
            raise servicio_sesion.sesion_cerrada()
        miembro = await sesion.scalar(
            select(MiembroSesion)
            .where(
                MiembroSesion.id == invitado.miembro_id,
                MiembroSesion.sesion_id == grupal.id,
                SesionGrupal.restaurante_id == invitado.restaurante_id,
            )
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .with_for_update(of=MiembroSesion)
            .execution_options(populate_existing=True)
        )
        if miembro is None:
            raise servicio_sesion.credencial_ajena()
        if miembro.estado in ESTADOS_MIEMBRO_LIBRE:  # ya está fuera o ya pagó: nada que hacer
            await sesion.rollback()
            return
        pendiente = await _lo_que_impide_salir(sesion, miembro.id)
        if pendiente is not None:
            restaurante = await sesion.get(Restaurante, grupal.restaurante_id)
            nombre = restaurante.nombre if restaurante else "el restaurante"
            que = "consumo por pagar" if pendiente == "por_pagar" else "platillos por servir"
            raise ErrorCarta(
                "CARGOS_SIN_PAGAR",
                f"Tienes {que}; habla con {nombre}.",
                409,
                {"restaurante": {"nombre": nombre}},
            )
        miembro.estado = "retirado"
        miembro.retirado_en = momento
        sesion.add(_marca(grupal, "comensal_retirado", miembro_id=miembro.id))
        grupal.ultima_actividad_en = momento
        # Su orden confirmada y sin enviar vuelve a `armando`, como «Deshacer confirmación»
        # (micro-ronda, A2): si no, quedaría `confirmada` para siempre fuera de toda comanda y
        # `consumo_por_miembro` la contaría sin responsable. Una `enviada` no se toca: son
        # cargos de una comanda.
        await sesion.execute(
            update(OrdenPersonal)
            .where(
                OrdenPersonal.miembro_id == miembro.id,
                OrdenPersonal.sesion_id == grupal.id,
                OrdenPersonal.estado == "confirmada",
            )
            .values(estado="armando", bloqueada=False, confirmada_en=None)
            .execution_options(synchronize_session=False)
        )
        await sesion.flush()
        # Si era el último que faltaba, la ronda queda completa: sale la comanda con las órdenes
        # confirmadas de los demás, en la misma transacción (nota de la maestra tras T-3.2).
        await orden.enviar_si_todos_listos(sesion, grupal, ahora=momento)
        # Si con su salida todas las cuentas que quedan están cerradas o pagadas, la mesa avanza
        # (AC-29.4, AC-29.8; ronda de revisión de T-3.8, A2, con permiso de la maestra).
        await estado_mesa.evaluar_mesa(sesion, grupal, momento, None)
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    servicio_sesion.cache_estados.invalidar(invitado.sesion_id)


async def _lo_que_impide_salir(
    sesion: AsyncSession, miembro_id: UUID, *, bloquear: bool = True
) -> Literal["por_pagar", "por_servir"] | None:
    """¿Responde por algún ítem vigente de una comanda que impide salir (AC-34.4)? «por_pagar»
    si alguna ya la atendió la cocina (cargo validado), «por_servir» si sólo las hay sin
    empezar; `None` si nada lo detiene. Lee las comandas de sus ítems con `FOR SHARE` (B1): si
    el personal la está cambiando (atenderla, servirla o cancelarla) sin haber confirmado, esto
    espera y decide con el estado final. Una comanda nueva no se cuela: se crea bajo el
    `FOR UPDATE` de la sesión que `salir` ya tiene. Con `bloquear=False` es una lectura pura
    (la pista `puede_cambiarse` del 409 de `entrar`, T-4.16): no toma ningún candado."""
    consulta = (
        select(Comanda.estado)
        .join(ComandaOrden, ComandaOrden.comanda_id == Comanda.id)
        .join(ItemOrden, ItemOrden.orden_id == ComandaOrden.orden_id)
        .join(RepartoCargo, RepartoCargo.item_id == ItemOrden.id)
        .where(RepartoCargo.miembro_id == miembro_id, ItemOrden.estado == "vigente")
    )
    if bloquear:
        consulta = consulta.with_for_update(read=True, of=Comanda).execution_options(
            populate_existing=True
        )
    estados = {str(getattr(e, "value", e)) for e in (await sesion.scalars(consulta)).all()}
    if estados & set(ESTADOS_COMANDA_VALIDADA):
        return "por_pagar"
    if estados & set(ESTADOS_COMANDA_IMPIDE_SALIR):
        return "por_servir"
    return None


# ---------------------------------------------------------------------------
# Vencidas y purga (AC-33.4, 03 §7)
# ---------------------------------------------------------------------------


async def purgar_solicitudes(
    sesion: AsyncSession, *, ahora: datetime | None = None, lote: int = LOTE_PURGA
) -> tuple[int, int]:
    """Marca `vencida` (con `resuelta_en = vence_en`) lo pendiente que ya pasó su plazo y borra
    lo que venció hace más de 24 h (03 §7: el alias no dura más). Hasta `lote` filas de cada
    cosa, con `SKIP LOCKED`: dos workers se reparten sin esperarse. Confirma. Regresa
    (vencidas, borradas). La corre `sesion.TrabajoPeriodico` en su ciclo."""
    momento = ahora or servicio_sesion.hora_actual()
    por_vencer = (
        select(SolicitudEntrada.id)
        .where(SolicitudEntrada.estado == "pendiente", SolicitudEntrada.vence_en <= momento)
        .limit(lote)
        .with_for_update(skip_locked=True)
        .cte("por_vencer")
        .prefix_with("MATERIALIZED")
    )
    vencidas = len(
        (
            await sesion.scalars(
                update(SolicitudEntrada)
                .where(SolicitudEntrada.id.in_(select(por_vencer.c.id)))
                .values(estado="vencida", resuelta_en=SolicitudEntrada.vence_en)
                .returning(SolicitudEntrada.id)
                .execution_options(synchronize_session=False)
            )
        ).all()
    )
    por_borrar = (
        select(SolicitudEntrada.id)
        .where(SolicitudEntrada.vence_en < momento - RETENCION_SOLICITUD)
        .limit(lote)
        .with_for_update(skip_locked=True)
        .cte("por_borrar")
        .prefix_with("MATERIALIZED")
    )
    borradas = len(
        (
            await sesion.scalars(
                delete(SolicitudEntrada)
                .where(SolicitudEntrada.id.in_(select(por_borrar.c.id)))
                .returning(SolicitudEntrada.id)
                .execution_options(synchronize_session=False)
            )
        ).all()
    )
    await sesion.commit()
    if vencidas or borradas:
        log.info("solicitudes: %d vencidas, %d purgadas", vencidas, borradas)
    return vencidas, borradas
