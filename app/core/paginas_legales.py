"""Las páginas de los textos legales (ADR-027 §1 y §5, T-4.113): HTML que arma la API, sin JavaScript.

`pagina(ruta, ajustes)` da lo que se sirve en `/privacidad`, `/privacidad/personal`, `/terminos`,
`/acerca`, `/derechos-de-autor`, sus versiones y su hoja de estilo, o `None` si ahí no hay nada. Las
sirve `app.core.estaticos`, igual en las dos direcciones, y con los textos sin publicar
`app.core.sitios` contesta antes el 404 de una ruta inventada. No importa FastAPI.

- **Todo lo escrito sale de `docs/legal/`** y escapado (`markdown_legal.a_html`). De aquí son sólo los
  rótulos con que se recorre la página: títulos de ventana, índice, botones y «Texto en revisión».
- **Se lee sin la hoja de estilo**, que va al final del `body`: en el `head`, una que no contesta
  deja la página en blanco con el texto ya en el teléfono.
- **Una versión anterior no lleva los datos de hoy**: el nombre y el domicilio de entonces pudieron
  ser otros. En su lugar van tres frases de `frases-de-las-pantallas.md`.
- **Si algo falla al armar una página** sale `PaginaIlegible`, con la ruta y el tipo del error y nada
  más: ni el registro ni Sentry saben tachar un dato ya escapado en HTML. Se registra una vez al día.
- **Un texto con el que no se arma alguna no se congela ni se publica** (`comprobar`).
"""

from __future__ import annotations

import hashlib
import html
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote

from app.core import aviso_del_personal, textos_legales
from app.core import versiones_legales as versiones_
from app.core.config import Settings
from app.core.markdown_legal import (
    Elemento,
    Enlace,
    ErrorTexto,
    Lista,
    Parrafo,
    Titulo,
    a_html,
    anclas,
    solo_texto,
)
from app.core.textos_legales import Documento, Publicacion, armar, fecha_larga, un_parrafo
from app.core.versiones_legales import Version

_ESTILO = Path(__file__).with_name("paginas_legales.css").read_text(encoding="utf-8")
# Con su huella en el nombre: se guarda un año, y una versión nueva de Carta la pide de nuevo. Vive
# bajo `/privacidad` para que la apague el mismo interruptor.
HOJA = f"/privacidad/estilo-{hashlib.sha256(_ESTILO.encode()).hexdigest()[:16]}.css"
CACHE_DE_LA_HOJA = "public, max-age=31536000, immutable"
# `no-transform`: el borde cambia los correos de un HTML por un enlace que sólo un script deshace, y
# estas páginas no llevan ninguno. El reclamo se quedaría sin dirección (docs/plan/04, T-4.113).
CACHE_DE_UNA_PAGINA = "no-cache, no-transform"

EN_REVISION = "Texto en revisión: todavía no vale"
CORREO = "hola@carta.cooking"
# La sección del aviso que explica qué pasa con lo que alguien nos escribe.
SI_NOS_ESCRIBES = "privacidad-4"
ANEXO_DE_RECLAMOS = "Anexo 2."


@dataclass(frozen=True)
class Sitio:
    """Un texto dentro de una página: cuál es, su ancla y de dónde cuelgan sus versiones."""

    texto: str
    ancla: str
    versiones: str | None  # `None`: su página no tiene versiones (ADR-027 §5)
    indice: bool = False


@dataclass(frozen=True)
class Hoja:
    """Una página: su título en la ventana, su rótulo en la navegación y lo que lleva."""

    titulo: str
    rotulo: str
    sitios: tuple[Sitio, ...]


