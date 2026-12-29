"""Ciclo de la mesa y cuenta de cada comensal (T-3.8; Spec 001 US-29, US-35, US-37; ADR-017).

Sin FastAPI (regla dura 2). Las rutas del comensal están en `app/api/publico/cuenta.py`; las del
personal las pone T-3.11 y las del dueño T-3.7, sobre estas mismas funciones.

**El ciclo** (Spec 001 §0): la mesa abierta (`activa` o `lista_para_enviar`) pasa a «cuenta
cerrada» cuando todos los comensales en la mesa cerraron su cuenta (ellos o el personal), a
«pagada» cuando el personal validó el pago de todos, y termina con «mesa limpia» (`cerrada`): se
liberan a la vez la sesión de cada comensal y la mesa. El personal puede reabrir antes de
«pagada» y liberar la mesa (con cargos sin pagar, sólo con permiso: lo comprueba quien llama,
T-3.13). La cuenta de cada comensal: `activo` («pidiendo») → `cuenta_cerrada` → `pagada`.

**Quién y cuándo** (AC-35.1, AC-35.2): cada paso deja su marca en `marca_ciclo`
(`app.services.marcas`) con el autor (comensal, personal u operador) y la hora de la base; nada se
sobrescribe: reabrir deja la marca vieja y una nueva. Las columnas de la sesión y del miembro
(`cuenta_cerrada_en`, `pago_validado_*`) guardan sólo el estado vigente.

**Candados** (INV-11; protocolo de `app.services.orden`): toda transición toma la sesión con
`SELECT … FOR UPDATE` (con la condición de viva, mesa activa y restaurante activo, reevaluada tras
esperar), después lee el miembro en **otra** sentencia y, si toca la orden, la toma `FOR UPDATE`
antes de tocar sus ítems. Así dos validaciones a la vez dejan una sola (la segunda ve `pagada`:
409), cerrar la cuenta mientras el comensal agrega deja el ítem fuera o la cuenta abierta, y
«mesa limpia» mientras alguien valida decide con el pago ya escrito. Una transición es una
transacción y un `commit()`; después, `sesion.cache_estados.invalidar`. Los avisos salen solos
por el disparador de T-3.0 (nadie llama a `pg_notify`).

**Las acciones del personal** reciben la sesión que la persona está viendo: si es de otro
restaurante, 404 (regla dura 6); si ya no es la viva, 409 `SESION_NO_VIGENTE` (ADR-017 punto 11).
El autor sale del token en la ruta (`entrada.AutorPersonal`), nunca del cuerpo.

**Dinero** en centavos enteros sobre el reparto (`orden.consumo_por_miembro`). La propina es un
dato declarado (AC-37.9): se guarda al cerrar, se cambia hasta la validación (AC-37.8) y queda
anotada a quien valida (`pago_validado_por_*`, AC-37.7). El total a cobrar es consumo + propina
y nunca pasa de `TOPE_TOTAL_CENTAVOS` (422, nunca 500). Mientras la cuenta está abierta nadie ve
propina: el total es el consumo (lectura 1 de la Spec 001). El pago se valida sobre el total que
la persona vio (AC-29.16): se compara bajo el candado con el de `_cuentas`, la misma función que
arma lo que se enseña, y si cambió no se valida nada (409 `TOTAL_CAMBIADO`).

**Una cuenta en la mesa** (T-4.52, AC-31.13): la de quien ya no está (`flotante`) y todavía debe
algo. Mientras haya una, el comensal no cierra la suya (409 `CUENTA_EN_LA_MESA`); el personal sí
cierra la de alguien por él. Cuáles son, qué tienen y cuánto suman lo dice sólo
`cuentas_en_la_mesa`: de ahí salen lo que ve la mesa, el 409 y el total que se compara cuando
alguien se queda con ella (`app.services.correcciones.tomar_cuenta`).

**El nombre de quien actúa**: el personal y el dueño ven el nombre real de cada autor; al
comensal, un operador le sale como «El encargado» (AC-29.17), porque el nombre de su cuenta no
es para la mesa. Lo decide `_Nombres`, el único sitio de donde salen los nombres de los autores, y
toda cuenta que va al comensal sale de `_cuenta_del_comensal`.

**Decisiones de esta tarea** (fila de T-3.8 en 04 §11): cerrar una cuenta ya cerrada devuelve la
cuenta sin cambios (reintento sin respuesta); «ya pagué» y la propina exigen la cuenta cerrada
(409 `CUENTA_ABIERTA`); reabrir la mesa levanta el candado sin reabrir las cuentas; el personal
que cierra la cuenta de otro descarta lo que no se confirmó (el teléfono está apagado); «mesa
limpia» sólo sobre una mesa `pagada` y, si algo falta, 409 `MESA_CON_PENDIENTES` con todo lo que
falta en `detalles`.
"""

from __future__ import annotations

import hashlib
import logging
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import (
    PASOS_CICLO,
    Comanda,
    ComandaOrden,
    ItemOrden,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    RepartoCargo,
    Restaurante,
    SesionGrupal,
    Usuario,
)
from app.schemas.ciclo import EL_ENCARGADO, CuentaComensal, MarcaTiempo
from app.services import orden as servicio_orden
from app.services import permisos
from app.services import sesion as servicio_sesion
from app.services.como_se_agregaron import como_se_agregaron
from app.services.entrada import AutorPersonal, autor_activo
from app.services.estado_mesa import evaluar_mesa
from app.services.marcas import nueva_marca

log = logging.getLogger("carta.ciclo")

TOPE_TOTAL_CENTAVOS = servicio_orden.TOPE_CUENTA_CENTAVOS  # `Centavos` de `app.schemas.ciclo`
ESTADOS_ABIERTA = servicio_sesion.ESTADOS_ABIERTOS
ESTADOS_MIEMBRO_PIDE = servicio_orden.ESTADOS_MIEMBRO_PIDE  # `activo`, `desconectado`
ESTADOS_MIEMBRO_SIN_LUGAR = servicio_orden.ESTADOS_MIEMBRO_SIN_LUGAR  # `retirado`, `flotante`
ESTADOS_CUENTA_CERRADA = ("cuenta_cerrada", "pagada")
ESTADOS_COMANDA_NO_TERMINAL = ("abierta", "atendida")  # regla dura 8, AC-29.10
ESTADOS_ORDEN_CON_CARGOS = ("confirmada", "enviada", "cerrada")

Pendientes = Literal["confirmar", "descartar"]


# ---------------------------------------------------------------------------
# Errores (envoltura de 04_API_Spec §1.2)
# ---------------------------------------------------------------------------


def sesion_no_encontrada() -> ErrorCarta:
    return ErrorCarta("SESION_NO_ENCONTRADA", "No encontramos esa mesa.", 404)


def sesion_no_vigente() -> ErrorCarta:
    return ErrorCarta(
        "SESION_NO_VIGENTE", "Esta mesa ya cambió; vuelve a abrirla para ver la actual.", 409
    )


def miembro_no_encontrado() -> ErrorCarta:
    return ErrorCarta("MIEMBRO_NO_ENCONTRADO", "No encontramos a ese comensal en la mesa.", 404)


def comensal_fuera_de_la_mesa() -> ErrorCarta:
    return ErrorCarta(
        "COMENSAL_FUERA_DE_LA_MESA",
        "Ese comensal ya no está en la mesa; su cuenta se resuelve de otra forma.",
        409,
    )


def pendientes_sin_confirmar(cuantos: int) -> ErrorCarta:
    return ErrorCarta(
        "PENDIENTES_SIN_CONFIRMAR",
        "Tienes platillos sin confirmar: confírmalos o descártalos para cerrar tu cuenta.",
        409,
        {"items": cuantos},
    )


def cuenta_abierta() -> ErrorCarta:
    return ErrorCarta("CUENTA_ABIERTA", "Primero cierra la cuenta.", 409)


def pago_ya_validado() -> ErrorCarta:
    return ErrorCarta("PAGO_YA_VALIDADO", "El pago de esta cuenta ya se validó.", 409)


def total_cambiado() -> ErrorCarta:
    """El mensaje se muestra tal cual en la hoja de confirmación (`textos.ts` del personal)."""
    return ErrorCarta(
        "TOTAL_CAMBIADO",
        "El pago no se validó: la cuenta cambió. Revisa el total nuevo.",
        409,
    )


