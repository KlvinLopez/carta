"""Las versiones de los textos legales (ADR-027 §5): el índice, cuál vale un día y las reglas.

`docs/legal/<texto>.md` es la copia de trabajo. Publicar una versión la congela en
`docs/legal/versiones/<texto>/<n>.md` y la anota en `docs/legal/versiones/indice.json`
(`scripts/congelar_texto.py`). La vigente es la de `desde` más alta que ya llegó, en la hora del
centro de México: se decide con la fecha de cada petición, sin nada que reiniciar a medianoche.

Sólo biblioteca estándar: lo usa también la guarda del despliegue
(`scripts/guarda_plazos_legales.py`), que corre en GitHub sin instalar nada.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from app.core.markdown_legal import ErrorTexto

# Los textos que se publican: los que entran a la imagen y los que necesitan una versión.
TEXTOS = (
    "aviso-de-privacidad",
    "aviso-corto-comensal",
    "aviso-del-personal",
    "aviso-del-dueno",
    "terminos",
    "condiciones-del-comensal",
    "acerca",
    "frases-de-las-pantallas",
)
TERMINOS = "terminos"
# Los que salen en una página: dicen su versión en el segundo renglón («Versión 2.»). Los avisos
# cortos y las frases no la dicen.
CON_PAGINA = (
    "aviso-de-privacidad",
    "aviso-del-personal",
    "terminos",
    "condiciones-del-comensal",
    "acerca",
)
MOTIVOS = ("primera", "cambio", "proveedor", "uso_nuevo")
# Los que el panel anuncia por su motivo. El de la versión que vale ese día es el que cuenta.
_SE_ANUNCIAN = ("proveedor", "uso_nuevo")
# Con cuánta anticipación se avisa un cambio de los términos o de un proveedor (AC-49.24 y .27).
DIAS_DE_AVISO = 30
ZONA = ZoneInfo("America/Mexico_City")
CARPETA_DE_VERSIONES = "versiones"
INDICE = "indice.json"
_HUELLA = re.compile(r"[0-9a-f]{64}")
_VERSION_ESCRITA = re.compile(r"Versión (\d+)\.")


@dataclass(frozen=True)
class Version:
    texto: str
    version: int
    desde: date
    anunciada_el: date
    huella: str  # SHA-256 del archivo congelado
    motivo: str
    urgente: str | None  # la razón, si el cambio de un proveedor no pudo avisarse antes
    pide_aceptar: bool
    que_cambia: str | None

    @property
    def archivo(self) -> str:
        """Desde la carpeta de los textos."""
        return f"{CARPETA_DE_VERSIONES}/{self.texto}/{self.version}.md"

    @property
    def pide_30_dias(self) -> bool:
        """La primera de cada texto no; después, todo cambio de los términos (sin excepción) y el de
        un proveedor que no sea urgente."""
        return self.version > 1 and (
            self.texto == TERMINOS or (self.motivo == "proveedor" and not self.urgente)
        )


def hoy(ahora: datetime | None = None) -> date:
    """La fecha en el centro de México."""
    return (ahora or datetime.now(UTC)).astimezone(ZONA).date()


def huella(contenido: bytes) -> str:
    return hashlib.sha256(contenido).hexdigest()


def _fecha(valor: object) -> date:
    if not isinstance(valor, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", valor):
        raise ValueError
    return date.fromisoformat(valor)


def leer_indice(contenido: str) -> tuple[Version, ...]:
    """Las versiones anotadas. Con cualquier cosa fuera de forma, `ErrorTexto`."""
    try:
        datos = json.loads(contenido)
        entradas = datos["versiones"]
        if set(datos) != {"versiones"} or not isinstance(entradas, list):
            raise ValueError
    except (ValueError, KeyError, TypeError, RecursionError):
        raise ErrorTexto(f'{INDICE}: se esperaba {{"versiones": [...]}}') from None
    versiones: list[Version] = []
    for k, entrada in enumerate(entradas, start=1):
        try:
            if set(entrada) != set(Version.__dataclass_fields__):
                raise ValueError
            version = Version(
                **{
                    **entrada,
                    "desde": _fecha(entrada["desde"]),
                    "anunciada_el": _fecha(entrada["anunciada_el"]),
                }
            )
            if not (
                version.texto in TEXTOS
                and type(version.version) is int
                and version.version >= 1
                and isinstance(version.huella, str)
                and _HUELLA.fullmatch(version.huella)
                and version.motivo in MOTIVOS
                and type(version.pide_aceptar) is bool
                and all(
                    v is None or (isinstance(v, str) and v.strip())
                    for v in (version.urgente, version.que_cambia)
                )
            ):
                raise ValueError
        except (ValueError, TypeError, KeyError):
            raise ErrorTexto(f"{INDICE}: la entrada {k} no tiene la forma esperada") from None
        versiones.append(version)
    return tuple(versiones)


def escribir_indice(versiones: Sequence[Version]) -> str:
    entradas = [
        {
            **asdict(v),
            "desde": v.desde.isoformat(),
            "anunciada_el": v.anunciada_el.isoformat(),
        }
        for v in versiones
    ]
    return json.dumps({"versiones": entradas}, ensure_ascii=False, indent=2) + "\n"


def de(versiones: Sequence[Version], texto: str) -> list[Version]:
    return sorted((v for v in versiones if v.texto == texto), key=lambda v: v.version)


def vigente(versiones: Sequence[Version], texto: str, dia: date) -> Version | None:
    llegadas = [v for v in versiones if v.texto == texto and v.desde <= dia]
    return max(llegadas, key=lambda v: (v.desde, v.version), default=None)


def anteriores(versiones: Sequence[Version], texto: str, dia: date) -> list[tuple[Version, date]]:
    """Las que ya dejaron de valer, cada una con su último día, de la más reciente a la más vieja
    («Valió del … al …»)."""
    actual = vigente(versiones, texto, dia)
    if actual is None:
        return []
    llegadas = sorted(
        (v for v in versiones if v.texto == texto and v.desde <= dia),
        key=lambda v: (v.desde, v.version),
    )
    return [
        (antes, despues.desde - timedelta(days=1))
        for antes, despues in zip(llegadas, llegadas[1:], strict=False)
        if antes.desde < despues.desde  # la que se corrigió el mismo día no llegó a valer
    ][::-1]


def por_venir(versiones: Sequence[Version], texto: str, dia: date) -> list[Version]:
    """Las ya anunciadas que todavía no valen, de la más próxima a la más lejana."""
    return sorted(
        (v for v in versiones if v.texto == texto and v.desde > dia),
        key=lambda v: (v.desde, v.version),
    )


def primera_en_empezar(versiones: Sequence[Version], texto: str, dia: date) -> Version | None:
    """De las que todavía no valen, la que valdrá primero: si otra la corrigió para el mismo día, la
    corregida."""
    futuras = por_venir(versiones, texto, dia)
    return vigente(versiones, texto, futuras[0].desde) if futuras else None


def version_mal_escrita(texto: str, numero: int, contenido: str) -> str | None:
    """Qué renglón corregir si el texto no dice que es la versión `numero`; `None` si está bien.
    Quien lo lee ve ese número, y con él la busca después."""
    escritos = [(k, r) for k, r in enumerate(contenido.splitlines(), start=1) if r.strip()]
    donde, segundo = escritos[1] if len(escritos) > 1 else (len(escritos) + 1, "")
    dice = _VERSION_ESCRITA.match(segundo)
    if dice is None:
        falta = f"en el renglón {donde} falta «Versión {numero}.»"
        return falta if texto in CON_PAGINA else None
    if dice[1] == str(numero):
        return None
    return f"el renglón {donde} dice «Versión {dice[1]}.» y es la {numero}"


def problemas(versiones: Sequence[Version], carpeta: Path) -> list[str]:
    """Lo que no puede fallar en el índice y sus archivos; vacío si está bien."""
    salida: list[str] = []
    for texto in TEXTOS:
        suyas = de(versiones, texto)
        if [v.version for v in suyas] != list(range(1, len(suyas) + 1)):
            salida.append(f"{texto}: los números de versión no son seguidos desde 1")
        for antes, despues in zip(suyas, suyas[1:], strict=False):
            if despues.desde < antes.desde:
                salida.append(f"{texto} {despues.version}: empieza antes que la anterior")
            if (
                despues.desde == antes.desde
                and antes.motivo in _SE_ANUNCIAN
                and despues.motivo != antes.motivo
            ):
                salida.append(
                    f"{texto} {despues.version}: sustituye a la {antes.version} el mismo día, y el panel dejaría de "
                    f"decir lo que ésa anuncia. Congélala con su mismo motivo, «{antes.motivo}», y su plazo, o que "
                    f"empiece al día siguiente: así la {antes.version} se queda como está"
                )
    for v in versiones:
        quien = f"{v.texto} {v.version}"
        if (v.version == 1) != (v.motivo == "primera"):
            salida.append(f"{quien}: «primera» es el motivo de la 1 y de ninguna otra")
        if v.version > 1 and not v.que_cambia:
            salida.append(f"{quien}: falta decir qué cambia")
        if v.urgente and (v.motivo != "proveedor" or v.texto == TERMINOS):
            salida.append(f"{quien}: sólo el cambio de un proveedor puede ser urgente")
        if v.pide_aceptar and v.texto != TERMINOS:
            salida.append(f"{quien}: sólo los términos piden aceptarse")
        if v.texto == TERMINOS and v.version == 1 and not v.pide_aceptar:
            salida.append(f"{quien}: la primera de los términos siempre pide aceptarse")
        if v.anunciada_el > v.desde:
            salida.append(f"{quien}: se anuncia después de empezar")
        if v.pide_30_dias and v.desde < v.anunciada_el + timedelta(days=DIAS_DE_AVISO):
            salida.append(f"{quien}: se anuncia con menos de {DIAS_DE_AVISO} días")
        archivo = carpeta / v.archivo
        if not archivo.is_file():
            salida.append(f"{quien}: no está el archivo {v.archivo}")
            continue
        contenido = archivo.read_bytes()
        if huella(contenido) != v.huella:
            salida.append(f"{quien}: el texto congelado cambió (no coincide su huella)")
        if mal := version_mal_escrita(v.texto, v.version, contenido.decode("utf-8", "replace")):
            salida.append(f"{quien}: {mal}")
    anotados = {v.archivo for v in versiones}
    for archivo in sorted((carpeta / CARPETA_DE_VERSIONES).rglob("*.md")):
        relativo = archivo.relative_to(carpeta).as_posix()
        if relativo not in anotados:
            salida.append(f"{relativo}: está congelado pero no anotado en {INDICE}")
    return salida


def problemas_de_plazo(
    versiones: Sequence[Version],
    primera_publicacion: Callable[[Version], date | None],
    dia: date,
) -> list[str]:
    """La guarda de los 30 días al publicar Carta: cuentan desde el primer despliegue a producción
    que llevaba esa versión y, si ninguno la llevaba, desde hoy. También si su fecha ya pasó: una que
    nadie vio nunca se avisó. Cada problema dice qué hacer; con una que ya empezó, nunca que se mueva
    su fecha."""
    salida = []
    for v in versiones:
        if not v.pide_30_dias:
            continue
        avisada = primera_publicacion(v) or dia
        primer_dia = avisada + timedelta(days=DIAS_DE_AVISO)
        if v.desde < primer_dia:
            consejo = (
                "Ya empezó: no muevas su `desde`. El historial de despliegues no la tiene con "
                "ese aviso: que lo mire una sesión."
                if v.desde <= dia
                else f"Mueve su `desde` en docs/legal/{CARPETA_DE_VERSIONES}/{INDICE} al "
                f"{primer_dia.isoformat()} o después y vuelve a desplegar."
            )
            salida.append(
                f"{v.texto} {v.version}: empieza el {v.desde.isoformat()} y se avisa desde el "
                f"{avisada.isoformat()}: son menos de {DIAS_DE_AVISO} días. {consejo}"
            )
    return salida
