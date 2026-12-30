"""Orden personal del comensal y cuenta sobre el reparto (T-3.1, US-10; Spec 001 §7).

Sin FastAPI (regla dura 2). Las rutas están en `app/api/publico/orden.py` (T-3.2).

**Confirmar, deshacer y la comanda** (T-3.2, sección al final del módulo): `confirmar` congela la
orden bajo `FOR UPDATE` de la sesión y, si la ronda queda completa, `enviar_si_todos_listos`
crea su comanda (`secuencia` = `max + 1` bajo ese candado). Ronda 1: todos los activos; rondas
siguientes: sólo los activos que abrieron una orden (AC-29.2, AC-12.4). `Idempotency-Key` con
`app.core.idempotencia`.

**Agregar** (`agregar`, AC-10.1): el precio se **lee de la base** (regla dura 4: ninguna función
de este módulo recibe un precio); el platillo es del restaurante de la sesión, activo y
disponible; cantidad de 1 a `MAX_CANTIDAD`; nota recortada de hasta 140 caracteres. Cada ítem
nace `vigente`, con quién lo pidió (`pedido_por_miembro_id`), `origen = 'comensal'` y **una fila
de reparto al 100 %** (`reparto_cargo`: `parte_pb = 10000`, `posicion = 1`). **Modificar** cambia
cantidad o nota; **quitar** borra el ítem (su reparto cae en cascada): en una orden que se arma
el ítem se quita, no se cancela (cancelar es del personal y sólo sobre lo confirmado, T-3.11), y
`item_orden.orden_id` no cambia nunca (INV-10, 0004). Tras cada cambio se recalcula `total`
(AC-10.2) con los ítems vigentes. Una orden confirmada (`bloqueada`) no admite cambios: 403
`ORDEN_BLOQUEADA` antes de que lo diga el trigger de INV-3.

**Precio que cambió** (`refrescar_precios`, AC-10.4): el ítem guarda el precio de cuando se
agregó; al confirmar, T-3.2 llama a `refrescar_precios` dentro de su transacción, que pone el
precio vigente en ese momento y devuelve qué cambió para advertirlo. Después la orden se
bloquea y el precio queda congelado.

**Errores** (envoltura de 04_API_Spec §1.2): 410 `SESION_CERRADA` (sesión no viva, mesa de baja
o restaurante inactivo, como `sesion.unirse`); 401 `TOKEN_INVALIDO` (el miembro no es de la
sesión del token); 403 `FUERA_DE_LA_MESA` (el comensal ya no tiene lugar: `retirado` o
`flotante`, AC-31.1); 409 `CUENTA_CERRADA` (la cuenta
del comensal, o la de toda la mesa, está cerrada o pagada: INV-11 extendida, AC-29.3); 403
`ORDEN_BLOQUEADA`; 404 `RECURSO_NO_ENCONTRADO` (platillo inexistente, de otro restaurante o dado
de baja; ítem que no es de la orden que el comensal arma); 409 `PLATILLO_NO_DISPONIBLE`; 409
`TOPE_DE_PIEZAS` (más de `TOPE_PIEZAS` piezas en la orden que se arma al agregar, subir la
cantidad, subir lo armado o confirmar, AC-42.22, T-4.23); 422
`NOTAS_MUY_LARGAS` y 422 `PAYLOAD_INVALIDO` (cantidad fuera de rango o un total que no cabe en
`NUMERIC(10,2)`).

**Protocolo de candados** (lo siguen T-3.2, T-3.8 y T-3.11; lo prueba
`tests/integration/test_orden_concurrencia.py` con dos conexiones reales):

1. Toda escritura del comensal sobre su orden (agregar, modificar, quitar y, en T-3.2,
   confirmar o deshacer) **empieza** por la fila de la sesión: `bloquear_para_pedir` toma
   `SELECT … FOR NO KEY UPDATE OF sesion_grupal` con la condición de INV-11 (sesión viva, mesa
   activa, restaurante activo), igual que `sesion.unirse`. No es el `FOR SHARE` de la nota de
   T-2.1: la misma transacción mueve `ultima_actividad_en` (pedir mueve `ultima_actividad_en`, base de la última acción), y dos
   `FOR SHARE` que después escriben la fila se interbloquean al subir de candado.
   `FOR NO KEY UPDATE` serializa las escrituras de una mesa (son de milisegundos), es
   compatible con el `FOR KEY SHARE` de las llaves foráneas y choca con el `FOR UPDATE` de
   cerrar la cuenta. Confirmar (T-3.2) pide `exclusivo=True` (`FOR UPDATE`), porque calcula
   `comanda.secuencia` bajo ese candado.
2. Con el candado ya tomado, en **otra** sentencia (READ COMMITTED: ve lo que confirmó quien
   tenía el candado), se lee el miembro y se comprueba que su cuenta sigue abierta. Leerlo en la
   misma sentencia que el candado no basta: al esperar, PostgreSQL vuelve a evaluar sólo la
   fila bloqueada, no las unidas.
3. Después la orden viva del miembro con `SELECT … FOR UPDATE` **antes** de tocar sus ítems
   (el trigger de INV-3 toma `FOR SHARE` de la orden por cada ítem: dos transacciones con ítems
   en la misma orden que después la confirman se interbloqueaban, nota de T-1.1). Como el paso
   1 ya serializa la mesa, aquí no se espera nunca; queda por si una escritura del personal no
   pasa por el paso 1. Ante un 40P01 de todos modos, `agregar`, `modificar` y `quitar` deshacen
   y reintentan **una** vez.
4. Una operación del comensal es **una** transacción y un `commit()` (cada `NOTIFY` del
   disparador de T-3.0 toma un candado global al confirmar); después,
   `sesion.cache_estados.invalidar(sesion_id)`. Nadie llama a `pg_notify` a mano.
5. Lo que se decide con una lectura **sin candado** hecha antes del paso 1 y que otra
   transacción escribe junto con el cierre de la sesión que se espera (la marca de «No había
   nadie», T-4.23) se vuelve a leer **después** del candado (`entrada._mesa_marcada`): la
   lectura del principio ya es vieja cuando el candado se suelta.
6. **Dos mesas en una transacción** (cambiarse de mesa, AC-34.6, T-4.45: `entrada.entrar` con
   `cambiarme`, lo único que las toma): el paso 1 de las dos, **de menor a mayor `mesa_id`**, y
   sólo después lo demás (miembro, llave, comandas, orden). Bloquear la sesión viva de una mesa y
   crearla en una mesa libre cuentan como el mismo candado, el de esa mesa: quien la crea hace
   esperar a los demás en `uq_sesion_viva_por_mesa` (INV-1). Así, dos personas que se cruzan
   (3 → 8 y 8 → 3) piden primero la misma y una espera, sin abrazo mortal. Nada que confirme a
   medias va entre las dos: `llaves.por_cifras` confirma un intento equivocado y se llama antes.
   Quien se cambia retiene una mesa mientras espera la otra, hasta 3 s (`con_plazo_de_candado`), y
   ese rato los comensales de la primera pueden recibir el 503 `SERVICIO_OCUPADO` de siempre.

**Cerrar la cuenta** (T-3.8): `SELECT … FOR UPDATE` de la sesión y luego el `UPDATE` del
miembro. Así, un `agregar` que llega a la vez espera y, al pasar, ve la cuenta cerrada (409), o
bien cierra antes y T-3.8 ve el ítem sin confirmar y pide confirmarlo o descartarlo (AC-29.3):
nunca queda un ítem nuevo en una cuenta cerrada. Este servicio **lee** `cuenta_cerrada`,
`pagada`, `flotante` y `retirado`; los escriben `app.services.ciclo` (T-3.8) y
`app.services.entrada` (T-3.10), y el paso previo al rollback a `v0.1.0` es de T-3.22.

**Cuenta sobre el reparto** (`repartir`, `consumo_por_miembro`; Spec 001 §7, AC-32.8): en
centavos enteros. Cada cargo vigente reparte su subtotal entre sus filas de `reparto_cargo` por
`posicion`: cada fila recibe `⌊subtotal × parte / 10000⌋` y el resto va a la última fila, así
que las partes suman exactamente el subtotal (ni se pierde ni se crea un centavo). Se excluyen
los ítems `cancelado_personal`; los comensales retirados no tienen cuenta, y lo que todavía
cae en ellos (o en un cargo sin reparto completo) sale aparte como «sin responsable», nunca se
descarta. El tope del total a cobrar es de T-3.8; aquí los enteros de Python no desbordan.

**`mi_orden`** es por miembro y no entra en la foto compartida de la mesa (`FotoEstado`), que se
cachea igual para todos (nota de T-3.0 en el brief de T-3.2).
"""

from __future__ import annotations

import logging
from collections import defaultdict
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from types import EllipsisType
from typing import Any, cast
from uuid import UUID

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotencia
from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import (
    CategoriaMenu,
    Comanda,
    ComandaOrden,
    EstadoComanda,
    ItemOrden,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Platillo,
    RepartoCargo,
    Restaurante,
    SesionGrupal,
)
from app.schemas import orden as esquemas_orden
from app.schemas.comun import SIN_CONTROL
from app.services import marcas
from app.services import sesion as servicio_sesion
from app.services.como_se_agregaron import como_se_agregaron, lugar_en_la_lista

log = logging.getLogger("carta.orden")

