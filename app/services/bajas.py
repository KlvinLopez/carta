"""Dar de baja un restaurante y volver a abrirlo (T-4.47, US-44, ADR-024 §1 a §8). Sin FastAPI.

**Apagar no es borrar.** La baja pone `restaurante.activo = false` y deja una fila en
`baja_restaurante` (03 §2.9). Lo único más que cambia son las importaciones de carta a medias, que
quedan fallidas. Con `activo = false` se apagan solos el menú, los QR, el personal, el panel y las
alertas, porque todos miran esa columna. Volver a abrir la prende y marca la fila como deshecha.

**Sólo el propietario** (`permisos.ROLES_DUENO`). A cualquier otro, el 404 de un restaurante que no
existe. Un restaurante apagado **sin** baja viva lo apagó Carta: ni la baja repetida ni «Volver a
abrir» lo tocan, y para su dueño también es 404. Por eso quien lo suspende a mano cierra además la
baja viva (`deploy/README.md`).

**Las mesas abiertas detienen la baja, y el orden importa:** primero el candado del restaurante y
después contar. Abrir una mesa inserta en `sesion_grupal`, y esa llave foránea toma el restaurante
`FOR KEY SHARE`: choca con `FOR UPDATE` y con nada menor. Así, quien se está sentando y la baja
siempre se esperan, y la que llega segunda ve lo que hizo la primera. Contando antes del candado, o con
`FOR NO KEY UPDATE`, alguien queda sentado en un restaurante apagado. Es el único `FOR UPDATE` completo
sobre `restaurante` (`tests/unit/test_candado_del_restaurante.py`), y no puede abrazarse con nadie:
mientras lo tiene, la baja sólo pide filas de `importacion_menu`, que todos los que también toman el
restaurante piden después de él, y nunca una mesa, una sesión, una llave ni una persona.

Las horas las pone la base. La baja no guarda quién la pidió ni ninguna dirección: el correo de la
cuenta pasa por la ruta hacia `app.services.aviso_de_baja` y ahí se olvida.
"""

from __future__ import annotations

import logging
import unicodedata
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import Row, Select, exists, func, insert, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta, mensaje_por_http, sqlstate_de
from app.db.models import (
    BajaRestaurante,
    Comanda,
    EstadoImportacion,
    ImportacionMenu,
    Mesa,
    OperadorRestaurante,
    Restaurante,
    SesionGrupal,
)
from app.schemas.comun import es_invisible
from app.services import avisos, correo_comprobado
from app.services import sesion as servicio_sesion
from app.services.cache_menu import cache_menu
from app.services.permisos import ROLES_DUENO

log = logging.getLogger("carta.bajas")

ENTRADA_RECIENTE = timedelta(minutes=5)
"""AC-44.3 [supuesto]: hace cuánto, como mucho, entró con su cuenta quien da la baja."""
ESPERA_TRAS_REABRIR = timedelta(hours=24)
"""AC-44.11 [supuesto]: desde que se volvió a abrir hasta que se puede dar otra baja."""
PLAZO_CANDADO_MS = 3000
"""Lo que se espera al restaurante, como las escrituras del comensal (T-4.4)."""
MESAS_EN_EL_MENSAJE = 10

MENSAJE_ENTRA_OTRA_VEZ = (
    "Por seguridad, entra otra vez con tu cuenta para dar de baja tu restaurante."
)
MENSAJE_NOMBRE = "El nombre que escribiste no es el de este restaurante. No cambió nada."
MENSAJE_REABIERTO = (
    "Este restaurante se volvió a abrir hace menos de 24 horas. Podrás darlo de baja cuando pasen."
)
MENSAJE_OCUPADO = "Hay otra operación en curso en tu restaurante; inténtalo en un momento."
MENSAJE_IMPORTACION = (
    "La lectura de esta carta se detuvo al dar de baja el restaurante. Inténtala otra vez; si ya no se "
    "puede, sube el archivo de nuevo o captura el menú a mano."
)

# Un teléfono cambia solo el apóstrofo y las comillas rectas por las curvas.
_COMILLAS = str.maketrans({"’": "'", "‘": "'", "ʼ": "'", "´": "'", "`": "'", "“": '"', "”": '"'})


@dataclass(frozen=True)
class Baja:
    """Una baja y cómo está hoy su restaurante."""

    id: UUID
    restaurante_id: UUID
    pedida_en: datetime
    deshecha_en: datetime | None
    nombre: str
    slug: str
    activo: bool

    @property
    def apagado(self) -> bool:
        """Lo apagó esta baja y nadie lo ha vuelto a abrir."""
        return self.deshecha_en is None and not self.activo


