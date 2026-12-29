"""`GET /p/textos` y `GET /admin/textos` (ADR-027 §4, T-4.112): apagados y encendidos, por su
dirección, sin cookie ni token, con `ETag` y sin leer archivos en cada petición."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import SecretStr

from app.api.publico import limites
from app.core import textos_legales
from app.core.config import settings
from tests.sitios_pruebas import SITIO_CARTA, SITIO_PANEL
from tests.textos_pruebas import DATOS, carpeta_legal

P = "/api/v1/p/textos"
ADMIN = "/api/v1/admin/textos"
APAGADO_COMENSAL = {
    "publicados": False,
    "en_revision": False,
    "aviso": None,
    "al_unirse": None,
    "bajo_la_nota": None,
}
APAGADO_DUENO = {
    "publicados": False,
    "en_revision": False,
    "aviso": None,
    "acepto_al_crear": None,
    "version_terminos": None,
}


def _poner(monkeypatch: pytest.MonkeyPatch, interruptor: str | None, **datos: str | None) -> None:
    monkeypatch.setattr(settings, "LEGAL_PUBLICAR", interruptor)
    for variable, valor in {**DATOS, **datos}.items():
        monkeypatch.setattr(settings, variable, None if valor is None else SecretStr(valor))


@pytest.fixture(autouse=True)
def limpio(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Cada prueba empieza apagada, sin importar lo que haya en el entorno."""
    _poner(monkeypatch, None, LEGAL_NOMBRE=None, LEGAL_DOMICILIO=None, LEGAL_LUGAR=None)
    textos_legales.olvidar()
    yield
    textos_legales.olvidar()


def texto_de(trozos: list[dict[str, Any]]) -> str:
    return "".join(t["texto"] for t in trozos)


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("interruptor", [None, "no"])
async def test_apagados_no_hay_nada_aunque_los_datos_esten(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch, interruptor: str | None
) -> None:
    _poner(monkeypatch, interruptor)
    for ruta, esperado in ((P, APAGADO_COMENSAL), (ADMIN, APAGADO_DUENO)):
        respuesta = await cliente.get(ruta)
        assert respuesta.status_code == 200 and respuesta.json() == esperado, respuesta.text
        assert "set-cookie" not in respuesta.headers
    assert textos_legales.biblioteca.cache_info().currsize == 0  # no se leyó ningún archivo


