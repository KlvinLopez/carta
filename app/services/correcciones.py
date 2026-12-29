"""El personal corrige la mesa (T-3.11; Spec 001 US-31) y un comensal se queda con la cuenta de
quien ya no está (T-4.52). Sin FastAPI (regla dura 2).

Cuatro correcciones del personal, todas sobre la sesión que la persona está viendo
(`ciclo._del_personal`: 404 si es de otro restaurante, 409 `SESION_NO_VIGENTE` si ya no es la viva) y bajo su `FOR UPDATE`
(protocolo de candados de `app.services.orden`), con su marca en `marca_ciclo`:

- **Quitar a un comensal** (AC-31.1, AC-31.2): sólo si no responde por ningún platillo vigente de
  una comanda. Pierde el acceso (`retirado`: su línea recibe `fin`), se descarta lo que no llegó a
  la cocina (su orden confirmada y sin enviar vuelve a `armando`, como al salir de la mesa, y los
  ítems vigentes de su orden que se arma se borran) y queda su registro (regla dura 9). Con
  platillos en una comanda que la cocina no empezó, 409 `CARGOS_POR_CANCELAR` con esos ítems
  (se ofrece cancelarlos primero); con cargos validados, 409 `CARGOS_VALIDADOS` (se ofrece pasar
  su cuenta o dejarla en la mesa).
- **Dejar su cuenta en la mesa** (AC-31.8; hasta T-4.32 se llamaba «Perdió su lugar»): su cuenta
  queda `flotante`, sigue contando y detiene «cuenta cerrada», «mesa limpia» y que cada comensal
  cierre la suya (AC-31.13), hasta que se pasa o alguien de la mesa se queda con ella. Exige que
  responda por algún platillo de una comanda (sin nada, se le quita: 409 `SIN_CARGOS`).
- **Cancelar un ítem** (AC-31.5): sólo uno vigente de una comanda `abierta`. Queda
  `cancelado_personal` con quién y cuándo (no desaparece; INV-3 ajustada, la base comprueba que
  la cocina no empezó); con la comanda ya atendida o servida, 409 `COCINA_YA_EMPEZO`. Un ítem
  que todavía no está en ninguna comanda no se cancela aquí (409 `ITEM_SIN_COMANDA`: el comensal
  lo quita él mismo o el personal manda la ronda). Si con esto la comanda se queda sin ningún
  ítem vigente pasa a `cancelada` (estado terminal: no detiene «mesa limpia», regla dura 8).
- **Pasar la cuenta** (AC-31.7): mueve todo el reparto del origen al destino sin pedirle
  aceptación, deja un `movimiento_cargo` por ítem con quién lo hizo, retira al origen y avisa al
  destino (su `ETag` cambia: `sesion.etag_del_miembro` lleva la huella de su cuenta).

Y una del comensal, sobre su propia mesa (`ciclo._del_comensal`, con el plazo de candado del
comensal): **«Yo pago la de Ana»** (`tomar_cuenta`, AC-31.14 a AC-31.16), sólo sobre una cuenta que
quedó en la mesa. Mueve la cuenta con la misma función que «pasar la cuenta»
(`_mover_la_cuenta`).

**Por qué no hay una migración con los tres controles de la nota de T-3.1** (decisión de esta
tarea, fila de 04 §11): (1) borrar un ítem cancelado: sólo se cancela un ítem de una comanda, y
su orden está `enviada`; ninguna ruta devuelve una orden `enviada` a `armando` (las tres que
desbloquean filtran `estado = 'confirmada'`), así que la base ya lo impide con INV-3 (orden
bloqueada; `test_un_item_cancelado_no_se_borra`); (2) y (3) el reparto: en la v1 sólo nace al
agregar (una fila al 100 %, `posicion` 1) y «pasar la cuenta» sólo cambia `miembro_id` (fusiona
partes si el destino ya respondía por el ítem), así que suma y posiciones no cambian; si algún
día pasa del 100 %, `orden.consumo_por_miembro` responde 409 `REPARTO_INCONSISTENTE` en vez de
cobrar mal. Los traspasos con partes (US-32, v1.1) llevan esos controles a la base.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import (
    Comanda,
    ComandaOrden,
    EstadoComanda,
    ItemOrden,
    MarcaCiclo,
    MiembroSesion,
    MovimientoCargo,
    OrdenPersonal,
    RepartoCargo,
    SesionGrupal,
)
from app.schemas.ciclo import CuentaComensal
from app.services import ciclo
from app.services import orden as servicio_orden
from app.services import sesion as servicio_sesion
from app.services.como_se_agregaron import lugar_en_la_lista
from app.services.entrada import AutorPersonal
from app.services.estado_mesa import evaluar_mesa
from app.services.marcas import nueva_marca

ESTADOS_MIEMBRO_PIDE = servicio_orden.ESTADOS_MIEMBRO_PIDE  # `activo`, `desconectado`
ESTADOS_COMANDA_EMPEZADA = ("atendida", "servida")
PARTE_COMPLETA_PB = 10000


# ---------------------------------------------------------------------------
# Errores (envoltura de 04_API_Spec §1.2)
# ---------------------------------------------------------------------------


def _cuenta_cerrada() -> ErrorCarta:
    return ErrorCarta(
        "CUENTA_CERRADA",
        "Ese comensal ya cerró su cuenta: reábrela antes de corregirla.",
        409,
    )


def _item_no_encontrado() -> ErrorCarta:
    return ErrorCarta("ITEM_NO_ENCONTRADO", "No encontramos ese platillo en la mesa.", 404)


# ---------------------------------------------------------------------------
# Lo que el comensal tiene en la cocina
# ---------------------------------------------------------------------------


async def _en_comandas(sesion: AsyncSession, miembro_id: UUID) -> dict[str, list[UUID]]:
    """Los ítems vigentes de los que responde en alguna comanda, por estado de la comanda. Lee
    las comandas con `FOR SHARE` (como `entrada._lo_que_impide_salir`): si alguien la está
    atendiendo, esto espera y decide con el estado final. Los candados van por `id`; lo que
    devuelve, como se agregó (T-4.132)."""
    filas = (
        await sesion.execute(
            select(ItemOrden.id, ItemOrden.agregado_en, Comanda.estado)
            .join(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
            .join(Comanda, Comanda.id == ComandaOrden.comanda_id)
            .join(RepartoCargo, RepartoCargo.item_id == ItemOrden.id)
            .where(RepartoCargo.miembro_id == miembro_id, ItemOrden.estado == "vigente")
            .order_by(ItemOrden.id)
            .with_for_update(read=True, of=Comanda)
            .execution_options(populate_existing=True)
        )
    ).all()
    por_estado: dict[str, list[UUID]] = defaultdict(list)
    for item_id, _, estado in sorted(filas, key=lambda f: lugar_en_la_lista(f[1], f[0])):
        por_estado[str(getattr(estado, "value", estado))].append(item_id)
    return por_estado


async def _descartar_lo_no_enviado(
    sesion: AsyncSession, grupal: SesionGrupal, miembro_id: UUID
) -> None:
    """Lo que no llegó a la cocina se descarta (AC-31.1): su orden confirmada y sin enviar vuelve a
    `armando` (como `entrada.salir`) y los ítems vigentes de la orden que se arma se borran; la
    orden queda `cerrada`. Una orden `enviada` no se toca: son cargos de una comanda."""
    await sesion.execute(
        update(OrdenPersonal)
        .where(
            OrdenPersonal.miembro_id == miembro_id,
            OrdenPersonal.sesion_id == grupal.id,
            OrdenPersonal.estado == "confirmada",
        )
        .values(estado="armando", bloqueada=False, confirmada_en=None)
        .execution_options(synchronize_session=False)
    )
    viva = await servicio_orden.orden_viva(sesion, miembro_id)  # `FOR UPDATE`
    if viva is None or viva.estado != "armando":
        return
    await sesion.execute(
        delete(ItemOrden)
        .where(ItemOrden.orden_id == viva.id, ItemOrden.estado == "vigente")
        .execution_options(synchronize_session=False)
    )
    viva.estado = "cerrada"
    viva.bloqueada = True  # en la misma sentencia (`ck_orden_bloqueada_coherente`)
    await sesion.flush()


async def _miembro_que_pide(
    sesion: AsyncSession, grupal: SesionGrupal, miembro_id: UUID
) -> MiembroSesion:
    """El comensal en la mesa y pidiendo: 404 si no es de la sesión, 409
    `COMENSAL_FUERA_DE_LA_MESA` si ya salió o está flotante, 409 `PAGO_YA_VALIDADO` si ya pagó
    (esa cuenta no se reabre, AC-29.11) y 409 `CUENTA_CERRADA` si la cerró (se reabre antes)."""
    miembro = await ciclo._miembro_del_personal(sesion, grupal, miembro_id)
    if miembro.estado == "pagada":
        raise ciclo.pago_ya_validado()
    if miembro.estado not in ESTADOS_MIEMBRO_PIDE:
        raise _cuenta_cerrada()
    return miembro


async def _despues(
    sesion: AsyncSession, grupal: SesionGrupal, momento: datetime, autor: AutorPersonal | None
) -> None:
    """Lo que cambia quién está en la mesa puede completar la ronda (sale la comanda de los
    demás) y hacer avanzar la mesa (AC-29.4), en la misma transacción. `autor=None`: lo hizo un
    comensal."""
    grupal.ultima_actividad_en = momento
    await sesion.flush()
    await servicio_orden.enviar_si_todos_listos(sesion, grupal, ahora=momento, autor=autor)
    await evaluar_mesa(sesion, grupal, momento, autor)


async def _confirmar(sesion: AsyncSession, sesion_id: UUID) -> None:
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)


# ---------------------------------------------------------------------------
# Quitar a un comensal (AC-31.1, AC-31.2)
# ---------------------------------------------------------------------------


async def quitar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    miembro_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """Quita de la mesa a un comensal que no responde por nada de la cocina (AC-31.1): queda
    `retirado` (pierde el acceso; su línea recibe `fin`), su registro se conserva y «n de m
    listos» se recalcula sin él. Quitar a quien ya salió no hace nada. Confirma."""
    momento = ciclo._ahora(ahora)
    try:
        grupal = await ciclo._del_personal(sesion, restaurante_id, sesion_id, autor)
        visto = await ciclo._miembro(sesion, grupal.id, miembro_id)
        if visto is not None and visto.estado == "retirado":
            await sesion.rollback()
            return
        miembro = await _miembro_que_pide(sesion, grupal, miembro_id)
        cocina = await _en_comandas(sesion, miembro.id)
        validados = [i for e in ESTADOS_COMANDA_EMPEZADA for i in cocina.get(e, [])]
        if validados:
            raise ErrorCarta(
                "CARGOS_VALIDADOS",
                "Tiene platillos que la cocina ya hizo: pasa su cuenta o usa «Dejar su cuenta en "
                "la mesa».",
                409,
                {"opciones": ["pasar_cuenta", "flotante"], "items": [str(i) for i in validados]},
            )
        por_cancelar = cocina.get("abierta", [])
        if por_cancelar:
            raise ErrorCarta(
                "CARGOS_POR_CANCELAR",
                "Tiene platillos que la cocina aún no empieza: cancélalos antes de quitarlo.",
                409,
                {"opciones": ["cancelar"], "items": [str(i) for i in por_cancelar]},
            )
        await _descartar_lo_no_enviado(sesion, grupal, miembro.id)
        miembro.estado = "retirado"
        miembro.retirado_en = momento
        sesion.add(nueva_marca(grupal, "comensal_retirado", autor=autor, miembro_id=miembro.id))
        await _despues(sesion, grupal, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar(sesion, sesion_id)


# ---------------------------------------------------------------------------
# Perdió su lugar (AC-31.8)
# ---------------------------------------------------------------------------


async def perdio_su_lugar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    miembro_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """La cuenta del comensal queda `flotante` (AC-31.8): sigue contando y la mesa no llega a
    «cuenta cerrada» ni a «mesa limpia» hasta que el personal la pasa o alguien de la mesa se queda
    con ella (T-4.52); si todo lo suyo cuesta $0, sale de la mesa en este mismo paso. Deja un
    movimiento por cargo. Sin platillos en ninguna comanda, 409 `SIN_CARGOS` (se le quita).
    Confirma."""
    momento = ciclo._ahora(ahora)
    try:
        grupal = await ciclo._del_personal(sesion, restaurante_id, sesion_id, autor)
        miembro = await _miembro_que_pide(sesion, grupal, miembro_id)
        cocina = await _en_comandas(sesion, miembro.id)
        cargos = sorted({i for items in cocina.values() for i in items})
        if not cargos:
            raise ErrorCarta(
                "SIN_CARGOS",
                "Ese comensal no tiene platillos en la cocina: quítalo de la mesa.",
                409,
                {"opciones": ["quitar"]},
            )
        await _descartar_lo_no_enviado(sesion, grupal, miembro.id)
        miembro.estado = "flotante"
        sesion.add_all(
            MovimientoCargo(
                sesion_id=grupal.id,
                item_id=item_id,
                tipo="flotante",
                de_miembro_id=miembro.id,
                propuesto_por_personal_id=autor.personal_id,
                propuesto_por_usuario_id=autor.usuario_id,
            )
            for item_id in cargos
        )
        sesion.add(nueva_marca(grupal, "comensal_flotante", autor=autor, miembro_id=miembro.id))
        await _despues(sesion, grupal, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar(sesion, sesion_id)


# ---------------------------------------------------------------------------
# Cancelar un ítem (AC-31.5)
# ---------------------------------------------------------------------------


async def cancelar_item(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    item_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """Cancela un ítem de una comanda que la cocina no empezó (AC-31.5): queda
    «cancelado por el personal» con quién y cuándo, deja de sumar a la cuenta y la comanda baja
    su total estimado. Cancelarlo otra vez no hace nada. 404 si el ítem no es de la sesión; 409
    `PAGO_YA_VALIDADO` o `CUENTA_CERRADA` si quien responde por él ya pagó o cerró su cuenta; 409
    `COCINA_YA_EMPEZO` con la comanda atendida, servida o cancelada; 409 `ITEM_SIN_COMANDA` si
    todavía no está en ninguna. Confirma."""
    momento = ciclo._ahora(ahora)
    try:
        grupal = await ciclo._del_personal(sesion, restaurante_id, sesion_id, autor)
        fila = (
            await sesion.execute(
                select(ItemOrden, OrdenPersonal.miembro_id)
                .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
                .where(ItemOrden.id == item_id, OrdenPersonal.sesion_id == grupal.id)
                .with_for_update(of=ItemOrden)
                .execution_options(populate_existing=True)
            )
        ).first()
        if fila is None:
            raise _item_no_encontrado()
        item, pidio = fila
        if item.estado == "cancelado_personal":
            await sesion.rollback()
            return
        # Ronda de revisión, A1: una cuenta pagada no cambia (AC-29.11) y una cerrada se reabre
        # antes de corregirla, como en `quitar`. Manda quien responde por el cargo (tras pasar
        # la cuenta, el destino), leído bajo el `FOR UPDATE` de la sesión.
        responden = set(
            (
                await sesion.scalars(
                    select(MiembroSesion.estado)
                    .join(RepartoCargo, RepartoCargo.miembro_id == MiembroSesion.id)
                    .where(RepartoCargo.item_id == item.id)
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        if "pagada" in responden:
            raise ciclo.pago_ya_validado()
        if "cuenta_cerrada" in responden:
            raise _cuenta_cerrada()
        comanda = await sesion.scalar(
            select(Comanda)
            .join(ComandaOrden, ComandaOrden.comanda_id == Comanda.id)
            .where(ComandaOrden.orden_id == item.orden_id)
            .with_for_update(of=Comanda)
            .execution_options(populate_existing=True)
        )
        if comanda is None:
            raise ErrorCarta(
                "ITEM_SIN_COMANDA",
                "Ese platillo todavía no llega a la cocina: el comensal puede quitarlo.",
                409,
            )
        if str(getattr(comanda.estado, "value", comanda.estado)) != "abierta":
            raise ErrorCarta(
                "COCINA_YA_EMPEZO",
                "La cocina ya empezó esa ronda: ya no se puede cancelar.",
                409,
                {"comanda": {"id": str(comanda.id), "secuencia": comanda.secuencia}},
            )
        item.estado = "cancelado_personal"
        item.cancelado_en = momento
        item.cancelado_por_personal_id = autor.personal_id
        item.cancelado_por_usuario_id = autor.usuario_id
        restante: Decimal = comanda.total_estimado - item.subtotal
        comanda.total_estimado = max(restante, Decimal("0"))
        sesion.add(
            nueva_marca(
                grupal, "item_cancelado", autor=autor, miembro_id=pidio, comanda_id=comanda.id
            )
        )
        await sesion.flush()
        # Cuántos comensales siguen con algo vigente en la comanda (`num_comensales` cuenta las
        # órdenes con ítems, como al crearla en `orden._crear_comanda`; microrronda C2).
        quedan = await sesion.scalar(
            select(func.count(func.distinct(ItemOrden.orden_id)))
            .join(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
            .where(ComandaOrden.comanda_id == comanda.id, ItemOrden.estado == "vigente")
        )
        if quedan:
            comanda.num_comensales = int(quedan)
        else:  # la ronda entera se canceló: estado terminal (regla dura 8)
            comanda.estado = EstadoComanda.cancelada
        grupal.ultima_actividad_en = momento
        # Si era lo último que debía una cuenta que quedó en la mesa, esa cuenta sale sola y la
        # mesa puede avanzar (T-4.52).
        await evaluar_mesa(sesion, grupal, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar(sesion, sesion_id)


# ---------------------------------------------------------------------------
# Mover una cuenta completa (AC-31.7, AC-31.14)
# ---------------------------------------------------------------------------


async def _mover_la_cuenta(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    origen: MiembroSesion,
    destino: MiembroSesion,
    momento: datetime,
    autor: AutorPersonal | None,
) -> None:
    """Todo lo que debe `origen` pasa a `destino` y `origen` sale de la mesa. **Es el único sitio
    que mueve una cuenta**: lo usan «pasar la cuenta» (el personal, con `autor`) y «Yo pago la de
    Ana» (`autor=None`: lo pidió el propio `destino`), que antes deciden quién puede. Exige el
    `FOR UPDATE` de la sesión y las dos filas leídas después de tomarlo; no confirma.

    Cambia de responsable cada fila del reparto, también las de platillos cancelados (se ven en
    la cuenta y suman 0), con un `movimiento_cargo` por ítem; ni el precio, ni quién lo pidió, ni
    la comanda se tocan. Lo que el origen no mandó a la cocina se descarta. 422
    `TOTAL_FUERA_DE_RANGO` si la cuenta del destino pasaría del tope. Después se reevalúan la ronda
    y la mesa."""
    await _descartar_lo_no_enviado(sesion, grupal, origen.id)
    filas = (
        await sesion.scalars(
            select(RepartoCargo)
            .where(RepartoCargo.sesion_id == grupal.id, RepartoCargo.miembro_id == origen.id)
            .order_by(RepartoCargo.item_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    del_destino = {
        r.item_id: r
        for r in (
            await sesion.scalars(
                select(RepartoCargo)
                .where(
                    RepartoCargo.sesion_id == grupal.id,
                    RepartoCargo.miembro_id == destino.id,
                    RepartoCargo.item_id.in_([f.item_id for f in filas]),
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
    }
    for fila in filas:
        ya = del_destino.get(fila.item_id)
        if ya is None:
            fila.miembro_id = destino.id
        else:  # el destino ya respondía por parte del cargo: se suman (único por miembro)
            ya.parte_pb = min(ya.parte_pb + fila.parte_pb, PARTE_COMPLETA_PB)
            await sesion.delete(fila)
        sesion.add(
            MovimientoCargo(
                sesion_id=grupal.id,
                item_id=fila.item_id,
                tipo="pasar_cuenta",
                de_miembro_id=origen.id,
                a_miembro_id=destino.id,
                propuesto_por_personal_id=autor.personal_id if autor else None,
                propuesto_por_usuario_id=autor.usuario_id if autor else None,
                propuesto_por_miembro_id=None if autor else destino.id,
            )
        )
    # El destino no pasa del tope de una cuenta (regla de la ronda de T-3.8; microrronda B1):
    # si no, su cuenta no cabría en el contrato y la mesa no llegaría a «cuenta cerrada».
    # El 422 deshace todo en el `except` de quien llama.
    await servicio_orden.comprobar_tope_del_miembro(sesion, grupal.id, destino.id)
    origen.estado = "retirado"
    origen.retirado_en = momento
    sesion.add(nueva_marca(grupal, "cuenta_pasada", autor=autor, miembro_id=origen.id))
    sesion.add(nueva_marca(grupal, "comensal_retirado", autor=autor, miembro_id=origen.id))
    await _despues(sesion, grupal, momento, autor)


# ---------------------------------------------------------------------------
# Pasar la cuenta (AC-31.7)
# ---------------------------------------------------------------------------


async def pasar_cuenta(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sesion_id: UUID,
    origen_id: UUID,
    destino_id: UUID,
    autor: AutorPersonal,
    *,
    ahora: datetime | None = None,
) -> None:
    """Pasa todos los cargos del origen al destino sin pedirle aceptación (AC-31.7): el reparto
    cambia de responsable (lo que ve la cocina no se toca), queda un `movimiento_cargo` por ítem
    con quién lo hizo y el origen queda `retirado`. El origen puede estar pidiendo, con la cuenta
    cerrada o flotante (409 `PAGO_YA_VALIDADO` si ya pagó). Si ya salió y su cuenta la tiene otra
    persona (un comensal la tomó, u otro mesero la pasó), 409 `CUENTA_YA_TOMADA` con quién; si la
    tiene el destino elegido, o nadie, 409 `COMENSAL_FUERA_DE_LA_MESA`. El destino tiene que estar
    pidiendo (409 `DESTINO_NO_DISPONIBLE`: si cerró su cuenta, se reabre antes). Lo que el origen
    no mandó a la cocina se descarta. 422 `MISMO_COMENSAL`; 422 `TOTAL_FUERA_DE_RANGO` si la
    cuenta del destino pasaría del tope, sin cambiar nada. Confirma."""
    if origen_id == destino_id:
        raise ErrorCarta("MISMO_COMENSAL", "Elige a otro comensal para pasarle la cuenta.", 422)
    momento = ciclo._ahora(ahora)
    try:
        grupal = await ciclo._del_personal(sesion, restaurante_id, sesion_id, autor)
        origen = await ciclo._miembro(sesion, grupal.id, origen_id)
        destino = await ciclo._miembro(sesion, grupal.id, destino_id)
        if origen is None or destino is None:
            raise ciclo.miembro_no_encontrado()
        if origen.estado == "retirado":
            tiene = await _quien_la_paga(sesion, grupal, origen.id)
            # Aunque su cuenta también haya quedado en la mesa: el personal tiene que saber dónde
            # está lo que Ana debe. «Ya no está en la mesa» se leería como «ya estaba hecho».
            if tiene is not None and tiene.id != destino.id and tiene.estado != "retirado":
                raise _cuenta_ya_tomada(
                    f"La cuenta de {origen.alias or 'esa persona'} la tiene "
                    f"{tiene.alias or 'otra persona'}.",
                    origen,
                    tiene,
                )
            raise ciclo.comensal_fuera_de_la_mesa()
        if origen.estado == "pagada":
            raise ciclo.pago_ya_validado()
        if destino.estado not in ESTADOS_MIEMBRO_PIDE:
            raise ErrorCarta(
                "DESTINO_NO_DISPONIBLE",
                "Ese comensal ya cerró su cuenta o no está en la mesa: reábrela o elige a otro.",
                409,
            )
        await _mover_la_cuenta(sesion, grupal, origen, destino, momento, autor)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar(sesion, sesion_id)


# ---------------------------------------------------------------------------
# «Yo pago la de Ana» (AC-31.14 a AC-31.16, T-4.52)
# ---------------------------------------------------------------------------


def _no_esta_en_la_mesa() -> ErrorCarta:
    """La misma respuesta para todo lo que no es una cuenta que quedó en esta mesa: de otra mesa,
    de otro restaurante, inventada, de quien sigue pidiendo o cerró, o de quien ya salió. Decir
    cuál sería contarle a uno lo de otro."""
    return ErrorCarta("MIEMBRO_NO_ENCONTRADO", "Esa cuenta ya no está en la mesa.", 404)


def _cuenta_ya_tomada(mensaje: str, origen: MiembroSesion, paga: MiembroSesion) -> ErrorCarta:
    """409: la cuenta de `origen` ya la tiene `paga`. Lo recibe el comensal que la pide y el
    personal que la quiere pasar, cada uno con su mensaje."""
    return ErrorCarta(
        "CUENTA_YA_TOMADA",
        mensaje,
        409,
        {
            "miembro_id": str(origen.id),
            "la_paga": {"miembro_id": str(paga.id), "alias": paga.alias or "Comensal"},
        },
    )


async def _quedo_en_la_mesa(sesion: AsyncSession, grupal: SesionGrupal, miembro_id: UUID) -> bool:
    """¿Su cuenta estuvo en la mesa? Las dos formas de quedar ahí (el personal la deja, AC-31.8, o
    su pase venció, AC-30.5) ponen la misma marca, y una marca no se borra."""
    marca = await sesion.scalar(
        select(MarcaCiclo.id)
        .where(
            MarcaCiclo.sesion_id == grupal.id,
            MarcaCiclo.miembro_id == miembro_id,
            MarcaCiclo.paso == "comensal_flotante",
        )
        .limit(1)
    )
    return marca is not None


async def _quien_la_paga(
    sesion: AsyncSession, grupal: SesionGrupal, origen_id: UUID
) -> MiembroSesion | None:
    """Quién responde hoy por la cuenta que era de `origen_id`: sigue los traspasos hasta el
    último (Ana → Beto → Carla: hoy, Carla). `None` si esa cuenta nunca se movió. Cada quien pasa la
    suya una sola vez, porque al pasarla sale de la mesa."""
    pasos = {
        de: a
        for de, a in (
            await sesion.execute(
                select(MovimientoCargo.de_miembro_id, MovimientoCargo.a_miembro_id)
                .where(
                    MovimientoCargo.sesion_id == grupal.id,
                    MovimientoCargo.tipo == "pasar_cuenta",
                    MovimientoCargo.a_miembro_id.is_not(None),
                )
                .distinct()
            )
        ).all()
    }
    actual = pasos.pop(origen_id, None)
    if actual is None:
        return None
    while (siguiente := pasos.pop(actual, None)) is not None:
        actual = siguiente
    return await ciclo._miembro(sesion, grupal.id, actual)


async def tomar_cuenta(
    sesion: AsyncSession,
    invitado: Invitado,
    origen_id: UUID,
    *,
    total_visto_centavos: int,
    ahora: datetime | None = None,
) -> CuentaComensal:
    """Un comensal se queda completa con la cuenta de quien ya no está (AC-31.14): pasan todos sus
    cargos con `_mover_la_cuenta` y queda quién y cuándo. Regresa **su** cuenta, ya con lo nuevo.
    Confirma.

    Puede quien está pidiendo y quien ya cerró la suya, que se queda cerrada con el total nuevo y
    la propina que había declarado (AC-31.16); con su pago ya validado, 409 `PAGO_YA_VALIDADO`.
    Un «ya pagué» de antes se quita: era de otro total, y con él puesto no podría volver a avisar.

    `total_visto_centavos` es el que vio al confirmar: si no es el que suma ahora, 409
    `TOTAL_CAMBIADO` con el nuevo y no pasa nada.

    **Repetir no mueve nada otra vez.** Bajo el candado de la sesión, una cuenta que ya se movió se
    reconoce por sus movimientos: si hoy responde por ella quien pregunta, su cuenta tal como está
    (también si dos peticiones iguales llegan a la vez, o si se la pasó el personal); si responde
    otra persona, 409 `CUENTA_YA_TOMADA` con su nombre (AC-31.15), salvo que tampoco esté: nadie
    la está pagando, y el 404 hace que el teléfono relea y vea la suya. Por eso no lleva
    `Idempotency-Key`: lo que haría una clave ya lo dice la base, y sin caducar.

    De cualquier otra cuenta no se dice nada: 404 `_no_esta_en_la_mesa`."""
    momento = ciclo._ahora(ahora)
    try:
        grupal, destino = await ciclo._del_comensal(sesion, invitado)
        origen = await ciclo._miembro(sesion, grupal.id, origen_id)
        if (
            origen is not None
            and origen.estado == "retirado"
            and await _quedo_en_la_mesa(sesion, grupal, origen.id)
            and (paga := await _quien_la_paga(sesion, grupal, origen.id)) is not None
            and paga.estado not in servicio_orden.ESTADOS_MIEMBRO_SIN_LUGAR
        ):
            if paga.id != destino.id:
                raise _cuenta_ya_tomada(
                    f"{paga.alias or 'Alguien'} ya paga la de {origen.alias or 'esa persona'}.",
                    origen,
                    paga,
                )
            cuenta = await ciclo._cuenta_del_comensal(sesion, grupal.id, destino.id)
            await sesion.rollback()  # no se escribió nada: sólo suelta el candado
            return cuenta
        if destino.estado == "pagada":  # antes de mirar la cuenta: no dice si existe
            raise ErrorCarta(
                "PAGO_YA_VALIDADO",
                "Tu pago ya se validó: esta cuenta la puede pagar otra persona de la mesa o la "
                "resuelve el mesero.",
                409,
            )
        if origen is None or origen.estado != "flotante":
            raise _no_esta_en_la_mesa()
        total = next(
            (
                c.total_centavos
                for c in await ciclo.cuentas_en_la_mesa(sesion, grupal.id)
                if c.miembro_id == origen.id
            ),
            0,
        )
        if total != total_visto_centavos:
            raise ErrorCarta(
                "TOTAL_CAMBIADO",
                f"La cuenta de {origen.alias or 'esa persona'} cambió mientras la veías: ahora "
                f"suma {ciclo.pesos(total)}. No se pasó nada.",
                409,
                {"miembro_id": str(origen.id), "total_centavos": total},
            )
        await _mover_la_cuenta(sesion, grupal, origen, destino, momento, None)
        destino.aviso_pagado_en = None
        await sesion.flush()
        # Antes de confirmar: si con su propina ya no cabe (AC-31.16), 422 y no se movió nada.
        cuenta = await ciclo._cuenta_del_comensal(sesion, grupal.id, destino.id)
    except BaseException:
        await sesion.rollback()
        raise
    await _confirmar(sesion, invitado.sesion_id)
    return cuenta
