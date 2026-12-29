"""T-4.39 · La tabla de las dos direcciones y su filtro (`app/core/sitios.py`, ADR-023 §2).

La tabla se compara con **otra lista, escrita aquí a mano** (`ESPERADO`): si las pruebas le
preguntaran a la tabla dónde vive cada ruta, una fila en la dirección equivocada pasaría igual. Y
una ruta que nadie puso en ninguna de las dos listas falla con su nombre (AC-43.4).
"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from httpx import ASGITransport, AsyncClient
from starlette.responses import Response

from app.core import paginas_legales
from app.core import sitios as sitios_del_modulo
from app.core.config import settings
from app.core.estaticos import archivos_de_la_raiz
from app.core.sitios import (
    CARTA,
    CLAVE_SITIO,
    PANEL,
    TABLA,
    TABLA_DESARROLLO,
    MiddlewareSitios,
    Sitios,
)
from app.main import create_app
from tests.sitios_pruebas import BASE_DEL_CLIENTE, SITIO_CARTA, SITIO_PANEL, por_su_direccion

RAIZ = Path(__file__).resolve().parents[2]
CARTA_MX = "carta.cooking"
PANEL_MX = "panel.carta.cooking"
OTRO = "otro.ejemplo"

# Dónde contesta cada cosa: c = carta, p = panel, o = cualquier otro nombre.
ESPERADO_POR_PREFIJO = {"/api/v1/p": "c", "/api/v1/op": "c", "/api/v1/admin": "p"}
ESPERADO = {
    "/health": "cpo",
    "/ready": "cpo",
    "/openapi.json": "c",
    "/metrics": "c",
    "/metrics/": "c",
    "/metrics/prueba-de-error": "c",
    "/metrics/prueba-de-error/": "c",
    "/assets": "cp",
    "/panel-assets": "p",
    "/fonts": "cp",
    # Los archivos de la raíz del build.
    "/index.html": "c",
    "/sw.js": "cp",  # en el panel, el de apagado (AC-43.14)
    "/manifest.webmanifest": "c",
    "/compartir.png": "c",  # la vista previa de los chats (T-4.118)
    "/icono.svg": "cp",
    "/icono-180.png": "cp",
    "/icono-192.png": "cp",
    "/icono-512.png": "cp",
    "/icono-maskable.svg": "cp",
    "/icono-maskable-512.png": "cp",
    "/panel.html": "",  # nunca por su nombre
    "/avisos.html": "",  # nunca por su nombre: se entrega en `/admin/avisos/`
    # Lo que la SPA contesta y no es ni una ruta ni un archivo.
    "/": "c",
    "/m": "c",
    "/m/Zx9": "c",
    "/m/Zx9/menu": "c",
    "/staff/la-ceiba": "c",
    "/staff/la-ceiba/app.webmanifest": "c",  # el ícono del personal (T-4.70)
    "/admin": "p",
    "/admin/": "p",
    "/admin/personal": "p",
    "/admin/avisos": "p",
    "/admin/avisos/": "p",
    "/admin/avisos/sw.js": "p",
    "/admin/avisos/app.webmanifest": "p",
}
# Los textos legales (T-4.113): así, publicados; sin publicar, en ninguna parte.
ESPERADO_PUBLICADAS = {
    "/privacidad": "cp",
    "/privacidad/3": "cp",
    "/privacidad/personal": "cp",
    "/terminos": "cp",
    "/terminos/restaurantes/2": "cp",
    "/acerca": "cp",
    "/derechos-de-autor": "cp",
}
ESPERADO_EN_DESARROLLO = {
    "/almacen": "cp",
    "/docs": "cp",
    "/docs/oauth2-redirect": "cp",
    "/redoc": "cp",
}
# Lo que se parece a una fila y no lo es: 404 en todas partes.
PARECIDAS = [
    "/mx", "/metricas", "/staffx", "/administrador", "/ADMIN", "/api", "/api/v1", "/api/v1/",
    "/api/v1/panel", "/api/v1/publico", "/api/v1/operacion", "/api/v1/administrador",
    "/api/v2/admin", "//admin", "//api/v1/admin", "/x/admin", "/health/", "/healthz", "/ready/x",
    "/index.html/", "/index.html.bak", "/sw.js.map", "/.env", "/robots.txt", "", "*",
    "/privacidadx", "/terminos-y-condiciones", "/derechos",
]  # fmt: skip


def rutas_de(aplicacion: FastAPI) -> list[str]:
    """Todas las rutas y los montajes, con su prefijo; también los que no están en el contrato."""
    return sorted({str(c.path) for c in iter_route_contexts(aplicacion.routes)})


def archivos_del_build() -> list[str]:
    """Lo que `vite build` deja en la raíz: `public/` y lo que él escribe. Si hay un build de
    verdad en el árbol, también el suyo."""
    escritos = ["/index.html", "/panel.html", "/avisos.html", "/sw.js"]
    publicos = archivos_de_la_raiz(RAIZ / "frontend" / "public")
    assert "/manifest.webmanifest" in publicos
    return sorted({*escritos, *publicos, *archivos_de_la_raiz(RAIZ / "frontend" / "dist")})


def esperado_de(ruta: str) -> str:
    for prefijo, sitios in ESPERADO_POR_PREFIJO.items():
        if ruta.startswith(prefijo + "/"):
            return sitios
    todo = {**ESPERADO, **ESPERADO_PUBLICADAS, **ESPERADO_EN_DESARROLLO}
    assert ruta in todo, f"{ruta} no está en `ESPERADO`: ¿en qué dirección contesta?"
    return todo[ruta]


def sitios_de(entorno: str) -> Sitios:
    return Sitios(
        CARTA_MX,
        PANEL_MX,
        desarrollo=entorno == "desarrollo",
        local=entorno in ("desarrollo", "pruebas"),
    )


@pytest.fixture(params=["desarrollo", "pruebas", "staging", "produccion"])
def entorno(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(settings, "ENTORNO", request.param)
    return str(request.param)


# ---------------------------------------------------------------------------
# AC-43.4 · Nada sin clasificar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.4")
def test_toda_ruta_y_todo_archivo_de_la_raiz_tienen_direccion(entorno: str) -> None:
    rutas = rutas_de(create_app())
    # El recorrido las ve de verdad: las tres audiencias, lo que no está en el contrato y los
    # montajes. Sin esto, un cambio de FastAPI dejaría la lista vacía y la prueba en verde.
    assert len(rutas) > 60
    assert {"/metrics", "/assets", "/api/v1/admin/restaurantes", "/api/v1/op/mesas"} <= set(rutas)
    assert ("/docs" in rutas) == ("/almacen" in rutas) == (entorno == "desarrollo")

    sin_clasificar = sitios_de(entorno).sin_clasificar([*rutas, *archivos_del_build()])
    assert sin_clasificar == [], (
        f"Sin dirección: {sin_clasificar}. Añádelas a `TABLA` (app/core/sitios.py), en la carta, "
        "en el panel o en las dos, y a `ESPERADO` en esta prueba."
    )


@pytest.mark.ac("AC-43.4")
def test_una_ruta_o_un_archivo_nuevo_sin_clasificar_sale_por_su_nombre(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "ENTORNO", "pruebas")
    aplicacion = create_app()

    async def nueva() -> None: ...

    aplicacion.add_api_route("/api/v1/socios/{rid}", nueva, include_in_schema=False)
    aplicacion.add_api_route("/{lo_que_sea:path}", nueva)
    nuevas = [*rutas_de(aplicacion), *archivos_del_build(), "/robots.txt"]
    assert sitios_de("pruebas").sin_clasificar(nuevas) == [
        "/api/v1/socios/{rid}",
        "/robots.txt",
        "/{lo_que_sea:path}",
    ]


def test_ninguna_fila_sobra(entorno: str) -> None:
    """Una fila sin nada detrás es una puerta que alguien podría estrenar sin pensarlo."""
    existe = [*rutas_de(create_app()), *archivos_del_build(), "/", "/m", "/staff", "/admin"]
    existe += ["/admin/avisos/", *paginas_legales.HOJAS]
    filas = (*TABLA, *TABLA_DESARROLLO) if entorno == "desarrollo" else TABLA
    sobran = [f.ruta for f in filas if not any(f.cubre(ruta) for ruta in existe)]
    assert sobran == []


# ---------------------------------------------------------------------------
# AC-43.1, AC-43.2, AC-43.3 · Qué pasa el filtro, contra la lista escrita a mano
# ---------------------------------------------------------------------------


class Detras:
    """Lo que hay detrás del filtro: anota lo que le llega y responde 200."""

    def __init__(self) -> None:
        self.vistas: list[tuple[str, Any]] = []

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        self.vistas.append((scope.get("path", scope["type"]), scope.get(CLAVE_SITIO)))
        if scope["type"] == "http":
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"detras"})


async def pedir(
    ruta: str,
    host: str | bytes | Iterable[bytes],
    *,
    metodo: str = "GET",
    entorno: str = "pruebas",
    cruda: bytes | None = None,
    consulta: bytes = b"",
    tipo: str = "http",
    esquema: str = "http",
) -> tuple[Detras, list[dict[str, Any]]]:
    nombres = (
        [host.encode()] if isinstance(host, str) else [host] if isinstance(host, bytes) else host
    )
    scope: dict[str, Any] = {
        "type": tipo,
        "method": metodo,
        "scheme": esquema,
        "path": ruta,
        "raw_path": ruta.encode() if cruda is None else cruda,
        "query_string": consulta,
        "headers": [(b"host", n) for n in nombres],
    }
    enviado: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        raise AssertionError("el filtro no lee el cuerpo")

    async def send(mensaje: Any) -> None:
        enviado.append(mensaje)

    detras = Detras()
    await MiddlewareSitios(detras, sitios_de(entorno))(scope, receive, send)
    return detras, enviado


def _cabeceras(enviado: list[dict[str, Any]]) -> dict[str, str]:
    return {k.decode().lower(): v.decode() for k, v in enviado[0]["headers"]}


@pytest.mark.ac("AC-43.1", "AC-43.2", "AC-43.3")
@pytest.mark.parametrize("publicados", [True, False], ids=["publicados", "sin publicar"])
async def test_cada_ruta_contesta_solo_donde_dice_la_lista(
    entorno: str, publicados: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        sitios_del_modulo, "publicacion", lambda _: SimpleNamespace(publicados=publicados)
    )
    rutas = {*rutas_de(create_app()), *archivos_del_build(), *ESPERADO, *ESPERADO_PUBLICADAS}
    for ruta in sorted(rutas):
        existe_en = esperado_de(ruta) if publicados or ruta not in ESPERADO_PUBLICADAS else ""
        for letra, host in (("c", CARTA_MX), ("p", PANEL_MX), ("o", OTRO)):
            detras, enviado = await pedir(ruta, host, entorno=entorno)
            pasa = letra in existe_en
            assert bool(detras.vistas) is pasa, (ruta, host)
            if pasa:
                assert detras.vistas == [(ruta, {"c": CARTA, "p": PANEL, "o": None}[letra])]
            elif letra == "c" and ruta.startswith("/api/v1/admin/"):
                assert enviado[0]["status"] == 410, ruta
            elif (letra, ruta) == ("p", "/") or (letra == "c" and ruta.startswith("/admin")):
                assert enviado[0]["status"] == 302, (ruta, host)
            else:
                assert enviado[0]["status"] == 404, (ruta, host)


@pytest.mark.ac("AC-43.2")
@pytest.mark.parametrize("metodo", ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def test_ningun_metodo_abre_la_otra_direccion(metodo: str) -> None:
    for ruta, host in (
        ("/api/v1/p/sesion/entrar", PANEL_MX),
        ("/api/v1/op/entrar", PANEL_MX),
        ("/staff/la-ceiba", PANEL_MX),
        ("/m/Zx9", PANEL_MX),
        ("/metrics", PANEL_MX),
        ("/api/v1/admin/restaurantes", OTRO),
        ("/admin", OTRO),
        ("/api/v1/admin/restaurantes", CARTA_MX),
        ("/admin/personal", CARTA_MX),
    ):
        detras, enviado = await pedir(ruta, host, metodo=metodo)
        assert detras.vistas == [], (metodo, ruta, host)
        assert enviado[0]["status"] in (302, 404, 410)


@pytest.mark.parametrize("ruta", PARECIDAS)
async def test_lo_que_se_parece_a_una_fila_no_pasa(entorno: str, ruta: str) -> None:
    for host in (CARTA_MX, PANEL_MX, OTRO):
        detras, enviado = await pedir(ruta, host, entorno=entorno)
        assert detras.vistas == [], (ruta, host)
        assert enviado[0]["status"] == 404, (ruta, host)


async def test_lo_de_desarrollo_no_existe_fuera_de_desarrollo() -> None:
    for ruta in ESPERADO_EN_DESARROLLO:
        for cual in ("pruebas", "staging", "produccion"):
            for host in (CARTA_MX, PANEL_MX):
                assert (await pedir(ruta, host, entorno=cual))[0].vistas == [], (ruta, cual)


# ---------------------------------------------------------------------------
# AC-43.3 · El nombre del servidor
# ---------------------------------------------------------------------------

NOMBRES_BUENOS = [
    (b"carta.cooking", CARTA),
    (b"CARTA.Cooking", CARTA),
    (b"carta.cooking:443", CARTA),
    (b"carta.cooking:8000", CARTA),
    (b"panel.carta.cooking", PANEL),
    (b"Panel.Carta.COOKING:443", PANEL),
]
NOMBRES_MALOS: list[list[bytes]] = [
    [],  # sin `Host`
    [b""],
    [b" "],
    [b":443"],
    [b"carta.cooking."],  # con punto final
    [b"panel.carta.cooking."],
    [b"carta.cooking.:443"],
    [b"carta.cooking", b"panel.carta.cooking"],  # repetido
    [b"panel.carta.cooking", b"carta.cooking"],
    [b"carta.cooking", b"carta.cooking"],
    [b"carta.cooking, panel.carta.cooking"],
    [b"carta.cooking panel.carta.cooking"],
    [b" carta.cooking"],
    [b"carta.cooking\n"],
    [b"carta.cooking:"],
    [b"carta.cooking:80:80"],
    [b"carta.cooking:abc"],
    [b"carta.cooking@evil.mx"],
    [b"evil.mx/carta.cooking"],
    [b"carta.cooking.evil.mx"],
    [b"xcarta.cooking"],
    [b"admin.carta.cooking"],
    [b"xpanel.carta.cooking"],
    [b"panel.panel.carta.cooking"],
    ["cárta.cooking".encode()],
    [b"\xff\xfe"],
    [b"healthcheck.railway.app"],
    [b"127.0.0.1:8000"],
    [b"[::1]:8000"],
]


@pytest.mark.ac("AC-43.1")
@pytest.mark.parametrize(("nombre", "sitio"), NOMBRES_BUENOS)
async def test_con_mayusculas_o_puerto_es_la_misma_direccion(nombre: bytes, sitio: str) -> None:
    propia, ajena = ("/m/Zx9", "/admin") if sitio == CARTA else ("/admin", "/m/Zx9")
    assert (await pedir(propia, nombre))[0].vistas == [(propia, sitio)]
    assert (await pedir(ajena, nombre))[0].vistas == []


@pytest.mark.ac("AC-43.3")
@pytest.mark.parametrize("nombres", NOMBRES_MALOS)
async def test_con_otro_nombre_solo_contestan_las_sondas(nombres: list[bytes]) -> None:
    for ruta in ("/", "/m/Zx9", "/admin", "/api/v1/admin/restaurantes", "/assets/x.js"):
        detras, enviado = await pedir(ruta, nombres)
        assert detras.vistas == [], (ruta, nombres)
        assert enviado[0]["status"] == 404
    for sonda in ("/health", "/ready"):
        assert (await pedir(sonda, nombres))[0].vistas == [(sonda, None)], nombres


@pytest.mark.ac("AC-43.3")
def test_x_forwarded_host_no_decide_nada() -> None:
    otras = [(b"x-forwarded-host", PANEL_MX.encode()), (b"forwarded", b"host=" + PANEL_MX.encode())]
    sitios = sitios_de("pruebas")
    assert sitios.sitio_de({"type": "http", "headers": otras}) is None
    assert (
        sitios.sitio_de({"type": "http", "headers": [(b"host", CARTA_MX.encode()), *otras]})
        == CARTA
    )
    assert sitios.sitio_de({"type": "http"}) is None


# Cada despliegue con los nombres que le pone la guía (`deploy/railway/README.md`, paso E).
DESPLIEGUES = [
    ("staging", "staging.carta.cooking", "panel-staging.carta.cooking"),
    ("produccion", "carta.cooking", "panel.carta.cooking"),
]


@pytest.mark.ac("AC-43.2")
@pytest.mark.ac("AC-43.10")
@pytest.mark.parametrize(("entorno_", "carta", "panel"), DESPLIEGUES)
async def test_la_aplicacion_se_arma_con_los_nombres_de_cada_despliegue(
    monkeypatch: pytest.MonkeyPatch, entorno_: str, carta: str, panel: str
) -> None:
    """`Sitios.de` con la aplicación entera. El panel de staging no es `panel.` más el nombre de su
    carta; el destino es https aunque la petición diga http (detrás de un proxy), y lo que sólo
    existe en desarrollo no tiene dirección."""
    monkeypatch.setattr(settings, "ENTORNO", entorno_)
    monkeypatch.setattr(settings, "DOMINIO", carta)
    monkeypatch.setattr(settings, "DOMINIO_PANEL", panel)
    transporte = ASGITransport(app=create_app(), raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url="http://nadie.ejemplo") as http:
        mudanza = await http.get("/admin/x?a=1", headers={"Host": f"{carta}:8000"})
        assert mudanza.status_code == 302
        assert mudanza.headers["location"] == f"https://{panel}/admin/x?a=1"
        aviso = await http.get("/api/v1/admin/x", headers={"Host": f"{carta}:8000"})
        assert aviso.status_code == 410
        assert f"está en {panel}. Ábrelo" in aviso.json()["error"]["mensaje"]
        for host, sitio in ((carta, "carta"), (panel, "panel"), (f"panel.{panel}", None)):
            assert (await http.get("/health", headers={"Host": host})).json()["sitio"] == sitio
            for ruta in ("/docs", "/redoc", "/almacen/x"):
                assert (await http.get(ruta, headers={"Host": host})).status_code == 404, ruta
    sitios = Sitios.de(settings)
    assert sitios.sitios_de_ruta("/docs") is None
    assert sitios.sitios_de_ruta("/almacen/x") is None


@pytest.mark.ac("AC-43.10")
@pytest.mark.ac("AC-43.11")
@pytest.mark.parametrize(
    ("panel", "host", "destino"),
    [
        ("panel.localhost", b"localhost:8000", "panel.localhost:8000"),
        ("panel.localhost", b"LOCALHOST:5173", "panel.localhost:5173"),
        ("panel.localhost", b"localhost", "panel.localhost"),
        # Si `DOMINIO_PANEL` ya dice el suyo, ése.
        ("panel.localhost:9000", b"localhost:8000", "panel.localhost:9000"),
    ],
)
async def test_en_local_la_mudanza_conserva_el_puerto(
    panel: str, host: bytes, destino: str
) -> None:
    """La API de desarrollo no escucha en el 80. De la petición sólo sale el puerto."""
    sitios = Sitios("localhost", panel, desarrollo=True, local=True)
    enviado: list[Any] = []

    async def send(mensaje: Any) -> None:
        enviado.append(mensaje)

    for ruta in ("/admin/x", "/api/v1/admin/x"):
        scope = {"type": "http", "method": "GET", "scheme": "http", "path": ruta}
        scope |= {"raw_path": ruta.encode(), "query_string": b"", "headers": [(b"host", host)]}
        await MiddlewareSitios(Detras(), sitios)(scope, None, send)  # type: ignore[arg-type]
    assert _cabeceras(enviado)["location"] == f"http://{destino}/admin/x"
    assert f"está en {destino}. Ábrelo" in enviado[3]["body"].decode()


@pytest.mark.parametrize("escrito", [SITIO_CARTA, SITIO_PANEL, "otro.ejemplo", None])
@pytest.mark.parametrize("ruta", ["/api/v1/admin/x", "/m/abc"])
async def test_el_cliente_de_pruebas_respeta_el_host_que_escribe_la_prueba(
    escrito: str | None, ruta: str
) -> None:
    """`tests/sitios_pruebas.py`: si el gancho lo cambiara, una prueba que escribe el `Host` a mano
    pasaría sin probar lo que dice."""
    llegaron: list[str] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        llegaron.append(dict(scope["headers"])[b"host"].decode())
        await Response(status_code=204)(scope, receive, send)

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url=BASE_DEL_CLIENTE,
        event_hooks={"request": [por_su_direccion]},
    ) as http:
        await http.get(ruta, headers={"Host": escrito} if escrito else {})
    por_la_ruta = SITIO_PANEL if ruta.startswith("/api/v1/admin") else SITIO_CARTA
    assert llegaron == [escrito or por_la_ruta]


def test_el_puerto_de_settings_no_cuenta_para_reconocer_el_nombre() -> None:
    """En desarrollo `DOMINIO=localhost:8000`, y Vite llega como `localhost:5173`."""
    sitios = Sitios("localhost:8000", "panel.localhost:8000", local=True)
    for host, sitio in ((b"localhost:5173", CARTA), (b"panel.localhost", PANEL)):
        assert sitios.sitio_de({"type": "http", "headers": [(b"host", host)]}) == sitio


# ---------------------------------------------------------------------------
# AC-43.10 · La redirección
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-43.10")
@pytest.mark.parametrize(
    ("cruda", "consulta", "destino"),
    [
        (b"/admin", b"", "/admin"),
        (b"/admin/", b"", "/admin/"),
        (b"/admin/pedidos/mesa/3", b"", "/admin/pedidos/mesa/3"),
        (
            b"/admin/acceso",
            b"apiKey=k&oobCode=a%2Bb%3D&continueUrl=https%3A%2F%2Fcarta.cooking%2Fadmin",
            "/admin/acceso?apiKey=k&oobCode=a%2Bb%3D&continueUrl="
            "https%3A%2F%2Fcarta.cooking%2Fadmin",
        ),
        # Lo escapado sigue escapado: decodificado, el `?` y el `#` cambiarían de sitio.
        (b"/admin/a%3Fb%23c", b"oobCode=x", "/admin/a%3Fb%23c?oobCode=x"),
        (b"/admin/x%0d%0aSet-Cookie:%20a=b", b"", "/admin/x%0d%0aSet-Cookie:%20a=b"),
        (b"/admin", b"a=%0d%0aX:1", "/admin?a=%0d%0aX:1"),
        (b"/%61dmin/%2e%2e", b"", "/%61dmin/%2e%2e"),
        (b"/admin%2Fpersonal", b"", "/admin%2Fpersonal"),
        # Lo que no cabe en una cabecera se escapa, sin tocar lo demás.
        (b"/admin/a b\r\nX: 1#z", b"q=\r\n#\xc3\xb1", "/admin/a%20b%0D%0AX:%201%23z?q=%0D%0A%23%C3%B1"),
        # Un cliente que deja la consulta también en `raw_path`: no sale dos veces.
        (b"/admin?a=1", b"a=1", "/admin?a=1"),
        # Sin la barra, la ruta se pegaría al dominio.
        (b"%2Fadmin", b"", "/admin"),
        (b".evil.mx/admin", b"", "/admin"),
        (b"@evil.mx/admin", b"", "/admin"),
        (b"", b"a=1", "/admin?a=1"),
    ],
)  # fmt: skip
async def test_la_pagina_de_antes_lleva_a_la_misma_del_panel(
    cruda: bytes, consulta: bytes, destino: str
) -> None:
    from urllib.parse import unquote_to_bytes, urlsplit

    ruta = unquote_to_bytes(cruda.split(b"?")[0]).decode("latin-1")
    if not ruta.startswith("/"):
        ruta = "/admin"
    for metodo in ("GET", "HEAD"):
        detras, enviado = await pedir(
            ruta, CARTA_MX, metodo=metodo, cruda=cruda, consulta=consulta, entorno="produccion"
        )
        assert detras.vistas == []
        assert enviado[0]["status"] == 302  # ni 301 ni 308: el navegador los recuerda
        cabeceras = _cabeceras(enviado)
        assert cabeceras["location"] == f"https://{PANEL_MX}{destino}"
        assert urlsplit(cabeceras["location"]).netloc == PANEL_MX
        assert cabeceras["cache-control"] == "no-store"
        assert set(cabeceras) == {"location", "cache-control", "content-length"}


@pytest.mark.ac("AC-43.10")
async def test_sin_ruta_cruda_se_vuelve_a_codificar_la_decodificada() -> None:
    """`raw_path` es opcional en ASGI."""
    scope = {"type": "http", "scheme": "https", "path": "/admin/a?b#c ñ", "headers": []}
    assert (
        sitios_de("staging").mudanza_de_pagina(scope)
        == f"https://{PANEL_MX}/admin/a%3Fb%23c%20%C3%B1"
    )


@pytest.mark.ac("AC-43.10")
async def test_el_esquema_es_https_salvo_en_desarrollo_y_pruebas() -> None:
    """Fuera de ahí no decide la petición: detrás de un proxy mal configurado diría `http`."""
    for cual, esquema, esperado in (
        ("produccion", "http", "https"),
        ("staging", "http", "https"),
        ("desarrollo", "http", "http"),
        ("pruebas", "https", "https"),
    ):
        _, enviado = await pedir("/admin", CARTA_MX, entorno=cual, esquema=esquema)
        assert _cabeceras(enviado)["location"] == f"{esperado}://{PANEL_MX}/admin", cual


@pytest.mark.ac("AC-43.10")
@pytest.mark.parametrize("metodo", ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def test_solo_get_y_head_se_redirigen(metodo: str) -> None:
    for ruta, host in (("/admin/personal", CARTA_MX), ("/", PANEL_MX)):
        _, enviado = await pedir(ruta, host, metodo=metodo)
        assert enviado[0]["status"] == 404
        assert "location" not in _cabeceras(enviado)


@pytest.mark.ac("AC-43.1")
async def test_la_raiz_del_panel_lleva_a_admin() -> None:
    for metodo in ("GET", "HEAD"):
        _, enviado = await pedir("/", PANEL_MX, metodo=metodo, consulta=b"x=//evil.mx")
        assert enviado[0]["status"] == 302
        assert _cabeceras(enviado)["location"] == "/admin"
        assert _cabeceras(enviado)["cache-control"] == "no-store"


# ---------------------------------------------------------------------------
# Lo que no es HTTP
# ---------------------------------------------------------------------------


async def test_un_websocket_tambien_pasa_por_la_tabla() -> None:
    detras, enviado = await pedir("/api/v1/admin/x", CARTA_MX, tipo="websocket")
    assert detras.vistas == [] and enviado[0]["type"] == "websocket.close"
    detras, enviado = await pedir("/api/v1/admin/x", PANEL_MX, tipo="websocket")
    assert detras.vistas == [("/api/v1/admin/x", PANEL)] and enviado == []


async def test_el_arranque_y_el_cierre_pasan() -> None:
    detras = Detras()
    await MiddlewareSitios(detras, sitios_de("pruebas"))({"type": "lifespan"}, None, None)  # type: ignore[arg-type]
    assert detras.vistas == [("lifespan", None)]
