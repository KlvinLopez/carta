"""Llamada al mesero del comensal (T-3.3, US-12, AC-12.3): una cada 3 minutos por sesión.

Sin FastAPI (regla dura 2). El límite se cuenta en `llamada_mesero` y no en la memoria del
worker: vale con N workers y tras un reinicio. Protocolo de candados de `app.services.orden`
(la sesión antes que cualquier otra fila): la sesión se toma `FOR NO KEY UPDATE`, que choca
consigo misma, así que dos miembros que llaman a la vez se serializan y la segunda ve la fila de
la primera. Sólo se bloquea la sesión; no hay una segunda fila que ordenar.

A diferencia de pedir, llamar vale «en cualquier momento» (AC-12.3): también con la cuenta de la
mesa o la del propio miembro cerradas (quien quiere pagar es quien más llama). Se niega a
quien el personal quitó de la mesa (403 `FUERA_DE_LA_MESA`) y a una sesión cerrada (410).

`Idempotency-Key` (04_API_Spec §1.3, ámbito `llamar_mesero:<miembro>`, `app.core.idempotencia`):
una repetición con la misma clave devuelve la respuesta guardada **antes** de mirar el
enfriamiento, así que reintentar tras perder la respuesta no da un 429 contra uno mismo. Sólo se
guarda la petición que creó la llamada.

El aviso al restaurante lo emite el disparador de `llamada_mesero` (T-3.0); no se llama a
`pg_notify` a mano. Como toda escritura sobre la sesión, invalida su foto después del `commit()`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotencia
from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import LlamadaMesero, Mesa, MiembroSesion, Restaurante, SesionGrupal
from app.services import orden as servicio_orden
from app.services import sesion as servicio_sesion

OPERACION = "llamar_mesero"
# AC-12.3 (enmienda A7 del 22 de diciembre): una llamada cada 3 minutos por sesión, la haga quien
# la haga. De aquí salen los textos de la ruta, el `Retry-After` máximo del contrato y, por prueba,
# la cuenta atrás del teléfono.
ENFRIAMIENTO = timedelta(minutes=3)
ENFRIAMIENTO_S = int(ENFRIAMIENTO.total_seconds())
ENFRIAMIENTO_MIN = ENFRIAMIENTO_S // 60
CODIGO_ENFRIAMIENTO = "LLAMADA_RECIENTE"  # distinto de DEMASIADAS_PETICIONES (límite general)
# Los motivos de una llamada (la columna no tiene CHECK). El aviso de la mesa por limpiar
# (`mesa_por_limpiar`, T-3.25) lo retiró T-4.26 (Spec 004, A14): sus filas se quedan (regla
# dura 9) y toda lectura filtra con `sesion.llamada_de_un_comensal`.
MOTIVO_ATENCION = servicio_sesion.MOTIVO_LLAMADA_DEL_COMENSAL
# **Todos** los motivos que se escriben y se leen, atados por prueba al `Literal` de
# `LlamadaOp.motivo`: un motivo que se escriba sin estar ahí sería un 500 en el piso (la columna
# no tiene CHECK; ronda de T-3.25, C1).
MOTIVOS = (MOTIVO_ATENCION,)
# Los mismos estados vivos que `orden.bloquear_para_pedir` (pidiendo + cuenta cerrada de la mesa).
ESTADOS_SESION_VIVA = servicio_orden.ESTADOS_PIDIENDO + servicio_orden.ESTADOS_CUENTA_CERRADA_MESA


@dataclass(frozen=True)
class Llamada:
    """El cuerpo JSON de `LlamadaRespuesta` y si es una repetición de una clave ya vista."""

    cuerpo: dict[str, Any]
    repetida: bool


async def _hora_de_la_base(sesion: AsyncSession) -> datetime:
    """La única fuente de hora (revisión A1): la de la base, leída **después** del candado para
    que la espera no la deje vieja, y no el reloj de cada worker, que puede ir adelantado o
    atrasado. `clock_timestamp()` y no `now()`: `now()` es la hora de inicio de la transacción."""
    hora: datetime = (await sesion.execute(select(func.clock_timestamp()))).scalar_one()
    return hora


def llamada_reciente(espera: float) -> ErrorCarta:
    segundos = max(1, math.ceil(espera))
    return ErrorCarta(
        CODIGO_ENFRIAMIENTO,
        "Ya avisamos al mesero; puedes volver a llamarlo en un momento.",
        429,
        {"espera_s": segundos},
        cabeceras={"Retry-After": str(segundos)},
    )


async def _bloquear(sesion: AsyncSession, invitado: Invitado) -> SesionGrupal:
    # Las reglas de quién está en la mesa viven también en `orden.bloquear_para_pedir`; si
    # cambias una, cambia la otra (aquí vale también con la cuenta cerrada). El mismo plazo de
    # candado (T-4.4).
    await servicio_orden.con_plazo_de_candado(sesion)
    grupal = await sesion.scalar(
        select(SesionGrupal)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.id == invitado.sesion_id,
            SesionGrupal.estado.in_(ESTADOS_SESION_VIVA),
            Mesa.activa.is_(True),
            Restaurante.activo.is_(True),
        )
        .with_for_update(key_share=True, of=SesionGrupal)
        .execution_options(populate_existing=True)
    )
    if grupal is None:
        raise servicio_sesion.sesion_cerrada()
    if grupal.restaurante_id != invitado.restaurante_id:
        raise servicio_orden._credencial_ajena()
    miembro = await sesion.scalar(
        select(MiembroSesion.estado).where(
            MiembroSesion.id == invitado.miembro_id, MiembroSesion.sesion_id == grupal.id
        )
    )
    if miembro is None:
        raise servicio_orden._credencial_ajena()
    if miembro in servicio_orden.ESTADOS_MIEMBRO_SIN_LUGAR:
        raise servicio_orden.fuera_de_la_mesa()
    return grupal


def _cuerpo(llamada_id: UUID, creada_en: datetime) -> dict[str, Any]:
    return {"id": str(llamada_id), "creada_en": creada_en.isoformat()}


async def llamar(
    sesion: AsyncSession,
    invitado: Invitado,
    *,
    clave: str | None = None,
    ahora: datetime | None = None,
) -> Llamada:
    """Registra la llamada de la mesa al mesero. Confirma la transacción.

    429 `LLAMADA_RECIENTE` (con `Retry-After` y `detalles.espera_s`) si la sesión ya llamó en los
    últimos `ENFRIAMIENTO`, de quien sea y aunque ya la hayan atendido; 403 `FUERA_DE_LA_MESA`;
    410 de sesión, mesa o restaurante cerrados."""
    ambito = idempotencia.ambito(OPERACION, invitado.miembro_id)
    if clave is not None:
        guardada = await idempotencia.buscar(sesion, ambito, clave, ahora=ahora)
        if guardada is not None:
            return Llamada(guardada.respuesta, repetida=True)
    try:
        grupal = await _bloquear(sesion, invitado)
        if clave is not None:  # otra petición con la misma clave pudo ganar el candado
            guardada = await idempotencia.buscar(sesion, ambito, clave, ahora=ahora)
            if guardada is not None:
                await sesion.rollback()
                return Llamada(guardada.respuesta, repetida=True)
        momento = ahora or await _hora_de_la_base(sesion)
        # Sólo cuentan las llamadas de la ventana `(momento - ENFRIAMIENTO, momento]`: una fila
        # fechada en el futuro (reloj adelantado de otro worker) no bloquea la mesa y la espera
        # nunca pasa de `ENFRIAMIENTO`. A los 3 minutos exactos ya se puede llamar. Atenderla
        # no la cambia: la ventana corre desde `creada_en`.
        ultima = await sesion.scalar(
            select(func.max(LlamadaMesero.creada_en)).where(
                LlamadaMesero.sesion_id == grupal.id,
                # El aviso de la mesa por limpiar no es una llamada de la mesa (T-3.25).
                LlamadaMesero.motivo == MOTIVO_ATENCION,
                LlamadaMesero.creada_en > momento - ENFRIAMIENTO,
                LlamadaMesero.creada_en <= momento,
            )
        )
        if ultima is not None:
            raise llamada_reciente((ENFRIAMIENTO - (momento - ultima)).total_seconds())
        llamada = LlamadaMesero(
            restaurante_id=grupal.restaurante_id,
            mesa_id=grupal.mesa_id,
            sesion_id=grupal.id,
            miembro_id=invitado.miembro_id,
            motivo=MOTIVO_ATENCION,
            creada_en=momento,
        )
        sesion.add(llamada)
        # Llamar mueve `ultima_actividad_en`. No despierta a nadie: el disparador de la sesión
        # lo ignora.
        grupal.ultima_actividad_en = momento
        await sesion.flush()
        cuerpo = _cuerpo(llamada.id, momento)
        if clave is not None:
            await idempotencia.guardar(sesion, ambito, clave, 201, cuerpo, ahora=ahora)
        await sesion.commit()
    except BaseException:
        await sesion.rollback()
        raise
    servicio_sesion.cache_estados.invalidar(invitado.sesion_id)
    if clave is not None:
        await idempotencia.purgar_si_toca(sesion)
    return Llamada(cuerpo, repetida=False)
