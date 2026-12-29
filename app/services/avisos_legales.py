"""Lo que el panel le dice a cada quien sobre los textos legales (T-4.117, ADR-027 §7). Sin FastAPI.

De `docs/legal/versiones/indice.json` sale qué cambia y cuándo; aquí se decide **a quién** le toca cada cosa y
se arma la frase, que nunca está en el código. El panel no calcula fechas ni versiones: pinta esta lista.

| Qué | A quién | Hasta cuándo |
|---|---|---|
| Falta aceptar los términos, o unos nuevos piden aceptarse | A cada propietario | Que acepte uno |
| Los términos van a cambiar, falte aceptar o no (AC-49.24) | A cada propietario | Que lo lea o que llegue el día |
| Cambia un servicio que guarda datos del personal (AC-49.27) | A cada propietario | Lo mismo; si fue urgente, sólo que lo lea |
| Sus datos se van a usar para algo nuevo (AC-49.26) | También al gerente | Que lo lea |

- **Un cambio que ya entró sólo se le dice a quien ya estaba:** el restaurante creado después nació con el servicio
  nuevo, y quien entró después leyó el aviso de ahora al entrar.
- «Que lo lea» lo recuerda el aparato con `clave`, que lleva a la persona dentro sin decir quién es: quien entre
  después en ese aparato lee los suyos.
- Con los textos sin publicar no hay nada que decir y no se consulta la base (AC-49.5).
- Una frase que no se pudo armar se queda fuera y va al registro: la franja no puede tumbar el panel.
"""

from __future__ import annotations

import hashlib
import logging
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core import paginas_legales, textos_legales, versiones_legales
from app.core.config import settings
from app.core.markdown_legal import Elemento, ErrorTexto, un_renglon
from app.core.textos_legales import Documento, fecha_larga
from app.core.versiones_legales import TERMINOS, Version
from app.db.models import Restaurante, Usuario
from app.services import aceptaciones

log = logging.getLogger("carta.textos")

Tipo = Literal[
    "falta_aceptar",
    "nuevos_piden_aceptarse",
    "antes_de_que_cambien",
    "cambia_un_proveedor",
    "cambio_un_proveedor",
    "uso_nuevo",
]
# De dónde cuelga cada versión de un texto (`/privacidad/2`). El aviso corto del dueño no tiene página.
_PAGINAS = {
    sitio.texto: sitio.versiones
    for hoja in paginas_legales.HOJAS.values()
    for sitio in hoja.sitios
    if sitio.versiones
}
# El aviso que habla de los datos de quien tiene o administra un restaurante.
AVISO_DEL_DUENO = "aviso-del-dueno"
Cambian = Mapping[str, Sequence[Version]]  # de cada texto, `_que_cambian`


@dataclass(frozen=True)
class _Pendiente:
    """Un aviso que le toca a alguien, antes de armar su frase."""

    tipo: Tipo
    clave: str
    rellenos: Mapping[str, str]
    acepta: int | None = None  # la versión que se acepta con su botón; sin ella se da por leído
    pagina: str | None = None  # la versión completa de la que habla
    pagina_aceptada: str | None = None  # la que le sigue valiendo mientras no acepte la nueva


@dataclass(frozen=True)
class AvisoLegal(_Pendiente):
    frase: tuple[Elemento, ...] = ()


@dataclass(frozen=True)
class AvisosLegales:
    en_revision: bool
    avisos: tuple[AvisoLegal, ...]


async def de(sesion: AsyncSession, usuario: Usuario, restaurante: Restaurante) -> AvisosLegales:
    """Lo que `usuario`, que opera `restaurante`, tiene que leer hoy. Primero, lo que pide aceptar."""
    dia = versiones_legales.hoy()
    publicacion = textos_legales.publicacion(settings, dia)
    terminos = aceptaciones.terminos_de_hoy()
    if not publicacion.publicados or terminos is None:
        return AvisosLegales(False, ())
    suyos = await aceptaciones.de_sus_restaurantes(sesion, usuario.id, [restaurante.id], terminos)
    versiones = textos_legales.biblioteca(textos_legales.RAIZ_LEGAL).versiones
    cambian = {t: _que_cambian(versiones, d, dia) for t, d in publicacion.documentos.items()}
    pendientes: list[_Pendiente] = []
    if (estado := suyos.get(restaurante.id)) is not None:  # `None` si no es su propietario
        pendientes += _de_aceptar(versiones, terminos, estado)
        pendientes += _de_los_terminos(cambian, dia, usuario.id)
        pendientes += _de_un_proveedor(cambian, dia, usuario.id, restaurante.creado_en)
    pendientes += _de_un_uso_nuevo(cambian, dia, usuario)
    datos = {"NOMBRE DEL RESTAURANTE": un_renglon(restaurante.nombre)}
    avisos = []
    for p in pendientes:
        try:
            frase = publicacion.frase(p.tipo, datos, p.rellenos)
        except ErrorTexto as error:  # su mensaje no lleva ningún dato
            log.error("textos legales: no se pudo armar «%s» para el panel (%s)", p.tipo, error)
            continue
        avisos.append(AvisoLegal(**vars(p), frase=frase))
    return AvisosLegales(publicacion.en_revision, tuple(avisos))


