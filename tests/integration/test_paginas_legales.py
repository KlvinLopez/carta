"""T-4.113 · Qué contesta el servidor en las páginas de los textos legales, en las dos direcciones y
con el `Host` escrito a mano (ADR-027 §1 y §2). Lo que dice cada página está en
`tests/unit/test_paginas_legales.py`."""

from __future__ import annotations

import html
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import event
from sqlalchemy.engine import Engine

from app.core import paginas_legales, textos_legales, versiones_legales
from app.core.config import settings
from app.main import create_app
from scripts.congelar_texto import congelar
from tests.cabeceras_pruebas import comprobar_carta, comprobar_panel, poner_firebase
from tests.dist_pruebas import construir_dist
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL
from tests.textos_pruebas import DATOS, carpeta_legal, congelar_todo, poner_numero

LAS_DOS = (SITIO_CARTA, SITIO_PANEL)
PAGINAS = ("/privacidad", "/privacidad/personal", "/terminos", "/acerca", "/derechos-de-autor")
HOJA = paginas_legales.HOJA
DIA = date(2027, 2, 8)
# Con un identificador puesto, dos respuestas iguales lo son byte por byte.
FIJO = {"X-Request-ID": "el-mismo-en-las-dos"}

Pedir = Callable[..., Awaitable[Response]]


@pytest.fixture(autouse=True)
def limpio() -> Iterator[None]:
    textos_legales.olvidar()
    yield
    textos_legales.olvidar()


@pytest.fixture
def aplicacion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    monkeypatch.setattr(settings, "FRONTEND_DIST", str(construir_dist(tmp_path / "dist")))
    monkeypatch.setattr(settings, "R2_URL_PUBLICA", None)
    monkeypatch.setattr(settings, "ENTORNO", "pruebas")
    poner_firebase(monkeypatch)
    return create_app()


@pytest.fixture
async def pedir(aplicacion: FastAPI) -> AsyncIterator[Pedir]:
    transporte = ASGITransport(app=aplicacion, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url="http://nadie.ejemplo") as http:

        async def una(host: str, metodo: str, ruta: str, **extra: Any) -> Response:
            cabeceras = {"Host": host, **FIJO, **extra.pop("headers", {})}
            return await http.request(metodo, ruta, headers=cabeceras, **extra)

        yield una


def encender(monkeypatch: pytest.MonkeyPatch, **cambios: str | None) -> None:
    valores = {
        "LEGAL_PUBLICAR": "si",
        **DATOS,
        **cambios,
    }
    for variable, valor in valores.items():
        puesto = SecretStr(valor) if valor and variable != "LEGAL_PUBLICAR" else valor
        monkeypatch.setattr(settings, variable, puesto)
    textos_legales.olvidar()


