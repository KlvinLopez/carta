"""Quién aceptó los términos y a qué restaurante le falta (T-4.116, ADR-027 §6). Sin FastAPI.

- **La aceptación es de una persona para un restaurante.** Al crear el restaurante la guarda
  `operadores.dar_de_alta`, en su misma transacción; después, `aceptar`.
- **Sólo se acepta la versión que vale en ese momento** (`exigir_la_vigente`): cualquier otra cosa es 409
  `TERMINOS_CAMBIADOS` y no se escribe nada (AC-49.20).
- **Falta** cuando el restaurante no tiene ninguna aceptación, de quien sea, de una versión igual o mayor que
  la última que la pide. La primera siempre la pide; una que no la pide no le falta a nadie (AC-49.25).
- **Con los textos sin publicar no pasa nada** (AC-49.5): `terminos_de_hoy` es `None`, y sin él ninguna función
  de aquí se llama ni se consulta la base.
- **`todos` es la lista de a quién escribirle** y sale sólo por la terminal (`scripts/aceptaciones.py`, 05 §12):
  también con los textos sin publicar, porque avisar una falla de seguridad no espera.
- La hora la pone la base, repetir devuelve la primera, y ninguna fila se cambia ni se borra (`0032`, 03 §2.13).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from uuid import UUID

from sqlalchemy import exists, select
from sqlalchemy.dialects.postgresql import distinct_on, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import textos_legales, versiones_legales
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db.models import (
    AceptacionTerminos,
    BajaRestaurante,
    OperadorRestaurante,
    Restaurante,
    Usuario,
)
from app.services import operadores, permisos
from app.services.correo_comprobado import columnas_del_correo, correo_que_vale

MENSAJE_TERMINOS_CAMBIADOS = "Los términos cambiaron. Lee los de ahora y toca otra vez."

# Lo que dicen el aviso de privacidad (§3) y 03 §7. Se cuentan desde que se aceptó, mientras legal no diga otra
# cosa (`docs/legal/hoja-para-revisar.md`, §3).
ANIOS_QUE_SE_GUARDA = 10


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


def los_que_acepta(acepto: str | None) -> Terminos | None:
    """Los términos que acepta quien crea un restaurante con esa `X-Carta-Acepto`: `None` sin la cabecera o con
    los textos sin publicar, y el 409 si ya no son los de hoy."""
    terminos = terminos_de_hoy() if acepto is not None else None
    if terminos is not None:
        exigir_la_vigente(acepto, terminos)
    return terminos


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
            OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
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
            falta=_falta(version, terminos),
            version=terminos.version,
            aceptada=None if version is None else Aceptacion(version, cuando),
        )
        for rid, version, cuando in filas
    }


def se_guarda_hasta(dia: date) -> date:
    """El día que se cumplen los 10 años; del 29 de febrero, el 1 de marzo."""
    anio = dia.year + ANIOS_QUE_SE_GUARDA
    try:
        return dia.replace(year=anio)
    except ValueError:
        return date(anio, 3, 1)


def frase_de_lo_que_se_conserva(hasta: date) -> str:
    """Para contestarle a un dueño que pidió quitar sus datos (AC-49.22). Sale de `docs/legal/`, también
    con los textos sin publicar. Lanza `ErrorTexto` o un error de lectura si no se puede leer."""
    frases = textos_legales.biblioteca(textos_legales.RAIZ_LEGAL).documento(
        textos_legales.FRASES_DE_LAS_PANTALLAS, versiones_legales.hoy(), produccion=False
    )
    assert frases is not None  # fuera de `produccion` siempre hay copia de trabajo
    parrafo = textos_legales.un_parrafo(
        textos_legales.armar_frase(
            frases,
            "se_conserva_la_aceptacion",
            {},
            {"último día": textos_legales.fecha_larga(hasta)},
        )
    )
    return "".join(trozo.texto for trozo in parrafo)


# ---------------------------------------------------------------------------
# A quién escribirle
# ---------------------------------------------------------------------------


@dataclass(frozen=True, repr=False)  # lleva datos de personas: que un error no los escriba
class Destinatario:
    usuario_id: UUID
    nombre: str | None
    firebase_uid: str  # con él se busca su correo en la consola de Firebase
    aceptada: Aceptacion | None  # la más nueva suya
    correo: str | None  # el del restaurante, sólo si es con el que esta persona entra al panel


@dataclass(frozen=True, repr=False)
class Contrato:
    """Un restaurante y quiénes responden por él hoy."""

    nombre: str
    slug: str
    zona_horaria: str
    abierto: bool
    lo_cerro_su_dueno: bool
    correo: str | None  # el que vale (`correo_que_vale`), sea de quien sea
    duenos: tuple[Destinatario, ...]
    de_antes: tuple[Aceptacion, ...]  # de quien ya no es su dueño: siguen contando
    aceptada: int | None  # la versión más nueva que aceptó alguien por él

    @property
    def correo_del_restaurante(self) -> str | None:
        """El comprobado con el botón. Puede ser el del contador: no se da por de ningún dueño, ni
        habiendo uno solo."""
        return None if any(d.correo for d in self.duenos) else self.correo

    def falta(self, terminos: Terminos) -> bool:
        return _falta(self.aceptada, terminos)


def _falta(aceptada: int | None, terminos: Terminos) -> bool:
    return aceptada is None or aceptada < terminos.pedida


def _la_mas_nueva(suyas: Iterable[AceptacionTerminos]) -> Aceptacion | None:
    ultima = max(suyas, key=lambda a: a.version, default=None)
    return None if ultima is None else Aceptacion(ultima.version, ultima.aceptada_en)


async def todos(sesion: AsyncSession) -> list[Contrato]:
    """Todos los restaurantes, abiertos o cerrados, por nombre. No escribe."""
    restaurantes = await sesion.execute(
        select(
            Restaurante.id,
            Restaurante.nombre,
            Restaurante.slug,
            Restaurante.zona_horaria,
            Restaurante.activo,
            exists()
            .where(
                BajaRestaurante.restaurante_id == Restaurante.id,
                BajaRestaurante.deshecha_en.is_(None),
            )
            .label("con_baja"),
            *columnas_del_correo(),
        ).order_by(Restaurante.nombre, Restaurante.slug)
    )
    duenos: dict[UUID, list[Usuario]] = {}
    for rid, usuario in await sesion.execute(
        select(OperadorRestaurante.restaurante_id, Usuario)
        .join(Usuario, Usuario.id == OperadorRestaurante.usuario_id)
        .where(
            OperadorRestaurante.activo.is_(True), OperadorRestaurante.rol.in_(permisos.ROLES_DUENO)
        )
        .order_by(OperadorRestaurante.creado_en, OperadorRestaurante.id)
    ):
        duenos.setdefault(rid, []).append(usuario)
    aceptadas: dict[UUID, list[AceptacionTerminos]] = {}
    for a in await sesion.scalars(
        select(AceptacionTerminos).order_by(AceptacionTerminos.aceptada_en)
    ):
        aceptadas.setdefault(a.restaurante_id, []).append(a)

    contratos = []
    for r in restaurantes:
        suyos, del_restaurante = duenos.get(r.id, []), aceptadas.get(r.id, [])
        correo, ids = correo_que_vale(r), {u.id for u in suyos}
        contratos.append(
            Contrato(
                nombre=r.nombre,
                slug=r.slug,
                zona_horaria=r.zona_horaria,
                abierto=r.activo,
                lo_cerro_su_dueno=not r.activo and r.con_baja,
                correo=correo,
                duenos=tuple(
                    Destinatario(
                        usuario_id=u.id,
                        nombre=u.nombre_display,
                        firebase_uid=u.firebase_uid,
                        aceptada=_la_mas_nueva(a for a in del_restaurante if a.usuario_id == u.id),
                        correo=correo if r.cuenta == u.id else None,
                    )
                    for u in suyos
                ),
                de_antes=tuple(
                    Aceptacion(a.version, a.aceptada_en)
                    for a in del_restaurante
                    if a.usuario_id not in ids
                ),
                aceptada=max((a.version for a in del_restaurante), default=None),
            )
        )
    return contratos