def _que_valen(versiones: Sequence[Version], texto: str) -> list[Version]:
    """Las de un texto, sin las que otra corrigió para el mismo día: ésas no llegan a valer."""
    suyas = versiones_legales.de(versiones, texto)
    return [
        v for v in suyas if not any(w.desde == v.desde and w.version > v.version for w in suyas)
    ]


def _que_cambian(versiones: Sequence[Version], leido: Documento, dia: date) -> list[Version]:
    """Las que son un cambio para quien hoy lee `leido`. Fuera de producción se lee desde ya la primera que va a
    empezar: ésa no cambia nada, aunque se haya corregido para el mismo día."""
    primera = leido.desde if leido.desde and leido.desde > dia else None
    return [v for v in _que_valen(versiones, leido.texto) if v.desde != primera]


def _pagina(texto: str, version: int) -> str | None:
    return f"{_PAGINAS[texto]}/{version}" if texto in _PAGINAS else None


def _estaba_antes(creado_en: datetime, desde: date) -> bool:
    return creado_en.astimezone(versiones_legales.ZONA).date() < desde


def _cambio(tipo: Tipo, version: Version, usuario_id: UUID, pagina: str | None) -> _Pendiente:
    """Un cambio que se da por leído."""
    entera = f"{usuario_id}:{version.texto}/{version.version}"
    return _Pendiente(
        tipo,
        hashlib.sha256(entera.encode()).hexdigest()[:16],
        {"día del cambio": fecha_larga(version.desde), "qué cambia": version.que_cambia or ""},
        pagina=pagina,
    )


def _de_aceptar(
    versiones: Sequence[Version], terminos: aceptaciones.Terminos, estado: aceptaciones.Estado
) -> Iterator[_Pendiente]:
    if not estado.falta:
        return
    clave = f"{TERMINOS}/{terminos.version}"
    if estado.aceptada is None:
        yield _Pendiente("falta_aceptar", clave, {}, acepta=terminos.version)
        return
    aceptada = estado.aceptada.version
    suyas = versiones_legales.de(versiones, TERMINOS)
    pedida = next(v for v in suyas if v.version == terminos.pedida)
    # Se acepta entero el texto de hoy: se dice todo lo que cambió desde el que ya aceptó.
    cambios = [
        v.que_cambia
        for v in _que_valen(versiones, TERMINOS)
        if aceptada < v.version <= terminos.version and v.que_cambia
    ]
    yield _Pendiente(
        "nuevos_piden_aceptarse",
        clave,
        {"día del cambio": fecha_larga(pedida.desde), "qué cambia": " ".join(cambios)},
        acepta=terminos.version,
        pagina=_pagina(TERMINOS, terminos.version),
        pagina_aceptada=_pagina(TERMINOS, aceptada),
    )


def _de_los_terminos(cambian: Cambian, dia: date, usuario_id: UUID) -> Iterator[_Pendiente]:
    for v in cambian[TERMINOS]:
        if v.desde > dia:
            yield _cambio("antes_de_que_cambien", v, usuario_id, _pagina(v.texto, v.version))


def _de_un_proveedor(
    cambian: Cambian, dia: date, usuario_id: UUID, creado_en: datetime
) -> Iterator[_Pendiente]:
    """Los términos no entran aquí: un cambio suyo se dice siempre como cambio de los términos."""
    dichos: set[tuple[date, str | None]] = set()
    for texto in versiones_legales.TEXTOS:
        if texto == TERMINOS:
            continue
        for v in cambian[texto]:
            # El mismo cambio puede tocar dos textos (el aviso completo y el del personal): se dice una vez.
            if v.motivo != "proveedor" or (v.desde, v.que_cambia) in dichos:
                continue
            if v.desde > dia:
                tipo: Tipo = "cambia_un_proveedor"
            elif v.urgente and _estaba_antes(creado_en, v.desde):
                tipo = "cambio_un_proveedor"
            else:
                continue
            dichos.add((v.desde, v.que_cambia))
            yield _cambio(tipo, v, usuario_id, _pagina(v.texto, v.version))


def _de_un_uso_nuevo(cambian: Cambian, dia: date, usuario: Usuario) -> Iterator[_Pendiente]:
    """Sólo los del aviso del dueño: un uso nuevo de los datos de quien come no es de «tus datos». Su plazo no es
    de 30 días (sólo lo tienen los términos y los proveedores), así que sigue ahí después de empezar."""
    completos = cambian["aviso-de-privacidad"]
    for v in cambian[AVISO_DEL_DUENO]:
        if v.motivo != "uso_nuevo" or not _estaba_antes(usuario.creado_en, v.desde):
            continue
        # La frase manda al aviso completo. Antes de ese día, el que ya lo dice es el que viene.
        viene = next((w for w in completos if w.desde == v.desde and w.desde > dia), None)
        pagina = _pagina(viene.texto, viene.version) if viene else None
        yield _cambio("uso_nuevo", v, usuario.id, pagina)
