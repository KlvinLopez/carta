"""Los teléfonos que reciben los avisos de un dueño (T-4.59, US-45, ADR-025 §3 a §5). Sin FastAPI.

**Un teléfono es de una persona, no de un restaurante.** De cuáles le toca saber se busca en cada envío:
`_a_quien` es **el único sitio que arma destinatarios**, y sólo da los de quien en ese momento es dueño
activo (`permisos.ROLES_DUENO`) de un restaurante activo, conectados con la llave vigente. Un envío nuevo
pasa por ahí.

**Conectar uno**

- *Android*, con la sesión del panel: se guarda, sale una de prueba y queda conectado cuando el teléfono la
  confirma (`confirmar`).
- *iPhone*: la app instalada no tiene sesión. Pide un código (`pedir_codigo`), su dueño lo escribe en el
  panel (`escribir_codigo`), al iPhone le llega una de prueba con un número y el dueño lo escribe
  (`escribir_numero`). Sin las dos cosas no recibe nada. Hasta el código no tiene persona, y a un teléfono
  sin persona no se le envía: pedir un código no hace que Carta llame a ningún lado.

**Los topes** se cuentan en la base, así que valen igual con varios procesos: `MAX_TELEFONOS` conectados,
`PRUEBAS_POR_HORA` y `CODIGOS_POR_HORA` por persona, `CAMBIOS_DE_CORREO_POR_HORA` por persona y restaurante,
`INTENTOS_DEL_NUMERO` por teléfono, y los códigos sin escribir por red, por bloque de redes y en total. Un
intento se anota y se confirma **antes** de decir si estaba bien.

**Sin `AVISOS_LLAVE`** no se conecta ni se envía nada, pero ver los suyos, quitar uno y salir siguen: con la
misma llave de vuelta, esos teléfonos suenan otra vez.

**Candados.** Lo de una persona, con su fila de `usuario` tomada (`FOR NO KEY UPDATE`) y después
`suscripcion_aviso`. El de los códigos pendientes va solo. **Nadie espera al servicio de avisos ni a Resend
con un candado o una conexión en la mano:** se lee y se anota, se confirma, se envía, y el resultado se
escribe después. La dirección de una fila nunca cambia, así que su id basta para saber que es la misma.

**La dirección es un secreto** (RFC 8030 §8.3): sale de aquí sólo hacia `app.core.webpush`. Para buscarla se
usa su huella. El código y el número se guardan como HMAC. Quien trae una dirección que ya es de otra persona
recibe lo mismo que con una mala.

**El acuse** viaja cifrado dentro del aviso y firmado: dice qué teléfono, qué restaurante, si era de prueba y
la hora de la revisión, y vence a los 10 minutos. Vale sólo si ese teléfono sigue y su persona sigue siendo
dueña. `confirmar` devuelve lo que dice para que T-4.61 marque las comandas; una de prueba no marca ninguna.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum
from math import ceil
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import jwt
from sqlalchemy import (
    ColumnElement,
    and_,
    case,
    delete,
    exists,
    func,
    insert,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import insert as insert_pg
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.seguridad import mostrar_codigo, normalizar_codigo, nuevo_codigo
from app.core.webpush import (
    ErrorSuscripcion,
    LlaveDeCarta,
    Mensaje,
    Mensajero,
    Que,
    Resultado,
    Servicio,
    Suscripcion,
    carga_declarativa,
    leer_llave,
    leer_suscripcion,
)
from app.db.models import (
    IntentoAviso,
    OperadorRestaurante,
    Restaurante,
    SuscripcionAviso,
    Usuario,
)
from app.services import permisos
from app.services.alertas import sin_enlaces
from app.services.analitica import hash_ip
from app.services.correo_comprobado import Mandador, avisar_otro_telefono, sin_telefonos

log = logging.getLogger("carta.avisos_dueno")

MAX_TELEFONOS = 5  # [supuesto, ADR-025 §4] por persona
VIDA_SIN_CONECTAR = timedelta(minutes=10)
# [supuestos, Spec 007 §5] Datos por conseguir (04 §11): cuántos códigos pide el piloto (filas de
# `suscripcion_aviso` en staging tras T-4.7), y si dos teléfonos con datos de la misma compañía comparten `/48`.
PENDIENTES_POR_RED = 3
PENDIENTES_POR_BLOQUE = 20
PENDIENTES_EN_TOTAL = 1000
PENDIENTES_DE_RESERVA = 1000  # llenos los de arriba, uno por cada bloque que no tenga ninguno
INTENTOS_DEL_NUMERO = 3
CODIGOS_POR_HORA = 10  # [supuesto]
PRUEBAS_POR_HORA = 20  # [supuesto]
# [supuesto] los que se avisan, por persona y restaurante; cambiarlo se puede siempre. El último lo dice.
CAMBIOS_DE_CORREO_POR_HORA = 10
HORA = timedelta(hours=1)

VIDA_DE_UN_AVISO_S = 240  # caduca antes de la revisión siguiente (ADR-025 §3)
VIDA_DE_UN_AVISO_DE_CUENTA_S = 24 * 3600  # éstos nadie los repite
ACUSE_VALE = timedelta(minutes=10)
ENVIOS_A_LA_VEZ = 8  # [supuesto]
LARGO_DEL_TEXTO = 40

PLAZO_CANDADO_MS = 3_000
# `pg_advisory_xact_lock(bigint)`: contar y anotar los códigos sin escribir, de uno en uno.
CANDADO_DE_CODIGOS = 4_207_190_059


# ---------------------------------------------------------------------------
# Rechazos
# ---------------------------------------------------------------------------


def _no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


def _suscripcion_no_valida() -> ErrorCarta:
    """La misma para una dirección mala, una de otro tipo de teléfono y una que ya es de otra persona."""
    return ErrorCarta(
        "SUSCRIPCION_NO_VALIDA", "No pudimos activar los avisos aquí. Inténtalo otra vez.", 409
    )


def _demasiados_telefonos() -> ErrorCarta:
    return ErrorCarta(
        "DEMASIADOS_TELEFONOS",
        f"Ya tienes {MAX_TELEFONOS} teléfonos. Quita uno para conectar otro.",
        409,
    )


# ---------------------------------------------------------------------------
# Huellas, etiquetas y acuse
# ---------------------------------------------------------------------------


def _hmac(que: str) -> bytes:
    return hmac.new(settings.SECRET_KEY.encode(), f"carta:avisos:{que}".encode(), "sha256").digest()


def _huella_destino(destino: str) -> str:
    """SHA-256 sin llave: una dirección lleva al menos 100 bits al azar y no se adivina probando."""
    return hashlib.sha256(destino.encode()).hexdigest()


def _huella_codigo(codigo: str) -> str:
    return _hmac(f"codigo:{codigo}").hex()


def _huella_numero(telefono_id: UUID, numero: str) -> str:
    return _hmac(f"numero:{telefono_id}:{numero}").hex()


def _numero_de(telefono_id: UUID) -> str:
    """Las dos cifras de ese iPhone: las mismas en todas sus pruebas, así que la que quedó en la pantalla
    sirve aunque se haya mandado otra. Cada código da un teléfono nuevo, y con él otro número."""
    return f"{int.from_bytes(_hmac(f'cifras:{telefono_id}')) % 90 + 10}"


def _etiqueta(que: str) -> str:
    """Con la que un aviso sustituye al anterior, en la pantalla y en la cola del servicio (`Topic`, que
    viaja sin cifrar y admite 32 caracteres)."""
    return base64.urlsafe_b64encode(_hmac(f"etiqueta:{que}")[:24]).decode()


class Tipo(StrEnum):
    PRUEBA = "prueba"
    COMANDAS = "comandas"
    CUENTA = "cuenta"  # nadie lo confirma


@dataclass(frozen=True, slots=True)
class Acuse:
    telefono_id: UUID
    restaurante_id: UUID
    tipo: Tipo
    revisada_en: datetime


def firmar_acuse(acuse: Acuse) -> str:
    return jwt.encode(
        {
            "tel": str(acuse.telefono_id),
            "res": str(acuse.restaurante_id),
            "tip": acuse.tipo.value,
            "rev": acuse.revisada_en.isoformat(),
            "exp": ceil((acuse.revisada_en + ACUSE_VALE).timestamp()),
        },
        _hmac("acuse"),
        algorithm="HS256",
    )


def leer_acuse(texto: str) -> Acuse | None:
    """`None` si no lo firmó Carta o ya venció."""
    try:
        dicho = jwt.decode(
            texto, _hmac("acuse"), algorithms=["HS256"], options={"require": ["exp"]}
        )
        return Acuse(
            UUID(dicho["tel"]),
            UUID(dicho["res"]),
            Tipo(dicho["tip"]),
            datetime.fromisoformat(dicho["rev"]),
        )
    except (jwt.PyJWTError, KeyError, TypeError, ValueError):
        return None


# ---------------------------------------------------------------------------
# A quién
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Destinatario:
    id: UUID
    usuario_id: UUID
    clase: str
    suscripcion: Suscripcion = field(repr=False)


def _es_de_un_dueno(restaurante_id: UUID | None) -> ColumnElement[bool]:
    """La persona del teléfono es dueña activa de ese restaurante, o de alguno, y está abierto. Se arma en
    cada llamada: `permisos.ROLES_DUENO` se lee en el momento."""
    condiciones = [
        OperadorRestaurante.usuario_id == SuscripcionAviso.usuario_id,
        OperadorRestaurante.activo.is_(True),
        OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
        Restaurante.id == OperadorRestaurante.restaurante_id,
        Restaurante.activo.is_(True),
    ]
    if restaurante_id is not None:
        condiciones.append(Restaurante.id == restaurante_id)
    return exists().where(*condiciones).correlate(SuscripcionAviso)


def _sin_vencer() -> ColumnElement[bool]:
    return SuscripcionAviso.vence_en > func.clock_timestamp()


async def _a_quien(
    sesion: AsyncSession,
    mensajero: Mensajero,
    *donde: ColumnElement[bool],
    restaurante_id: UUID | None = None,
    sin_conectar: bool = False,
) -> list[Destinatario]:
    """A qué teléfonos se les puede enviar ahora. Con `restaurante_id`, sólo los de sus dueños.
    `sin_conectar` admite también los que esperan su prueba: es sólo para mandársela."""
    listo = SuscripcionAviso.conectada_en.is_not(None)
    filas = await sesion.execute(
        select(
            SuscripcionAviso.id,
            SuscripcionAviso.usuario_id,
            SuscripcionAviso.clase,
            SuscripcionAviso.destino,
            SuscripcionAviso.p256dh,
            SuscripcionAviso.auth,
        )
        .where(
            or_(listo, _sin_vencer()) if sin_conectar else listo,
            SuscripcionAviso.llave_huella == mensajero.llave.huella,
            _es_de_un_dueno(restaurante_id),
            *donde,
        )
        .order_by(SuscripcionAviso.conectada_en, SuscripcionAviso.id)
    )
    return [
        Destinatario(f.id, f.usuario_id, f.clase, Suscripcion(f.destino, f.p256dh, f.auth))
        for f in filas
    ]


# ---------------------------------------------------------------------------
# Qué dice cada aviso
# ---------------------------------------------------------------------------


def _corto(texto: str) -> str:
    """Lo que escribe un dueño (el nombre de su restaurante, el de una mesa) puede llegar al teléfono de quien
    escribió su código por error: sin enlaces, sin teléfonos y corto."""
    limpio = sin_telefonos(sin_enlaces(texto))
    if len(limpio) > LARGO_DEL_TEXTO:
        limpio = f"{limpio[: LARGO_DEL_TEXTO - 1].rstrip()}…"
    return limpio


def _abre(clase: str, pantalla: str) -> str:
    """El iPhone abre su página de avisos, que no tiene sesión; el Android, el panel."""
    base = f"https://{settings.DOMINIO_PANEL}/admin"
    return f"{base}/avisos/" if clase == "iphone" else f"{base}/{pantalla}"


@dataclass(frozen=True, slots=True)
class _Aviso:
    tipo: Tipo
    titulo: str
    cuerpo: str
    etiqueta: str
    restaurante_id: UUID | None = None
    revisada_en: datetime | None = None  # con acuse

    def para(self, a: Destinatario) -> Mensaje:
        acuse = None
        if self.revisada_en is not None and self.restaurante_id is not None:
            acuse = firmar_acuse(Acuse(a.id, self.restaurante_id, self.tipo, self.revisada_en))
        de_cuenta = self.tipo is Tipo.CUENTA
        return Mensaje(
            carga_declarativa(
                titulo=self.titulo,
                cuerpo=self.cuerpo,
                abre=_abre(a.clase, "ajustes" if de_cuenta else "pedidos"),
                etiqueta=self.etiqueta,
                datos={
                    "tipo": self.tipo.value,
                    "restaurante_id": str(self.restaurante_id) if self.restaurante_id else None,
                    "acuse": acuse,
                },
            ),
            VIDA_DE_UN_AVISO_DE_CUENTA_S if de_cuenta else VIDA_DE_UN_AVISO_S,
            self.etiqueta,
        )


# ---------------------------------------------------------------------------
# Enviar
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Envio:
    telefono_id: UUID
    usuario_id: UUID
    resultado: Resultado


async def _repartir(
    mensajero: Mensajero, envios: Sequence[tuple[Suscripcion, Mensaje]]
) -> list[Resultado]:
    """Cada mensaje a su teléfono, `ENVIOS_A_LA_VEZ` como mucho; los resultados, en el mismo orden. El fallo
    de uno no toca a los demás. No sabe de quién son ni usa la base."""
    turno = asyncio.Semaphore(ENVIOS_A_LA_VEZ)

    async def uno(suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
        async with turno:
            try:
                return await mensajero.enviar(suscripcion, mensaje)
            except ErrorSuscripcion:
                return Resultado(Que.RECHAZADO, None, "fuera de la lista")

    resultados = list(await asyncio.gather(*(uno(*e) for e in envios)))
    for r in resultados:
        if r.que is not Que.SALIO:
            log.warning(
                "avisos: el envío a un teléfono no salió bien (%s, %s: %s)",
                r.que,
                r.servicio,
                r.detalle,
            )
    return resultados


async def _enviar(
    sesion: AsyncSession, mensajero: Mensajero, aviso: _Aviso, destinatarios: Sequence[Destinatario]
) -> list[Envio]:
    """Lo manda a cada uno y quita a los que ya no existen. **Quien llama ya confirmó:** aquí no se espera
    con una transacción abierta."""
    resultados = await _repartir(mensajero, [(a.suscripcion, aviso.para(a)) for a in destinatarios])
    envios = [Envio(a.id, a.usuario_id, r) for a, r in zip(destinatarios, resultados, strict=True)]
    for envio in envios:
        if envio.resultado.que is Que.YA_NO_EXISTE:
            # De uno en uno: dos envíos a la vez no se esperan entre sí con varias filas tomadas.
            await sesion.execute(
                delete(SuscripcionAviso).where(SuscripcionAviso.id == envio.telefono_id)
            )
            await sesion.commit()
    return envios


@dataclass(frozen=True, slots=True)
class SinAtender:
    """Lo que un aviso de comandas puede decir (AC-45.13): nunca un alias, un platillo ni una nota."""

    restaurante_id: UUID
    cuantas: int
    mesa: str  # la de la más antigua
    desde: datetime
    revisada_en: datetime  # la hora de la base al empezar la revisión: hasta ahí vale el acuse


async def avisar_comandas(
    sesion: AsyncSession, mensajero: Mensajero, que: SinAtender
) -> list[Envio]:
    """A los teléfonos de los dueños de ese restaurante (AC-45.12, AC-45.13, AC-45.22). **La llama T-4.61**,
    sin transacción abierta: lee a quién y cómo se llama el restaurante justo antes de enviar. Cada `Envio`
    dice qué contestó el servicio; que alguien lo vio sólo lo dice `confirmar`. Vacío: nadie a quien
    avisar."""
    restaurante = (
        await sesion.execute(
            select(Restaurante.nombre, Restaurante.zona_horaria).where(
                Restaurante.id == que.restaurante_id
            )
        )
    ).one_or_none()
    destinatarios = await _a_quien(sesion, mensajero, restaurante_id=que.restaurante_id)
    await sesion.commit()
    if restaurante is None or not destinatarios:
        return []
    una = que.cuantas == 1
    hora = que.desde.astimezone(ZoneInfo(restaurante.zona_horaria)).strftime("%H:%M")
    return await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.COMANDAS,
            f"{'1 comanda' if una else f'{que.cuantas} comandas'} sin atender · "
            f"{_corto(restaurante.nombre)}",
            f"{'Mesa' if una else 'La más antigua: mesa'} {_corto(que.mesa)}, desde las {hora}.",
            _etiqueta(f"comandas:{que.restaurante_id}"),
            que.restaurante_id,
            que.revisada_en,
        ),
        destinatarios,
    )


# ---------------------------------------------------------------------------
# Con la persona tomada
# ---------------------------------------------------------------------------


async def _tomar_persona(sesion: AsyncSession, usuario_id: UUID) -> None:
    """De uno en uno por persona. Sólo toma el candado: lo que decide se lee después. Si no llega en
    `PLAZO_CANDADO_MS`, `app.core.errores` contesta 503 `SERVICIO_OCUPADO`."""
    await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_MS}ms'"))
    await sesion.execute(
        select(Usuario.id).where(Usuario.id == usuario_id).with_for_update(key_share=True)
    )


@dataclass(frozen=True, slots=True)
class _Anotado:
    faltan: timedelta | None = None  # no cupo: cuánto falta para que quepa otro
    es_el_ultimo: bool = False  # cupo, y el siguiente ya no


async def _anotar(
    sesion: AsyncSession,
    usuario_id: UUID,
    motivo: str,
    maximo: int,
    restaurante_id: UUID | None = None,
) -> _Anotado:
    """Anota uno, si en la última hora hay menos de `maximo` de esa persona (y de ese restaurante)."""
    ahora = func.clock_timestamp()
    ya = (
        await sesion.execute(
            select(IntentoAviso.en, ahora.label("ahora"))
            .where(
                IntentoAviso.usuario_id == usuario_id,
                IntentoAviso.motivo == motivo,
                IntentoAviso.restaurante_id == restaurante_id,
                IntentoAviso.en > ahora - HORA,
            )
            .order_by(IntentoAviso.en.desc())
            .limit(maximo)
        )
    ).all()
    if len(ya) == maximo:
        return _Anotado(faltan=ya[-1].en + HORA - ya[-1].ahora)
    await sesion.execute(
        insert(IntentoAviso).values(
            usuario_id=usuario_id, motivo=motivo, restaurante_id=restaurante_id
        )
    )
    return _Anotado(es_el_ultimo=len(ya) == maximo - 1)


async def _gastar(sesion: AsyncSession, usuario_id: UUID, motivo: str, maximo: int) -> None:
    """Anota uno, o 429 con cuánto falta para que quepa otro."""
    faltan = (await _anotar(sesion, usuario_id, motivo, maximo)).faltan
    if faltan is not None:
        raise ErrorCarta(
            "DEMASIADOS_INTENTOS",
            "Llevas muchos intentos. Espera un rato.",
            429,
            cabeceras={"Retry-After": str(max(1, ceil(faltan.total_seconds())))},
        )


async def _exigir_lugar(sesion: AsyncSession, llave: LlaveDeCarta, usuario_id: UUID) -> None:
    conectados = await sesion.scalar(
        select(func.count()).where(
            SuscripcionAviso.usuario_id == usuario_id,
            SuscripcionAviso.conectada_en.is_not(None),
            SuscripcionAviso.llave_huella == llave.huella,
        )
    )
    if (conectados or 0) >= MAX_TELEFONOS:
        raise _demasiados_telefonos()


async def _conectar(
    sesion: AsyncSession, llave: LlaveDeCarta, usuario_id: UUID, telefono_id: UUID
) -> None:
    """Queda conectado, si todavía cabe. Se cuenta otra vez: varios pueden estar esperando a la vez. Los
    de una llave anterior ya no reciben y se van."""
    await _exigir_lugar(sesion, llave, usuario_id)
    await sesion.execute(
        update(SuscripcionAviso)
        .where(SuscripcionAviso.id == telefono_id)
        .values(
            conectada_en=func.clock_timestamp(),
            confirmada_en=func.clock_timestamp(),
            vence_en=None,
            numero_huella=None,
        )
        .execution_options(synchronize_session=False)
    )
    await sesion.execute(
        delete(SuscripcionAviso)
        .where(
            SuscripcionAviso.usuario_id == usuario_id,
            SuscripcionAviso.conectada_en.is_not(None),
            SuscripcionAviso.llave_huella != llave.huella,
        )
        .execution_options(synchronize_session=False)
    )


# ---------------------------------------------------------------------------
# Lo que ve su persona
# ---------------------------------------------------------------------------


class Estado(StrEnum):
    CONECTADO = "conectado"
    YA_NO_RECIBE = "ya_no_recibe"  # se activó con otra llave de Carta
    ESPERA_NUMERO = "espera_numero"
    ESPERA_CONFIRMACION = "espera_confirmacion"


@dataclass(frozen=True, slots=True)
class Telefono:
    id: UUID
    clase: str
    estado: Estado
    conectado_en: datetime | None
    confirmado_en: datetime | None


async def mis_telefonos(
    sesion: AsyncSession, llave: LlaveDeCarta | None, usuario_id: UUID, *donde: ColumnElement[bool]
) -> list[Telefono]:
    """Los de esta persona, también los que esperan conectarse. Nunca la dirección. Sin llave no se sabe con
    cuál se activó cada uno: salen como conectados, que es lo que son en cuanto vuelva."""
    filas = await sesion.execute(
        select(
            SuscripcionAviso.id,
            SuscripcionAviso.clase,
            SuscripcionAviso.llave_huella,
            SuscripcionAviso.conectada_en,
            SuscripcionAviso.confirmada_en,
        )
        .where(
            SuscripcionAviso.usuario_id == usuario_id,
            or_(SuscripcionAviso.conectada_en.is_not(None), _sin_vencer()),
            *donde,
        )
        .order_by(SuscripcionAviso.creada_en, SuscripcionAviso.id)
    )

    def estado(llave_huella: str, conectada: bool, clase: str) -> Estado:
        if llave is not None and llave_huella != llave.huella:
            return Estado.YA_NO_RECIBE
        if conectada:
            return Estado.CONECTADO
        return Estado.ESPERA_NUMERO if clase == "iphone" else Estado.ESPERA_CONFIRMACION

    return [
        Telefono(
            f.id,
            f.clase,
            estado(f.llave_huella, f.conectada_en is not None, f.clase),
            f.conectada_en,
            f.confirmada_en,
        )
        for f in filas
    ]


async def este_telefono(
    sesion: AsyncSession, llave: LlaveDeCarta, destino: str, usuario_id: UUID
) -> UUID | None:
    """El id del teléfono que pregunta, si es de esta persona y sigue conectado (AC-45.24)."""
    id_: UUID | None = await sesion.scalar(
        select(SuscripcionAviso.id).where(
            *_conectado_con(llave, destino), SuscripcionAviso.usuario_id == usuario_id
        )
    )
    return id_


async def sigue_conectado(sesion: AsyncSession, llave: LlaveDeCarta, destino: str) -> bool:
    """Sin sesión: sólo sí o no, y sólo a quien ya trae la dirección. No dice de quién es."""
    return bool(await sesion.scalar(select(exists().where(*_conectado_con(llave, destino)))))


def _conectado_con(llave: LlaveDeCarta, destino: str) -> tuple[ColumnElement[bool], ...]:
    return (
        SuscripcionAviso.destino_huella == _huella_destino(destino),
        SuscripcionAviso.conectada_en.is_not(None),
        SuscripcionAviso.llave_huella == llave.huella,
    )


# ---------------------------------------------------------------------------
# La de prueba
# ---------------------------------------------------------------------------


class Salio(StrEnum):
    SI = "si"
    QUIZA = "quiza"
    NO = "no"
    YA_NO_EXISTE = "ya_no_existe"  # y Carta lo quitó


_SALIO = {Que.SALIO: Salio.SI, Que.QUIZA: Salio.QUIZA, Que.YA_NO_EXISTE: Salio.YA_NO_EXISTE}


@dataclass(frozen=True, slots=True)
class Prueba:
    """Cómo salió. El teléfono, como quedó; `None` si ya no existe."""

    salio: Salio
    telefono: Telefono | None


async def _mandar_prueba(
    sesion: AsyncSession,
    mensajero: Mensajero,
    usuario_id: UUID,
    restaurante_id: UUID,
    telefono_id: UUID,
) -> Prueba:
    """Con la persona tomada: gasta una, le da otros 10 minutos al que espera, **confirma** y la manda. Un
    iPhone recibe siempre su mismo número, y sus intentos no vuelven a empezar. 404 si no es suyo, venció o ya
    no es dueña."""
    await _gastar(sesion, usuario_id, "prueba", PRUEBAS_POR_HORA)
    este = SuscripcionAviso.id == telefono_id
    numero = _numero_de(telefono_id)
    es_iphone = SuscripcionAviso.clase == "iphone"  # al Android lo conecta su acuse, sin número
    espera_numero = (
        await sesion.execute(
            update(SuscripcionAviso)
            .where(
                este,
                SuscripcionAviso.usuario_id == usuario_id,
                SuscripcionAviso.conectada_en.is_(None),
                _sin_vencer(),
            )
            .values(
                vence_en=func.clock_timestamp() + VIDA_SIN_CONECTAR,
                numero_huella=case((es_iphone, _huella_numero(telefono_id, numero))),
            )
            .returning(es_iphone)
            .execution_options(synchronize_session=False)
        )
    ).scalar_one_or_none()
    destinatarios = await _a_quien(
        sesion,
        mensajero,
        este,
        SuscripcionAviso.usuario_id == usuario_id,
        restaurante_id=restaurante_id,
        sin_conectar=True,
    )
    # «Salir» desde ese teléfono no espera a la persona: puede irse entre una lectura y la otra.
    suyos = await mis_telefonos(sesion, mensajero.llave, usuario_id, este)
    if not destinatarios or not suyos:
        raise _no_encontrado()
    restaurante = (
        await sesion.execute(
            select(Restaurante.nombre, func.clock_timestamp().label("ahora")).where(
                Restaurante.id == restaurante_id
            )
        )
    ).one()
    await sesion.commit()
    nombre = _corto(restaurante.nombre)
    if espera_numero:
        titulo = f"Prueba · {numero} · {nombre}"
        cuerpo = f"Escribe {numero} en tu panel de Carta. Nadie más te lo va a pedir."
    else:
        titulo, cuerpo = f"Prueba · {nombre}", "Así te van a llegar los avisos."
    [envio] = await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.PRUEBA,
            titulo,
            cuerpo,
            _etiqueta(f"prueba:{restaurante_id}"),
            restaurante_id,
            restaurante.ahora,
        ),
        destinatarios,
    )
    salio = _SALIO.get(envio.resultado.que, Salio.NO)
    return Prueba(salio, None if salio is Salio.YA_NO_EXISTE else suyos[0])


async def mandar_prueba(
    sesion: AsyncSession,
    mensajero: Mensajero,
    *,
    usuario_id: UUID,
    restaurante_id: UUID,
    telefono_id: UUID,
) -> Prueba:
    """«Mandar una de prueba». No confirma ninguna comanda."""
    await _tomar_persona(sesion, usuario_id)
    return await _mandar_prueba(sesion, mensajero, usuario_id, restaurante_id, telefono_id)


# ---------------------------------------------------------------------------
# Un Android, con la sesión del panel
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class DatosDelNavegador:
    destino: str = field(repr=False)
    p256dh: str = field(repr=False)
    auth: str = field(repr=False)


def _leer(datos: DatosDelNavegador, clase: str) -> Suscripcion:
    """La suscripción, si es de esa clase de teléfono: la de Apple es un iPhone y las otras dos un Android."""
    try:
        suscripcion, servicio = leer_suscripcion(datos.destino, datos.p256dh, datos.auth)
    except ErrorSuscripcion:
        raise _suscripcion_no_valida() from None
    if (servicio is Servicio.APPLE) != (clase == "iphone"):
        raise _suscripcion_no_valida()
    return suscripcion


async def _soltar(
    sesion: AsyncSession, llave: LlaveDeCarta, destino: str, *tambien: ColumnElement[bool]
) -> None:
    """Quita lo que ese mismo navegador dejó a medias o ya no recibe, de quien sea: si no, tendría que
    esperar a la purga para empezar de nuevo. Quien trae la dirección es él."""
    await sesion.execute(
        delete(SuscripcionAviso)
        .where(
            SuscripcionAviso.destino_huella == _huella_destino(destino),
            or_(
                SuscripcionAviso.conectada_en.is_(None),
                SuscripcionAviso.llave_huella != llave.huella,
                *tambien,
            ),
        )
        .execution_options(synchronize_session=False)
    )


async def _guardar(
    sesion: AsyncSession, llave: LlaveDeCarta, suscripcion: Suscripcion, **valores: Any
) -> UUID:
    """La fila nueva. Si esa dirección sigue ahí después de `_soltar`, ya está conectada: con otra persona,
    o es un iPhone que no necesita código."""
    id_ = (
        await sesion.execute(
            insert_pg(SuscripcionAviso)
            .values(
                id=uuid4(),
                destino=suscripcion.destino,
                destino_huella=_huella_destino(suscripcion.destino),
                p256dh=suscripcion.p256dh,
                auth=suscripcion.auth,
                llave_huella=llave.huella,
                vence_en=func.clock_timestamp() + VIDA_SIN_CONECTAR,
                **valores,
            )
            .on_conflict_do_nothing(index_elements=[SuscripcionAviso.destino_huella])
            .returning(SuscripcionAviso.id)
        )
    ).scalar_one_or_none()
    if id_ is None:
        raise _suscripcion_no_valida()
    return id_


async def activar(
    sesion: AsyncSession,
    mensajero: Mensajero,
    *,
    usuario_id: UUID,
    restaurante_id: UUID,
    datos: DatosDelNavegador,
) -> Prueba:
    """«Activar en este teléfono» (AC-45.8). Le manda la de prueba; conecta cuando la confirma. Repetirlo
    con la misma dirección empieza de nuevo."""
    suscripcion = _leer(datos, "android")
    await _tomar_persona(sesion, usuario_id)
    es_suyo = SuscripcionAviso.usuario_id == usuario_id
    await _soltar(sesion, mensajero.llave, suscripcion.destino, es_suyo)
    await _exigir_lugar(sesion, mensajero.llave, usuario_id)
    telefono_id = await _guardar(
        sesion, mensajero.llave, suscripcion, usuario_id=usuario_id, clase="android"
    )
    return await _mandar_prueba(sesion, mensajero, usuario_id, restaurante_id, telefono_id)


# ---------------------------------------------------------------------------
# Un iPhone, con código y número
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Codigo:
    codigo: str = field(repr=False)
    vence_en_s: int


def _bloque_de(ip: str) -> str:
    """El `/48` de una IPv6: dentro caben 65,536 redes, y a una conexión fija se le puede dar entero. En una
    red móvil puede ser de varios clientes, y entonces cuentan juntos. Lo demás es su propio bloque."""
    try:
        red = ipaddress.ip_network(ip, strict=False)
    except ValueError:  # sin la cabecera del borde no es una dirección
        return ip
    if isinstance(red, ipaddress.IPv6Network) and red.prefixlen > 48:
        return str(red.supernet(new_prefix=48))
    return ip


def _demasiados_codigos(*, en_su_red: bool) -> ErrorCarta:
    return ErrorCarta(
        "DEMASIADOS_CODIGOS",
        "Ya hay varios teléfonos esperando en esta red. Prueba con otra conexión (wifi o datos), "
        "o inténtalo en 10 minutos."
        if en_su_red
        else "Hay demasiados teléfonos esperando. Inténtalo en 10 minutos.",
        409,
    )


async def pedir_codigo(
    sesion: AsyncSession, llave: LlaveDeCarta, *, datos: DatosDelNavegador, ip: str
) -> Codigo:
    """Sin sesión (AC-45.9). No llama a ningún lado. Pedirlo otra vez desde el mismo iPhone empieza de
    nuevo, también si ya habían escrito el anterior. 409 `DEMASIADOS_CODIGOS` si su red o su bloque ya tienen
    los suyos sin escribir, o si ya no caben entre todos: para eso, a quien viene de un bloque sin ninguno le
    queda la reserva, y llenar los de todos no lo deja fuera."""
    suscripcion = _leer(datos, "iphone")
    await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_MS}ms'"))
    await sesion.execute(select(func.pg_advisory_xact_lock(CANDADO_DE_CODIGOS)))
    ahora: datetime = (await sesion.execute(select(func.clock_timestamp()))).scalar_one()
    red, bloque = (hash_ip(de, dia=ahora.date()) for de in (ip, _bloque_de(ip)))
    await _soltar(sesion, llave, suscripcion.destino)
    esperan = (
        await sesion.execute(
            select(
                func.count().label("todos"),
                func.count().filter(SuscripcionAviso.red_huella == red).label("de_la_red"),
                func.count().filter(SuscripcionAviso.bloque_huella == bloque).label("del_bloque"),
            ).where(SuscripcionAviso.codigo_huella.is_not(None), _sin_vencer())
        )
    ).one()
    if esperan.todos >= PENDIENTES_EN_TOTAL + PENDIENTES_DE_RESERVA:
        raise _demasiados_codigos(en_su_red=False)
    if (
        esperan.de_la_red >= PENDIENTES_POR_RED
        or esperan.del_bloque >= PENDIENTES_POR_BLOQUE
        or (esperan.del_bloque and esperan.todos >= PENDIENTES_EN_TOTAL)
    ):
        raise _demasiados_codigos(en_su_red=True)
    codigo = nuevo_codigo()
    await _guardar(
        sesion,
        llave,
        suscripcion,
        clase="iphone",
        codigo_huella=_huella_codigo(codigo),
        red_huella=red,
        bloque_huella=bloque,
    )
    await sesion.commit()
    return Codigo(mostrar_codigo(codigo), int(VIDA_SIN_CONECTAR.total_seconds()))


async def escribir_codigo(
    sesion: AsyncSession,
    mensajero: Mensajero,
    *,
    usuario_id: UUID,
    restaurante_id: UUID,
    codigo: str,
) -> Prueba:
    """El código del iPhone, en el panel de su dueño (AC-45.10). Ese iPhone pasa a esperar el número, que le
    llega en la de prueba. Uno mal escrito, vencido, usado o inventado contestan lo mismo, y gastan."""
    await _tomar_persona(sesion, usuario_id)
    await _exigir_lugar(sesion, mensajero.llave, usuario_id)
    await _gastar(sesion, usuario_id, "codigo", CODIGOS_POR_HORA)
    escrito = normalizar_codigo(codigo)
    telefono_id = None
    if escrito is not None:
        # Quien llegue después a la misma fila la vuelve a leer, ya sin código: sólo uno se la queda.
        telefono_id = (
            await sesion.execute(
                update(SuscripcionAviso)
                .where(
                    SuscripcionAviso.codigo_huella == _huella_codigo(escrito),
                    SuscripcionAviso.llave_huella == mensajero.llave.huella,
                    _sin_vencer(),
                )
                .values(
                    usuario_id=usuario_id, codigo_huella=None, red_huella=None, bloque_huella=None
                )
                .returning(SuscripcionAviso.id)
                .execution_options(synchronize_session=False)
            )
        ).scalar_one_or_none()
    if telefono_id is None:
        await sesion.commit()  # el intento cuenta
        raise ErrorCarta("CODIGO_NO_VALIDO", "Ese código no sirve. Pide otro en el iPhone.", 409)
    return await _mandar_prueba(sesion, mensajero, usuario_id, restaurante_id, telefono_id)


async def escribir_numero(
    sesion: AsyncSession,
    llave: LlaveDeCarta,
    *,
    usuario_id: UUID,
    telefono_id: UUID,
    numero: str,
) -> tuple[Telefono, bool]:
    """El número que le llegó al iPhone. Con el bueno queda conectado; con el tercero malo se va y hay que
    pedir otro código. Repetirlo ya conectado no cambia nada. Dice si lo conectó esta llamada: entonces
    quien llama sigue con `avisar_que_se_conecto`."""
    este = SuscripcionAviso.id == telefono_id
    await _tomar_persona(sesion, usuario_id)
    intento = (
        await sesion.execute(
            update(SuscripcionAviso)
            .where(
                este,
                SuscripcionAviso.usuario_id == usuario_id,
                SuscripcionAviso.llave_huella == llave.huella,
                SuscripcionAviso.numero_huella.is_not(None),
                SuscripcionAviso.numero_intentos < INTENTOS_DEL_NUMERO,
                _sin_vencer(),
            )
            .values(numero_intentos=SuscripcionAviso.numero_intentos + 1)
            .returning(SuscripcionAviso.numero_huella, SuscripcionAviso.numero_intentos)
            .execution_options(synchronize_session=False)
        )
    ).one_or_none()
    conecta = intento is not None
    if intento is not None:
        if not hmac.compare_digest(intento.numero_huella, _huella_numero(telefono_id, numero)):
            quedan = INTENTOS_DEL_NUMERO - intento.numero_intentos
            if quedan == 0:
                await sesion.execute(delete(SuscripcionAviso).where(este))
            await sesion.commit()  # el intento cuenta
            raise ErrorCarta(
                "NUMERO_INCORRECTO",
                "Ese no es el número que le llegó al iPhone."
                if quedan
                else "Ese no es el número. Pide otro código en el iPhone.",
                409,
                {"quedan": quedan},
            )
        await _conectar(sesion, llave, usuario_id, telefono_id)
    suyos = await mis_telefonos(
        sesion, llave, usuario_id, este, SuscripcionAviso.conectada_en.is_not(None)
    )
    if not suyos:
        raise _no_encontrado()
    await sesion.commit()
    return suyos[0], conecta


# ---------------------------------------------------------------------------
# El acuse
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Confirmado:
    acuse: Acuse
    usuario_id: UUID
    se_conecto: bool


async def confirmar(sesion: AsyncSession, llave: LlaveDeCarta, texto: str) -> Confirmado | None:
    """El teléfono enseñó un aviso. `None` si el acuse no vale: inventado, vencido, de un teléfono quitado,
    que ya no recibe porque cambió la llave, o de quien ya no es dueño de ese restaurante. Quien contesta al
    teléfono dice lo mismo en los dos casos.
    Con una de prueba conecta al Android que la esperaba. **No marca comandas:** T-4.61 lo hará con lo que
    devuelve, si es de `Tipo.COMANDAS`."""
    acuse = leer_acuse(texto)
    if acuse is None:
        return None
    vale = (
        SuscripcionAviso.id == acuse.telefono_id,
        SuscripcionAviso.llave_huella == llave.huella,
        or_(SuscripcionAviso.conectada_en.is_not(None), _sin_vencer()),
        _es_de_un_dueno(acuse.restaurante_id),
    )
    antes = (
        await sesion.execute(
            select(SuscripcionAviso.usuario_id, SuscripcionAviso.conectada_en).where(*vale)
        )
    ).one_or_none()
    if antes is None or antes.usuario_id is None:
        return None
    usuario_id: UUID = antes.usuario_id
    if antes.conectada_en is None:  # quizá se conecta: eso va de uno en uno por persona
        await _tomar_persona(sesion, usuario_id)
    fila = (
        await sesion.execute(
            update(SuscripcionAviso)
            .where(*vale)
            .values(confirmada_en=func.clock_timestamp())
            .returning(
                and_(
                    SuscripcionAviso.conectada_en.is_(None), SuscripcionAviso.clase == "android"
                ).label("falta_conectar")
            )
            .execution_options(synchronize_session=False)
        )
    ).one_or_none()
    if fila is None:
        return None
    se_conecto = False
    if fila.falta_conectar and acuse.tipo is Tipo.PRUEBA:
        try:
            await _conectar(sesion, llave, usuario_id, acuse.telefono_id)
            se_conecto = True
        except ErrorCarta:
            pass  # ya no cabía: se queda esperando y vence
    await sesion.commit()
    return Confirmado(acuse, usuario_id, se_conecto)


# ---------------------------------------------------------------------------
# Quitar
# ---------------------------------------------------------------------------


async def quitar(
    sesion: AsyncSession, mensajero: Mensajero | None, *, usuario_id: UUID, telefono_id: UUID
) -> list[Destinatario]:
    """«Quitar», desde cualquier aparato de su persona. Devuelve a quién hay que despedir con
    `avisar_que_se_quito`: nadie, si todavía no estaba conectado o los avisos están apagados. 404 si no es
    suyo."""
    este = (SuscripcionAviso.id == telefono_id, SuscripcionAviso.usuario_id == usuario_id)
    await _tomar_persona(sesion, usuario_id)
    despedir = await _a_quien(sesion, mensajero, *este) if mensajero is not None else []
    quitado = await sesion.scalar(
        delete(SuscripcionAviso)
        .where(*este)
        .returning(SuscripcionAviso.id)
        .execution_options(synchronize_session=False)
    )
    if quitado is None:
        raise _no_encontrado()
    await sesion.commit()
    return despedir


async def quitar_este(sesion: AsyncSession, destino: str) -> None:
    """Desde el propio teléfono (AC-45.21): «Salir», o entró otra cuenta. Por eso no mira de quién es: quien
    trae la dirección es ese navegador. Contesta lo mismo aunque no estuviera."""
    await sesion.execute(
        delete(SuscripcionAviso)
        .where(SuscripcionAviso.destino_huella == _huella_destino(destino))
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()


# ---------------------------------------------------------------------------
# Los avisos sobre la cuenta (AC-45.23)
# ---------------------------------------------------------------------------


async def avisar_que_se_conecto(
    sesion: AsyncSession,
    mensajero: Mensajero,
    mandador: Mandador,
    *,
    usuario_id: UUID,
    telefono_id: UUID,
) -> None:
    """«Se conectó otro teléfono», a los demás de esa persona y a los correos comprobados de sus
    restaurantes. Va después de contestar y sin transacción abierta. Lleva una etiqueta por teléfono:
    conectar otro no borra el aviso del anterior."""
    destinatarios = await _a_quien(
        sesion,
        mensajero,
        SuscripcionAviso.usuario_id == usuario_id,
        SuscripcionAviso.id != telefono_id,
    )
    await sesion.commit()
    await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.CUENTA,
            "Se conectó otro teléfono",
            "Ya recibe tus avisos de Carta. ¿No fuiste tú? Quítalo en tu panel: Ajustes, Avisos.",
            _etiqueta(f"conecto:{telefono_id}"),
        ),
        destinatarios,
    )
    await avisar_otro_telefono(sesion, mandador, usuario_id=usuario_id)


async def avisar_que_se_quito(
    sesion: AsyncSession, mensajero: Mensajero, destinatarios: Sequence[Destinatario]
) -> None:
    """Lo último que recibe un teléfono quitado."""
    await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.CUENTA,
            "Este teléfono ya no recibe avisos",
            "Lo quitaron desde tu panel de Carta. ¿No fuiste tú? Entra a tu panel y revisa tu cuenta.",
            _etiqueta("quitado"),
        ),
        destinatarios,
    )


async def avisar_del_correo(
    sesion: AsyncSession, mensajero: Mensajero, *, restaurante_id: UUID, lo_cambio: UUID | None
) -> None:
    """Cambió el correo de los avisos de un restaurante, o quien lo recibe dijo que no es para él (`lo_cambio`
    vacío): a los teléfonos de todos sus dueños. Nunca dice la dirección. Quien lo cambia sin parar deja de
    hacerlos sonar en `CAMBIOS_DE_CORREO_POR_HORA`, **y el último lo dice**: con una sesión robada, callarse
    sin avisar escondería justo el cambio que importa. Va con otra etiqueta, para que nada lo sustituya. Que
    lo rechacen pasa una vez por dirección."""
    destinatarios = await _a_quien(sesion, mensajero, restaurante_id=restaurante_id)
    nombre = await sesion.scalar(select(Restaurante.nombre).where(Restaurante.id == restaurante_id))
    await sesion.commit()
    if nombre is None or not destinatarios:
        return
    etiqueta = f"correo:{restaurante_id}"
    if lo_cambio is None:
        titulo = "Ya no escribimos al correo"
        cuerpo = "Quien lo recibe dijo que no es para él. Pon otro en tu panel: Ajustes."
    else:
        await _tomar_persona(sesion, lo_cambio)
        anotado = await _anotar(
            sesion, lo_cambio, "correo", CAMBIOS_DE_CORREO_POR_HORA, restaurante_id
        )
        await sesion.commit()
        if anotado.faltan is not None:
            return
        titulo = "Cambió el correo de los avisos"
        cuerpo = "¿No fuiste tú? Revísalo en tu panel: Ajustes."
        if anotado.es_el_ultimo:
            cuerpo = (
                "Cambió muchas veces. En la próxima hora no te avisaremos de otros cambios: "
                "revísalo en tu panel."
            )
            etiqueta = f"correo-ultimo:{restaurante_id}"
    await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.CUENTA,
            f"{titulo} · {_corto(nombre)}",
            cuerpo,
            _etiqueta(etiqueta),
            restaurante_id,
        ),
        destinatarios,
    )


async def en_segundo_plano(que: str, hacer: Callable[[], Awaitable[None]]) -> None:
    """Un aviso sobre la cuenta, después de contestar. Lo que lo pidió ya quedó hecho: si falla, se
    registra y ya."""
    try:
        await hacer()
    except Exception:
        log.exception("avisos: falló %s", que)


# ---------------------------------------------------------------------------
# La purga y el mensajero
# ---------------------------------------------------------------------------


async def purgar(sesion: AsyncSession, *, lote: int = 500) -> int:
    """Quita hasta `lote` teléfonos que no terminaron de conectarse y otros tantos intentos de hace más de
    un día (03 §7). La llama `sesion.TrabajoPeriodico`. Confirma. Devuelve lo que más quitó."""
    vencidos = (
        select(SuscripcionAviso.id)
        .where(SuscripcionAviso.vence_en <= func.clock_timestamp())
        .limit(lote)
        .with_for_update(skip_locked=True)
    )
    viejos = (
        select(IntentoAviso.id)
        .where(IntentoAviso.en < func.clock_timestamp() - timedelta(days=1))
        .limit(lote)
        .with_for_update(skip_locked=True)
    )
    # En dos sentencias: una subconsulta con `LIMIT` dentro de `IN` se puede evaluar más de una vez.
    telefonos = list(await sesion.scalars(vencidos))
    await sesion.execute(delete(SuscripcionAviso).where(SuscripcionAviso.id.in_(telefonos)))
    intentos = list(await sesion.scalars(viejos))
    await sesion.execute(delete(IntentoAviso).where(IntentoAviso.id.in_(intentos)))
    await sesion.commit()
    return max(len(telefonos), len(intentos))


_mensajero: Mensajero | None = None


def obtener_mensajero() -> Mensajero | None:
    """El del proceso, o `None` sin `AVISOS_LLAVE`: los avisos al teléfono están apagados. Las pruebas lo
    cambian con `app.dependency_overrides`."""
    global _mensajero
    if _mensajero is None and settings.AVISOS_LLAVE is not None:
        _mensajero = Mensajero(
            leer_llave(settings.AVISOS_LLAVE.get_secret_value()),
            f"https://{settings.DOMINIO_PANEL}",
        )
    return _mensajero


__all__ = [
    "Acuse",
    "Codigo",
    "Confirmado",
    "DatosDelNavegador",
    "Destinatario",
    "Envio",
    "Estado",
    "MAX_TELEFONOS",
    "Prueba",
    "Salio",
    "SinAtender",
    "Telefono",
    "Tipo",
    "activar",
    "avisar_comandas",
    "avisar_del_correo",
    "avisar_que_se_conecto",
    "avisar_que_se_quito",
    "confirmar",
    "en_segundo_plano",
    "escribir_codigo",
    "escribir_numero",
    "este_telefono",
    "firmar_acuse",
    "leer_acuse",
    "mandar_prueba",
    "mis_telefonos",
    "obtener_mensajero",
    "pedir_codigo",
    "purgar",
    "quitar",
    "quitar_este",
    "sigue_conectado",
]
