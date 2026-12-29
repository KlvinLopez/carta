"""El lector de Markdown de los textos legales (ADR-027 §2): uno solo, para el Word de
`scripts/paquete_legal.py` y para lo que se enseña en las pantallas y las páginas.

Lee sólo el Markdown que usan esos textos; con algo que no conoce lanza `ErrorTexto` diciendo el
archivo y la línea, en vez de enseñar un texto al que le falta un pedazo.

Dos pasos. `leer_bloques` parte el escrito en bloques y no mira lo de dentro (es lo que usa el Word,
que resalta los marcadores que faltan). `Armador` lee lo de dentro y **después**, ya como texto, pone
los datos en sus huecos: un domicilio con corchetes, con un salto de línea o que empieza por «2.» no
puede volverse enlace ni lista. Un hueco sin dato, un enlace a un `.md` sin página o un signo de
Markdown que no se conoce son `ErrorTexto`. Ningún mensaje de error lleva un dato: sólo nombres de
marcador, de archivo y de página.
"""

from __future__ import annotations

import html
import re
import unicodedata
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass

# Entre corchetes y en mayúsculas: lo que da una persona (quien opera Carta o el restaurante).
MARCADOR = re.compile(r"\[([A-ZÁÉÍÓÚÑ]+(?: [A-ZÁÉÍÓÚÑ]+)*)\](?!\()")
MARCADOR_ENTERO = re.compile(r"(\[[A-ZÁÉÍÓÚÑ]+(?: [A-ZÁÉÍÓÚÑ]+)*\](?!\())")
# Entre llaves: lo que Carta sabe al enseñar la frase.
LLAVE = re.compile(r"\{([^{}\n]+)\}")
EN_LINEA = re.compile(
    r"\*\*(?P<negrita>.+?)\*\*|\[(?P<enlace>[^\]]+)\]\((?P<destino>[^)\s]+)\)|`(?P<codigo>[^`]+)`"
)
SEPARADOR = re.compile(r"\|(?:\s*:?-+:?\s*\|)+")
SIN_SOPORTE = re.compile(r"^(?:```|~~~|#{4,}\s|\s+[-*]\s|\s+\d+\.\s|!\[|<|\*\s|---+$)")

# Las páginas que arma la API (T-4.113) y el texto que enseña cada una.
PAGINA_DE_UN_TEXTO = {
    "aviso-de-privacidad.md": "/privacidad",
    "aviso-del-personal.md": "/privacidad/personal",
    "condiciones-del-comensal.md": "/terminos#comensal",
    "terminos.md": "/terminos#restaurantes",
    "acerca.md": "/acerca",
}
# Las que se pueden nombrar escritas, «carta.cooking/…».
PAGINAS = frozenset(
    {"/privacidad", "/privacidad/personal", "/terminos", "/acerca", "/derechos-de-autor"}
)

# Lo que se sustituye o se convierte en enlace dentro de un texto llano.
_HUECO = re.compile(
    rf"(?P<marcador>{MARCADOR.pattern})|(?P<llave>{LLAVE.pattern})"
    r"|(?P<sitio>(?<![\w@./-])carta\.cooking(?P<ruta>(?:/[a-z0-9]+(?:-[a-z0-9]+)*)+))"
)
# Lo que, sobrando en un texto llano, es Markdown que el lector no conoce (o mal escrito): énfasis
# con asteriscos o guiones bajos sueltos, tachado, imágenes, enlaces a medias, HTML y corchetes o
# llaves que no son un hueco. `carta_invitado` no lo es: el guion bajo va dentro de la palabra.
_DESCONOCIDO = re.compile(
    r"\*|`|~~|!\[|[\[\]{}]|</?[A-Za-z!]|(?<![^\W_])_(?=[^\s_])|(?<=[^\s_])_(?![^\W_])"
)