@dataclass(frozen=True)
class DatosDelAviso:
    """Lo que necesita el correo de una baja recién dada. `correo` no sale en el `repr`."""

    restaurante_id: UUID
    nombre: str
    pedida_en: datetime
    con_comandas: bool
    correo: str | None = field(repr=False)


def no_encontrada() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


# ---------------------------------------------------------------------------
# Quién es el dueño, también con el restaurante apagado
# ---------------------------------------------------------------------------


def _del_propietario[*C](consulta: Select[*C], usuario_id: UUID) -> Select[*C]:
    """La consulta (que ya trae `restaurante`) sólo con los restaurantes de los que `usuario_id` es
    propietario, abiertos o no. Lo demás del panel usa `operadores._visibles_para`, que pide además
    que estén abiertos."""
    return consulta.join(
        OperadorRestaurante, OperadorRestaurante.restaurante_id == Restaurante.id
    ).where(
        OperadorRestaurante.usuario_id == usuario_id,
        OperadorRestaurante.activo.is_(True),
        OperadorRestaurante.rol.in_(ROLES_DUENO),
    )


async def _restaurante(
    sesion: AsyncSession, usuario_id: UUID, restaurante_id: UUID
) -> Row[Any] | None:
    return (
        await sesion.execute(
            _del_propietario(
                select(
                    *(Restaurante.nombre, Restaurante.slug, Restaurante.activo),
                    *correo_comprobado.columnas_del_correo(),
                ).where(Restaurante.id == restaurante_id),
                usuario_id,
            )
        )
    ).one_or_none()


async def es_propietario(sesion: AsyncSession, usuario_id: UUID, restaurante_id: UUID) -> bool:
    """¿Es suyo, esté abierto o no? Es lo que decide el 404 antes de validar nada más."""
    return await _restaurante(sesion, usuario_id, restaurante_id) is not None


_VIVA = BajaRestaurante.deshecha_en.is_(None)


async def _leer(sesion: AsyncSession, *condiciones: Any, de: UUID | None = None) -> list[Baja]:
    """Las bajas que cumplen, la más reciente primero; con `de`, sólo de sus restaurantes."""
    consulta = (
        select(
            BajaRestaurante.id,
            BajaRestaurante.restaurante_id,
            BajaRestaurante.pedida_en,
            BajaRestaurante.deshecha_en,
            Restaurante.nombre,
            Restaurante.slug,
            Restaurante.activo,
        )
        .select_from(BajaRestaurante)
        .join(Restaurante, Restaurante.id == BajaRestaurante.restaurante_id)
        .where(*condiciones)
        .order_by(BajaRestaurante.pedida_en.desc(), BajaRestaurante.id)
    )
    if de is not None:
        consulta = _del_propietario(consulta, de)
    return [Baja(*fila) for fila in await sesion.execute(consulta)]


async def _la_viva(sesion: AsyncSession, restaurante_id: UUID) -> Baja | None:
    return next(
        iter(await _leer(sesion, BajaRestaurante.restaurante_id == restaurante_id, _VIVA)), None
    )


async def listar(sesion: AsyncSession, usuario_id: UUID) -> list[Baja]:
    """Los restaurantes apagados por una baja de los que es propietario (AC-44.9). Uno que apagó Carta
    no sale: no tiene baja viva."""
    return await _leer(sesion, _VIVA, Restaurante.activo.is_(False), de=usuario_id)


async def propia(sesion: AsyncSession, usuario_id: UUID, baja_id: UUID) -> Baja:
    """La baja, deshecha o no, si es de un restaurante suyo; si no, 404."""
    encontradas = await _leer(sesion, BajaRestaurante.id == baja_id, de=usuario_id)
    if not encontradas:
        raise no_encontrada()
    return encontradas[0]


# ---------------------------------------------------------------------------
# Dar de baja y volver a abrir
# ---------------------------------------------------------------------------


@asynccontextmanager
async def _con_el_restaurante_tomado(
    sesion: AsyncSession, restaurante_id: UUID
) -> AsyncIterator[None]:
    """El candado de la baja y de volver a abrir: `FOR UPDATE` completo, con plazo (ver la cabecera
    del módulo). Sólo lo toma: lo que decide se lee después, en otra sentencia, porque al despertar de
    una espera PostgreSQL relee la fila que tomó y no las que cruza con ella. Un rechazo lo suelta en el
    momento, sin esperar a que se cierre la petición."""
    try:
        await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_MS}ms'"))
        await sesion.execute(
            select(Restaurante.id).where(Restaurante.id == restaurante_id).with_for_update()
        )
        yield
    except ErrorCarta:
        await sesion.rollback()
        raise
    except DBAPIError as error:
        if sqlstate_de(error) != "55P03":
            raise
        await sesion.rollback()
        raise ErrorCarta(
            "SERVICIO_OCUPADO", MENSAJE_OCUPADO, 503, cabeceras={"Retry-After": "3"}
        ) from None


