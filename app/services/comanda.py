"""Operación de piso del personal (T-3.4, ADR-013, ADR-017, ADR-018). Sin FastAPI.

**Acceso con PIN** (`entrar_con_pin`, US-26). El orden es lo que protege la CPU: primero el
restaurante (público por su `slug`), después los topes de intentos que le pasa la ruta
(dirección y restaurante, en memoria del worker) y el bloqueo progresivo de la persona, y sólo
entonces el hash de Argon2id (≈ 131 ms de procesador por intento, medido por la maestra el 13 de
noviembre). Si la persona no existe, es de otro restaurante o está de baja se verifica contra un
hash de relleno con los mismos parámetros: el tiempo y el mensaje (401
`CREDENCIALES_INVALIDAS`, «Nombre o PIN incorrectos») son los mismos (AC-26.2). La conexión se
suelta mientras el hash espera su turno. El éxito se confirma con un `UPDATE … WHERE activo AND
pin_hash = <el verificado>` que devuelve `clock_timestamp()`: un PIN reasignado o una baja a
mitad del hash dan 401, y la hora de emisión de la cookie es la de la base (nota de T-1.6).

**Bloqueo progresivo** [supuesto]: desde el `INTENTOS_ANTES_DE_BLOQUEO`.º fallo seguido la
persona queda bloqueada 1, 2, 4, … minutos (tope `BLOQUEO_MAXIMO_MIN`); un acierto o un PIN
reasignado por el operador lo limpian. Se escribe en una sola sentencia (`intentos_fallidos =
intentos_fallidos + 1`), sin carrera; esas columnas no avisan a ninguna línea (0004).

**La foto del restaurante** (`FotoRestaurante`, `leer_foto`) es lo que pinta `GET /op/mesas` y
lo que revalida la línea del personal (`GET /op/eventos`): mesas con su estado del ciclo, el
personal activo, sus permisos y los umbrales. Cada línea recibe `cambio` con la **versión de
su persona** (`version_para`, el mismo `ETag` que `GET /op/mesas`) y `fin` si la persona ya
no vale: dada de baja (`persona_inactiva`), con el PIN o el rol cambiados (`sesion_revocada`,
sello `sesiones_desde`, AC-26.3) o con el restaurante inactivo (`restaurante_inactivo`)
(AC-40.11). Se lee siempre de la base (una lectura por aviso y worker, `avisos.Canal`).

**Atender, servir y atender una llamada** siguen el protocolo de candados de
`app.services.orden`: la sesión `FOR NO KEY UPDATE` antes que la comanda o la llamada, así
`entrada.salir` y el ciclo (que leen las comandas `FOR SHARE` bajo el `FOR UPDATE` de la
sesión) nunca ven a medias un cargo recién validado. Se toma la sesión aunque ya no esté viva:
una comanda abierta de una mesa que se cerró sigue hasta su estado terminal (regla dura 8).
Repetir una acción ya hecha responde el estado vigente (un toque doble o dos meseros a la vez
no son un error); cada acción queda a nombre de quien la hizo (AC-13.3, AC-39.4). Las horas
las pone la base (`clock_timestamp()`): `servida_en >= atendida_en` (INV-6) no depende del
reloj de la réplica. Toda escritura sobre una sesión invalida su memoria de estados después
del `commit()`.

Todo recibe `restaurante_id` del token (regla dura 5): un recurso de otro restaurante es 404
(regla dura 6).
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.seguridad import VIGENCIA_PERSONAL, CredencialPersonal
from app.db import async_session
from app.db.models import (
    AjusteRestaurante,
    CategoriaMenu,
    Comanda,
    ComandaOrden,
    EstadoComanda,
    ItemOrden,
    LlamadaMesero,
    LlaveMesa,
    Mesa,
    MiembroSesion,
    OperadorRestaurante,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    SesionGrupal,
    Usuario,
)
from app.db.models import Restaurante as RestauranteFila
from app.schemas.personal_op import (
    ComandaOp,
    ComandasOp,
    LlamadaOp,
    MesaDetalleOp,
    MesaOp,
    MiembroOp,
    PlatilloOp,
    ResumenTurno,
)
from app.schemas.restaurante import LARGO_MAXIMO_SLUG, PATRON_SLUG
from app.services import aparatos, avisos, ciclo, entrada, menu, personal
from app.services import permisos as permisos_rol
from app.services import sesion as servicio_sesion

_SLUG = re.compile(PATRON_SLUG)
log = logging.getLogger("carta.comanda")

# --- Acceso con PIN -------------------------------------------------------------------------
INTENTOS_ANTES_DE_BLOQUEO = 5  # [supuesto] ADR-013: «bloqueo progresivo»
BLOQUEO_MAXIMO_MIN = 30  # [supuesto]
EXPONENTE_MAXIMO = 5  # 2^5 min > BLOQUEO_MAXIMO_MIN

# --- Piso -------------------------------------------------------------------------------------
ESTADOS_VIVOS = servicio_sesion.ESTADOS_VIVOS
ESTADOS_ABIERTOS = servicio_sesion.ESTADOS_ABIERTOS
ESTADOS_SIN_LUGAR = servicio_sesion.ESTADOS_MIEMBRO_SIN_LUGAR
ESTADOS_PIDEN = ("activo", "desconectado")
ESTADOS_PENDIENTES = (EstadoComanda.abierta, EstadoComanda.atendida)
# `GET /op/comandas?estado=servida`: las más recientes [supuesto: un turno no sirve más que
# esto en la pantalla; la lista completa es del panel del dueño].
MAX_SERVIDAS = 50
MAX_PLATILLOS = 50  # búsqueda de «Agotado»
# AC-42.21: una comanda de una sola persona, después de la primera ronda y con más de esto, sale
# con «Confirma en la mesa» (una etiqueta, no un bloqueo). [supuesto] de la Spec 004 hasta D8.
PIEZAS_CONFIRMA_EN_LA_MESA = 12


def _no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


def credenciales_invalidas() -> ErrorCarta:
    """El mismo 401 para nombre equivocado, PIN equivocado, persona de baja o de otro
    restaurante (AC-26.2)."""
    return ErrorCarta("CREDENCIALES_INVALIDAS", "Nombre o PIN incorrectos.", 401)


def demasiados_intentos(espera: float) -> ErrorCarta:
    """429 de los topes de intentos y del bloqueo de la persona: el mismo mensaje para los tres
    (no dice si el bloqueado es el nombre o la dirección)."""
    segundos = max(1, int(espera + 0.999))
    return ErrorCarta(
        "DEMASIADOS_INTENTOS",
        "Demasiados intentos; espera un momento antes de volver a intentarlo.",
        429,
        cabeceras={"Retry-After": str(segundos)},
    )


# ---------------------------------------------------------------------------
# Quién opera
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PersonaActual:
    """La persona de la cookie, leída de la base en esta petición (activa, con el sello
    vigente y su restaurante activo). El rol sale de la fila, nunca del token."""

    id: UUID
    nombre: str
    rol: str
    restaurante_id: UUID
    restaurante_nombre: str
    restaurante_slug: str
    credencial: CredencialPersonal
    # El aparato autorizado desde el que actúa (T-3.27, ADR-019): toda acción lo vuelve a
    # comprobar después de su candado (`entrada.autor_activo`). Lo pone la dependencia.
    aparato_id: UUID | None = None


def sesion_revocada() -> ErrorCarta:
    return ErrorCarta("SESION_REVOCADA", "Tu acceso cambió; vuelve a entrar con tu PIN.", 401)


def sin_acceso() -> ErrorCarta:
    return ErrorCarta(
        "SESION_PERSONAL_INVALIDA", "Tu acceso no es válido; vuelve a entrar con tu PIN.", 401
    )


async def persona_actual(sesion: AsyncSession, credencial: CredencialPersonal) -> PersonaActual:
    """Comprobación por petición de la cookie (03 §2.1): persona activa de **ese** restaurante,
    restaurante activo y cookie emitida en o después de `sesiones_desde`. 401 si no."""
    fila = (
        await sesion.execute(
            select(PersonalRestaurante, RestauranteFila)
            .join(RestauranteFila, RestauranteFila.id == PersonalRestaurante.restaurante_id)
            .where(
                PersonalRestaurante.id == credencial.personal_id,
                PersonalRestaurante.restaurante_id == credencial.restaurante_id,
                PersonalRestaurante.activo.is_(True),
                RestauranteFila.activo.is_(True),
            )
        )
    ).first()
    if fila is None:
        raise sin_acceso()
    persona, restaurante = fila
    if not personal.sesion_vigente(persona, credencial.emitida_en):
        raise sesion_revocada()
    return PersonaActual(
        id=persona.id,
        nombre=persona.nombre,
        rol=str(persona.rol.value if hasattr(persona.rol, "value") else persona.rol),
        restaurante_id=restaurante.id,
        restaurante_nombre=restaurante.nombre,
        restaurante_slug=restaurante.slug,
        credencial=credencial,
    )


def _yo(
    persona_id: UUID,
    nombre: str,
    rol: str,
    restaurante: dict[str, Any],
    permisos: dict[str, list[str]],
) -> dict[str, Any]:
    return {
        "persona": {"id": str(persona_id), "nombre": nombre, "rol": rol},
        "restaurante": restaurante,
        "permisos": permisos.get(rol, []),
    }


async def sesion_de_persona(sesion: AsyncSession, persona: PersonaActual) -> dict[str, Any]:
    """`SesionPersonal` de quien acaba de entrar (o de quien opera)."""
    permisos = await permisos_rol.concedidos_por_rol(sesion, persona.restaurante_id)
    restaurante = {
        "id": str(persona.restaurante_id),
        "nombre": persona.restaurante_nombre,
        "slug": persona.restaurante_slug,
    }
    return _yo(persona.id, persona.nombre, persona.rol, restaurante, permisos)


# ---------------------------------------------------------------------------
# Acceso con PIN (US-26)
# ---------------------------------------------------------------------------


async def restaurante_por_slug(sesion: AsyncSession, slug: str) -> RestauranteFila:
    """El restaurante activo del `slug`; 404 si no existe o está inactivo. Un `slug` sin forma
    de `slug` (un NUL, 300 caracteres) da el mismo 404 **sin consultar** (revisión de T-3.4, B2;
    como `/p/menu/{slug}`)."""
    if len(slug) > LARGO_MAXIMO_SLUG or _SLUG.fullmatch(slug) is None:
        raise _no_encontrado()
    restaurante = await sesion.scalar(
        select(RestauranteFila).where(
            RestauranteFila.slug == slug, RestauranteFila.activo.is_(True)
        )
    )
    if restaurante is None:
        raise _no_encontrado()
    return restaurante


async def personal_para_entrar(
    sesion: AsyncSession, slug: str
) -> tuple[RestauranteFila, Sequence[PersonalRestaurante]]:
    """`GET /op/personal/{slug}`: los nombres activos, por nombre (AC-26.1). Sin PIN, sin rol."""
    restaurante = await restaurante_por_slug(sesion, slug)
    personas = (
        await sesion.scalars(
            select(PersonalRestaurante)
            .where(
                PersonalRestaurante.restaurante_id == restaurante.id,
                PersonalRestaurante.activo.is_(True),
            )
            .order_by(func.lower(PersonalRestaurante.nombre), PersonalRestaurante.id)
        )
    ).all()
    return restaurante, personas


_hash_de_relleno: str | None = None


async def hash_de_relleno() -> str:
    """Un hash Argon2id con los parámetros del servicio para verificar cuando la persona no
    existe: el tiempo de la respuesta no lo delata. Se calcula una vez por worker."""
    global _hash_de_relleno
    if _hash_de_relleno is None:
        _hash_de_relleno = await personal.hashear_pin("relleno-que-ningun-pin-iguala")
    return _hash_de_relleno


async def _hora_de_la_base(sesion: AsyncSession) -> datetime:
    hora = await sesion.scalar(select(func.clock_timestamp()))
    assert hora is not None
    return hora


class Topes(Protocol):
    """Lo que la ruta comprueba antes del hash (en memoria de su worker). `reservar` lanza el
    429 o deja el intento «en vuelo»; `soltar` lo cierra (con `fallo`, cuenta como fallo). Se
    llama a `soltar` exactamente una vez por cada `reservar` que no lanzó."""

    def reservar(self, restaurante_id: UUID) -> None: ...

    def soltar(self, restaurante_id: UUID, *, fallo: bool) -> None: ...


@dataclass(frozen=True)
class Acceso:
    credencial: CredencialPersonal
    persona: PersonaActual


async def entrar_con_pin(
    sesion: AsyncSession,
    slug: str,
    personal_id: UUID,
    pin: str,
    topes: Topes,
    aparato_id: UUID,
) -> Acceso:
    """Comprueba el PIN y devuelve la credencial para la cookie (AC-26.2, AC-26.3, AC-39.4).

    404 si el restaurante no existe, está inactivo o el `slug` no tiene forma de `slug` (sin
    consultar); 429 `DEMASIADOS_INTENTOS` (con `Retry-After`) si un tope de intentos se pasó o
    la persona está bloqueada, **sin** calcular el hash; 401 `CREDENCIALES_INVALIDAS` para todo
    lo demás. Confirma.

    El intento se **anota en la base antes del hash** (revisión de T-3.4, A1): un solo
    `UPDATE` suma el fallo y, desde el `INTENTOS_ANTES_DE_BLOQUEO`.º, bloquea; sólo pasa si la
    persona no está bloqueada. Así N intentos simultáneos sobre la misma persona no calculan
    más de `INTENTOS_ANTES_DE_BLOQUEO` hashes. El acierto lo deja en 0.

    El acierto anota en el aparato quién entró (AC-41.6) en la misma transacción; si el aparato
    dejó de estar autorizado mientras se verificaba el PIN, no hay cookie (`aparatos.rechazo`)."""
    restaurante = await restaurante_por_slug(sesion, slug)
    rid = restaurante.id
    datos_restaurante = (restaurante.nombre, restaurante.slug)
    topes.reservar(rid)  # 429 antes de tocar la persona y antes del hash
    fallo = True
    try:
        guardado = await _reservar_intento(sesion, rid, personal_id)
        if guardado is None:  # existe y está bloqueada
            fallo = False  # no se llegó a comprobar el PIN: no gasta el tope de la dirección
            espera = await _espera_del_bloqueo(sesion, rid, personal_id)
            await sesion.rollback()
            raise demasiados_intentos(espera)
        existe = guardado != ""
        if not existe:
            guardado = await hash_de_relleno()
        antes = await _antes_del_intento(sesion, rid, personal_id) if existe else None
        await sesion.commit()  # confirma el intento y suelta la conexión mientras se verifica
        try:
            bueno = await personal.verificar_pin(guardado, pin)
        except BaseException:
            # El pool de Argon2 no atendió (503) o se canceló: el PIN no se comprobó y el
            # intento no cuenta, ni en la base ni en las ventanas (tercera ronda, A1).
            fallo = False
            if antes is not None:
                await _deshacer_intento(sesion, rid, personal_id, antes)
            raise
        if not existe or not bueno:
            raise credenciales_invalidas()
        fila = (
            await sesion.execute(
                update(PersonalRestaurante)
                .where(
                    PersonalRestaurante.id == personal_id,
                    PersonalRestaurante.restaurante_id == rid,
                    PersonalRestaurante.activo.is_(True),
                    PersonalRestaurante.pin_hash == guardado,
                )
                .values(
                    intentos_fallidos=0,
                    bloqueado_hasta=None,
                    ultimo_acceso_en=func.clock_timestamp(),
                )
                .returning(
                    func.clock_timestamp(),
                    PersonalRestaurante.nombre,
                    PersonalRestaurante.rol,
                )
                .execution_options(synchronize_session=False)
            )
        ).first()
        if fila is None:  # baja o PIN reasignado mientras se verificaba
            raise credenciales_invalidas()
        fallo = False  # el PIN era bueno: no cuenta como fallo de la dirección
        if not await aparatos.anotar_entrada(sesion, aparato_id, rid, personal_id):
            # El PIN era bueno y sólo cayó el aparato: el intento reservado no cuenta (ni su
            # bloqueo), como cuando el pool de Argon2 no atiende (segunda ronda de T-3.27, R1).
            if antes is not None:
                await _deshacer_intento(sesion, rid, personal_id, antes)
            raise aparatos.rechazo()
        await sesion.commit()
    except BaseException:
        await sesion.rollback()
        raise
    finally:
        topes.soltar(rid, fallo=fallo)
    emitida_en, nombre, rol = fila
    credencial = CredencialPersonal(personal_id, rid, emitida_en, aparato_id)
    return Acceso(
        credencial,
        PersonaActual(
            id=personal_id,
            nombre=nombre,
            rol=str(rol.value if hasattr(rol, "value") else rol),
            restaurante_id=rid,
            restaurante_nombre=datos_restaurante[0],
            restaurante_slug=datos_restaurante[1],
            credencial=credencial,
            aparato_id=aparato_id,
        ),
    )


async def _reservar_intento(sesion: AsyncSession, rid: UUID, personal_id: UUID) -> str | None:
    """Anota el intento (un fallo más y, desde el `INTENTOS_ANTES_DE_BLOQUEO`.º, el bloqueo de
    1, 2, 4 … min) y devuelve el hash a verificar. `None` si la persona existe y está
    bloqueada; `""` si no existe (otro restaurante, inexistente o de baja)."""
    siguiente = PersonalRestaurante.intentos_fallidos + 1
    exceso = siguiente - INTENTOS_ANTES_DE_BLOQUEO
    # El exponente se acota **antes** de la potencia (tercera ronda, A2): `power` es `double
    # precision` y con `intentos_fallidos` grande desbordaba (500 a todo intento de la persona).
    # 2^5 = 32 ya pasa el tope de 30 min.
    minutos = func.least(
        func.power(2, func.least(func.greatest(exceso, 0), EXPONENTE_MAXIMO)), BLOQUEO_MAXIMO_MIN
    )
    hash_guardado = await sesion.scalar(
        update(PersonalRestaurante)
        .where(
            PersonalRestaurante.id == personal_id,
            PersonalRestaurante.restaurante_id == rid,
            PersonalRestaurante.activo.is_(True),
            or_(
                PersonalRestaurante.bloqueado_hasta.is_(None),
                PersonalRestaurante.bloqueado_hasta <= func.clock_timestamp(),
            ),
        )
        .values(
            intentos_fallidos=func.least(siguiente, 32000),
            bloqueado_hasta=case(
                (
                    siguiente >= INTENTOS_ANTES_DE_BLOQUEO,
                    func.clock_timestamp() + func.make_interval(0, 0, 0, 0, 0, 0, minutos * 60),
                ),
                else_=PersonalRestaurante.bloqueado_hasta,
            ),
        )
        .returning(PersonalRestaurante.pin_hash)
        .execution_options(synchronize_session=False)
    )
    if hash_guardado is not None:
        return str(hash_guardado)
    existe = await sesion.scalar(
        select(PersonalRestaurante.id).where(
            PersonalRestaurante.id == personal_id,
            PersonalRestaurante.restaurante_id == rid,
            PersonalRestaurante.activo.is_(True),
        )
    )
    return None if existe is not None else ""


@dataclass(frozen=True)
class _Antes:
    """Lo que el intento recién anotado cambió: los valores previos que deja su fila."""

    intentos: int
    bloqueado_hasta: datetime | None
    puesto: datetime | None  # el `bloqueado_hasta` que puso este intento


async def _antes_del_intento(sesion: AsyncSession, rid: UUID, personal_id: UUID) -> _Antes:
    """Dentro de la transacción del intento (aún sin confirmar): la fila ya tiene el fallo
    sumado. El bloqueo previo, si lo había, ya venció (si no, el `UPDATE` no habría pasado),
    así que equivale a `NULL`."""
    fila = (
        await sesion.execute(
            select(PersonalRestaurante.intentos_fallidos, PersonalRestaurante.bloqueado_hasta)
            .where(PersonalRestaurante.id == personal_id, PersonalRestaurante.restaurante_id == rid)
            .execution_options(populate_existing=True)
        )
    ).one()
    intentos, bloqueado = fila
    puesto = bloqueado if intentos >= INTENTOS_ANTES_DE_BLOQUEO else None
    return _Antes(intentos - 1, None if puesto is not None else bloqueado, puesto)


async def _deshacer_intento(
    sesion: AsyncSession, rid: UUID, personal_id: UUID, antes: _Antes
) -> None:
    """Resta el fallo y quita el bloqueo **si es el que puso este intento** (otro intento
    pudo cambiarlo después). No lanza: el error original es el que sale."""
    try:
        await sesion.rollback()
        await sesion.execute(
            update(PersonalRestaurante)
            .where(PersonalRestaurante.id == personal_id, PersonalRestaurante.restaurante_id == rid)
            .values(
                intentos_fallidos=func.greatest(PersonalRestaurante.intentos_fallidos - 1, 0),
                bloqueado_hasta=case(
                    (
                        PersonalRestaurante.bloqueado_hasta == antes.puesto,
                        antes.bloqueado_hasta,
                    ),
                    else_=PersonalRestaurante.bloqueado_hasta,
                )
                if antes.puesto is not None
                else PersonalRestaurante.bloqueado_hasta,
            )
            .execution_options(synchronize_session=False)
        )
        await sesion.commit()
    except Exception as error:  # el 503 original importa más
        log.warning("entrar: no se pudo deshacer un intento (%s)", type(error).__name__)
        await sesion.rollback()


async def _espera_del_bloqueo(sesion: AsyncSession, rid: UUID, personal_id: UUID) -> float:
    fila = (
        await sesion.execute(
            select(PersonalRestaurante.bloqueado_hasta, func.clock_timestamp()).where(
                PersonalRestaurante.id == personal_id, PersonalRestaurante.restaurante_id == rid
            )
        )
    ).first()
    if fila is None or fila[0] is None:
        return 1.0
    return max(1.0, (fila[0] - fila[1]).total_seconds())


# ---------------------------------------------------------------------------
# La foto del restaurante: mesas y personal (GET /op/mesas y la línea)
# ---------------------------------------------------------------------------


def _iso(momento: datetime | None) -> str | None:
    return None if momento is None else momento.isoformat()


def _valor(estado: Any) -> str:
    return str(estado.value if hasattr(estado, "value") else estado)


def _estado_de_mesa(grupal: SesionGrupal | None) -> str:
    if grupal is None:
        return "libre"
    if grupal.estado in ESTADOS_ABIERTOS:
        return "abierta"
    return grupal.estado  # `cuenta_cerrada` o `pagada`


async def estados_de_orden(sesion: AsyncSession, sesion_ids: Sequence[UUID]) -> dict[UUID, str]:
    """El estado de la orden de cada comensal de estas sesiones que **sigue pidiendo**
    (`activo` o `desconectado`), para el piso (decisión de Calvin del 13 de diciembre, T-3.11):
    `armando` con platillos vigentes, `armando_vacia`, `lista`, `no_va_a_pedir` o `enviada`. Sin
    ninguna orden, no sale. Tres consultas por índice para todo el restaurante."""
    if not sesion_ids:
        return {}
    ordenes = (
        await sesion.execute(
            select(OrdenPersonal.id, OrdenPersonal.miembro_id, OrdenPersonal.estado)
            .join(MiembroSesion, MiembroSesion.id == OrdenPersonal.miembro_id)
            .where(
                OrdenPersonal.sesion_id.in_(sesion_ids),
                MiembroSesion.estado.in_(ESTADOS_PIDEN),
            )
        )
    ).all()
    if not ordenes:
        return {}
    ids = [o for o, _, _ in ordenes]
    con_items = set(
        (
            await sesion.scalars(
                select(ItemOrden.orden_id)
                .where(ItemOrden.orden_id.in_(ids), ItemOrden.estado == "vigente")
                .distinct()
            )
        ).all()
    )
    en_comanda = set(
        (
            await sesion.scalars(
                select(ComandaOrden.orden_id).where(ComandaOrden.orden_id.in_(ids))
            )
        ).all()
    )
    vivas: dict[UUID, str] = {}
    enviadas: dict[UUID, str] = {}
    for oid, miembro, estado in ordenes:
        if estado == "armando":
            vivas[miembro] = "armando" if oid in con_items else "armando_vacia"
        elif estado == "confirmada":
            vivas[miembro] = "lista" if oid in con_items else "no_va_a_pedir"
        elif estado == "enviada":
            # Una `enviada` sin comanda es un «No voy a pedir» de la ronda 1 (T-3.23).
            if oid in en_comanda:
                enviadas[miembro] = "enviada"
            else:
                enviadas.setdefault(miembro, "no_va_a_pedir")
    return {**enviadas, **vivas}


def orden_para_el_personal(estado: str | None) -> str | None:
    """`armando_vacia` se ve como `armando` (`EstadoOrdenOp`)."""
    return "armando" if estado == "armando_vacia" else estado


async def _mesas(
    sesion: AsyncSession, restaurante_id: UUID, *, mesa_id: UUID | None = None
) -> tuple[list[dict[str, Any]], dict[UUID, SesionGrupal], dict[UUID, str]]:
    """Cada mesa activa con su sesión viva (si la hay) y lo que el personal ve de ella
    (AC-28.1). Devuelve también la sesión viva de cada mesa y el estado de la orden de cada
    comensal que sigue pidiendo (`estados_de_orden`)."""
    consulta = select(Mesa).where(Mesa.restaurante_id == restaurante_id, Mesa.activa.is_(True))
    if mesa_id is not None:
        consulta = consulta.where(Mesa.id == mesa_id)
    # `populate_existing`: la marca de «No había nadie» se escribe con un `UPDATE` sin sincronizar
    # la sesión (`ciclo.marcar_mesa`), y el detalle que responde «Liberar» se lee en la misma.
    mesas = (
        await sesion.scalars(
            consulta.order_by(Mesa.numero, Mesa.id).execution_options(populate_existing=True)
        )
    ).all()
    if not mesas:
        return [], {}, {}
    ids_mesa = [m.id for m in mesas]
    vivas = (
        await sesion.scalars(
            select(SesionGrupal).where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.mesa_id.in_(ids_mesa),
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
            )
        )
    ).all()
    por_mesa = {g.mesa_id: g for g in vivas}
    ids_sesion = [g.id for g in vivas]
    comensales: Counter[UUID] = Counter()
    avisos_pagado: Counter[UUID] = Counter()
    listos: Counter[UUID] = Counter()
    llamadas: Counter[UUID] = Counter()
    ultima: dict[UUID, dict[str, Any]] = {}
    sin_confirmar: set[UUID] = set()
    estados_orden = await estados_de_orden(sesion, ids_sesion)
    if ids_sesion:
        en_lugar: set[UUID] = set()
        for mid, sid, estado, aviso, validado in (
            await sesion.execute(
                select(
                    MiembroSesion.id,
                    MiembroSesion.sesion_id,
                    MiembroSesion.estado,
                    MiembroSesion.aviso_pagado_en,
                    MiembroSesion.pago_validado_en,
                ).where(MiembroSesion.sesion_id.in_(ids_sesion))
            )
        ).all():
            if estado not in ESTADOS_SIN_LUGAR:
                comensales[sid] += 1
                en_lugar.add(mid)
            if aviso is not None and validado is None and estado != "retirado":
                avisos_pagado[sid] += 1
            if estados_orden.get(mid) == "armando":
                sin_confirmar.add(sid)
        for sid, miembro in (
            await sesion.execute(
                select(OrdenPersonal.sesion_id, OrdenPersonal.miembro_id).where(
                    OrdenPersonal.sesion_id.in_(ids_sesion),
                    OrdenPersonal.estado == "confirmada",
                )
            )
        ).all():
            if miembro in en_lugar:
                listos[sid] += 1
        for sid, cuantas in (
            await sesion.execute(
                select(LlamadaMesero.sesion_id, func.count())
                .where(
                    LlamadaMesero.sesion_id.in_(ids_sesion),
                    LlamadaMesero.atendida_en.is_(None),
                    servicio_sesion.llamada_de_un_comensal(),
                )
                .group_by(LlamadaMesero.sesion_id)
            )
        ).all():
            llamadas[sid] = cuantas
        ultimas = (
            select(Comanda.sesion_id, func.max(Comanda.secuencia).label("secuencia"))
            .where(Comanda.sesion_id.in_(ids_sesion))
            .group_by(Comanda.sesion_id)
            .subquery()
        )
        for cid, sid, secuencia, estado, creada_en in (
            await sesion.execute(
                select(
                    Comanda.id,
                    Comanda.sesion_id,
                    Comanda.secuencia,
                    Comanda.estado,
                    Comanda.creada_en,
                ).join(
                    ultimas,
                    and_(
                        ultimas.c.sesion_id == Comanda.sesion_id,
                        ultimas.c.secuencia == Comanda.secuencia,
                    ),
                )
            )
        ).all():
            ultima[sid] = {
                "id": str(cid),
                "secuencia": secuencia,
                "estado": _valor(estado),
                "creada_en": _iso(creada_en),
            }
    # La última acción de cada mesa (T-3.12): la pone el servidor, avisa y entra en la huella;
    # los minutos, el color y el recordatorio los calcula el teléfono (AC-30.6, AC-40.9).
    acciones = await servicio_sesion.ultimas_acciones(sesion, ids_sesion)
    llaves_en_curso = await _llaves_en_curso(sesion, restaurante_id, ids_mesa, por_mesa)
    marcas = await _marcas_de_mesa(sesion, mesas)
    # Comensales de los que alguien dijo «No lo conozco» y siguen en la mesa (AC-42.16).
    dudas: Counter[UUID] = Counter(
        sid
        for sid, _ in {
            (d.sesion_id, d.sobre_miembro_id)
            for d in await servicio_sesion.dudas_pendientes(sesion, ids_sesion)
        }
    )
    resultado = []
    for m in mesas:
        g = por_mesa.get(m.id)
        resultado.append(
            {
                "id": str(m.id),
                "numero": m.numero,
                "capacidad": m.capacidad,
                "estado": _estado_de_mesa(g),
                "sesion_id": str(g.id) if g else None,
                "abierta_en": _iso(g.inicio) if g else None,
                "ultima_accion_en": _iso(acciones.get(g.id)) if g else None,
                "comensales": comensales[g.id] if g else 0,
                "listos": listos[g.id] if g else 0,
                "entrada_cerrada": bool(g.entrada_cerrada) if g else False,
                "avisos_pagado": avisos_pagado[g.id] if g else 0,
                "llamadas_pendientes": llamadas[g.id] if g else 0,
                "ultima_comanda": ultima.get(g.id) if g else None,
                "platillos_sin_confirmar": g.id in sin_confirmar if g else False,
                "llave_en_curso": llaves_en_curso.get(m.id),
                "marcada": marcas.get(m.id),
                "dudas": dudas[g.id] if g else 0,
            }
        )
    return resultado, por_mesa, estados_orden


async def _llaves_en_curso(
    sesion: AsyncSession,
    restaurante_id: UUID,
    ids_mesa: Sequence[UUID],
    por_mesa: dict[UUID, SesionGrupal],
) -> dict[UUID, dict[str, Any]]:
    """La llave del personal (o del dueño) que hoy mete a cada mesa, sin cifras ni QR (AC-42.4,
    AC-42.11): «Entraron N de M» mientras vive. Una por mesa (`uq_llave_mesa_del_personal`). La
    de una sesión que ya terminó no sale: no mete a nadie a la siguiente (I8 de T-4.22)."""
    filas = (
        await sesion.scalars(
            select(LlaveMesa)
            .where(
                LlaveMesa.restaurante_id == restaurante_id,
                LlaveMesa.mesa_id.in_(ids_mesa),
                LlaveMesa.dada_por != "comensal",
                LlaveMesa.sustituida_en.is_(None),
                LlaveMesa.vence_en > func.clock_timestamp(),
            )
            .execution_options(populate_existing=True)
        )
    ).all()
    en_curso: dict[UUID, dict[str, Any]] = {}
    for llave in filas:
        viva = por_mesa.get(llave.mesa_id)
        if llave.sesion_id is not None and (viva is None or llave.sesion_id != viva.id):
            continue
        en_curso[llave.mesa_id] = {
            "cupo": llave.cupo,
            "entradas": llave.entradas_cifras + llave.entradas_qr,
            "vence_en": _iso(llave.vence_en),
            "dada_por": llave.dada_por,
        }
    return en_curso


async def _marcas_de_mesa(
    sesion: AsyncSession, mesas: Sequence[Mesa]
) -> dict[UUID, dict[str, Any]]:
    """La marca de «No había nadie» de cada mesa marcada, con quién la puso (AC-42.20)."""
    marcadas = [m for m in mesas if m.marcada_en is not None]
    if not marcadas:
        return {}
    personas = await _nombres_personal(
        sesion, {m.marcada_por_personal_id for m in marcadas if m.marcada_por_personal_id}
    )
    usuarios = {u for m in marcadas if (u := m.marcada_por_usuario_id)}
    visibles: dict[UUID, str | None] = {}
    if usuarios:
        filas = await sesion.execute(
            select(Usuario.id, Usuario.nombre_display).where(Usuario.id.in_(usuarios))
        )
        visibles = {uid: nombre for uid, nombre in filas.all()}
    return {
        m.id: {
            "marcada_en": _iso(m.marcada_en),
            "por": "personal" if m.marcada_por_personal_id else "dueno",
            "por_nombre": (
                personas.get(m.marcada_por_personal_id)
                if m.marcada_por_personal_id
                else visibles.get(m.marcada_por_usuario_id)
                if m.marcada_por_usuario_id
                else None
            ),
        }
        for m in marcadas
    }


@dataclass(frozen=True)
class FotoRestaurante:
    """Lo que ve el personal de un restaurante, igual para todos; `yo` se añade por persona.
    `personas`: id → (nombre, rol, sesiones_desde) del personal **activo**."""

    restaurante_id: UUID
    restaurante: dict[str, Any]
    contenido: dict[str, Any]
    huella: str
    personas: dict[UUID, tuple[str, str, datetime]] = field(default_factory=dict)
    permisos: dict[str, list[str]] = field(default_factory=dict)
    # Los aparatos autorizados (T-3.27): fuera de la huella; sólo revalidan la línea (AC-41.5).
    aparatos: frozenset[UUID] = frozenset()
    # Los usuarios que son dueños activos (`permisos.ROLES_DUENO`, T-3.7): fuera de la huella;
    # sólo revalidan la línea del panel (`version_del_dueno`).
    duenos: frozenset[UUID] = frozenset()
    # Cuándo cambia la foto sin que nadie escriba (T-4.4): vence la primera llave en curso (deja
    # de salir en `llave_en_curso`) o el primer aparato por no usarse (AC-41.11). La memoria del
    # piso no la guarda más allá de esa hora.
    caduca_en: datetime | None = None
    # Lo que se calcula una vez por foto y vive lo que ella en la memoria del piso (T-4.4): las
    # comandas pendientes de `GET /op/comandas` con su `ETag` (`comandas_del_piso`).
    extras: dict[str, Any] = field(default_factory=dict, compare=False, repr=False)

    def cuerpo(self, persona_id: UUID) -> dict[str, Any]:
        nombre, rol, _ = self.personas[persona_id]
        yo = _yo(persona_id, nombre, rol, self.restaurante, self.permisos)
        return {"yo": yo, **self.contenido}

    def cuerpo_del_dueno(self) -> dict[str, Any]:
        """`GET /admin/restaurantes/{rid}/mesas-vivo` (T-3.7): sin persona (el dueño no es
        personal, Spec 001 [ACLARAR-6]) y con todos los permisos (AC-36.6)."""
        yo = {
            "persona": None,
            "restaurante": self.restaurante,
            "permisos": list(permisos_rol.PERMISOS),
        }
        return {"yo": yo, **self.contenido}


def _huella(datos: Any) -> str:
    return hashlib.sha256(
        json.dumps(datos, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


async def leer_foto(sesion: AsyncSession, restaurante_id: UUID) -> FotoRestaurante:
    """La foto desde la base. `avisos.SinAcceso("restaurante_inactivo")` si el restaurante no
    existe o está inactivo: cierra todas sus líneas."""
    restaurante = await sesion.get(RestauranteFila, restaurante_id, populate_existing=True)
    if restaurante is None or not restaurante.activo:
        raise avisos.SinAcceso("restaurante_inactivo")
    ajustes = await sesion.get(AjusteRestaurante, restaurante_id, populate_existing=True)
    personas = {
        p.id: (p.nombre, _valor(p.rol), p.sesiones_desde)
        for p in (
            await sesion.scalars(
                select(PersonalRestaurante)
                .where(
                    PersonalRestaurante.restaurante_id == restaurante_id,
                    PersonalRestaurante.activo.is_(True),
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    }
    permisos = await permisos_rol.concedidos_por_rol(sesion, restaurante_id)
    mesas, _, estados_orden = await _mesas(sesion, restaurante_id)
    contenido = {
        "ajustes": {
            "amarillo_min": ajustes.estatus_amarillo_min if ajustes else 20,
            "rojo_min": ajustes.estatus_rojo_min if ajustes else 40,
            "recordatorio_min": ajustes.recordatorio_min if ajustes else 30,
            # «Cerrar primero» una sesión 2 h en rojo al «Dar entrada» (AC-42.18, T-4.23).
            "cerrar_primero_min": entrada.minutos_para_cerrar_primero(
                ajustes.estatus_rojo_min if ajustes else 40,
                ajustes.rojo_aprobacion_min if ajustes else 120,
            ),
        },
        "mesas": mesas,
    }
    datos_restaurante = {
        "id": str(restaurante.id),
        "nombre": restaurante.nombre,
        "slug": restaurante.slug,
    }
    huella = _huella(
        {
            "c": contenido,
            "r": datos_restaurante,
            "p": permisos,
            "x": await _lo_que_cambia_el_piso(sesion, restaurante_id),
            # El estado de la orden de cada comensal (T-3.11): el detalle lo muestra
            # (`MiembroOp.orden`) y la pantalla sólo relee con un `cambio`.
            "o": sorted([str(m), e] for m, e in estados_orden.items()),
        }
    )
    vigentes, vence_aparato = await aparatos.vigentes_y_primer_vencimiento(sesion, restaurante_id)
    vencimientos = [
        datetime.fromisoformat(m["llave_en_curso"]["vence_en"])
        for m in mesas
        if m.get("llave_en_curso") and m["llave_en_curso"].get("vence_en")
    ]
    if vence_aparato is not None:
        vencimientos.append(vence_aparato)
    return FotoRestaurante(
        restaurante_id=restaurante_id,
        restaurante=datos_restaurante,
        contenido=contenido,
        huella=huella,
        caduca_en=min(vencimientos) if vencimientos else None,
        personas=personas,
        permisos=permisos,
        aparatos=vigentes,
        duenos=frozenset(
            (
                await sesion.scalars(
                    select(OperadorRestaurante.usuario_id).where(
                        OperadorRestaurante.restaurante_id == restaurante_id,
                        OperadorRestaurante.activo.is_(True),
                        OperadorRestaurante.rol.in_(permisos_rol.ROLES_DUENO),
                    )
                )
            ).all()
        ),
    )


async def foto_del_piso(
    sesion: AsyncSession, restaurante_id: UUID, *, de_la_base: bool = False
) -> FotoRestaurante:
    """La foto del piso de la memoria del worker si está vigente; si no (o con `de_la_base`), de
    la base, y se guarda con la generación tomada **antes** de leer (`avisos.memoria_piso`, las
    reglas de `sesion.foto_de_sesion`). La usan `GET /op/mesas`, las líneas del personal y del
    panel y `mesas-vivo` (T-4.4: la foto son ≈ 23 consultas y la armaban cada pantalla y cada
    aviso; su costo, en `docs/plan/perf/2026-12-19-carga-local.md`). Nunca vive más allá de
    `caduca_en` (la primera llave en curso o el primer aparato que vence: el reloj no avisa)."""
    memoria = avisos.memoria_piso
    if not de_la_base:
        guardada: FotoRestaurante | None = memoria.obtener(restaurante_id)
        if guardada is not None:
            return guardada
    generacion = memoria.generacion(restaurante_id)
    foto = await leer_foto(sesion, restaurante_id)
    vida = None
    if foto.caduca_en is not None:
        vida = (foto.caduca_en - datetime.now(UTC)).total_seconds()
    memoria.guardar(foto, generacion, vida_maxima=vida)
    return foto


async def decidir_con_el_piso[T](
    sesion: AsyncSession, restaurante_id: UUID, decidir: Callable[[FotoRestaurante], T]
) -> tuple[FotoRestaurante, T]:
    """`decidir(foto)` con la foto del piso de la memoria y, si rechaza (`avisos.SinAcceso`),
    con una **recién leída**: sólo una foto recién leída puede rechazar (revisión de T-4.4, B2;
    la misma regla que `sesion.estado`). Un aparato recién autorizado, una persona recién dada
    de alta o un dueño recién añadido no avisan siempre (el `INSERT` de `aparato_personal` no
    pasa por el disparador) y, con N workers, una invalidación local no basta: sin esto la foto
    de la memoria los rechazaba hasta 60 s. Un rechazo con la foto recién leída es definitivo
    (no se relee dos veces). Devuelve la foto con la que se decidió."""
    guardada: FotoRestaurante | None = avisos.memoria_piso.obtener(restaurante_id)
    if guardada is not None and guardada.restaurante_id == restaurante_id:
        try:
            return guardada, decidir(guardada)
        except avisos.SinAcceso:
            pass  # de la base una sola vez, también al rechazar
    foto = await foto_del_piso(sesion, restaurante_id, de_la_base=True)
    return foto, decidir(foto)


async def _lo_que_cambia_el_piso(sesion: AsyncSession, restaurante_id: UUID) -> dict[str, Any]:
    """Lo que sirven `GET /op/mesas` y `GET /op/comandas` y no siempre cambia el contenido de
    las mesas (revisión de T-3.4, B1): atender la comanda 1 con la 2 abierta en la misma mesa,
    la comanda de una mesa ya cerrada, la llamada A atendida mientras llega la B. Entra en la
    huella (la versión de la línea); T-3.6 lee las dos rutas en cada aviso."""
    pendientes = (
        await sesion.execute(
            select(Comanda.id, Comanda.estado)
            .where(Comanda.restaurante_id == restaurante_id, Comanda.estado.in_(ESTADOS_PENDIENTES))
            .order_by(Comanda.id)
        )
    ).all()
    items = (
        (
            await sesion.execute(
                select(ItemOrden.id, ItemOrden.estado, ItemOrden.cantidad, ItemOrden.notas)
                .join(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
                .where(ComandaOrden.comanda_id.in_([cid for cid, _ in pendientes]))
                .order_by(ItemOrden.id)
            )
        ).all()
        if pendientes
        else []
    )
    llamadas = (
        await sesion.scalars(
            select(LlamadaMesero.id)
            .join(SesionGrupal, SesionGrupal.id == LlamadaMesero.sesion_id)
            .join(Mesa, Mesa.id == LlamadaMesero.mesa_id)
            .where(
                LlamadaMesero.restaurante_id == restaurante_id,
                LlamadaMesero.atendida_en.is_(None),
                servicio_sesion.llamada_de_un_comensal(),
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
                Mesa.activa.is_(True),
            )
            .order_by(LlamadaMesero.id)
        )
    ).all()
    pagos = (
        await sesion.scalars(
            select(MiembroSesion.id)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
                MiembroSesion.aviso_pagado_en.is_not(None),
                MiembroSesion.pago_validado_en.is_(None),
            )
            .order_by(MiembroSesion.id)
        )
    ).all()
    # «No lo conozco» (T-4.23): el detalle lo cuenta por comensal (`MiembroOp.no_lo_conocen`) y
    # el piso sólo por mesa; una segunda duda sobre el mismo comensal no cambia el piso.
    vivas = (
        await sesion.scalars(
            select(SesionGrupal.id).where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
            )
        )
    ).all()
    dudas = await servicio_sesion.dudas_pendientes(sesion, vivas)
    return {
        "comandas": [[str(cid), _valor(estado)] for cid, estado in pendientes],
        "items": [[str(i), e, c, n] for i, e, c, n in items],
        "llamadas": [str(x) for x in llamadas],
        "pagos": [str(x) for x in pagos],
        "dudas": sorted([str(d.sobre_miembro_id), str(d.por_miembro_id)] for d in dudas),
    }


def version_para(
    foto: FotoRestaurante, credencial: CredencialPersonal, aparato_id: UUID | None
) -> str:
    """**La** versión que ve una persona: el `ETag` de `GET /op/mesas` y el de su línea.
    `avisos.SinAcceso` si ya no vale (AC-40.11) o si su aparato ya no está autorizado
    (AC-41.5: dado de baja, vencido o autorizado en otro restaurante)."""
    if foto.restaurante_id != credencial.restaurante_id:
        raise avisos.SinAcceso("restaurante_inactivo")
    if aparato_id is None or aparato_id not in foto.aparatos:
        raise avisos.SinAcceso("aparato_no_autorizado")
    if aparato_id != credencial.aparato_id:
        # Defensa en profundidad (AC-41.13, T-4.15): hoy no se alcanza. `GET /op/mesas` y la
        # línea fijan `aparato_id` con lo que `personal_actual` ya comparó contra el `apa` de la
        # cookie; con la línea abierta, una baja o un vencimiento salen antes como `fin`
        # `aparato_no_autorizado`. Queda por si una ruta nueva llama aquí con otro aparato.
        raise avisos.SinAcceso("sesion_revocada")
    datos = foto.personas.get(credencial.personal_id)
    if datos is None:
        raise avisos.SinAcceso("persona_inactiva")
    nombre, rol, sesiones_desde = datos
    if credencial.emitida_en < sesiones_desde:
        raise avisos.SinAcceso("sesion_revocada")
    if credencial.emitida_en + VIGENCIA_PERSONAL <= datetime.now(UTC):
        # La cookie venció con la línea abierta (revisión de T-3.4, B5): el teléfono vuelve
        # a la pantalla del PIN, como con un PIN reasignado.
        raise avisos.SinAcceso("sesion_revocada")
    digesto = hashlib.sha256(
        f"{foto.huella}:{credencial.personal_id}:{rol}:{nombre}".encode()
    ).hexdigest()
    return f'"{digesto[:32]}"'


def version_del_dueno(foto: FotoRestaurante, restaurante_id: UUID, usuario_id: UUID) -> str:
    """La versión que ve el dueño en su panel (T-3.7): el `ETag` de `mesas-vivo` y el de su
    línea. `avisos.SinAcceso("acceso_revocado")` si ya no es dueño activo del restaurante (lo
    dieron de baja o le cambiaron el rol), `restaurante_inactivo` si el restaurante cerró."""
    if foto.restaurante_id != restaurante_id:
        raise avisos.SinAcceso("restaurante_inactivo")
    if usuario_id not in foto.duenos:
        raise avisos.SinAcceso("acceso_revocado")
    # Sin el usuario (ronda de la maestra, C3): `cuerpo_del_dueno` es el mismo para todo dueño
    # del restaurante (sin persona y con todos los permisos), así que su versión también. El
    # prefijo la separa de la de cualquier persona del personal (que lleva su id, rol y nombre).
    digesto = hashlib.sha256(f"{foto.huella}:dueno".encode()).hexdigest()
    return f'"{digesto[:32]}"'


def version_de_dueno(restaurante_id: UUID, usuario_id: UUID) -> avisos.Version:
    def version(foto: FotoRestaurante) -> str:
        return version_del_dueno(foto, restaurante_id, usuario_id)

    return version


def version_de(credencial: CredencialPersonal, aparato_id: UUID | None) -> avisos.Version:
    def version(foto: FotoRestaurante) -> str:
        return version_para(foto, credencial, aparato_id)

    return version


def lector_de_restaurante(fabrica: async_sessionmaker[AsyncSession]) -> avisos.Lector:
    """El lector del canal del restaurante (`avisos.registro.restaurante`): una sesión propia
    que suelta al terminar; de la memoria del piso si está vigente (T-4.4)."""

    async def leer(restaurante_id: UUID, *, de_la_base: bool = False) -> FotoRestaurante:
        async with fabrica() as sesion:
            return await foto_del_piso(sesion, restaurante_id, de_la_base=de_la_base)

    return leer


# La línea del personal lee con las sesiones de la aplicación (en las pruebas, la base de
# pruebas: `tests/conftest.py` fija la URL antes de importar `app.db`).
avisos.registro.restaurante.lector = lector_de_restaurante(async_session)


# ---------------------------------------------------------------------------
# Comandas y llamadas (US-13, US-14)
# ---------------------------------------------------------------------------


async def _nombres_personal(sesion: AsyncSession, ids: set[UUID]) -> dict[UUID, str]:
    if not ids:
        return {}
    filas = await sesion.execute(
        select(PersonalRestaurante.id, PersonalRestaurante.nombre).where(
            PersonalRestaurante.id.in_(ids)
        )
    )
    return {pid: nombre for pid, nombre in filas.all()}


async def _nombres_de_autores(
    sesion: AsyncSession, comandas: Sequence[Comanda]
) -> dict[UUID, str | None]:
    """Nombre de quien atendió o sirvió cada comanda (T-4.19, AC-13.6): la persona por su
    `nombre` y el dueño por su `nombre_display`, como el historial del detalle de la mesa
    (`ciclo._nombres`). Los ids de persona y de usuario son UUID distintos: un solo mapa."""
    personas = {
        p for c in comandas for p in (c.atendida_por_personal_id, c.servida_por_personal_id) if p
    }
    usuarios = {
        u for c in comandas for u in (c.atendida_por_usuario_id, c.servida_por_usuario_id) if u
    }
    nombres: dict[UUID, str | None] = dict(await _nombres_personal(sesion, personas))
    if usuarios:
        filas = await sesion.execute(
            select(Usuario.id, Usuario.nombre_display).where(Usuario.id.in_(usuarios))
        )
        nombres.update((uid, visible) for uid, visible in filas.all())
    return nombres


def _autor(
    nombres: dict[UUID, str | None], persona_id: UUID | None, usuario_id: UUID | None
) -> str | None:
    autor = persona_id or usuario_id
    return nombres.get(autor) if autor else None


async def _numeros_de_mesa(sesion: AsyncSession, ids: set[UUID]) -> dict[UUID, int]:
    filas = await sesion.execute(select(Mesa.id, Mesa.numero).where(Mesa.id.in_(ids)))
    return {mid: numero for mid, numero in filas.all()}


async def _comandas_op(sesion: AsyncSession, comandas: Sequence[Comanda]) -> list[dict[str, Any]]:
    """Cada comanda con su mesa y sus ítems por comensal (AC-13.1)."""
    if not comandas:
        return []
    ids = [c.id for c in comandas]
    numeros = await _numeros_de_mesa(sesion, {c.mesa_id for c in comandas})
    filas = (
        await sesion.execute(
            select(
                ComandaOrden.comanda_id,
                MiembroSesion.id,
                MiembroSesion.alias,
                ItemOrden,
                Platillo.nombre,
            )
            .join(OrdenPersonal, OrdenPersonal.id == ComandaOrden.orden_id)
            .join(MiembroSesion, MiembroSesion.id == OrdenPersonal.miembro_id)
            .join(ItemOrden, ItemOrden.orden_id == OrdenPersonal.id)
            .join(Platillo, Platillo.id == ItemOrden.platillo_id)
            .where(ComandaOrden.comanda_id.in_(ids))
            .order_by(MiembroSesion.unido_en, MiembroSesion.id, ItemOrden.id)
        )
    ).all()
    por_comanda: dict[UUID, dict[UUID, dict[str, Any]]] = defaultdict(dict)
    # «Confirma en la mesa» (AC-42.21): quiénes tienen ítems vigentes y cuántas piezas.
    con_items: dict[UUID, set[UUID]] = defaultdict(set)
    piezas: Counter[UUID] = Counter()
    for comanda_id, miembro_id, alias, item, nombre in filas:
        if item.estado == "vigente":
            con_items[comanda_id].add(miembro_id)
            piezas[comanda_id] += item.cantidad
        comensal = por_comanda[comanda_id].setdefault(
            miembro_id,
            {"miembro_id": str(miembro_id), "alias": alias or "Comensal", "items": []},
        )
        comensal["items"].append(
            {
                "item_id": str(item.id),
                "nombre": nombre,
                "cantidad": item.cantidad,
                "notas": item.notas,
                "estado": item.estado,
            }
        )
    nombres = await _nombres_de_autores(sesion, comandas)
    telefonos = await _telefonos_en_la_mesa(sesion, {c.sesion_id for c in comandas})
    return [
        {
            "id": str(c.id),
            "mesa_id": str(c.mesa_id),
            "mesa_numero": numeros.get(c.mesa_id, 0),
            "sesion_id": str(c.sesion_id),
            "secuencia": c.secuencia,
            "estado": _valor(c.estado),
            "creada_en": _iso(c.creada_en),
            "atendida_en": _iso(c.atendida_en),
            "servida_en": _iso(c.servida_en),
            "atendida_por": _autor(nombres, c.atendida_por_personal_id, c.atendida_por_usuario_id),
            "servida_por": _autor(nombres, c.servida_por_personal_id, c.servida_por_usuario_id),
            "total_estimado": str(c.total_estimado),
            "num_comensales": max(1, c.num_comensales),
            "por_comensal": list(por_comanda.get(c.id, {}).values()),
            "telefonos_en_la_mesa": telefonos.get(c.sesion_id),
            "confirma_en_la_mesa": (
                c.secuencia > 1
                and len(con_items[c.id]) == 1
                and piezas[c.id] > PIEZAS_CONFIRMA_EN_LA_MESA
            ),
        }
        for c in comandas
    ]


async def _telefonos_en_la_mesa(sesion: AsyncSession, sesion_ids: set[UUID]) -> dict[UUID, int]:
    """«N teléfonos en la mesa» (AC-42.19): los comensales en la mesa **al leer** (ni retirados
    ni flotantes), por sesión viva; una comanda de una sesión que ya terminó no lleva el dato
    (nadie está ya en esa mesa). Lectura de la maestra del 18 de diciembre (04 §11)."""
    if not sesion_ids:
        return {}
    filas = await sesion.execute(
        select(MiembroSesion.sesion_id, func.count())
        .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
        .where(
            MiembroSesion.sesion_id.in_(sesion_ids),
            SesionGrupal.estado.in_(ESTADOS_VIVOS),
            MiembroSesion.estado.not_in(ESTADOS_SIN_LUGAR),
        )
        .group_by(MiembroSesion.sesion_id)
    )
    cuantos = {sid: int(n) for sid, n in filas.all()}
    vivas = (
        await sesion.scalars(
            select(SesionGrupal.id).where(
                SesionGrupal.id.in_(sesion_ids), SesionGrupal.estado.in_(ESTADOS_VIVOS)
            )
        )
    ).all()
    return {sid: cuantos.get(sid, 0) for sid in vivas}


async def _llamadas_op(
    sesion: AsyncSession, llamadas: Sequence[LlamadaMesero]
) -> list[dict[str, Any]]:
    if not llamadas:
        return []
    numeros = await _numeros_de_mesa(sesion, {ll.mesa_id for ll in llamadas})
    return [
        {
            "id": str(ll.id),
            "mesa_id": str(ll.mesa_id),
            "mesa_numero": numeros.get(ll.mesa_id, 0),
            "motivo": ll.motivo,
            "creada_en": _iso(ll.creada_en),
            "atendida_en": _iso(ll.atendida_en),
        }
        for ll in llamadas
    ]


async def comandas_pendientes(
    sesion: AsyncSession, restaurante_id: UUID, estado: str | None = None
) -> ComandasOp:
    """`GET /op/comandas` (AC-13.1, AC-14.1): las comandas de la más antigua a la más nueva
    (sin `estado`, las `abierta` y `atendida` de todo el restaurante, también las de una mesa
    ya cerrada: ninguna se pierde) y las llamadas sin atender de las mesas vivas, aparte (una
    llamada se distingue de una comanda)."""
    consulta = select(Comanda).where(Comanda.restaurante_id == restaurante_id)
    if estado is None:
        consulta = consulta.where(Comanda.estado.in_(ESTADOS_PENDIENTES)).order_by(
            Comanda.creada_en, Comanda.id
        )
        comandas = list((await sesion.scalars(consulta)).all())
    elif estado == EstadoComanda.servida.value:
        recientes = (
            await sesion.scalars(
                consulta.where(Comanda.estado == EstadoComanda.servida)
                .order_by(Comanda.servida_en.desc(), Comanda.id)
                .limit(MAX_SERVIDAS)
            )
        ).all()
        comandas = sorted(recientes, key=lambda c: (c.creada_en, str(c.id)))
    else:
        comandas = list(
            (
                await sesion.scalars(
                    consulta.where(Comanda.estado == EstadoComanda(estado)).order_by(
                        Comanda.creada_en, Comanda.id
                    )
                )
            ).all()
        )
    llamadas = (
        await sesion.scalars(
            select(LlamadaMesero)
            .join(SesionGrupal, SesionGrupal.id == LlamadaMesero.sesion_id)
            .join(Mesa, Mesa.id == LlamadaMesero.mesa_id)
            .where(
                LlamadaMesero.restaurante_id == restaurante_id,
                LlamadaMesero.atendida_en.is_(None),
                servicio_sesion.llamada_de_un_comensal(),
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
                Mesa.activa.is_(True),
            )
            .order_by(LlamadaMesero.creada_en, LlamadaMesero.id)
        )
    ).all()
    return ComandasOp.model_validate(
        {
            "comandas": await _comandas_op(sesion, comandas),
            "llamadas": await _llamadas_op(sesion, llamadas),
        }
    )


def etag_de(cuerpo: Any) -> str:
    """`ETag` fuerte de un cuerpo de respuesta (`GET /op/comandas`)."""
    return f'"{hashlib.sha256(cuerpo.model_dump_json().encode()).hexdigest()[:32]}"'


async def comandas_del_piso(sesion: AsyncSession, restaurante_id: UUID) -> tuple[ComandasOp, str]:
    """`GET /op/comandas` sin `estado` (las pendientes) y su `ETag`, calculadas una vez por foto
    del piso (T-4.4: se armaban enteras en cada petición, también para el 304, y cada pantalla
    las lee tras cada aviso; su costo, en el informe de T-4.4). Viven lo que la foto en
    `avisos.memoria_piso`: el mismo aviso que invalida la foto las invalida. Sin la foto en
    memoria (la pantalla lee antes `GET /op/mesas`, que la deja), se calculan como antes, sin leer
    la foto entera. Una foto de otro restaurante cuenta como si no hubiera foto (revisión de
    T-4.4, B1: es la única lectura de la memoria que no pasa por `version_para`).

    **Lo que no avisa** (revisión de T-4.4, M3; `EXCEPCIONES` de
    `tests/integration/test_disparador_avisos.py`): el nombre de un platillo (`platillo`) y el
    `nombre_display` del dueño que atendió o sirvió (`usuario`; en la foto, también el de quien
    marcó «No había nadie»). Renombrarlos no avisa al piso: el nombre viejo se sirve, con el mismo
    `ETag`, hasta el siguiente aviso del restaurante o hasta que la foto venza (60 s)."""
    foto: FotoRestaurante | None = avisos.memoria_piso.obtener(restaurante_id)
    if foto is not None and foto.restaurante_id != restaurante_id:
        foto = None
    guardadas = None if foto is None else foto.extras.get("comandas")
    if guardadas is None:
        cuerpo = await comandas_pendientes(sesion, restaurante_id, None)
        guardadas = (cuerpo, etag_de(cuerpo))
        if foto is not None:
            foto.extras["comandas"] = guardadas
    return guardadas


async def _comanda_bloqueada(
    sesion: AsyncSession, restaurante_id: UUID, comanda_id: UUID
) -> Comanda:
    """Protocolo de candados de `app.services.orden`: la sesión `FOR NO KEY UPDATE` y después
    la comanda `FOR UPDATE`. 404 si es de otro restaurante."""
    vista = await sesion.scalar(
        select(Comanda.sesion_id).where(
            Comanda.id == comanda_id, Comanda.restaurante_id == restaurante_id
        )
    )
    if vista is None:
        raise _no_encontrado()
    await sesion.execute(
        select(SesionGrupal.id).where(SesionGrupal.id == vista).with_for_update(key_share=True)
    )
    comanda = await sesion.scalar(
        select(Comanda)
        .where(Comanda.id == comanda_id, Comanda.restaurante_id == restaurante_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if comanda is None:
        raise _no_encontrado()
    return comanda


async def _aparato_tras_candado(
    sesion: AsyncSession,
    restaurante_id: UUID,
    persona_id: UUID | None,
    aparato_id: UUID | None,
    usuario_id: UUID | None = None,
) -> None:
    """Quien actúa sigue pudiendo hacerlo **después** del candado (regla de T-3.25, nota 11 de
    la maestra en T-3.27; ronda de revisión de T-4.19, A): la persona sigue activa en el
    restaurante y su aparato autorizado (si no, `aparatos.rechazo()`), o el dueño
    (`usuario_id`, T-3.7, sin aparato) sigue siéndolo. Si la dieron de baja mientras la
    petición esperaba, 404 y nada queda a su nombre."""
    if persona_id is not None:
        autor = entrada.AutorPersonal(personal_id=persona_id, aparato_id=aparato_id)
    elif usuario_id is not None:
        autor = entrada.AutorPersonal(usuario_id=usuario_id)
    else:
        raise ValueError("Actúa una persona del personal o el dueño.")
    if not await entrada.autor_activo(sesion, restaurante_id, autor):
        raise _no_encontrado()


def _quien(persona_id: UUID | None, usuario_id: UUID | None) -> None:
    if (persona_id is None) == (usuario_id is None):
        raise ValueError("Actúa una persona del personal o el dueño, no ambos.")


def _cancelada() -> ErrorCarta:
    return ErrorCarta("COMANDA_CANCELADA", "Esta comanda se canceló.", 409)


async def _confirmar_comanda(sesion: AsyncSession, comanda: Comanda, cambio: bool) -> ComandaOp:
    sesion_id = comanda.sesion_id
    if cambio:
        await sesion.flush()
        await sesion.refresh(comanda)
        await sesion.commit()
        servicio_sesion.cache_estados.invalidar(sesion_id)
    else:
        await sesion.commit()
    return ComandaOp.model_validate((await _comandas_op(sesion, [comanda]))[0])


async def atender(
    sesion: AsyncSession,
    restaurante_id: UUID,
    comanda_id: UUID,
    persona_id: UUID | None,
    *,
    aparato_id: UUID | None = None,
    usuario_id: UUID | None = None,
) -> ComandaOp:
    """`abierta` → `atendida` con quién (persona o dueño) y cuándo (AC-13.3, AC-13.6). Una ya
    atendida o servida se responde como está, sin cambiar su autor; una cancelada es 409
    `COMANDA_CANCELADA`. Confirma."""
    _quien(persona_id, usuario_id)
    try:
        comanda = await _comanda_bloqueada(sesion, restaurante_id, comanda_id)
        await _aparato_tras_candado(sesion, restaurante_id, persona_id, aparato_id, usuario_id)
        if comanda.estado == EstadoComanda.cancelada:
            raise _cancelada()
        cambio = comanda.estado == EstadoComanda.abierta
        if cambio:
            comanda.estado = EstadoComanda.atendida
            comanda.atendida_en = func.clock_timestamp()
            comanda.atendida_por_personal_id = persona_id
            comanda.atendida_por_usuario_id = usuario_id
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_comanda(sesion, comanda, cambio)


async def servir(
    sesion: AsyncSession,
    restaurante_id: UUID,
    comanda_id: UUID,
    persona_id: UUID | None,
    *,
    aparato_id: UUID | None = None,
    usuario_id: UUID | None = None,
) -> ComandaOp:
    """→ `servida` con quién la sirvió (AC-13.6; desde `abierta` la deja atendida por quien sirve
    en la misma hora). Una ya servida se responde como está, sin cambiar sus autores; una
    cancelada es 409. Confirma."""
    _quien(persona_id, usuario_id)
    try:
        comanda = await _comanda_bloqueada(sesion, restaurante_id, comanda_id)
        await _aparato_tras_candado(sesion, restaurante_id, persona_id, aparato_id, usuario_id)
        if comanda.estado == EstadoComanda.cancelada:
            raise _cancelada()
        cambio = comanda.estado != EstadoComanda.servida
        if cambio:
            hora = await _hora_de_la_base(sesion)
            if comanda.estado == EstadoComanda.abierta:
                comanda.atendida_en = hora
                comanda.atendida_por_personal_id = persona_id
                comanda.atendida_por_usuario_id = usuario_id
            comanda.estado = EstadoComanda.servida
            comanda.servida_en = hora
            comanda.servida_por_personal_id = persona_id
            comanda.servida_por_usuario_id = usuario_id
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_comanda(sesion, comanda, cambio)


async def atender_llamada(
    sesion: AsyncSession,
    restaurante_id: UUID,
    llamada_id: UUID,
    persona_id: UUID | None,
    *,
    aparato_id: UUID | None = None,
    usuario_id: UUID | None = None,
) -> LlamadaOp:
    """Marca la llamada atendida por quien la atiende (AC-14.1). Repetir no cambia nada.
    Confirma."""
    _quien(persona_id, usuario_id)
    try:
        # La llamada de una mesa de baja ya no se atiende ni se lista (revisión de T-3.4, C1);
        # sus comandas sí siguen hasta su estado terminal (regla dura 8).
        vista = await sesion.scalar(
            select(LlamadaMesero.sesion_id)
            .join(Mesa, Mesa.id == LlamadaMesero.mesa_id)
            .where(
                LlamadaMesero.id == llamada_id,
                LlamadaMesero.restaurante_id == restaurante_id,
                servicio_sesion.llamada_de_un_comensal(),
                Mesa.activa.is_(True),
            )
        )
        if vista is None:
            raise _no_encontrado()
        await sesion.execute(
            select(SesionGrupal.id).where(SesionGrupal.id == vista).with_for_update(key_share=True)
        )
        llamada = await sesion.scalar(
            select(LlamadaMesero)
            .where(LlamadaMesero.id == llamada_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if llamada is None:
            raise _no_encontrado()
        await _aparato_tras_candado(sesion, restaurante_id, persona_id, aparato_id, usuario_id)
        cambio = llamada.atendida_en is None
        if cambio:
            llamada.atendida_en = func.clock_timestamp()
            llamada.atendida_por_personal_id = persona_id
            await sesion.flush()
            await sesion.refresh(llamada)
        await sesion.commit()
    except BaseException:
        await sesion.rollback()
        raise
    # Sin `cache_estados.invalidar`: la foto del comensal no lee las llamadas (revisión de
    # T-3.4, C4); la línea del personal se entera por el aviso de `llamada_mesero`.
    return LlamadaOp.model_validate((await _llamadas_op(sesion, [llamada]))[0])


# ---------------------------------------------------------------------------
# Detalle de una mesa
# ---------------------------------------------------------------------------


async def detalle_de_mesa(
    sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID
) -> MesaDetalleOp:
    """`GET /op/mesas/{mesa_id}`: la mesa, sus comensales con su cuenta, sus comandas y
    llamadas y el historial del ciclo. 404 si la mesa es de otro
    restaurante o está de baja. Sin sesión viva, las listas vienen vacías."""
    mesas, vivas, estados_orden = await _mesas(sesion, restaurante_id, mesa_id=mesa_id)
    if not mesas:
        raise _no_encontrado()
    grupal = vivas.get(mesa_id)
    miembros: list[dict[str, Any]] = []
    comandas: list[dict[str, Any]] = []
    llamadas: list[dict[str, Any]] = []
    historial: list[Any] = []
    if grupal is not None:
        cuentas = await ciclo.cuentas_de_la_sesion(sesion, grupal.id, restaurante_id=restaurante_id)
        filas = (
            await sesion.scalars(
                select(MiembroSesion)
                .where(MiembroSesion.sesion_id == grupal.id, MiembroSesion.estado != "retirado")
                .order_by(MiembroSesion.unido_en, MiembroSesion.id)
            )
        ).all()
        repetidos = Counter((m.alias or "Comensal").casefold() for m in filas)
        vistos: Counter[str] = Counter()
        no_lo_conocen = Counter(
            d.sobre_miembro_id for d in await servicio_sesion.dudas_pendientes(sesion, [grupal.id])
        )
        for m in filas:
            if m.id not in cuentas:
                continue
            alias = m.alias or "Comensal"
            clave = alias.casefold()
            numero = None
            if repetidos[clave] > 1:
                vistos[clave] += 1
                numero = vistos[clave]
            miembros.append(
                {
                    "id": m.id,
                    "alias": alias,
                    "color_avatar": (m.color_avatar or servicio_sesion.COLORES[0]).upper(),
                    "numero_alias": numero,
                    "orden": orden_para_el_personal(estados_orden.get(m.id)),
                    "cuenta": cuentas[m.id],
                    "no_lo_conocen": no_lo_conocen[m.id],
                }
            )
        comandas = await _comandas_op(
            sesion,
            (
                await sesion.scalars(
                    select(Comanda)
                    .where(Comanda.sesion_id == grupal.id)
                    .order_by(Comanda.secuencia)
                )
            ).all(),
        )
        llamadas = await _llamadas_op(
            sesion,
            (
                await sesion.scalars(
                    select(LlamadaMesero)
                    .where(
                        LlamadaMesero.sesion_id == grupal.id,
                        servicio_sesion.llamada_de_un_comensal(),
                    )
                    .order_by(LlamadaMesero.creada_en, LlamadaMesero.id)
                )
            ).all(),
        )
        historial = await ciclo.historial(sesion, grupal.id, restaurante_id=restaurante_id)
    return MesaDetalleOp.model_validate(
        {
            "mesa": MesaOp.model_validate(mesas[0]),
            "miembros": [MiembroOp.model_validate(m) for m in miembros],
            "comandas": comandas,
            "llamadas": llamadas,
            "historial": historial,
        }
    )


# ---------------------------------------------------------------------------
# Agotado (US-27)
# ---------------------------------------------------------------------------


def _sin_acentos(texto: str) -> str:
    descompuesto = unicodedata.normalize("NFKD", texto.casefold())
    return "".join(c for c in descompuesto if not unicodedata.combining(c))


async def _platillos_op(
    sesion: AsyncSession, filas: Sequence[tuple[Platillo, str | None]]
) -> list[PlatilloOp]:
    nombres = await _nombres_personal(
        sesion, {p.no_disponible_por for p, _ in filas if p.no_disponible_por}
    )
    return [
        PlatilloOp.model_validate(
            {
                "id": p.id,
                "nombre": p.nombre,
                "categoria": categoria,
                "disponible": p.disponible,
                "no_disponible_desde": p.no_disponible_desde,
                "no_disponible_por": nombres.get(p.no_disponible_por)
                if p.no_disponible_por
                else None,
            }
        )
        for p, categoria in filas
    ]


async def buscar_platillos(
    sesion: AsyncSession, restaurante_id: UUID, q: str | None
) -> list[PlatilloOp]:
    """Los platillos activos del restaurante cuyo nombre contiene `q` (sin acentos ni
    mayúsculas): primero los agotados, después por nombre; hasta `MAX_PLATILLOS`."""
    filas = (
        await sesion.execute(
            select(Platillo, CategoriaMenu.nombre)
            .outerjoin(
                CategoriaMenu,
                and_(
                    CategoriaMenu.id == Platillo.categoria_id,
                    CategoriaMenu.restaurante_id == Platillo.restaurante_id,
                ),
            )
            .where(Platillo.restaurante_id == restaurante_id, Platillo.activo.is_(True))
        )
    ).all()
    buscado = _sin_acentos(q.strip()) if q else ""
    elegidos = [(p, c) for p, c in filas if not buscado or buscado in _sin_acentos(p.nombre)]
    elegidos.sort(key=lambda f: (f[0].disponible, _sin_acentos(f[0].nombre), str(f[0].id)))
    return await _platillos_op(sesion, elegidos[:MAX_PLATILLOS])


async def cambiar_disponible(
    sesion: AsyncSession,
    restaurante_id: UUID,
    platillo_id: UUID,
    disponible: bool,
    persona_id: UUID,
    *,
    aparato_id: UUID | None = None,
) -> PlatilloOp:
    """Agotado o de vuelta (AC-27.1, AC-27.2): registra quién y cuándo y purga el menú
    (memoria y borde) después del `commit()`. Repetir el mismo valor no cambia quién ni cuándo.
    404 si el platillo es de otro restaurante o está de baja."""
    try:
        platillo = await sesion.scalar(
            select(Platillo)
            .where(
                Platillo.id == platillo_id,
                Platillo.restaurante_id == restaurante_id,
                Platillo.activo.is_(True),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if platillo is None:
            raise _no_encontrado()
        await _aparato_tras_candado(sesion, restaurante_id, persona_id, aparato_id)
        if platillo.disponible is not disponible:
            platillo.disponible = disponible
            platillo.no_disponible_desde = None if disponible else func.clock_timestamp()
            platillo.no_disponible_por = None if disponible else persona_id
            await sesion.flush()
            await sesion.refresh(platillo)
            await menu.confirmar(sesion, restaurante_id)
        else:
            await sesion.commit()
    except BaseException:
        await sesion.rollback()
        raise
    categoria = None
    if platillo.categoria_id is not None:
        categoria = await sesion.scalar(
            select(CategoriaMenu.nombre).where(CategoriaMenu.id == platillo.categoria_id)
        )
    return (await _platillos_op(sesion, [(platillo, categoria)]))[0]


# ---------------------------------------------------------------------------
# Resumen del turno (capitán, US-26)
# ---------------------------------------------------------------------------


def inicio_del_dia(ahora: datetime, zona: str) -> datetime:
    """Medianoche de hoy en la zona del restaurante [supuesto: el turno es el día]."""
    try:
        tz = ZoneInfo(zona)
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("America/Mexico_City")
    local = ahora.astimezone(tz)
    return local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


async def resumen_del_turno(sesion: AsyncSession, restaurante_id: UUID) -> ResumenTurno:
    """Comandas, servidas, mesas atendidas, llamadas y atención media de hoy."""
    restaurante = await sesion.get(RestauranteFila, restaurante_id)
    if restaurante is None:
        raise _no_encontrado()
    desde = inicio_del_dia(await _hora_de_la_base(sesion), restaurante.zona_horaria)
    fila = (
        await sesion.execute(
            select(
                func.count(),
                func.count().filter(Comanda.estado == EstadoComanda.servida),
                func.count(func.distinct(Comanda.sesion_id)),
                func.avg(func.extract("epoch", Comanda.atendida_en - Comanda.creada_en)).filter(
                    Comanda.atendida_en.is_not(None)
                ),
            ).where(Comanda.restaurante_id == restaurante_id, Comanda.creada_en >= desde)
        )
    ).one()
    llamadas = await sesion.scalar(
        select(func.count())
        .select_from(LlamadaMesero)
        .where(
            LlamadaMesero.restaurante_id == restaurante_id,
            LlamadaMesero.creada_en >= desde,
            # Las llamadas de los comensales: el aviso de la mesa por limpiar (T-3.25, retirado por
            # T-4.26) no era una llamada de nadie.
            servicio_sesion.llamada_de_un_comensal(),
        )
    )
    media = fila[3]
    return ResumenTurno(
        desde=desde,
        comandas=fila[0],
        comandas_servidas=fila[1],
        mesas_atendidas=fila[2],
        llamadas=llamadas or 0,
        atencion_media_s=None if media is None else max(0, round(float(media))),
    )


__all__ = [
    "Acceso",
    "FotoRestaurante",
    "PersonaActual",
    "Topes",
    "atender",
    "atender_llamada",
    "buscar_platillos",
    "cambiar_disponible",
    "comandas_del_piso",
    "comandas_pendientes",
    "decidir_con_el_piso",
    "detalle_de_mesa",
    "entrar_con_pin",
    "foto_del_piso",
    "leer_foto",
    "persona_actual",
    "personal_para_entrar",
    "resumen_del_turno",
    "servir",
    "version_para",
]