MAX_NOTA = 140  # AC-10.1, `ck_item_orden_notas`
MAX_CANTIDAD = 99  # `app.schemas.orden.MAX_CANTIDAD`
PARTE_COMPLETA_PB = 10000  # 100 % en puntos base (`reparto_cargo.parte_pb`)
TOTAL_MAXIMO = Decimal("99999999.99")  # NUMERIC(10,2) de `subtotal` y `total`
# AC-42.22: más piezas que esto en la orden que se arma se piden con el mesero. [supuesto] de la
# Spec 004 hasta D8 (con el precio medio del piloto pasa de piezas a pesos).
TOPE_PIEZAS = 40
# Lo más que puede deber un comensal: el tope de `Centavos` de `app.schemas.ciclo` (consumo y total
# a cobrar). Un ítem solo cabe hasta 9 999 999 999 centavos (`NUMERIC(10,2)`), así que la orden
# lo comprueba al agregar, subir la cantidad y confirmar (ronda de revisión de T-3.8, A1): nunca
# se llega por la app a una cuenta que no se puede mostrar.
TOPE_CUENTA_CENTAVOS = 2_000_000_000

# Estados de `sesion_grupal` en los que se pide (los de `sesion.ESTADOS_VIVOS`) y los vivos en
# los que la mesa ya cerró su cuenta (0004): éstos son 409, no 410.
ESTADOS_PIDIENDO = ("activa", "lista_para_enviar")
ESTADOS_CUENTA_CERRADA_MESA = ("cuenta_cerrada", "pagada")
# Estados del miembro: `activo` («pidiendo») y `desconectado` (Fase 1) piden; con la cuenta
# cerrada o pagada, 409 `CUENTA_CERRADA`; sin lugar (retirado, flotante), 403 `FUERA_DE_LA_MESA`.
ESTADOS_MIEMBRO_PIDE = ("activo", "desconectado")
ESTADOS_MIEMBRO_SIN_LUGAR = servicio_sesion.ESTADOS_MIEMBRO_SIN_LUGAR
ESTADOS_ORDEN_VIVA = ("armando", "confirmada")  # `uq_orden_viva_por_miembro`

INTERBLOQUEO = "40P01"

# Plazo del candado de la mesa en las escrituras del comensal (T-4.4, nota del code-review del
# PR 61): una transacción colgada que retiene la sesión ya no deja a la mesa esperando sin plazo
# (la llamada al mesero respondió a los 14 s, al soltarse el candado). Pasado el plazo, la base
# corta con 55P03 y `app.core.errores` responde 503 `SERVICIO_OCUPADO` con `Retry-After`: el
# teléfono lo trata como un fallo transitorio (`esTransitorio`) y reintenta con la misma clave.
# Medido en T-4.4 (`docs/plan/perf/2026-12-19-carga-local.md`): ninguna escritura del comensal de
# las corridas esperó tanto; deja margen sobre la más lenta y corta mucho antes que el teléfono.
PLAZO_CANDADO_COMENSAL_MS = 3000


# ---------------------------------------------------------------------------
# Errores
# ---------------------------------------------------------------------------


def reparto_inconsistente(item_id: UUID) -> ErrorCarta:
    """Las partes de un cargo pasan del 100 %: ningún escritor de Carta lo hace, pero la base lo
    admite (sólo es único `(item_id, miembro_id)`). No se adivina quién paga qué: la cuenta de
    la mesa no se calcula y el cargo va en `detalles` para corregirlo."""
    return ErrorCarta(
        "REPARTO_INCONSISTENTE",
        "No podemos calcular la cuenta de esta mesa; avisa al personal.",
        409,
        {"item_id": str(item_id)},
    )


def cuenta_cerrada() -> ErrorCarta:
    return ErrorCarta(
        "CUENTA_CERRADA", "Tu cuenta ya está cerrada; pídele al mesero si quieres algo más.", 409
    )


def total_fuera_de_rango() -> ErrorCarta:
    return ErrorCarta(
        "TOTAL_FUERA_DE_RANGO", "Tu cuenta ya no admite más: es demasiado grande.", 422
    )


async def comprobar_tope_del_miembro(
    sesion: AsyncSession, sesion_id: UUID, miembro_id: UUID
) -> None:
    """422 `TOTAL_FUERA_DE_RANGO` si lo que el miembro debe (con lo que todavía arma) pasa de
    `TOPE_CUENTA_CENTAVOS`. Con los candados del protocolo ya tomados; no confirma."""
    await sesion.flush()
    consumo = await consumo_por_miembro(sesion, sesion_id, incluir_sin_confirmar=True)
    if consumo.por_miembro.get(miembro_id, 0) > TOPE_CUENTA_CENTAVOS:
        raise total_fuera_de_rango()


def tope_de_piezas() -> ErrorCarta:
    """AC-42.22: lo que pasa de `TOPE_PIEZAS` en la orden se rechaza y la orden se queda como
    estaba; el pedido grande se hace con el mesero."""
    return ErrorCarta("TOPE_DE_PIEZAS", "Para un pedido así, habla con tu mesero.", 409)


async def _piezas(sesion: AsyncSession, orden_id: UUID) -> int:
    """Las piezas vigentes de la orden (suma de cantidades), con lo pendiente ya en la base."""
    await sesion.flush()
    suma = await sesion.scalar(
        select(func.coalesce(func.sum(ItemOrden.cantidad), 0)).where(
            ItemOrden.orden_id == orden_id, ItemOrden.estado == "vigente"
        )
    )
    return int(suma or 0)


async def comprobar_tope_de_piezas(
    sesion: AsyncSession, orden_id: UUID, *, mas: int = 0, menos: int = 0
) -> None:
    """409 `TOPE_DE_PIEZAS` si la orden, con `mas` piezas nuevas y `menos` que se van, pasaría de
    `TOPE_PIEZAS` (AC-42.22). Con la orden ya bloqueada (paso 3 del protocolo); no confirma."""
    if await _piezas(sesion, orden_id) - menos + mas > TOPE_PIEZAS:
        raise tope_de_piezas()


def orden_bloqueada() -> ErrorCarta:
    return ErrorCarta(
        "ORDEN_BLOQUEADA", "Ya confirmaste tu orden; deshaz la confirmación para cambiarla.", 403
    )


def _credencial_ajena() -> ErrorCarta:
    return ErrorCarta("TOKEN_INVALIDO", "Tu acceso a la mesa no es válido; vuelve a escanear.", 401)


def fuera_de_la_mesa() -> ErrorCarta:
    """El token es válido, pero el personal quitó al comensal de la mesa (`retirado`) o perdió
    su lugar (`flotante`): 403, no 401 (AC-31.1; un 401 haría que el teléfono vuelva a entrar
    y reanude al mismo miembro)."""
    return ErrorCarta(
        "FUERA_DE_LA_MESA", "Ya no estás en esta mesa; habla con tu mesero si es un error.", 403
    )


def _no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", "No encontramos lo que buscas.", 404)


def _no_disponible() -> ErrorCarta:
    return ErrorCarta("PLATILLO_NO_DISPONIBLE", "Este platillo no está disponible ahora.", 409)


def _ahora() -> datetime:
    return datetime.now(UTC)


# ---------------------------------------------------------------------------
# Validación de lo que manda el comensal (además de `app.schemas.orden`)
# ---------------------------------------------------------------------------


def _validar_cantidad(cantidad: int) -> int:
    if isinstance(cantidad, bool) or not isinstance(cantidad, int):
        raise ErrorCarta("PAYLOAD_INVALIDO", "La cantidad debe ser un número entero.", 422)
    if not 1 <= cantidad <= MAX_CANTIDAD:
        raise ErrorCarta("PAYLOAD_INVALIDO", f"La cantidad va de 1 a {MAX_CANTIDAD}.", 422)
    return cantidad


_sin_control = cast(Callable[[str], str], SIN_CONTROL.func)


def _validar_notas(notas: str | None) -> str | None:
    """Recortada; vacía es `None`; más de 140 caracteres, 422 (AC-10.1)."""
    if notas is None:
        return None
    # Lo mismo que `app.schemas.orden.Nota` y en su orden (recortar, después `SIN_CONTROL`), por
    # si un llamador (T-3.11) no pasa por `ItemCrear`/`ItemCambios`: un NUL llegaría a
    # PostgreSQL y daría 500.
    try:
        limpia = _sin_control(notas.strip())
    except ValueError:
        raise ErrorCarta(
            "PAYLOAD_INVALIDO", "La nota tiene caracteres que no se pueden guardar.", 422
        ) from None
    if len(limpia) > MAX_NOTA:
        raise ErrorCarta("NOTAS_MUY_LARGAS", f"La nota admite hasta {MAX_NOTA} caracteres.", 422)
    return limpia or None


def _subtotal(precio: Decimal, cantidad: int) -> Decimal:
    subtotal = (precio * cantidad).quantize(Decimal("0.01"))
    if subtotal > TOTAL_MAXIMO:
        raise ErrorCarta("PAYLOAD_INVALIDO", "El importe de este ítem es demasiado grande.", 422)
    return subtotal


# ---------------------------------------------------------------------------
# Candados (protocolo del docstring)
# ---------------------------------------------------------------------------


@dataclass
class Contexto:
    """La sesión y el miembro, con la sesión bloqueada y la cuenta del miembro abierta."""

    grupal: SesionGrupal
    miembro: MiembroSesion


async def con_plazo_de_candado(sesion: AsyncSession) -> None:
    """`lock_timeout` de `PLAZO_CANDADO_COMENSAL_MS` para el resto de la transacción (T-4.4).
    Lo llaman los sitios donde una escritura del comensal toma el candado de la mesa:
    `bloquear_para_pedir`, `llamadas._bloquear`, `ciclo._del_comensal` y el cambio de mesa de
    `entrada.entrar` (T-4.45), que toma dos."""
    await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_COMENSAL_MS}ms'"))


