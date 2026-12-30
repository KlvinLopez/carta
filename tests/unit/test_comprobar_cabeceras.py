"""`scripts/comprobar_cabeceras.py` (T-4.43): su tabla y sus reglas, sin red.

La tabla del guion no importa nada de `app/`, a propósito. Aquí se compara con lo que la
aplicación pone, para que quien cambie una cabecera sepa que tiene que cambiar las dos.
"""

from __future__ import annotations

import ast
import contextlib
import socketserver
import subprocess
import sys
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.core import cabeceras, estaticos, paginas_legales
from app.core.config import Settings, settings
from scripts import comprobar_cabeceras as guion

GUION = Path(guion.__file__)
CARTA = guion.Direccion("carta", "https", "carta.cooking", 443)
PANEL = guion.Direccion("panel", "https", "panel.carta.cooking", 443)
DOMINIO = "carta.cooking"
POCAS = 40  # [supuesto] las que se piden tras cada despliegue: caben unas pocas filas más


def _como_staging(**cambios: str) -> Settings:
    """Lo que cambia las cabeceras, con la forma de la guía de Railway."""
    return settings.model_copy(
        update={
            "ENTORNO": "staging",
            "R2_URL_PUBLICA": "https://img-staging.carta.cooking",
            "FIREBASE_CSP_CONNECT_SRC": (
                "https://identitytoolkit.googleapis.com https://securetoken.googleapis.com"
            ),
            "FIREBASE_CSP_SCRIPT_SRC": "https://apis.google.com",
            "FIREBASE_CSP_FRAME_SRC": "https://carta-staging-743b1.firebaseapp.com",
            # De mitades: un DSN entero tiene forma de credencial.
            "SENTRY_DSN_PWA": "https://" + "publica@o4507.ingest.us.sentry.io/42",
            **cambios,
        }
    )


def _diferencias(
    sitio: str, puestas: dict[str, str], *, documento: bool = False
) -> list[guion.Diferencia]:
    fila = guion.Fila(sitio, "/x", cache=guion.REVALIDAR, documento=documento)
    respuesta = guion.Respuesta(
        200, (*puestas.items(), ("Cache-Control", estaticos.CACHE_REVALIDAR)), b""
    )
    direccion = CARTA if sitio == "carta" else PANEL
    return guion.comparar(
        fila, direccion, "/x", respuesta, panel=PANEL, dominio=DOMINIO, local=False
    )


def _con_politica(sitio: str, viejo: str, nuevo: str) -> list[str]:
    puestas = cabeceras.cabeceras_seguridad(_como_staging(), sitio)  # type: ignore[arg-type]
    politica = puestas["Content-Security-Policy"]
    assert viejo in politica
    puestas["Content-Security-Policy"] = politica.replace(viejo, nuevo, 1)
    return [d.que for d in _diferencias(sitio, puestas)]


# --- La tabla y la aplicación ---------------------------------------------------------------------


@pytest.mark.ac("AC-43.18")
@pytest.mark.parametrize("sitio", ["carta", "panel"])
def test_la_tabla_dice_lo_mismo_que_la_aplicacion(sitio: str) -> None:
    """Si falla: cambiaste una cabecera. Cambia también la tabla del guion (o no la cambies)."""
    puestas = cabeceras.cabeceras_seguridad(_como_staging(), sitio)  # type: ignore[arg-type]
    assert _diferencias(sitio, puestas) == []


def test_lo_que_no_sale_de_cabeceras_seguridad_tambien_coincide() -> None:
    assert guion.PERMISOS_DOCUMENTO_PANEL == cabeceras.PERMISSIONS_POLICY_PANEL
    assert guion.INMUTABLE == estaticos.CACHE_INMUTABLE
    assert guion.REVALIDAR == estaticos.CACHE_REVALIDAR
    assert guion.HSTS == cabeceras.HSTS
    assert guion.REVALIDAR_TAL_CUAL == paginas_legales.CACHE_DE_UNA_PAGINA