_PRIVACIDAD = Sitio("aviso-de-privacidad", "privacidad", "/privacidad", indice=True)
_PERSONAL = Sitio(aviso_del_personal.TEXTO, "personal", "/privacidad/personal")
_COMENSAL = Sitio("condiciones-del-comensal", "comensal", "/terminos/comensal")
_RESTAURANTES = Sitio(versiones_.TERMINOS, "restaurantes", "/terminos/restaurantes", indice=True)
RECLAMOS = "/derechos-de-autor"
HOJAS: dict[str, Hoja] = {
    "/privacidad": Hoja("Aviso de privacidad", "Aviso de privacidad", (_PRIVACIDAD,)),
    "/privacidad/personal": Hoja(
        "Aviso de privacidad para el personal", "Aviso para el personal", (_PERSONAL,)
    ),
    "/terminos": Hoja(
        "Condiciones y términos", "Condiciones y términos", (_COMENSAL, _RESTAURANTES)
    ),
    "/acerca": Hoja("Acerca de Carta", "Acerca de Carta", (Sitio("acerca", "acerca", None),)),
    RECLAMOS: Hoja("Reclamar una foto o un texto", "Reclamar una foto o un texto", ()),
}
# De dónde cuelga cada número de versión → en qué página está la vigente.
_CON_VERSIONES = {
    sitio.versiones: (ruta, sitio)
    for ruta, hoja in HOJAS.items()
    for sitio in hoja.sitios
    if sitio.versiones
}
# `[0-9]` y no `\d`, que también acepta cifras de otros alfabetos.
_CON_NUMERO = re.compile(r"(/[a-z/]+)/([1-9][0-9]{0,3})")


@dataclass(frozen=True)
class Pagina:
    """Lo que se manda, con la huella que va en su `ETag`."""

    cuerpo: bytes
    tipo: str
    cache: str
    huella: str


class PaginaIlegible(Exception):
    """Una página que no se pudo armar. El mensaje no lleva nada de lo que dice. `ya_se_dijo`: no es la
    primera vez en el día, y no hace falta registrarla de nuevo."""

    def __init__(self, mensaje: str, *, ya_se_dijo: bool = False) -> None:
        super().__init__(mensaje)
        self.ya_se_dijo = ya_se_dijo


def _pagina(contenido: str, tipo: str, cache: str) -> Pagina:
    cuerpo = contenido.encode("utf-8")
    return Pagina(cuerpo, tipo, cache, hashlib.sha256(cuerpo).hexdigest()[:32])


_LA_HOJA = _pagina(_ESTILO, "text/css; charset=utf-8", CACHE_DE_LA_HOJA)


def pagina(ruta: str, ajustes: Settings) -> Pagina | None:
    """Lo que hay en `ruta` hoy, o `None`: sin publicar, un número que no existe u otra cosa."""
    # Una sola vez: a medianoche, el estado y sus versiones son del mismo día.
    dia = versiones_.hoy()
    publicacion = textos_legales.publicacion(ajustes, dia)
    if not publicacion.publicados:
        return None
    if ruta == HOJA:
        return _LA_HOJA
    # Quien escribe la dirección a mano puede dejar una barra al final.
    ruta = ruta.removesuffix("/") if ruta.count("/") > 1 else ruta
    if ruta in HOJAS:
        numero = None
    elif (partes := _CON_NUMERO.fullmatch(ruta)) and partes[1] in _CON_VERSIONES:
        numero = int(partes[2])
        principal, sitio = _CON_VERSIONES[partes[1]]
        edicion = _edicion(publicacion, dia, sitio.texto, numero)
        if edicion is None:
            return None
        if edicion.es_la_vigente and len(HOJAS[principal].sitios) == 1:
            ruta, numero = principal, None
    else:
        return None
    return _sin_datos_en_el_error(publicacion, dia, ruta, numero, ajustes.DOMINIO)


def _sin_datos_en_el_error(
    publicacion: Publicacion, dia: date, ruta: str, numero: int | None, dominio: str
) -> Pagina:
    """Arma la página o lanza `PaginaIlegible`, fuera del `except` para que la excepción de antes,
    que puede llevar un pedazo del texto, no quede encadenada."""
    try:
        return _armar(publicacion, dia, ruta, numero, dominio)
    except Exception as error:
        tipo = type(error).__name__
    primera = textos_legales.primera_vez(dia, ruta)
    raise PaginaIlegible(f"{ruta}: no se pudo armar ({tipo})", ya_se_dijo=not primera)


def comprobar(publicacion: Publicacion, texto: str) -> None:
    """Arma todo lo que lleva ese texto y no se ve en `armar`: su página como vigente, como versión
    anterior y como anunciada, el reclamo, los correos y el aviso del personal. `ErrorTexto` si algo
    falta, con su nombre."""
    try:
        _comprobar(publicacion, texto)
    except ErrorTexto:
        raise
    except Exception as error:
        # Sólo el tipo: el mensaje puede llevar un pedazo del texto.
        tipo = type(error).__name__
    else:
        return
    raise ErrorTexto(f"{texto}: una de sus páginas falla ({tipo})")