async def bloquear_para_pedir(
    sesion: AsyncSession, invitado: Invitado, *, exclusivo: bool = False
) -> Contexto:
    """Pasos 1 y 2 del protocolo. `exclusivo=True` toma `FOR UPDATE` (confirmar, T-3.2).
    Con el plazo de candado del comensal (`con_plazo_de_candado`, T-4.4).

    Las reglas de quién está en la mesa viven también en `llamadas._bloquear`; si cambias una,
    cambia la otra."""
    await con_plazo_de_candado(sesion)
    grupal = await sesion.scalar(
        select(SesionGrupal)
        .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
        .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
        .where(
            SesionGrupal.id == invitado.sesion_id,
            SesionGrupal.estado.in_(ESTADOS_PIDIENDO + ESTADOS_CUENTA_CERRADA_MESA),
            Mesa.activa.is_(True),
            Restaurante.activo.is_(True),
        )
        .with_for_update(key_share=not exclusivo, of=SesionGrupal)
        .execution_options(populate_existing=True)
    )
    if grupal is None:
        raise servicio_sesion.sesion_cerrada()
    if grupal.restaurante_id != invitado.restaurante_id:
        raise _credencial_ajena()
    # Otra sentencia, ya con el candado: ve lo que confirmó quien cerró la cuenta.
    miembro = await sesion.scalar(
        select(MiembroSesion)
        .where(MiembroSesion.id == invitado.miembro_id, MiembroSesion.sesion_id == grupal.id)
        .execution_options(populate_existing=True)
    )
    if miembro is None:
        raise _credencial_ajena()
    if miembro.estado in ESTADOS_MIEMBRO_SIN_LUGAR:
        raise fuera_de_la_mesa()
    if (
        grupal.estado in ESTADOS_CUENTA_CERRADA_MESA
        or miembro.estado not in ESTADOS_MIEMBRO_PIDE
        or miembro.cuenta_cerrada_en is not None
    ):
        raise cuenta_cerrada()
    return Contexto(grupal, miembro)