def test_el_guion_solo_usa_la_biblioteca_estandar_y_nada_de_app() -> None:
    arbol = ast.parse(GUION.read_text(encoding="utf-8"))
    modulos: set[str] = set()
    for nodo in ast.walk(arbol):
        if isinstance(nodo, ast.Import):
            modulos |= {a.name.split(".")[0] for a in nodo.names}
        elif isinstance(nodo, ast.ImportFrom):
            modulos.add((nodo.module or "").split(".")[0])
    assert modulos <= sys.stdlib_module_names, modulos - sys.stdlib_module_names
    # Como en el runner del despliegue: sin paquetes instalados (`-S`) ni rutas del proyecto (`-I`).
    hecho = subprocess.run(
        [sys.executable, "-I", "-S", str(GUION), "--help"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert hecho.returncode == 0, hecho.stderr


DE_TRUSTED_TYPES = {
    "carta": ["require-trusted-types-for", "trusted-types"],
    "panel": ["require-trusted-types-for"],
}


@pytest.mark.ac("AC-43.15")
@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize("modo", ["informar", "apagado"])
@pytest.mark.parametrize("sitio", ["carta", "panel"])
def test_publicar_sin_exigir_trusted_types_es_un_rojo_que_dice_por_que(
    sitio: str, modo: str
) -> None:
    puestas = cabeceras.cabeceras_seguridad(_como_staging(TRUSTED_TYPES=modo), sitio)  # type: ignore[arg-type]
    diferencias = _diferencias(sitio, puestas)
    assert [d.que.split()[-1] for d in diferencias] == DE_TRUSTED_TYPES[sitio]
    assert "TRUSTED_TYPES" in diferencias[0].significa


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    ("sitio", "viejo", "nuevo"),
    [
        ("carta", "trusted-types carta", "trusted-types carta otra"),
        ("carta", "trusted-types carta", "trusted-types *"),
        ("carta", "; trusted-types carta", ""),
        # La lista cerrada de nombres es sólo de la carta (ADR-023 §8).
        ("panel", "-types-for 'script'", "-types-for 'script'; trusted-types carta"),
    ],
)
def test_la_lista_de_politicas_es_la_de_cada_direccion(sitio: str, viejo: str, nuevo: str) -> None:
    assert _con_politica(sitio, viejo, nuevo) == ["Content-Security-Policy trusted-types"]


# --- Lo que cambia con el ambiente, por su forma --------------------------------------------------

FOTOS = "img-src 'self' https://img-staging.carta.cooking"
SENTRY = "https://o4507.ingest.us.sentry.io"
PROYECTO = "https://carta-staging-743b1.firebaseapp.com"


@pytest.mark.ac("AC-43.18")
@pytest.mark.parametrize(
    ("sitio", "viejo", "nuevo"),
    [
        ("carta", FOTOS, "img-src 'self'"),
        ("carta", FOTOS, "img-src https://img.carta.cooking 'self'"),
        ("carta", f" {SENTRY}", ""),
        ("carta", SENTRY, "https://o1.ingest.sentry.io"),
        ("panel", PROYECTO, "https://otro-proyecto.firebaseapp.com"),
    ],
)
def test_otro_valor_con_la_misma_forma_no_es_rojo(sitio: str, viejo: str, nuevo: str) -> None:
    assert _con_politica(sitio, viejo, nuevo) == []


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    ("sitio", "viejo", "nuevo", "directiva"),
    [
        ("carta", FOTOS, "img-src 'self' https://fotos.example", "img-src"),
        ("carta", FOTOS, "img-src 'self' https://malacarta.cooking", "img-src"),
        ("carta", FOTOS, "img-src 'self' http://img.carta.cooking", "img-src"),
        ("carta", FOTOS, "img-src 'self' https://*.carta.cooking", "img-src"),
        ("carta", FOTOS, "img-src 'self' data:", "img-src"),
        ("carta", FOTOS, FOTOS + " https://img.carta.cooking", "img-src"),
        ("carta", SENTRY, "https://sentry.example", "connect-src"),
        ("carta", SENTRY, "https://o1.ingest.sentry.io.example", "connect-src"),
        ("carta", SENTRY, SENTRY + " https://o2.ingest.sentry.io", "connect-src"),
        ("carta", SENTRY, f"{SENTRY} https://identitytoolkit.googleapis.com", "connect-src"),
        ("carta", "frame-src 'none'", f"frame-src {PROYECTO}", "frame-src"),
        ("carta", "script-src 'self'", "script-src 'self' https://apis.google.com", "script-src"),
        ("panel", PROYECTO, "'none'", "frame-src"),
        ("panel", f" {PROYECTO}", "", "frame-src"),
        ("panel", PROYECTO, f"{PROYECTO} https://otro.firebaseapp.com", "frame-src"),
        ("panel", PROYECTO, "https://firebaseapp.com.example", "frame-src"),
        ("panel", PROYECTO, "https://x.firebaseapp.com.example", "frame-src"),
        ("panel", " https://apis.google.com", "", "script-src"),
        ("panel", "object-src 'none'", "object-src 'self'", "object-src"),
    ],
)
def test_lo_que_no_tiene_la_forma_es_rojo(
    sitio: str, viejo: str, nuevo: str, directiva: str
) -> None:
    assert _con_politica(sitio, viejo, nuevo) == [f"Content-Security-Policy {directiva}"]


