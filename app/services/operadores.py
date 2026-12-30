"""Operadores y sus restaurantes (US-15). Sin FastAPI: lo usan las dependencias de `/admin`.

- `usuario_de_identidad` resuelve la cuenta del operador a partir del `uid` de Firebase y la
  crea en el primer acceso (`INSERT ... ON CONFLICT DO NOTHING`: dos primeras peticiones a
  la vez no chocan).
- Un operador ve sólo los restaurantes donde tiene una fila **activa** en
  `operador_restaurante` y el restaurante está activo (AC-15.2); cualquier otro es «no
  existe» para él (AC-15.3), y quien llama responde 404.
- `crear_restaurante` crea el restaurante, al operador como `propietario` y, si aceptó los
  términos, su aceptación (T-4.116) en una sola transacción, con un `slug` único: el pedido (409 si ya existe) o uno derivado del nombre
  (`la-querencia`, `la-querencia-2`, ...). Una cuenta crea a lo sumo
  `MAX_RESTAURANTES_POR_CUENTA` (T-4.1, [supuesto] en `Settings`), contados con la fila del
  `usuario` bloqueada: dos altas a la vez no se cuelan. Cuentan todos los que creó (filas
  `propietario`, también las de un restaurante dado de baja): darlos de baja no abre cupo.
- `dar_de_alta` es la que usa el panel (T-4.134): con la clave de un intento, repetirlo devuelve el
  restaurante que ya creó, leído otra vez, y no crea ni acepta nada.
"""

from __future__ import annotations