async def orden_viva(sesion: AsyncSession, miembro_id: UUID) -> OrdenPersonal | None:
    """Paso 3: la orden viva del miembro (`armando` o `confirmada`, INV-2) con `FOR UPDATE`."""
    return await sesion.scalar(
        select(OrdenPersonal)
        .where(
            OrdenPersonal.miembro_id == miembro_id,
            OrdenPersonal.estado.in_(ESTADOS_ORDEN_VIVA),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _orden_armando(
    sesion: AsyncSession, contexto: Contexto, *, crear: bool
) -> OrdenPersonal | None:
    orden = await orden_viva(sesion, contexto.miembro.id)
    if orden is not None:
        if orden.bloqueada:
            raise orden_bloqueada()
        return orden
    if not crear:
        return None
    # Primera orden del comensal o una ronda nueva tras una comanda (AC-29.2).
    orden = OrdenPersonal(
        sesion_id=contexto.grupal.id,
        miembro_id=contexto.miembro.id,
        estado="armando",
        bloqueada=False,
        total=Decimal("0"),
    )
    sesion.add(orden)
    await sesion.flush()
    return orden


async def recalcular_total(sesion: AsyncSession, orden: OrdenPersonal) -> Decimal:
    """`total` = suma de los subtotales vigentes (AC-10.2). Ver los cambios exige `flush`."""
    await sesion.flush()
    suma = await sesion.scalar(
        select(func.coalesce(func.sum(ItemOrden.subtotal), 0)).where(
            ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente"
        )
    )
    total = Decimal(suma or 0)
    if total > TOTAL_MAXIMO:
        raise ErrorCarta("PAYLOAD_INVALIDO", "El total de la orden es demasiado grande.", 422)
    orden.total = total
    return total


# ---------------------------------------------------------------------------
# Escrituras (cada una, una transacción)
# ---------------------------------------------------------------------------


def es_interbloqueo(error: DBAPIError) -> bool:
    for candidato in (error.orig, getattr(error.orig, "__cause__", None)):
        codigo = getattr(candidato, "sqlstate", None) or getattr(candidato, "pgcode", None)
        if codigo == INTERBLOQUEO:
            return True
    return False


async def _una_transaccion[T](
    sesion: AsyncSession, invitado: Invitado, cuerpo: Callable[[], Awaitable[T]]
) -> T:
    """Corre `cuerpo`, confirma e invalida la foto del sondeo; reintenta una vez ante 40P01."""
    for intento in (1, 2):
        try:
            resultado = await cuerpo()
            await sesion.commit()
        except DBAPIError as error:
            await sesion.rollback()
            if intento == 1 and es_interbloqueo(error):
                log.warning("orden: interbloqueo (40P01); se reintenta una vez")
                continue
            raise
        except BaseException:
            await sesion.rollback()
            raise
        servicio_sesion.cache_estados.invalidar(invitado.sesion_id)
        return resultado
    raise AssertionError("inalcanzable")  # pragma: no cover


async def _platillo_para_pedir(
    sesion: AsyncSession, restaurante_id: UUID, platillo_id: UUID
) -> Platillo:
    # La misma condición que `menu_publico.detalle`: lo que el menú no muestra (categoría de
    # baja, platillo sin categoría) no se pide aunque llegue de un menú viejo en caché.
    platillo = await sesion.scalar(
        select(Platillo)
        .join(CategoriaMenu, CategoriaMenu.id == Platillo.categoria_id)
        .where(
            Platillo.id == platillo_id,
            Platillo.restaurante_id == restaurante_id,
            Platillo.activo.is_(True),
            CategoriaMenu.activa.is_(True),
        )
        .execution_options(populate_existing=True)
    )
    if platillo is None:  # inexistente, ajeno, de baja o fuera del menú: el mismo 404
        raise _no_encontrado()
    if not platillo.disponible:
        raise _no_disponible()
    return platillo


async def insertar_item(
    sesion: AsyncSession,
    contexto: Contexto,
    platillo_id: UUID,
    cantidad: int = 1,
    notas: str | None = None,
    *,
    ahora: datetime | None = None,
) -> ItemOrden:
    """El cuerpo de `agregar`, sin confirmar (pasos 3 y 4 del protocolo sin el `commit`). Lo
    cruzan agregar y subir lo armado al unirse: con más de `TOPE_PIEZAS` en la orden, 409
    `TOPE_DE_PIEZAS` y no se inserta nada (AC-42.22)."""
    cantidad = _validar_cantidad(cantidad)
    notas = _validar_notas(notas)
    platillo = await _platillo_para_pedir(sesion, contexto.grupal.restaurante_id, platillo_id)
    orden = await _orden_armando(sesion, contexto, crear=True)
    assert orden is not None
    await comprobar_tope_de_piezas(sesion, orden.id, mas=cantidad)
    precio = Decimal(platillo.precio)  # regla dura 4: de la base, nunca del cliente
    item = ItemOrden(
        orden_id=orden.id,
        platillo_id=platillo.id,
        cantidad=cantidad,
        notas=notas,
        precio_unitario=precio,
        subtotal=_subtotal(precio, cantidad),
        pedido_por_miembro_id=contexto.miembro.id,
        origen="comensal",
        estado="vigente",
    )
    sesion.add(item)
    await sesion.flush()
    sesion.add(
        RepartoCargo(
            item_id=item.id,
            sesion_id=contexto.grupal.id,
            miembro_id=contexto.miembro.id,
            parte_pb=PARTE_COMPLETA_PB,
            posicion=1,
        )
    )
    await recalcular_total(sesion, orden)
    await comprobar_tope_del_miembro(sesion, contexto.grupal.id, contexto.miembro.id)
    contexto.grupal.ultima_actividad_en = ahora or _ahora()
    return item


@dataclass(frozen=True)
class Armado:
    """Un platillo de lo que el teléfono armó antes de unirse (AC-42.6), tal como llegó: la
    cantidad y la nota se validan aquí, ítem por ítem, para que uno sucio no deje fuera a la
    persona (M1 de la ronda 1)."""

    platillo_id: UUID
    cantidad: int = 1
    notas: str | None = None


MAX_ARMADOS = 50  # lo que sube al unirse; lo demás va a `no_subieron`


async def subir_lo_armado(
    sesion: AsyncSession,
    contexto: Contexto,
    armados: Sequence[Armado],
    *,
    ahora: datetime | None = None,
) -> list[UUID]:
    """Sube lo armado a la orden del miembro que se acaba de unir, **dentro de la transacción
    de la entrada** y sin confirmarla (B1 e I5 de la ronda 1): un solo `commit()` y una sola
    ráfaga de avisos para la entrada y lo armado, y un fallo de un ítem nunca deshace la entrada
    ni deja a la persona sin su pase. Cada ítem va en su propio savepoint: lo que no se puede
    pedir (fuera del menú, agotado, de otro restaurante, cantidad o nota inválidas, el tope del
    miembro, o un error de la base como un 40P01 o un `statement_timeout`) se deshace solo y su
    platillo va a la lista que se devuelve, sin detener a los demás. Pasados `MAX_ARMADOS`, el
    resto tampoco sube."""
    no_subieron: list[UUID] = []
    for posicion, armado in enumerate(armados):
        if posicion >= MAX_ARMADOS:
            no_subieron.append(armado.platillo_id)
            continue
        try:
            async with sesion.begin_nested():
                await insertar_item(
                    sesion,
                    contexto,
                    armado.platillo_id,
                    armado.cantidad,
                    armado.notas,
                    ahora=ahora,
                )
        except ErrorCarta:
            no_subieron.append(armado.platillo_id)
        except DBAPIError as error:
            # Sin datos del platillo ni de la persona en el registro (regla de `registro`).
            log.warning("orden: un platillo armado no subió por la base (%s)", type(error).__name__)
            no_subieron.append(armado.platillo_id)
    if no_subieron:
        # Deshacer un savepoint expira lo que se tocó dentro (la sesión y la orden): se relee
        # aquí, en la transacción, para que nadie lo cargue después sin `await` (regla 21 de
        # `/pruebas`).
        await sesion.refresh(contexto.grupal)
        await sesion.refresh(contexto.miembro)
    return no_subieron


async def agregar(
    sesion: AsyncSession,
    invitado: Invitado,
    platillo_id: UUID,
    cantidad: int = 1,
    notas: str | None = None,
    *,
    ahora: datetime | None = None,
) -> ItemOrden:
    """Agrega un platillo a la orden que el comensal arma (la crea si no tiene). Confirma."""
    # Lo que no necesita la base se valida antes de abrir la transacción: un 422 no deshace nada
    # (un `rollback()` expira lo que el llamador ya tenía cargado, regla 21 de /pruebas).
    cantidad = _validar_cantidad(cantidad)
    notas = _validar_notas(notas)

    async def cuerpo() -> ItemOrden:
        contexto = await bloquear_para_pedir(sesion, invitado)
        return await insertar_item(sesion, contexto, platillo_id, cantidad, notas, ahora=ahora)

    return await _una_transaccion(sesion, invitado, cuerpo)


async def _item_de_mi_orden(
    sesion: AsyncSession, contexto: Contexto, item_id: UUID
) -> tuple[OrdenPersonal, ItemOrden]:
    orden = await orden_viva(sesion, contexto.miembro.id)
    if orden is None:
        raise _no_encontrado()
    item = await sesion.scalar(
        select(ItemOrden)
        .where(
            ItemOrden.id == item_id,
            ItemOrden.orden_id == orden.id,
            # Un ítem cancelado por el personal no se reescribe ni se borra, ni siquiera si la
            # orden volvió a armarse: conserva quién y cuándo (AC-31.5, regla dura 9).
            ItemOrden.estado == "vigente",
        )
        .execution_options(populate_existing=True)
    )
    if item is None:
        raise _no_encontrado()
    if orden.bloqueada:
        raise orden_bloqueada()
    return orden, item


async def modificar(
    sesion: AsyncSession,
    invitado: Invitado,
    item_id: UUID,
    *,
    cantidad: int | None = None,
    notas: str | None | EllipsisType = ...,
    ahora: datetime | None = None,
) -> ItemOrden:
    """Cambia la cantidad o la nota (`notas=None` la borra; sin pasarla, no cambia). El precio
    no se toca aquí: es el de cuando se agregó hasta que `refrescar_precios` lo actualice al
    confirmar (AC-10.4). **Subir** la cantidad es pedir más: el platillo tiene que seguir en el
    menú y disponible, como en `agregar` (404 o 409 `PLATILLO_NO_DISPONIBLE`); bajarla o cambiar
    sólo la nota siempre se puede, para reducir lo que ya no hay. Confirma."""
    nueva_cantidad = None if cantidad is None else _validar_cantidad(cantidad)
    nuevas_notas = notas if isinstance(notas, EllipsisType) else _validar_notas(notas)

    async def cuerpo() -> ItemOrden:
        contexto = await bloquear_para_pedir(sesion, invitado)
        orden = await _modificar_en(sesion, contexto, item_id, nueva_cantidad, nuevas_notas, ahora)
        item = await sesion.get(ItemOrden, item_id)
        assert item is not None and item.orden_id == orden.id
        return item

    return await _una_transaccion(sesion, invitado, cuerpo)


async def _modificar_en(
    sesion: AsyncSession,
    contexto: Contexto,
    item_id: UUID,
    nueva_cantidad: int | None,
    nuevas_notas: str | None | EllipsisType,
    ahora: datetime | None,
) -> OrdenPersonal:
    orden, item = await _item_de_mi_orden(sesion, contexto, item_id)
    sube = nueva_cantidad is not None and nueva_cantidad > item.cantidad
    if nueva_cantidad is not None:
        if sube:
            await _platillo_para_pedir(sesion, contexto.grupal.restaurante_id, item.platillo_id)
            # Subir la cantidad es pedir más: el mismo tope que agregar (AC-42.22).
            await comprobar_tope_de_piezas(
                sesion, orden.id, mas=nueva_cantidad, menos=item.cantidad
            )
        item.cantidad = nueva_cantidad
        item.subtotal = _subtotal(item.precio_unitario, nueva_cantidad)
    if not isinstance(nuevas_notas, EllipsisType):
        item.notas = nuevas_notas
    await recalcular_total(sesion, orden)
    if sube:
        await comprobar_tope_del_miembro(sesion, contexto.grupal.id, contexto.miembro.id)
    contexto.grupal.ultima_actividad_en = ahora or _ahora()
    return orden


async def quitar(
    sesion: AsyncSession, invitado: Invitado, item_id: UUID, *, ahora: datetime | None = None
) -> OrdenPersonal:
    """Quita el ítem de la orden que se arma (su reparto cae en cascada). Devuelve la orden con
    el total recalculado. Confirma."""

    async def cuerpo() -> OrdenPersonal:
        # Exclusivo: si la orden queda vacía, `_quitar_en` puede sacar la ronda (secuencia).
        contexto = await bloquear_para_pedir(sesion, invitado, exclusivo=True)
        return await _quitar_en(sesion, contexto, item_id, ahora)

    return await _una_transaccion(sesion, invitado, cuerpo)


async def _quitar_en(
    sesion: AsyncSession, contexto: Contexto, item_id: UUID, ahora: datetime | None
) -> OrdenPersonal:
    """Quita el ítem. Si la orden queda sin ítems vigentes, su dueño deja de participar en la
    ronda (A3) y la ronda se vuelve a evaluar: sin eso, quien ya confirmó esperaba para
    siempre a alguien que vació su orden (code-review del PR 61). Exige el `FOR UPDATE` de la
    sesión (`exclusivo=True`): `enviar_si_todos_listos` calcula la `secuencia`. Nunca envía
    esta orden, que sigue `armando`. `modificar` no puede vaciarla (la cantidad no baja de 1)."""
    orden, item = await _item_de_mi_orden(sesion, contexto, item_id)
    await sesion.delete(item)
    await recalcular_total(sesion, orden)
    contexto.grupal.ultima_actividad_en = ahora or _ahora()
    quedan = await sesion.scalar(
        select(func.count())
        .select_from(ItemOrden)
        .where(ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente")
    )
    if not quedan:
        await enviar_si_todos_listos(sesion, contexto.grupal, ahora=ahora)
    return orden


OPERACION_AGREGAR = "orden_agregar"


@dataclass(frozen=True)
class Agregado:
    """Mi orden tras agregar, y si es la repetición de un intento que ya había agregado."""

    orden: OrdenDeMiembro
    repetida: bool


async def _sigue_en_pie(sesion: AsyncSession, orden_id: UUID) -> bool:
    """¿Lo que se agregó a esa orden sigue pedido, por alguien que sigue en la mesa? No, si la orden
    está `cerrada`: cerrar la cuenta con «descartar» y liberar la mesa borran lo que se armaba. Tampoco
    si su dueño ya salió, aunque su orden siga abierta en la base: le toca su 403. Lo que fue a la
    cocina o está en la cuenta (`confirmada`, `enviada`) sigue en pie."""
    orden, miembro = (
        await sesion.execute(
            select(OrdenPersonal.estado, MiembroSesion.estado)
            .join(MiembroSesion, MiembroSesion.id == OrdenPersonal.miembro_id)
            .where(OrdenPersonal.id == orden_id)
        )
    ).one()
    return orden != "cerrada" and miembro not in ESTADOS_MIEMBRO_SIN_LUGAR


async def agregar_y_leer(
    sesion: AsyncSession,
    invitado: Invitado,
    platillo_id: UUID,
    cantidad: int = 1,
    notas: str | None = None,
    *,
    clave: str | None = None,
) -> Agregado:
    """`agregar` para la ruta: responde la orden que se tocó leída **en la misma transacción**
    (revisión B1: releer la orden viva después del `commit()` daba 500 si otra petición del
    mismo miembro la confirmaba y enviaba entre medio).

    Con `clave` (`Idempotency-Key`, T-4.140), el mismo intento agrega **una vez**: el navegador
    manda otra vez, solo, un `POST` cuya conexión se cae sin contestar. La repetición no agrega y
    devuelve la orden **como está ahora**, no como quedó entonces, porque el teléfono pinta lo que
    recibe: la que se arma o ya se confirmó y, si no hay, la que recibió el platillo. Por eso sólo se
    guarda el id de esa orden. No purga: lo hace confirmar, que va siempre después.

    **Es una repetición sólo mientras decir «agregado» siga siendo verdad** (`_sigue_en_pie`): si no,
    sigue el camino de siempre, que da su rechazo o, reabierta la cuenta, lo agrega."""
    cantidad = _validar_cantidad(cantidad)
    notas = _validar_notas(notas)
    ambito = idempotencia.ambito(OPERACION_AGREGAR, invitado.miembro_id)

    async def ya_agregado() -> Agregado | None:
        if clave is None:
            return None
        guardada = await idempotencia.buscar(sesion, ambito, clave)
        if guardada is None:
            return None
        la_que_lo_recibio = UUID(guardada.respuesta["orden_id"])
        if not await _sigue_en_pie(sesion, la_que_lo_recibio):
            return None
        viva = await mi_orden(sesion, invitado)
        return Agregado(viva or await leer_orden(sesion, la_que_lo_recibio), repetida=True)

    async def cuerpo() -> Agregado:
        contexto = await bloquear_para_pedir(sesion, invitado)
        repetida = await ya_agregado()  # la otra copia pudo ganar el candado
        if repetida is not None:
            return repetida
        item = await insertar_item(sesion, contexto, platillo_id, cantidad, notas)
        if clave is not None:
            guardado = {"orden_id": str(item.orden_id)}
            # Puede haber una de antes, de una orden que ya no está en pie: ésta la sustituye.
            await idempotencia.guardar(sesion, ambito, clave, 201, guardado, sustituye=True)
        return Agregado(await leer_orden(sesion, item.orden_id), repetida=False)

    repetida = await ya_agregado()  # antes de todo candado: no espera a la mesa
    if repetida is not None:
        return repetida
    try:
        return await _una_transaccion(sesion, invitado, cuerpo)
    except ErrorCarta:
        # Entre que la otra copia agregó y ésta tuvo el candado, la cuenta pudo cerrarse con el
        # platillo dentro. El rechazo diría que no se agregó, y sí.
        repetida = await ya_agregado()
        if repetida is not None:
            return repetida
        raise


async def modificar_y_leer(
    sesion: AsyncSession,
    invitado: Invitado,
    item_id: UUID,
    *,
    cantidad: int | None = None,
    notas: str | None | EllipsisType = ...,
) -> OrdenDeMiembro:
    """`modificar` para la ruta, con la orden leída en la misma transacción (revisión B1)."""
    nueva_cantidad = None if cantidad is None else _validar_cantidad(cantidad)
    nuevas_notas = notas if isinstance(notas, EllipsisType) else _validar_notas(notas)

    async def cuerpo() -> OrdenDeMiembro:
        contexto = await bloquear_para_pedir(sesion, invitado)
        orden = await _modificar_en(sesion, contexto, item_id, nueva_cantidad, nuevas_notas, None)
        return await leer_orden(sesion, orden.id)

    return await _una_transaccion(sesion, invitado, cuerpo)


async def quitar_y_leer(sesion: AsyncSession, invitado: Invitado, item_id: UUID) -> OrdenDeMiembro:
    """`quitar` para la ruta, con la orden leída en la misma transacción (revisión B1)."""

    async def cuerpo() -> OrdenDeMiembro:
        contexto = await bloquear_para_pedir(sesion, invitado, exclusivo=True)
        orden = await _quitar_en(sesion, contexto, item_id, None)
        return await leer_orden(sesion, orden.id)

    return await _una_transaccion(sesion, invitado, cuerpo)


# ---------------------------------------------------------------------------
# Precio que cambió (AC-10.4)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CambioPrecio:
    item_id: UUID
    platillo_id: UUID
    nombre: str
    anterior: Decimal
    nuevo: Decimal


async def refrescar_precios(sesion: AsyncSession, orden: OrdenPersonal) -> list[CambioPrecio]:
    """Pone en cada ítem vigente el precio que el platillo tiene **ahora** y recalcula
    subtotales y total; devuelve lo que cambió para advertirlo (AC-10.4). No confirma: T-3.2
    la llama en su transacción, con los candados del protocolo, justo antes de bloquear la
    orden. Que un platillo ya no esté disponible lo decide quien confirma. Escribe por `id`,
    como siempre, y lo que devuelve va como se agregó (T-4.132)."""
    if orden.bloqueada:
        raise orden_bloqueada()
    filas = (
        await sesion.execute(
            select(ItemOrden, Platillo)
            .join(Platillo, Platillo.id == ItemOrden.platillo_id)
            .where(ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente")
            .order_by(ItemOrden.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    cambios: list[tuple[ItemOrden, CambioPrecio]] = []
    for item, platillo in filas:
        vigente = Decimal(platillo.precio)
        if vigente != item.precio_unitario:
            cambio = CambioPrecio(
                item.id, platillo.id, platillo.nombre, item.precio_unitario, vigente
            )
            cambios.append((item, cambio))
            item.precio_unitario = vigente
            item.subtotal = _subtotal(vigente, item.cantidad)
    await recalcular_total(sesion, orden)
    cambios.sort(key=lambda c: lugar_en_la_lista(c[0].agregado_en, c[0].id))
    return [cambio for _, cambio in cambios]


# ---------------------------------------------------------------------------
# Lectura de la orden del miembro (fuera de la foto compartida)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class LineaDeOrden:
    """Forma de `app.schemas.orden.ItemDeOrden`."""

    id: UUID
    platillo_id: UUID
    nombre: str
    cantidad: int
    notas: str | None
    precio_unitario: Decimal
    subtotal: Decimal


@dataclass(frozen=True)
class OrdenDeMiembro:
    """Forma de `app.schemas.orden.MiOrden`."""

    id: UUID
    estado: str
    items: list[LineaDeOrden]
    subtotal: Decimal


async def mi_orden(sesion: AsyncSession, invitado: Invitado) -> OrdenDeMiembro | None:
    """La orden viva del miembro (`armando` o `confirmada`), o `None`. Sólo lectura, sin
    candados; los ítems cancelados por el personal no salen."""
    orden = await sesion.scalar(
        select(OrdenPersonal).where(
            OrdenPersonal.miembro_id == invitado.miembro_id,
            OrdenPersonal.sesion_id == invitado.sesion_id,
            OrdenPersonal.estado.in_(ESTADOS_ORDEN_VIVA),
        )
    )
    if orden is None:
        return None
    return await _orden_de_miembro(sesion, orden)


async def _orden_de_miembro(sesion: AsyncSession, orden: OrdenPersonal) -> OrdenDeMiembro:
    filas = (
        await sesion.execute(
            select(ItemOrden, Platillo.nombre)
            .join(Platillo, Platillo.id == ItemOrden.platillo_id)
            .where(ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente")
            .order_by(*como_se_agregaron())
            .execution_options(populate_existing=True)
        )
    ).all()
    lineas = [
        LineaDeOrden(
            i.id, i.platillo_id, nombre, i.cantidad, i.notas, i.precio_unitario, i.subtotal
        )
        for i, nombre in filas
    ]
    return OrdenDeMiembro(
        orden.id, orden.estado, lineas, sum((x.subtotal for x in lineas), Decimal("0"))
    )


# ---------------------------------------------------------------------------
# Confirmar, deshacer y la comanda de cada ronda (T-3.2: US-11, US-12, AC-29.2)
# ---------------------------------------------------------------------------

OPERACION_CONFIRMAR = "orden_confirmar"


def orden_vacia() -> ErrorCarta:
    return ErrorCarta(
        "ORDEN_VACIA", "Tu orden está vacía: agrega al menos un platillo para confirmarla.", 409
    )


def sesion_ya_enviada() -> ErrorCarta:
    return ErrorCarta(
        "SESION_YA_ENVIADA",
        "Tu orden ya se envió al mesero; para algo más, agrega una ronda nueva.",
        409,
    )


def _platillos_fuera_del_menu(item_ids: list[UUID]) -> ErrorCarta:
    return ErrorCarta(
        "PLATILLO_NO_DISPONIBLE",
        "Algún platillo de tu orden ya no está disponible; quítalo para confirmar.",
        409,
        {"item_ids": [str(i) for i in item_ids]},
    )


async def _items_que_ya_no_se_piden(sesion: AsyncSession, orden: OrdenPersonal) -> list[UUID]:
    """Los ítems vigentes cuyo platillo ya no está en el menú (de baja, sin categoría activa) o
    está agotado: la misma condición que `_platillo_para_pedir` (nota 2 de la revisión de
    T-3.1). `refrescar_precios` no lo comprueba. Correlacionada por el platillo de cada ítem
    (T-4.4: con `NOT IN` leía los platillos pedibles de **todos** los restaurantes, un `Seq Scan`
    que crece con los inquilinos; `platillo_id` es NOT NULL, así que el resultado es el mismo)."""
    pedible = (
        select(Platillo.id)
        .join(CategoriaMenu, CategoriaMenu.id == Platillo.categoria_id)
        .where(
            Platillo.id == ItemOrden.platillo_id,
            Platillo.activo.is_(True),
            Platillo.disponible.is_(True),
            CategoriaMenu.activa.is_(True),
        )
        .exists()
    )
    return list(
        (
            await sesion.scalars(
                select(ItemOrden.id)
                .where(
                    ItemOrden.orden_id == orden.id,
                    ItemOrden.estado == "vigente",
                    ~pedible,
                )
                .order_by(*como_se_agregaron())
            )
        ).all()
    )


async def enviar_si_todos_listos(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    *,
    ahora: datetime | None = None,
    autor: marcas.Autor | None = None,
) -> Comanda | None:
    """Si la ronda está completa, crea su comanda (AC-12.1, AC-29.2). No confirma.

    **Exige el `FOR UPDATE` de la sesión** (`bloquear_para_pedir(..., exclusivo=True)`):
    `comanda.secuencia` es `max + 1` bajo ese candado (con `max + 1` sin él, 10 inserciones
    simultáneas daban 4 `UniqueViolation`). T-3.8 y T-3.11 la llaman también cuando una cuenta
    se cierra o alguien sale de la mesa y con eso la ronda queda completa.

    **Quién cuenta** («activos», enmienda de AC-12.1): los miembros que pueden pedir (`activo` o
    `desconectado`, sin cuenta cerrada); nunca retirados, flotantes ni cuentas cerradas.
    **Ronda 1** (la sesión aún no tiene comandas): todos los activos con su orden confirmada, el
    «3 de 4 listos» de AC-11.4. **Rondas siguientes** (AC-29.2, AC-12.4: «el tardío pide
    aparte»): sólo los activos con una orden de esta ronda **con al menos un ítem vigente**;
    quien no pide nada (o abrió una orden y la vació) no detiene a los demás. Entran a la
    comanda las órdenes confirmadas **con ítems** de quien sigue en la mesa (no retirado ni
    flotante) y pasan a `enviada` (bloqueadas, INV-3): deshacer ya no es posible (AC-11.3) y la
    orden siguiente de ese miembro abre otra ronda (`uq_orden_viva_por_miembro` sólo cubre
    `armando` y `confirmada`). **«No voy a pedir»** (AC-11.5, T-3.23) es una orden confirmada
    vacía: cuenta como lista en la ronda 1, no entra en la comanda (pasa a `enviada` sin fila
    en `comanda_orden`) y, si nadie de la ronda tiene ítems, no sale ninguna comanda."""
    miembros = await _miembros_de_la_ronda(sesion, grupal)
    vivas = await _ordenes_vivas_bloqueadas(sesion, grupal)
    confirmadas = [
        o for o in vivas if o.estado == "confirmada" and o.miembro_id in miembros.en_la_mesa
    ]
    if not confirmadas:
        return None
    con_items = await _ordenes_con_items(sesion, [o.id for o in vivas])
    hubo_comanda = await _hubo_comanda(sesion, grupal.id)
    if not hubo_comanda:
        participantes = miembros.pidiendo
    else:
        # Una orden abierta sin ítems vigentes no es pedir: no detiene la ronda (revisión A3).
        participantes = {o.miembro_id for o in vivas if o.id in con_items} & miembros.pidiendo
    if not participantes <= {o.miembro_id for o in confirmadas}:
        return None
    # «No voy a pedir» (AC-11.5): su orden confirmada vacía cuenta como lista pero no entra en
    # la comanda; si nadie tiene ítems, no hay comanda vacía.
    if not any(o.id in con_items for o in confirmadas):
        return None
    return await _crear_comanda(sesion, grupal, confirmadas, con_items, ahora=ahora, autor=autor)


@dataclass(frozen=True)
class _MiembrosDeLaRonda:
    pidiendo: set[UUID]  # pueden pedir: `activo` o `desconectado`, sin cuenta cerrada
    en_la_mesa: set[UUID]  # ni retirados ni flotantes


async def _miembros_de_la_ronda(sesion: AsyncSession, grupal: SesionGrupal) -> _MiembrosDeLaRonda:
    miembros = (
        await sesion.execute(
            select(MiembroSesion.id, MiembroSesion.estado, MiembroSesion.cuenta_cerrada_en)
            .where(MiembroSesion.sesion_id == grupal.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    return _MiembrosDeLaRonda(
        pidiendo={
            m
            for m, estado, cerrada in miembros
            if estado in ESTADOS_MIEMBRO_PIDE and cerrada is None
        },
        en_la_mesa={m for m, estado, _ in miembros if estado not in ESTADOS_MIEMBRO_SIN_LUGAR},
    )


async def _ordenes_vivas_bloqueadas(
    sesion: AsyncSession, grupal: SesionGrupal
) -> Sequence[OrdenPersonal]:
    return (
        await sesion.scalars(
            select(OrdenPersonal)
            .where(
                OrdenPersonal.sesion_id == grupal.id,
                OrdenPersonal.estado.in_(ESTADOS_ORDEN_VIVA),
            )
            .order_by(OrdenPersonal.creada_en, OrdenPersonal.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()


async def _ordenes_con_items(sesion: AsyncSession, orden_ids: Sequence[UUID]) -> set[UUID]:
    """De esas órdenes, las que tienen al menos un ítem vigente."""
    if not orden_ids:
        return set()
    return set(
        (
            await sesion.scalars(
                select(ItemOrden.orden_id)
                .where(ItemOrden.orden_id.in_(orden_ids), ItemOrden.estado == "vigente")
                .distinct()
            )
        ).all()
    )


async def tiene_items_vigentes(sesion: AsyncSession, orden_id: UUID) -> bool:
    return bool(await _ordenes_con_items(sesion, [orden_id]))


async def _hubo_comanda(sesion: AsyncSession, sesion_id: UUID) -> bool:
    """Si la sesión ya tiene alguna comanda: decide la ronda 1 (AC-11.5, AC-29.2). Cuenta
    **cualquier** comanda, `cancelada` incluida. La escribe T-3.11 al cancelar el último ítem
    vigente de una comanda (`correcciones.cancelar_item`) y decidió que esa ronda sigue contando
    como enviada: «No voy a pedir» da `RONDA_YA_ENVIADA` y lo siguiente es ronda ≥ 2 (revisión C4
    de T-3.23 y fila de T-3.11 en 04 §11)."""
    return (
        await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == sesion_id).limit(1))
    ) is not None


async def _crear_comanda(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    confirmadas: Sequence[OrdenPersonal],
    con_items: set[UUID],
    *,
    ahora: datetime | None,
    autor: marcas.Autor | None,
) -> Comanda:
    """La comanda de la ronda con las órdenes confirmadas **con ítems**; las confirmadas vacías
    («No voy a pedir», AC-11.5) pasan también a `enviada`, sin entrar en ella: su ronda terminó y
    la orden siguiente de ese miembro abre otra. Bajo el `FOR UPDATE` de la sesión."""
    entran = [o for o in confirmadas if o.id in con_items]
    total = sum((o.total for o in entran), Decimal("0"))
    if total > TOTAL_MAXIMO:  # sólo un estimado para el personal: no detiene la comanda
        log.warning("comanda: el total estimado no cabe en NUMERIC(10,2); se acota")
        total = TOTAL_MAXIMO
    momento = ahora or _ahora()
    # Bajo el `FOR UPDATE` de la sesión: nadie más inserta una comanda de esta sesión a la vez.
    secuencia = await sesion.scalar(
        select(func.coalesce(func.max(Comanda.secuencia), 0) + 1).where(
            Comanda.sesion_id == grupal.id
        )
    )
    comanda = Comanda(
        restaurante_id=grupal.restaurante_id,
        mesa_id=grupal.mesa_id,  # la de la sesión (la base no lo exige, nota de T-3.1)
        sesion_id=grupal.id,
        secuencia=int(secuencia or 1),
        estado=EstadoComanda.abierta,
        total_estimado=total,
        num_comensales=len(entran),
        creada_en=momento,
    )
    sesion.add(comanda)
    await sesion.flush()
    sesion.add_all(ComandaOrden(comanda_id=comanda.id, orden_id=o.id) for o in entran)
    # Hora y autor de cada comanda (AC-35.1, T-3.8): del comensal que completó la ronda, o de
    # la persona del personal cuya acción la completó (cerrar una cuenta por él, mandar la ronda).
    sesion.add(marcas.nueva_marca(grupal, "comanda", autor=autor, comanda_id=comanda.id))
    for o in confirmadas:
        o.estado = "enviada"  # sigue bloqueada (`ck_orden_bloqueada_coherente`)
    if grupal.estado == "activa":
        grupal.estado = "lista_para_enviar"
    await sesion.flush()
    log.info("comanda %s: ronda %d con %d órdenes", comanda.id, comanda.secuencia, len(entran))
    return comanda


def sin_ordenes_confirmadas() -> ErrorCarta:
    return ErrorCarta(
        "SIN_ORDENES_CONFIRMADAS",
        "Nadie en la mesa ha confirmado platillos: no hay ronda que mandar.",
        409,
    )


async def mandar_ronda(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    *,
    ahora: datetime | None = None,
    autor: marcas.Autor | None = None,
) -> Comanda:
    """El personal manda la ronda sin esperar a quien sigue armando (AC-12.6). **Exige el `FOR
    UPDATE` de la sesión** (lo toma `ciclo.mandar_ronda`, que comprueba restaurante y vigencia):
    la comanda lleva las órdenes confirmadas con ítems de quien sigue en la mesa; las que se
    arman se quedan para la ronda siguiente. Sin ninguna confirmada con ítems, 409
    `SIN_ORDENES_CONFIRMADAS` y no hay comanda vacía. No confirma la transacción."""
    miembros = await _miembros_de_la_ronda(sesion, grupal)
    vivas = await _ordenes_vivas_bloqueadas(sesion, grupal)
    confirmadas = [
        o for o in vivas if o.estado == "confirmada" and o.miembro_id in miembros.en_la_mesa
    ]
    con_items = await _ordenes_con_items(sesion, [o.id for o in confirmadas])
    if not con_items:
        raise sin_ordenes_confirmadas()
    momento = ahora or _ahora()
    grupal.ultima_actividad_en = momento
    return await _crear_comanda(sesion, grupal, confirmadas, con_items, ahora=momento, autor=autor)


def _orden_json(orden: OrdenDeMiembro, cambios: list[CambioPrecio] | None) -> dict[str, Any]:
    datos: dict[str, Any] = {
        "id": orden.id,
        "estado": orden.estado,
        "items": [vars(linea) for linea in orden.items],
        "subtotal": orden.subtotal,
    }
    if cambios is not None:
        datos["cambios_de_precio"] = [vars(c) for c in cambios]
    return esquemas_orden.MiOrden.model_validate(datos).model_dump(mode="json")


async def leer_orden(sesion: AsyncSession, orden_id: UUID) -> OrdenDeMiembro:
    """Una orden por id con sus ítems vigentes (también `enviada`, para la respuesta de
    confirmar cuando la ronda salió en comanda)."""
    orden = await sesion.get(OrdenPersonal, orden_id, populate_existing=True)
    assert orden is not None
    return await _orden_de_miembro(sesion, orden)


async def congelar(
    sesion: AsyncSession,
    orden: OrdenPersonal,
    grupal: SesionGrupal,
    *,
    ahora: datetime | None = None,
) -> list[CambioPrecio]:
    """Confirma una orden que se arma, ya bloqueada con el protocolo (sesión `FOR UPDATE`,
    orden `FOR UPDATE`): 409 `ORDEN_VACIA` sin ítems vigentes (AC-11.2), 409
    `PLATILLO_NO_DISPONIBLE` si un platillo salió del menú, precios vigentes (AC-10.4) y
    `confirmada` + `bloqueada` en la misma sentencia. La usan `confirmar` y cerrar la cuenta
    con «confirmar lo pendiente» (T-3.8, AC-29.3). No confirma la transacción."""
    vigentes = await sesion.scalar(
        select(func.count())
        .select_from(ItemOrden)
        .where(ItemOrden.orden_id == orden.id, ItemOrden.estado == "vigente")
    )
    if not vigentes:
        raise orden_vacia()
    fuera = await _items_que_ya_no_se_piden(sesion, orden)
    if fuera:
        raise _platillos_fuera_del_menu(fuera)
    cambios = await refrescar_precios(sesion, orden)
    # Un precio que subió puede pasar la cuenta del tope (A1 de la ronda de T-3.8).
    await comprobar_tope_del_miembro(sesion, grupal.id, orden.miembro_id)
    orden.estado = "confirmada"
    orden.bloqueada = True
    orden.confirmada_en = ahora or _ahora()
    grupal.ultima_actividad_en = ahora or _ahora()
    await sesion.flush()
    return cambios


async def cerrar_ordenes_armando(sesion: AsyncSession, sesion_ids: Sequence[UUID]) -> int:
    """Cierra las órdenes que se arman de esas sesiones (T-3.8): sus ítems nunca se
    confirmaron, así que se **descartan** (se borran, como «quitar»: no son cargos ni historia)
    y la orden pasa a `cerrada` con `bloqueada` en la misma sentencia
    (`ck_orden_bloqueada_coherente`). Así una orden `cerrada` nunca suma a la cuenta
    (`consumo_por_miembro` cuenta las cerradas). Quien llama tiene el candado de cada sesión (o
    las acaba de cerrar). Cierra también las confirmadas sin ítems vigentes (no cuentan en lo
    que regresa). No confirma; regresa cuántas que se armaban cerró."""
    if not sesion_ids:
        return 0
    # Las confirmadas sin ítems vigentes («No voy a pedir», o todo cancelado por el personal)
    # dejan de estar vivas: `cerrada`, sin borrar nada (revisión B1 de T-3.23).
    vigentes = select(ItemOrden.id).where(
        ItemOrden.orden_id == OrdenPersonal.id, ItemOrden.estado == "vigente"
    )
    await sesion.execute(
        update(OrdenPersonal)
        .where(
            OrdenPersonal.sesion_id.in_(sesion_ids),
            OrdenPersonal.estado == "confirmada",
            ~vigentes.exists(),
        )
        .values(estado="cerrada")
        .execution_options(synchronize_session=False)
    )
    armando = (
        select(OrdenPersonal.id)
        .where(OrdenPersonal.sesion_id.in_(sesion_ids), OrdenPersonal.estado == "armando")
        .scalar_subquery()
    )
    await sesion.execute(
        delete(ItemOrden)
        .where(ItemOrden.orden_id.in_(armando))
        .execution_options(synchronize_session=False)
    )
    cerradas = await sesion.execute(
        update(OrdenPersonal)
        .where(OrdenPersonal.sesion_id.in_(sesion_ids), OrdenPersonal.estado == "armando")
        .values(estado="cerrada", bloqueada=True)
        .execution_options(synchronize_session=False)
    )
    return int(getattr(cerradas, "rowcount", 0) or 0)


@dataclass(frozen=True)
class Confirmacion:
    """El cuerpo JSON de `MiOrden` (con `cambios_de_precio`) y si es una repetición."""

    cuerpo: dict[str, Any]
    repetida: bool
    comanda_id: UUID | None = None


async def _una_sola_vez(
    sesion: AsyncSession,
    invitado: Invitado,
    operacion: str,
    clave: str | None,
    ahora: datetime | None,
    hacer: Callable[[Contexto], Awaitable[tuple[Confirmacion, bool]]],
) -> Confirmacion:
    """`hacer` con la mesa tomada (`FOR UPDATE`), o lo que ya se guardó con esa `clave`. Confirma la
    transacción. `hacer` dice también si congeló la orden: sólo entonces se guarda la respuesta, y una
    clave nueva sobre una orden ya confirmada no deja fila (revisión A1: la tabla no crece sin tope).

    La clave se busca tres veces: antes de todo candado (la repetición no espera a la mesa); con el
    candado, porque la otra copia pudo ganarlo; y tras un 409 `CUENTA_CERRADA` (T-4.142): si el
    personal cerró la cuenta entre las dos copias, la orden sigue confirmada y ese rechazo diría que
    no. Los demás son ciertos y pasan: quien ya no está en la mesa (403), o a quien se la cerraron
    (410), tiene una orden que nadie va a servir."""
    ambito = idempotencia.ambito(operacion, invitado.miembro_id)

    async def ya_quedo() -> Confirmacion | None:
        if clave is None:
            return None
        guardada = await idempotencia.buscar(sesion, ambito, clave, ahora=ahora)
        return None if guardada is None else Confirmacion(guardada.respuesta, repetida=True)

    async def cuerpo() -> Confirmacion:
        contexto = await bloquear_para_pedir(sesion, invitado, exclusivo=True)
        repetida = await ya_quedo()
        if repetida is not None:
            return repetida
        hecha, congelo = await hacer(contexto)
        if clave is not None and congelo:
            await idempotencia.guardar(sesion, ambito, clave, 200, hecha.cuerpo, ahora=ahora)
        return hecha

    repetida = await ya_quedo()
    if repetida is not None:
        return repetida
    try:
        resultado = await _una_transaccion(sesion, invitado, cuerpo)
    except ErrorCarta as error:
        repetida = await ya_quedo() if error.codigo == "CUENTA_CERRADA" else None
        if repetida is not None:
            return repetida
        raise
    if clave is not None and not resultado.repetida:
        await idempotencia.purgar_si_toca(sesion)
    return resultado


async def confirmar(
    sesion: AsyncSession,
    invitado: Invitado,
    *,
    clave: str | None = None,
    ahora: datetime | None = None,
) -> Confirmacion:
    """Confirma la orden que el comensal arma (AC-11.1) y, si con eso la ronda queda completa,
    crea su comanda (AC-12.1, AC-29.2). Confirma la transacción.

    Bajo `FOR UPDATE` de la sesión (`exclusivo=True`) y de la orden: 409 `ORDEN_VACIA` sin
    ítems vigentes (AC-11.2); 409 `PLATILLO_NO_DISPONIBLE` con `detalles.item_ids` si un platillo
    salió del menú o se agotó; pone los precios vigentes (`refrescar_precios`, AC-10.4) y
    congela: `estado = 'confirmada'` y `bloqueada` en la **misma** sentencia
    (`ck_orden_bloqueada_coherente`). Una orden ya confirmada se devuelve tal cual (200),
    también la confirmada vacía de «No voy a pedir» (revisión C3 de T-3.23: confirmar es «estoy
    listo» y ya lo está; `ORDEN_VACIA` es para quien intenta mandar una orden vacía que se arma,
    AC-11.2); sin orden viva, 409 `SESION_YA_ENVIADA` si la última ya salió en una comanda.

    Con `clave` (`Idempotency-Key`): una clave ya usada por este miembro devuelve la respuesta
    guardada sin tocar nada, aunque la cuenta se haya cerrado entre tanto
    (`app.core.idempotencia`). Sólo se guarda la respuesta de la petición que congeló la orden.
    Una clave es de un intento: reutilizarla en otra ronda repite el cuerpo viejo."""

    async def hacer(contexto: Contexto) -> tuple[Confirmacion, bool]:
        orden = await orden_viva(sesion, contexto.miembro.id)
        if orden is None:
            # Quien confirmó el último y perdió la respuesta no ve «tu orden está vacía» (A4).
            raise await _sin_orden_viva(sesion, contexto.miembro.id)
        cambios: list[CambioPrecio] = []
        congelo = orden.estado == "armando"
        if congelo:
            # Una orden armada antes del tope (o por un camino que no lo comprobó) no sale a la
            # cocina con más de `TOPE_PIEZAS` (AC-42.22): se reduce o se pide con el mesero.
            await comprobar_tope_de_piezas(sesion, orden.id)
            cambios = await congelar(sesion, orden, contexto.grupal, ahora=ahora)
        comanda = await enviar_si_todos_listos(sesion, contexto.grupal, ahora=ahora)
        respuesta = _orden_json(await leer_orden(sesion, orden.id), cambios)
        comanda_id = None if comanda is None else comanda.id
        return Confirmacion(respuesta, repetida=False, comanda_id=comanda_id), congelo

    return await _una_sola_vez(sesion, invitado, OPERACION_CONFIRMAR, clave, ahora, hacer)


async def _sin_orden_viva(sesion: AsyncSession, miembro_id: UUID) -> ErrorCarta:
    """409 `SESION_YA_ENVIADA` si el miembro ya tiene una orden enviada; si no, `ORDEN_VACIA`."""
    enviada = await sesion.scalar(
        select(OrdenPersonal.id)
        .where(OrdenPersonal.miembro_id == miembro_id, OrdenPersonal.estado == "enviada")
        .limit(1)
    )
    return sesion_ya_enviada() if enviada is not None else orden_vacia()


async def deshacer(
    sesion: AsyncSession, invitado: Invitado, *, ahora: datetime | None = None
) -> OrdenDeMiembro:
    """Deshace la confirmación mientras la orden no salió en una comanda (AC-11.3): la orden
    vuelve a `armando` y se desbloquea en una sola sentencia. Sin orden confirmada: 409
    `SESION_YA_ENVIADA` si la última ya se envió, 409 `ORDEN_VACIA` si nunca pidió. Una orden
    que se arma se devuelve tal cual. Confirma."""

    async def cuerpo() -> OrdenDeMiembro:
        # El mismo candado que confirmar: la comanda de otro comensal no sale a la mitad.
        contexto = await bloquear_para_pedir(sesion, invitado, exclusivo=True)
        orden = await orden_viva(sesion, contexto.miembro.id)
        if orden is None:
            raise await _sin_orden_viva(sesion, contexto.miembro.id)
        if orden.estado == "confirmada":
            orden.estado = "armando"
            orden.bloqueada = False
            orden.confirmada_en = None
            contexto.grupal.ultima_actividad_en = ahora or _ahora()
            await sesion.flush()
        return await _orden_de_miembro(sesion, orden)

    return await _una_transaccion(sesion, invitado, cuerpo)


OPERACION_NO_PEDIR = "orden_no_pedir"
# Su respuesta guardada 24 h es la orden, con sus notas: quitar los datos de una persona las borra
# (`derechos.py`, T-4.108). Una operación nueva con `Idempotency-Key` que guarde la orden entra aquí.
OPERACIONES_QUE_GUARDAN_LA_ORDEN = (OPERACION_CONFIRMAR, OPERACION_NO_PEDIR)


def ronda_ya_enviada() -> ErrorCarta:
    return ErrorCarta(
        "RONDA_YA_ENVIADA",
        "Tu mesa ya mandó su primera ronda; si después quieres algo, agrégalo y confírmalo.",
        409,
    )


def orden_con_platillos() -> ErrorCarta:
    return ErrorCarta(
        "ORDEN_CON_PLATILLOS",
        "Tienes platillos en tu orden: quítalos para decir que no vas a pedir.",
        409,
    )


async def no_voy_a_pedir(
    sesion: AsyncSession,
    invitado: Invitado,
    *,
    clave: str | None = None,
    ahora: datetime | None = None,
) -> Confirmacion:
    """«No voy a pedir» (AC-11.5, enmienda de AC-11.2; T-3.23): mientras la mesa no tenga
    ninguna comanda, el comensal sin ítems vigentes queda **listo** con una orden confirmada
    vacía (`confirmada`, `bloqueada`, total 0; la crea si no tenía orden viva). `deshacer` la
    devuelve a `armando` como a cualquier confirmación (AC-11.3) y `enviar_si_todos_listos` la
    cuenta como lista sin meterla en la comanda. Si con esto la ronda queda completa sale la
    comanda (o ninguna, si nadie pidió). Confirma la transacción.

    Mismos candados que `confirmar` (sesión `FOR UPDATE`, después la orden). 409
    `RONDA_YA_ENVIADA` si la mesa ya tiene una comanda; 409 `ORDEN_CON_PLATILLOS` si su orden
    viva tiene ítems vigentes (armando o confirmada); repetirlo con la orden ya vacía y
    confirmada la devuelve tal cual. `Idempotency-Key` con la semántica de `confirmar` (ámbito
    propio): quien completó la ronda y perdió la respuesta la recupera aunque ya haya comanda."""

    async def hacer(contexto: Contexto) -> tuple[Confirmacion, bool]:
        if await _hubo_comanda(sesion, contexto.grupal.id):
            raise ronda_ya_enviada()
        momento = ahora or _ahora()
        orden = await orden_viva(sesion, contexto.miembro.id)
        if orden is not None and await _ordenes_con_items(sesion, [orden.id]):
            raise orden_con_platillos()
        cambio = orden is None or orden.estado == "armando"
        if orden is None:
            orden = OrdenPersonal(
                sesion_id=contexto.grupal.id,
                miembro_id=contexto.miembro.id,
                estado="confirmada",
                bloqueada=True,
                total=Decimal("0"),
                confirmada_en=momento,
            )
            sesion.add(orden)
        elif cambio:
            orden.estado = "confirmada"
            orden.bloqueada = True
            orden.total = Decimal("0")
            orden.confirmada_en = momento
        if cambio:
            contexto.grupal.ultima_actividad_en = momento
            await sesion.flush()
        comanda = await enviar_si_todos_listos(sesion, contexto.grupal, ahora=momento)
        respuesta = _orden_json(await leer_orden(sesion, orden.id), None)
        comanda_id = None if comanda is None else comanda.id
        return Confirmacion(respuesta, repetida=False, comanda_id=comanda_id), cambio

    return await _una_sola_vez(sesion, invitado, OPERACION_NO_PEDIR, clave, ahora, hacer)


# ---------------------------------------------------------------------------
# Cuenta sobre el reparto, en centavos (Spec 001 §7)
# ---------------------------------------------------------------------------


def a_centavos(importe: Decimal) -> int:
    """Pesos con dos decimales → centavos enteros, exacto."""
    centavos = importe * 100
    if centavos != centavos.to_integral_value():
        raise ValueError(f"{importe} tiene más de dos decimales")
    return int(centavos)


def repartir(subtotal_centavos: int, partes: Sequence[tuple[int, int]]) -> list[int]:
    """Reparte `subtotal_centavos` entre `partes` = [(posicion, parte_pb)], en el orden dado.

    Cada parte recibe `⌊subtotal × parte_pb / 10000⌋`; el resto (lo que falta para
    `⌊subtotal × Σparte_pb / 10000⌋`) va a la de mayor `posicion` (Spec 001 §7: «el resto, a
    la última fila»). Si las partes suman 10000, el resultado suma exactamente el subtotal.
    No depende del orden de entrada **mientras las posiciones sean distintas**; con una
    `posicion` repetida en la cima, el resto va a la última de ellas en el orden dado. La base no
    lo impide (sólo es único `(item_id, miembro_id)`), así que `consumo_por_miembro` ordena por
    `(posicion, id)` y su resultado es el mismo en cada lectura."""
    if subtotal_centavos < 0:
        raise ValueError("subtotal negativo")
    if not partes:
        return []
    if any(not 1 <= pb <= PARTE_COMPLETA_PB for _, pb in partes):
        raise ValueError("parte fuera de 1..10000")
    suma_pb = sum(pb for _, pb in partes)
    if suma_pb > PARTE_COMPLETA_PB:
        raise ValueError("las partes pasan del 100 %")
    importes = [subtotal_centavos * pb // PARTE_COMPLETA_PB for _, pb in partes]
    resto = subtotal_centavos * suma_pb // PARTE_COMPLETA_PB - sum(importes)
    ultima = max(range(len(partes)), key=lambda i: (partes[i][0], i))
    importes[ultima] += resto
    return importes


@dataclass(frozen=True)
class Consumo:
    """La cuenta de la mesa repartida por comensal, en centavos.

    `por_miembro` tiene a todo miembro no retirado (aunque sea con 0). Lo que no tiene
    responsable **no se descarta**: la parte de un cargo que cae en un comensal retirado, la de
    un cargo sin filas de reparto y lo que falta cuando sus partes no llegan al 100 % suman
    `sin_responsable_centavos`, y sus cargos van en `cargos_sin_responsable`. T-3.8 no deja
    cerrar ni limpiar la mesa mientras haya algo ahí. Siempre:
    `sum(por_miembro.values()) + sin_responsable_centavos == total_centavos`."""

    por_miembro: dict[UUID, int]
    sin_responsable_centavos: int
    cargos_sin_responsable: tuple[UUID, ...]
    total_centavos: int


async def consumo_por_miembro(
    sesion: AsyncSession, sesion_id: UUID, *, incluir_sin_confirmar: bool = False
) -> Consumo:
    """Consumo en centavos de cada comensal de la sesión, calculado sobre `reparto_cargo`.

    Cuenta los cargos vigentes (sin `cancelado_personal`) de órdenes confirmadas, enviadas o
    cerradas; con `incluir_sin_confirmar=True`, también los de la orden que se arma (el total
    estimado). Lo que no tiene responsable vivo va aparte (ver `Consumo`). Lee los cargos y los
    miembros en dos sentencias: para una foto coherente (cerrar la cuenta o la mesa), quien llama
    ya tiene el candado de la sesión (T-3.8, bajo `FOR UPDATE`); sin él, el resultado es un
    estimado que puede mezclar dos instantes. Un cargo cuyas partes
    pasan del 100 % es 409 `REPARTO_INCONSISTENTE` con el cargo en `detalles` (lo más simple:
    no hay una cuenta correcta que mostrar, y T-3.8 no cierra la mesa con ese error). La propina
    y el tope del total son de T-3.8."""
    estados_orden = ("confirmada", "enviada", "cerrada") + (
        ("armando",) if incluir_sin_confirmar else ()
    )
    # Desde el ítem, con el reparto por LEFT JOIN: un cargo sin filas también cuenta.
    filas = (
        await sesion.execute(
            select(
                ItemOrden.id,
                ItemOrden.subtotal,
                RepartoCargo.posicion,
                RepartoCargo.parte_pb,
                RepartoCargo.miembro_id,
            )
            .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
            .outerjoin(RepartoCargo, RepartoCargo.item_id == ItemOrden.id)
            .where(
                OrdenPersonal.sesion_id == sesion_id,
                ItemOrden.estado == "vigente",
                OrdenPersonal.estado.in_(estados_orden),
            )
            .order_by(ItemOrden.id, RepartoCargo.posicion, RepartoCargo.id)
        )
    ).all()
    miembros = (
        await sesion.execute(
            select(MiembroSesion.id, MiembroSesion.estado).where(
                MiembroSesion.sesion_id == sesion_id
            )
        )
    ).all()
    consumo: dict[UUID, int] = {m: 0 for m, estado in miembros if estado != "retirado"}
    subtotales: dict[UUID, int] = {}
    partes: dict[UUID, list[tuple[int, int, UUID]]] = defaultdict(list)
    for item_id, subtotal, posicion, parte_pb, miembro_id in filas:
        subtotales[item_id] = a_centavos(subtotal)
        if miembro_id is not None:
            partes[item_id].append((posicion, parte_pb, miembro_id))
    sin_responsable = 0
    huerfanos: list[UUID] = []
    for item_id, subtotal_centavos in subtotales.items():
        filas_cargo = partes.get(item_id, [])
        if sum(pb for _, pb, _ in filas_cargo) > PARTE_COMPLETA_PB:
            raise reparto_inconsistente(item_id)
        importes = repartir(subtotal_centavos, [(p, pb) for p, pb, _ in filas_cargo])
        suelto = subtotal_centavos - sum(importes)
        for (_, _, miembro_id), importe in zip(filas_cargo, importes, strict=True):
            if miembro_id in consumo:
                consumo[miembro_id] += importe
            else:
                suelto += importe
        if suelto:
            sin_responsable += suelto
            huerfanos.append(item_id)
    return Consumo(consumo, sin_responsable, tuple(huerfanos), sum(subtotales.values()))
