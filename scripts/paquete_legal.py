"""Arma en Word los textos legales de `docs/legal/` para quien los revise (T-4.101).

    uv run python scripts/paquete_legal.py --salida <carpeta> [--datos <archivo.json>]

Escribe `carta-paquete-legal.docx`, con todo, y un Word por documento. Sin `--datos` los marcadores
(`[NOMBRE DEL RESPONSABLE]`…) salen resaltados y cada Word empieza con la lista de los que le faltan,
para llenarlos ahí mismo. Con `--datos`, un JSON `{"DOMICILIO": "…"}` los llena.

**El repositorio es público**: ni los datos ni los Word entran en él. El script se niega si alguno de
los dos queda dentro, y nunca imprime un valor. Lee sólo el Markdown que usan esos textos; con algo
que no conoce se detiene y dice la línea, en vez de escribir un documento al que le falta un pedazo.

Sale con 0 si escribió el paquete y con 2 si algo no vale.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path

from docx import Document
from docx.document import Document as Documento
from docx.enum.table import WD_ROW_HEIGHT_RULE
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_COLOR_INDEX
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from docx.text.paragraph import Paragraph
from docx.text.run import Run

RAIZ = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Texto:
    archivo: str  # el nombre del Word
    titulo: str
    fuente: str  # el `.md`, desde la raíz del repositorio


TEXTOS = (
    Texto("1-hoja-para-revisar", "Hoja para quien revise", "docs/legal/hoja-para-revisar.md"),
    Texto("2-aviso-de-privacidad", "Aviso de privacidad", "docs/legal/aviso-de-privacidad.md"),
    Texto(
        "3-aviso-corto-comensal",
        "Aviso corto para quien come",
        "docs/legal/aviso-corto-comensal.md",
    ),
    Texto("4-aviso-del-personal", "Aviso para el personal", "docs/legal/aviso-del-personal.md"),
    Texto("5-aviso-del-dueno", "Aviso corto para el dueño", "docs/legal/aviso-del-dueno.md"),
    Texto("6-terminos", "Términos para restaurantes", "docs/legal/terminos.md"),
    Texto(
        "7-condiciones-del-comensal",
        "Condiciones para quien come",
        "docs/legal/condiciones-del-comensal.md",
    ),
    Texto("8-acuerdo-de-piloto", "Acuerdo de piloto", "docs/piloto/acuerdo.md"),
    Texto(
        "9-que-exige-la-ley",
        "Qué le exige la ley a Carta: fuentes",
        "docs/research/2026-12-26-marco-legal-de-carta.md",
    ),
    Texto("10-acerca-de-carta", "Acerca de Carta", "docs/legal/acerca.md"),
    Texto(
        "11-frases-de-las-pantallas",
        "Frases de las pantallas",
        "docs/legal/frases-de-las-pantallas.md",
    ),
)
PAQUETE = "carta-paquete-legal"
VINO = RGBColor(0x4F, 0x17, 0x28)
FONDO_ENCABEZADO = "F3ECE2"
ANCHO_UTIL_CM = 21.59 - 2 * 2.3  # hoja carta, menos los márgenes

MARCADOR = re.compile(r"\[([A-ZÁÉÍÓÚÑ]+(?: [A-ZÁÉÍÓÚÑ]+)*)\](?!\()")
MARCADOR_ENTERO = re.compile(r"(\[[A-ZÁÉÍÓÚÑ]+(?: [A-ZÁÉÍÓÚÑ]+)*\](?!\())")
EN_LINEA = re.compile(
    r"\*\*(?P<negrita>.+?)\*\*|\[(?P<enlace>[^\]]+)\]\((?P<destino>[^)\s]+)\)|`(?P<codigo>[^`]+)`"
)
SEPARADOR = re.compile(r"\|(?:\s*:?-+:?\s*\|)+")
SIN_SOPORTE = re.compile(r"^(?:```|~~~|#{4,}\s|\s+[-*]\s|\s+\d+\.\s|!\[|<|\*\s|---+$)")


class ErrorPaquete(Exception):
    """Algo no vale; el mensaje se le enseña a quien corre el script."""


# ── El Markdown ─────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Bloque:
    tipo: str  # titulo, parrafo, vineta, numero, cita o tabla
    texto: str = ""
    nivel: int = 0  # del título; en `numero`, 1 si empieza una lista
    filas: tuple[tuple[str, ...], ...] = ()


def celdas(linea: str) -> tuple[str, ...]:
    return tuple(c.strip() for c in linea.strip().strip("|").split("|"))


def leer_bloques(markdown: str, nombre: str) -> Iterator[Bloque]:
    lineas = markdown.splitlines()
    i = 0
    esperado = 1  # el número que sigue en la lista abierta
    while i < len(lineas):
        linea = lineas[i].rstrip()
        i += 1
        if not linea:
            continue
        if SIN_SOPORTE.match(linea):
            raise ErrorPaquete(f"{nombre}, línea {i}: el script no sabe escribir «{linea[:40]}»")
        numero = re.match(r"(\d+)\.\s+(.*)", linea)
        if numero:
            # Los textos se citan por número: uno saltado en el `.md` saldría distinto en Word.
            if int(numero[1]) == 1:
                esperado = 1
            elif int(numero[1]) != esperado:
                raise ErrorPaquete(f"{nombre}, línea {i}: se esperaba el punto {esperado}")
            yield Bloque("numero", numero[2], nivel=1 if esperado == 1 else 0)
            esperado += 1
            continue
        esperado = 1
        titulo = re.match(r"(#{1,3})\s+(.*)", linea)
        if titulo:
            yield Bloque("titulo", titulo[2], nivel=len(titulo[1]))
        elif linea.startswith("- "):
            yield Bloque("vineta", linea[2:].strip())
        elif linea.startswith(">"):
            if texto := linea[1:].strip():
                yield Bloque("cita", texto)
        elif linea.startswith("|"):
            tabla = [linea]
            while i < len(lineas) and lineas[i].startswith("|"):
                tabla.append(lineas[i].rstrip())
                i += 1
            if len(tabla) < 3 or not SEPARADOR.fullmatch(tabla[1]):
                raise ErrorPaquete(f"{nombre}, línea {i}: una tabla sin encabezado o sin filas")
            filas = tuple(celdas(f) for k, f in enumerate(tabla) if k != 1)
            if len({len(f) for f in filas}) != 1:
                raise ErrorPaquete(f"{nombre}, línea {i}: una fila con otro número de columnas")
            yield Bloque("tabla", filas=filas)
        else:
            yield Bloque("parrafo", linea)


# ── El Word ─────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Formato:
    negrita: bool = False
    tamano: float | None = None  # en puntos; sin él, el del párrafo

    def poner(self, corrida: Run) -> None:
        corrida.bold = self.negrita or None
        corrida.font.size = Pt(self.tamano) if self.tamano else None


def marca(texto: Texto) -> str:
    return "t" + texto.archivo.replace("-", "_")


class Escritor:
    """Escribe los bloques de uno o varios textos en un documento."""

    def __init__(self, *, junto: bool) -> None:
        self.junto = junto  # todos en un Word: los enlaces entre textos llevan a su página
        self.doc: Documento = Document()
        self._marcas = 0
        self._lista = 0
        self._estilos()

    def _estilos(self) -> None:
        seccion = self.doc.sections[0]
        seccion.page_width, seccion.page_height = Cm(21.59), Cm(27.94)
        seccion.left_margin = seccion.right_margin = Cm(2.3)
        seccion.top_margin, seccion.bottom_margin = Cm(2.2), Cm(2.0)
        estilos = self.doc.styles
        normal = estilos["Normal"]
        normal.font.name, normal.font.size = "Calibri", Pt(11)
        normal.paragraph_format.space_after = Pt(6)
        normal.paragraph_format.line_spacing = 1.1
        idioma = OxmlElement("w:lang")
        idioma.set(qn("w:val"), "es-MX")
        normal.element.get_or_add_rPr().append(idioma)
        for nivel, tamano, antes in ((1, 20, 0), (2, 14, 14), (3, 11.5, 10)):
            estilo = estilos[f"Heading {nivel}"]
            estilo.font.name, estilo.font.size, estilo.font.bold = "Calibri", Pt(tamano), True
            estilo.font.color.rgb = VINO
            fuentes = estilo.element.get_or_add_rPr().get_or_add_rFonts()
            for tema in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
                fuentes.attrib.pop(qn(f"w:{tema}"), None)
            estilo.paragraph_format.space_before = Pt(antes)
            estilo.paragraph_format.space_after = Pt(6 if nivel < 3 else 3)
            estilo.paragraph_format.keep_with_next = True
        for nombre in ("List Bullet", "List Number"):
            estilos[nombre].paragraph_format.space_after = Pt(3)
        propiedades = self.doc.core_properties
        propiedades.author, propiedades.last_modified_by = "Carta", "Carta"
        propiedades.comments, propiedades.language = "", "es-MX"

    def pie(self, titulo: str) -> None:
        self.doc.core_properties.title = titulo
        parrafo = self.doc.sections[0].footer.paragraphs[0]
        parrafo.alignment = WD_ALIGN_PARAGRAPH.CENTER
        for parte in (f"{titulo} · Página ", "PAGE", " de ", "NUMPAGES"):
            if parte.isupper():
                campo = OxmlElement("w:fldSimple")
                campo.set(qn("w:instr"), parte)
                parrafo._p.append(campo)
                corrida = Run(OxmlElement("w:r"), parrafo)
                corrida.text = "1"
                campo.append(corrida._r)
            else:
                corrida = parrafo.add_run(parte)
            corrida.font.size = Pt(9)
            corrida.font.color.rgb = RGBColor(0x66, 0x66, 0x66)

    def portada(self) -> None:
        self.doc.add_heading("Textos legales de Carta, para revisar", level=1)
        self.escribir_en(self.doc.add_paragraph(), f"Armado el {date.today():%d/%m/%Y}.")
        self.escribir_en(
            self.doc.add_paragraph(),
            "**Esto no es asesoría legal.** Los textos los escribió un agente de inteligencia "
            "artificial. No se publican ni se firman hasta que una persona de legal los revise. "
            "Lo que falta lo llena quien opera Carta o el restaurante.",
        )
        self.escribir_en(self.doc.add_paragraph(), "Conviene empezar por la hoja, que es corta.")
        for texto in TEXTOS:
            parrafo = self.doc.add_paragraph(style="List Number")
            self._enlace(parrafo, texto.titulo, ancla=marca(texto))

    def lista_de_faltantes(self, faltan: Sequence[str]) -> None:
        """Los nombres van sin corchetes: así «Reemplazar todo» no cambia también la lista."""
        if not faltan:
            return
        filas = [("**Falta llenar**",), *((nombre,) for nombre in faltan)]
        self._tabla(tuple(filas), en_blanco=False)
        self.escribir_en(
            self.doc.add_paragraph(),
            "Van entre corchetes y resaltados. En Word, Buscar y reemplazar los llena todos de una "
            "vez: busca el nombre con sus corchetes. Al terminar, borra esta lista.",
        )

    def agregar(self, texto: Texto, bloques: Sequence[Bloque]) -> None:
        for bloque, siguiente in zip(bloques, [*bloques[1:], None], strict=True):
            if bloque.tipo == "titulo":
                parrafo = self.doc.add_heading(level=bloque.nivel)
                if bloque.nivel == 1:
                    parrafo.paragraph_format.page_break_before = self.junto
                    self._marcar(parrafo, marca(texto))
                self.escribir_en(parrafo, bloque.texto)
            elif bloque.tipo == "tabla":
                self._tabla(bloque.filas)
            elif bloque.tipo == "vineta":
                self.escribir_en(self.doc.add_paragraph(style="List Bullet"), bloque.texto)
            elif bloque.tipo == "numero":
                parrafo = self.doc.add_paragraph(style="List Number")
                if bloque.nivel == 1:
                    self._lista = self._nueva_lista()
                numeracion = parrafo._p.get_or_add_pPr().get_or_add_numPr()
                numeracion.get_or_add_ilvl().val = 0
                numeracion.get_or_add_numId().val = self._lista
                self.escribir_en(parrafo, bloque.texto)
            else:
                parrafo = self.doc.add_paragraph()
                if bloque.tipo == "cita":
                    parrafo.paragraph_format.left_indent = Cm(0.8)
                if siguiente and siguiente.tipo == "tabla":
                    parrafo.paragraph_format.keep_with_next = True
                self.escribir_en(parrafo, bloque.texto)

    def escribir_en(self, parrafo: Paragraph, texto: str, formato: Formato = Formato()) -> None:
        hasta = 0
        for parte in EN_LINEA.finditer(texto):
            self._llano(parrafo, texto[hasta : parte.start()], formato)
            hasta = parte.end()
            if parte["negrita"]:  # adentro puede ir un enlace o un marcador
                self.escribir_en(parrafo, parte["negrita"], replace(formato, negrita=True))
            elif parte["codigo"]:
                self._llano(parrafo, parte["codigo"], formato)
            else:
                self._destino(parrafo, parte["enlace"], parte["destino"], formato)
        self._llano(parrafo, texto[hasta:], formato)

    def _llano(self, parrafo: Paragraph, texto: str, formato: Formato) -> None:
        for k, trozo in enumerate(MARCADOR_ENTERO.split(texto)):
            if trozo:
                corrida = parrafo.add_run(trozo)
                formato.poner(corrida)
                if k % 2:  # los impares son los marcadores
                    corrida.font.highlight_color = WD_COLOR_INDEX.YELLOW

    def _destino(self, parrafo: Paragraph, texto: str, destino: str, formato: Formato) -> None:
        if destino.startswith("https://"):
            self._enlace(parrafo, texto, formato, url=destino)
            return
        nombre = destino.rpartition("/")[2]
        otro = next((t for t in TEXTOS if t.fuente.endswith(f"/{nombre}")), None)
        if otro and self.junto:
            self._enlace(parrafo, texto, formato, ancla=marca(otro))
        else:  # en un Word suelto no hay a dónde llevar: queda el nombre
            self._llano(parrafo, texto, formato)

    def _enlace(
        self,
        parrafo: Paragraph,
        texto: str,
        formato: Formato = Formato(),
        *,
        url: str | None = None,
        ancla: str | None = None,
    ) -> None:
        enlace = OxmlElement("w:hyperlink")
        if url:
            relacion = parrafo.part.relate_to(url, RELATIONSHIP_TYPE.HYPERLINK, is_external=True)
            enlace.set(qn("r:id"), relacion)
        elif ancla:
            enlace.set(qn("w:anchor"), ancla)
        parrafo._p.append(enlace)
        corrida = Run(OxmlElement("w:r"), parrafo)
        enlace.append(corrida._r)
        corrida.text = texto
        formato.poner(corrida)
        corrida.font.color.rgb, corrida.font.underline = VINO, True

    def _marcar(self, parrafo: Paragraph, nombre: str) -> None:
        self._marcas += 1
        for tipo in ("w:bookmarkStart", "w:bookmarkEnd"):
            elemento = OxmlElement(tipo)
            elemento.set(qn("w:id"), str(self._marcas))
            if tipo == "w:bookmarkStart":
                elemento.set(qn("w:name"), nombre)
            parrafo._p.append(elemento)

    def _nueva_lista(self) -> int:
        """Una numeración propia que empieza en 1; sin ella, Word sigue la cuenta del texto anterior."""
        estilo = self.doc.styles["List Number"].element
        de_estilo = estilo.pPr.numPr.numId.val
        numeracion = self.doc.part.numbering_part.element
        abstracta = next(n.abstractNumId.val for n in numeracion.num_lst if n.numId == de_estilo)
        nueva = numeracion.add_num(abstracta)
        nueva.add_lvlOverride(ilvl=0).add_startOverride(1)
        return int(nueva.numId)

    def _tabla(self, filas: tuple[tuple[str, ...], ...], *, en_blanco: bool = True) -> None:
        anchos = repartir_ancho(filas)
        tabla = self.doc.add_table(rows=0, cols=len(filas[0]), style="Table Grid")
        tabla.autofit = False
        for ancho, columna in zip(anchos, tabla.columns, strict=True):
            columna.width = Cm(ancho)
        for k, fila in enumerate(filas):
            renglon = tabla.add_row()
            propiedades = renglon._tr.get_or_add_trPr()
            propiedades.append(OxmlElement("w:cantSplit"))
            if k == 0:
                propiedades.append(OxmlElement("w:tblHeader"))
            if any(c == "Firma:" for c in fila):
                renglon.height, renglon.height_rule = Cm(2.4), WD_ROW_HEIGHT_RULE.AT_LEAST
            for ancho, celda, texto in zip(anchos, renglon.cells, fila, strict=True):
                celda.width = Cm(ancho)
                parrafo = celda.paragraphs[0]
                parrafo.paragraph_format.space_after = Pt(2)
                parrafo.paragraph_format.line_spacing = 1.0
                # Una tabla corta, como la de las firmas, no se parte entre dos páginas.
                parrafo.paragraph_format.keep_with_next = len(filas) <= 4 and k < len(filas) - 1
                if k == 0:
                    sombra = OxmlElement("w:shd")
                    sombra.set(qn("w:val"), "clear")
                    sombra.set(qn("w:color"), "auto")
                    sombra.set(qn("w:fill"), FONDO_ENCABEZADO)
                    celda._tc.get_or_add_tcPr().append(sombra)
                self.escribir_en(parrafo, texto, Formato(negrita=k == 0, tamano=9.5))
        if en_blanco:
            self.doc.add_paragraph().paragraph_format.space_after = Pt(4)


def visible(texto: str) -> str:
    """Lo que se lee, sin los signos del Markdown ni la dirección de los enlaces."""
    return EN_LINEA.sub(
        lambda p: visible(p["negrita"]) if p["negrita"] else p["enlace"] or p["codigo"], texto
    )


def repartir_ancho(filas: tuple[tuple[str, ...], ...]) -> list[float]:
    """Centímetros por columna: nunca menos que su palabra más larga, y lo demás según su texto."""
    columnas = [[visible(c) for c in columna] for columna in zip(*filas, strict=True)]
    minimos = [
        0.7 + 0.2 * max((len(p) for c in columna for p in c.split()), default=1)
        for columna in columnas
    ]
    sobra = ANCHO_UTIL_CM - sum(minimos)
    if sobra < 0:
        return [m * ANCHO_UTIL_CM / sum(minimos) for m in minimos]
    # La raíz evita que una columna con mucho texto deje a las demás en tiras.
    pesos = [(sum(map(len, columna)) / len(columna)) ** 0.7 for columna in columnas]
    return [m + sobra * p / sum(pesos) for m, p in zip(minimos, pesos, strict=True)]


# ── Los datos y la salida ───────────────────────────────────────────────────────────────────────


def fuera_del_repositorio(ruta: Path, que: str) -> Path:
    absoluta = ruta.expanduser().resolve()
    if absoluta.is_relative_to(RAIZ):
        raise ErrorPaquete(f"{que} tiene que estar fuera del repositorio, que es público")
    return absoluta


def leer_datos(ruta: Path, marcadores: set[str]) -> dict[str, str]:
    """Los errores nombran el marcador, nunca lo que trae."""
    try:
        datos = json.loads(ruta.read_text(encoding="utf-8-sig"))
    except OSError as error:
        raise ErrorPaquete("no se pudo leer el archivo de datos") from error
    except ValueError:
        raise ErrorPaquete("el archivo de datos no es JSON") from None
    if not isinstance(datos, dict):
        raise ErrorPaquete('el archivo de datos debe ser {"MARCADOR": "valor"}')
    if sobran := sorted(set(datos) - marcadores):
        raise ErrorPaquete(f"ningún texto usa: {', '.join(sobran)}")
    limpios: dict[str, str] = {}
    for clave, valor in datos.items():
        if not isinstance(valor, str) or not valor.strip() or re.search(r"[\n\r|\[\]*`]", valor):
            raise ErrorPaquete(f"«{clave}» debe ser un renglón de texto, sin | [ ] * ni `")
        limpios[clave] = valor.strip()
    return limpios


def armar(salida: Path, datos: Path | None = None) -> tuple[list[Path], set[str]]:
    """Escribe el paquete; devuelve los archivos y los marcadores que quedaron sin llenar."""
    salida = fuera_del_repositorio(salida, "la salida")
    fuentes = {t: (RAIZ / t.fuente).read_text(encoding="utf-8") for t in TEXTOS}
    marcadores = {m for f in fuentes.values() for m in MARCADOR.findall(f)}
    valores = (
        leer_datos(fuera_del_repositorio(datos, "el archivo de datos"), marcadores) if datos else {}
    )
    bloques = {
        t: list(leer_bloques(MARCADOR.sub(lambda m: valores.get(m[1], m[0]), f), t.fuente))
        for t, f in fuentes.items()
    }
    salida.mkdir(parents=True, exist_ok=True)
    escritos: list[Path] = []

    def guardar(escritor: Escritor, nombre: str) -> None:
        ruta = salida / f"{nombre}.docx"
        escritor.doc.save(str(ruta))
        escritos.append(ruta)

    paquete = Escritor(junto=True)
    paquete.pie("Textos legales de Carta")
    paquete.portada()
    paquete.lista_de_faltantes(sorted(marcadores - set(valores)))
    for texto in TEXTOS:
        paquete.agregar(texto, bloques[texto])
    guardar(paquete, PAQUETE)
    for texto in TEXTOS:
        suelto = Escritor(junto=False)
        suelto.pie(texto.titulo)
        suyos = {m for m in MARCADOR.findall(fuentes[texto])}
        suelto.lista_de_faltantes(sorted(suyos - set(valores)))
        suelto.agregar(texto, bloques[texto])
        guardar(suelto, texto.archivo)
    return escritos, marcadores - set(valores)


def main(argumentos: Sequence[str] | None = None) -> int:
    lector = argparse.ArgumentParser(description="Arma en Word los textos legales de Carta.")
    lector.add_argument("--salida", type=Path, required=True, help="carpeta fuera del repositorio")
    lector.add_argument("--datos", type=Path, help="JSON con los marcadores, fuera del repositorio")
    opciones = lector.parse_args(argumentos)
    try:
        escritos, faltan = armar(opciones.salida, opciones.datos)
    except ErrorPaquete as error:
        print(f"No se armó: {error}.", file=sys.stderr)
        return 2
    print(f"{len(escritos)} archivos en {escritos[0].parent}")
    if faltan:
        print(f"Marcadores sin llenar, resaltados: {', '.join(sorted(faltan))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
