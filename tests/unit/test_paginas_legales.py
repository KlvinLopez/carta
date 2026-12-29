"""Lo que dicen las páginas de los textos legales (ADR-027 §1 y §5, T-4.113), leído del HTML como lo
lee un navegador. Lo que contesta el servidor en cada dirección está en
`tests/integration/test_paginas_legales.py`."""

from __future__ import annotations

import re
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import lxml.html
import pytest
from lxml.html import HtmlElement

from app.core import paginas_legales, textos_legales, versiones_legales
from app.core.config import Settings
from app.core.paginas_legales import PaginaIlegible
from scripts.congelar_texto import congelar
from tests.textos_pruebas import (
    DATOS,
    ajustes,
    carpeta_legal,
    congelar_todo,
    de_produccion,
    indice,
    plano,
    poner_numero,
)

PRIMERA = date(2027, 2, 8)
SEGUNDA = date(2027, 3, 22)
PAGINAS = (
    "/privacidad",
    "/privacidad/personal",
    "/terminos",
    "/acerca",
    "/derechos-de-autor",
)
NOMBRE, DOMICILIO, LUGAR = DATOS.values()


@pytest.fixture(autouse=True)
def limpio() -> Iterator[None]:
    textos_legales.olvidar()
    yield
    textos_legales.olvidar()