def mesa_pagada() -> ErrorCarta:
    return ErrorCarta(
        "MESA_PAGADA", "La mesa ya está pagada: ya no se reabre; sólo queda marcarla limpia.", 409
    )


def total_fuera_de_rango() -> ErrorCarta:
    return ErrorCarta("TOTAL_FUERA_DE_RANGO", "El total con esa propina es demasiado grande.", 422)


def pesos(centavos: int) -> str:
    """Un importe para el texto de un error: sin centavos si son cero («$130», «$130.50»)."""
    enteros, resto = divmod(centavos, 100)
    return f"${enteros:,}" + (f".{resto:02d}" if resto else "")


def cuenta_en_la_mesa(cuentas: Sequence[CuentaDejada]) -> ErrorCarta:
    """AC-31.13: de quién es, cuánto suma y las dos salidas (que alguien la pague o hablar con el
    mesero). El texto lo dice completo y `detalles` lleva los datos para pintarlo."""
    if len(cuentas) == 1:
        (una,) = cuentas
        mensaje = (
            f"La cuenta de {una.alias} quedó en la mesa: {pesos(una.total_centavos)}. Alguien "
            "tiene que pagarla para que cierren las demás. Si nadie la va a pagar, hablen con el "
            "mesero."
        )
    else:
        partes = [f"la de {c.alias} ({pesos(c.total_centavos)})" for c in cuentas]
        partes[0] = partes[0].replace("la de", "la cuenta de", 1)
        mensaje = (
            f"Quedaron en la mesa {', '.join(partes[:-1])} y {partes[-1]}. Alguien tiene que "
            "pagarlas para que cierren las demás. Si nadie las va a pagar, hablen con el mesero."
        )
    return ErrorCarta(
        "CUENTA_EN_LA_MESA",
        mensaje,
        409,
        {
            "cuentas": [
                {
                    "miembro_id": str(c.miembro_id),
                    "alias": c.alias,
                    "total_centavos": c.total_centavos,
                }
                for c in cuentas
            ]
        },
    )


# ---------------------------------------------------------------------------
# Candados
# ---------------------------------------------------------------------------


async def _bloquear_viva(sesion: AsyncSession, sesion_id: UUID) -> SesionGrupal | None:
    """`FOR UPDATE` de la sesión si sigue viva, con su mesa activa y su restaurante activo; la
    condición se reevalúa tras esperar el candado (INV-11)."""
    return await sesion.scalar(
        select(SesionGrupal)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.id == sesion_id,
            SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
            Mesa.activa.is_(True),
            Restaurante.activo.is_(True),
        )
        .with_for_update(of=SesionGrupal)
        .execution_options(populate_existing=True)
    )


async def _miembro(sesion: AsyncSession, sesion_id: UUID, miembro_id: UUID) -> MiembroSesion | None:
    """El miembro, leído **después** del candado de la sesión (ve lo que confirmó quien lo tenía)."""
    return await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == miembro_id, MiembroSesion.sesion_id == sesion_id)
        .execution_options(populate_existing=True)
    )


async def _del_comensal(
    sesion: AsyncSession, invitado: Invitado
) -> tuple[SesionGrupal, MiembroSesion]:
    """La sesión bloqueada y el miembro del token. 410 si la mesa ya se cerró; 401 si el token no
    es de esa sesión; 403 `FUERA_DE_LA_MESA` si el personal lo quitó o perdió su lugar. Con el
    plazo de candado del comensal (T-4.4): pasado, 503 `SERVICIO_OCUPADO`."""
    await servicio_orden.con_plazo_de_candado(sesion)
    grupal = await _bloquear_viva(sesion, invitado.sesion_id)
    if grupal is None:
        raise servicio_sesion.sesion_cerrada()
    if grupal.restaurante_id != invitado.restaurante_id:
        raise servicio_sesion.credencial_ajena()
    miembro = await _miembro(sesion, grupal.id, invitado.miembro_id)
    if miembro is None:
        raise servicio_sesion.credencial_ajena()
    if miembro.estado in ESTADOS_MIEMBRO_SIN_LUGAR:
        raise servicio_orden.fuera_de_la_mesa()
    return grupal, miembro


async def _del_personal(
    sesion: AsyncSession, restaurante_id: UUID, sesion_id: UUID, autor: AutorPersonal
) -> SesionGrupal:
    """La sesión que la persona está viendo, bloqueada: 404 si es de otro restaurante (o no
    existe), o si quien actúa no es personal activo u operador activo de ese restaurante (regla
    dura 6; la base lo rechazaría como INV-10, ronda de revisión de T-3.8, B4); 409
    `SESION_NO_VIGENTE` si ya no es la viva (ADR-017 punto 11)."""
    await _de_este_restaurante(sesion, sesion_id, restaurante_id)
    if not await autor_activo(sesion, restaurante_id, autor):
        raise sesion_no_encontrada()
    grupal = await _bloquear_viva(sesion, sesion_id)
    if grupal is None:
        raise sesion_no_vigente()
    # Otra vez **después** del candado (ronda de revisión de T-3.11, C1): si la dieron de baja
    # mientras esperaba, nada queda a su nombre.
    if not await autor_activo(sesion, restaurante_id, autor):
        raise sesion_no_encontrada()
    return grupal


async def _miembro_del_personal(
    sesion: AsyncSession, grupal: SesionGrupal, miembro_id: UUID
) -> MiembroSesion:
    miembro = await _miembro(sesion, grupal.id, miembro_id)
    if miembro is None:
        raise miembro_no_encontrado()
    if miembro.estado in ESTADOS_MIEMBRO_SIN_LUGAR:
        raise comensal_fuera_de_la_mesa()
    return miembro


async def _confirmar_y_avisar[T](sesion: AsyncSession, sesion_id: UUID, resultado: T) -> T:
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)
    return resultado


def _ahora(ahora: datetime | None) -> datetime:
    return ahora or servicio_sesion.hora_actual()


# ---------------------------------------------------------------------------
# Las cuentas que quedaron en la mesa (AC-31.8, AC-31.13, T-4.52)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CuentaDejada:
    """La cuenta de alguien que ya no está, con lo que debe. `platillos` en la forma de
    `PlatilloEnLaMesa`: sólo qué, cuántos y su importe."""

    miembro_id: UUID
    alias: str
    color_avatar: str
    platillos: tuple[dict[str, Any], ...]

    @property
    def total_centavos(self) -> int:
        return sum(int(p["importe_centavos"]) for p in self.platillos)

    def publica(self) -> dict[str, Any]:
        return {
            "miembro_id": str(self.miembro_id),
            "alias": self.alias,
            "color_avatar": self.color_avatar,
            "platillos": list(self.platillos),
            "total_centavos": self.total_centavos,
        }