def _comprobar(publicacion: Publicacion, texto: str) -> None:
    documento = publicacion.documentos[texto]
    dia = documento.desde or versiones_.hoy()
    for ruta, hoja in HOJAS.items():
        for sitio in hoja.sitios:
            if sitio.texto != texto:
                continue
            ediciones = [Edicion(documento)]
            if sitio.versiones is not None:
                # La vigente lleva lo mismo y, además, enlaces que salen del índice.
                ediciones = [Edicion(documento, valio=(dia, dia)), Edicion(documento, empieza=dia)]
            for edicion in ediciones:
                _articulo(publicacion, dia, sitio, edicion, ruta, bajar=0)
    if texto == versiones_.TERMINOS:
        _reclamos(publicacion)
    elif texto == textos_legales.FRASES_DE_LAS_PANTALLAS:
        for _, clave, junto, boton in _CORREOS:
            _correo(publicacion, clave, junto, boton)
    if texto in (aviso_del_personal.TEXTO, textos_legales.FRASES_DE_LAS_PANTALLAS):
        aviso_del_personal.comprobar(publicacion)


# ── Qué versión es cada número ──────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Edicion:
    """Una versión con página: la vigente, una que ya no vale o una anunciada."""

    documento: Documento
    valio: tuple[date, date] | None = None
    empieza: date | None = None

    @property
    def es_la_vigente(self) -> bool:
        return self.valio is None and self.empieza is None


def _versiones() -> tuple[Version, ...]:
    return textos_legales.biblioteca(textos_legales.RAIZ_LEGAL).versiones


def _anunciadas(texto: str, dia: date) -> list[Version]:
    """Las que van a valer, sin las que otra corrigió antes de su día."""
    futuras = versiones_.por_venir(_versiones(), texto, dia)
    return [
        a for a in futuras if not any(b.desde == a.desde for b in futuras if b.version > a.version)
    ]


def _edicion(publicacion: Publicacion, dia: date, texto: str, numero: int) -> Edicion | None:
    vigente = publicacion.documentos[texto]
    if vigente.en_revision:
        return None  # la copia de trabajo no tiene número
    if vigente.version == numero:
        return Edicion(vigente)
    los_textos = textos_legales.biblioteca(textos_legales.RAIZ_LEGAL)
    for version, ultimo_dia in versiones_.anteriores(_versiones(), texto, dia):
        if version.version == numero:
            return Edicion(los_textos.congelado(version), valio=(version.desde, ultimo_dia))
    for version in _anunciadas(texto, dia):
        if version.version == numero:
            return Edicion(los_textos.congelado(version), empieza=version.desde)
    return None


# ── Las piezas ──────────────────────────────────────────────────────────────────────────────────


def _entre_dias(desde: date, hasta: date) -> tuple[str, str]:
    """«8 de febrero», «21 de marzo de 2027»: el año va dos veces sólo si es distinto."""
    primero = fecha_larga(desde)
    if desde.year == hasta.year:
        primero = primero.removesuffix(f" de {desde.year}")
    return primero, fecha_larga(hasta)


def _avisos(publicacion: Publicacion, edicion: Edicion, principal: str) -> str:
    """Lo que va al principio de una versión que no es la vigente, o de una copia de trabajo."""
    if edicion.documento.en_revision:
        return f'<p class="aviso">{html.escape(EN_REVISION)}</p>'
    donde = Enlace(f"carta.cooking{principal}", principal)
    if edicion.valio:
        primero, ultimo = _entre_dias(*edicion.valio)
        frase = publicacion.frase(
            "version_anterior",
            rellenos={"primer día": primero, "último día": ultimo, "página": donde},
        )
    elif edicion.empieza:
        frase = publicacion.frase(
            "version_por_venir",
            rellenos={"día del cambio": fecha_larga(edicion.empieza), "página": donde},
        )
    else:
        return ""
    return f'<div class="aviso">{a_html(frase)}</div>'


