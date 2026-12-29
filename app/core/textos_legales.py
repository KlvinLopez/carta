"""El motor de los textos legales (ADR-027): una fuente, tres datos y un interruptor.

Los textos salen de `docs/legal/`, los mismos archivos que lee legal y que arman el Word. Aquí se
decide si están **publicados** y se leen con los datos en su lugar. No importa FastAPI: lo usan las
rutas de los textos (`GET /p/textos`, `GET /admin/textos`) y las páginas.

**Publicados** = interruptor encendido, los tres datos válidos y todos los textos con una versión
que ya llegó a su fecha y se puede leer. Fuera de producción basta con que esté congelada: sale la
primera que va a empezar, con su número y su fecha, que es la que alguien puede aceptar ahí. Sin
ninguna congelada sale la copia de trabajo, `en_revision`. Nada de esto impide arrancar; si el interruptor está puesto y
falta algo, sale una línea con su nombre, nunca con un valor: al arrancar (`registrar_estado`) y la
primera vez de cada día que se mira y no salen, porque una versión que empieza hoy los puede apagar
sin que nada reinicie.

Los archivos se leen una vez por proceso; la versión vigente se decide en cada petición con la fecha.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from functools import cached_property, lru_cache
from pathlib import Path

from app.core import versiones_legales as versiones_
from app.core.config import Settings
from app.core.datos_legales import INTERRUPTOR, datos_de_carta, encendido
from app.core.markdown_legal import Armador, Elemento, Enlace, ErrorTexto, Parrafo, Trozos
from app.core.versiones_legales import TEXTOS, Version

log = logging.getLogger("carta.textos")

RAIZ_LEGAL = Path(__file__).resolve().parents[2] / "docs" / "legal"
FRASES_DE_LAS_PANTALLAS = "frases-de-las-pantallas"
# Las frases que Carta pone junto a un botón, un aviso o un correo: su nombre en el código y el
# título que la lleva en `docs/legal/frases-de-las-pantallas.md`. La lista es cerrada: un título que
# no esté aquí, o uno de aquí que no esté en el archivo, pone una prueba en rojo.
FRASES = {
    "al_unirse": "Junto al botón para unirse a una mesa",
    "bajo_la_nota": "Bajo la nota para la cocina",
    "acepto_al_crear": "Junto al botón «Acepto y sigo», al crear un restaurante",
    "falta_aceptar": "En el panel, si el restaurante todavía no acepta los términos",
    "nuevos_piden_aceptarse": "En el panel, si unos términos nuevos piden aceptarse",
    "antes_de_que_cambien": "En el panel, antes de que cambien los términos",
    "cambia_un_proveedor": "En el panel, si cambia un servicio que guarda datos del personal",
    "cambio_un_proveedor": "En el panel, si ese cambio fue urgente y ya se hizo",
    "uso_nuevo": "En el panel, antes de usar los datos para algo nuevo",
    "personal_corto_sin_domicilio": (
        "En el aviso corto del personal, si el restaurante no escribió su domicilio"
    ),
    "personal_sin_domicilio": (
        "En el aviso completo del personal, sección 1, si no escribió su domicilio"
    ),
    "personal_sin_correo": (
        "En el aviso completo del personal, sección 7, si no escribió su correo"
    ),
    "version_por_venir": "Al principio de una versión que todavía no vale",
    "version_anterior": "Al principio de una versión anterior",
    "anterior_sin_nombre": "En una versión anterior, en lugar del nombre",
    "anterior_sin_domicilio": "En una versión anterior, en lugar del domicilio",
    "anterior_sin_lugar": "En una versión anterior, en lugar de la ciudad y el estado",
    "personal_sin_restaurante": (
        "En la página del aviso del personal, en lugar del nombre del restaurante"
    ),
    "junto_al_reclamo": (
        "En la página para reclamar una foto, junto al botón «Escribir el reclamo»"
    ),
    "junto_a_la_respuesta": (
        "En la página para reclamar una foto, junto al botón «Escribir la respuesta»"
    ),
    "correo_de_reclamo": "Correo ya escrito para reclamar una foto o un texto",
    "correo_de_respuesta": "Correo ya escrito para que el restaurante conteste un reclamo",
    "correo_de_cambio": "Correo para cada dueño, 30 días antes de que cambien los términos",
    "se_conserva_la_aceptacion": (
        "En la respuesta a un dueño que pidió quitar sus datos, si aceptó los términos"
    ),
}
# Las que van en un renglón de una pantalla o de una página: un párrafo cada una.
FRASES_DE_UN_PARRAFO = (
    "al_unirse",
    "bajo_la_nota",
    "acepto_al_crear",
    "anterior_sin_nombre",
    "anterior_sin_domicilio",
    "anterior_sin_lugar",
    "personal_sin_restaurante",
    "se_conserva_la_aceptacion",
)
# Con qué se prueba, antes de publicar, que las demás frases se pueden leer.
_DATOS_DE_PRUEBA = {
    marcador: "-"
    for marcador in (
        "NOMBRE DEL RESTAURANTE",
        "DOMICILIO DEL RESTAURANTE",
        "CORREO DEL RESTAURANTE",
    )
}
_RELLENOS_DE_PRUEBA = {
    llave: "-" for llave in ("día del cambio", "qué cambia", "primer día", "último día", "página")
}
# Lo que se lee donde iría la fecha de un texto en revisión.
SIN_FECHA = "sin fecha"
_MESES = (
    "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre"
).split()


def fecha_larga(dia: date) -> str:
    """«8 de febrero de 2027»."""
    return f"{dia.day} de {_MESES[dia.month - 1]} de {dia.year}"


@dataclass(frozen=True)
class Documento:
    """Un texto tal como está escrito, con la versión que le toca."""

    texto: str
    version: int
    desde: date | None  # `None`: copia de trabajo, en revisión
    markdown: str

    @property
    def en_revision(self) -> bool:
        return self.desde is None


class Biblioteca:
    """Los archivos de una carpeta de textos, leídos una vez."""

    def __init__(self, carpeta: Path) -> None:
        self.carpeta = carpeta
        self._archivos: dict[str, str] = {}

    def leer(self, relativo: str) -> str:
        if relativo not in self._archivos:
            self._archivos[relativo] = (self.carpeta / relativo).read_text(encoding="utf-8")
        return self._archivos[relativo]

    @cached_property
    def versiones(self) -> tuple[Version, ...]:
        relativo = f"{versiones_.CARPETA_DE_VERSIONES}/{versiones_.INDICE}"
        return versiones_.leer_indice(self.leer(relativo))

    def congelado(self, version: Version) -> Documento:
        return Documento(version.texto, version.version, version.desde, self.leer(version.archivo))

    def documento(self, texto: str, dia: date, *, produccion: bool) -> Documento | None:
        """La versión que vale ese día. Sin ninguna, en producción no hay; fuera de ella sale la
        primera que va a empezar y, si nada está congelado, la copia de trabajo."""
        if version := versiones_.vigente(self.versiones, texto, dia):
            return self.congelado(version)
        if produccion:
            return None
        if version := versiones_.primera_en_empezar(self.versiones, texto, dia):
            return self.congelado(version)
        return Documento(texto, 1, None, self.leer(f"{texto}.md"))


@lru_cache(maxsize=4)
def biblioteca(carpeta: Path) -> Biblioteca:
    return Biblioteca(carpeta)


def secciones_de_frases(markdown: str) -> dict[str, str]:
    """Lo que hay bajo cada título `##` del archivo de frases."""
    secciones: dict[str, list[str]] = {}
    actual: list[str] | None = None
    for linea in markdown.splitlines():
        if linea.startswith("## "):
            titulo = linea[3:].strip()
            if titulo in secciones:
                raise ErrorTexto(f"{FRASES_DE_LAS_PANTALLAS}: el título «{titulo}» está dos veces")
            actual = secciones[titulo] = []
        elif actual is not None:
            actual.append(linea)
    return {titulo: "\n".join(lineas).strip() for titulo, lineas in secciones.items()}


def armar(documento: Documento, datos: Mapping[str, str]) -> tuple[Elemento, ...]:
    """El texto entero con sus datos; la fecha es la de su versión."""
    fecha = fecha_larga(documento.desde) if documento.desde else SIN_FECHA
    armador = Armador({**datos, "FECHA DE PUBLICACIÓN": fecha})
    return armador.leer(documento.markdown, documento.texto)


def armar_frase(
    frases: Documento,
    clave: str,
    datos: Mapping[str, str],
    rellenos: Mapping[str, str | Enlace] | None = None,
) -> tuple[Elemento, ...]:
    """Una frase de `FRASES`, con los datos del restaurante que le toquen y sus llaves llenas."""
    titulo = FRASES[clave]
    escrito = secciones_de_frases(frases.markdown).get(titulo)
    if not escrito:
        raise ErrorTexto(f"{FRASES_DE_LAS_PANTALLAS}: falta el título «{titulo}»")
    return Armador(datos, rellenos).leer(escrito, FRASES_DE_LAS_PANTALLAS)


def un_parrafo(elementos: tuple[Elemento, ...], titulo: str = "esa frase") -> Trozos:
    """Los trozos de una frase que va en un renglón de una pantalla."""
    if len(elementos) == 1 and isinstance(elementos[0], Parrafo):
        return elementos[0].trozos
    raise ErrorTexto(f"{FRASES_DE_LAS_PANTALLAS}: «{titulo}» debe ser un solo párrafo")


@dataclass(frozen=True, eq=False)  # se compara por identidad: sirve de clave de una caché
class Publicacion:
    """Cómo están los textos un día. Sin `publicados`, `datos` y `documentos` van vacíos."""

    publicados: bool
    motivos: tuple[str, ...]  # qué falta, por su nombre; nunca un valor
    # Fuera del `repr`: una traza o un fallo de prueba no los escribe.
    datos: Mapping[str, str] = field(repr=False)
    documentos: Mapping[str, Documento] = field(repr=False)

    @property
    def en_revision(self) -> bool:
        return any(d.en_revision for d in self.documentos.values())

    def texto(self, nombre: str, datos: Mapping[str, str] | None = None) -> tuple[Elemento, ...]:
        """Un texto entero. `datos` son los del restaurante, si ese texto los lleva."""
        return armar(self.documentos[nombre], {**self.datos, **(datos or {})})

    def frase(
        self,
        clave: str,
        datos: Mapping[str, str] | None = None,
        rellenos: Mapping[str, str | Enlace] | None = None,
    ) -> tuple[Elemento, ...]:
        return armar_frase(
            self.documentos[FRASES_DE_LAS_PANTALLAS],
            clave,
            {**self.datos, **(datos or {})},
            rellenos,
        )


def _sin_publicar(*motivos: str) -> Publicacion:
    return Publicacion(False, motivos, {}, {})


def comprobar_texto(publicacion: Publicacion, nombre: str) -> None:
    """Lanza `ErrorTexto` si ese texto no se puede leer entero o si no se puede armar algo que lo
    lleva: una página, el aviso corto del personal o un correo ya escrito. Los datos del restaurante
    y lo que va entre llaves se prueban con un guion. El mensaje dice qué falta y en qué archivo;
    ningún dato."""
    from app.core import paginas_legales  # importa este módulo

    todos = {**publicacion.datos, **_DATOS_DE_PRUEBA}
    documento = publicacion.documentos[nombre]
    if nombre != FRASES_DE_LAS_PANTALLAS:
        armar(documento, todos)
    else:
        for clave in FRASES:
            elementos = armar_frase(documento, clave, todos, _RELLENOS_DE_PRUEBA)
            if clave in FRASES_DE_UN_PARRAFO:
                un_parrafo(elementos, FRASES[clave])
    paginas_legales.comprobar(publicacion, nombre)


def comprobar_ese_dia(
    los_textos: Biblioteca, documento: Documento, dia: date, datos: Mapping[str, str]
) -> None:
    """`comprobar_texto` de una versión con los demás textos como estarán ese día: una página lleva
    también las frases, y la del reclamo, los términos."""
    demas = {t: los_textos.documento(t, dia, produccion=False) for t in TEXTOS}
    documentos = {t: d for t, d in demas.items() if d is not None}
    documentos[documento.texto] = documento
    comprobar_texto(Publicacion(True, (), datos, documentos), documento.texto)


_NO_SE_PUDO_ARMAR = "no se pudo armar"


def _comprobar(publicacion: Publicacion) -> list[str]:
    """Los textos que no se pueden leer enteros, por su nombre."""
    ilegibles = []
    for nombre in TEXTOS:
        try:
            comprobar_texto(publicacion, nombre)
        except ErrorTexto as error:
            motivo = str(error).removeprefix(f"{nombre}: ")
            ilegibles.append(f"{_NO_SE_PUDO_ARMAR} {nombre} ({motivo})")
    return ilegibles


@lru_cache(maxsize=4)
def _publicacion(
    carpeta: Path, dia: date, produccion: bool, datos: tuple[tuple[str, str], ...]
) -> Publicacion:
    los_textos = biblioteca(carpeta)
    try:
        documentos = {t: los_textos.documento(t, dia, produccion=produccion) for t in TEXTOS}
    except (ErrorTexto, UnicodeError) as error:
        # Un `OSError` no se atrapa aquí: puede ser de un momento, y esto se guarda.
        detalle = str(error) if isinstance(error, ErrorTexto) else type(error).__name__
        return _sin_publicar(f"no se pudo leer docs/legal ({detalle})")
    if sin_version := [t for t, d in documentos.items() if d is None]:
        return _sin_publicar(f"falta una versión en vigor de {', '.join(sin_version)}")
    publicacion = Publicacion(
        True, (), dict(datos), {t: d for t, d in documentos.items() if d is not None}
    )
    if ilegibles := _comprobar(publicacion):
        return _sin_publicar(*ilegibles)
    return publicacion


APAGADOS = _sin_publicar()
_ya_dicho: set[tuple[date, str]] = set()  # lo que ya salió en el registro ese día, en este proceso


def primera_vez(dia: date, que: str) -> bool:
    """Si eso no ha salido hoy en el registro. Lo que se repite en cada visita sale una vez al día."""
    if (dia, que) in _ya_dicho:
        return False
    _ya_dicho.difference_update([dicho for dicho in _ya_dicho if dicho[0] != dia])
    _ya_dicho.add((dia, que))
    return True


def publicacion(
    ajustes: Settings, dia: date | None = None, *, carpeta: Path | None = None
) -> Publicacion:
    """Cómo están los textos hoy (o `dia`). Nunca lanza. Con el interruptor apagado no lee nada."""
    if not encendido(ajustes):
        return APAGADOS
    datos, faltan, no_valen = datos_de_carta(ajustes)
    motivos = [
        *([f"falta {', '.join(faltan)}"] if faltan else []),
        *([f"no vale {', '.join(no_valen)}"] if no_valen else []),
    ]
    dia = dia or versiones_.hoy()
    try:
        resultado = _publicacion(
            carpeta or RAIZ_LEGAL,
            dia,
            ajustes.ENTORNO == "produccion",
            tuple(sorted(datos.items())),
        )
    except OSError as error:
        # Sólo el tipo: su mensaje lleva la ruta del equipo.
        resultado = _sin_publicar(f"no se pudo leer docs/legal ({type(error).__name__})")
    if motivos:
        # Con un dato de menos ningún texto se puede armar: se dice el dato, no cada texto.
        otros = [m for m in resultado.motivos if not m.startswith(_NO_SE_PUDO_ARMAR)]
        resultado = _sin_publicar(*motivos, *otros)
    if not resultado.publicados and primera_vez(dia, "sin publicar"):
        log.warning("textos legales: sin publicar; %s", "; ".join(resultado.motivos))
    return resultado


def olvidar() -> None:
    """Suelta lo leído de los archivos (las pruebas)."""
    biblioteca.cache_clear()
    _publicacion.cache_clear()
    _ya_dicho.clear()


def registrar_estado(ajustes: Settings) -> None:
    """Al arrancar: si alguien puso el interruptor y no quedaron publicados, una línea que dice qué
    falta. Sin la variable no escribe nada."""
    if ajustes.LEGAL_PUBLICAR is None:
        return
    if not encendido(ajustes):
        log.warning("textos legales: sin publicar; %s sólo vale «si»", INTERRUPTOR)
        return
    publicacion(ajustes)  # si no salen, la línea la escribe ella
