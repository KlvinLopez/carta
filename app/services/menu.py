"""Categorías y platillos del operador (US-16, AC-16.1 a AC-16.3). Sin FastAPI (regla dura 2).

- El restaurante llega ya validado contra el operador (`restaurante_del_operador`,
  `categoria_del_operador`, `platillo_del_operador`): aquí nunca sale del cuerpo (regla 5).
- Una categoría de otro restaurante en `categoria_id` es «no existe»: 404 (regla 6). La FK
  compuesta de INV-10 lo respalda en la base. Una categoría propia dada de baja no recibe
  platillos: 422 (revisión de T-1.3, A5).
- Desactivar es `activo/activa = false`, nunca `DELETE` (regla dura 9, AC-16.3);
  `disponible` es otro interruptor (agotado, US-27). Desactivar una categoría no toca sus
  platillos: siguen `activo` y con su categoría; el menú público (T-2.1) no muestra los de
  una categoría inactiva. Marcar `disponible` en un platillo inactivo se acepta (no se ve
  en el menú hasta reactivarlo).
- Reordenar recibe ids en el orden nuevo: los enviados quedan primero (1, 2, …) y los que no
  se enviaron, después, en su orden anterior (activos e inactivos por igual). Un id ajeno o
  inexistente es 404 y uno de otra categoría es 422; en ambos casos no se mueve nada (una
  sola transacción, filas bloqueadas con `FOR NO KEY UPDATE` en orden de id para que dos
  reordenamientos a la vez no se intercalen). Nunca `FOR UPDATE`: chocaría con las llaves foráneas
  de quien las usa en otro orden y se abrazaría con él (T-4.49): confirmar una carta va en el
  orden de la carta, y lo que un comensal armó antes de unirse, en el suyo.
- Toda escritura invalida la caché del menú después del `commit()` (`confirmar`; también la foto, `app.services.assets`),
  salvo la que sólo cambia `no_lo_lleva`: el menú público no lo enseña (AC-47.7).
- **`no_lo_lleva` se guarda tal como llega** (Spec 009): qué se pregunta y cuándo se olvida una respuesta lo decide el
  panel. Un cambio que no la trae no la toca, ni aquí ni al marcar agotado (AC-47.21).
- **`dar_de_alta_categoria` y `dar_de_alta_platillo` son las que usa el panel** (T-4.141): con la clave de un intento,
  repetirlo devuelve lo que ya creó, leído otra vez. Sin ella crean cada vez, como `crear_categoria` y
  `crear_platillo`, que son de la semilla, la carga y las pruebas. Con ella toman la fila del restaurante, que
  serializa a dos peticiones del mismo intento; sin ella no toman ninguna, como siempre.
- `ilustracion_clave` (la imagen de respaldo, 02 §8) sale del nombre de la categoría
  (`app.services.ilustraciones`): se fija al crear el platillo, al cambiarlo de categoría y,
  para todos sus platillos, al renombrar la categoría. Sin categoría, `general`.
- Los `IntegrityError` que queden (nombre de categoría repetido entre las activas, carreras)
  los traduce `app.core.errores` (409/422/404).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core import idempotencia
from app.core.errores import ErrorCarta, mensaje_por_http
from app.db.models import CategoriaMenu, Platillo, Restaurante
from app.services import operadores
from app.services.cache_menu import CacheMenu, cache_menu
from app.services.ilustraciones import clave_para_categoria

MENSAJE_CATEGORIA_INACTIVA = "Esa categoría está dada de baja; reactívala o elige otra."
# Los ámbitos de sus claves: `crear_categoria:<restaurante_id>` y `crear_platillo:<restaurante_id>`.
OPERACION_CATEGORIA = "crear_categoria"
OPERACION_PLATILLO = "crear_platillo"


def _no_encontrado() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


def _invalido(campo: str, mensaje: str, tipo: str) -> ErrorCarta:
    return ErrorCarta(
        "PAYLOAD_INVALIDO",
        mensaje,
        422,
        {"errores": [{"campo": campo, "mensaje": mensaje, "tipo": tipo}]},
    )


async def confirmar(
    sesion: AsyncSession, restaurante_id: UUID, cache: CacheMenu | None = None
) -> None:
    """`commit()` y después invalidar el menú del restaurante.

    El `slug` se lee **antes** del `commit` (revisión de T-1.3, B3): leerlo después abriría
    otra transacción y, si esa lectura fallara, la escritura quedaría confirmada sin
    invalidar. La purga del borde sale en segundo plano (`CacheMenu.invalidar`)."""
    slug = await sesion.scalar(select(Restaurante.slug).where(Restaurante.id == restaurante_id))
    await sesion.commit()
    if slug is not None:
        (cache if cache is not None else cache_menu).invalidar(slug)


# ---------------------------------------------------------------------------
# Crear una sola vez (T-4.141)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Alta[F: (CategoriaMenu, Platillo)]:
    creado: F
    repetida: bool  # el intento ya lo había creado: ahora no se escribió nada


async def _el_mismo[F: (CategoriaMenu, Platillo)](
    sesion: AsyncSession, modelo: type[F], ambito: str, restaurante_id: UUID, clave: str
) -> Alta[F] | None:
    """Lo que ya creó ese intento en ese restaurante, como está ahora; `None` si no creó nada."""
    guardada = await idempotencia.buscar(sesion, ambito, clave)
    if guardada is None:
        return None
    fila = await sesion.scalar(
        select(modelo).where(
            modelo.id == UUID(guardada.respuesta["id"]), modelo.restaurante_id == restaurante_id
        )
    )
    return None if fila is None else Alta(fila, repetida=True)


async def _ya_creado[F: (CategoriaMenu, Platillo)](
    sesion: AsyncSession, modelo: type[F], ambito: str, restaurante_id: UUID, clave: str
) -> Alta[F] | None:
    """Lo busca antes de esperar a nadie y **otra vez con el restaurante tomado**: dos peticiones a la vez no se ven
    antes. Si no está, regresa con la fila tomada, y desde ahí todo rechazo dice la verdad: ese intento no creó nada."""
    if hecho := await _el_mismo(sesion, modelo, ambito, restaurante_id, clave):
        return hecho
    activo = await sesion.scalar(
        select(Restaurante.activo)
        .where(Restaurante.id == restaurante_id)
        .with_for_update(key_share=True)
    )
    if hecho := await _el_mismo(sesion, modelo, ambito, restaurante_id, clave):
        await sesion.commit()  # suelta el restaurante
        return hecho
    if not activo:  # se dio de baja mientras se esperaba su fila (T-4.47)
        await sesion.rollback()
        raise _no_encontrado()
    return None


async def _recordar(sesion: AsyncSession, ambito: str, clave: str, fila_id: UUID) -> None:
    """Sólo el id (T-4.134): al repetir se vuelve a leer."""
    await idempotencia.guardar(sesion, ambito, clave, 201, {"id": str(fila_id)})


# ---------------------------------------------------------------------------
# Búsqueda aislada por operador
# ---------------------------------------------------------------------------


async def categoria_del_usuario(
    sesion: AsyncSession, usuario_id: UUID, categoria_id: UUID
) -> CategoriaMenu | None:
    """La categoría si es de un restaurante visible para el operador; `None` si no."""
    categoria = await sesion.get(CategoriaMenu, categoria_id)
    if categoria is None:
        return None
    if await operadores.restaurante_del_usuario(sesion, usuario_id, categoria.restaurante_id):
        return categoria
    return None


async def _exigir_categoria(sesion: AsyncSession, restaurante_id: UUID, categoria_id: UUID) -> str:
    """El nombre de la categoría; 404 si no es del restaurante, 422 si está dada de baja (A5)."""
    fila = (
        await sesion.execute(
            select(CategoriaMenu.activa, CategoriaMenu.nombre).where(
                CategoriaMenu.id == categoria_id, CategoriaMenu.restaurante_id == restaurante_id
            )
        )
    ).first()
    if fila is None:
        raise _no_encontrado()
    if not fila.activa:
        raise _invalido("body.categoria_id", MENSAJE_CATEGORIA_INACTIVA, "categoria_inactiva")
    return str(fila.nombre)


async def nombre_de_categoria(sesion: AsyncSession, categoria_id: UUID | None) -> str | None:
    """Para la ilustración de un platillo ya guardado (activa o no: su nombre sirve igual)."""
    if categoria_id is None:
        return None
    return await sesion.scalar(select(CategoriaMenu.nombre).where(CategoriaMenu.id == categoria_id))


# ---------------------------------------------------------------------------
# Categorías
# ---------------------------------------------------------------------------


async def listar_categorias(
    sesion: AsyncSession,
    restaurante_id: UUID,
    activa: bool | None = None,
    skip: int = 0,
    limit: int = 50,
) -> list[CategoriaMenu]:
    consulta = select(CategoriaMenu).where(CategoriaMenu.restaurante_id == restaurante_id)
    if activa is not None:
        consulta = consulta.where(CategoriaMenu.activa.is_(activa))
    consulta = consulta.order_by(CategoriaMenu.orden, CategoriaMenu.nombre, CategoriaMenu.id)
    return list(await sesion.scalars(consulta.offset(skip).limit(limit)))


async def crear_categoria(
    sesion: AsyncSession, restaurante_id: UUID, nombre: str, cache: CacheMenu | None = None
) -> CategoriaMenu:
    """`dar_de_alta_categoria` sin la clave de un intento: la semilla, la carga y las pruebas."""
    return (await dar_de_alta_categoria(sesion, restaurante_id, nombre, cache, clave=None)).creado


async def dar_de_alta_categoria(
    sesion: AsyncSession,
    restaurante_id: UUID,
    nombre: str,
    cache: CacheMenu | None = None,
    *,
    clave: str | None,
) -> Alta[CategoriaMenu]:
    """Al final de la lista (`orden = max + 1`). Con la `clave` de un intento que ya la creó, ésa: sin ella, el
    nombre repetido daba un 409 que se leía como «no se hizo» cuando sí había quedado.

    `max + 1` sin candado: dos altas a la vez pueden repetir `orden` (B5, aceptado). No hay
    UNIQUE sobre `orden`, el listado desempata por nombre e id y reordenar renumera 1..n."""
    ambito = idempotencia.ambito(OPERACION_CATEGORIA, restaurante_id)
    if clave and (hecha := await _ya_creado(sesion, CategoriaMenu, ambito, restaurante_id, clave)):
        return hecha
    ultimo = await sesion.scalar(
        select(func.coalesce(func.max(CategoriaMenu.orden), 0)).where(
            CategoriaMenu.restaurante_id == restaurante_id
        )
    )
    categoria = CategoriaMenu(restaurante_id=restaurante_id, nombre=nombre, orden=(ultimo or 0) + 1)
    sesion.add(categoria)
    if clave:
        await sesion.flush()  # el id
        await _recordar(sesion, ambito, clave, categoria.id)
    await confirmar(sesion, restaurante_id, cache)
    await sesion.refresh(categoria)
    return Alta(categoria, repetida=False)


async def cambiar_categoria(
    sesion: AsyncSession,
    categoria: CategoriaMenu,
    cambios: dict[str, Any],
    cache: CacheMenu | None = None,
) -> CategoriaMenu:
    if "nombre" in cambios and cambios["nombre"] != categoria.nombre:
        # Primero se toman por id, en el orden de `reordenar_platillos`: un `UPDATE` los toma como
        # los encuentra, y con los dos a la vez cada quien tenía el que el otro quería (T-4.44).
        ids = list(
            await sesion.scalars(
                select(Platillo.id)
                .where(Platillo.categoria_id == categoria.id)
                .order_by(Platillo.id)
                .with_for_update(key_share=True)
            )
        )
        # Antes de `setattr` (autoflush, regla 18 de /pruebas); sólo la clave, sin tocar
        # `actualizado_en` de cada platillo. Sólo los que ya están tomados: uno que se mudó aquí en
        # este instante se pediría fuera de orden.
        if ids:
            await sesion.execute(
                update(Platillo)
                .where(Platillo.id.in_(ids))
                .values(ilustracion_clave=clave_para_categoria(cambios["nombre"]))
                .execution_options(synchronize_session=False)
            )
    for campo, valor in cambios.items():
        setattr(categoria, campo, valor)
    await confirmar(sesion, categoria.restaurante_id, cache)
    await sesion.refresh(categoria)
    return categoria


async def desactivar_categoria(
    sesion: AsyncSession, categoria: CategoriaMenu, cache: CacheMenu | None = None
) -> None:
    """Baja lógica (regla dura 9); sus platillos no cambian (ver el docstring del módulo)."""
    await cambiar_categoria(sesion, categoria, {"activa": False}, cache)


def _ordenar(enviados: Sequence[UUID], filas: Sequence[Any]) -> list[Any]:
    """Los enviados primero, en su orden; los demás después, en el orden que tenían."""
    por_id = {fila.id: fila for fila in filas}
    apartados = set(enviados)
    resto = sorted((f for f in filas if f.id not in apartados), key=lambda f: (f.orden, f.id))
    nuevo = [por_id[i] for i in enviados] + resto
    for posicion, fila in enumerate(nuevo, start=1):
        if fila.orden != posicion:
            fila.orden = posicion
    return nuevo


async def reordenar_categorias(
    sesion: AsyncSession, restaurante_id: UUID, ids: Sequence[UUID], cache: CacheMenu | None = None
) -> list[CategoriaMenu]:
    filas = list(
        await sesion.scalars(
            select(CategoriaMenu)
            .where(CategoriaMenu.restaurante_id == restaurante_id)
            .order_by(CategoriaMenu.id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
    )
    if not set(ids) <= {f.id for f in filas}:
        await sesion.rollback()
        raise _no_encontrado()
    nuevo = _ordenar(ids, filas)
    await confirmar(sesion, restaurante_id, cache)
    return nuevo


# ---------------------------------------------------------------------------
# Platillos
# ---------------------------------------------------------------------------


async def listar_platillos(
    sesion: AsyncSession,
    restaurante_id: UUID,
    activo: bool | None = True,
    categoria_id: UUID | None = None,
    skip: int = 0,
    limit: int = 50,
) -> list[Platillo]:
    """Por categoría (en su orden; sin categoría al final) y luego por `orden`."""
    consulta = (
        select(Platillo)
        .outerjoin(CategoriaMenu, CategoriaMenu.id == Platillo.categoria_id)
        .where(Platillo.restaurante_id == restaurante_id)
    )
    if activo is not None:
        consulta = consulta.where(Platillo.activo.is_(activo))
    if categoria_id is not None:
        consulta = consulta.where(Platillo.categoria_id == categoria_id)
    consulta = consulta.order_by(
        CategoriaMenu.orden.asc().nulls_last(),
        Platillo.categoria_id,
        Platillo.orden,
        Platillo.nombre,
        Platillo.id,
    )
    return list(await sesion.scalars(consulta.offset(skip).limit(limit)))


def _disponibilidad(platillo: Platillo, disponible: bool) -> None:
    if platillo.disponible is disponible:
        return
    platillo.disponible = disponible
    # Lo marca el operador, no el personal: `no_disponible_por` queda vacío (US-27).
    platillo.no_disponible_desde = None if disponible else datetime.now(UTC)
    platillo.no_disponible_por = None


async def _siguiente_orden(
    sesion: AsyncSession, restaurante_id: UUID, categoria_id: UUID | None
) -> int:
    """`max + 1` dentro de la categoría. Sin candado: dos altas a la vez pueden repetir
    `orden` (B5, aceptado: el listado desempata y reordenar renumera)."""
    filtro = (
        Platillo.categoria_id.is_(None)
        if categoria_id is None
        else Platillo.categoria_id == categoria_id
    )
    ultimo = await sesion.scalar(
        select(func.coalesce(func.max(Platillo.orden), 0)).where(
            Platillo.restaurante_id == restaurante_id, filtro
        )
    )
    return int(ultimo or 0) + 1


async def crear_platillo(
    sesion: AsyncSession,
    restaurante_id: UUID,
    datos: dict[str, Any],
    cache: CacheMenu | None = None,
) -> Platillo:
    """`dar_de_alta_platillo` sin la clave de un intento: la semilla, la carga y las pruebas. Llamarla dos veces
    crea dos."""
    return (await dar_de_alta_platillo(sesion, restaurante_id, datos, cache, clave=None)).creado


async def dar_de_alta_platillo(
    sesion: AsyncSession,
    restaurante_id: UUID,
    datos: dict[str, Any],
    cache: CacheMenu | None = None,
    *,
    clave: str | None,
) -> Alta[Platillo]:
    """Al final de su categoría. Con la `clave` de un intento que ya lo creó, ése, aunque `datos` sean otros: el
    nombre no es único y sin ella serían dos."""
    ambito = idempotencia.ambito(OPERACION_PLATILLO, restaurante_id)
    if clave and (hecho := await _ya_creado(sesion, Platillo, ambito, restaurante_id, clave)):
        return hecho
    categoria_id: UUID | None = datos.get("categoria_id")
    nombre_categoria = None
    if categoria_id is not None:
        nombre_categoria = await _exigir_categoria(sesion, restaurante_id, categoria_id)
    disponible = datos.pop("disponible", True)
    platillo = Platillo(
        **datos,
        restaurante_id=restaurante_id,
        ilustracion_clave=clave_para_categoria(nombre_categoria),
        orden=await _siguiente_orden(sesion, restaurante_id, categoria_id),
    )
    if not disponible:
        _disponibilidad(platillo, False)
    sesion.add(platillo)
    if clave:
        await sesion.flush()  # el id
        await _recordar(sesion, ambito, clave, platillo.id)
    await confirmar(sesion, restaurante_id, cache)
    await sesion.refresh(platillo)
    return Alta(platillo, repetida=False)


async def cambiar_platillo(
    sesion: AsyncSession,
    platillo: Platillo,
    cambios: dict[str, Any],
    cache: CacheMenu | None = None,
) -> Platillo:
    solo_respuestas = cambios.keys() == {"no_lo_lleva"}
    if "categoria_id" in cambios and cambios["categoria_id"] != platillo.categoria_id:
        nueva = cambios["categoria_id"]
        nombre_categoria = None
        if nueva is not None:
            nombre_categoria = await _exigir_categoria(sesion, platillo.restaurante_id, nueva)
        # Antes de asignar: el autoflush de la consulta contaría al propio platillo.
        orden = await _siguiente_orden(sesion, platillo.restaurante_id, nueva)
        platillo.categoria_id = nueva
        platillo.orden = orden
        platillo.ilustracion_clave = clave_para_categoria(nombre_categoria)
    cambios.pop("categoria_id", None)
    if "disponible" in cambios:
        _disponibilidad(platillo, cambios.pop("disponible"))
    for campo, valor in cambios.items():
        setattr(platillo, campo, valor)
    if solo_respuestas:
        # Conserva la hora: sale en el menú público y diría que se contestó algo (AC-47.7).
        flag_modified(platillo, "actualizado_en")
        await sesion.commit()
    else:
        await confirmar(sesion, platillo.restaurante_id, cache)
    await sesion.refresh(platillo)
    return platillo


async def desactivar_platillo(
    sesion: AsyncSession, platillo: Platillo, cache: CacheMenu | None = None
) -> None:
    """Baja lógica (regla dura 9, AC-16.3): las órdenes que lo citan siguen intactas."""
    await cambiar_platillo(sesion, platillo, {"activo": False}, cache)


async def reordenar_platillos(
    sesion: AsyncSession, restaurante_id: UUID, ids: Sequence[UUID], cache: CacheMenu | None = None
) -> list[Platillo]:
    """Reordena dentro de **una** categoría (la de los ids enviados; `null` cuenta como una)."""
    enviados = list(
        await sesion.scalars(
            select(Platillo).where(Platillo.restaurante_id == restaurante_id, Platillo.id.in_(ids))
        )
    )
    if len(enviados) != len(ids):
        raise _no_encontrado()
    categorias = {p.categoria_id for p in enviados}
    if len(categorias) != 1:
        raise _invalido(
            "body.ids",
            "Sólo se reordenan platillos de una misma categoría.",
            "categorias_distintas",
        )
    (categoria_id,) = categorias
    filtro = (
        Platillo.categoria_id.is_(None)
        if categoria_id is None
        else Platillo.categoria_id == categoria_id
    )
    filas = list(
        await sesion.scalars(
            select(Platillo)
            .where(Platillo.restaurante_id == restaurante_id, filtro)
            .order_by(Platillo.id)
            .with_for_update(key_share=True)
            # La lectura de arriba dejó las filas en el mapa de identidad: sin esto, la
            # versión bloqueada (quizá movida por otro) no pisaría la vieja.
            .execution_options(populate_existing=True)
        )
    )
    # Entre la primera lectura y el candado otro pudo mover un platillo de categoría.
    if not set(ids) <= {f.id for f in filas}:
        await sesion.rollback()
        raise ErrorCarta("CONFLICTO", mensaje_por_http(409), 409)
    _ordenar(ids, filas)
    await confirmar(sesion, restaurante_id, cache)
    # Una sola lectura recarga `actualizado_en` (expirado por el `commit`) de todas las filas.
    return list(
        await sesion.scalars(
            select(Platillo)
            .where(Platillo.restaurante_id == restaurante_id, filtro)
            .order_by(Platillo.orden, Platillo.id)
        )
    )