def _datos(publicacion: Publicacion, edicion: Edicion) -> Mapping[str, str]:
    """Los de quien opera Carta hoy o, en una versión anterior, lo que va en su lugar."""
    if not edicion.valio:
        return publicacion.datos
    return {
        marcador: solo_texto(un_parrafo(publicacion.frase(clave)))
        for marcador, clave in (
            ("NOMBRE DEL RESPONSABLE", "anterior_sin_nombre"),
            ("DOMICILIO", "anterior_sin_domicilio"),
            ("CIUDAD Y ESTADO", "anterior_sin_lugar"),
        )
    }


def _elementos(publicacion: Publicacion, edicion: Edicion) -> tuple[Elemento, ...]:
    datos = _datos(publicacion, edicion)
    if edicion.documento.texto != aviso_del_personal.TEXTO:
        return armar(edicion.documento, datos)
    ninguno = solo_texto(un_parrafo(publicacion.frase("personal_sin_restaurante")))
    return aviso_del_personal.completo(
        publicacion,
        aviso_del_personal.Restaurante(ninguno),
        documento=edicion.documento,
        datos=datos,
    )


def _lista_de_enlaces(enlaces: Sequence[tuple[str, str]]) -> str:
    puntos = "".join(
        f'<li><a href="{html.escape(destino)}">{html.escape(texto)}</a></li>'
        for destino, texto in enlaces
    )
    return f"<ul>{puntos}</ul>"


def _otras_versiones(sitio: Sitio, dia: date, nivel: int, numero: int) -> tuple[str, str]:
    """`(lo que va bajo la fecha, la lista del final)` de un texto vigente, que es la `numero`. Fuera
    de producción puede ser una anunciada: no se ofrece a sí misma."""
    if sitio.versiones is None:
        return "", ""
    arriba, abajo = [], ""
    for version in _anunciadas(sitio.texto, dia):
        if version.version == numero:
            continue
        destino = f"{sitio.versiones}/{version.version}"
        rotulo = f"Versión {version.version}, desde el {fecha_larga(version.desde)}"
        arriba.append((destino, rotulo))
    antes = [
        (
            f"{sitio.versiones}/{version.version}",
            "Versión {}, del {} al {}".format(
                version.version, *_entre_dias(version.desde, ultimo_dia)
            ),
        )
        for version, ultimo_dia in versiones_.anteriores(_versiones(), sitio.texto, dia)
    ]
    if antes:
        ancla = f"{sitio.ancla}-versiones"
        arriba.append((f"#{ancla}", "Versiones anteriores"))
        abajo = (
            f'<h{nivel} id="{ancla}">Versiones anteriores</h{nivel}>\n'
            f'<div class="versiones">{_lista_de_enlaces(antes)}</div>'
        )
    return f'<div class="versiones">{_lista_de_enlaces(arriba)}</div>' if arriba else "", abajo


def _articulo(
    publicacion: Publicacion,
    dia: date,
    sitio: Sitio,
    edicion: Edicion,
    principal: str,
    *,
    bajar: int,
) -> str:
    """Un texto entero: su título, sus avisos, su versión, el índice si es largo y lo demás."""
    elementos = _elementos(publicacion, edicion)
    if [type(e) for e in elementos[:2]] != [Titulo, Parrafo]:
        raise ErrorTexto(
            f"{sitio.texto}: falta el título o, debajo, el renglón con la versión y su fecha"
        )
    ids = anclas(elementos, sitio.ancla)
    # El índice va después de la entrada, justo antes de la primera sección.
    corte = min(ids, default=len(elementos))
    de_que_dia = ("", "")
    if edicion.es_la_vigente and not edicion.documento.en_revision:
        de_que_dia = _otras_versiones(sitio, dia, 2 + bajar, edicion.documento.version)
    indice = ""
    if sitio.indice:
        secciones = [
            (f"#{ancla}", solo_texto(e.trozos))
            for i, ancla in ids.items()
            if isinstance(e := elementos[i], Titulo)
        ]
        indice = f'<nav aria-label="Índice">{_lista_de_enlaces(secciones)}</nav>'
    resto = {i - corte: ancla for i, ancla in ids.items()}
    partes = [
        f'<article id="{sitio.ancla}">',
        a_html(elementos[:1], bajar=bajar),
        _avisos(publicacion, edicion, principal),
        a_html(elementos[1:2]),
        de_que_dia[0],
        a_html(elementos[2:corte], bajar=bajar),
        indice,
        a_html(elementos[corte:], ids=resto, bajar=bajar),
        de_que_dia[1],
        "</article>",
    ]
    return "\n".join(p for p in partes if p)