class ErrorTexto(Exception):
    """Un texto que no se puede enseñar; el mensaje no lleva ningún dato."""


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
            raise ErrorTexto(f"{nombre}, línea {i}: el lector no sabe escribir «{linea[:40]}»")
        numero = re.match(r"(\d+)\.\s+(.*)", linea)
        if numero:
            # Los textos se citan por número: uno saltado en el `.md` saldría distinto al leerlo.
            if int(numero[1]) == 1:
                esperado = 1
            elif int(numero[1]) != esperado:
                raise ErrorTexto(f"{nombre}, línea {i}: se esperaba el punto {esperado}")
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
                raise ErrorTexto(f"{nombre}, línea {i}: una tabla sin encabezado o sin filas")
            filas = tuple(celdas(f) for k, f in enumerate(tabla) if k != 1)
            if len({len(f) for f in filas}) != 1:
                raise ErrorTexto(f"{nombre}, línea {i}: una fila con otro número de columnas")
            yield Bloque("tabla", filas=filas)
        else:
            yield Bloque("parrafo", linea)


def visible(texto: str) -> str:
    """Lo que se lee, sin los signos del Markdown ni la dirección de los enlaces."""
    return EN_LINEA.sub(
        lambda p: visible(p["negrita"]) if p["negrita"] else p["enlace"] or p["codigo"], texto
    )


def un_renglon(valor: str) -> str:
    """Un dato que da una persona, en un solo renglón: los saltos se vuelven comas y los
    caracteres de control y de formato invisible desaparecen."""
    partes = []
    for linea in valor.splitlines():
        limpia = "".join(
            " " if unicodedata.category(c) == "Cc" else c
            for c in linea
            if unicodedata.category(c) != "Cf"
        )
        if limpia := " ".join(limpia.split()).strip(" ,"):
            partes.append(limpia)
    return ", ".join(partes)


# ── Lo de dentro de cada bloque, con los datos en su lugar ──────────────────────────────────────


@dataclass(frozen=True)
class Trozo:
    """Un tramo de texto con un mismo formato."""

    texto: str
    negrita: bool = False
    enlace: str | None = None


@dataclass(frozen=True)
class Enlace:
    """Un hueco que se llena con un enlace (`{página}`)."""

    texto: str
    destino: str


Trozos = tuple[Trozo, ...]


@dataclass(frozen=True)
class Titulo:
    nivel: int
    trozos: Trozos


@dataclass(frozen=True)
class Parrafo:
    trozos: Trozos


@dataclass(frozen=True)
class Cita:
    trozos: Trozos


@dataclass(frozen=True)
class Lista:
    ordenada: bool
    elementos: tuple[Trozos, ...]


@dataclass(frozen=True)
class Tabla:
    encabezado: tuple[Trozos, ...]
    filas: tuple[tuple[Trozos, ...], ...]


Elemento = Titulo | Parrafo | Cita | Lista | Tabla


