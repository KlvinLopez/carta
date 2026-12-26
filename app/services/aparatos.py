"""Aparatos autorizados del personal (T-3.27, Spec 003, ADR-019). Sin FastAPI.

**Qué decide este módulo:**

- `comprobar`: si la cookie del aparato vale para operar **algún** restaurante (activo, de un
  restaurante activo, usado en los últimos `SIN_USO` y con su secreto). Lo llama toda ruta de
  `/op` antes que la cookie de la persona (`app.api.operacion.dependencias`). Renueva el último
  uso como mucho cada `RENOVAR_USO_TRAS` (ADR-019 punto 4: «sin escribir en la base en cada
  petición más de lo necesario»). Cualquier fallo es **el mismo** `rechazo()`: sin cookie, mal
  formada, inexistente, con otro secreto, dado de baja, vencido o de un restaurante inactivo
  (ADR-019 punto 1). Que sea **de este** restaurante lo comprueba quien conoce el restaurante
  de la petición (la cookie de la persona, el `slug`), con el mismo rechazo (AC-41.9).
- `pedir_codigo` / `consultar_codigo`: el aparato sin autorizar pide un código de un solo uso
  (AC-41.1) y pregunta cada 5 s si ya lo aprobaron; al aprobado se le entrega su credencial
  durante `MARGEN_ENTREGA` (AC-41.2), y al entregársela se le retira la que tenía en otro
  restaurante (AC-41.12).
- `descartar_pendientes`, `dar_de_baja_sin_recoger`: el dueño vence los códigos que esperan; un
  aparato aprobado que nadie recogió se da de baja solo.
- `aprobar`, `listar`, `renombrar`, `dar_de_baja`: lo del dueño (`propietario`, AC-41.10) en su
  panel.
- `pedir_pase`, `mirar_pase` y `canjear_pase`: «Usar este teléfono» (T-4.64, AC-41.15 a AC-41.17). El
  dueño pide en su panel un enlace que vale una vez y `VIGENCIA_PASE`; el teléfono lo mira sin gastar
  nada, pregunta, y sólo con el sí lo canjea por su autorización.
- `autorizacion_vigente`: la comprobación única de un aparato **después** de tomar un candado
  (nota 11 de la maestra): la usan `entrada.autor_activo` y `entrar con PIN`.

**Un aparato, un restaurante (AC-41.12).** Al estrenar autorización se retira la de **la cookie que trae**, que
la nueva sustituye en ese navegador, **también si su restaurante está de baja**: si no, al volver a abrirlo ese
aparato recibiría sus mesas (T-4.70). La fila del aparato se toma siempre al final, y dos, por id; ni la baja de
un restaurante ni volver a abrirlo tocan aparatos.

**Cifras:** `VIGENCIA_CODIGO` (10 min), `MAX_PENDIENTES` (10) y `MAX_APARATOS` (20) son supuestos
de la Spec 003 (AC-41.1, AC-41.8) que se revisan con el piloto; `SIN_USO` (3 días) es decisión
de Calvin del 13 de diciembre de 2026 (AC-41.11). `RENOVAR_USO_TRAS` (5 min, como
`seguridad.RENOVAR_PASE_TRAS`) y `MARGEN_ENTREGA` (10 min, como el margen de la cookie de la
solicitud de entrada que retiró T-4.26) son supuestos de esta tarea (04 §11).

**Límite exacto del vencimiento** (ronda de la maestra, C3): los 3 días cuentan desde el
último **sello** `ultimo_uso_en`, que sólo se mueve si tiene más de `RENOVAR_USO_TRAS` (puede ir
hasta 5 min por detrás del último uso real), y la comparación es estricta: con 3 días justos ya
no vale (`ultimo_uso_en > ahora − 3 días`).

**Topes y carreras:** pedir y aprobar toman el candado consultivo del restaurante
(`_ESPACIO_CANDADO`) antes de contar; aprobar toma además el código `FOR UPDATE`, así que dos
aprobaciones del mismo código a la vez dejan un solo aparato (la segunda ya no lo ve pendiente).
Pedir y canjear un pase toman el mismo candado; el uso es un solo `UPDATE` que se deshace entero si
algo de lo que se lee después dice que no.

**Hora:** toda la de la base (`clock_timestamp()`, la hora real y no la del inicio de la
transacción, como el sello de `personal`): vencimientos y último uso comparten
reloj entre réplicas.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import (
    CredencialAparato,
    CredencialPersonal,
    es_secreto,
    hash_codigo,
    hash_secreto,
    mostrar_codigo,
    normalizar_codigo,
    nuevo_codigo,
    nuevo_secreto,
    secreto_coincide,
)
from app.db.models import (
    AparatoPersonal,
    CodigoAparato,
    OperadorRestaurante,
    PaseAparato,
    PersonalRestaurante,
    RolOperador,
)
from app.db.models import Restaurante as RestauranteFila
from app.services.analitica import hash_ip

VIGENCIA_CODIGO = timedelta(minutes=10)  # [supuesto] Spec 003, AC-41.1
SIN_USO = timedelta(days=3)  # decisión de Calvin, AC-41.11
RENOVAR_USO_TRAS = timedelta(minutes=5)  # [supuesto] T-3.27
MARGEN_ENTREGA = timedelta(minutes=10)  # [supuesto] T-3.27
MAX_PENDIENTES = 10  # [supuesto] Spec 003, AC-41.8
# [supuesto de la maestra, ronda de T-3.27, B1] Una red de restaurante autoriza de a pocos
# aparatos: con 3 pendientes de la misma IP en el restaurante no se crea otro.
MAX_PENDIENTES_POR_IP = 3
MAX_APARATOS = 20  # [supuesto] Spec 003, AC-41.8
CONSULTA_CADA_S = 5  # ADR-018 punto 10, Spec 003 [ACLARAR-2]
PURGA_CODIGOS_TRAS = timedelta(days=1)  # 03 §7
VIGENCIA_PASE = timedelta(minutes=2)  # [supuesto] Spec 003, AC-41.16
PURGA_PASES_TRAS = timedelta(days=1)  # 03 §7
# Con el código el dueño escribe el nombre; aquí no se le pregunta nada más. Lo cambia en la lista.
NOMBRE_DEL_PASE = "Teléfono del dueño"
LARGO_MAXIMO_NOMBRE = 40
_ESPACIO_CANDADO = 0x0327
_INTENTOS_CODIGO = 5  # colisiones de un código pendiente del mismo restaurante


def rechazo() -> ErrorCarta:
    """**La** respuesta a un aparato que no está autorizado para el restaurante de la petición,
    sea cual sea el motivo (ADR-019 punto 1, AC-41.3, AC-41.9, AC-41.11)."""
    return ErrorCarta(
        "APARATO_NO_AUTORIZADO",
        "Este aparato no está autorizado. Pídele al dueño que lo autorice con un código.",
        403,
    )


def codigo_no_valido() -> ErrorCarta:
    """AC-41.7: vencido, usado o inexistente, sin decir cuál."""
    return ErrorCarta(
        "CODIGO_NO_VALIDO", "Ese código ya no sirve; pide uno nuevo en el aparato.", 409
    )


def pase_no_valido() -> ErrorCarta:
    """**La** respuesta a un enlace de «Usar este teléfono» que no sirve, al mirarlo y al canjearlo:
    vencido, usado, inventado, mal formado, de un restaurante apagado, de quien ya no es su dueño o
    abierto en la entrada de otro restaurante. No dice cuál (AC-41.16)."""
    return ErrorCarta(
        "ENLACE_NO_VALIDO",
        "Ese enlace ya no sirve. Vuelve a tu panel y toca otra vez «Usar este teléfono».",
        410,
    )


def _demasiados_aparatos() -> ErrorCarta:
    return ErrorCarta(
        "DEMASIADOS_APARATOS",
        f"Ya tienes {MAX_APARATOS} aparatos autorizados. Da de baja uno antes de autorizar otro.",
        409,
    )


def _no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", "No encontramos lo que buscas.", 404)


@dataclass(frozen=True)
class AparatoVigente:
    """Un aparato autorizado, comprobado en esta petición."""

    id: UUID
    restaurante_id: UUID
    restaurante_slug: str
    restaurante_nombre: str


def vigente() -> list[Any]:
    """Condiciones de un aparato que sigue autorizado (activo y usado hace menos de 3 días). La única
    definición: la usan también los avisos al personal (`telefonos_personal`)."""
    return [
        AparatoPersonal.activo.is_(True),
        AparatoPersonal.ultimo_uso_en > func.clock_timestamp() - SIN_USO,
    ]


async def _candado(sesion: AsyncSession, restaurante_id: UUID) -> None:
    clave = int.from_bytes(restaurante_id.bytes[:4], "big", signed=True)
    await sesion.execute(select(func.pg_advisory_xact_lock(_ESPACIO_CANDADO, clave)))


async def _tomar_restaurante(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """El candado de los aparatos y la fila del restaurante, para autorizar uno. El aparato nuevo toma esa
    fila por su llave foránea: esperaría a una baja que se está confirmando y entraría en un restaurante
    apagado. Se espera aquí, y lo que decide se lee en la siguiente sentencia."""
    await _candado(sesion, restaurante_id)
    await sesion.execute(
        select(RestauranteFila.id)
        .where(RestauranteFila.id == restaurante_id)
        .with_for_update(read=True, key_share=True)
    )


async def _lleno(sesion: AsyncSession, restaurante_id: UUID) -> bool:
    """¿Ya hay `MAX_APARATOS` vigentes? (AC-41.8). Se pregunta con el candado tomado."""
    vigentes = await sesion.scalar(
        select(func.count())
        .select_from(AparatoPersonal)
        .where(AparatoPersonal.restaurante_id == restaurante_id, *vigente())
    )
    return int(vigentes or 0) >= MAX_APARATOS


async def _retirar_de_otro(sesion: AsyncSession, *aparatos: UUID | None) -> None:
    """La autorización que el aparato tenía en otro restaurante deja de valer (AC-41.12). También la que tenía
    aquí mismo con otra fila, que sale con el mismo `motivo_baja`: nadie lo lee y no tiene uno propio."""
    for aparato_id in sorted({a for a in aparatos if a is not None}):
        await sesion.execute(
            update(AparatoPersonal)
            .where(AparatoPersonal.id == aparato_id, AparatoPersonal.activo.is_(True))
            .values(activo=False, baja_en=func.clock_timestamp(), motivo_baja="otro_restaurante")
            .execution_options(synchronize_session=False)
        )


async def _vencer_lo_que_esperaba(sesion: AsyncSession, espera: CredencialAparato | None) -> None:
    """El código que este mismo aparato esperaba (su cookie de espera) ya no hace falta: porque pidió otro o
    porque se autorizó con un enlace. Uno que el dueño ya aprobó no se toca, tampoco si lo aprueba mientras
    esto espera la fila. Quien además retire la autorización de otro restaurante llama a esto **antes**:
    `consultar_codigo` toma las filas en ese orden, y al revés dos pestañas del mismo teléfono se abrazan."""
    if espera is None:
        return
    guardado = await sesion.scalar(
        select(CodigoAparato.secreto_hash).where(CodigoAparato.id == espera.id)
    )
    if guardado is None or not secreto_coincide(espera.secreto, guardado):
        return
    await sesion.execute(
        update(CodigoAparato)
        .where(
            CodigoAparato.id == espera.id,
            CodigoAparato.aprobado_en.is_(None),
            CodigoAparato.vence_en > func.clock_timestamp(),
        )
        .values(vence_en=CodigoAparato.creado_en + timedelta(microseconds=1))
        .execution_options(synchronize_session=False)
    )


# ---------------------------------------------------------------------------
# Comprobación en cada petición de /op
# ---------------------------------------------------------------------------


async def _leer_autorizacion(
    sesion: AsyncSession, credencial: CredencialAparato | None, *, aunque_este_de_baja: bool = False
) -> tuple[AparatoVigente, bool] | None:
    """El aparato de la cookie si sigue autorizado, y si ya toca renovar su último uso. No escribe.

    `aunque_este_de_baja` (el restaurante) es para quien va a sustituir esa cookie, nunca para dejar pasar."""
    if credencial is None:
        return None
    fila = (
        await sesion.execute(
            select(
                AparatoPersonal.restaurante_id,
                AparatoPersonal.secreto_hash,
                AparatoPersonal.ultimo_uso_en < func.clock_timestamp() - RENOVAR_USO_TRAS,
                RestauranteFila.slug,
                RestauranteFila.nombre,
            )
            .join(RestauranteFila, RestauranteFila.id == AparatoPersonal.restaurante_id)
            .where(
                AparatoPersonal.id == credencial.id,
                *([] if aunque_este_de_baja else [RestauranteFila.activo.is_(True)]),
                *vigente(),
            )
        )
    ).first()
    # Sin fila también se compara (contra un hash que nada iguala): el tiempo no dice si el id
    # existe.
    guardado = fila[1] if fila is not None else "0" * 64
    if not secreto_coincide(credencial.secreto, guardado) or fila is None:
        return None
    restaurante_id, _, renovar, slug, nombre = fila
    return AparatoVigente(credencial.id, restaurante_id, slug, nombre), bool(renovar)


async def _el_que_sustituye(
    sesion: AsyncSession, credencial: CredencialAparato | None
) -> AparatoVigente | None:
    """El aparato autorizado que era este navegador, el que perderá al recibir otra cookie."""
    leida = await _leer_autorizacion(sesion, credencial, aunque_este_de_baja=True)
    return leida[0] if leida is not None else None


async def comprobar(
    sesion: AsyncSession, credencial: CredencialAparato | None, *, red: str | None = None
) -> AparatoVigente:
    """El aparato de la cookie si sigue autorizado; si no, `rechazo()`. Confirma la renovación
    del último uso (sólo si tocaba) antes de devolver. Con la renovación guarda también la huella
    de la red de la petición (`red`, el cubo de una IP confiable), con la sal del día y nunca la
    dirección: la usa el conteo de entradas desde la red del local (T-4.22, AC-42.25)."""
    leida = await _leer_autorizacion(sesion, credencial)
    if leida is None:
        raise rechazo()
    vigente, renovar = leida
    if renovar:
        await sesion.execute(
            update(AparatoPersonal)
            .where(
                AparatoPersonal.id == vigente.id,
                AparatoPersonal.ultimo_uso_en < func.clock_timestamp() - RENOVAR_USO_TRAS,
            )
            .values(
                ultimo_uso_en=func.clock_timestamp(),
                **({"red_hash": hash_ip(red, dia=datetime.now(UTC).date())} if red else {}),
            )
            .execution_options(synchronize_session=False)
        )
        await sesion.commit()
    return vigente


async def autorizacion_vigente(
    sesion: AsyncSession, aparato_id: UUID, restaurante_id: UUID
) -> bool:
    """¿El aparato sigue autorizado para este restaurante? Para volver a preguntarlo **después**
    de un candado (nota 11 de la maestra): una baja que confirmó mientras la petición esperaba
    no deja nada hecho."""
    encontrado = await sesion.scalar(
        select(AparatoPersonal.id).where(
            AparatoPersonal.id == aparato_id,
            AparatoPersonal.restaurante_id == restaurante_id,
            *vigente(),
        )
    )
    return encontrado is not None


async def anotar_entrada(
    sesion: AsyncSession,
    aparato_id: UUID,
    restaurante_id: UUID,
    personal_id: UUID,
    emitida_en: datetime,
) -> bool:
    """Quién entró por última vez desde el aparato (AC-41.6), en la transacción de `entrar`.
    `False` si el aparato ya no está autorizado: `entrar` no emite la cookie.

    Con la misma sentencia queda abierta su sesión, con `emitida_en`, **la hora que lleva su cookie**
    (T-4.70): si el aparato tiene avisos, desde aquí le suenan a esta persona (AC-45.32)."""
    anotado = await sesion.scalar(
        update(AparatoPersonal)
        .where(
            AparatoPersonal.id == aparato_id,
            AparatoPersonal.restaurante_id == restaurante_id,
            *vigente(),
        )
        .values(
            ultima_persona_id=personal_id,
            ultimo_uso_en=func.clock_timestamp(),
            sesion_emitida_en=emitida_en,
        )
        .returning(AparatoPersonal.id)
        .execution_options(synchronize_session=False)
    )
    return anotado is not None


async def anotar_salida(
    sesion: AsyncSession, aparato_id: UUID, credencial: CredencialPersonal | None
) -> None:
    """«Salir»: el aparato se queda sin sesión abierta y deja de recibir avisos (T-4.70, AC-45.32).
    Confirma.

    Sólo cierra la de quien sale: un «Salir» que llega tarde no calla a otra persona que ya entró. Basta con que
    sea ella, aunque su cookie sea de una entrada anterior: si la respuesta de la última se perdió, nadie tiene
    la suya. Es la sesión del aparato con el que se emitió la cookie, no la del que pide. Sin cookie, o con una
    que no se puede leer, en ese navegador nadie tiene una sesión que valga: se cierra la que haya."""
    if credencial is None:
        cierra: list[Any] = [AparatoPersonal.id == aparato_id]
    else:
        cierra = [
            AparatoPersonal.id == credencial.aparato_id,
            AparatoPersonal.restaurante_id == credencial.restaurante_id,
            AparatoPersonal.ultima_persona_id == credencial.personal_id,
        ]
    await sesion.execute(
        update(AparatoPersonal)
        .where(*cierra)
        .values(sesion_emitida_en=None)
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()


async def vigentes_del_restaurante(sesion: AsyncSession, restaurante_id: UUID) -> frozenset[UUID]:
    """Los aparatos autorizados del restaurante: la línea del personal revalida el suyo con
    cada aviso o latido (AC-41.5)."""
    vigentes, _ = await vigentes_y_primer_vencimiento(sesion, restaurante_id)
    return vigentes


async def vigentes_y_primer_vencimiento(
    sesion: AsyncSession, restaurante_id: UUID
) -> tuple[frozenset[UUID], datetime | None]:
    """Los aparatos autorizados y cuándo vence el primero por no usarse (AC-41.11): ese
    vencimiento no avisa (es el reloj), así que la memoria del piso no guarda la foto más allá
    (T-4.4). Una sola consulta."""
    filas = (
        await sesion.execute(
            select(AparatoPersonal.id, AparatoPersonal.ultimo_uso_en).where(
                AparatoPersonal.restaurante_id == restaurante_id, *vigente()
            )
        )
    ).all()
    primero = min((uso for _, uso in filas), default=None)
    return frozenset(i for i, _ in filas), None if primero is None else primero + SIN_USO


# ---------------------------------------------------------------------------
# El aparato pide su código y pregunta (AC-41.1, AC-41.2, AC-41.7, AC-41.8)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CodigoNuevo:
    codigo: str  # como se muestra: `ABCD-EFGH`
    vence_en: datetime
    credencial: CredencialAparato  # para la cookie de espera


async def pedir_codigo(
    sesion: AsyncSession,
    restaurante: RestauranteFila,
    actual: CredencialAparato | None,
    anterior: CredencialAparato | None,
    ip: str | None = None,
) -> CodigoNuevo:
    """Un código nuevo para que el dueño de `restaurante` autorice este aparato.

    - 409 `APARATO_YA_AUTORIZADO` si la cookie del aparato ya vale para este restaurante.
    - El código que el aparato esperaba antes (`anterior`, su cookie de espera) vence: recargar
      la pantalla no acumula pendientes.
    - 409 `DEMASIADOS_CODIGOS` con `MAX_PENDIENTES_POR_IP` vigentes de la misma IP
      (`analitica.hash_ip` de `ip`, la de `ip_de_peticion`; el cubo `DIRECTO` es una IP más) o
      con `MAX_PENDIENTES` en el restaurante (AC-41.8), sin crear nada. El de la IP va primero:
      quien no conoce más que el `slug` ya no llena el restaurante desde una sola red (ronda de
      la maestra, B1); con muchas IP lo desatasca el dueño con `descartar_pendientes`.
    - `actual`: si la cookie del aparato vale para **otro** restaurante, el código lo recuerda
      para retirarle esa autorización al **entregarle** la nueva (AC-41.12)."""
    rid = restaurante.id
    previo: AparatoVigente | None = None
    if actual is not None:
        try:
            previo = await comprobar(sesion, actual)
        except ErrorCarta:
            previo = None
    if previo is not None and previo.restaurante_id == rid:
        raise ErrorCarta(
            "APARATO_YA_AUTORIZADO", "Este aparato ya está autorizado en este restaurante.", 409
        )
    await _candado(sesion, rid)
    await _vencer_lo_que_esperaba(sesion, anterior)
    ahora = await sesion.scalar(select(func.clock_timestamp()))
    assert ahora is not None
    ip_hash = hash_ip(ip, dia=ahora.astimezone(UTC).date())
    vigentes = (
        await sesion.scalars(
            select(CodigoAparato.ip_hash).where(
                CodigoAparato.restaurante_id == rid,
                CodigoAparato.aprobado_en.is_(None),
                CodigoAparato.vence_en > func.clock_timestamp(),
            )
        )
    ).all()
    pendientes = len(vigentes)
    de_la_ip = sum(1 for h in vigentes if ip_hash is not None and h == ip_hash)
    if de_la_ip >= MAX_PENDIENTES_POR_IP:
        pendientes = MAX_PENDIENTES  # el mismo 409, sin decir cuál tope fue
    if (pendientes or 0) >= MAX_PENDIENTES:
        await sesion.rollback()
        raise ErrorCarta(
            "DEMASIADOS_CODIGOS",
            "Hay demasiados aparatos esperando autorización. Habla con el dueño del restaurante.",
            409,
        )
    for _ in range(_INTENTOS_CODIGO):
        codigo = nuevo_codigo()
        codigo_hash = hash_codigo(rid, codigo)
        repetido = await sesion.scalar(
            select(CodigoAparato.id).where(
                CodigoAparato.restaurante_id == rid,
                CodigoAparato.codigo_hash == codigo_hash,
                CodigoAparato.aprobado_en.is_(None),
                CodigoAparato.vence_en > func.clock_timestamp(),
            )
        )
        if repetido is None:
            break
    else:  # pragma: no cover - 5 colisiones seguidas entre 10 pendientes de 2^40
        raise RuntimeError("no se pudo generar un código único")
    secreto = nuevo_secreto()
    ahora = await sesion.scalar(select(func.clock_timestamp()))
    assert ahora is not None
    fila = CodigoAparato(
        restaurante_id=rid,
        codigo_hash=codigo_hash,
        secreto_hash=hash_secreto(secreto),
        ip_hash=ip_hash,
        creado_en=ahora,
        vence_en=ahora + VIGENCIA_CODIGO,
        aparato_anterior_id=previo.id if previo is not None else None,
    )
    sesion.add(fila)
    await sesion.flush()
    await sesion.commit()
    return CodigoNuevo(mostrar_codigo(codigo), fila.vence_en, CredencialAparato(fila.id, secreto))


@dataclass(frozen=True)
class EstadoCodigo:
    estado: Literal["pendiente", "autorizado"]
    vence_en: datetime | None = None
    credencial: CredencialAparato | None = None  # sólo al autorizarse: la del aparato
    restaurante_nombre: str | None = None
    restaurante_slug: str | None = None


async def consultar_codigo(
    sesion: AsyncSession,
    credencial: CredencialAparato | None,
    actual: CredencialAparato | None = None,
) -> EstadoCodigo:
    """Lo que el aparato pregunta cada 5 s (AC-41.2). Pendiente y vigente: `pendiente`.
    Aprobado, dentro de `MARGEN_ENTREGA` y con su aparato todavía autorizado: `autorizado` con
    la credencial del aparato. Se puede **repetir** dentro del margen (una respuesta perdida no
    deja el aparato sin credencial; el secreto es el de la cookie de espera, así que repetirla
    no expone nada nuevo, ronda de la maestra, B2). La entrega retira la autorización que el
    aparato tenía en otro restaurante (AC-41.12), en la misma transacción: si nunca la
    recoge, sigue valiendo allá. Son la que tenía al pedir el código y la de `actual`, la cookie que trae
    ahora, que pudo conseguir mientras esperaba, y ésa **también si es de este restaurante** (un enlace): sin
    su cookie nadie podría callarla con «Salir». Cualquier otro caso (sin cookie, vencido, fuera del margen,
    aparato dado de baja, restaurante apagado): 410 `CODIGO_VENCIDO`, y el aparato pide uno nuevo
    (AC-41.7). Con el restaurante apagado conserva además la autorización que tenía en otro (T-4.47)."""
    vencido = ErrorCarta("CODIGO_VENCIDO", "El código venció; pide uno nuevo.", 410)
    if credencial is None:
        raise vencido
    fila = await sesion.scalar(
        select(CodigoAparato)
        .where(CodigoAparato.id == credencial.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    guardado = fila.secreto_hash if fila is not None else "0" * 64
    if not secreto_coincide(credencial.secreto, guardado) or fila is None:
        raise vencido
    ahora = await sesion.scalar(select(func.clock_timestamp()))
    assert ahora is not None
    restaurante = await sesion.get(RestauranteFila, fila.restaurante_id, populate_existing=True)
    if restaurante is None or not restaurante.activo:
        raise vencido
    if fila.aprobado_en is None:
        if fila.vence_en <= ahora:
            raise vencido
        return EstadoCodigo("pendiente", vence_en=fila.vence_en)
    if (
        fila.aparato_id is None
        or fila.aprobado_en + MARGEN_ENTREGA <= ahora
        or not await autorizacion_vigente(sesion, fila.aparato_id, fila.restaurante_id)
    ):
        raise vencido
    de_ahora = await _el_que_sustituye(sesion, actual)
    sustituidos: set[UUID | None] = set()
    if de_ahora is not None and de_ahora.id != fila.aparato_id:
        sustituidos.add(de_ahora.id)
    if fila.entregado_en is None:
        fila.entregado_en = ahora
        sustituidos.add(fila.aparato_anterior_id)
    await _retirar_de_otro(sesion, *sustituidos)
    estado = EstadoCodigo(
        "autorizado",
        credencial=CredencialAparato(fila.aparato_id, credencial.secreto),
        restaurante_nombre=restaurante.nombre,
        restaurante_slug=restaurante.slug,
    )
    await sesion.commit()
    return estado


# ---------------------------------------------------------------------------
# El dueño (AC-41.2, AC-41.6, AC-41.10, AC-41.12)
# ---------------------------------------------------------------------------


async def restaurante_del_propietario(
    sesion: AsyncSession, usuario_id: UUID, restaurante_id: UUID
) -> RestauranteFila | None:
    """El restaurante si está abierto y el usuario es su `propietario` activo; si no, `None` (la ruta
    da el 404 de siempre, AC-41.10). Dado de baja, nadie toca sus aparatos (T-4.47): al volver a abrir
    siguen como estaban. Se vuelve a leer la fila aunque la sesión ya la tuviera: tras un candado, su
    `slug` pudo cambiar."""
    resultado: RestauranteFila | None = await sesion.scalar(
        select(RestauranteFila)
        .join(OperadorRestaurante, OperadorRestaurante.restaurante_id == RestauranteFila.id)
        .where(
            RestauranteFila.id == restaurante_id,
            RestauranteFila.activo.is_(True),
            OperadorRestaurante.usuario_id == usuario_id,
            OperadorRestaurante.activo.is_(True),
            OperadorRestaurante.rol == RolOperador.propietario,
        )
        .execution_options(populate_existing=True)
    )
    return resultado


async def _sigue_siendo_propietario(
    sesion: AsyncSession, usuario_id: UUID, restaurante_id: UUID
) -> bool:
    return await restaurante_del_propietario(sesion, usuario_id, restaurante_id) is not None


@dataclass(frozen=True)
class AparatoVista:
    id: UUID
    nombre: str
    autorizado_en: datetime
    ultimo_uso_en: datetime
    vence_en: datetime
    ultima_persona: tuple[UUID, str] | None


async def _vistas(
    sesion: AsyncSession, restaurante_id: UUID, aparato_id: UUID | None = None
) -> list[AparatoVista]:
    consulta = (
        select(AparatoPersonal, PersonalRestaurante.nombre)
        .outerjoin(PersonalRestaurante, PersonalRestaurante.id == AparatoPersonal.ultima_persona_id)
        .where(AparatoPersonal.restaurante_id == restaurante_id, *vigente())
        .order_by(func.lower(AparatoPersonal.nombre), AparatoPersonal.id)
        .execution_options(populate_existing=True)
    )
    if aparato_id is not None:
        consulta = consulta.where(AparatoPersonal.id == aparato_id)
    return [
        AparatoVista(
            id=a.id,
            nombre=a.nombre,
            autorizado_en=a.autorizado_en,
            ultimo_uso_en=a.ultimo_uso_en,
            vence_en=a.ultimo_uso_en + SIN_USO,
            ultima_persona=(a.ultima_persona_id, nombre)
            if a.ultima_persona_id is not None and nombre is not None
            else None,
        )
        for a, nombre in (await sesion.execute(consulta)).all()
    ]


async def listar(sesion: AsyncSession, restaurante_id: UUID) -> Sequence[AparatoVista]:
    """Los aparatos autorizados y vigentes, por nombre (AC-41.6); los vencidos ya no salen
    (AC-41.11) y los dados de baja tampoco (su registro se conserva)."""
    return await _vistas(sesion, restaurante_id)


async def _una_vista(sesion: AsyncSession, restaurante_id: UUID, aparato_id: UUID) -> AparatoVista:
    vistas = await _vistas(sesion, restaurante_id, aparato_id)
    if not vistas:
        raise _no_encontrado()
    return vistas[0]


async def aprobar(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, codigo: str, nombre: str
) -> AparatoVista:
    """El dueño aprueba el código que muestra el aparato y le pone nombre (AC-41.2).

    409 `CODIGO_NO_VALIDO` si el código no es de este restaurante, venció o ya se usó (AC-41.7,
    el mismo mensaje); 409 `DEMASIADOS_APARATOS` con `MAX_APARATOS` vigentes (AC-41.8). La
    autorización que el aparato tuviera en otro restaurante se retira al **entregarle** la nueva
    (`consultar_codigo`, AC-41.12), no aquí: si nunca la recoge, no queda fuera de los dos
    (ronda de la maestra, B2). Un restaurante apagado no aprueba, tampoco si se apagó mientras esto
    esperaba (404, C1 y T-4.47). Bajo el candado del restaurante y con el código `FOR UPDATE`: dos
    aprobaciones a la vez dejan un solo aparato. La respuesta se arma antes de confirmar: si esa
    lectura falla, el código sigue sin aprobar (T-4.94)."""
    normal = normalizar_codigo(codigo)
    if normal is None:
        raise codigo_no_valido()
    await _tomar_restaurante(sesion, restaurante_id)
    if not await _sigue_siendo_propietario(sesion, usuario_id, restaurante_id):
        raise _no_encontrado()
    fila = await sesion.scalar(
        select(CodigoAparato)
        .where(
            CodigoAparato.restaurante_id == restaurante_id,
            CodigoAparato.codigo_hash == hash_codigo(restaurante_id, normal),
            CodigoAparato.aprobado_en.is_(None),
            CodigoAparato.vence_en > func.clock_timestamp(),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if fila is None:
        await sesion.rollback()
        raise codigo_no_valido()
    if await _lleno(sesion, restaurante_id):
        await sesion.rollback()
        raise _demasiados_aparatos()
    aparato = AparatoPersonal(
        restaurante_id=restaurante_id, nombre=nombre, secreto_hash=fila.secreto_hash
    )
    sesion.add(aparato)
    await sesion.flush()
    fila.aprobado_en = await sesion.scalar(select(func.clock_timestamp()))
    fila.aparato_id = aparato.id
    vista = await _una_vista(sesion, restaurante_id, aparato.id)
    await sesion.commit()
    return vista


async def renombrar(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, aparato_id: UUID, nombre: str
) -> AparatoVista:
    """AC-41.6. 404 si no es de este restaurante, ya no está autorizado o venció. La respuesta
    se arma en la misma transacción, con la fila bloqueada por el `UPDATE`: una baja a la vez
    espera y no deja un 404 con el cambio aplicado (ronda de la maestra, C2)."""
    hecho = await sesion.scalar(
        update(AparatoPersonal)
        .where(
            AparatoPersonal.id == aparato_id,
            AparatoPersonal.restaurante_id == restaurante_id,
            *vigente(),
        )
        .values(nombre=nombre)
        .returning(AparatoPersonal.id)
        .execution_options(synchronize_session=False)
    )
    if hecho is None or not await _sigue_siendo_propietario(sesion, usuario_id, restaurante_id):
        await sesion.rollback()
        raise _no_encontrado()
    vista = await _una_vista(sesion, restaurante_id, aparato_id)
    await sesion.commit()
    return vista


async def pendientes_del_restaurante(sesion: AsyncSession, restaurante_id: UUID) -> int:
    """Cuántos códigos esperan aprobación (el panel ofrece descartarlos, ronda B1)."""
    cuantos = await sesion.scalar(
        select(func.count())
        .select_from(CodigoAparato)
        .where(
            CodigoAparato.restaurante_id == restaurante_id,
            CodigoAparato.aprobado_en.is_(None),
            CodigoAparato.vence_en > func.clock_timestamp(),
        )
    )
    return int(cuantos or 0)


async def descartar_pendientes(sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID) -> int:
    """El dueño vence todos los códigos pendientes de su restaurante (ronda de la maestra, B1:
    quien llenó los pendientes desde muchas IP ya no bloquea las autorizaciones). Bajo el
    candado del restaurante, con el mismo `vence_en = creado_en + 1 µs`; el aparato que
    esperaba recibe 410 en su siguiente pregunta. 404 si ya no es el propietario."""
    await _candado(sesion, restaurante_id)
    if not await _sigue_siendo_propietario(sesion, usuario_id, restaurante_id):
        await sesion.rollback()
        raise _no_encontrado()
    resultado = await sesion.execute(
        update(CodigoAparato)
        .where(
            CodigoAparato.restaurante_id == restaurante_id,
            CodigoAparato.aprobado_en.is_(None),
            CodigoAparato.vence_en > func.clock_timestamp(),
        )
        .values(vence_en=CodigoAparato.creado_en + timedelta(microseconds=1))
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()
    return int(resultado.rowcount or 0)  # type: ignore[attr-defined]


async def dar_de_baja(
    sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID, aparato_id: UUID
) -> None:
    """Baja definitiva (AC-41.5, regla dura 9): `activo = false` con la hora y el motivo. Su
    línea se corta con el aviso (`tr_aviso_aparato_personal`) y la persona sale en su
    siguiente petición. 404 si no es de este restaurante o ya no estaba autorizado."""
    hecho = await sesion.scalar(
        update(AparatoPersonal)
        .where(
            AparatoPersonal.id == aparato_id,
            AparatoPersonal.restaurante_id == restaurante_id,
            *vigente(),
        )
        .values(activo=False, baja_en=func.clock_timestamp(), motivo_baja="dueno")
        .returning(AparatoPersonal.id)
        .execution_options(synchronize_session=False)
    )
    if hecho is None or not await _sigue_siendo_propietario(sesion, usuario_id, restaurante_id):
        await sesion.rollback()
        raise _no_encontrado()
    await sesion.commit()


# ---------------------------------------------------------------------------
# «Usar este teléfono» (T-4.64, AC-41.15 a AC-41.17)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PaseNuevo:
    slug: str
    vence_en: datetime
    secreto: str = field(repr=False)  # sólo para el enlace de esta respuesta


async def pedir_pase(sesion: AsyncSession, restaurante_id: UUID, usuario_id: UUID) -> PaseNuevo:
    """El permiso que el dueño pide para el teléfono que tiene en la mano: vale una vez y
    `VIGENCIA_PASE`. **Pedir otro vence el anterior** de la misma persona en ese restaurante: nunca hay dos
    enlaces suyos vivos. 404 si ya no es su `propietario` o el restaurante se apagó mientras esperaba."""
    await _tomar_restaurante(sesion, restaurante_id)
    restaurante = await restaurante_del_propietario(sesion, usuario_id, restaurante_id)
    if restaurante is None:
        await sesion.rollback()
        raise _no_encontrado()
    slug = restaurante.slug
    await sesion.execute(
        update(PaseAparato)
        .where(
            PaseAparato.restaurante_id == restaurante_id,
            PaseAparato.usuario_id == usuario_id,
            PaseAparato.usado_en.is_(None),
            PaseAparato.vence_en > func.clock_timestamp(),
        )
        .values(vence_en=PaseAparato.creado_en + timedelta(microseconds=1))
        .execution_options(synchronize_session=False)
    )
    ahora = await sesion.scalar(select(func.clock_timestamp()))
    assert ahora is not None
    secreto = nuevo_secreto()
    vence_en = ahora + VIGENCIA_PASE
    sesion.add(
        PaseAparato(
            restaurante_id=restaurante_id,
            usuario_id=usuario_id,
            secreto_hash=hash_secreto(secreto),
            creado_en=ahora,
            vence_en=vence_en,
        )
    )
    await sesion.commit()
    return PaseNuevo(slug, vence_en, secreto)


def _sin_usar(secreto: str) -> list[Any]:
    """La fila de ese secreto si todavía vale. Lo que además decide (que quien lo pidió siga siendo el
    dueño de un restaurante abierto) se lee aparte."""
    return [
        PaseAparato.secreto_hash == hash_secreto(secreto),
        PaseAparato.usado_en.is_(None),
        PaseAparato.vence_en > func.clock_timestamp(),
    ]


async def restaurante_del_pase(sesion: AsyncSession, secreto: str) -> UUID | None:
    """De qué restaurante es ese secreto, valga todavía o no. Sólo para saber qué candado tomar y para
    las etiquetas de la petición: no autoriza nada."""
    if not es_secreto(secreto):
        return None
    encontrado: UUID | None = await sesion.scalar(
        select(PaseAparato.restaurante_id).where(PaseAparato.secreto_hash == hash_secreto(secreto))
    )
    return encontrado


@dataclass(frozen=True)
class PaseMirado:
    restaurante_nombre: str
    restaurante_slug: str
    ya_autorizado: bool
    # El nombre del otro restaurante, también si está de baja (AC-41.17).
    dejara_de_servir_en: str | None


async def mirar_pase(
    sesion: AsyncSession, secreto: str, slug: str, actual: CredencialAparato | None
) -> PaseMirado:
    """Lo que el teléfono necesita para preguntar. **No escribe nada**, ni el último uso del aparato: abrir
    un enlace no cambia nada, lo abra una persona o un programa. `slug` es el de la barra: si no es el del
    pase, no sirve, y así nadie ve el nombre de un restaurante y canjea otro."""
    if not es_secreto(secreto):
        raise pase_no_valido()
    fila = (
        await sesion.execute(
            select(PaseAparato.usuario_id, PaseAparato.restaurante_id).where(*_sin_usar(secreto))
        )
    ).first()
    if fila is None:
        raise pase_no_valido()
    restaurante = await restaurante_del_propietario(sesion, fila.usuario_id, fila.restaurante_id)
    if restaurante is None or restaurante.slug != slug:
        raise pase_no_valido()
    previo = await _el_que_sustituye(sesion, actual)
    aqui = previo is not None and previo.restaurante_id == restaurante.id
    return PaseMirado(
        restaurante_nombre=restaurante.nombre,
        restaurante_slug=restaurante.slug,
        ya_autorizado=aqui,
        dejara_de_servir_en=previo.restaurante_nombre if previo is not None and not aqui else None,
    )


@dataclass(frozen=True)
class PaseCanjeado:
    restaurante_nombre: str
    restaurante_slug: str
    credencial: CredencialAparato | None  # `None`: ya estaba autorizado aquí y conserva la suya


async def canjear_pase(
    sesion: AsyncSession,
    secreto: str,
    slug: str,
    actual: CredencialAparato | None,
    espera: CredencialAparato | None = None,
) -> PaseCanjeado:
    """El teléfono dijo que sí: el pase se gasta y nace su autorización, con un secreto nuevo.

    Con el candado del restaurante, el uso es un solo `UPDATE` (dos teléfonos a la vez: gana uno) y lo
    demás se lee después: que quien lo pidió siga siendo su `propietario`, que el restaurante siga abierto,
    el `slug` y el tope. Si algo dice que no, **se deshace también el uso**. Con 20 autorizados el error es
    otro, `DEMASIADOS_APARATOS`, porque el dueño puede hacer algo; sólo lo ve quien trae un pase bueno, que
    sigue valiendo lo que le quede.

    Si el teléfono estaba autorizado en otro restaurante, allí deja de estarlo aquí mismo (AC-41.17): se
    lo acaba de decir la pregunta. El código que esperaba (`espera`, su cookie) vence: ya no lo necesita, y
    aprobarlo después crearía un segundo aparato que nadie recoge. La entrega **no se repite**: si la respuesta se pierde, el dueño pide
    otro y el aparato sin recoger ocupa un lugar hasta que vence por no usarse o se da de baja."""
    restaurante_id = await restaurante_del_pase(sesion, secreto)
    if restaurante_id is None:
        raise pase_no_valido()
    await _tomar_restaurante(sesion, restaurante_id)
    usuario_id = await sesion.scalar(
        update(PaseAparato)
        .where(*_sin_usar(secreto))
        .values(usado_en=func.clock_timestamp())
        .returning(PaseAparato.usuario_id)
        .execution_options(synchronize_session=False)
    )
    restaurante = (
        await restaurante_del_propietario(sesion, usuario_id, restaurante_id)
        if usuario_id is not None
        else None
    )
    if restaurante is None or restaurante.slug != slug:
        await sesion.rollback()
        raise pase_no_valido()
    nombre = restaurante.nombre
    previo = await _el_que_sustituye(sesion, actual)
    if previo is not None and previo.restaurante_id == restaurante_id:
        await sesion.rollback()  # sin gastar el pase ni crear un segundo aparato
        return PaseCanjeado(nombre, slug, None)
    if await _lleno(sesion, restaurante_id):
        await sesion.rollback()
        raise _demasiados_aparatos()
    nuevo = nuevo_secreto()
    aparato = AparatoPersonal(
        restaurante_id=restaurante_id, nombre=NOMBRE_DEL_PASE, secreto_hash=hash_secreto(nuevo)
    )
    sesion.add(aparato)
    await sesion.flush()
    credencial = CredencialAparato(aparato.id, nuevo)
    await _vencer_lo_que_esperaba(sesion, espera)
    if previo is not None:
        await _retirar_de_otro(sesion, previo.id)
    await sesion.commit()
    return PaseCanjeado(nombre, slug, credencial)


async def purgar_pases(sesion: AsyncSession, *, lote: int = 500) -> int:
    """Borra hasta `lote` pases que vencieron hace más de `PURGA_PASES_TRAS`, usados o no (03 §7): lo que
    queda es el aparato. La llama `sesion.TrabajoPeriodico` en su ciclo, en lotes. Confirma."""
    viejos = (
        select(PaseAparato.id)
        .where(PaseAparato.vence_en < func.clock_timestamp() - PURGA_PASES_TRAS)
        .limit(lote)
        .scalar_subquery()
    )
    resultado = await sesion.execute(delete(PaseAparato).where(PaseAparato.id.in_(viejos)))
    await sesion.commit()
    return int(resultado.rowcount or 0)  # type: ignore[attr-defined]


async def dar_de_baja_sin_recoger(sesion: AsyncSession) -> int:
    """Un aparato aprobado cuya credencial nadie recogió en `MARGEN_ENTREGA` se da de baja solo
    (`sin_recoger`): deja de salir en el panel y de contar contra los 20 (ronda de la maestra,
    B2). La llama `sesion.TrabajoPeriodico` antes de purgar los códigos. Confirma.

    Toma las filas de `codigo_aparato` con `FOR UPDATE SKIP LOCKED` en una CTE `MATERIALIZED`
    (el patrón de `sesion.cerrar_huerfanas`) y da de baja sólo los aparatos de las filas que
    tomó (segunda ronda, R2): una entrega en curso (`consultar_codigo` tiene la fila) se salta
    y al siguiente ciclo ya tiene `entregado_en`; una que acaba de confirmar se reevalúa sobre
    la fila nueva; y si gana la baja, la entrega espera su candado y responde 410."""
    tomados = (
        select(CodigoAparato.aparato_id)
        .where(
            CodigoAparato.aparato_id.is_not(None),
            CodigoAparato.entregado_en.is_(None),
            CodigoAparato.aprobado_en < func.clock_timestamp() - MARGEN_ENTREGA,
        )
        .with_for_update(skip_locked=True)
        .cte("tomados")
        .prefix_with("MATERIALIZED")
    )
    resultado = await sesion.execute(
        update(AparatoPersonal)
        .where(
            AparatoPersonal.id.in_(select(tomados.c.aparato_id)),
            AparatoPersonal.activo.is_(True),
        )
        .values(activo=False, baja_en=func.clock_timestamp(), motivo_baja="sin_recoger")
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()
    return int(resultado.rowcount or 0)  # type: ignore[attr-defined]


async def purgar_codigos(sesion: AsyncSession, *, lote: int = 500) -> int:
    """Borra hasta `lote` códigos que vencieron hace más de `PURGA_CODIGOS_TRAS` (03 §7): no
    son historial, sólo una espera (los aparatos no se borran nunca, regla dura 9). La llama
    `sesion.TrabajoPeriodico` en su ciclo, en lotes. Confirma."""
    viejos = (
        select(CodigoAparato.id)
        .where(CodigoAparato.vence_en < func.clock_timestamp() - PURGA_CODIGOS_TRAS)
        .limit(lote)
        .scalar_subquery()
    )
    resultado = await sesion.execute(delete(CodigoAparato).where(CodigoAparato.id.in_(viejos)))
    await sesion.commit()
    return int(resultado.rowcount or 0)  # type: ignore[attr-defined]
