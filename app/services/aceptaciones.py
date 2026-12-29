"""Quién aceptó los términos y a qué restaurante le falta (T-4.116, ADR-027 §6). Sin FastAPI.

- **La aceptación es de una persona para un restaurante.** Al crear el restaurante la guarda
  `operadores.crear_restaurante`, en su misma transacción; después, `aceptar`.
- **Sólo se acepta la versión que vale en ese momento** (`exigir_la_vigente`): cualquier otra cosa es 409
  `TERMINOS_CAMBIADOS` y no se escribe nada (AC-49.20).
- **Falta** cuando el restaurante no tiene ninguna aceptación, de quien sea, de una versión igual o mayor que
  la última que la pide. La primera siempre la pide; una que no la pide no le falta a nadie (AC-49.25).
- **Con los textos sin publicar no pasa nada** (AC-49.5): `terminos_de_hoy` es `None`, y sin él ninguna función
  de aquí se llama ni se consulta la base.
- La hora la pone la base, repetir devuelve la primera, y ninguna fila se cambia ni se borra (`0032`, 03 §2.13).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import textos_legales, versiones_legales
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db.models import AceptacionTerminos, OperadorRestaurante, Restaurante
from app.services import operadores
from app.services.permisos import ROLES_DUENO

MENSAJE_TERMINOS_CAMBIADOS = "Los términos cambiaron. Lee los de ahora y toca otra vez."


@dataclass(frozen=True)
class Terminos:
    """Los términos que valen hoy."""

    version: int
    huella: str  # SHA-256 del texto que se enseña
    pedida: int  # la última versión que pide aceptarse, de las que ya valen


@dataclass(frozen=True)
class Aceptacion:
    version: int
    aceptada_en: datetime


@dataclass(frozen=True)
class Estado:
    """Lo que un dueño lee de los términos de su restaurante."""

    falta: bool
    version: int  # la que vale hoy: la que se acepta
    aceptada: Aceptacion | None  # la más nueva que aceptó alguien por él, y cuándo por primera vez


def terminos_de_hoy() -> Terminos | None:
    """`None` con los textos sin publicar."""
    dia = versiones_legales.hoy()
    publicacion = textos_legales.publicacion(settings, dia)
    if not publicacion.publicados:
        return None
    documento = publicacion.documentos[versiones_legales.TERMINOS]
    versiones = textos_legales.biblioteca(textos_legales.RAIZ_LEGAL).versiones
    suyas = versiones_legales.de(versiones, versiones_legales.TERMINOS)
    vigente = versiones_legales.vigente(versiones, versiones_legales.TERMINOS, dia)
    return Terminos(
        version=documento.version,
        # En revisión (nunca en producción) no hay nada congelado: la de la copia que se enseñó.
        huella=vigente.huella
        if vigente
        else versiones_legales.huella(documento.markdown.encode("utf-8")),
        pedida=max((v.version for v in suyas if v.desde <= dia and v.pide_aceptar), default=1),
    )


def exigir_la_vigente(acepto: str | None, terminos: Terminos) -> None:
    """`acepto` es lo que trae `X-Carta-Acepto`. Sólo vale `terminos/<la vigente>`, tal cual."""
    if acepto != f"{versiones_legales.TERMINOS}/{terminos.version}":
        raise ErrorCarta(
            "TERMINOS_CAMBIADOS", MENSAJE_TERMINOS_CAMBIADOS, 409, {"vigente": terminos.version}
        )


async def aceptar(
    sesion: AsyncSession, *, usuario_id: UUID, restaurante_id: UUID, terminos: Terminos
) -> Aceptacion | None:
    """Guarda que `usuario_id` acepta por `restaurante_id` y confirma; si ya lo había hecho, la primera, sin
    tocarla. `None` si no es su dueño o está dado de baja.

    El restaurante se toma antes de mirarlo: darlo de baja y quitar los datos de un dueño también lo toman, así
    que quien llega después ve lo que hizo el otro."""
    await sesion.execute(
        select(Restaurante.id)
        .where(Restaurante.id == restaurante_id)
        .with_for_update(key_share=True)
    )
    if await operadores.restaurante_del_dueno(sesion, usuario_id, restaurante_id) is None:
        await sesion.rollback()
        return None
    await sesion.execute(
        insert(AceptacionTerminos)
        .values(
            restaurante_id=restaurante_id,
            usuario_id=usuario_id,
            version=terminos.version,
            huella=terminos.huella,
        )
        .on_conflict_do_nothing(constraint="pk_aceptacion_terminos")
    )
    cuando = await sesion.scalar(
        select(AceptacionTerminos.aceptada_en).where(
            AceptacionTerminos.restaurante_id == restaurante_id,
            AceptacionTerminos.usuario_id == usuario_id,
            AceptacionTerminos.version == terminos.version,
        )
    )
    await sesion.commit()
    assert cuando is not None
    return Aceptacion(terminos.version, cuando)


async def de_sus_restaurantes(
    sesion: AsyncSession, usuario_id: UUID, restaurantes: Sequence[UUID], terminos: Terminos
) -> dict[UUID, Estado]:
    """De esos restaurantes, sólo aquellos de los que es dueño: a un gerente no se le dice nada (AC-49.19)."""
    filas = await sesion.execute(
        select(
            OperadorRestaurante.restaurante_id,
            AceptacionTerminos.version,
            AceptacionTerminos.aceptada_en,
        )
        .ext(distinct_on(OperadorRestaurante.restaurante_id))
        .outerjoin(
            AceptacionTerminos,
            AceptacionTerminos.restaurante_id == OperadorRestaurante.restaurante_id,
        )
        .where(
            OperadorRestaurante.usuario_id == usuario_id,
            OperadorRestaurante.activo.is_(True),
            OperadorRestaurante.rol.in_(ROLES_DUENO),
            OperadorRestaurante.restaurante_id.in_(restaurantes),
        )
        .order_by(
            OperadorRestaurante.restaurante_id,
            AceptacionTerminos.version.desc().nulls_last(),
            AceptacionTerminos.aceptada_en,
        )
    )
    return {
        rid: Estado(
            falta=version is None or version < terminos.pedida,
            version=terminos.version,
            aceptada=None if version is None else Aceptacion(version, cuando),
        )
        for rid, version, cuando in filas
    }