# ── Reclamar una foto ───────────────────────────────────────────────────────────────────────────

# Bajo qué parte del anexo va cada correo ya escrito, la frase que lo trae, la que dice a quién le
# llega y el rótulo de su botón, que esa frase nombra en su título.
_CORREOS = (
    (
        "Si algo publicado en Carta",
        "correo_de_reclamo",
        "junto_al_reclamo",
        "Escribir el reclamo",
    ),
    (
        "Si quitamos algo tuyo",
        "correo_de_respuesta",
        "junto_a_la_respuesta",
        "Escribir la respuesta",
    ),
)


def _escrito(frase: Sequence[Elemento], titulo: str) -> tuple[str, list[str]]:
    """El asunto y los párrafos de un correo. La lista numerada se vuelve renglones con su número: un
    correo es texto llano."""
    asunto, parrafos = "", []
    for elemento in frase:
        if isinstance(elemento, Lista):
            parrafos += [f"{n}. {solo_texto(e)}" for n, e in enumerate(elemento.elementos, start=1)]
        elif isinstance(elemento, Parrafo):
            texto = solo_texto(elemento.trozos)
            if not asunto and texto.startswith("Asunto: "):
                asunto = texto.removeprefix("Asunto: ")
            else:
                parrafos.append(texto)
    if not asunto or not parrafos:
        falta = "el renglón «Asunto: …»" if not asunto else "lo que dice el correo"
        raise ErrorTexto(f"{textos_legales.FRASES_DE_LAS_PANTALLAS}: en «{titulo}» falta {falta}")
    return asunto, parrafos


def _correo(publicacion: Publicacion, clave: str, junto: str, boton: str) -> str:
    """El botón que abre el correo y, debajo, lo mismo para copiarlo."""
    asunto, parrafos = _escrito(publicacion.frase(clave), textos_legales.FRASES[clave])
    # RFC 6068: UTF-8 y `%20` (un `+` saldría escrito), con `%0D%0A` entre renglones.
    cuerpo = quote("\r\n\r\n".join(parrafos), safe="")
    destino = f"mailto:{CORREO}?subject={quote(asunto, safe='')}&body={cuerpo}"
    a_quien_le_llega = tuple(
        replace(
            e,
            trozos=tuple(
                replace(t, enlace=f"/privacidad#{SI_NOS_ESCRIBES}")
                if t.enlace == "/privacidad"
                else t
                for t in e.trozos
            ),
        )
        if isinstance(e, Parrafo)
        else e
        for e in publicacion.frase(junto)
    )
    texto = "".join(f"<p>{html.escape(p)}</p>" for p in parrafos)
    return "\n".join(
        (
            '<section class="correo">',
            a_html(a_quien_le_llega),
            f'<p><a class="boton" href="{html.escape(destino)}">{html.escape(boton)}</a></p>',
            "<h4>Si no se abre tu correo, copia esto</h4>",
            f"<dl><dt>Para</dt><dd>{html.escape(CORREO)}</dd>",
            f"<dt>Asunto</dt><dd>{html.escape(asunto)}</dd>",
            f"<dt>Texto</dt><dd>{texto}</dd></dl>",
            "</section>",
        )
    )


