"""Entrada de la mesa (T-3.10, Spec 001: US-29, US-33, US-34, US-38). Sin FastAPI (regla dura 2).

**Quién entra y cómo** (`entrar`). El código del QR se resuelve como en la Fase 2 (un código sin
forma válida es el mismo 404 sin consultar; revocado, de baja o desconocido, el mismo 404).
Después, en este orden:

1. **Una mesa a la vez** (AC-34.1–AC-34.3): si la cookie de invitado es de un comensal que sigue
   en **otra** mesa viva (de este o de otro restaurante) y su cuenta no está pagada, 409
   `YA_EN_OTRA_MESA` con el número de mesa y el restaurante; nada se crea ni se mueve. Queda
   libre con el pago validado, la mesa limpia o liberada (sesión no viva) o si el personal lo
   quitó (`retirado`, `flotante`). No es un control de seguridad (AC-34.5): sólo se conoce la
   cookie, y quien la borra entra como persona nueva.
2. **Solicitud previa** (F3-4): la cookie `carta_solicitud` de una solicitud de esta mesa que
   sigue pendiente la devuelve tal cual (volver a escanear dentro de los 10 min no crea otra);
   si ya se aprobó, la persona entra como el miembro que se creó al aprobarla.
3. **Sesión viva de la mesa** (cualquiera de los cuatro estados vivos, INV-1). Sin sesión y en
   horario, se crea con la hora del primer escaneo (`inicio`, AC-29.1) y su marca
   `primer_escaneo`; sin sesión y fuera de horario, solicitud o rechazo (paso 5). Se bloquea
   con `FOR NO KEY UPDATE` volviendo a comprobar que sigue viva (INV-11 extendida: todo lo que
   sigue, también la cuenta de solicitudes, se decide con la sesión bloqueada).
4. **Miembro de la mesa**: la cookie de un miembro que sigue en la mesa se reanuda siempre
   (AC-01.4), aunque la entrada esté cerrada, la mesa llena, fuera de horario o con la cuenta
   cerrada (AC-29.5: los miembros conservan su acceso; AC-33.1, AC-38.6). Un miembro
   `retirado` o `flotante` ya no se reanuda (nota de T-3.1): entra como persona nueva.
5. **Persona nueva**, en este orden: con la mesa `pagada`, la **espera de la mesa por limpiar**
   (abajo, AC-29.13–AC-29.15); con la cuenta de la mesa cerrada, 409
   `MESA_CERRANDO_CUENTA` sin solicitud ni lugar (candado, AC-29.5); con la mesa en su máximo
   de comensales (ajuste del restaurante, 12 en el piloto), 409 `SESION_LLENA` sin solicitud
   (AC-33.7); fuera de horario con el ajuste «rechazar», 403 `RESTAURANTE_CERRADO` sin
   solicitud (AC-38.2); con la entrada cerrada, (el gancho de T-3.12: 2 h en rojo) o fuera de
   horario con «pedir aprobación», **una** solicitud con el primer motivo (las razones que
   coinciden dan una sola, nota del brief). Si no, y su red ya pasó el tope de personas nuevas
   en esta mesa (`app.services.tope_entradas`, T-4.13, AC-33.9), solicitud con el motivo
   `muchas_entradas`; quien abre la mesa no cuenta. Si no, miembro nuevo.

**Espera de la mesa por limpiar** (`_esperar`, T-3.25, enmienda del 13 de diciembre): con la
mesa `pagada` y sin «mesa limpia», quien no es miembro deja **un** aviso al personal (una fila
de `llamada_mesero` con `motivo = 'mesa_por_limpiar'` y sin miembro: el personal ya la ve, la
atiende y la línea del restaurante ya la avisa) y recibe 409 `MESA_POR_LIMPIAR` con la hora en
que vence su espera y la cookie `carta_espera`. No crea sesión, miembro ni solicitud. Un aviso
por mesa mientras nadie lo atienda (AC-29.15), decidido bajo el candado de la sesión. La
pregunta de la espera es otro `entrar` con la cookie: no vuelve a avisar (si el personal ya
atendió el aviso, no lo repite) y, pasado el plazo de una solicitud (10 min en el piloto,
AC-33.4) desde que **ese** teléfono empezó a esperar, responde 409 `ESPERA_VENCIDA` («habla
con tu mesero»). Tras «mesa limpia» la sesión pagada deja de estar viva y la siguiente pregunta
es un escaneo normal (AC-29.14). El aviso desaparece de la lista del personal al atenderlo o
con «mesa limpia» (sólo se listan las llamadas de sesiones vivas).

Los rechazos llevan en `detalles.restaurante` el nombre y el `slug`: el menú público sigue
visible para consulta (AC-38.2) con `GET /p/menu/{slug}`.

**Solicitud** (`_pedir`): no ocupa lugar (AC-33.2). Tope de pendientes por mesa (5) y por
restaurante (20), ajustes del restaurante, contados bajo un candado consultivo del restaurante
para que dos escaneos a la vez no pasen los dos del tope (AC-33.4, AC-38.3); superado, 409
`MESA_OCUPADA` sin crear nada. Una pendiente vence a los 10 min (`vence_en`); se cuenta y se
resuelve por esa hora, y `purgar_solicitudes` la marca `vencida` y la borra 24 h después
(03 §7). Sin alias, 409 `SOLICITUD_NECESARIA` con el motivo: el teléfono pide un nombre y vuelve
a llamar con él (la persona del personal ve «Mesa 7: solicitud de Luis»). Los intentos cuentan
en el límite de tasa de `entrar` (cubo de la IP, `RutaEntrar`).

**Resolver** (`aprobar`, `rechazar`) y **cerrar o abrir la entrada** (`cambiar_entrada`) los
llamará el personal (rutas de T-3.11, con el permiso de T-3.13); aquí sólo el servicio. Todo
recurso de otro restaurante es 404 (regla dura 6). Aprobar convierte a la persona en miembro de
la sesión viva de su mesa (la crea si no hay: una solicitud fuera de horario con la mesa libre),
con el candado y el tope de la entrada; la persona entra sola con su siguiente lectura de
`GET /p/solicitud`, que le emite la cookie de invitado. Rechazar sólo deja el mensaje neutro.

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
Sólo se evalúa para quien no es miembro.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado, PaseEspera, PaseSolicitud
from app.db.models import (
    ESTADOS_SESION_VIVA,
    AjusteRestaurante,
    Comanda,
    ComandaOrden,
    ItemOrden,
    LlamadaMesero,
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
from app.services import aparatos, estado_mesa, mesas, orden, tope_entradas
from app.services import sesion as servicio_sesion
from app.services.llamadas import MOTIVO_MESA_POR_LIMPIAR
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
_ESPACIO_CANDADO = 0x0310

Motivo = Literal["entrada_cerrada", "rojo", "fuera_de_horario", "muchas_entradas"]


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


def _cerrado(restaurante: Restaurante) -> ErrorCarta:
    return ErrorCarta(
        "RESTAURANTE_CERRADO",
        "Ahora estamos cerrados. Puedes ver el menú.",
        403,
        _del_restaurante(restaurante),
    )


def _ocupada(restaurante: Restaurante) -> ErrorCarta:
    return ErrorCarta(
        "MESA_OCUPADA",
        "Esta mesa está ocupada; habla con tu mesero.",
        409,
        _del_restaurante(restaurante),
    )


def _espera_vencida(restaurante: Restaurante) -> ErrorCarta:
    return ErrorCarta(
        "ESPERA_VENCIDA",
        "Tu mesa todavía no está lista; habla con tu mesero.",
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


async def _miembro_nuevo(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    momento: datetime,
    *,
    alias: str | None = None,
) -> MiembroSesion:
    """El miembro nuevo (con el tope ya comprobado) y, si es el primero de la sesión, la marca
    del primer escaneo (AC-29.1, AC-35.1)."""
    miembro = await servicio_sesion.nuevo_miembro(sesion, grupal, momento)
    if alias is not None:
        miembro.alias = alias
    await sesion.flush()
    if miembro.rol == "host":
        sesion.add(_marca(grupal, "primer_escaneo", miembro_id=miembro.id))
    return miembro


# ---------------------------------------------------------------------------
# Pase y estatus (T-3.12, US-30)
# ---------------------------------------------------------------------------


async def _dos_horas_en_rojo(
    sesion: AsyncSession, grupal: SesionGrupal, ajustes: AjusteRestaurante, momento: datetime
) -> bool:
    """¿La mesa lleva `rojo_aprobacion_min` (2 h en el piloto) en rojo? Entra en rojo a los
    `estatus_rojo_min` sin acciones (AC-30.6): con los valores del piloto, 40 + 120 min desde la
    última acción. Sólo decide si quien no es miembro deja solicitud (AC-30.9); nada más mira
    este reloj (AC-30.8)."""
    ultima = (await servicio_sesion.ultimas_acciones(sesion, [grupal.id])).get(grupal.id)
    if ultima is None:
        return False
    umbral = timedelta(minutes=ajustes.estatus_rojo_min + ajustes.rojo_aprobacion_min)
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
    marca `todo_bien` con su autor. 404 si la sesión es de otro restaurante o no existe; 409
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
        await sesion.flush()
        ultima = (await servicio_sesion.ultimas_acciones(sesion, [grupal.id]))[grupal.id]
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    servicio_sesion.cache_estados.invalidar(sesion_id)
    return ultima


# ---------------------------------------------------------------------------
# Entrar (AC-29.1, AC-29.5, AC-33.2, AC-33.4, AC-33.7, AC-34.1–AC-34.3, AC-38.1–AC-38.6)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Pendiente:
    """Resultado de `entrar` cuando la persona queda en solicitud: no es miembro."""

    solicitud: SolicitudEntrada
    mesa: Mesa
    restaurante: Restaurante

    @property
    def pase(self) -> PaseSolicitud:
        return PaseSolicitud(self.solicitud.id, self.mesa.id)


@dataclass(frozen=True)
class Espera:
    """Resultado de `entrar` con la mesa `pagada` y sin «mesa limpia» (AC-29.13): no es
    miembro ni hay solicitud; la ruta responde 409 `MESA_POR_LIMPIAR` con la cookie de la
    espera."""

    mesa: Mesa
    restaurante: Restaurante
    sesion_id: UUID
    desde: datetime
    vence_en: datetime

    @property
    def pase(self) -> PaseEspera:
        return PaseEspera(self.mesa.id, self.sesion_id, self.desde)


async def _esperar(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    mesa: Mesa,
    restaurante: Restaurante,
    espera: PaseEspera | None,
    ajustes: AjusteRestaurante,
    momento: datetime,
) -> Espera:
    """La espera de quien llega a una mesa pagada que nadie marcó limpia (AC-29.13, AC-29.15),
    con la sesión ya bloqueada. Con la cookie de una espera de **esta** sesión pagada es la
    pregunta del teléfono: no avisa otra vez y vence a su plazo. Sin ella es un escaneo: deja el
    aviso si no hay uno sin atender. Confirma (aunque sólo haya leído: un `rollback()` expiraría
    la mesa y el restaurante que la ruta todavía lee).

    - El plazo es una **cortesía del teléfono, no un control**: sin la cookie (o borrándola) la
      espera empieza de nuevo, como un escaneo.
    - `ESPERA_VENCIDA` **termina** la espera: la ruta borra la cookie, la pantalla deja de
      preguntar y cualquier llamada posterior es un escaneo nuevo (avisa si no hay un aviso sin
      atender y abre otra espera; ronda de la maestra, B4).
    - Fuera de horario con «rechazar», `_entrar` responde `RESTAURANTE_CERRADO` antes de llegar
      aquí, también a una espera en curso (B3)."""
    plazo = timedelta(minutes=ajustes.vigencia_solicitud_min)
    # Al segundo, como el `iat` de la cookie: `espera_vence_en` es el mismo en la primera
    # respuesta y en las preguntas que siguen (ronda de la maestra, C2).
    momento = momento.replace(microsecond=0)
    if espera is not None and espera.mesa_id == mesa.id and espera.sesion_id == grupal.id:
        desde = min(espera.desde, momento)
        if momento >= desde + plazo:
            raise _espera_vencida(restaurante)
        await sesion.commit()
        return Espera(mesa, restaurante, grupal.id, desde, desde + plazo)
    sin_atender = await sesion.scalar(
        select(LlamadaMesero.id)
        .where(
            LlamadaMesero.sesion_id == grupal.id,
            LlamadaMesero.motivo == MOTIVO_MESA_POR_LIMPIAR,
            LlamadaMesero.atendida_en.is_(None),
        )
        .limit(1)
    )
    if sin_atender is None:
        sesion.add(
            LlamadaMesero(
                restaurante_id=grupal.restaurante_id,
                mesa_id=grupal.mesa_id,
                sesion_id=grupal.id,
                miembro_id=None,
                motivo=MOTIVO_MESA_POR_LIMPIAR,  # nunca un literal suelto (C1)
                creada_en=momento,
            )
        )
    await sesion.commit()
    return Espera(mesa, restaurante, grupal.id, momento, momento + plazo)


async def _solicitud_del_pase(
    sesion: AsyncSession, pase: PaseSolicitud | None
) -> SolicitudEntrada | None:
    """La solicitud de la cookie `carta_solicitud` (de esta mesa o de otra): la fila cuyo id
    y mesa coinciden con el pase, o `None`."""
    if pase is None:
        return None
    return await sesion.scalar(
        select(SolicitudEntrada)
        .where(SolicitudEntrada.id == pase.solicitud_id, SolicitudEntrada.mesa_id == pase.mesa_id)
        .execution_options(populate_existing=True)
    )


def _pase_aprobado(solicitud: SolicitudEntrada | None) -> Invitado | None:
    """El invitado que crea una solicitud aprobada (su miembro y su sesión), o `None`."""
    if solicitud is None or solicitud.estado != "aprobada":
        return None
    if solicitud.miembro_id is None or solicitud.sesion_id is None:
        return None
    return Invitado(solicitud.miembro_id, solicitud.sesion_id, solicitud.restaurante_id)


async def _no_esta_en_otra_mesa(
    sesion: AsyncSession, candidatos: list[tuple[Invitado, bool]], mesa: Mesa
) -> None:
    """409 `YA_EN_OTRA_MESA` si alguno de los candidatos (la cookie de invitado o el miembro
    de una solicitud aprobada de la cookie `carta_solicitud`, A5) es un comensal que sigue en
    otra mesa viva sin pagar (AC-34.1). Cada candidato trae si viene de la **cookie de invitado**
    (`True`) o sólo del pase de una solicitud sin canjear (`False`): sólo el primero puede salir
    de la otra mesa o llamar a su mesero (T-4.16, G5)."""
    for invitado, con_cookie in candidatos:
        fila = (
            await sesion.execute(
                select(
                    Mesa.numero,
                    Restaurante.nombre,
                    Restaurante.slug,
                    Mesa.codigo_publico,
                    Mesa.codigo_revocado_en,
                    MiembroSesion.unido_en,
                )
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
            continue
        numero, nombre, slug, codigo_de_su_mesa, revocado_en, unido_en = fila
        # Sólo lectura y **sin candados** (T-4.16): ni `FOR SHARE` sobre las comandas de la otra
        # sesión ni nada que abra un orden de candados nuevo. En el camino normal esta llamada
        # ocurre antes de tomar la sesión de la mesa nueva; sólo en la carrera de
        # `_soltar_solicitud_de_otra_mesa` ya hay candados tomados, y tampoco se agrega ninguno.
        # Es una pista para ofrecer «Cambiarme a esta mesa»; `salir` decide de verdad.
        puede_cambiarse = (
            con_cookie
            and await _lo_que_impide_salir(sesion, invitado.miembro_id, bloquear=False) is None
        )
        # `codigo_mesa` es el código de **su propia** mesa (credencial): sólo sale aquí, donde el
        # candidato ya fue verificado como miembro vivo de esa mesa (su cookie o el pase de su
        # solicitud aprobada). **No** sale si el código se regeneró después de que entró (AC-21.3):
        # el vigente ya no es el que escaneó y daría una identidad nueva a quien lo reciba. Los dos
        # relojes son el de Python del proceso (`mesas.regenerar` con `datetime.now(UTC)` y
        # `unido_en` con `sesion.hora_actual()`); entre workers puede haber una deriva de
        # milisegundos, que como mucho esconde el código a quien entró justo después de regenerar.
        codigo = None if revocado_en is not None and revocado_en > unido_en else codigo_de_su_mesa
        raise ErrorCarta(
            "YA_EN_OTRA_MESA",
            f"Ya estás en la mesa {numero} de {nombre}.",
            409,
            {
                "mesa_numero": numero,
                "restaurante": {"nombre": nombre, "slug": slug},
                "puede_cambiarse": puede_cambiarse,
                # Sin cookie de invitado (sólo el pase de una solicitud), `salir` y llamar dan 401.
                "puede_llamar": con_cookie,
                "codigo_mesa": codigo,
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


def _vencer(solicitud: SolicitudEntrada) -> None:
    """Deja vencida una solicitud pendiente sin estado nuevo en la base (no hay `cancelada`):
    `vence_en` = `creada_en` + 1 µs. Cumple `ck_solicitud_vence` y queda vencida para
    **cualquier** reloj posterior a su creación: con la hora de este proceso, un `aprobar` que
    tomó la suya un instante antes todavía la vería vigente (micro-ronda, A1)."""
    solicitud.vence_en = solicitud.creada_en + timedelta(microseconds=1)


async def _bloquear_solicitud(sesion: AsyncSession, solicitud_id: UUID) -> SolicitudEntrada | None:
    return await sesion.scalar(
        select(SolicitudEntrada)
        .where(SolicitudEntrada.id == solicitud_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _soltar_solicitud_de_otra_mesa(
    sesion: AsyncSession, solicitud: SolicitudEntrada | None, mesa: Mesa
) -> None:
    """Quien entra a esta mesa con el pase de una solicitud de **otra** la suelta en la misma
    transacción (A5: si después se aprobara, quedaría en dos mesas). La fila se bloquea después
    de la sesión, como en `aprobar`, y se decide con lo que dice **tras** el candado (la lectura
    de `_entrar` pudo quedar vieja): pendiente, se vence; aprobada entretanto y con su miembro
    todavía en la otra mesa, 409 `YA_EN_OTRA_MESA` (micro-ronda, A1)."""
    if solicitud is None or solicitud.mesa_id == mesa.id:
        return
    fila = await _bloquear_solicitud(sesion, solicitud.id)
    if fila is None:
        return
    if fila.estado == "aprobada":
        aprobado = _pase_aprobado(fila)
        await _no_esta_en_otra_mesa(sesion, [(aprobado, False)] if aprobado else [], mesa)
    elif fila.estado == "pendiente":
        _vencer(fila)


def _sigue_haciendo_falta(
    solicitud: SolicitudEntrada,
    grupal: SesionGrupal | None,
    restaurante: Restaurante,
    abierto: bool,
    en_rojo: bool = False,
    tope_lleno: bool = False,
) -> bool:
    """¿La solicitud pendiente de esta mesa sigue siendo el camino? (micro-ronda, A3; AC-33.5).
    Su sesión es la viva (o pidió con la mesa libre y sigue libre) y el motivo se mantiene: la
    entrada sigue cerrada, la mesa sigue 2 h en rojo (T-3.12), sigue fuera de horario con
    «pedir aprobación» o, sólo para una de `muchas_entradas`, el tope de personas nuevas de su
    red sigue lleno (AC-33.9; quien llama decide `tope_lleno` con el motivo de la fila)."""
    pide_fuera = not abierto and restaurante.fuera_de_horario == "pedir_aprobacion"
    if solicitud.sesion_id is None:
        return grupal is None and pide_fuera
    return (
        grupal is not None
        and grupal.id == solicitud.sesion_id
        and grupal.estado not in ESTADOS_CUENTA_CERRADA_MESA
        and (grupal.entrada_cerrada or en_rojo or pide_fuera or tope_lleno)
    )


async def entrar(
    sesion: AsyncSession,
    codigo: str,
    invitado: Invitado | None = None,
    *,
    alias: str | None = None,
    pase: PaseSolicitud | None = None,
    caducado: Invitado | None = None,
    espera: PaseEspera | None = None,
    cubo: str | None = None,
    ahora: datetime | None = None,
) -> Entrada | Pendiente | Espera:
    """Miembro nuevo o reanudado (`Entrada`), solicitud pendiente (`Pendiente`) o espera de la
    mesa por limpiar (`Espera`, que sólo deja el aviso al personal); si no, un `ErrorCarta` sin
    haber creado nada. Confirma lo que crea. `espera` es el pase de la cookie `carta_espera`.

    `caducado` es lo que afirma un pase con la firma buena que pasó 24 h sin usarse (AC-30.5,
    `seguridad.pase_caducado`): no reanuda nada; si su miembro sigue pidiendo en esta mesa, su
    cuenta queda flotante (o retirado, si no responde por nada) y la persona entra como nueva.

    `cubo` es el cubo de IP de la petición (`limites.ip_de_peticion`): con él, pasado el tope de
    personas nuevas por red y mesa, la entrada pasa a solicitud (`muchas_entradas`, AC-33.9).
    Sin él (la semilla, un servicio sin red) no hay tope; la ruta siempre lo pasa."""
    momento = ahora or servicio_sesion.hora_actual()
    if not servicio_sesion.FORMA_CODIGO.fullmatch(codigo):
        raise servicio_sesion.no_encontrada()
    mesa = await mesas.mesa_por_codigo(sesion, codigo)
    if mesa is None:
        raise servicio_sesion.no_encontrada()
    restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
    if restaurante is None:  # la FK lo impide; por si acaso, el mismo 404
        raise servicio_sesion.no_encontrada()
    vencidas: list[UUID] = []
    try:
        return await _entrar(
            sesion,
            mesa,
            restaurante,
            invitado,
            alias,
            pase,
            caducado,
            espera,
            cubo,
            momento,
            vencidas,
        )
    except ErrorCarta:
        await sesion.rollback()  # suelta los candados; los detalles ya se armaron
        if vencidas:
            # La solicitud que ya no hacía falta (A3) se vence aunque la persona se quede
            # fuera (cuenta cerrada, mesa llena…): si no, el `rollback()` la dejaba pendiente
            # en la lista del personal y en su pantalla de espera (nano-ronda, B2).
            await sesion.execute(
                update(SolicitudEntrada)
                .where(SolicitudEntrada.id.in_(vencidas), SolicitudEntrada.estado == "pendiente")
                .values(vence_en=SolicitudEntrada.creada_en + timedelta(microseconds=1))
                .execution_options(synchronize_session=False)
            )
            await sesion.commit()
        raise


async def _entrar(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    invitado: Invitado | None,
    alias: str | None,
    pase: PaseSolicitud | None,
    caducado: Invitado | None,
    espera: PaseEspera | None,
    cubo: str | None,
    momento: datetime,
    vencidas: list[UUID],
) -> Entrada | Pendiente | Espera:
    solicitud = await _solicitud_del_pase(sesion, pase)
    aprobado = _pase_aprobado(solicitud)
    # Una mesa a la vez, con la cookie de invitado y con el miembro de una solicitud aprobada.
    await _no_esta_en_otra_mesa(
        sesion,
        [(c, con) for c, con in ((invitado, True), (aprobado, False)) if c is not None],
        mesa,
    )
    abierto = en_horario(restaurante.horarios, restaurante.zona_horaria, momento)
    ajustes = await _ajustes(sesion, restaurante.id)
    # Un pase caducado de esta mesa puede soltar a su miembro y completar la ronda de los demás
    # (`orden.enviar_si_todos_listos` exige el `FOR UPDATE` de la sesión): se toma desde ya.
    grupal, creada = await _sesion_de_la_mesa(
        sesion, mesa, momento, crear=abierto, exclusivo=caducado is not None
    )
    en_rojo = grupal is not None and await _dos_horas_en_rojo(sesion, grupal, ajustes, momento)
    if solicitud is not None and solicitud.mesa_id == mesa.id and solicitud.estado == "pendiente":
        # F3-4: volver a escanear recupera la misma **mientras haga falta**, decidido con la
        # sesión ya bloqueada y la solicitud después (A3). Si ya no hace falta (se reabrió la
        # entrada, su sesión se cerró), se vence antes de contar el tope y se sigue normal.
        fila = await _bloquear_solicitud(sesion, solicitud.id)
        if fila is not None and fila.estado == "pendiente" and fila.vence_en > momento:
            # El tope sólo sostiene una pendiente de su propio motivo (ronda de la maestra, C2):
            # una `entrada_cerrada` con la entrada ya abierta se vence aunque la red esté en su
            # tope, y la entrada sigue su camino (deja otra con `muchas_entradas`).
            tope_lleno = (
                fila.motivo == "muchas_entradas"
                and cubo is not None
                and tope_entradas.tope.excedido(cubo, mesa.id)
            )
            if _sigue_haciendo_falta(fila, grupal, restaurante, abierto, en_rojo, tope_lleno):
                await sesion.commit()
                return Pendiente(fila, mesa, restaurante)
            _vencer(fila)
            vencidas.append(fila.id)
        elif fila is not None and fila.estado == "aprobada":
            aprobado = _pase_aprobado(fila)  # se aprobó entretanto: se reanuda abajo
    if grupal is None:  # mesa libre fuera de horario
        await _soltar_solicitud_de_otra_mesa(sesion, solicitud, mesa)
        return await _pedir(
            sesion, mesa, restaurante, None, "fuera_de_horario", alias, ajustes, momento
        )

    # Reanudar (AC-01.4), decidido con la sesión viva en la mano (A3): primero la cookie de
    # invitado; si no, el miembro de la solicitud aprobada de esta sesión. Siempre, aunque la
    # mesa esté cerrada, llena o fuera de horario.
    miembro = await _miembro_en_lugar(sesion, invitado, grupal)
    if miembro is None:
        miembro = await _miembro_en_lugar(sesion, aprobado, grupal)
    if miembro is not None:
        await _soltar_solicitud_de_otra_mesa(sesion, solicitud, mesa)
        # Reanudar mueve `ultima_actividad_en` pero no una acción de la mesa: no
        # mueve su estatus ni despierta a nadie (T-3.12, migración `0006`).
        await servicio_sesion.mover_actividad_sin_accion(sesion, grupal, momento)
        await sesion.commit()
        servicio_sesion.cache_estados.invalidar(grupal.id)
        return Entrada(grupal, miembro, mesa, restaurante, reanudada=True)

    if grupal.estado == "pagada":  # nadie la marcó limpia: aviso y espera (AC-29.13)
        if not abierto and restaurante.fuera_de_horario == "rechazar":
            # Al limpiarse, el escaneo normal la rechazaría igual (AC-29.14, AC-38.2): no se
            # promete una entrada que no va a ocurrir ni se avisa al personal (ronda de la
            # maestra, B3). También a una espera en curso que cruza la hora de cierre.
            raise _cerrado(restaurante)
        return await _esperar(sesion, grupal, mesa, restaurante, espera, ajustes, momento)
    if grupal.estado in ESTADOS_CUENTA_CERRADA_MESA:
        raise _candado(restaurante)
    # El motivo no depende de soltar el pase caducado: decidirlo antes impide que soltar (una
    # acción) saque a la mesa del rojo (ronda de la maestra, A1).
    motivo: Motivo | None = None
    if grupal.entrada_cerrada:
        motivo = "entrada_cerrada"
    elif en_rojo:  # 2 h en rojo (AC-30.9): solicitud; la mesa y sus cuentas no cambian
        motivo = "rojo"
    elif not abierto:
        motivo = "fuera_de_horario"
    # Tope de personas nuevas por red y mesa (AC-33.9), con la sesión ya bloqueada y sólo para
    # quien entraría directo: quien abre la mesa no cuenta. Comprobar y anotar son una sola
    # llamada sin `await`; si la entrada no crea a nadie, la reserva se devuelve.
    reserva: tope_entradas.Reserva | None = None
    if motivo is None and cubo is not None and not creada:
        reserva = tope_entradas.tope.reservar(cubo, mesa.id)
        if reserva is None:
            motivo = "muchas_entradas"
    try:
        return await _persona_nueva(
            sesion, mesa, restaurante, grupal, solicitud, caducado, motivo, alias, ajustes, momento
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
    solicitud: SolicitudEntrada | None,
    caducado: Invitado | None,
    motivo: Motivo | None,
    alias: str | None,
    ajustes: AjusteRestaurante,
    momento: datetime,
) -> Entrada | Pendiente:
    """Paso 5 con el motivo ya decidido: la solicitud o el miembro nuevo."""
    if motivo is None:
        # Pase caducado de un miembro de esta mesa (AC-30.5), **sólo si entra directo**: con una
        # solicitud no se toca su cuenta ni la última acción (AC-30.9 literal); si el personal la
        # aprueba, decide con «perdió su lugar» (T-3.11). Antes de contar lugares: soltarlo
        # libera el suyo. Si con eso la mesa avanzó a «cuenta cerrada», el candado deshace todo.
        await _soltar_pase_caducado(sesion, caducado, grupal, momento)
        if grupal.estado in ESTADOS_CUENTA_CERRADA_MESA:
            raise _candado(restaurante)
    if await _sin_lugar_para_otro(sesion, grupal, ajustes):
        raise _llena(restaurante)
    await _soltar_solicitud_de_otra_mesa(sesion, solicitud, mesa)
    if motivo is not None:
        return await _pedir(sesion, mesa, restaurante, grupal.id, motivo, alias, ajustes, momento)
    miembro = await _miembro_nuevo(sesion, grupal, momento)
    grupal.ultima_actividad_en = momento
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(grupal.id)
    return Entrada(grupal, miembro, mesa, restaurante, reanudada=False)


async def _pedir(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    sesion_id: UUID | None,
    motivo: Motivo,
    alias: str | None,
    ajustes: AjusteRestaurante,
    momento: datetime,
) -> Pendiente:
    """La solicitud nueva (AC-33.2, AC-38.2), con los topes contados bajo el candado del
    restaurante (AC-33.4, AC-38.3). Fuera de horario con «rechazar», 403 sin solicitud."""
    if not en_horario(restaurante.horarios, restaurante.zona_horaria, momento) and (
        restaurante.fuera_de_horario == "rechazar"
    ):
        raise _cerrado(restaurante)
    clave = int.from_bytes(restaurante.id.bytes[:4], "big", signed=True)
    await sesion.execute(select(func.pg_advisory_xact_lock(_ESPACIO_CANDADO, clave)))
    vigentes = (
        select(SolicitudEntrada.mesa_id)
        .where(
            SolicitudEntrada.restaurante_id == restaurante.id,
            SolicitudEntrada.estado == "pendiente",
            SolicitudEntrada.vence_en > momento,
        )
        .subquery()
    )
    por_restaurante, por_mesa = (
        await sesion.execute(
            select(
                func.count(),
                func.count().filter(vigentes.c.mesa_id == mesa.id),
            ).select_from(vigentes)
        )
    ).one()
    if por_mesa >= ajustes.solicitudes_por_mesa or (
        por_restaurante >= ajustes.solicitudes_por_restaurante
    ):
        raise _ocupada(restaurante)
    if alias is None:
        raise ErrorCarta(
            "SOLICITUD_NECESARIA",
            "Para entrar a esta mesa, escribe tu nombre y le avisamos a tu mesero.",
            409,
            {"motivo": motivo, **_del_restaurante(restaurante)},
        )
    if not servicio_sesion.alias_permitido(alias):
        raise ErrorCarta("ALIAS_NO_PERMITIDO", "Ese alias no está permitido; prueba con otro.", 422)
    solicitud = SolicitudEntrada(
        restaurante_id=restaurante.id,
        mesa_id=mesa.id,
        sesion_id=sesion_id,
        alias=alias,
        motivo=motivo,
        estado="pendiente",
        creada_en=momento,
        vence_en=momento + timedelta(minutes=ajustes.vigencia_solicitud_min),
    )
    sesion.add(solicitud)
    await sesion.commit()
    return Pendiente(solicitud, mesa, restaurante)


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
        miembro = await _miembro_nuevo(sesion, grupal, momento, alias=solicitud.alias)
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