@pytest.mark.ac("AC-49.6")
async def test_encendidos_con_un_dato_vacio_siguen_apagados(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    for vacio in (None, "   "):
        _poner(monkeypatch, "si", LEGAL_DOMICILIO=vacio)
        assert (await cliente.get(P)).json() == APAGADO_COMENSAL
        assert (await cliente.get(ADMIN)).json() == APAGADO_DUENO


@pytest.mark.ac("AC-49.3")
async def test_encendidos_el_comensal_recibe_su_aviso_y_sus_dos_frases(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", carpeta_legal(tmp_path))
    _poner(monkeypatch, "si")
    respuesta = await cliente.get(P)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()

    assert cuerpo["publicados"] and cuerpo["en_revision"]  # nada congelado todavía
    assert cuerpo["aviso"]["version"] == 1
    leido = "\n".join(texto_de(b.get("trozos", [])) for b in cuerpo["aviso"]["bloques"])
    assert DATOS["LEGAL_NOMBRE"] in leido and DATOS["LEGAL_DOMICILIO"] in leido
    assert "[" not in leido
    assert "Aviso corto para quien come" not in leido  # el nombre del archivo es de quien lo edita
    assert cuerpo["aviso"]["bloques"][0]["tipo"] == "parrafo"
    assert texto_de(cuerpo["al_unirse"]) and texto_de(cuerpo["bajo_la_nota"])
    enlaces = {t["enlace"] for t in cuerpo["al_unirse"] if t["enlace"]}
    assert enlaces == {"/terminos#comensal"}
    assert LUGAR_NO_SALE not in respuesta.text


LUGAR_NO_SALE = DATOS["LEGAL_LUGAR"]  # la ciudad sólo va en los términos


@pytest.mark.ac("AC-49.3")
async def test_encendidos_el_dueno_recibe_su_aviso_la_frase_y_la_version(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _poner(monkeypatch, "si")
    respuesta = await cliente.get(ADMIN)  # sin token
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    assert cuerpo["version_terminos"] == 1 and cuerpo["aviso"]["version"] == 1
    primero = cuerpo["aviso"]["bloques"][0]
    assert primero["tipo"] == "parrafo" and texto_de(primero["trozos"]) == "Tus datos en Carta"
    assert {t["enlace"] for t in cuerpo["acepto_al_crear"] if t["enlace"]} == {
        "/terminos#restaurantes",
        "/privacidad",
    }


@pytest.mark.parametrize("ruta", [P, ADMIN])
async def test_un_token_o_una_cookie_cualquiera_no_cambian_nada(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch, ruta: str
) -> None:
    _poner(monkeypatch, "si")
    limpia = await cliente.get(ruta)
    sucia = await cliente.get(
        ruta, headers={"Authorization": "Bearer basura", "Cookie": "carta_invitado=basura"}
    )
    assert sucia.status_code == 200 and sucia.content == limpia.content
    assert "set-cookie" not in sucia.headers


@pytest.mark.parametrize("ruta", [P, ADMIN])
async def test_con_etag_se_contesta_304_y_cambia_al_cambiar_el_estado(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch, ruta: str
) -> None:
    apagada = await cliente.get(ruta)
    etag = apagada.headers["etag"]
    assert apagada.headers["cache-control"] == "public, max-age=300"
    igual = await cliente.get(ruta, headers={"If-None-Match": etag})
    assert igual.status_code == 304 and not igual.content and igual.headers["etag"] == etag
    debil = await cliente.get(ruta, headers={"If-None-Match": f"W/{etag}"})
    assert debil.status_code == 304

    _poner(monkeypatch, "si")
    encendida = await cliente.get(ruta, headers={"If-None-Match": etag})
    assert encendida.status_code == 200 and encendida.headers["etag"] != etag
    # Otro worker, con la memoria vacía, da la misma versión y el mismo ETag.
    textos_legales.olvidar()
    otra = await cliente.get(ruta)
    assert otra.headers["etag"] == encendida.headers["etag"]


async def test_no_lee_archivos_en_cada_peticion(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _poner(monkeypatch, "si")
    await cliente.get(P)
    await cliente.get(ADMIN)
    leidos: list[Path] = []
    original = Path.read_text

    def anotar(self: Path, *args: Any, **kwargs: Any) -> str:
        leidos.append(self)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", anotar)
    monkeypatch.setattr(Path, "read_bytes", lambda self: pytest.fail(f"leyó {self}"))
    for _ in range(50):
        assert (await cliente.get(P)).status_code == 200
        assert (await cliente.get(ADMIN)).status_code == 200
    assert leidos == []


async def test_cada_direccion_sirve_solo_la_suya(cliente: AsyncClient) -> None:
    carta = await cliente.get(P, headers={"Host": SITIO_PANEL})
    assert carta.status_code == 404
    panel = await cliente.get(ADMIN, headers={"Host": SITIO_CARTA})
    assert panel.status_code == 410
    assert panel.json()["error"]["codigo"] == "PANEL_EN_OTRA_DIRECCION"


async def test_cuenta_en_los_limites_del_comensal(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(limites, "por_ip", limites.VentanaMovil(2))
    assert (await cliente.get(P)).status_code == 200
    assert (await cliente.get(P)).status_code == 200
    tope = await cliente.get(P)
    assert tope.status_code == 429 and tope.headers["retry-after"]


@pytest.mark.ac("AC-49.7")
async def test_las_metricas_no_llevan_los_datos(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _poner(monkeypatch, "si")
    await cliente.get(P)
    await cliente.get(ADMIN)
    monkeypatch.setattr(settings, "METRICAS_TOKEN", SecretStr("m" * 40))
    metricas = await cliente.get("/metrics", headers={"Authorization": "Bearer " + "m" * 40})
    assert metricas.status_code == 200 and "textos" in metricas.text
    assert not [v for v in DATOS.values() if v in metricas.text]