def _llave_del_nombre(nombre: str) -> str:
    """Sin contar mayúsculas, acentos, espacios de más ni comillas curvas (AC-44.4)."""
    visible = "".join(c for c in nombre.translate(_COMILLAS) if not es_invisible(c))
    letras = unicodedata.normalize("NFKD", visible)
    return " ".join("".join(c for c in letras if not unicodedata.combining(c)).casefold().split())


def _mensaje_de_mesas(numeros: Sequence[int]) -> str:
    if len(numeros) == 1:
        return f"Primero cierra la mesa {numeros[0]}."
    dichas = [str(n) for n in numeros[:MESAS_EN_EL_MENSAJE]]
    if faltan := len(numeros) - len(dichas):
        return f"Primero cierra las mesas {', '.join(dichas)} y {faltan} más."
    return f"Primero cierra las mesas {', '.join(dichas[:-1])} y {dichas[-1]}."


async def _exigir_que_haya_pasado_un_dia(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """AC-44.11. Cuenta desde que se volvió a abrir, no desde la baja."""
    reabierto = await sesion.scalar(
        select(func.max(BajaRestaurante.deshecha_en)).where(
            BajaRestaurante.restaurante_id == restaurante_id,
            BajaRestaurante.deshecha_en > func.clock_timestamp() - ESPERA_TRAS_REABRIR,
        )
    )
    if reabierto is not None:
        puede_desde = (reabierto + ESPERA_TRAS_REABRIR).astimezone(UTC).isoformat()
        raise ErrorCarta(
            "REABIERTO_HACE_POCO", MENSAJE_REABIERTO, 409, {"puede_desde": puede_desde}
        )


async def _exigir_mesas_cerradas(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """AC-44.5. Sólo con el restaurante tomado: antes, no vería a quien se está sentando."""
    abiertas = (
        await sesion.scalars(
            select(Mesa.numero)
            .join(SesionGrupal, SesionGrupal.mesa_id == Mesa.id)
            .where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
            )
            .order_by(Mesa.numero)
        )
    ).all()
    if abiertas:
        raise ErrorCarta(
            "MESAS_ABIERTAS", _mensaje_de_mesas(abiertas), 409, {"mesas": list(abiertas)}
        )


async def dar_de_baja(
    sesion: AsyncSession,
    usuario_id: UUID,
    restaurante_id: UUID,
    *,
    nombre: str,
    entro_en: datetime,
) -> tuple[Baja, DatosDelAviso | None]:
    """Apaga el restaurante (AC-44.1). El segundo valor es para el correo, y sólo lo trae la petición
    que dio la baja: repetirla devuelve la misma, sin otro correo y sin pedir nada más.

    404 si no es suyo o lo apagó Carta; 403 `ENTRA_OTRA_VEZ`; 409 `NOMBRE_NO_COINCIDE`,
    `REABIERTO_HACE_POCO` (`detalles.puede_desde`) o `MESAS_ABIERTAS` (`detalles.mesas`); 503
    `SERVICIO_OCUPADO` si otra operación retiene el restaurante más de 3 s. Ninguno cambia nada."""
    if not await es_propietario(sesion, usuario_id, restaurante_id):
        raise no_encontrada()  # antes del candado: nadie detiene un restaurante ajeno
    async with _con_el_restaurante_tomado(sesion, restaurante_id):
        actual = await _restaurante(sesion, usuario_id, restaurante_id)
        if actual is None:
            raise no_encontrada()
        if not actual.activo:
            if (ya := await _la_viva(sesion, restaurante_id)) is None:
                raise no_encontrada()
            await sesion.rollback()
            return ya, None
        if datetime.now(UTC) - entro_en > ENTRADA_RECIENTE:
            raise ErrorCarta("ENTRA_OTRA_VEZ", MENSAJE_ENTRA_OTRA_VEZ, 403)
        if _llave_del_nombre(nombre) != _llave_del_nombre(actual.nombre):
            raise ErrorCarta("NOMBRE_NO_COINCIDE", MENSAJE_NOMBRE, 409)
        await _exigir_que_haya_pasado_un_dia(sesion, restaurante_id)
        await _exigir_mesas_cerradas(sesion, restaurante_id)
        await sesion.execute(
            update(Restaurante)
            .where(Restaurante.id == restaurante_id)
            .values(activo=False)
            .execution_options(synchronize_session=False)
        )
        # Una baja viva con el restaurante abierto: alguien lo reabrió a mano y olvidó cerrarla.
        await _deshacer(sesion, BajaRestaurante.restaurante_id == restaurante_id)
        await sesion.execute(insert(BajaRestaurante).values(restaurante_id=restaurante_id))
        await sesion.execute(
            update(ImportacionMenu)
            .where(
                ImportacionMenu.restaurante_id == restaurante_id,
                ImportacionMenu.estado.in_(
                    (EstadoImportacion.pendiente, EstadoImportacion.procesando)
                ),
            )
            .values(
                estado=EstadoImportacion.fallido,
                error_mensaje=MENSAJE_IMPORTACION,
                finalizado_en=func.clock_timestamp(),
            )
            .execution_options(synchronize_session=False)
        )
        baja = await _la_viva(sesion, restaurante_id)
        assert baja is not None
        con_comandas = await sesion.scalar(
            select(exists().where(Comanda.restaurante_id == restaurante_id))
        )
        await sesion.commit()
    _olvidar_lo_leido(restaurante_id, actual.slug)
    log.warning(
        "baja: el restaurante %s se dio de baja",
        restaurante_id,
        extra={"restaurante_id": str(restaurante_id)},
    )
    return baja, DatosDelAviso(
        restaurante_id=restaurante_id,
        nombre=actual.nombre,
        pedida_en=baja.pedida_en,
        con_comandas=bool(con_comandas),
        correo=correo_comprobado.correo_que_vale(actual),
    )


async def reabrir(sesion: AsyncSession, usuario_id: UUID, baja_id: UUID) -> Baja:
    """Vuelve a abrir el restaurante de esa baja (AC-44.10). No pide entrar otra vez ni manda correo.

    Repetirlo contesta lo mismo si el restaurante sigue abierto. Con esa baja ya deshecha y el
    restaurante apagado (lo suspendió Carta, o hay otra baja más nueva), 404."""
    restaurante_id = (await propia(sesion, usuario_id, baja_id)).restaurante_id
    async with _con_el_restaurante_tomado(sesion, restaurante_id):
        baja = await propia(sesion, usuario_id, baja_id)
        if baja.deshecha_en is not None:
            if not baja.activo:
                raise no_encontrada()
            await sesion.rollback()
            return baja
        await sesion.execute(
            update(Restaurante)
            .where(Restaurante.id == restaurante_id)
            .values(activo=True)
            .execution_options(synchronize_session=False)
        )
        await _deshacer(sesion, BajaRestaurante.id == baja_id)
        baja = await propia(sesion, usuario_id, baja_id)
        await sesion.commit()
    _olvidar_lo_leido(restaurante_id, baja.slug)
    log.warning(
        "baja: el restaurante %s se volvió a abrir",
        restaurante_id,
        extra={"restaurante_id": str(restaurante_id)},
    )
    return baja


async def _deshacer(sesion: AsyncSession, cual: Any) -> None:
    """Nunca antes de `pedida_en`, aunque el reloj de la base se haya atrasado: la fila no lo admite, y
    el dueño no podría volver a abrir."""
    await sesion.execute(
        update(BajaRestaurante)
        .where(cual, _VIVA)
        .values(deshecha_en=func.greatest(func.clock_timestamp(), BajaRestaurante.pedida_en))
        .execution_options(synchronize_session=False)
    )


def _olvidar_lo_leido(restaurante_id: UUID, slug: str) -> None:
    """Tras el `commit()`: el menú deja de servirse sin esperar a que caduque, en este worker y en el
    borde. En los demás workers caduca solo en 30 s: el disparador de `restaurante` les avisa del piso
    y de las líneas abiertas, no del menú. Al volver a abrir no hay menú que olvidar (el 404 de uno
    apagado no se guarda en ningún lado): se llama igual para no tener dos caminos."""
    cache_menu.invalidar(slug)
    avisos.memoria_piso.invalidar(restaurante_id)


__all__ = [
    "ENTRADA_RECIENTE",
    "ESPERA_TRAS_REABRIR",
    "Baja",
    "DatosDelAviso",
    "dar_de_baja",
    "es_propietario",
    "listar",
    "propia",
    "reabrir",
]