def _reclamos(publicacion: Publicacion) -> str:
    """El Anexo 2 de los términos vigentes, con cada correo bajo la parte que lo explica."""
    terminos = publicacion.documentos[versiones_.TERMINOS]
    elementos = publicacion.texto(versiones_.TERMINOS)
    ids = anclas(elementos, _RESTAURANTES.ancla)
    donde = [
        i
        for i in ids
        if isinstance(e := elementos[i], Titulo)
        and solo_texto(e.trozos).startswith(ANEXO_DE_RECLAMOS)
    ]
    if len(donde) != 1:
        cuantos = "falta el título" if not donde else "está dos veces el título"
        raise ErrorTexto(f"{versiones_.TERMINOS}: {cuantos} «## {ANEXO_DE_RECLAMOS}»")
    inicio = donde[0]
    fin = min((i for i in ids if i > inicio), default=len(elementos))
    anexo = elementos[inicio:fin]
    # Cada subsección, de su título al siguiente.
    cortes = [i for i, e in enumerate(anexo) if isinstance(e, Titulo)] + [len(anexo)]
    pendientes = list(_CORREOS)
    partes = []
    for desde, hasta in zip(cortes, cortes[1:], strict=False):
        titulo = anexo[desde]
        partes.append(a_html(anexo[desde:hasta]))
        for correo in list(pendientes):
            if isinstance(titulo, Titulo) and solo_texto(titulo.trozos).startswith(correo[0]):
                partes.append(_correo(publicacion, *correo[1:]))
                pendientes.remove(correo)
    # Si legal cambió un título, el correo queda al final en lugar de perderse.
    partes += [_correo(publicacion, *correo[1:]) for correo in pendientes]
    aviso = f'<p class="aviso">{html.escape(EN_REVISION)}</p>' if terminos.en_revision else ""
    desde_cuando = f", desde el {fecha_larga(terminos.desde)}" if terminos.desde else ""
    return "\n".join(
        (
            '<article id="reclamos">',
            f"<h1>{html.escape(HOJAS[RECLAMOS].titulo)}</h1>",
            aviso,
            f'<p><a href="/terminos#{ids[inicio]}">{html.escape(_titulo_de(terminos))}</a>, '
            f"versión {terminos.version}{desde_cuando}</p>",
            *partes,
            "</article>",
        )
    )


# ── La página ───────────────────────────────────────────────────────────────────────────────────


def _navegacion(ruta: str) -> str:
    puntos = "".join(
        f'<li><a href="{destino}"{" aria-current=" + chr(34) + "page" + chr(34) if destino == ruta else ""}>'
        f"{html.escape(hoja.rotulo)}</a></li>"
        for destino, hoja in HOJAS.items()
    )
    return f'<nav aria-label="Textos de Carta"><ul>{puntos}</ul></nav>'


@lru_cache(maxsize=64)
def _armar(
    publicacion: Publicacion, dia: date, ruta: str, numero: int | None, dominio: str
) -> Pagina:
    """El documento entero. `ruta` es la de `HOJAS` o, con `numero`, la de esa versión."""
    canonica = ruta
    if numero is None:
        hoja = HOJAS[ruta]
        titulo = hoja.titulo
        if ruta == RECLAMOS:
            cuerpo = _reclamos(publicacion)
        else:
            varios = len(hoja.sitios) > 1
            articulos = [
                _articulo(
                    publicacion,
                    dia,
                    sitio,
                    Edicion(publicacion.documentos[sitio.texto]),
                    ruta,
                    bajar=1 if varios else 0,
                )
                for sitio in hoja.sitios
            ]
            if varios:
                a_cual = [
                    (f"#{s.ancla}", _titulo_de(publicacion.documentos[s.texto]))
                    for s in hoja.sitios
                ]
                articulos[:0] = [
                    f"<h1>{html.escape(titulo)}</h1>",
                    f'<nav aria-label="Qué hay aquí">{_lista_de_enlaces(a_cual)}</nav>',
                ]
            cuerpo = "\n".join(articulos)
    else:
        principal, sitio = _CON_VERSIONES[ruta.rpartition("/")[0]]
        edicion = _edicion(publicacion, dia, sitio.texto, numero)
        if edicion is None:  # `pagina` ya lo comprobó
            raise ErrorTexto(f"{sitio.texto}: no hay versión {numero}")
        titulo = f"{_titulo_de(edicion.documento)}, versión {numero}"
        if edicion.es_la_vigente:
            canonica = principal
        cuerpo = _articulo(publicacion, dia, sitio, edicion, principal, bajar=0)
    documento = f"""<!doctype html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(titulo)} · Carta</title>
<meta name="theme-color" content="#4F1728">
<meta name="color-scheme" content="light">
<meta name="format-detection" content="telephone=no">
<link rel="canonical" href="https://{html.escape(dominio)}{canonica}">
<link rel="icon" href="/icono.svg" type="image/svg+xml">
</head>
<body>
<header><p>Carta</p></header>
<main>
{cuerpo}
</main>
<footer>{_navegacion(canonica)}</footer>
<link rel="stylesheet" href="{HOJA}">
</body>
</html>
"""
    return _pagina(documento, "text/html; charset=utf-8", CACHE_DE_UNA_PAGINA)


def _titulo_de(documento: Documento) -> str:
    """El primer renglón de un texto, sin su `#`."""
    return documento.markdown.partition("\n")[0].removeprefix("# ").strip()