@pytest.mark.ac("AC-43.19")
def test_dos_politicas_en_una_linea_o_una_directiva_de_mas_es_rojo() -> None:
    assert _con_politica("carta", "form-action 'self'", "form-action 'self', default-src *") == [
        "Content-Security-Policy"
    ]
    assert _con_politica(
        "carta", "form-action 'self'", "form-action 'self'; report-uri https://otro.example"
    ) == ["Content-Security-Policy report-uri"]


def test_el_host_de_sentry_y_el_proyecto_de_firebase_no_se_imprimen() -> None:
    texto = guion.tapar(f"llegó 'self' {SENTRY} {PROYECTO} https://sentry.example")
    assert "o4507" not in texto and "743b1" not in texto
    assert "https://sentry.example" in texto, "lo que no tiene la forma sí se ve"


# --- Cuándo no se puede comprobar -----------------------------------------------------------------


def _ejecutar(*argumentos: str, red: guion.Red | None = None) -> tuple[int, str]:
    dichas: list[str] = []
    salida = guion.ejecutar(argumentos, red=red, decir=dichas.append)
    return salida, "\n".join(dichas)


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    "argumentos",
    [
        ("--carta", "http://carta.cooking", "--panel", "https://panel.carta.cooking"),
        ("--carta", "https://carta.cooking/m", "--panel", "https://panel.carta.cooking"),
        ("--carta", "https://carta.cooking", "--panel", "https://carta.cooking"),
        ("--carta", "https://carta.cooking", "--panel", "https://panel.otra.cooking.example"),
        ("--carta", "carta.cooking", "--panel", "panel.carta.cooking"),
        ("--local", "--carta", "https://carta.cooking", "--panel", "http://panel.localhost"),
    ],
)
def test_con_direcciones_que_no_sirven_no_se_pudo(argumentos: tuple[str, ...]) -> None:
    assert _ejecutar(*argumentos)[0] == 2


@pytest.mark.ac("AC-43.19")
def test_sin_argumentos_sale_con_2() -> None:
    with pytest.raises(SystemExit) as salida:
        guion.ejecutar([])
    assert salida.value.code == 2


@pytest.mark.ac("AC-43.19")
def test_un_error_del_propio_guion_sale_con_2_y_no_con_1(monkeypatch: pytest.MonkeyPatch) -> None:
    def rota(*_: object) -> guion.Informe:
        raise RuntimeError("se rompió")

    monkeypatch.setattr(guion, "comprobar", rota)
    salida, texto = _ejecutar(
        "--local", "--carta", "http://localhost:1", "--panel", "http://panel.localhost:1"
    )
    assert salida == 2 and "el guion falló" in texto


@pytest.mark.ac("AC-43.19")
def test_sin_filas_o_con_filas_sin_comprobar_nunca_es_verde() -> None:
    assert guion.Informe().salida == 2
    assert guion.Informe(pedidas=24, comprobadas=23).salida == 2
    assert guion.Informe(pedidas=24, comprobadas=24).salida == 0