import re
import secrets
import unicodedata
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import Select, String, cast, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotencia
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db.models import (
    AceptacionTerminos,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.schemas.restaurante import SLUGS_RESERVADOS
from app.services import fotos_sin_uso, sin_movimiento
from app.services.orden import es_interbloqueo
from app.services.permisos import ROLES_DUENO

if TYPE_CHECKING:
    from app.services.aceptaciones import Terminos

# Renovar `ultimo_login` en cada petición sería una escritura por petición.
INTERVALO_ULTIMO_LOGIN = timedelta(hours=1)
LARGO_BASE_SLUG = 50  # deja sitio al sufijo dentro de los 60 de `RestauranteCrear`
INTENTOS_SLUG = 5
INTENTOS_LOGO = 3  # [supuesto] hace falta que alguien cambie el mismo logo en cada uno
MENSAJE_SLUG_OCUPADO = "Esa dirección ya la usa otro restaurante; elige otra."
MENSAJE_OTRO_CAMBIO = "Alguien más está guardando un cambio. Inténtalo de nuevo en un momento."
MENSAJE_TOPE_RESTAURANTES = "Ya tienes el máximo de restaurantes que permite una cuenta."
MENSAJE_YA_NO_ESTA = (
    "Este restaurante ya se había creado y ahora no puedes verlo. No creamos otro. Si lo diste de "
    "baja, en tu panel puedes volver a abrirlo."
)
OPERACION_CREAR = "crear_restaurante"  # el ámbito de sus claves: `crear_restaurante:<usuario_id>`


def slug_desde(nombre: str) -> str:
    """`"Café La Querencia!"` → `"cafe-la-querencia"`; `"restaurante"` si no queda nada."""
    sin_acentos = unicodedata.normalize("NFKD", nombre).encode("ascii", "ignore").decode()
    base = re.sub(r"[^a-z0-9]+", "-", sin_acentos.lower()).strip("-")
    base = base[:LARGO_BASE_SLUG].strip("-")
    return base if len(base) >= 2 else "restaurante"


# ---------------------------------------------------------------------------
# Usuario
# ---------------------------------------------------------------------------


def _sin_cuenta() -> ErrorCarta:
    return ErrorCarta("SIN_CREDENCIAL", "Necesitas iniciar sesión para hacer esto.", 401)


async def usuario_de_identidad(
    sesion: AsyncSession, uid: str, proveedor: str, nombre: str | None = None
) -> Usuario:
    """El `usuario` del `uid` de Firebase; lo crea en el primer acceso."""
    usuario = await sesion.scalar(select(Usuario).where(Usuario.firebase_uid == uid))
    if usuario is None:
        await sesion.execute(
            insert(Usuario)
            .values(firebase_uid=uid, provider=proveedor, nombre_display=nombre)
            .on_conflict_do_nothing(index_elements=[Usuario.firebase_uid])
        )
        await sesion.commit()
        usuario = await sesion.scalar(select(Usuario).where(Usuario.firebase_uid == uid))
        if usuario is None:  # pragma: no cover - sólo si alguien lo borra entre medias
            raise _sin_cuenta()
        return usuario
    if usuario.ultimo_login < datetime.now(UTC) - INTERVALO_ULTIMO_LOGIN:
        usuario.ultimo_login = datetime.now(UTC)
        await sesion.commit()
    return usuario


# ---------------------------------------------------------------------------
# Restaurantes del operador
# ---------------------------------------------------------------------------


def _visibles_para(usuario_id: UUID) -> Any:
    return (
        select(Restaurante)
        .join(OperadorRestaurante, OperadorRestaurante.restaurante_id == Restaurante.id)
        .where(
            OperadorRestaurante.usuario_id == usuario_id,
            OperadorRestaurante.activo.is_(True),
            Restaurante.activo.is_(True),
        )
    )


async def restaurantes_del_usuario(sesion: AsyncSession, usuario_id: UUID) -> list[Restaurante]:
    resultado = await sesion.scalars(
        _visibles_para(usuario_id).order_by(Restaurante.creado_en, Restaurante.id)
    )
    return list(resultado)


async def restaurante_del_usuario(
    sesion: AsyncSession, usuario_id: UUID, restaurante_id: UUID
) -> Restaurante | None:
    """El restaurante si el operador lo tiene asignado; `None` si no existe o es ajeno."""
    resultado: Restaurante | None = await sesion.scalar(
        _visibles_para(usuario_id).where(Restaurante.id == restaurante_id)
    )
    return resultado


async def restaurante_del_dueno(
    sesion: AsyncSession, usuario_id: UUID, restaurante_id: UUID
) -> Restaurante | None:
    """El restaurante si el operador es su dueño activo (`permisos.ROLES_DUENO`, T-3.7); `None`
    si no existe, es ajeno o el rol no cuenta como dueño (la ruta da el mismo 404)."""
    resultado: Restaurante | None = await sesion.scalar(
        _visibles_para(usuario_id).where(
            Restaurante.id == restaurante_id, OperadorRestaurante.rol.in_(ROLES_DUENO)
        )
    )
    return resultado


async def platillo_del_usuario(
    sesion: AsyncSession, usuario_id: UUID, platillo_id: UUID
) -> Platillo | None:
    """El platillo si es de un restaurante del operador; `None` si no existe o es ajeno."""
    visibles = _visibles_para(usuario_id).with_only_columns(Restaurante.id)
    resultado: Platillo | None = await sesion.scalar(
        select(Platillo).where(
            Platillo.id == platillo_id, Platillo.restaurante_id.in_(visibles.scalar_subquery())
        )
    )
    return resultado


async def _slug_libre(sesion: AsyncSession, base: str) -> str:
    ocupados = set(SLUGS_RESERVADOS) | set(
        await sesion.scalars(
            select(Restaurante.slug).where(
                or_(Restaurante.slug == base, Restaurante.slug.like(f"{base}-%"))
            )
        )
    )
    if base not in ocupados:
        return base
    n = 2
    while f"{base}-{n}" in ocupados:
        n += 1
    return f"{base}-{n}"


def _es_slug_repetido(error: IntegrityError) -> bool:
    return getattr(error.orig, "sqlstate", None) == "23505" and "slug" in str(error.orig)


def restaurantes_de_la_misma_cuenta(restaurante_id: UUID) -> Select[UUID]:
    """Los restaurantes que creó la cuenta que creó éste (filas `propietario`): la cuenta a la
    que se le cobra la cuota de importaciones (revisión E1 de T-4.1) y la que cuenta el tope de
    restaurantes. Una subconsulta para usar con `in_`."""
    creadores = select(OperadorRestaurante.usuario_id).where(
        OperadorRestaurante.restaurante_id == restaurante_id,
        OperadorRestaurante.rol == RolOperador.propietario,
    )
    return select(OperadorRestaurante.restaurante_id).where(
        OperadorRestaurante.usuario_id.in_(creadores),
        OperadorRestaurante.rol == RolOperador.propietario,
    )


def cuenta_del_restaurante(restaurante_id: UUID) -> Select[str | None]:
    """La cuenta que creó el restaurante (el `usuario` `propietario`; con varios, el menor id,
    como texto): la clave del candado de su cuota de importaciones (revisión F2 de T-4.1)."""
    return select(func.min(cast(OperadorRestaurante.usuario_id, String))).where(
        OperadorRestaurante.restaurante_id == restaurante_id,
        OperadorRestaurante.rol == RolOperador.propietario,
    )


async def _tomar_la_cuenta(sesion: AsyncSession, usuario: Usuario) -> None:
    """Bloquea la fila del `usuario` (`FOR UPDATE`, hasta el `commit` del alta).

    401 si mientras se esperaba le quitaron los datos (`derechos.quitar`): la fila sigue, con otro
    `firebase_uid`, y el restaurante nuevo quedaría con una dueña que nadie es."""
    uid = await sesion.scalar(
        select(Usuario.firebase_uid).where(Usuario.id == usuario.id).with_for_update()
    )
    if uid != usuario.firebase_uid:
        await sesion.rollback()
        raise _sin_cuenta()


async def _exigir_cupo_de_restaurantes(sesion: AsyncSession, usuario_id: UUID) -> None:
    """Con la cuenta ya tomada, 409 `TOPE_DE_RESTAURANTES` si ya es `propietario` de
    `MAX_RESTAURANTES_POR_CUENTA`."""
    creados = await sesion.scalar(
        select(func.count())
        .select_from(OperadorRestaurante)
        .where(
            OperadorRestaurante.usuario_id == usuario_id,
            OperadorRestaurante.rol == RolOperador.propietario,
        )
    )
    maximo = settings.MAX_RESTAURANTES_POR_CUENTA
    if int(creados or 0) >= maximo:
        await sesion.rollback()
        raise ErrorCarta("TOPE_DE_RESTAURANTES", MENSAJE_TOPE_RESTAURANTES, 409, {"maximo": maximo})


@dataclass(frozen=True)
class Alta:
    restaurante: Restaurante
    repetida: bool  # el intento ya lo había creado: ahora no se escribió nada


async def _la_misma_alta(sesion: AsyncSession, usuario_id: UUID, clave: str) -> Alta | None:
    """El restaurante que ya creó ese intento de esa cuenta, como está ahora; `None` si no creó ninguno.
    409 `RESTAURANTE_YA_NO_ESTA` si lo creó y ya no puede verlo (dado de baja, suspendido, o dejó de ser
    suyo): crear otro sin decirlo sería justo el doble que la clave evita."""
    ambito = idempotencia.ambito(OPERACION_CREAR, usuario_id)
    guardada = await idempotencia.buscar(sesion, ambito, clave)
    if guardada is None:
        return None
    creado = UUID(guardada.respuesta["restaurante_id"])
    restaurante = await restaurante_del_usuario(sesion, usuario_id, creado)
    if restaurante is None:
        await sesion.rollback()
        raise ErrorCarta("RESTAURANTE_YA_NO_ESTA", MENSAJE_YA_NO_ESTA, 409)
    return Alta(restaurante, repetida=True)


async def dar_de_alta(
    sesion: AsyncSession,
    usuario: Usuario,
    datos: dict[str, Any],
    *,
    acepta: Callable[[], Terminos | None],
    clave: str | None,
) -> Alta:
    """Restaurante + su operador `propietario`, con `slug` único. 409 si el pedido existe;
    409 `TOPE_DE_RESTAURANTES` si la cuenta ya creó `MAX_RESTAURANTES_POR_CUENTA`; 401 si ya no es la
    cuenta de quien lo pide. `acepta` da los términos que se aceptan con el alta, `None` si ninguno:
    quedan las tres filas o ninguna (AC-49.17).

    Con la `clave` de un intento (T-4.134), repetirlo devuelve el que ya creó. Se busca antes de esperar a
    nadie y **otra vez con la cuenta tomada**: dos peticiones a la vez no se ven antes. Todo rechazo va
    después de esa búsqueda, también el de los términos (por eso `acepta` se llama aquí): quien recibe un
    409 sabe que su intento no ha creado nada."""
    if clave and (hecha := await _la_misma_alta(sesion, usuario.id, clave)):
        return hecha
    await _tomar_la_cuenta(sesion, usuario)
    if clave and (hecha := await _la_misma_alta(sesion, usuario.id, clave)):
        await sesion.commit()  # suelta la cuenta
        return hecha
    try:
        terminos = acepta()
    except ErrorCarta:
        await sesion.rollback()
        raise
    await _exigir_cupo_de_restaurantes(sesion, usuario.id)
    pedido: str | None = datos.pop("slug", None)
    for intento in range(INTENTOS_SLUG):
        if pedido is not None:
            slug = pedido
        elif intento < INTENTOS_SLUG - 1:
            slug = await _slug_libre(sesion, slug_desde(datos["nombre"]))
        else:  # carreras repetidas con el mismo nombre: un sufijo al azar
            slug = f"{slug_desde(datos['nombre'])}-{secrets.token_hex(3)}"
        restaurante = Restaurante(**datos, slug=slug)
        try:
            async with sesion.begin_nested():
                sesion.add(restaurante)
                await sesion.flush()
                sesion.add(
                    OperadorRestaurante(
                        usuario_id=usuario.id,
                        restaurante_id=restaurante.id,
                        rol=RolOperador.propietario,
                    )
                )
                if terminos is not None:
                    sesion.add(
                        AceptacionTerminos(
                            restaurante_id=restaurante.id,
                            usuario_id=usuario.id,
                            version=terminos.version,
                            huella=terminos.huella,
                        )
                    )
                await sesion.flush()
        except IntegrityError as error:
            if not _es_slug_repetido(error):
                raise
            if pedido is not None:
                raise ErrorCarta("CONFLICTO", MENSAJE_SLUG_OCUPADO, 409) from None
            continue
        if clave:
            await idempotencia.guardar(
                sesion,
                idempotencia.ambito(OPERACION_CREAR, usuario.id),
                clave,
                201,
                {"restaurante_id": str(restaurante.id)},
            )
        await sesion.commit()
        await sesion.refresh(restaurante)
        return Alta(restaurante, repetida=False)
    raise ErrorCarta("CONFLICTO", MENSAJE_SLUG_OCUPADO, 409)  # pragma: no cover


async def crear_restaurante(
    sesion: AsyncSession,
    usuario: Usuario,
    datos: dict[str, Any],
    *,
    acepta: Terminos | None = None,
) -> Restaurante:
    """`dar_de_alta` sin la clave de un intento: la semilla, la carga y las pruebas. Llamarla dos veces crea
    dos."""
    alta = await dar_de_alta(sesion, usuario, datos, acepta=lambda: acepta, clave=None)
    return alta.restaurante


def _logo_que_deja(restaurante: Restaurante, cambios: dict[str, Any]) -> str | None:
    if "logo_url" in cambios and cambios["logo_url"] != restaurante.logo_url:
        return restaurante.logo_url
    return None


async def _tomar_por_id(sesion: AsyncSession, ids: Iterable[UUID]) -> None:
    """Las filas de esos restaurantes, de menor a mayor. Sólo toma: lo que decide se lee después."""
    await sesion.execute(
        select(Restaurante.id)
        .where(Restaurante.id.in_(sorted(ids)))
        .order_by(Restaurante.id)
        .with_for_update(key_share=True)
    )


async def _tomar_con_el_dueno_del_logo(
    sesion: AsyncSession, restaurante: Restaurante, cambios: dict[str, Any]
) -> None:
    """Su fila y la del restaurante de la foto que deja de logo, que puede ser otro (T-4.79).

    De quién es la foto se lee antes de tomar nada, y se vuelve a mirar con las filas tomadas: alguien
    pudo cambiar el logo mientras se esperaba. Si ya es de otro, se sueltan y se empieza de nuevo,
    porque tomar una más podría ir contra el orden. El punto de guardado es para poder soltarlas sin
    deshacer la transacción de quien llama. Aquí no se ha escrito nada: repetirlo no repite ningún
    efecto."""
    for _ in range(INTENTOS_LOGO):
        dueno = fotos_sin_uso.dueno_del_logo(_logo_que_deja(restaurante, cambios))
        tomadas = {restaurante.id, dueno or restaurante.id}
        punto = await sesion.begin_nested()
        await _tomar_por_id(sesion, tomadas)
        await sesion.refresh(restaurante)
        dueno = fotos_sin_uso.dueno_del_logo(_logo_que_deja(restaurante, cambios))
        if dueno is None or dueno in tomadas:
            await punto.commit()  # las filas siguen tomadas hasta el `commit` de todo
            return
        await punto.rollback()
    raise ErrorCarta("CONFLICTO", MENSAJE_OTRO_CAMBIO, 409)


async def actualizar_restaurante(
    sesion: AsyncSession, restaurante: Restaurante, cambios: dict[str, Any]
) -> Restaurante:
    """Cambia los campos de `cambios` y confirma: todo o nada. El archivo que deja el logo queda
    pendiente de borrarse (T-4.44): se lee con la fila tomada, para que de dos cambios a la vez el
    segundo anote el que dejó el primero. `mesas_sin_movimiento` va a `ajuste_restaurante`
    (T-4.55).

    Los candados van siempre en este orden: `restaurante`, `ajuste_restaurante` y
    `foto_por_borrar`. La fila del restaurante se toma también cuando sólo cambian los tiempos:
    otro `PATCH` puede traer además el logo o el nombre.

    **Con logo y dirección, dos filas de `restaurante`** (T-4.79). Cambiar la dirección cierra la fila
    propia hasta para las llaves foráneas, y anotar la foto que deja necesita la de su dueño: dos
    restaurantes que tenían el logo del otro se esperaban entre sí, y uno recibía un 500. Se toman
    las dos antes de escribir nada, por id. Sin las dos cosas a la vez basta la propia: nadie espera
    una fila que sólo está tomada `FOR NO KEY UPDATE` para una llave foránea."""
    cambios = dict(cambios)
    tiempos = cambios.pop(sin_movimiento.CAMPO, None)
    if "logo_url" in cambios and "slug" in cambios:
        await _tomar_con_el_dueno_del_logo(sesion, restaurante, cambios)
    elif "logo_url" in cambios or tiempos is not None:
        await sesion.refresh(restaurante, with_for_update={"key_share": True})
    if tiempos is not None:
        try:
            await sin_movimiento.aplicar(sesion, restaurante.id, tiempos)
        except ErrorCarta:
            await sesion.rollback()
            raise
    logo_anterior = _logo_que_deja(restaurante, cambios)
    for campo, valor in cambios.items():
        setattr(restaurante, campo, valor)
    try:
        await fotos_sin_uso.dejar_logo(sesion, logo_anterior)
        await sesion.commit()
    except IntegrityError as error:
        await sesion.rollback()
        if _es_slug_repetido(error):
            raise ErrorCarta("CONFLICTO", MENSAJE_SLUG_OCUPADO, 409) from None
        raise
    except DBAPIError as error:
        # Dos que piden a la vez la dirección que el otro tiene: cada uno ya marcó su fila y espera en
        # el índice único la que el otro está soltando. No hay orden de candados que lo evite.
        await sesion.rollback()
        if es_interbloqueo(error):
            raise ErrorCarta("CONFLICTO", MENSAJE_OTRO_CAMBIO, 409) from None
        raise
    await sesion.refresh(restaurante)
    return restaurante