class Armador:
    """Lee un texto y pone los datos en sus huecos.

    `datos` llena los `[MARCADORES]` y `rellenos` las `{llaves}`; los dos entran como texto, sin
    volver a leerse como Markdown."""

    def __init__(
        self,
        datos: Mapping[str, str],
        rellenos: Mapping[str, str | Enlace] | None = None,
    ) -> None:
        self.datos = datos
        self.rellenos = rellenos or {}

    def bloques(self, bloques: Sequence[Bloque], nombre: str) -> tuple[Elemento, ...]:
        salida: list[Elemento] = []
        for bloque in bloques:
            if bloque.tipo in ("vineta", "numero"):
                ordenada = bloque.tipo == "numero"
                trozos = self.trozos(bloque.texto, nombre)
                anterior = salida[-1] if salida else None
                if (
                    isinstance(anterior, Lista)
                    and anterior.ordenada is ordenada
                    and not (ordenada and bloque.nivel == 1)
                ):
                    salida[-1] = Lista(ordenada, (*anterior.elementos, trozos))
                else:
                    salida.append(Lista(ordenada, (trozos,)))
            elif bloque.tipo == "tabla":
                filas = tuple(tuple(self.trozos(c, nombre) for c in fila) for fila in bloque.filas)
                salida.append(Tabla(filas[0], filas[1:]))
            elif bloque.tipo == "titulo":
                salida.append(Titulo(bloque.nivel, self.trozos(bloque.texto, nombre)))
            elif bloque.tipo == "cita":
                salida.append(Cita(self.trozos(bloque.texto, nombre)))
            else:
                salida.append(Parrafo(self.trozos(bloque.texto, nombre)))
        return tuple(salida)

    def leer(self, markdown: str, nombre: str) -> tuple[Elemento, ...]:
        return self.bloques(list(leer_bloques(markdown, nombre)), nombre)

    def trozos(self, texto: str, nombre: str) -> Trozos:
        salida: list[Trozo] = []
        for trozo in self._en_linea(texto, nombre, negrita=False):
            anterior = salida[-1] if salida else None
            if anterior and (anterior.negrita, anterior.enlace) == (trozo.negrita, trozo.enlace):
                salida[-1] = Trozo(anterior.texto + trozo.texto, trozo.negrita, trozo.enlace)
            else:
                salida.append(trozo)
        return tuple(salida)

    def _en_linea(self, texto: str, nombre: str, *, negrita: bool) -> Iterator[Trozo]:
        hasta = 0
        for parte in EN_LINEA.finditer(texto):
            yield from self._llano(texto[hasta : parte.start()], nombre, negrita=negrita)
            hasta = parte.end()
            if parte["negrita"]:  # adentro puede ir un enlace o un hueco
                yield from self._en_linea(parte["negrita"], nombre, negrita=True)
            elif parte["codigo"]:
                yield Trozo(parte["codigo"], negrita)
            else:
                destino = self._destino(parte["destino"], nombre)
                for trozo in self._llano(parte["enlace"], nombre, negrita=negrita, enlazar=False):
                    yield Trozo(trozo.texto, negrita, destino)
        yield from self._llano(texto[hasta:], nombre, negrita=negrita)

    def _llano(
        self, texto: str, nombre: str, *, negrita: bool, enlazar: bool = True
    ) -> Iterator[Trozo]:
        hasta = 0
        for hueco in _HUECO.finditer(texto):
            yield from self._escrito(texto[hasta : hueco.start()], nombre, negrita)
            hasta = hueco.end()
            if hueco["sitio"]:
                if hueco["ruta"] not in PAGINAS:
                    raise ErrorTexto(f"{nombre}: no hay página «{hueco['ruta']}»")
                yield Trozo(hueco["sitio"], negrita, hueco["ruta"] if enlazar else None)
            elif hueco["marcador"]:
                yield Trozo(self._dato(hueco["marcador"][1:-1], nombre), negrita)
            else:
                yield self._relleno(hueco["llave"][1:-1], nombre, negrita)
        yield from self._escrito(texto[hasta:], nombre, negrita)

    def _escrito(self, texto: str, nombre: str, negrita: bool) -> Iterator[Trozo]:
        if raro := _DESCONOCIDO.search(texto):
            raise ErrorTexto(f"{nombre}: el lector no sabe escribir «{raro[0]}»")
        if texto:
            yield Trozo(texto, negrita)

    def _dato(self, marcador: str, nombre: str) -> str:
        valor = self.datos.get(marcador)
        if not valor:
            raise ErrorTexto(f"{nombre}: falta el dato [{marcador}]")
        return valor

    def _relleno(self, llave: str, nombre: str, negrita: bool) -> Trozo:
        valor = self.rellenos.get(llave)
        if not valor:
            raise ErrorTexto(f"{nombre}: falta llenar {{{llave}}}")
        if isinstance(valor, Enlace):
            return Trozo(valor.texto, negrita, valor.destino)
        return Trozo(valor, negrita)

    def _destino(self, destino: str, nombre: str) -> str:
        if destino.startswith("https://"):
            return destino
        archivo = destino.rpartition("/")[2]
        if pagina := PAGINA_DE_UN_TEXTO.get(archivo):
            return pagina
        raise ErrorTexto(f"{nombre}: el enlace a «{destino}» no lleva a ninguna página")


# ── El HTML ─────────────────────────────────────────────────────────────────────────────────────


def _html_de_trozos(trozos: Trozos) -> str:
    partes = []
    for trozo in trozos:
        dentro = html.escape(trozo.texto)
        if trozo.negrita:
            dentro = f"<strong>{dentro}</strong>"
        if trozo.enlace is not None:
            dentro = f'<a href="{html.escape(trozo.enlace)}">{dentro}</a>'
        partes.append(dentro)
    return "".join(partes)


