"""La llave de la mesa (T-4.22, Spec 004, US-42, ADR-021). Sin FastAPI (regla dura 2).

**Qué es.** Un QR y seis cifras que se ven en una pantalla y meten a **una** mesa unos minutos y
para un cupo de personas (glosario de la Spec 004). Las da quien está en la sala:

- el personal (o el dueño desde su panel) con «Dar entrada» (`dar_del_personal`, AC-42.4,
  AC-42.10): tantas personas como lugares tiene la mesa, `VIGENCIA_PERSONAL`; la ruta es de
  T-4.23;
- un comensal de una mesa abierta con «Agregar a alguien» (`dar_del_comensal`, AC-42.5): una
  persona, `VIGENCIA_COMENSAL`; vale también fuera de horario (lectura 13).

Una vigente del personal por mesa y una por comensal (lectura 2): dar otra **sustituye** la
anterior, y los índices únicos parciales de `0012` lo sostienen.

**Cómo se usa** (lo decide `entrada.entrar`, que llama a lo de aquí):

- con el **QR** (`por_token`): un enlace que abre Carta, `https://<dominio>/m/llave#<secreto>`;
  el secreto va en el fragmento, que el navegador nunca manda, y el teléfono lo pone en el
  cuerpo de `entrar` (lectura 3, AC-42.11). Vale sin importar el QR de mesa escaneado
  (AC-42.6). Vencida, sustituida, sin lugares o con quien la dio fuera: `LLAVE_VENCIDA`
  («Esta entrada ya no vale. Pide que te den otra», AC-42.9);
- con las **cifras** (`por_cifras`): se comprueban contra las llaves de la mesa cuyo QR se
  escaneó (lectura 1). Todo lo que no mete a nadie responde **lo mismo**, `CODIGO_INCORRECTO`
  («Ese código no es», AC-42.3, AC-42.9), y cuenta como intento en **cada** llave vigente de esa
  mesa: a los `INTENTOS_CIFRAS` sus cifras se apagan y su QR sigue valiendo, sin avisar a nadie
  (AC-42.8). Una llave válida en una mesa que ya no admite a nadie (cuenta cerrada, llena) da el
  error de esa regla (AC-42.7): sólo lo ve quien ya tenía la llave.

**Nunca en claro** (AC-42.11): la base guarda el HMAC de las cifras con `SECRET_KEY` y la mesa
(seis cifras no aguantan un SHA-256 a secas si la base se filtra) y el SHA-256 del secreto del
QR; las cifras y el enlace sólo salen en la respuesta a quien la da, y nunca a un log.

**Hora:** la de la base (`clock_timestamp()`), como el sello del personal y los aparatos: la
vigencia y el sello de revocación de la persona (`sesiones_desde`) comparten reloj.

**Cifras:** `VIGENCIA_PERSONAL` (3 min), `VIGENCIA_COMENSAL` (2 min), `INTENTOS_CIFRAS` (5) y
`VENTANA_COMODA` (20 min) son supuestos de la Spec 004 que fija el piloto (D1, D3 y D4).
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import EllipsisType
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from sqlalchemy import ColumnElement, Update, case, func, insert, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.enlaces import url_de_llave
from app.core.errores import RETRY_AFTER_OCUPADO_S, ErrorCarta, servicio_ocupado
from app.core.seguridad import Invitado, hash_secreto, nuevo_secreto
from app.db.models import (
    CUPO_MAXIMO_LLAVE,
    AjusteRestaurante,
    LlaveMesa,
    Mesa,
    MiembroSesion,
    OperadorRestaurante,
    PersonalRestaurante,
    Restaurante,
    SesionGrupal,
)
from app.services import aparatos, orden
from app.services import sesion as servicio_sesion
from app.services.listas_fijas import en_fijos, no_en_fijos
from app.services.permisos import ROLES_DUENO

if TYPE_CHECKING:
    from app.services.entrada import AutorPersonal

VIGENCIA_PERSONAL = timedelta(minutes=3)  # [supuesto] Spec 004, AC-42.4
VIGENCIA_COMENSAL = timedelta(minutes=2)  # [supuesto] Spec 004, AC-42.5
INTENTOS_CIFRAS = 5  # [supuesto] Spec 004, AC-42.8
VENTANA_COMODA = timedelta(minutes=20)  # [supuesto] Spec 004, AC-42.13
# Cuánto después de su vigencia se reconocen las cifras de una llave que ya no vale (I3 de la
# ronda 1): «Esa entrada ya no vale» en vez de un intento. [supuesto] de la maestra, 04 §11.
RECIENTE = timedelta(minutes=10)
LARGO_CIFRAS = 6
FORMA_CIFRAS = re.compile(r"[0-9]{6}")
# `secrets.token_urlsafe(32)` (`seguridad.nuevo_secreto`): 43 caracteres base64url.
FORMA_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
_VUELTAS_CIFRAS = 10  # cifras repetidas con otra llave vigente de la misma mesa
# Con la sesión en uno de estos estados, «Dar entrada» pide cerrarla primero (AC-42.18).
ESTADOS_CERRAR_PRIMERO = ("cuenta_cerrada", "pagada")

Via = Literal["cifras", "qr"]


# ---------------------------------------------------------------------------
# Errores
# ---------------------------------------------------------------------------


def codigo_incorrecto() -> ErrorCarta:
    """**La** respuesta a unas cifras que no meten a nadie (AC-42.3, AC-42.9): siempre igual,
    sin detalles, esté la mesa libre, abierta, con la cuenta cerrada o con una llave en curso."""
    return ErrorCarta("CODIGO_INCORRECTO", "Ese código no es.", 409)


def llave_vencida() -> ErrorCarta:
    """El QR de una llave que ya no mete a nadie (AC-42.9), sin decir por qué."""
    return ErrorCarta("LLAVE_VENCIDA", "Esta entrada ya no vale. Pide que te den otra.", 409)


def no_vale(via: Via) -> ErrorCarta:
    return codigo_incorrecto() if via == "cifras" else llave_vencida()


def llave_necesaria(restaurante: Restaurante) -> ErrorCarta:
    """Unirse sin llave donde hace falta (AC-42.12, AC-42.13, AC-42.26): la misma respuesta en
    cualquier estado de la mesa (AC-42.3). El `slug` sirve para seguir viendo el menú."""
    return ErrorCarta(
        "LLAVE_NECESARIA",
        "Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa.",
        409,
        {"restaurante": {"nombre": restaurante.nombre, "slug": restaurante.slug}},
    )


def entrada_cerrada() -> ErrorCarta:
    """«Agregar a alguien» con la entrada cerrada por el personal (lectura 8): sólo la llave del
    personal mete a alguien."""
    return ErrorCarta(
        "ENTRADA_CERRADA",
        "La entrada a esta mesa está cerrada; tu mesero puede dar la entrada.",
        409,
    )


def _mesa_no_encontrada() -> ErrorCarta:
    return ErrorCarta("SESION_NO_ENCONTRADA", "No encontramos esa mesa.", 404)


def cerrar_primero(estado: str) -> ErrorCarta:
    """«Dar entrada» a una mesa cuya cuenta ya se cerró o se pagó (AC-42.18, T-4.23): primero se
    cierra esa sesión («Mesa limpia» con la mesa pagada; con la cuenta cerrada, terminar de cobrar
    o reabrir). No se da ninguna llave: con una mesa así nadie podría unirse (AC-42.7)."""
    if estado == "pagada":
        mensaje = "Esta mesa ya pagó: márcala limpia antes de dar la entrada."
    else:
        mensaje = "Esta mesa está cerrando su cuenta: termínala antes de dar la entrada."
    return ErrorCarta("CERRAR_PRIMERO", mensaje, 409, {"estado": estado})


def _sesion_no_vigente() -> ErrorCarta:
    return ErrorCarta(
        "SESION_NO_VIGENTE", "Esta mesa ya cambió; vuelve a abrirla para ver la actual.", 409
    )


# ---------------------------------------------------------------------------
# Hashes y forma
# ---------------------------------------------------------------------------


def nuevas_cifras() -> str:
    return f"{secrets.randbelow(10**LARGO_CIFRAS):0{LARGO_CIFRAS}d}"


def hash_cifras(mesa_id: UUID, cifras: str) -> str:
    """HMAC-SHA256 con `SECRET_KEY` de la mesa y las cifras (como `seguridad.hash_codigo`)."""
    return hmac.new(
        settings.SECRET_KEY.encode(), f"carta:llave:{mesa_id}:{cifras}".encode(), hashlib.sha256
    ).hexdigest()


def normalizar_cifras(texto: str) -> str | None:
    """Las cifras sin espacios ni guiones («482 913»), o `None` si no son seis dígitos ASCII."""
    limpio = re.sub(r"[\s-]", "", texto)
    return limpio if FORMA_CIFRAS.fullmatch(limpio) else None


@dataclass(frozen=True)
class LlaveDada:
    """Lo que ve quien da la llave, **una sola vez**: las cifras y el enlace del QR no se pueden
    volver a leer (sólo vive su hash)."""

    id: UUID
    mesa_numero: int
    cifras: str
    token: str
    vence_en: datetime
    cupo: int
    entradas: int = 0

    @property
    def enlace(self) -> str:
        return url_de_llave(self.token)


# ---------------------------------------------------------------------------
# Dar la llave
# ---------------------------------------------------------------------------


def _vigentes_de_la_mesa(mesa_id: UUID) -> list[ColumnElement[bool]]:
    return [
        LlaveMesa.mesa_id == mesa_id,
        LlaveMesa.sustituida_en.is_(None),
        LlaveMesa.vence_en > func.clock_timestamp(),
    ]


async def _insertar(
    sesion: AsyncSession,
    mesa: Mesa,
    *,
    dada_por: str,
    cupo: int,
    vigencia: timedelta,
    sesion_id: UUID | None = None,
    personal_id: UUID | None = None,
    usuario_id: UUID | None = None,
    miembro_id: UUID | None = None,
    aparato_id: UUID | None = None,
) -> LlaveDada:
    """La fila nueva con cifras que no repite ninguna otra llave vigente de la mesa."""
    for _ in range(_VUELTAS_CIFRAS):
        cifras = nuevas_cifras()
        repetida = await sesion.scalar(
            select(LlaveMesa.id).where(
                *_vigentes_de_la_mesa(mesa.id),
                LlaveMesa.cifras_hash == hash_cifras(mesa.id, cifras),
            )
        )
        if repetida is None:
            break
    else:  # pragma: no cover - con ≤ 13 llaves vigentes por mesa, 10 vueltas no fallan
        raise servicio_ocupado("Intenta otra vez en un momento.", RETRY_AFTER_OCUPADO_S)
    token = nuevo_secreto()
    # Una sola lectura del reloj de la base: `vence_en - creada_en` es la vigencia exacta.
    ahora: datetime = (await sesion.execute(select(func.clock_timestamp()))).scalar_one()
    fila = (
        await sesion.execute(
            insert(LlaveMesa)
            .values(
                restaurante_id=mesa.restaurante_id,
                mesa_id=mesa.id,
                sesion_id=sesion_id,
                dada_por=dada_por,
                personal_id=personal_id,
                usuario_id=usuario_id,
                miembro_id=miembro_id,
                aparato_id=aparato_id,
                cupo=cupo,
                cifras_hash=hash_cifras(mesa.id, cifras),
                token_hash=hash_secreto(token),
                creada_en=ahora,
                vence_en=ahora + vigencia,
            )
            .returning(LlaveMesa.id, LlaveMesa.vence_en)
        )
    ).one()
    return LlaveDada(fila.id, mesa.numero, cifras, token, fila.vence_en, cupo)


def _sustituir(*condiciones: ColumnElement[bool]) -> Update:
    return (
        update(LlaveMesa)
        .where(LlaveMesa.sustituida_en.is_(None), *condiciones)
        .values(sustituida_en=func.greatest(func.clock_timestamp(), LlaveMesa.creada_en))
        .execution_options(synchronize_session=False)
    )


async def dar_del_personal(
    sesion: AsyncSession,
    restaurante_id: UUID,
    mesa_id: UUID,
    autor: AutorPersonal,
    *,
    cupo: int | None = None,
    sesion_vista: UUID | None | EllipsisType = ...,
) -> LlaveDada:
    """«Dar entrada» (AC-42.4, AC-42.10): la llave del personal (o del dueño) para la mesa, que
    sustituye a la anterior del personal en esa mesa. Toma la sesión viva de la mesa (si la hay)
    `FOR NO KEY UPDATE` antes que nada (I6). Cupo: los lugares de la mesa
    (`mesa.capacidad`) o el que se ajustó antes de enseñarla, acotado al máximo de comensales.
    Mesa de otro restaurante, de baja o restaurante inactivo: 404. Toma la mesa
    `FOR NO KEY UPDATE` (dos «Dar entrada» a la vez dejan una sola vigente; no choca con el
    `FOR KEY SHARE` de quien abre la sesión) y **después** vuelve a comprobar a quien la da
    (`entrada.autor_activo`, nota de la maestra): una baja de la persona o de su aparato que
    confirmó mientras esperaba no deja ninguna llave a su nombre. Confirma.

    Si la mesa tiene una sesión viva, la llave mete a **esa** sesión; si está libre, a la que
    abra la primera persona que entre con ella.

    **Cerrar primero** (AC-42.18, T-4.23): con la sesión viva en «cuenta cerrada» o «pagada», 409
    `CERRAR_PRIMERO` con `detalles.estado` y ninguna llave (también sin `sesion_vista`: lo decide
    el servicio, no la ruta). Una sesión que pasó los minutos de «cerrar primero» y sigue abierta
    sí recibe la llave: el teléfono ofrece antes cerrarla con `ajustes.cerrar_primero_min` y dar
    la entrada queda como secundaria.

    **La sesión que se ve** (`sesion_vista`, la ruta de «Dar entrada» siempre la pasa; sólo las
    pruebas y los guiones la omiten): la viva de la mesa, decidida con su candado, o `None` con
    la mesa libre; si no coincide, 409 `SESION_NO_VIGENTE` (ADR-017 punto 11, regla de T-4.14):
    quien vio la mesa libre no da la llave a una sesión que abrió otro mientras tanto. Con la
    mesa vista libre se toma `FOR UPDATE` de la mesa y se relee la sesión viva (B3 de la ronda 1):
    quien la abre a la vez tiene su `FOR KEY SHARE`, así que o termina antes (y aquí se ve: 409) o
    espera a que esta llave se confirme. Ninguno de los dos espera algo que el otro ya tenga
    (`tests/integration/test_entrada_personal_carreras.py`, en los dos órdenes)."""
    from app.services import entrada  # importa este módulo: se resuelve al llamar

    try:
        # Orden de candados (I6 de la ronda 1): la sesión viva de la mesa **antes** que la mesa
        # y la llave, como `entrar` (sesión → llave) y como todo lo que toca una llave y después
        # su sesión. Con la mesa libre no hay sesión que tomar.
        viva_id = await sesion.scalar(
            select(SesionGrupal.id).where(
                SesionGrupal.mesa_id == mesa_id,
                SesionGrupal.restaurante_id == restaurante_id,
                en_fijos(SesionGrupal.estado, servicio_sesion.ESTADOS_VIVOS),
            )
        )
        if viva_id is not None:
            await sesion.execute(
                select(SesionGrupal.id)
                .where(SesionGrupal.id == viva_id)
                .with_for_update(key_share=True)
            )
        # Con la mesa vista libre (B3 de la ronda 1 de T-4.23), `FOR UPDATE`: choca con el
        # `FOR KEY SHARE` de quien abre una sesión en ella (la FK de `sesion_grupal`), así que una
        # sesión que se abría a la vez ya está confirmada cuando se relee abajo. Si no, `FOR NO
        # KEY UPDATE`, que convive con ese `FOR KEY SHARE`.
        vista_libre = sesion_vista is None and viva_id is None
        mesa = await sesion.scalar(
            select(Mesa)
            .join(Restaurante, Restaurante.id == Mesa.restaurante_id)
            .where(
                Mesa.id == mesa_id,
                Mesa.restaurante_id == restaurante_id,
                Mesa.activa.is_(True),
                Restaurante.activo.is_(True),
            )
            .with_for_update(key_share=not vista_libre, of=Mesa)
            .execution_options(populate_existing=True)
        )
        if mesa is None:
            raise _mesa_no_encontrada()
        if not await entrada.autor_activo(sesion, restaurante_id, autor):
            raise _mesa_no_encontrada()
        maximo = await sesion.scalar(
            select(AjusteRestaurante.max_comensales).where(
                AjusteRestaurante.restaurante_id == restaurante_id
            )
        )
        tope = min(int(maximo or servicio_sesion.MAX_MIEMBROS), CUPO_MAXIMO_LLAVE)
        cupo_final = max(1, min(cupo if cupo is not None else mesa.capacidad, tope))
        viva = None
        if viva_id is not None:
            # Releída con su candado ya tomado: si se cerró mientras esperaba, la llave no se
            # ata a una sesión terminada (la abrirá la primera persona que entre).
            fila = (
                await sesion.execute(
                    select(SesionGrupal.id, SesionGrupal.estado).where(
                        SesionGrupal.id == viva_id,
                        SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
                    )
                )
            ).first()
            if fila is not None:
                viva = fila.id
                if fila.estado in ESTADOS_CERRAR_PRIMERO:
                    raise cerrar_primero(fila.estado)
        elif vista_libre:
            # Otra persona abrió la mesa (por la ventana de la variante cómoda o con otra llave)
            # entre la primera lectura y el candado: quien la vio libre relee y decide.
            abierta = await sesion.scalar(
                select(SesionGrupal.id).where(
                    SesionGrupal.mesa_id == mesa.id,
                    en_fijos(SesionGrupal.estado, servicio_sesion.ESTADOS_VIVOS),
                )
            )
            if abierta is not None:
                raise _sesion_no_vigente()
        if not isinstance(sesion_vista, EllipsisType) and sesion_vista != viva:
            raise _sesion_no_vigente()
        await sesion.execute(
            _sustituir(LlaveMesa.mesa_id == mesa.id, no_en_fijos(LlaveMesa.dada_por, ("comensal",)))
        )
        dada = await _insertar(
            sesion,
            mesa,
            dada_por=autor.tipo,
            cupo=cupo_final,
            vigencia=VIGENCIA_PERSONAL,
            sesion_id=viva,
            personal_id=autor.personal_id,
            usuario_id=autor.usuario_id,
            aparato_id=autor.aparato_id,
        )
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    return dada


async def dar_del_comensal(sesion: AsyncSession, invitado: Invitado) -> LlaveDada:
    """«Agregar a alguien» (AC-42.5): una llave para una persona que sustituye a la anterior de
    este comensal. Pide la sesión viva y abierta (410 si se cerró, 409 `CUENTA_CERRADA` con la
    cuenta de la mesa cerrada o pagada) y al comensal en la mesa (401 con una cookie ajena, 403
    `FUERA_DE_LA_MESA` si salió o lo quitaron). Con la entrada cerrada por el personal, 409
    `ENTRADA_CERRADA` (lectura 8). Fuera de horario sí vale (lectura 13). Confirma."""
    try:
        grupal = await servicio_sesion.unirse(sesion, invitado.sesion_id)
        if grupal.restaurante_id != invitado.restaurante_id:
            raise servicio_sesion.credencial_ajena()
        miembro = await sesion.scalar(
            select(MiembroSesion).where(
                MiembroSesion.id == invitado.miembro_id,
                MiembroSesion.sesion_id == grupal.id,
            )
        )
        if miembro is None:
            raise servicio_sesion.credencial_ajena()
        if miembro.estado in servicio_sesion.ESTADOS_MIEMBRO_SIN_LUGAR:
            raise orden.fuera_de_la_mesa()
        # Sólo quien sigue pidiendo mete a alguien (S2 de la ronda 1): con su cuenta cerrada o
        # pagada su pase todavía sirve, pero ya no para traer gente desde fuera.
        if (
            grupal.estado not in servicio_sesion.ESTADOS_ABIERTOS
            or miembro.estado not in orden.ESTADOS_MIEMBRO_PIDE
            or miembro.cuenta_cerrada_en is not None
        ):
            raise orden.cuenta_cerrada()
        if grupal.entrada_cerrada:
            raise entrada_cerrada()
        mesa = await sesion.get(Mesa, grupal.mesa_id)
        assert mesa is not None  # FK compuesta; `unirse` ya exigió la mesa activa
        await sesion.execute(
            _sustituir(LlaveMesa.miembro_id == miembro.id, LlaveMesa.dada_por == "comensal")
        )
        dada = await _insertar(
            sesion,
            mesa,
            dada_por="comensal",
            cupo=1,
            vigencia=VIGENCIA_COMENSAL,
            sesion_id=grupal.id,
            miembro_id=miembro.id,
        )
        await sesion.commit()
    except ErrorCarta:
        await sesion.rollback()
        raise
    return dada


# ---------------------------------------------------------------------------
# Usar la llave (lo llama `entrada.entrar`)
# ---------------------------------------------------------------------------


def _con_lugar() -> ColumnElement[bool]:
    return LlaveMesa.entradas_cifras + LlaveMesa.entradas_qr < LlaveMesa.cupo


async def de_token(sesion: AsyncSession, token: str) -> LlaveMesa | None:
    """La llave del QR **en cualquier estado** (vigente, vencida, sustituida o sin lugares), sin
    candado, o `None` si el secreto no tiene su forma o no es de ninguna llave. Sirve para saber
    a qué mesa apunta antes de decidir si vale: quien ya está dentro reanuda aunque su llave ya no
    valga (lectura 4), y la repetición de un intento la busca por su llave (`Idempotency-Key`)."""
    if not FORMA_TOKEN.fullmatch(token):
        return None
    return await sesion.scalar(select(LlaveMesa).where(LlaveMesa.token_hash == hash_secreto(token)))


async def reciente_por_cifras(sesion: AsyncSession, mesa: Mesa, cifras: str) -> LlaveMesa | None:
    """La llave de **esta** mesa con esas cifras dada en los últimos `RECIENTE` minutos, en
    cualquier estado y sin candado (la más nueva si hubiera dos). Para la repetición de un
    intento y para reconocer las cifras de una llave que ya no vale (I3)."""
    normales = normalizar_cifras(cifras)
    if normales is None:
        return None
    return await sesion.scalar(
        select(LlaveMesa)
        .where(
            LlaveMesa.mesa_id == mesa.id,
            LlaveMesa.cifras_hash == hash_cifras(mesa.id, normales),
            LlaveMesa.creada_en > func.clock_timestamp() - (VIGENCIA_PERSONAL + RECIENTE),
        )
        .order_by(LlaveMesa.creada_en.desc(), LlaveMesa.id)
        .limit(1)
    )


async def por_token(sesion: AsyncSession, token: str) -> LlaveMesa:
    """La llave vigente del QR, sin candado; si no, `LLAVE_VENCIDA` (también un secreto sin su
    forma o que no existe: no se distingue de una vencida)."""
    if not FORMA_TOKEN.fullmatch(token):
        raise llave_vencida()
    fila = await sesion.scalar(
        select(LlaveMesa).where(
            LlaveMesa.token_hash == hash_secreto(token),
            LlaveMesa.sustituida_en.is_(None),
            LlaveMesa.vence_en > func.clock_timestamp(),
            _con_lugar(),
        )
    )
    if fila is None:
        raise llave_vencida()
    return fila


async def por_cifras(sesion: AsyncSession, mesa: Mesa, cifras: str) -> LlaveMesa:
    """La llave vigente de **esta** mesa con esas cifras, sin candado.

    - Unas cifras que son las de una llave de esta mesa que ya no vale (sustituida, vencida o
      sin lugares) y se dio en los últimos `RECIENTE` minutos responden `LLAVE_VENCIDA` y **no
      cuentan como intento** (I3 de la ronda 1, dentro de AC-42.9): el mesero que toca «Dar
      entrada» dos veces no deja la llave nueva apagada por quienes teclean la primera. Las de
      una llave vigente con las cifras ya apagadas siguen siendo `CODIGO_INCORRECTO`: apagar no
      avisa a nadie (AC-42.8).
    - Si no, cuenta un intento en cada llave vigente de la mesa, apaga las cifras de la que
      llega a `INTENTOS_CIFRAS`, **confirma** y responde `CODIGO_INCORRECTO` (AC-42.8). Nadie
      recibe aviso: sólo cambian las filas de las llaves. Las filas se bloquean en orden de id
      (dos intentos a la vez no se interbloquean) con un reintento ante 40P01."""
    normales = normalizar_cifras(cifras)
    fila = None
    if normales is not None:
        fila = await sesion.scalar(
            select(LlaveMesa).where(
                *_vigentes_de_la_mesa(mesa.id),
                LlaveMesa.cifras_hash == hash_cifras(mesa.id, normales),
                LlaveMesa.cifras_apagadas_en.is_(None),
                _con_lugar(),
            )
        )
    if fila is not None:
        return fila
    if normales is not None:
        vieja = await reciente_por_cifras(sesion, mesa, normales)
        if vieja is not None and vieja.cifras_apagadas_en is None:
            raise llave_vencida()
    for intento in (1, 2):
        try:
            # S5 de la ronda 1: sin esperar al disco al confirmar, el fallo con llaves en curso
            # tarda lo mismo que sin ninguna (si no, el `fsync` delataba una llave vigente).
            # Perder el último intento si la base cae justo después es aceptable.
            await sesion.execute(text("SET LOCAL synchronous_commit = off"))
            ids = (
                await sesion.scalars(
                    select(LlaveMesa.id)
                    .where(*_vigentes_de_la_mesa(mesa.id), LlaveMesa.cifras_apagadas_en.is_(None))
                    .order_by(LlaveMesa.id)
                    .with_for_update()
                )
            ).all()
            if ids:
                await sesion.execute(
                    update(LlaveMesa)
                    .where(LlaveMesa.id.in_(ids))
                    .values(
                        intentos=LlaveMesa.intentos + 1,
                        cifras_apagadas_en=case(
                            (
                                LlaveMesa.intentos + 1 >= INTENTOS_CIFRAS,
                                func.greatest(func.clock_timestamp(), LlaveMesa.creada_en),
                            ),
                            else_=None,
                        ),
                    )
                    .execution_options(synchronize_session=False)
                )
            await sesion.commit()
        except DBAPIError as error:
            await sesion.rollback()
            if intento == 1 and orden.es_interbloqueo(error):
                continue
            raise
        break
    raise codigo_incorrecto()


async def bloquear_vigente(sesion: AsyncSession, llave_id: UUID, via: Via) -> LlaveMesa | None:
    """`FOR UPDATE` de la llave **si sigue valiendo** para esta vía, decidido con la fila ya
    bloqueada (PostgreSQL reevalúa el `WHERE` sobre la versión que esperó): dos personas con el
    último lugar de la llave no entran las dos. Va **después** del candado de la sesión, como
    todo lo que toca una llave y después su sesión. `None` si ya no vale."""
    condiciones = [
        LlaveMesa.id == llave_id,
        LlaveMesa.sustituida_en.is_(None),
        LlaveMesa.vence_en > func.clock_timestamp(),
        _con_lugar(),
    ]
    if via == "cifras":
        condiciones.append(LlaveMesa.cifras_apagadas_en.is_(None))
    return await sesion.scalar(
        select(LlaveMesa)
        .where(*condiciones)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def dador_vigente(
    sesion: AsyncSession, llave: LlaveMesa, grupal: SesionGrupal | None
) -> bool:
    """¿Quien dio la llave sigue pudiendo darla? Se pregunta al **usar** la llave, después del
    candado de la sesión (nota de la maestra: una llave a nombre del personal vuelve a comprobar
    a quien actúa):

    - la persona sigue activa en el restaurante, su sello de revocación (`sesiones_desde`, que se
      adelanta al darla de baja, cambiarle el PIN o el rol) no es posterior a la llave, y el
      aparato desde el que la dio sigue autorizado (Spec 003): una credencial entregada por
      pertenencia compara la hora de su revocación, como el código de mesa de T-4.16;
    - el dueño sigue siendo propietario activo (`permisos.ROLES_DUENO`);
    - el comensal sigue pidiendo en la mesa de la sesión viva (no cerró su cuenta: S2) y la
      entrada no está cerrada (lectura 8)."""
    if llave.dada_por == "personal":
        if llave.personal_id is None:
            return False
        if llave.aparato_id is not None and not await aparatos.autorizacion_vigente(
            sesion, llave.aparato_id, llave.restaurante_id
        ):
            return False
        encontrada = await sesion.scalar(
            select(PersonalRestaurante.id).where(
                PersonalRestaurante.id == llave.personal_id,
                PersonalRestaurante.restaurante_id == llave.restaurante_id,
                PersonalRestaurante.activo.is_(True),
                PersonalRestaurante.sesiones_desde <= llave.creada_en,
            )
        )
        return encontrada is not None
    if llave.dada_por == "operador":
        encontrado = await sesion.scalar(
            select(OperadorRestaurante.id).where(
                OperadorRestaurante.usuario_id == llave.usuario_id,
                OperadorRestaurante.restaurante_id == llave.restaurante_id,
                OperadorRestaurante.activo.is_(True),
                OperadorRestaurante.rol.in_(ROLES_DUENO),
            )
        )
        return encontrado is not None
    if grupal is None or llave.sesion_id != grupal.id or grupal.entrada_cerrada:
        return False
    dador = await sesion.scalar(
        select(MiembroSesion.id).where(
            MiembroSesion.id == llave.miembro_id,
            MiembroSesion.sesion_id == grupal.id,
            MiembroSesion.estado.in_(orden.ESTADOS_MIEMBRO_PIDE),
            MiembroSesion.cuenta_cerrada_en.is_(None),
        )
    )
    return dador is not None


def consumir(llave: LlaveMesa, via: Via, sesion_id: UUID) -> None:
    """Descuenta un lugar por la vía con la que se entró y, si la llave se dio con la mesa
    libre, la ata a la sesión que se abrió (AC-42.6, AC-42.23). Con la fila bloqueada."""
    if via == "cifras":
        llave.entradas_cifras += 1
    else:
        llave.entradas_qr += 1
    if llave.sesion_id is None:
        llave.sesion_id = sesion_id