async def cuentas_en_la_mesa(sesion: AsyncSession, sesion_id: UUID) -> list[CuentaDejada]:
    """Las cuentas `flotante` de la sesión que deben algo, en orden de llegada. **Es la única
    definición** de qué cuenta quedó en la mesa y de cuánto suma: la usan la foto de la mesa, el
    409 al cerrar la propia y el total que se compara al tomarla. Una que suma $0 no cuenta (y sale
    sola: `estado_mesa.evaluar_mesa`).

    Los cargos son los de `orden.consumo_por_miembro` (vigentes, de órdenes confirmadas, enviadas o
    cerradas, según el reparto), leídos en una sentencia: platillos y total son del mismo
    instante. Sin candados: quien va a decidir ya tiene el de la sesión."""
    dejadas = (
        await sesion.execute(
            select(MiembroSesion.id, MiembroSesion.alias, MiembroSesion.color_avatar)
            .where(MiembroSesion.sesion_id == sesion_id, MiembroSesion.estado == "flotante")
            .order_by(MiembroSesion.unido_en, MiembroSesion.id)
        )
    ).all()
    if not dejadas:
        return []
    ids = [d.id for d in dejadas]
    filas = (
        await sesion.execute(
            select(
                ItemOrden.id,
                ItemOrden.platillo_id,
                Platillo.nombre,
                ItemOrden.cantidad,
                ItemOrden.subtotal,
                RepartoCargo.miembro_id,
                RepartoCargo.posicion,
                RepartoCargo.parte_pb,
            )
            .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
            .join(Platillo, Platillo.id == ItemOrden.platillo_id)
            .join(RepartoCargo, RepartoCargo.item_id == ItemOrden.id)
            .where(
                OrdenPersonal.sesion_id == sesion_id,
                OrdenPersonal.estado.in_(ESTADOS_ORDEN_CON_CARGOS),
                ItemOrden.estado == "vigente",
                # Todas las filas de esos cargos, no sólo las suyas: el resto de los centavos
                # depende del reparto completo.
                ItemOrden.id.in_(
                    select(RepartoCargo.item_id).where(RepartoCargo.miembro_id.in_(ids))
                ),
            )
            .order_by(*como_se_agregaron(), RepartoCargo.posicion, RepartoCargo.id)
        )
    ).all()
    por_item: dict[UUID, list[Any]] = defaultdict(list)
    for fila in filas:
        por_item[fila.id].append(fila)
    platillos: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
    for cargo in por_item.values():
        subtotal = servicio_orden.a_centavos(cargo[0].subtotal)
        partes = [(f.posicion, f.parte_pb) for f in cargo]
        if sum(pb for _, pb in partes) > servicio_orden.PARTE_COMPLETA_PB:
            # Un reparto que pasa del 100 % no lo escribe ninguna ruta. Aquí no tumba la lectura de
            # toda la mesa; quien quiera moverlo recibe 409 `REPARTO_INCONSISTENTE`.
            importes = [subtotal * pb // servicio_orden.PARTE_COMPLETA_PB for _, pb in partes]
        else:
            importes = servicio_orden.repartir(subtotal, partes)
        for fila, importe in zip(cargo, importes, strict=True):
            platillos[fila.miembro_id].append(
                {
                    "platillo_id": str(fila.platillo_id),
                    "nombre": fila.nombre,
                    "cantidad": fila.cantidad,
                    "importe_centavos": importe,
                }
            )
    cuentas = [
        CuentaDejada(
            miembro_id=d.id,
            alias=d.alias or "Comensal",
            color_avatar=(d.color_avatar or servicio_sesion.COLORES[0]).upper(),
            platillos=tuple(platillos[d.id]),
        )
        for d in dejadas
    ]
    return [c for c in cuentas if c.total_centavos]


# ---------------------------------------------------------------------------
# Cerrar la cuenta de un comensal (AC-29.3, AC-29.4, AC-31.3, AC-37.5)
# ---------------------------------------------------------------------------


async def _resolver_pendientes(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    miembro: MiembroSesion,
    pendientes: Pendientes | None,
    momento: datetime,
) -> None:
    """La orden que se arma: sin ítems se cierra; con ítems, «confirmar» la congela (y entra en
    la ronda) y «descartar» borra lo que nunca se confirmó; sin decisión, 409 (AC-29.3).

    Una orden **confirmada sin ítems vigentes** («No voy a pedir», AC-11.5, o una con todo
    cancelado por el personal) también se cierra (`cerrada`, sigue `bloqueada`, sin borrar
    nada: un ítem cancelado es historia). Se elige `cerrada` y no `enviada` porque esa ronda
    no salió: lo que cierra la orden es la cuenta, como a la que se arma. Si no, quedaba viva
    para siempre (revisión B1 de T-3.23) y, al reabrir la cuenta, el comensal volvía «listo»
    con una orden vacía bloqueada."""
    orden = await servicio_orden.orden_viva(sesion, miembro.id)  # `FOR UPDATE` (paso 3)
    if orden is None:
        return
    if orden.estado == "confirmada":
        if not await servicio_orden.tiene_items_vigentes(sesion, orden.id):
            orden.estado = "cerrada"  # sigue `bloqueada` (`ck_orden_bloqueada_coherente`)
            await sesion.flush()
        return
    if orden.estado != "armando":
        return
    vigentes = await sesion.scalar(
        select(ItemOrden.id)
        .where(ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente")
        .limit(1)
    )
    if vigentes is not None and pendientes is None:
        cuantos = len(
            (
                await sesion.scalars(
                    select(ItemOrden.id).where(
                        ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente"
                    )
                )
            ).all()
        )
        raise pendientes_sin_confirmar(cuantos)
    if vigentes is not None and pendientes == "confirmar":
        await servicio_orden.congelar(sesion, orden, grupal, ahora=momento)
        return
    await sesion.execute(
        delete(ItemOrden)
        .where(ItemOrden.orden_id == orden.id)
        .execution_options(synchronize_session=False)
    )
    orden.estado = "cerrada"
    orden.bloqueada = True  # en la misma sentencia (`ck_orden_bloqueada_coherente`)
    await sesion.flush()


async def _comprobar_tope(
    sesion: AsyncSession, grupal: SesionGrupal, miembro_id: UUID, propina: int | None
) -> None:
    consumo = (await servicio_orden.consumo_por_miembro(sesion, grupal.id)).por_miembro.get(
        miembro_id, 0
    )
    if consumo + (propina or 0) > TOPE_TOTAL_CENTAVOS:
        raise total_fuera_de_rango()


async def _cerrar_cuenta(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    miembro: MiembroSesion,
    momento: datetime,
    *,
    pendientes: Pendientes | None,
    autor: AutorPersonal | None,
    propina: int | None = None,
) -> bool:
    """Cierra la cuenta (bajo los candados ya tomados) y deja su marca; luego la ronda (si con
    esto queda completa sale su comanda) y el estado de la mesa. `False` si ya estaba cerrada."""
    if miembro.estado in ESTADOS_CUENTA_CERRADA:
        return False
    await _resolver_pendientes(sesion, grupal, miembro, pendientes, momento)
    await sesion.flush()
    await _comprobar_tope(
        sesion, grupal, miembro.id, propina if autor is None else miembro.propina_centavos
    )
    miembro.estado = "cuenta_cerrada"
    miembro.cuenta_cerrada_en = momento
    miembro.cuenta_cerrada_por_personal_id = autor.personal_id if autor else None
    miembro.cuenta_cerrada_por_usuario_id = autor.usuario_id if autor else None
    if autor is None:  # la propina la declara el comensal (AC-37.5); el personal no la toca
        miembro.propina_centavos = propina
    sesion.add(nueva_marca(grupal, "cuenta_cerrada_comensal", autor=autor, miembro_id=miembro.id))
    grupal.ultima_actividad_en = momento
    await sesion.flush()
    # Quien cerró ya no detiene la ronda: si era el último que faltaba, sale la comanda con las
    # órdenes confirmadas (nota de la maestra tras T-3.2).
    await servicio_orden.enviar_si_todos_listos(sesion, grupal, ahora=momento, autor=autor)
    return True


async def cerrar_mi_cuenta(
    sesion: AsyncSession,
    invitado: Invitado,
    *,
    propina_centavos: int | None = None,
    pendientes: Pendientes | None = None,
    ahora: datetime | None = None,
) -> CuentaComensal:
    """El comensal cierra su cuenta con su propina declarada (AC-29.3, AC-37.5): ya no agrega ni
    confirma nada. 409 `PENDIENTES_SIN_CONFIRMAR` si tiene ítems sin confirmar y no dijo qué
    hacer; con `pendientes`, los confirma o los descarta en la misma transacción. Cerrarla otra
    vez devuelve la cuenta sin cambios. Si con esto todos cerraron, la mesa pasa a «cuenta
    cerrada» (AC-29.4). Con la cuenta de alguien en la mesa, 409 `CUENTA_EN_LA_MESA` antes de
    preguntar por lo que falta confirmar y sin cambiar nada (AC-31.13); a quien ya la tenía
    cerrada le contesta su cuenta. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal, miembro = await _del_comensal(sesion, invitado)
        if miembro.estado not in ESTADOS_CUENTA_CERRADA and (
            dejadas := await cuentas_en_la_mesa(sesion, grupal.id)
        ):
            raise cuenta_en_la_mesa(dejadas)
        if await _cerrar_cuenta(
            sesion,
            grupal,
            miembro,
            momento,
            pendientes=pendientes,
            autor=None,
            propina=propina_centavos,
        ):
            await evaluar_mesa(sesion, grupal, momento, None)
        cuenta = await _cuenta_del_comensal(sesion, grupal.id, miembro.id)
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_y_avisar(sesion, invitado.sesion_id, cuenta)


async def cerrar_cuenta_de_comensal(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    miembro_id: UUID,
    autor: AutorPersonal,
    *,
    pendientes: Pendientes = "descartar",
    ahora: datetime | None = None,
) -> None:
    """El personal (o el dueño) cierra la cuenta de un comensal por él (AC-29.4, AC-31.3): queda
    quién y cuándo, y el comensal lo ve al volver. Lo que no se confirmó se descarta por defecto
    (el teléfono está apagado). La propina declarada no cambia. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        miembro = await _miembro_del_personal(sesion, grupal, miembro_id)
        if await _cerrar_cuenta(
            sesion, grupal, miembro, momento, pendientes=pendientes, autor=autor
        ):
            await evaluar_mesa(sesion, grupal, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar_y_avisar(sesion, sesion_id, None)


async def cerrar_cuentas_de_la_mesa(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> int:
    """El atajo del personal (AC-29.4): cierra de una vez la cuenta de cada comensal que sigue
    pidiendo (descartando lo que no confirmó), con una marca por cuenta. Con una cuenta
    flotante no cierra nada: 409 `MESA_CON_PENDIENTES` con los flotantes en `detalles` (AC-31.8,
    T-3.11). Regresa cuántas cerró. Confirma."""
    momento = _ahora(ahora)
    cerradas = 0
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        flotantes = [c.miembro_id for c in await cuentas_en_la_mesa(sesion, grupal.id)]
        if flotantes:  # AC-31.8: con una cuenta flotante no se cierra la mesa (T-3.11)
            raise ErrorCarta(
                "MESA_CON_PENDIENTES",
                "Hay una cuenta en la mesa: pásala antes de cerrar la mesa.",
                409,
                {"estado": grupal.estado, "flotantes": [str(f) for f in flotantes]},
            )
        miembros = (
            await sesion.scalars(
                select(MiembroSesion)
                .where(
                    MiembroSesion.sesion_id == grupal.id,
                    MiembroSesion.estado.in_(ESTADOS_MIEMBRO_PIDE),
                )
                .order_by(MiembroSesion.unido_en, MiembroSesion.id)
                .execution_options(populate_existing=True)
            )
        ).all()
        for miembro in miembros:
            if await _cerrar_cuenta(
                sesion, grupal, miembro, momento, pendientes="descartar", autor=autor
            ):
                cerradas += 1
        await evaluar_mesa(sesion, grupal, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_y_avisar(sesion, sesion_id, cerradas)


# ---------------------------------------------------------------------------
# Mandar la ronda (AC-12.6, T-3.23; la ruta la monta T-3.11)
# ---------------------------------------------------------------------------


async def mandar_ronda(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> UUID:
    """El personal manda la ronda de la mesa que ve (AC-12.6, respaldo de AC-11.5): bajo el
    `FOR UPDATE` de la sesión crea la comanda con las órdenes confirmadas con ítems, con su
    marca y el autor; las que se arman se quedan para la ronda siguiente. 404 si la sesión es
    de otro restaurante, 409 `SESION_NO_VIGENTE` si ya no es la viva y 409
    `SIN_ORDENES_CONFIRMADAS` sin ninguna confirmada con ítems (nunca una comanda vacía).
    Regresa el id de la comanda. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        comanda = await servicio_orden.mandar_ronda(sesion, grupal, ahora=momento, autor=autor)
        comanda_id = comanda.id
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_y_avisar(sesion, sesion_id, comanda_id)


# ---------------------------------------------------------------------------
# Propina declarada y «ya pagué» (AC-29.7, AC-37.8)
# ---------------------------------------------------------------------------


async def cambiar_mi_propina(
    sesion: AsyncSession,
    invitado: Invitado,
    propina_centavos: int,
    *,
    ahora: datetime | None = None,
) -> CuentaComensal:
    """Cambia la propina declarada mientras el personal no valide el pago (AC-37.8): con la
    cuenta abierta, 409 `CUENTA_ABIERTA` (se declara al cerrar); ya validada, 409
    `PAGO_YA_VALIDADO`. Bajo el `FOR UPDATE` de la sesión, como validar: nunca cambia después de
    una validación que la vio. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal, miembro = await _del_comensal(sesion, invitado)
        if miembro.estado == "pagada":
            raise pago_ya_validado()
        if miembro.estado != "cuenta_cerrada":
            raise cuenta_abierta()
        await _comprobar_tope(sesion, grupal, miembro.id, propina_centavos)
        miembro.propina_centavos = propina_centavos
        grupal.ultima_actividad_en = momento
        await sesion.flush()
        cuenta = await _cuenta_del_comensal(sesion, grupal.id, miembro.id)
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_y_avisar(sesion, invitado.sesion_id, cuenta)


async def avisar_pago(
    sesion: AsyncSession, invitado: Invitado, *, ahora: datetime | None = None
) -> CuentaComensal:
    """«Ya pagué» (AC-29.7): sólo un aviso al personal; la cuenta sigue por pagar hasta que el
    personal la valide. Exige la cuenta cerrada (409 `CUENTA_ABIERTA`). Repetirlo no deja otra
    marca; con el pago ya validado no hace nada. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal, miembro = await _del_comensal(sesion, invitado)
        if miembro.estado not in ESTADOS_CUENTA_CERRADA:
            raise cuenta_abierta()
        if miembro.estado == "cuenta_cerrada" and miembro.aviso_pagado_en is None:
            miembro.aviso_pagado_en = momento
            sesion.add(nueva_marca(grupal, "pago_avisado", miembro_id=miembro.id))
            grupal.ultima_actividad_en = momento
            await sesion.flush()
        cuenta = await _cuenta_del_comensal(sesion, grupal.id, miembro.id)
    except BaseException:
        await sesion.rollback()
        raise
    return await _confirmar_y_avisar(sesion, invitado.sesion_id, cuenta)


# ---------------------------------------------------------------------------
# Validar el pago (AC-29.8, AC-37.7)
# ---------------------------------------------------------------------------


async def validar_pago(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    miembro_id: UUID,
    autor: AutorPersonal,
    *,
    total_visto_centavos: int | None = None,
    ahora: datetime | None = None,
) -> None:
    """El personal (o el dueño) valida el pago de una cuenta cerrada, hecho fuera de la app
    (AC-29.8): `pagada` con hora y quién, y la propina declarada queda anotada a esa persona
    (AC-37.7). Sin aviso «ya pagué» también vale. Con la cuenta abierta, 409 `CUENTA_ABIERTA`;
    ya validada, 409 `PAGO_YA_VALIDADO` (dos validaciones a la vez dejan una). Con la última,
    la mesa pasa a «pagada». Confirma.

    `total_visto_centavos` es el total a cobrar que la persona tenía en la pantalla (AC-29.16): si
    ya no es el de la cuenta, 409 `TOTAL_CAMBIADO` sin escribir nada. Se compara **después** del
    candado, que toman también todos los que cambian el total de una cuenta cerrada (la propina,
    reabrir, cancelar un platillo, pasar una cuenta), y con `_cuentas`: no hay otra fórmula. Sin él
    (una pestaña abierta con el JS de antes, ADR-016) se valida sin comparar y el registro cuenta
    la petición: cuando deje de contar, el campo pasa a obligatorio."""
    if total_visto_centavos is None:
        log.info(
            "validar el pago sin el total que se vio",
            extra={"codigo": "SIN_TOTAL_VISTO", "restaurante_id": str(restaurante_id)},
        )
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        miembro = await _miembro_del_personal(sesion, grupal, miembro_id)
        if miembro.estado == "pagada":
            raise pago_ya_validado()
        if miembro.estado != "cuenta_cerrada":
            raise cuenta_abierta()
        if total_visto_centavos is not None:
            cuenta = (await _cuentas(sesion, grupal.id, solo=miembro.id))[miembro.id]
            if cuenta.total_a_cobrar_centavos != total_visto_centavos:
                raise total_cambiado()
        miembro.estado = "pagada"
        miembro.pago_validado_en = momento
        miembro.pago_validado_por_personal_id = autor.personal_id
        miembro.pago_validado_por_usuario_id = autor.usuario_id
        sesion.add(nueva_marca(grupal, "pago_validado", autor=autor, miembro_id=miembro.id))
        grupal.ultima_actividad_en = momento
        await evaluar_mesa(sesion, grupal, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar_y_avisar(sesion, sesion_id, None)


# ---------------------------------------------------------------------------
# Reabrir (AC-29.11, AC-35.2)
# ---------------------------------------------------------------------------


def _reabrir_la_mesa(grupal: SesionGrupal, hubo_comanda: bool) -> None:
    grupal.estado = "lista_para_enviar" if hubo_comanda else "activa"
    grupal.cuenta_cerrada_en = None  # la hora vieja queda en su marca (AC-35.2)


async def _hubo_comanda(sesion: AsyncSession, sesion_id: UUID) -> bool:
    return (
        await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == sesion_id).limit(1))
    ) is not None


async def reabrir_cuenta(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    miembro_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """El personal reabre la cuenta de un comensal antes de validar su pago (AC-29.11): vuelve a
    pedir, y si la mesa estaba en «cuenta cerrada» vuelve a «abierta» (sin candado). Las marcas
    anteriores se conservan (AC-35.2). Con el pago validado, 409 `PAGO_YA_VALIDADO`; una cuenta
    abierta se deja igual. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        miembro = await _miembro_del_personal(sesion, grupal, miembro_id)
        if grupal.estado == "pagada":
            raise mesa_pagada()
        if miembro.estado == "pagada":
            raise pago_ya_validado()
        if miembro.estado == "cuenta_cerrada":
            miembro.estado = "activo"
            miembro.cuenta_cerrada_en = None
            miembro.cuenta_cerrada_por_personal_id = None
            miembro.cuenta_cerrada_por_usuario_id = None
            miembro.aviso_pagado_en = None
            sesion.add(
                nueva_marca(grupal, "cuenta_reabierta_comensal", autor=autor, miembro_id=miembro.id)
            )
            if grupal.estado == "cuenta_cerrada":
                _reabrir_la_mesa(grupal, await _hubo_comanda(sesion, grupal.id))
                sesion.add(nueva_marca(grupal, "mesa_reabierta", autor=autor))
            grupal.ultima_actividad_en = momento
            await sesion.flush()
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar_y_avisar(sesion, sesion_id, None)


async def reabrir_mesa(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """El personal reabre la mesa en «cuenta cerrada» (AC-29.11): vuelve a «abierta» y se levanta
    el candado (puede entrar alguien más); las cuentas cerradas siguen cerradas y se reabren una
    por una (`reabrir_cuenta`). Con la mesa «pagada», 409 `MESA_PAGADA`; abierta, nada. Confirma."""
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        if grupal.estado == "pagada":
            raise mesa_pagada()
        if grupal.estado == "cuenta_cerrada":
            _reabrir_la_mesa(grupal, await _hubo_comanda(sesion, grupal.id))
            sesion.add(nueva_marca(grupal, "mesa_reabierta", autor=autor))
            grupal.ultima_actividad_en = momento
            await sesion.flush()
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar_y_avisar(sesion, sesion_id, None)


# ---------------------------------------------------------------------------
# Mesa limpia y liberar (AC-28.2, AC-29.9, AC-29.10, AC-29.12, AC-35.4)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class LoQueFalta:
    """Lo que impide «mesa limpia» (AC-29.10), para decirle al personal cuál falta."""

    comandas: list[dict[str, Any]]
    cuentas_sin_pagar: list[str]
    flotantes: list[str]
    sin_responsable_centavos: int

    @property
    def vacio(self) -> bool:
        return not (
            self.comandas
            or self.cuentas_sin_pagar
            or self.flotantes
            or self.sin_responsable_centavos
        )

    def detalles(self) -> dict[str, Any]:
        return {
            "comandas": self.comandas,
            "cuentas_sin_pagar": self.cuentas_sin_pagar,
            "flotantes": self.flotantes,
            "sin_responsable_centavos": self.sin_responsable_centavos,
        }


async def _comandas_sin_servir(sesion: AsyncSession, grupal: SesionGrupal) -> list[dict[str, Any]]:
    """Las comandas `abierta` o `atendida` de la sesión (regla dura 8, AC-29.10), con `FOR SHARE`:
    si la cocina la está marcando servida, esto espera y decide con el estado final (como
    `entrada._lo_que_impide_salir`)."""
    comandas = (
        await sesion.execute(
            select(Comanda.id, Comanda.secuencia, Comanda.estado)
            .where(Comanda.sesion_id == grupal.id)
            .order_by(Comanda.secuencia)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    return [
        {"id": str(cid), "secuencia": sec, "estado": str(getattr(e, "value", e))}
        for cid, sec, e in comandas
        if str(getattr(e, "value", e)) in ESTADOS_COMANDA_NO_TERMINAL
    ]


async def _lo_que_falta(sesion: AsyncSession, grupal: SesionGrupal) -> LoQueFalta:
    no_terminales = await _comandas_sin_servir(sesion, grupal)
    miembros = (
        await sesion.execute(
            select(MiembroSesion.id, MiembroSesion.estado)
            .where(MiembroSesion.sesion_id == grupal.id)
            .order_by(MiembroSesion.unido_en, MiembroSesion.id)
        )
    ).all()
    consumo = await servicio_orden.consumo_por_miembro(sesion, grupal.id)
    return LoQueFalta(
        comandas=no_terminales,
        cuentas_sin_pagar=[
            str(m) for m, e in miembros if e not in ("pagada", "retirado", "flotante")
        ],
        flotantes=[str(m) for m, e in miembros if e == "flotante"],
        sin_responsable_centavos=consumo.sin_responsable_centavos,
    )


async def _terminar(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    momento: datetime,
    autor: AutorPersonal,
    paso: str,
    *,
    sin_pago: bool = False,
) -> None:
    """Termina la sesión: la mesa queda libre y cada comensal suelta su lugar a la vez (la
    sesión ya no está viva: «una mesa a la vez» los deja entrar a otra, AC-29.9). Las comandas
    se quedan como están (regla dura 8) y las órdenes que se armaban se cierran sin sus ítems.
    Desde T-4.26 no hay solicitudes de entrada que terminar con ella (AC-33.11, eliminado)."""
    await servicio_orden.cerrar_ordenes_armando(sesion, [grupal.id])
    grupal.estado = "cerrada"
    grupal.fin = momento
    grupal.liberada_sin_pago = sin_pago  # AC-35.4: fuera de los promedios
    grupal.cerrada_por_personal_id = autor.personal_id
    grupal.cerrada_por_usuario_id = autor.usuario_id
    grupal.ultima_actividad_en = momento
    sesion.add(nueva_marca(grupal, paso, autor=autor))
    await sesion.flush()


async def mesa_limpia(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """«Mesa limpia» (AC-29.9, AC-28.2): termina la sesión y libera a la vez la mesa y a cada
    comensal; el siguiente grupo empieza una sesión nueva y no ve nada del anterior. Sólo sobre
    una mesa «pagada» sin comandas abiertas o atendidas, cuentas sin pagar, flotantes ni cargos
    sin responsable: si no, 409 `MESA_CON_PENDIENTES` con lo que falta en `detalles`
    (AC-29.10). Confirma."""
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        falta = await _lo_que_falta(sesion, grupal)
        if grupal.estado != "pagada" or not falta.vacio:
            raise ErrorCarta(
                "MESA_CON_PENDIENTES",
                _mensaje_de_lo_que_falta(falta),
                409,
                {"estado": grupal.estado, **falta.detalles()},
            )
        await _terminar(sesion, grupal, momento, autor, "mesa_limpia")
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar_y_avisar(sesion, sesion_id, None)


def _mensaje_de_lo_que_falta(falta: LoQueFalta) -> str:
    if falta.comandas:
        rondas = ", ".join(str(c["secuencia"]) for c in falta.comandas)
        return f"Falta servir la ronda {rondas}."
    if falta.flotantes:
        return "Hay una cuenta en la mesa: pásala antes de limpiar la mesa."
    if falta.cuentas_sin_pagar:
        return "Hay cuentas sin pagar."
    if falta.sin_responsable_centavos:
        return "Hay cargos sin responsable."
    return "La mesa todavía no está pagada."


async def liberar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    autor: AutorPersonal,
    *,
    con_cargos: bool = False,
    no_habia_nadie: bool = False,
    ahora: datetime | None = None,
) -> None:
    """Libera la mesa antes de «pagada» (AC-29.12). Sin cargos sin pagar la libera cualquiera
    («liberada sin cargos»). Con cargos sin pagar (consumo de cuentas no pagadas o sin
    responsable), sin `con_cargos` es 409 `CARGOS_SIN_PAGAR`; con `con_cargos` se cierra y queda
    «liberada sin pago verificado», fuera de los promedios (AC-35.4). El permiso
    `liberar_con_cargos` lo comprueba la ruta y, si actúa el personal, **otra vez aquí** con la
    mesa ya tomada (`permisos.exigir_tras_candado`, AC-36.8): si mientras la petición esperaba el
    dueño lo apagó, la persona dejó de ser capitán o la dieron de baja, 404 (403 si fue su aparato) y
    la mesa sigue como estaba. Una mesa pagada se termina con «mesa limpia» (409 `MESA_PAGADA`).
    Confirma.

    **Una ronda sin servir** (comanda `abierta` o `atendida`) también la detiene: 409
    `MESA_CON_PENDIENTES` con las comandas en `detalles`, como «mesa limpia» (code-review del PR 69).
    `con_cargos` la salta si hay consumo por cobrar. Si no se debe nada, sólo la salta el dueño, que
    puede todo (AC-36.6, decisión C1): el permiso del capitán es para «una mesa con cargos sin pagar»
    (AC-36.8), y sin ellos vale lo mismo que para un mesero.

    **«No había nadie»** (`no_habia_nadie`, AC-42.20, T-4.23): además de liberarla, marca la mesa
    (`marcar_mesa`) en la misma transacción, con quién y cuándo, hasta que el dueño la regrese:
    una mesa marcada pide la llave aun en la variante cómoda (AC-42.13)."""
    momento = _ahora(ahora)
    try:
        grupal = await _del_personal(sesion, restaurante_id, sesion_id, autor)
        if con_cargos and autor.personal_id is not None:
            await permisos.exigir_tras_candado(
                sesion, restaurante_id, autor.personal_id, "liberar_con_cargos"
            )
            # Esa relectura pudo esperar a quien movía el permiso: el aparato, otra vez (y la persona).
            if not await autor_activo(sesion, restaurante_id, autor):
                raise sesion_no_encontrada()
        if grupal.estado == "pagada":
            raise mesa_pagada()
        consumo = await servicio_orden.consumo_por_miembro(sesion, grupal.id)
        pagados = set(
            (
                await sesion.scalars(
                    select(MiembroSesion.id).where(
                        MiembroSesion.sesion_id == grupal.id, MiembroSesion.estado == "pagada"
                    )
                )
            ).all()
        )
        debe = consumo.sin_responsable_centavos + sum(
            c for m, c in consumo.por_miembro.items() if m not in pagados
        )
        if debe and not con_cargos:
            raise ErrorCarta(
                "CARGOS_SIN_PAGAR",
                "La mesa tiene consumo sin pagar; sólo quien tiene permiso la libera así.",
                409,
                {"sin_pagar_centavos": debe},
            )
        # El permiso del capitán es para consumo sin cobrar (AC-36.8): si la mesa no debe nada, no
        # salta la ronda que falta servir. El dueño puede todo (AC-36.6).
        sin_nada_que_permitir = autor.personal_id is not None and not debe
        if not con_cargos or sin_nada_que_permitir:
            sin_servir = await _comandas_sin_servir(sesion, grupal)
            if sin_servir:
                rondas = ", ".join(str(c["secuencia"]) for c in sin_servir)
                raise ErrorCarta(
                    "MESA_CON_PENDIENTES",
                    f"Falta servir la ronda {rondas}.",
                    409,
                    {"estado": grupal.estado, "comandas": sin_servir},
                )
        if debe:
            await _terminar(sesion, grupal, momento, autor, "liberada_con_cargos", sin_pago=True)
        else:
            await _terminar(sesion, grupal, momento, autor, "liberada_sin_cargos")
        if no_habia_nadie:
            await marcar_mesa(sesion, grupal.mesa_id, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar_y_avisar(sesion, sesion_id, None)


# ---------------------------------------------------------------------------
# La mesa marcada: «No había nadie» (AC-42.20, T-4.23, Spec 004)
# ---------------------------------------------------------------------------
#
# **Orden de candados** (protocolo de `app.services.orden`): marcar va **dentro** de «Liberar»,
# que ya tiene la sesión `FOR UPDATE`, y después toma la fila de la mesa con el `UPDATE`
# (`FOR NO KEY UPDATE`): sesión → mesa, el mismo orden que `llaves.dar_del_personal`. Regresar
# sólo toma la mesa. La ventana de la variante cómoda lee la marca sin candado al empezar y la
# **vuelve a leer** después del candado de la sesión (`entrada._mesa_marcada`): quien esperaba la
# sesión que «Liberar» cerraba ve la marca ya confirmada y pide la llave
# (`tests/integration/test_entrada_personal_carreras.py`).


async def marcar_mesa(
    sesion: AsyncSession, mesa_id: UUID, momento: datetime, autor: AutorPersonal
) -> None:
    """Marca la mesa con quién y cuándo (`ck_mesa_marcada`: un autor y su hora). Una mesa ya
    marcada queda con la marca más reciente. No confirma: va en la transacción de «Liberar»."""
    await sesion.execute(
        update(Mesa)
        .where(Mesa.id == mesa_id)
        .values(
            marcada_en=momento,
            marcada_por_personal_id=autor.personal_id,
            marcada_por_usuario_id=autor.usuario_id,
        )
        .execution_options(synchronize_session=False)
    )


async def regresar_mesa(
    sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID, autor: AutorPersonal
) -> None:
    """El dueño regresa una mesa marcada (AC-42.20): vuelve a admitir la ventana de la variante
    cómoda. Sólo el dueño (`permisos.ROLES_DUENO`: lo exige la ruta y otra vez aquí, después del
    candado de la mesa, con `entrada.autor_activo`); una persona del personal nunca. Mesa de otro
    restaurante o de baja: 404. Regresar una mesa sin marca no hace nada. Confirma."""
    if autor.personal_id is not None:
        raise ValueError("Sólo el dueño regresa una mesa marcada.")
    try:
        mesa = await sesion.scalar(
            select(Mesa)
            .where(
                Mesa.id == mesa_id,
                Mesa.restaurante_id == restaurante_id,
                Mesa.activa.is_(True),
            )
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        if mesa is None or not await autor_activo(sesion, restaurante_id, autor):
            raise sesion_no_encontrada()
        if mesa.marcada_en is None:
            await sesion.rollback()
            return
        mesa.marcada_en = None
        mesa.marcada_por_personal_id = None
        mesa.marcada_por_usuario_id = None
        await sesion.flush()
    except BaseException:
        await sesion.rollback()
        raise
    # Sin `cache_estados.invalidar`: la marca no está en lo que ve el comensal (sólo el piso, que
    # se relee con el aviso de `tr_aviso_mesa`).
    await sesion.commit()


# ---------------------------------------------------------------------------
# Cuenta del comensal (AC-29.6, AC-37.6)
# ---------------------------------------------------------------------------


_ESTADO_CUENTA = {"activo": "pidiendo", "desconectado": "pidiendo"}


@dataclass(frozen=True)
class _Nombres:
    """El autor de cada acción como lo lee quien la va a ver: el único sitio donde un autor recibe
    su nombre. El personal, con el que tiene en el restaurante; el operador, con el
    `nombre_display` de su cuenta, salvo para el comensal, a quien le sale siempre «El encargado»
    (AC-29.17), también si su cuenta no tiene nombre."""

    personas: dict[UUID, str]
    usuarios: dict[UUID, str | None]
    para_el_comensal: bool

    def autor(
        self, tipo: str, *, personal_id: UUID | None, usuario_id: UUID | None
    ) -> dict[str, Any]:
        if tipo == "personal":
            nombre = self.personas.get(personal_id) if personal_id else None
            return {"tipo": tipo, "nombre": nombre}
        if tipo == "operador":
            if self.para_el_comensal:
                return {"tipo": tipo, "nombre": EL_ENCARGADO}
            nombre = self.usuarios.get(usuario_id) if usuario_id else None
            return {"tipo": tipo, "nombre": nombre}
        return {"tipo": tipo}

    def de_la_marca(self, marca: MarcaCiclo) -> dict[str, Any]:
        return self.autor(
            marca.autor, personal_id=marca.autor_personal_id, usuario_id=marca.autor_usuario_id
        )

    def de_la_cancelacion(self, item: ItemOrden) -> dict[str, Any]:
        tipo = (
            "personal"
            if item.cancelado_por_personal_id is not None
            else "operador"
            if item.cancelado_por_usuario_id is not None
            else "sistema"
        )
        return self.autor(
            tipo,
            personal_id=item.cancelado_por_personal_id,
            usuario_id=item.cancelado_por_usuario_id,
        )


async def _nombres(
    sesion: AsyncSession,
    marcas: Sequence[MarcaCiclo],
    filas: Sequence[ItemOrden] = (),
    *,
    para_el_comensal: bool = False,
) -> _Nombres:
    """Los nombres de quien aparece en las marcas y de quien canceló alguno de los ítems. Para el
    comensal, el de los operadores ni se lee de la base."""
    ids_p = {m.autor_personal_id for m in marcas if m.autor_personal_id}
    ids_p |= {i.cancelado_por_personal_id for i in filas if i.cancelado_por_personal_id}
    ids_u = {m.autor_usuario_id for m in marcas if m.autor_usuario_id}
    ids_u |= {i.cancelado_por_usuario_id for i in filas if i.cancelado_por_usuario_id}
    personas: dict[UUID, str] = {}
    if ids_p:
        filas_p = await sesion.execute(
            select(PersonalRestaurante.id, PersonalRestaurante.nombre).where(
                PersonalRestaurante.id.in_(ids_p)
            )
        )
        personas = {pid: nombre for pid, nombre in filas_p.all()}
    usuarios: dict[UUID, str | None] = {}
    if ids_u and not para_el_comensal:
        filas_u = await sesion.execute(
            select(Usuario.id, Usuario.nombre_display).where(Usuario.id.in_(ids_u))
        )
        usuarios = {uid: visible for uid, visible in filas_u.all()}
    return _Nombres(personas, usuarios, para_el_comensal)


async def _marcas(sesion: AsyncSession, sesion_id: UUID) -> list[MarcaCiclo]:
    """Las marcas de la sesión por hora; las de una misma transacción (misma hora de la base)
    en el orden del ciclo (`PASOS_CICLO`): cerrar la última cuenta antes que la mesa."""
    marcas = (
        await sesion.scalars(select(MarcaCiclo).where(MarcaCiclo.sesion_id == sesion_id))
    ).all()
    return sorted(marcas, key=lambda m: (m.ocurrido_en, PASOS_CICLO.index(m.paso), str(m.id)))


async def _de_este_restaurante(sesion: AsyncSession, sesion_id: UUID, restaurante_id: UUID) -> None:
    """404 `SESION_NO_ENCONTRADA` si la sesión no existe o es de otro restaurante (regla dura 6;
    ronda de revisión de T-3.8, B2)."""
    propia = await sesion.scalar(
        select(SesionGrupal.id).where(
            SesionGrupal.id == sesion_id, SesionGrupal.restaurante_id == restaurante_id
        )
    )
    if propia is None:
        raise sesion_no_encontrada()


async def cuentas_de_la_sesion(
    sesion: AsyncSession, sesion_id: UUID, *, restaurante_id: UUID
) -> dict[UUID, CuentaComensal]:
    """La cuenta de cada comensal no retirado de la sesión: partidas de las que responde
    (también las canceladas por el personal, con quién y cuándo, AC-31.5), consumo en centavos
    sobre el reparto, propina y total a cobrar (AC-37.6), y quién cerró y validó. Para el detalle
    de la mesa del personal (T-3.4, T-3.11); `restaurante_id` sale del token: con una sesión de
    otro restaurante, 404. Una cuenta que no cabe en el contrato no se lista (y se registra) en
    vez de tumbar la de todos (A1). Sólo lectura: para una foto coherente, quien llama ya tiene
    el candado de la sesión."""
    await _de_este_restaurante(sesion, sesion_id, restaurante_id)
    return await _cuentas(sesion, sesion_id)


async def _cuenta_del_comensal(
    sesion: AsyncSession, sesion_id: UUID, miembro_id: UUID
) -> CuentaComensal:
    """La cuenta como la lee su dueño: todo lo que va a `/p/cuenta*` sale de aquí, con el
    operador como «El encargado» (AC-29.17) y sin las notas para la cocina de lo que pidió otra
    persona, que le llegan si se quedó con su cuenta (T-4.52)."""
    cuentas = await _cuentas(sesion, sesion_id, solo=miembro_id, para_el_comensal=True)
    return cuentas[miembro_id]


async def _cuentas(
    sesion: AsyncSession,
    sesion_id: UUID,
    *,
    solo: UUID | None = None,
    para_el_comensal: bool = False,
) -> dict[UUID, CuentaComensal]:
    """`cuentas_de_la_sesion` sin comprobar el restaurante (quien llama ya lo hizo). Con `solo`,
    sólo esa cuenta, y si no cabe en el contrato, 422 `TOTAL_FUERA_DE_RANGO`. Lo que va al
    comensal se pide por `_cuenta_del_comensal`."""
    consumo = await servicio_orden.consumo_por_miembro(sesion, sesion_id)
    miembros = (
        await sesion.scalars(
            select(MiembroSesion)
            .where(MiembroSesion.sesion_id == sesion_id, MiembroSesion.estado != "retirado")
            .order_by(MiembroSesion.unido_en, MiembroSesion.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    if solo is not None:
        miembros = [m for m in miembros if m.id == solo]
    ids = [m.id for m in miembros]
    filas = (
        (
            await sesion.execute(
                select(ItemOrden, Platillo.nombre, Comanda.secuencia)
                .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
                .join(Platillo, Platillo.id == ItemOrden.platillo_id)
                # La ronda (AC-12.7): una orden va como mucho en una comanda, y en ninguna
                # mientras siga sin enviar.
                .outerjoin(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
                .outerjoin(Comanda, Comanda.id == ComandaOrden.comanda_id)
                .where(
                    OrdenPersonal.sesion_id == sesion_id,
                    OrdenPersonal.estado.in_(ESTADOS_ORDEN_CON_CARGOS),
                    ItemOrden.id.in_(
                        select(RepartoCargo.item_id).where(RepartoCargo.miembro_id.in_(ids))
                    ),
                )
                .order_by(*como_se_agregaron())
            )
        ).all()
        if ids
        else []
    )
    repartos: dict[UUID, list[RepartoCargo]] = defaultdict(list)
    if filas:
        for fila in (
            await sesion.scalars(
                select(RepartoCargo)
                .where(RepartoCargo.item_id.in_([i.id for i, _, _ in filas]))
                .order_by(RepartoCargo.item_id, RepartoCargo.posicion, RepartoCargo.id)
            )
        ).all():
            repartos[fila.item_id].append(fila)
    marcas = await _marcas(sesion, sesion_id)
    nombres = await _nombres(
        sesion, marcas, [i for i, _, _ in filas], para_el_comensal=para_el_comensal
    )

    ultima: dict[tuple[str, UUID], MarcaCiclo] = {}
    for marca in marcas:  # en orden: la última de cada paso y cuenta queda
        if marca.miembro_id is not None:
            ultima[(marca.paso, marca.miembro_id)] = marca

    def accion(paso: str, miembro_id: UUID, en: datetime | None) -> dict[str, Any] | None:
        if en is None:
            return None
        marca = ultima.get((paso, miembro_id))
        por = nombres.de_la_marca(marca) if marca is not None else {"tipo": "sistema"}
        return {"en": en, "por": por}

    partidas: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
    for item, nombre, ronda in filas:
        # «Soy alérgica al limón» es de quien lo escribió: para pagar su platillo no hace falta.
        con_nota = not para_el_comensal or item.pedido_por_miembro_id == solo
        filas_cargo = repartos.get(item.id, [])
        subtotal = servicio_orden.a_centavos(item.subtotal)
        importes = servicio_orden.repartir(
            subtotal, [(r.posicion, r.parte_pb) for r in filas_cargo]
        )
        cancelada = None
        if item.estado == "cancelado_personal" and item.cancelado_en is not None:
            cancelada = {"en": item.cancelado_en, "por": nombres.de_la_cancelacion(item)}
        partida = {
            "item_id": item.id,
            "platillo_id": item.platillo_id,
            "nombre": nombre,
            "cantidad": item.cantidad,
            "notas": item.notas if con_nota else None,
            "precio_unitario": item.precio_unitario,
            "subtotal_centavos": subtotal,
            "pidio": item.pedido_por_miembro_id,
            "ronda": ronda,
            "origen": item.origen,
            "estado": item.estado,
            "cancelada": cancelada,
            "responde": [
                {"miembro_id": r.miembro_id, "parte_pb": r.parte_pb, "importe_centavos": imp}
                for r, imp in zip(filas_cargo, importes, strict=True)
            ],
        }
        for r in filas_cargo:
            if r.miembro_id in ids:
                partidas[r.miembro_id].append(partida)

    cuentas: dict[UUID, CuentaComensal] = {}
    for m in miembros:
        estado = _ESTADO_CUENTA.get(m.estado, m.estado)
        consumo_m = consumo.por_miembro.get(m.id, 0)
        # Mientras la cuenta está abierta nadie ve propina (lectura 1 de la Spec 001, AC-37.6).
        propina = m.propina_centavos if estado in ESTADOS_CUENTA_CERRADA else None
        total = consumo_m + (propina or 0)
        if total > TOPE_TOTAL_CENTAVOS:  # sólo con datos de antes del tope de la orden (A1)
            if solo is not None:
                raise total_fuera_de_rango()
            log.warning(
                "cuenta fuera del tope: no se lista", extra={"codigo": "TOTAL_FUERA_DE_RANGO"}
            )
            continue
        cuentas[m.id] = CuentaComensal.model_validate(
            {
                "miembro_id": m.id,
                "estado": estado,
                "partidas": partidas.get(m.id, []),
                "consumo_centavos": consumo_m,
                "propina_centavos": propina,
                "total_a_cobrar_centavos": total,
                "cerrada": accion("cuenta_cerrada_comensal", m.id, m.cuenta_cerrada_en),
                "aviso_pagado_en": m.aviso_pagado_en,
                "pago_validado": accion("pago_validado", m.id, m.pago_validado_en),
            }
        )
    return cuentas


@dataclass(frozen=True)
class MiCuenta:
    cuenta: CuentaComensal
    etag: str


async def mi_cuenta(sesion: AsyncSession, invitado: Invitado) -> MiCuenta:
    """`GET /p/cuenta` (AC-29.6): la cuenta del comensal con su `ETag`. Los miembros conservan
    el acceso con la mesa en «cuenta cerrada» o «pagada» (AC-29.5). 410 con la mesa ya limpia o
    liberada (AC-28.2); 403 `FUERA_DE_LA_MESA` si el personal lo quitó; 401 si el token no es
    de un miembro de la sesión. Sólo lectura, sin candados."""
    grupal = await sesion.scalar(
        select(SesionGrupal)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.id == invitado.sesion_id,
            SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
            Mesa.activa.is_(True),
            Restaurante.activo.is_(True),
        )
    )
    if grupal is None:
        raise servicio_sesion.sesion_cerrada()
    if grupal.restaurante_id != invitado.restaurante_id:
        raise servicio_sesion.credencial_ajena()
    estado = await sesion.scalar(
        select(MiembroSesion.estado).where(
            MiembroSesion.id == invitado.miembro_id, MiembroSesion.sesion_id == grupal.id
        )
    )
    if estado is None:
        raise servicio_sesion.credencial_ajena()
    if estado == "retirado":
        raise servicio_orden.fuera_de_la_mesa()
    cuenta = await _cuenta_del_comensal(sesion, grupal.id, invitado.miembro_id)
    return MiCuenta(cuenta, etag_de(cuenta))


def etag_de(cuenta: CuentaComensal) -> str:
    digesto = hashlib.sha256(cuenta.model_dump_json().encode()).hexdigest()
    return f'"{digesto[:32]}"'


# ---------------------------------------------------------------------------
# Historial y tiempos de la mesa (AC-35.1 – AC-35.4)
# ---------------------------------------------------------------------------


async def historial(
    sesion: AsyncSession, sesion_id: UUID, *, restaurante_id: UUID
) -> list[MarcaTiempo]:
    """Los pasos del ciclo con hora y autor, del más viejo al más nuevo (AC-35.1, AC-35.2), sin
    nada del comensal (AC-35.5). Para el detalle de la mesa del personal (T-3.4, T-3.11); 404 con
    una sesión de otro restaurante."""
    await _de_este_restaurante(sesion, sesion_id, restaurante_id)
    marcas = await _marcas(sesion, sesion_id)
    nombres = await _nombres(sesion, marcas)
    return [
        MarcaTiempo.model_validate(
            {
                "paso": m.paso,
                "ocurrido_en": m.ocurrido_en,
                "autor": nombres.de_la_marca(m),
                "miembro_id": m.miembro_id,
                "comanda_id": m.comanda_id,
            }
        )
        for m in marcas
    ]


@dataclass(frozen=True)
class TiemposMesa:
    """Las medidas de AC-35.3. `None` donde falta un paso. `en_promedios` es falso si la mesa
    se liberó con cargos sin pagar (AC-35.4: no distorsiona los promedios). «Checkout a limpia»
    = cobro + preparación."""

    total: timedelta | None
    consumo: timedelta | None
    cobro: timedelta | None
    preparacion: timedelta | None
    en_promedios: bool

    @property
    def checkout_a_limpia(self) -> timedelta | None:
        if self.cobro is None or self.preparacion is None:
            return None
        return self.cobro + self.preparacion


def tiempos(pasos: Sequence[tuple[str, datetime]]) -> TiemposMesa:
    """Las medidas de una mesa desde sus marcas `(paso, hora)` en orden (AC-35.3): total (primer
    escaneo a limpia), consumo (primer escaneo a cuenta cerrada), cobro (cuenta cerrada a
    pagada) y preparación (pagada a limpia). La «cuenta cerrada» que cuenta es la **última**
    (la definitiva tras reabrir, AC-35.2)."""
    ultima: dict[str, datetime] = {}
    primera: dict[str, datetime] = {}
    for paso, hora in pasos:
        ultima[paso] = hora
        primera.setdefault(paso, hora)

    def entre(desde: datetime | None, hasta: datetime | None) -> timedelta | None:
        return hasta - desde if desde is not None and hasta is not None else None

    inicio = primera.get("primer_escaneo")
    cierre = ultima.get("cuenta_cerrada_mesa")
    pagada = ultima.get("mesa_pagada")
    limpia = ultima.get("mesa_limpia")
    return TiemposMesa(
        total=entre(inicio, limpia),
        consumo=entre(inicio, cierre),
        cobro=entre(cierre, pagada),
        preparacion=entre(pagada, limpia),
        en_promedios="liberada_con_cargos" not in ultima,
    )


async def tiempos_de_la_mesa(
    sesion: AsyncSession, sesion_id: UUID, *, restaurante_id: UUID
) -> TiemposMesa:
    """`tiempos` sobre las marcas guardadas de la sesión; 404 con una de otro restaurante."""
    await _de_este_restaurante(sesion, sesion_id, restaurante_id)
    return tiempos([(m.paso, m.ocurrido_en) for m in await _marcas(sesion, sesion_id)])


__all__ = [
    "AutorPersonal",
    "avisar_pago",
    "cambiar_mi_propina",
    "cerrar_cuenta_de_comensal",
    "cerrar_cuentas_de_la_mesa",
    "cerrar_mi_cuenta",
    "cuentas_de_la_sesion",
    "historial",
    "liberar",
    "mesa_limpia",
    "mi_cuenta",
    "reabrir_cuenta",
    "reabrir_mesa",
    "tiempos",
    "tiempos_de_la_mesa",
    "validar_pago",
]