def solo_texto(trozos: Trozos) -> str:
    return "".join(t.texto for t in trozos)


# Las secciones de un texto son sus títulos `##`: a ellas llevan los índices y los enlaces.
NIVEL_DE_SECCION = 2
_SECCION_CON_NUMERO = re.compile(r"(Anexo )?(\d+)\.")


def _ancla(titulo: str) -> str:
    """«4. Si nos escribes» → `4`, «Anexo 2. …» → `anexo-2`, «Cómo funciona» → `como-funciona`."""
    if con_numero := _SECCION_CON_NUMERO.match(titulo):
        return f"anexo-{con_numero[2]}" if con_numero[1] else con_numero[2]
    llano = unicodedata.normalize("NFKD", titulo).encode("ascii", "ignore").decode("ascii")
    return "-".join(re.findall(r"[a-z0-9]+", llano.lower())) or "seccion"


def anclas(elementos: Sequence[Elemento], prefijo: str) -> dict[int, str]:
    """El `id` de cada sección, por su lugar en `elementos`: letras, números y guiones, sin
    repetirse entre ellas. `prefijo` las distingue de las de otro texto en la misma página."""
    salida: dict[int, str] = {}
    for i, elemento in enumerate(elementos):
        if isinstance(elemento, Titulo) and elemento.nivel == NIVEL_DE_SECCION:
            base = f"{prefijo}-{_ancla(solo_texto(elemento.trozos))}"
            ancla, n = base, 1
            while ancla in salida.values():
                n += 1
                ancla = f"{base}-{n}"
            salida[i] = ancla
    return salida


def _html_de_tabla(tabla: Tabla) -> str:
    """Los `role` conservan la tabla para un lector de pantalla aunque la hoja de estilo la apile, y
    `data-columna` es el nombre que la hoja pone delante de cada dato (lo mismo que hace
    `frontend/src/compartido/textos/TextoLegal.tsx`)."""
    cabeza = "".join(
        f'<th scope="col" role="columnheader">{_html_de_trozos(c)}</th>' for c in tabla.encabezado
    )
    columnas = [html.escape(solo_texto(c)) for c in tabla.encabezado]
    filas = "".join(
        '<tr role="row">'
        + "".join(
            f'<td role="cell" data-columna="{columna}">{_html_de_trozos(celda)}</td>'
            for columna, celda in zip(columnas, fila, strict=True)
        )
        + "</tr>"
        for fila in tabla.filas
    )
    return (
        f'<table role="table"><thead role="rowgroup"><tr role="row">{cabeza}</tr></thead>'
        f'<tbody role="rowgroup">{filas}</tbody></table>'
    )


def a_html(
    elementos: Sequence[Elemento], *, ids: Mapping[int, str] | None = None, bajar: int = 0
) -> str:
    """El cuerpo en HTML, con todo lo escrito escapado. Sin estilos ni código. `ids` son los de
    `anclas` y `bajar`, cuántos niveles baja cada título cuando la página ya tiene el suyo."""
    ids = ids or {}
    lineas: list[str] = []
    for i, elemento in enumerate(elementos):
        if isinstance(elemento, Titulo):
            n = elemento.nivel + bajar
            ancla = f' id="{html.escape(ids[i])}"' if i in ids else ""
            lineas.append(f"<h{n}{ancla}>{_html_de_trozos(elemento.trozos)}</h{n}>")
        elif isinstance(elemento, Parrafo):
            lineas.append(f"<p>{_html_de_trozos(elemento.trozos)}</p>")
        elif isinstance(elemento, Cita):
            lineas.append(f"<blockquote><p>{_html_de_trozos(elemento.trozos)}</p></blockquote>")
        elif isinstance(elemento, Lista):
            etiqueta = "ol" if elemento.ordenada else "ul"
            puntos = "".join(f"<li>{_html_de_trozos(e)}</li>" for e in elemento.elementos)
            lineas.append(f"<{etiqueta}>{puntos}</{etiqueta}>")
        else:
            lineas.append(_html_de_tabla(elemento))
    return "\n".join(lineas)