@pytest.fixture
def sin_congelar(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Los textos sin ninguna versión: en la carpeta del repositorio puede haberlas."""
    destino = carpeta_legal(tmp_path)
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", destino)
    return destino


@pytest.fixture
def carpeta(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Los textos con su versión 1 desde el 8 de febrero, y el reloj parado en ese día."""
    destino = carpeta_legal(tmp_path)
    congelar_todo(destino, PRIMERA)
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", destino)
    ponte_en(monkeypatch, PRIMERA)
    return destino


def ponte_en(monkeypatch: pytest.MonkeyPatch, dia: date) -> None:
    monkeypatch.setattr(versiones_legales, "hoy", lambda ahora=None: dia)


def nueva_version(carpeta: Path, texto: str, desde: date, agrega: str = "Lo nuevo.") -> None:
    archivo = carpeta / f"{texto}.md"
    archivo.write_text(archivo.read_text("utf-8") + f"\n{agrega}\n", encoding="utf-8")
    poner_numero(carpeta, texto, len(versiones_legales.de(indice(carpeta), texto)) + 1)
    congelar(
        carpeta,
        texto=texto,
        desde=desde,
        motivo="cambio",
        anunciada_el=desde - timedelta(days=40),
        que_cambia="Un punto",
    )
    textos_legales.olvidar()


def crudo(ruta: str, los_ajustes: Settings | None = None) -> str:
    pagina = paginas_legales.pagina(ruta, los_ajustes or de_produccion())
    assert pagina is not None, ruta
    return pagina.cuerpo.decode("utf-8")


def abrir(ruta: str, los_ajustes: Settings | None = None) -> HtmlElement:
    return lxml.html.document_fromstring(crudo(ruta, los_ajustes))


def leer(elemento: HtmlElement) -> str:
    """Lo que se lee, con un renglón por bloque, como `plano`."""
    bloques = elemento.xpath(
        ".//*[self::h1 or self::h2 or self::h3 or self::h4 or self::p"
        " or self::li or self::th or self::td]"
    )
    return "\n".join(" ".join(b.text_content().split()) for b in bloques)


def articulo(documento: HtmlElement, ancla: str) -> HtmlElement:
    (encontrado,) = documento.xpath(f'//article[@id="{ancla}"]')
    return encontrado


# ── El texto, palabra por palabra ───────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.1")
@pytest.mark.ac("AC-49.3")
@pytest.mark.parametrize(
    ("ruta", "ancla", "texto"),
    [
        ("/privacidad", "privacidad", "aviso-de-privacidad"),
        ("/terminos", "comensal", "condiciones-del-comensal"),
        ("/terminos", "restaurantes", "terminos"),
        ("/acerca", "acerca", "acerca"),
    ],
)
def test_cada_pagina_trae_su_texto_palabra_por_palabra(
    carpeta: Path, ruta: str, ancla: str, texto: str
) -> None:
    publicacion = textos_legales.publicacion(de_produccion())
    esperado = [" ".join(r.split()) for r in plano(publicacion.texto(texto)).split("\n")]
    leido = leer(articulo(abrir(ruta), ancla)).split("\n")
    # Lo que se añade (el índice, las versiones) no rompe el orden ni quita ninguna palabra.
    restantes = iter(leido)
    assert [r for r in esperado if r not in restantes] == []


@pytest.mark.ac("AC-49.1")
def test_el_aviso_del_personal_no_nombra_a_ningun_restaurante(carpeta: Path) -> None:
    texto = leer(abrir("/privacidad/personal"))
    assert "El restaurante donde trabajas decide a quién da de alta" in texto
    assert "Su domicilio te lo da el dueño." in texto
    assert "Pídelo al restaurante, en persona con el dueño. Ahí te conocen" in texto
    assert NOMBRE in texto and DOMICILIO in texto
    # El corto es de la pantalla del PIN: habla de «esta misma pantalla».
    assert "esta misma pantalla" not in texto


@pytest.mark.ac("AC-49.1")
def test_los_terminos_llevan_primero_lo_de_quien_come(carpeta: Path) -> None:
    pagina = abrir("/terminos")
    assert pagina.xpath("//article/@id") == ["comensal", "restaurantes"]
    for ancla in ("comensal", "restaurantes"):
        assert "Versión 1. Última actualización: 8 de febrero de 2027." in leer(
            articulo(pagina, ancla)
        )


@pytest.mark.ac("AC-49.6")
def test_en_revision_lo_dice_cada_texto(sin_congelar: Path) -> None:
    aviso = "Texto en revisión: todavía no vale"
    for ruta in PAGINAS:
        veces = 2 if ruta == "/terminos" else 1
        assert crudo(ruta, ajustes()).count(aviso) == veces, ruta


@pytest.mark.ac("AC-49.6")
def test_publicado_no_dice_que_esta_en_revision(carpeta: Path) -> None:
    for ruta in PAGINAS:
        assert "en revisión" not in crudo(ruta), ruta


# ── Lo que puede llevar y lo que no ─────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.2")
@pytest.mark.parametrize("ruta", PAGINAS)
def test_se_lee_sin_codigo_ni_estilo_y_la_hoja_va_al_final(carpeta: Path, ruta: str) -> None:
    documento = abrir(ruta)
    assert not documento.xpath("//script | //style | //*[@style] | //iframe | //form | //img")
    assert not [a for e in documento.iter() for a in e.attrib if a.lower().startswith("on")]
    # En el `head`, una hoja que no contesta deja la página en blanco.
    assert not documento.xpath("//head//link[@rel='stylesheet']")
    (hoja,) = documento.xpath("//link[@rel='stylesheet']")
    assert hoja.getparent().tag == "body"
    assert documento.xpath("//body/*")[-1] is hoja


@pytest.mark.ac("AC-49.2")
@pytest.mark.parametrize("ruta", PAGINAS)
def test_los_titulos_se_recorren_sin_saltos(carpeta: Path, ruta: str) -> None:
    documento = abrir(ruta)
    niveles = [int(e.tag[1]) for e in documento.xpath("//h1|//h2|//h3|//h4|//h5|//h6")]
    assert niveles[0] == 1 and niveles.count(1) == 1
    assert all(b <= a + 1 for a, b in zip(niveles, niveles[1:], strict=False)), niveles
    assert documento.get("lang") == "es-MX"
    assert documento.xpath("//head/title")[0].text


@pytest.mark.ac("AC-49.2")
@pytest.mark.parametrize("ruta", ["/privacidad", "/terminos"])
def test_las_dos_largas_empiezan_con_un_indice_que_lleva_a_cada_seccion(
    carpeta: Path, ruta: str
) -> None:
    documento = abrir(ruta)
    largo = "restaurantes" if ruta == "/terminos" else "privacidad"
    indice = articulo(documento, largo).xpath(".//nav[@aria-label]")[0]
    enlaces = [(a.get("href"), a.text_content()) for a in indice.xpath(".//a")]
    secciones = articulo(documento, largo).xpath(".//*[self::h2 or self::h3][@id]")
    suyas = [(f"#{s.get('id')}", s.text_content()) for s in secciones]
    assert len(enlaces) >= 12 and enlaces == [s for s in suyas if "versiones" not in s[0]]
    if ruta == "/terminos":  # y arriba, a cuál de los dos textos ir
        primero = documento.xpath("//main//nav")[0]
        assert primero.xpath(".//a/@href") == ["#comensal", "#restaurantes"]


@pytest.mark.ac("AC-49.1")
def test_ninguna_ancla_se_repite_ni_lleva_un_signo_raro(carpeta: Path) -> None:
    for ruta in PAGINAS:
        anclas = abrir(ruta).xpath("//@id")
        assert len(anclas) == len(set(anclas)), ruta
        assert all(re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", a) for a in anclas), anclas


@pytest.mark.ac("AC-49.1")
def test_ningun_enlace_lleva_a_donde_no_hay_nada(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con versiones anteriores y una anunciada, que también tienen los suyos."""
    for texto in ("terminos", "condiciones-del-comensal", "aviso-de-privacidad"):
        nueva_version(carpeta, texto, SEGUNDA)
        nueva_version(carpeta, texto, SEGUNDA + timedelta(days=60))
    nueva_version(carpeta, "aviso-del-personal", SEGUNDA)
    ponte_en(monkeypatch, SEGUNDA)
    pendientes, vistas = list(PAGINAS), {}
    while pendientes:
        ruta = pendientes.pop()
        if ruta in vistas:
            continue
        vistas[ruta] = abrir(ruta)
        for enlace in vistas[ruta].xpath("//a/@href"):
            partes = urlsplit(enlace)
            if partes.scheme != "mailto":
                assert (partes.scheme, partes.netloc) == ("", ""), enlace
                pendientes.append(partes.path or ruta)
    assert len(vistas) == len(PAGINAS) + 2 * 3 + 1
    for ruta, documento in vistas.items():
        for enlace in documento.xpath("//a/@href"):
            partes = urlsplit(enlace)
            if partes.scheme != "mailto" and partes.fragment:
                destino = vistas[partes.path or ruta]
                assert partes.fragment in destino.xpath("//@id"), (ruta, enlace)


@pytest.mark.ac("AC-49.1")
def test_canonical_apunta_a_la_carta(carpeta: Path) -> None:
    los_ajustes = de_produccion(DOMINIO="carta.example", DOMINIO_PANEL="panel.carta.example")
    for ruta in PAGINAS:
        assert abrir(ruta, los_ajustes).xpath("//link[@rel='canonical']/@href") == [
            f"https://carta.example{ruta}"
        ]


@pytest.mark.ac("AC-49.3")
def test_un_dato_con_signos_sale_escapado_y_no_cambia_la_pagina(carpeta: Path) -> None:
    # Sin `>`: con él, el dato no vale y los textos no se publican (T-4.112).
    malo = "Calle <script src=x onerror=y \"2\" 'b' & &lt;img 3"
    los_ajustes = de_produccion(LEGAL_NOMBRE=malo, LEGAL_DOMICILIO=malo, LEGAL_LUGAR=malo)
    for ruta in PAGINAS:
        documento = abrir(ruta, los_ajustes)
        assert not documento.xpath("//script | //img | //*[@onerror]"), ruta
        assert "<script" not in crudo(ruta, los_ajustes)
        assert len(list(documento.iter())) == len(list(abrir(ruta).iter())), ruta
    assert malo in leer(abrir("/privacidad", los_ajustes))


@pytest.mark.ac("AC-49.2")
def test_las_tablas_dicen_en_cada_celda_de_que_columna_son(carpeta: Path) -> None:
    """A 320 px la hoja de estilo apila cada fila: el nombre de la columna sale de la celda."""
    tablas = abrir("/privacidad").xpath("//table")
    assert len(tablas) == 2
    for tabla in tablas:
        columnas = [th.text_content() for th in tabla.xpath(".//th")]
        assert tabla.get("role") == "table"
        for fila in tabla.xpath("./tbody/tr"):
            assert [td.get("data-columna") for td in fila.xpath("./td")] == columnas
            assert fila.get("role") == "row"


# ── Las versiones ───────────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.23")
def test_todo_texto_con_pagina_tiene_que_decir_su_version() -> None:
    en_una_pagina = {s.texto for hoja in paginas_legales.HOJAS.values() for s in hoja.sitios}
    assert en_una_pagina == set(versiones_legales.CON_PAGINA)


@pytest.mark.ac("AC-49.23")
def test_desde_la_vigente_se_llega_a_la_anterior_que_dice_cuando_valio(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva_version(carpeta, "terminos", SEGUNDA)
    ponte_en(monkeypatch, SEGUNDA)
    vigente = articulo(abrir("/terminos"), "restaurantes")
    assert "Lo nuevo." in leer(vigente)
    (enlace,) = vigente.xpath(".//a[text()='Versiones anteriores']/@href")
    (lista,) = vigente.xpath(f".//*[@id='{enlace[1:]}']/following-sibling::div[1]")
    (destino,) = lista.xpath(".//a/@href")
    assert destino == "/terminos/restaurantes/1"

    anterior = leer(abrir(destino))
    assert "Esta versión valió del 8 de febrero al 21 de marzo de 2027." in anterior
    assert "La vigente está en carta.cooking/terminos." in anterior
    assert "Lo nuevo." not in anterior
    # Entera: del primer título al último anexo.
    assert "## 1. Cuándo empieza"[3:] in anterior and "cerramos su cuenta." in anterior


@pytest.mark.ac("AC-49.23")
@pytest.mark.parametrize(
    ("texto", "ruta"),
    [
        ("aviso-de-privacidad", "/privacidad/1"),
        ("aviso-del-personal", "/privacidad/personal/1"),
        ("condiciones-del-comensal", "/terminos/comensal/1"),
        ("terminos", "/terminos/restaurantes/1"),
    ],
)
def test_una_version_anterior_no_ensena_los_datos_de_hoy(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch, texto: str, ruta: str
) -> None:
    nueva_version(carpeta, texto, SEGUNDA)
    ponte_en(monkeypatch, SEGUNDA)
    pagina = crudo(ruta)
    assert not [dato for dato in DATOS.values() if dato in pagina]
    assert "(el nombre de quien operaba Carta entonces)" in pagina
    assert "(su domicilio de entonces)" in pagina
    assert ("(la ciudad y el estado de entonces)" in pagina) is (texto == "terminos")
    assert "te los decimos si escribes a hola@carta.cooking" in pagina
    assert "Última actualización: 8 de febrero de 2027." in pagina  # su fecha, no la de hoy


@pytest.mark.ac("AC-49.23")
def test_la_anunciada_se_lee_entera_y_no_sale_como_la_vigente(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva_version(carpeta, "terminos", SEGUNDA)
    ponte_en(monkeypatch, SEGUNDA - timedelta(days=1))
    vigente = abrir("/terminos")
    assert "Lo nuevo." not in leer(vigente)
    assert "/terminos/restaurantes/2" in vigente.xpath("//a/@href")
    assert "Versiones anteriores" not in leer(vigente)

    anunciada = leer(abrir("/terminos/restaurantes/2"))
    assert "Esta versión empieza a valer el 22 de marzo de 2027." in anunciada
    assert "La que vale hoy está en carta.cooking/terminos." in anunciada
    assert "Lo nuevo." in anunciada and NOMBRE in anunciada and LUGAR in anunciada


@pytest.mark.ac("AC-49.6")
@pytest.mark.ac("AC-49.23")
def test_fuera_de_produccion_la_que_va_a_empezar_sale_una_sola_vez(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva_version(carpeta, "terminos", SEGUNDA)
    ponte_en(monkeypatch, PRIMERA - timedelta(days=1))
    for ruta in PAGINAS:
        pagina = abrir(ruta, ajustes())
        texto = leer(pagina)
        assert "en revisión" not in texto and "empieza a valer" not in texto, ruta
        assert not [h for h in pagina.xpath("//a/@href") if h.endswith("/1")], ruta
        if ruta not in ("/acerca", "/derechos-de-autor"):
            assert "Versión 1. Última actualización: 8 de febrero de 2027." in texto, ruta
        assert paginas_legales.pagina(ruta, de_produccion()) is None  # allí todavía no hay nada
    # Su número abre la misma, y la que viene después sí se ofrece.
    assert crudo("/privacidad/1", ajustes()) == crudo("/privacidad", ajustes())
    por_numero = abrir("/terminos/restaurantes/1", ajustes())
    assert por_numero.xpath("//link[@rel='canonical']/@href")[0].endswith("/terminos")
    assert "/terminos/restaurantes/2" in abrir("/terminos", ajustes()).xpath("//a/@href")
    assert "Esta versión empieza a valer" in leer(abrir("/terminos/restaurantes/2", ajustes()))


@pytest.mark.ac("AC-49.23")
def test_el_numero_anunciado_sigue_abriendo_cuando_ya_vale(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Es el enlace que llevó el correo de los 30 días."""
    nueva_version(carpeta, "terminos", SEGUNDA)
    ponte_en(monkeypatch, SEGUNDA)
    pagina = abrir("/terminos/restaurantes/2")
    assert "empieza a valer" not in leer(pagina) and "Lo nuevo." in leer(pagina)
    assert pagina.xpath("//link[@rel='canonical']/@href")[0].endswith("/terminos")


@pytest.mark.ac("AC-49.23")
def test_un_ano_distinto_se_dice_en_las_dos_fechas(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva_version(carpeta, "aviso-de-privacidad", date(2028, 1, 15))
    ponte_en(monkeypatch, date(2028, 2, 1))
    assert "valió del 8 de febrero de 2027 al 14 de enero de 2028." in leer(abrir("/privacidad/1"))


@pytest.mark.ac("AC-49.23")
def test_una_version_que_se_corrigio_antes_de_valer_no_se_ofrece(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva_version(carpeta, "terminos", SEGUNDA, "Con un error.")
    nueva_version(carpeta, "terminos", SEGUNDA, "Ya corregida.")
    for dia in (PRIMERA, SEGUNDA):
        ponte_en(monkeypatch, dia)
        assert paginas_legales.pagina("/terminos/restaurantes/2", de_produccion()) is None
        assert "/terminos/restaurantes/2" not in crudo("/terminos")
        assert "Ya corregida." in crudo("/terminos/restaurantes/3")


@pytest.mark.ac("AC-49.23")
@pytest.mark.parametrize(
    "ruta",
    [
        "/privacidad/2",
        "/privacidad/0",
        "/privacidad/01",
        "/privacidad/-1",
        "/privacidad/1.0",
        "/privacidad/١",  # un uno en cifras árabes: `int()` lo entiende
        "/privacidad/1/2",
        "/privacidad/99999999999999999999999999",
        "/privacidad//1",
        "/privacidad/1 ",
        "/privacidad/1\n",
        "/privacidad/otra",
        "/privacidad/personal/2",
        "/terminos/1",
        "/terminos/comensal",
        "/terminos/restaurantes",
        "/terminos/comensal/2",
        "/acerca/1",
        "/derechos-de-autor/1",
        "/privacidad/indice.json",
        "/privacidad/../terminos",
        "/privacidad/estilo-0000000000000000.css",
    ],
)
def test_lo_que_no_existe_no_tiene_pagina(carpeta: Path, ruta: str) -> None:
    assert paginas_legales.pagina(ruta, de_produccion()) is None


@pytest.mark.ac("AC-49.6")
def test_la_copia_de_trabajo_no_tiene_numero(sin_congelar: Path) -> None:
    assert paginas_legales.pagina("/privacidad", ajustes()) is not None
    assert paginas_legales.pagina("/privacidad/1", ajustes()) is None


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("cambio", [{"LEGAL_PUBLICAR": None}, {"LEGAL_DOMICILIO": None}])
def test_sin_publicar_no_hay_ninguna(carpeta: Path, cambio: dict[str, None]) -> None:
    los_ajustes = de_produccion(**cambio)
    hoja = paginas_legales.HOJA
    for ruta in (*PAGINAS, "/privacidad/1", hoja):
        assert paginas_legales.pagina(ruta, los_ajustes) is None, ruta


# ── Reclamar una foto ───────────────────────────────────────────────────────────────────────────


def correos(documento: HtmlElement) -> list[tuple[str, str, str, str]]:
    """`(botón, dirección, asunto, cuerpo)` de cada enlace `mailto:`, ya decodificado."""
    salida = []
    for enlace in documento.xpath("//a[starts-with(@href, 'mailto:')]"):
        partes = urlsplit(enlace.get("href"))
        assert "+" not in partes.query  # Mail lo dejaría escrito: un espacio va como %20
        assert enlace.get("href").isascii()
        campos = dict(p.split("=", 1) for p in partes.query.split("&"))
        assert set(campos) == {"subject", "body"}
        asunto, cuerpo = (unquote(campos[c], errors="strict") for c in ("subject", "body"))
        assert parse_qs(partes.query, errors="strict")["body"] == [cuerpo]
        salida.append((enlace.text_content(), partes.path, asunto, cuerpo))
    return salida


@pytest.mark.ac("AC-49.28")
def test_el_reclamo_abre_un_correo_ya_escrito(carpeta: Path) -> None:
    reclamo, respuesta = correos(abrir("/derechos-de-autor"))
    boton, direccion, asunto, cuerpo = reclamo
    assert (boton, direccion, asunto) == (
        "Escribir el reclamo",
        "hola@carta.cooking",
        "Derechos de autor",
    )
    assert cuerpo.split("\r\n\r\n") == [
        "1. Mi nombre completo:",
        "2. Reclamo algo mío, o de esta persona o empresa:",
        "3. Mi domicilio:",
        "4. Mi correo o teléfono, y otro correo si tengo:",
        "5. Qué foto, texto o dibujo es, y la dirección de la página donde está:",
        "6. Qué derecho tengo sobre eso y, en pocas palabras, qué pasó:",
        "Declaro bajo protesta de decir verdad que lo que digo es cierto, que de buena fe sé que "
        "ese uso no está autorizado y que soy titular del derecho o represento a quien lo es. "
        "Conozco la sanción del artículo 232 Quinquies de la Ley Federal del Derecho de Autor por "
        "dar información falsa.",
    ]
    boton, direccion, asunto, cuerpo = respuesta
    assert (boton, direccion, asunto) == (
        "Escribir la respuesta",
        "hola@carta.cooking",
        "Derechos de autor, respuesta del restaurante",
    )
    assert cuerpo.startswith("1. Mi nombre completo y mi restaurante:\r\n\r\n2. Mi domicilio:")
    assert "5. El documento que muestra que puedo usarlo, que adjunto, o la razón" in cuerpo
    assert cuerpo.endswith("por dar información falsa.")


@pytest.mark.ac("AC-49.28")
def test_los_dos_correos_caben_en_un_enlace(carpeta: Path) -> None:
    """Hay programas de correo que cortan lo que pasa de 2,000 caracteres."""
    enlaces = abrir("/derechos-de-autor").xpath("//a[starts-with(@href, 'mailto:')]/@href")
    assert len(enlaces) == 2 and max(map(len, enlaces)) < 2000


@pytest.mark.ac("AC-49.29")
def test_lo_mismo_queda_a_la_vista_para_copiarlo(carpeta: Path) -> None:
    documento = abrir("/derechos-de-autor")
    bloques = documento.xpath("//section[.//a[starts-with(@href, 'mailto:')]]")
    assert len(bloques) == 2
    for bloque, (_, direccion, asunto, cuerpo) in zip(bloques, correos(documento), strict=True):
        a_la_vista = [" ".join(d.text_content().split()) for d in bloque.xpath(".//dd")]
        assert a_la_vista[:2] == [direccion, asunto]
        texto = [" ".join(p.text_content().split()) for p in bloque.xpath(".//dd[3]/p")]
        assert texto == cuerpo.split("\r\n\r\n")


def test_lo_que_se_copia_sale_escapado(carpeta: Path) -> None:
    """Una etiqueta no llega hasta aquí, el lector la rechaza; un `&lt;` escrito, sí."""
    for archivo in (
        carpeta / "frases-de-las-pantallas.md",
        carpeta / "versiones" / "frases-de-las-pantallas" / "1.md",
    ):
        escrito = archivo.read_text("utf-8")
        assert escrito.count("1. Mi nombre completo:\n") == 1
        archivo.write_text(
            escrito.replace("1. Mi nombre completo:\n", "1. Mi nombre &lt;completo:\n"), "utf-8"
        )
    documento = abrir("/derechos-de-autor")
    primero = documento.xpath("(//section//dd[3])[1]/p[1]")[0]
    assert primero.text_content() == "1. Mi nombre &lt;completo:"
    assert correos(documento)[0][3].startswith("1. Mi nombre &lt;completo:")


@pytest.mark.ac("AC-49.28")
def test_junto_a_cada_boton_dice_a_quien_le_llega_y_enlaza_la_seccion_4(carpeta: Path) -> None:
    """Quien reclama lee qué pasa con su reclamo, y el restaurante, a quién le damos su respuesta."""
    documento = abrir("/derechos-de-autor")
    reclamo, respuesta = documento.xpath("//section[.//a[starts-with(@href, 'mailto:')]]")
    al_reclamar = "Le avisamos al restaurante y, si contesta, te mandamos una copia."
    al_contestar = "nos llega por correo y le mandamos una copia a quien reclamó."
    assert al_reclamar in reclamo.text_content() and al_reclamar not in respuesta.text_content()
    assert al_contestar in respuesta.text_content() and al_contestar not in reclamo.text_content()
    for bloque, junto in ((reclamo, "junto_al_reclamo"), (respuesta, "junto_a_la_respuesta")):
        texto = bloque.text_content()
        (boton,) = bloque.xpath(".//a[starts-with(@href, 'mailto:')]/text()")
        # El título de la frase, que es lo que lee legal, nombra este botón.
        assert textos_legales.FRASES[junto].endswith(f"junto al botón «{boton}»")
        assert bloque.xpath(".//a[text()='aviso de privacidad']/@href") == [
            "/privacidad#privacidad-4"
        ]
        # Antes del botón: se lee antes de tocarlo.
        assert texto.index("nos llega por correo") < texto.index("Escribir")
    (seccion,) = abrir("/privacidad").xpath("//*[@id='privacidad-4']")
    assert seccion.text_content() == "4. Si nos escribes"


@pytest.mark.ac("AC-49.28")
def test_la_pagina_del_reclamo_es_el_anexo_2_palabra_por_palabra(carpeta: Path) -> None:
    markdown = (carpeta / "terminos.md").read_text("utf-8")
    anexo = markdown[markdown.index("## Anexo 2.") :]
    esperado = [
        re.sub(r"^(#+ |\d+\. |- )", "", linea) for linea in anexo.splitlines() if linea.strip()
    ]
    leido = iter(leer(abrir("/derechos-de-autor")).split("\n"))
    assert len(esperado) >= 14
    assert [r for r in esperado if r not in leido] == []


@pytest.mark.ac("AC-49.28")
def test_cada_correo_va_bajo_la_parte_del_anexo_que_lo_explica(carpeta: Path) -> None:
    pagina = " ".join(abrir("/derechos-de-autor").text_content().split())
    orden = [
        "Si algo publicado en Carta es tuyo y no diste permiso",
        "Escribir el reclamo",
        "Si quitamos algo tuyo por error",
        "Escribir la respuesta",
        "Si pasa varias veces",
    ]
    lugares = [pagina.index(o) for o in orden]
    assert lugares == sorted(lugares)


@pytest.mark.ac("AC-49.28")
def test_si_legal_cambia_un_titulo_del_anexo_los_correos_no_desaparecen(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for archivo in (carpeta / "terminos.md", carpeta / "versiones" / "terminos" / "1.md"):
        escrito = archivo.read_text("utf-8")
        archivo.write_text(escrito.replace("### Si quitamos algo tuyo", "### Cuando quitamos algo"))
    assert [c[0] for c in correos(abrir("/derechos-de-autor"))] == [
        "Escribir el reclamo",
        "Escribir la respuesta",
    ]


# ── Si algo falla ───────────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.7")
def test_si_una_pagina_no_se_puede_armar_el_error_no_lleva_ningun_dato(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def falla(*_: object, **__: object) -> str:
        raise ValueError(f"<p>{NOMBRE}, con domicilio en {DOMICILIO}</p>")

    crudo("/acerca")  # ya publicados: con un fallo así antes, no se publicarían
    monkeypatch.setattr(paginas_legales, "a_html", falla)
    with pytest.raises(PaginaIlegible) as error:
        paginas_legales.pagina("/privacidad", de_produccion())
    assert str(error.value) == "/privacidad: no se pudo armar (ValueError)"
    # Sin la excepción de antes encadenada: el registro y Sentry escriben toda la cadena.
    assert error.value.__cause__ is None and error.value.__context__ is None


@pytest.mark.ac("AC-49.23")
def test_cada_pagina_lee_el_dia_una_sola_vez(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A medianoche, dos lecturas darían los textos de un día con las versiones del otro."""
    nueva_version(carpeta, "aviso-de-privacidad", SEGUNDA)
    dias = [SEGUNDA - timedelta(days=1), SEGUNDA]
    leidos: list[date] = []

    def hoy(ahora: object = None) -> date:
        leidos.append(dias[len(leidos) % 2])
        return leidos[-1]

    monkeypatch.setattr(versiones_legales, "hoy", hoy)
    for ruta in (*PAGINAS, "/privacidad/1", "/privacidad/2", paginas_legales.HOJA):
        for _ in dias:  # una vez cada lado de la medianoche
            antes = len(leidos)
            assert paginas_legales.pagina(ruta, de_produccion()) is not None
            assert len(leidos) == antes + 1, ruta


@pytest.mark.ac("AC-49.23")
def test_una_anunciada_que_no_se_puede_leer_no_se_lleva_a_la_vigente(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva_version(carpeta, "aviso-de-privacidad", SEGUNDA)
    (carpeta / "versiones" / "aviso-de-privacidad" / "2.md").write_text("Un ![x](y).\n")
    textos_legales.olvidar()
    assert "Carta es el menú por código QR" in crudo("/privacidad")
    with pytest.raises(PaginaIlegible, match=r"^/privacidad/2: no se pudo armar \(ErrorTexto\)$"):
        paginas_legales.pagina("/privacidad/2", de_produccion())


@pytest.mark.ac("AC-49.2")
def test_la_hoja_de_estilo_deja_crecer_la_letra_y_solo_pide_lo_de_carta() -> None:
    estilo = (Path(paginas_legales.__file__).with_name("paginas_legales.css")).read_text("utf-8")
    assert not re.search(r"font(-size)?:[^;]*\dpx", estilo)
    assert "@import" not in estilo
    fuentes = re.findall(r"url\('([^']+)'\)", estilo)
    assert len(fuentes) == 2 and all(f.startswith("/fonts/") for f in fuentes)
    publico = Path(__file__).resolve().parents[2] / "frontend" / "public"
    assert all((publico / f[1:]).is_file() for f in fuentes)


def test_no_lee_archivos_en_cada_visita(carpeta: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    primeras = [crudo(ruta) for ruta in PAGINAS]
    monkeypatch.setattr(Path, "read_text", lambda self, **_: pytest.fail(f"leyó {self}"))
    monkeypatch.setattr(paginas_legales, "a_html", lambda *_, **__: pytest.fail("se armó otra vez"))
    assert [crudo(ruta) for ruta in PAGINAS] == primeras