def test_contra_lo_publicado_espera_una_vez_antes_de_empezar(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    esperas: list[float] = []
    monkeypatch.setattr(guion.time, "sleep", esperas.append)

    class SinRed(guion.Red):
        def pedir(self, direccion: guion.Direccion, ruta: str) -> guion.Respuesta:
            raise guion.NoSePudo("sin red")

    direcciones = ("--carta", CARTA.base, "--panel", PANEL.base)
    assert _ejecutar(*direcciones, red=SinRed())[0] == 2
    assert esperas == [guion.ESPERA_PUBLICADO_S]
    esperas.clear()
    local = ("--local", "--carta", "http://localhost:1", "--panel", "http://panel.localhost:1")
    assert _ejecutar(*local, red=SinRed(local=True))[0] == 2
    assert esperas == []


# --- Lo que se pide -------------------------------------------------------------------------------


@pytest.mark.ac("AC-43.18")
@pytest.mark.parametrize("local", [True, False])
def test_la_tabla_cubre_cada_tipo_de_respuesta_en_las_dos_direcciones_con_pocas_peticiones(
    local: bool,
) -> None:
    tabla = guion.filas(local)
    assert len(tabla) <= POCAS
    for sitio in ("carta", "panel"):
        suyas = [f for f in tabla if f.sitio == sitio]
        caches = {f.cache for f in suyas if not f.borde}
        assert caches == {
            *(guion.SIN_GUARDAR, guion.REVALIDAR, guion.REVALIDAR_TAL_CUAL, guion.INMUTABLE)
        }
        assert {f.estado for f in suyas} >= {200, 302, 401 if sitio == "panel" else 403, 404}
        assert "/sw.js" in {f.ruta for f in suyas}
    rutas = {(f.sitio, f.ruta.split("?")[0]) for f in tabla}
    # El reparto: la API del dueño no está en la carta, la del comensal no está en el panel,
    # `/index.html` sólo en la carta y `panel.html` en ninguna.
    assert {
        ("carta", "/api/v1/admin/restaurantes"),
        ("panel", "/api/v1/p/menu/comprobacion-de-cabeceras"),
        ("panel", "/api/v1/op/mesas"),
        ("carta", "/index.html"),
        ("carta", "/panel.html"),
        ("panel", "/panel.html"),
        # Cada tipo de respuesta: documentos, lo inmutable (código y letra) y lo que no existe.
        ("carta", "/health"),
        ("carta", "/"),
        ("carta", "/m/comprobacion-de-cabeceras"),
        ("carta", "{carta_js}"),
        ("carta", "{fuente}"),
        ("carta", "/assets/comprobacion-de-cabeceras.js"),
        ("carta", "/api/v1/p/menu/comprobacion-de-cabeceras"),
        ("carta", "/api/v1/op/mesas"),
        ("carta", "/staff/comprobacion-de-cabeceras/app.webmanifest"),
        ("carta", "/staff/_avisos/sw.js"),
        ("carta", "/admin/personal"),
        ("panel", "/health"),
        ("panel", "/"),
        ("panel", "/admin"),
        ("panel", "{panel_js}"),
        ("panel", "/api/v1/admin/restaurantes"),
        ("panel", "/m/comprobacion-de-cabeceras"),
        ("panel", "/staff/comprobacion-de-cabeceras"),
        ("panel", "/admin/avisos/"),
        ("panel", "/admin/avisos/sw.js"),
        # Los textos legales: todas sus páginas y su hoja de estilo, en las dos direcciones.
        *((sitio, ruta) for sitio in ("carta", "panel") for ruta in paginas_legales.HOJAS),
        ("carta", "{carta_estilo}"),
        ("panel", "{panel_estilo}"),
    } <= rutas
    del_borde = [f for f in tabla if f.borde]
    assert bool(del_borde) is not local
    assert all(f.sitio == "panel" and f.estado == 403 for f in del_borde)


# --- El cuerpo ------------------------------------------------------------------------------------


def _fila(sitio: str, ruta: str) -> guion.Fila:
    (fila,) = [f for f in guion.filas(local=True) if (f.sitio, f.ruta) == (sitio, ruta)]
    return fila


def _documento(titulo: str) -> bytes:
    return f'<title>{titulo}</title><div id="app"></div>'.encode()


def _salud(sitio: str) -> bytes:
    return f'{{"status":"ok","borde":null,"sitio":{sitio}}}'.encode()


QUITA = b"self.registration.unregister()"


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    ("sitio", "ruta", "bueno", "malo"),
    [
        ("carta", "/health", _salud('"carta"'), _salud("null")),
        ("carta", "/health", _salud('"carta"'), _salud('"panel"')),
        ("panel", "/health", _salud('"panel"'), _salud("null")),
        ("panel", "/health", _salud('"panel"'), _salud('"carta"')),
        ("panel", "/sw.js", QUITA, QUITA + b" // precache"),
        ("panel", "/sw.js", QUITA, b"self.skipWaiting()"),
        ("panel", "/admin", _documento("Carta · Panel"), _documento("Carta")),
        ("carta", "/", _documento("Carta"), _documento("Carta · Panel")),
    ],
)
def test_el_cuerpo_de_otra_cosa_es_rojo(sitio: str, ruta: str, bueno: bytes, malo: bytes) -> None:
    mirar = _fila(sitio, ruta).cuerpo
    assert mirar is not None
    assert mirar(guion.Respuesta(200, (), bueno)) is None
    assert mirar(guion.Respuesta(200, (), malo)) is not None


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize("local", [True, False])
def test_un_200_donde_se_espera_un_rechazo_no_copia_sus_datos_al_registro(local: bool) -> None:
    """Si la autenticación se rompe, lo que llega son datos de un restaurante y el registro del
    despliegue es público: sólo el estado y el tamaño."""
    nombre, correo = "Fonda Inventada", "duena.inventada@correo.example"
    datos = f'[{{"nombre":"{nombre}","email":"{correo}"}}]'.encode()
    de_rechazo = [f for f in guion.filas(local) if f.estado >= 400]
    assert len(de_rechazo) >= 8
    for fila in de_rechazo:
        direccion = CARTA if fila.sitio == "carta" else PANEL
        llegada = guion.Respuesta(200, (("Content-Type", "application/json"),), datos)
        diferencias = guion.comparar(
            fila, direccion, fila.ruta, llegada, panel=PANEL, dominio=DOMINIO, local=local
        )
        texto = "\n".join(map(str, diferencias))
        assert f"un 200 con {len(datos)} bytes" in texto, fila.ruta
        assert nombre not in texto and correo not in texto, fila.ruta