@pytest.fixture
def publicados(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Los textos en vigor desde el 8 de febrero, con el reloj en ese día."""
    carpeta = carpeta_legal(tmp_path)
    congelar_todo(carpeta, DIA)
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", carpeta)
    monkeypatch.setattr(versiones_legales, "hoy", lambda ahora=None: DIA)
    encender(monkeypatch)
    return carpeta


def todo(respuesta: Response) -> tuple[int, bytes, dict[str, str]]:
    """Lo que ve quien llama. `X-Carta-Worker` sólo existe con `ENTORNO=pruebas`, por dentro."""
    propias = ("date", "x-carta-worker")
    cabeceras = {k: v for k, v in respuesta.headers.items() if k not in propias}
    return respuesta.status_code, respuesta.content, cabeceras


# ── Publicadas ──────────────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.1")
@pytest.mark.ac("AC-49.2")
@pytest.mark.parametrize("ruta", PAGINAS)
async def test_cada_pagina_abre_igual_en_las_dos_direcciones(
    pedir: Pedir, publicados: Path, ruta: str
) -> None:
    carta, panel = [await pedir(host, "GET", ruta) for host in LAS_DOS]
    assert carta.status_code == panel.status_code == 200
    assert carta.content == panel.content
    for respuesta in (carta, panel):
        assert respuesta.headers["content-type"] == "text/html; charset=utf-8"
        # **No quites `no-transform` para que se comprima.** Sin él, Cloudflare cambia cada
        # `mailto:` por un script suyo, y el botón del reclamo deja de abrir el correo (ADR-027 §1).
        assert respuesta.headers["cache-control"] == "no-cache, no-transform"
        assert respuesta.headers["x-robots-tag"] == "noindex, noarchive"
        assert "set-cookie" not in respuesta.headers and not respuesta.cookies
        assert "last-modified" not in respuesta.headers
    comprobar_carta(carta)
    comprobar_panel(panel)


@pytest.mark.ac("AC-49.2")
async def test_la_politica_es_la_de_siempre_en_cada_direccion(
    pedir: Pedir, publicados: Path
) -> None:
    """Ni la CSP ni Trusted Types se abren para estas páginas."""
    for host, otra in ((SITIO_CARTA, "/"), (SITIO_PANEL, "/admin")):
        de_siempre = (await pedir(host, "GET", otra)).headers["content-security-policy"]
        for ruta in (*PAGINAS, HOJA):
            respuesta = await pedir(host, "GET", ruta)
            assert respuesta.headers["content-security-policy"] == de_siempre, (host, ruta)
        assert "require-trusted-types-for 'script'" in de_siempre
        assert "unsafe-inline" not in de_siempre.split("style-src")[1].split(";")[0]


@pytest.mark.ac("AC-49.2")
async def test_la_hoja_de_estilo_se_guarda_un_ano_y_una_de_otra_version_no_existe(
    pedir: Pedir, publicados: Path
) -> None:
    for host in LAS_DOS:
        pagina = await pedir(host, "GET", "/privacidad")
        assert f'<link rel="stylesheet" href="{HOJA}">' in pagina.text
        hoja = await pedir(host, "GET", HOJA)
        assert (hoja.status_code, hoja.headers["content-type"]) == (200, "text/css; charset=utf-8")
        assert hoja.headers["cache-control"] == "public, max-age=31536000, immutable"
        otra = await pedir(host, "GET", "/privacidad/estilo-0123456789abcdef.css")
        assert otra.status_code == 404


@pytest.mark.ac("AC-49.1")
@pytest.mark.parametrize("ruta", [*PAGINAS, HOJA])
async def test_head_y_la_copia_que_ya_se_tiene(pedir: Pedir, publicados: Path, ruta: str) -> None:
    for host in LAS_DOS:
        entera = await pedir(host, "GET", ruta)
        solo_cabeceras = await pedir(host, "HEAD", ruta)
        assert solo_cabeceras.content == b""
        assert todo(solo_cabeceras)[2] == todo(entera)[2]
        assert int(solo_cabeceras.headers["content-length"]) == len(entera.content)
        huella = entera.headers["etag"]
        for metodo in ("GET", "HEAD"):
            for enviada in (huella, f"W/{huella}", f'"otra", {huella}'):
                sin_cambios = await pedir(host, metodo, ruta, headers={"If-None-Match": enviada})
                assert (sin_cambios.status_code, sin_cambios.content) == (304, b"")
                assert sin_cambios.headers["etag"] == huella
                assert sin_cambios.headers["cache-control"] == entera.headers["cache-control"]
        assert (await pedir(host, "GET", ruta, headers={"If-None-Match": '"otra"'})).content


@pytest.mark.ac("AC-49.6")
@pytest.mark.parametrize("cambia", ["un dato", "el texto"])
async def test_al_cambiar_el_texto_o_un_dato_ya_no_vale_la_copia_guardada(
    pedir: Pedir, publicados: Path, monkeypatch: pytest.MonkeyPatch, cambia: str
) -> None:
    async def huellas() -> dict[str, str]:
        return {r: (await pedir(SITIO_CARTA, "GET", r)).headers["etag"] for r in PAGINAS}

    antes = await huellas()
    assert await huellas() == antes
    if cambia == "un dato":
        encender(monkeypatch, LEGAL_DOMICILIO="Avenida Inventada 505, Colonia Ficticia")
        nuevas, trae = set(PAGINAS) - {"/derechos-de-autor"}, "Avenida Inventada 505"
    else:
        archivo = publicados / "aviso-de-privacidad.md"
        archivo.write_text(archivo.read_text("utf-8") + "\nLo nuevo.\n", encoding="utf-8")
        poner_numero(publicados, "aviso-de-privacidad", 2)
        congelar(
            publicados,
            texto="aviso-de-privacidad",
            desde=DIA,
            motivo="cambio",
            anunciada_el=DIA,
            que_cambia="Un punto",
        )
        textos_legales.olvidar()
        nuevas, trae = {"/privacidad"}, "Lo nuevo."
    for host in LAS_DOS:
        for ruta, vieja in antes.items():
            respuesta = await pedir(host, "GET", ruta, headers={"If-None-Match": vieja})
            if ruta in nuevas:
                assert respuesta.status_code == 200 and trae in respuesta.text, ruta
                assert respuesta.headers["etag"] != vieja
            else:
                assert respuesta.status_code == 304, ruta


@pytest.mark.ac("AC-49.1")
async def test_una_barra_al_final_no_deja_a_nadie_fuera(pedir: Pedir, publicados: Path) -> None:
    for ruta in PAGINAS:
        assert todo(await pedir(SITIO_CARTA, "GET", f"{ruta}/")) == todo(
            await pedir(SITIO_CARTA, "GET", ruta)
        )
        assert (await pedir(SITIO_CARTA, "GET", f"{ruta}//")).status_code == 404


@pytest.mark.ac("AC-49.23")
async def test_un_numero_que_no_existe_u_otro_metodo_es_una_ruta_inventada(
    pedir: Pedir, publicados: Path
) -> None:
    for host in LAS_DOS:
        inventada = todo(await pedir(host, "GET", "/no-existe"))
        for ruta in ("/privacidad/2", "/terminos/1", "/acerca/1", "/privacidad/%2e%2e/terminos"):
            assert todo(await pedir(host, "GET", ruta)) == inventada, ruta
        for metodo in ("POST", "PUT", "DELETE", "OPTIONS"):
            inventada_asi = todo(await pedir(host, metodo, "/no-existe"))
            for ruta in PAGINAS:
                assert todo(await pedir(host, metodo, ruta)) == inventada_asi, (metodo, ruta)


@pytest.mark.ac("AC-49.1")
async def test_no_consulta_la_base(pedir: Pedir, publicados: Path) -> None:
    sentencias: list[str] = []

    def anotar(_c: Any, _cur: Any, sentencia: str, *_: Any) -> None:
        sentencias.append(sentencia)

    event.listen(Engine, "before_cursor_execute", anotar)
    try:
        for ruta in PAGINAS:
            assert (await pedir(SITIO_CARTA, "GET", ruta)).status_code == 200
    finally:
        event.remove(Engine, "before_cursor_execute", anotar)
    assert sentencias == []


@pytest.mark.ac("AC-49.23")
async def test_la_que_se_anuncia_pasa_a_valer_a_la_medianoche_sin_reiniciar_nada(
    pedir: Pedir, publicados: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    nueva = DIA + timedelta(days=40)
    archivo = publicados / "terminos.md"
    archivo.write_text(archivo.read_text("utf-8") + "\nLo nuevo.\n", encoding="utf-8")
    poner_numero(publicados, "terminos", 2)
    congelar(
        publicados,
        texto="terminos",
        desde=nueva,
        motivo="cambio",
        anunciada_el=DIA,
        que_cambia="Un punto",
    )
    textos_legales.olvidar()
    for dia, trae in ((nueva - timedelta(days=1), False), (nueva, True)):
        monkeypatch.setattr(versiones_legales, "hoy", lambda ahora=None, dia=dia: dia)
        pagina = await pedir(SITIO_PANEL, "GET", "/terminos")
        assert ("Lo nuevo." in pagina.text) is trae
        assert (await pedir(SITIO_PANEL, "GET", "/terminos/restaurantes/2")).status_code == 200


# ── Sin publicar ────────────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize(
    "cambios",
    [
        {"LEGAL_PUBLICAR": None},
        {"LEGAL_PUBLICAR": "no"},
        {"LEGAL_PUBLICAR": "true"},
        {"LEGAL_DOMICILIO": None},
        {"LEGAL_NOMBRE": "[NOMBRE DEL RESPONSABLE]"},
    ],
    ids=["apagados", "no", "true", "sin domicilio", "sin llenar"],
)
async def test_sin_publicar_contestan_byte_por_byte_como_una_ruta_inventada(
    pedir: Pedir, publicados: Path, monkeypatch: pytest.MonkeyPatch, cambios: dict[str, str | None]
) -> None:
    encender(monkeypatch, **cambios)
    rutas = [*PAGINAS, "/privacidad/", "/privacidad/1", "/terminos/restaurantes/1", HOJA]
    for host in (*LAS_DOS, "otro.ejemplo"):
        for metodo in ("GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "INVENTADO"):
            inventada = await pedir(host, metodo, "/no-existe")
            assert inventada.status_code == 404
            for ruta in rutas:
                respuesta = await pedir(host, metodo, ruta)
                assert todo(respuesta) == todo(inventada), (host, metodo, ruta)
        # Con lo que traiga un navegador o un programa: ni la copia guardada ni un cuerpo cambian.
        extras: list[tuple[str, dict[str, Any]]] = [
            ("GET", {"headers": {"If-None-Match": "*", "Cookie": "carta_invitado=x"}}),
            ("POST", {"content": b"x" * (30 * 1024 * 1024)}),
        ]
        for metodo, extra in extras:
            inventada = await pedir(host, metodo, "/no-existe", **extra)
            respuesta = await pedir(host, metodo, "/privacidad", **extra)
            assert todo(respuesta) == todo(inventada), (host, metodo)


@pytest.mark.ac("AC-49.1")
async def test_por_otro_nombre_no_existen(pedir: Pedir, publicados: Path) -> None:
    for ruta in PAGINAS:
        assert (await pedir("otro.ejemplo", "GET", ruta)).status_code == 404


# ── Si algo falla ───────────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.7")
async def test_un_fallo_no_lleva_un_pedazo_de_la_pagina_a_ningun_lado(
    pedir: Pedir,
    publicados: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """El registro tacha los datos tal cual, pero no como quedan escapados en HTML."""
    malo = "Calle <Uno & \"Dos\" 3, Colonia 'Cuatro'"
    encender(monkeypatch, LEGAL_DOMICILIO=malo)
    assert (await pedir(SITIO_CARTA, "GET", "/acerca")).status_code == 200  # ya publicados
    de_verdad = paginas_legales.a_html

    def falla(*a: Any, **k: Any) -> str:
        raise ValueError(de_verdad(*a, **k) or "nada")

    monkeypatch.setattr(paginas_legales, "a_html", falla)
    with caplog.at_level(logging.DEBUG):
        for host in LAS_DOS:
            respuesta = await pedir(host, "GET", "/privacidad")
            assert respuesta.status_code == 500
            assert respuesta.json()["error"]["codigo"] == "ERROR_INTERNO"
            assert respuesta.headers["cache-control"] == "no-store"
    formateador = logging.getLogger().handlers[0].formatter or logging.Formatter()
    escrito = "\n".join(
        [caplog.text, *(formateador.format(r) for r in caplog.records), respuesta.text]
    )
    assert "/privacidad: no se pudo armar (ValueError)" in escrito
    for pedazo in ("Calle", "Colonia", html.escape(malo), DATOS["LEGAL_NOMBRE"], "<p>"):
        assert pedazo not in escrito, pedazo


@pytest.mark.ac("AC-49.7")
async def test_una_pagina_que_no_se_puede_armar_se_registra_una_vez_al_dia(
    pedir: Pedir,
    publicados: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Cualquiera puede recargarla: en cada visita, llenaría el registro y Sentry."""
    de_verdad = paginas_legales._armar
    rotas = {"/privacidad", "/terminos"}

    def falla(publicacion: Any, dia: date, ruta: str, *mas: Any) -> Any:
        if ruta in rotas:
            raise ValueError("algo")
        return de_verdad(publicacion, dia, ruta, *mas)

    monkeypatch.setattr(paginas_legales, "_armar", falla)

    async def visitar() -> list[str]:
        """Las páginas que salieron en el registro, tras tres visitas a cada una."""
        caplog.clear()
        contestaron = []
        for _ in range(3):
            for host in LAS_DOS:
                assert (await pedir(host, "GET", "/acerca")).status_code == 200
                contestaron += [
                    todo(await pedir(host, "GET", r)) for r in ("/privacidad", "/terminos")
                ]
        for estado, cuerpo, cabeceras in contestaron:
            assert estado == 500 and cabeceras["cache-control"] == "no-store"
            assert b'"ERROR_INTERNO"' in cuerpo and "content-security-policy" in cabeceras
        # Quien la pide no nota si ya se registró: la misma respuesta en las dos direcciones.
        assert len({cuerpo for _, cuerpo, _ in contestaron}) == 1
        assert len({frozenset(c.items()) for _, _, c in contestaron}) == len(LAS_DOS)
        errores = [r for r in caplog.records if r.levelno >= logging.ERROR]
        assert all(r.exc_info for r in errores)
        return [str(r.exc_info[1]) for r in errores if r.exc_info]

    una_vez = [f"{ruta}: no se pudo armar (ValueError)" for ruta in ("/privacidad", "/terminos")]
    with caplog.at_level(logging.INFO):
        assert await visitar() == una_vez
        assert await visitar() == []
        manana = DIA + timedelta(days=1)
        monkeypatch.setattr(versiones_legales, "hoy", lambda ahora=None: manana)
        assert await visitar() == una_vez
        rotas.clear()  # arreglada, vuelve sola
        assert (await pedir(SITIO_CARTA, "GET", "/privacidad")).status_code == 200