# --- Respuestas que no se leen enteras ------------------------------------------------------------


@contextlib.contextmanager
def _servidor_que_contesta(respuesta: bytes) -> Iterator[int]:
    """Un servidor de la máquina que a cualquier petición contesta esos bytes y cierra."""

    class Manejador(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            pedido = b""
            while b"\r\n\r\n" not in pedido and (trozo := self.request.recv(4096)):
                pedido += trozo
            with contextlib.suppress(OSError):
                self.request.sendall(respuesta)

    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Manejador) as servidor:
        hilo = threading.Thread(target=servidor.serve_forever, daemon=True)
        hilo.start()
        try:
            yield servidor.server_address[1]
        finally:
            servidor.shutdown()
            hilo.join(5)


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    ("respuesta", "dicho"),
    [
        (b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhola", "llegó cortada: faltan 96"),
        (b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n" + b"a" * 2000, "pasa de 1024 bytes"),
        (
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nesto no es una cabecera\r\n"
            b"Access-Control-Allow-Origin: *\r\n\r\nok",
            "cabecera mal formada",
        ),
    ],
    ids=["cortada", "demasiado-grande", "cabecera-mal-formada"],
)
def test_una_respuesta_que_no_se_lee_entera_no_se_compara(
    monkeypatch: pytest.MonkeyPatch, respuesta: bytes, dicho: str
) -> None:
    monkeypatch.setattr(guion, "CUERPO_MAXIMO", 1024)
    with _servidor_que_contesta(respuesta) as puerto:
        salida, texto = _ejecutar(
            "--local",
            "--carta",
            f"http://localhost:{puerto}",
            "--panel",
            f"http://panel.localhost:{puerto}",
        )
    assert salida == 2, texto
    assert dicho in texto and f"0 de {len(guion.filas(local=True))} filas comprobadas" in texto
