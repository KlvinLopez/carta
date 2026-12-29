"""AC-43.18 y AC-43.19 (T-4.43): el guion contra la aplicación real, con un borde delante.

La aplicación corre en un uvicorn aparte, como en el contenedor; delante, un HTTPS de prueba hace
de Cloudflare y de Railway: conserva el `Host`, pone HSTS (en pruebas la app no lo manda) y niega
la carta en la dirección del panel (regla `la-carta-no-en-el-panel`). Sólo lecturas, en la máquina.

Lo que contesta una pasada buena se graba, y cada mutación se prueba contra esa grabación: así
cada fila y cada cabecera se ponen en rojo sin volver a levantar nada.
"""

from __future__ import annotations

import base64
import contextlib
import datetime as dt
import gzip
import http.client
import os
import re
import select
import signal
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from app.core.paginas_legales import HOJA, HOJAS, RECLAMOS
from scripts import comprobar_cabeceras as guion
from tests.textos_pruebas import DATOS

RAIZ = Path(__file__).resolve().parents[2]
CARTA, PANEL = "carta.prueba", "panel.carta.prueba"
PROYECTO = "carta-prueba"
INGESTA = "o1.ingest.sentry.io"
REGLA = "falta la regla la-carta-no-en-el-panel"
PAGINA_DEL_BORDE = b"<!doctype html><title>Attention Required! | Cloudflare</title>"

Cabeceras = list[tuple[str, str]]
Alterar = Callable[[str, str, int, Cabeceras, bytes], tuple[int, Cabeceras, bytes]]


def _puerto_libre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _build_de_mentira(dist: Path) -> None:
    for carpeta in ("assets", "panel-assets", "fonts"):
        (dist / carpeta).mkdir(parents=True)
    pagina = (
        '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>{titulo}</title>'
        '<link rel="preload" href="/fonts/letra.woff2" as="font">'
        '<script type="module" src="/{carpeta}/entrada-abc.js"></script></head>'
        '<body><div id="app"></div></body></html>'
    )
    (dist / "index.html").write_text(
        pagina.format(titulo="Carta", carpeta="assets"), encoding="utf-8"
    )
    (dist / "panel.html").write_text(
        pagina.format(titulo="Carta · Panel", carpeta="panel-assets"), encoding="utf-8"
    )
    (dist / "assets" / "entrada-abc.js").write_text("console.log('carta')\n")
    (dist / "panel-assets" / "entrada-abc.js").write_text("console.log('panel')\n")
    (dist / "fonts" / "letra.woff2").write_bytes(b"wOF2" + bytes(32))
    (dist / "sw.js").write_text("self.addEventListener('fetch', () => {}); // precache\n")
    (dist / "avisos.html").write_text(
        pagina.format(titulo="Carta Avisos", carpeta="panel-assets"), encoding="utf-8"
    )
    (dist / "admin" / "avisos").mkdir(parents=True)
    (dist / "admin" / "avisos" / "sw.js").write_text(
        "self.addEventListener('notificationclick', () => {});\n"
    )


@pytest.fixture(scope="module")
def aplicacion(esquema_migrado: str, tmp_path_factory: pytest.TempPathFactory) -> Iterator[int]:
    """El puerto de la aplicación, configurada como staging en todo lo que cambia sus cabeceras."""
    with _levantar(esquema_migrado, tmp_path_factory.mktemp("cabeceras")) as puerto:
        yield puerto


@pytest.fixture(scope="module")
def con_textos(esquema_migrado: str, tmp_path_factory: pytest.TempPathFactory) -> Iterator[int]:
    """La misma, con los textos legales publicados."""
    carpeta = tmp_path_factory.mktemp("con-textos")
    with _levantar(esquema_migrado, carpeta, LEGAL_PUBLICAR="si", **DATOS) as puerto:
        yield puerto


@contextlib.contextmanager
def _levantar(base: str, carpeta: Path, **mas: str) -> Iterator[int]:
    _build_de_mentira(carpeta / "dist")
    puerto = _puerto_libre()
    entorno = {
        **os.environ,
        "PYTHONPATH": str(RAIZ),
        "DATABASE_URL": base,
        "ENTORNO": "pruebas",
        "DOMINIO": CARTA,
        "DOMINIO_PANEL": PANEL,
        "FRONTEND_DIST": str(carpeta / "dist"),
        "R2_URL_PUBLICA": f"https://img.{CARTA}",
        "FIREBASE_PROJECT_ID": PROYECTO,
        "FIREBASE_CSP_CONNECT_SRC": (
            "https://identitytoolkit.googleapis.com https://securetoken.googleapis.com"
        ),
        "FIREBASE_CSP_SCRIPT_SRC": "https://apis.google.com",
        "FIREBASE_CSP_FRAME_SRC": f"https://{PROYECTO}.firebaseapp.com",
        # Armado de mitades: un DSN entero tiene forma de credencial.
        "VITE_SENTRY_DSN": "https://" + "publica@" + f"{INGESTA}/1",
        **dict.fromkeys(("SENTRY_DSN", "RESEND_API_KEY", "ANTHROPIC_API_KEY"), ""),
        **dict.fromkeys(("LEGAL_PUBLICAR", *DATOS), ""),
        **mas,
    }
    registro = carpeta / "api.log"
    orden = [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1"]
    orden += ["--port", str(puerto), "--proxy-headers", "--forwarded-allow-ips", "*"]
    with registro.open("wb") as salida:
        # `cwd` fuera del repositorio: no lee el `.env` de quien prueba.
        proceso = subprocess.Popen(orden, cwd=carpeta, env=entorno, stdout=salida, stderr=salida)
        try:
            limite = time.monotonic() + 45
            while True:
                assert proceso.poll() is None, registro.read_text(encoding="utf-8")
                assert time.monotonic() < limite, registro.read_text(encoding="utf-8")
                with contextlib.suppress(httpx.HTTPError):
                    if httpx.get(f"http://127.0.0.1:{puerto}/ready", timeout=2).status_code == 200:
                        break
                time.sleep(0.1)
            yield puerto
        finally:
            if proceso.poll() is None:
                proceso.send_signal(signal.SIGTERM)
                try:
                    proceso.wait(15)
                except subprocess.TimeoutExpired:
                    proceso.kill()
                    proceso.wait(5)


@dataclass
class Borde:
    aplicacion: int = 0  # el puerto de la que está detrás
    puerto: int = 0
    contexto: ssl.SSLContext = field(default_factory=ssl.create_default_context)
    regla: bool = True
    alterar: Alterar | None = None
    nombres_tls: list[str | None] = field(default_factory=list)  # el SNI de cada conexión
    pedidas: list[tuple[str, str, str]] = field(default_factory=list)
    cabeceras_recibidas: list[dict[str, str]] = field(default_factory=list)

    def red(self, **mas: Any) -> guion.Red:
        return guion.Red(conectar_a=("127.0.0.1", self.puerto), contexto=self.contexto, **mas)

    def bases(self) -> tuple[str, str]:
        return f"https://{CARTA}:{self.puerto}", f"https://{PANEL}:{self.puerto}"

    def correr(self, red: guion.Red | None = None) -> tuple[int, str]:
        dichas: list[str] = []
        carta, panel = self.bases()
        salida = guion.ejecutar(
            ["--carta", carta, "--panel", panel, "--espera", "0"],
            red=red or self.red(),
            decir=dichas.append,
        )
        return salida, "\n".join(dichas)


def _certificado(carpeta: Path) -> tuple[Path, Path]:
    llave = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    nombre = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, CARTA)])
    ahora = dt.datetime.now(dt.UTC)
    certificado = (
        x509.CertificateBuilder()
        .subject_name(nombre)
        .issuer_name(nombre)
        .public_key(llave.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(ahora - dt.timedelta(hours=1))
        .not_valid_after(ahora + dt.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DNSName(CARTA), x509.DNSName(PANEL)]), critical=False
        )
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(llave, hashes.SHA256())
    )
    ruta_cert, ruta_llave = carpeta / "cert.pem", carpeta / "llave.pem"
    ruta_cert.write_bytes(certificado.public_bytes(serialization.Encoding.PEM))
    ruta_llave.write_bytes(
        llave.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return ruta_cert, ruta_llave


@pytest.fixture(scope="module")
def borde_del_modulo(aplicacion: int, tmp_path_factory: pytest.TempPathFactory) -> Iterator[Borde]:
    borde = Borde(aplicacion=aplicacion)

    class Manejador(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args: Any) -> None:
            pass

        def do_GET(self) -> None:
            host = self.headers["Host"]
            nombre = host.split(":")[0]
            borde.pedidas.append(("GET", nombre, self.path))
            borde.cabeceras_recibidas.append({k.lower(): v for k, v in self.headers.items()})
            sin_consulta = self.path.split("?")[0]
            cerradas = ("/m/", "/staff/", "/api/v1/p/", "/api/v1/op/")
            if borde.regla and nombre == PANEL and sin_consulta.startswith(cerradas):
                estado, cabeceras, cuerpo = 403, [("Content-Type", "text/html")], PAGINA_DEL_BORDE
            else:
                adentro = http.client.HTTPConnection("127.0.0.1", borde.aplicacion, timeout=10)
                adentro.request(
                    "GET", self.path, headers={"Host": host, "X-Forwarded-Proto": "https"}
                )
                respuesta = adentro.getresponse()
                cuerpo = respuesta.read()
                estado = respuesta.status
                propias = {"connection", "content-length", "transfer-encoding", "date", "server"}
                cabeceras = [(k, v) for k, v in respuesta.getheaders() if k.lower() not in propias]
                cabeceras.append(("Strict-Transport-Security", guion.HSTS))
                adentro.close()
            if borde.alterar is not None:
                estado, cabeceras, cuerpo = borde.alterar(
                    nombre, self.path, estado, cabeceras, cuerpo
                )
            self.send_response_only(estado)
            for clave, valor in cabeceras:
                self.send_header(clave, valor)
            self.send_header("Content-Length", str(len(cuerpo)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(cuerpo)

    cert, llave = _certificado(tmp_path_factory.mktemp("borde"))
    servidor = ThreadingHTTPServer(("127.0.0.1", 0), Manejador)
    servidor.handle_error = lambda *_: None  # type: ignore[method-assign]
    del_servidor = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    del_servidor.load_cert_chain(cert, llave)
    del_servidor.sni_callback = lambda _conexion, nombre, _contexto: borde.nombres_tls.append(
        nombre
    )
    servidor.socket = del_servidor.wrap_socket(servidor.socket, server_side=True)
    hilo = threading.Thread(target=servidor.serve_forever, daemon=True)
    hilo.start()
    borde.puerto = servidor.server_address[1]
    borde.contexto = ssl.create_default_context(cafile=str(cert))
    try:
        yield borde
    finally:
        servidor.shutdown()
        servidor.server_close()
        hilo.join(5)


@pytest.fixture
def borde(borde_del_modulo: Borde, aplicacion: int) -> Borde:
    borde_del_modulo.aplicacion = aplicacion
    borde_del_modulo.regla, borde_del_modulo.alterar = True, None
    borde_del_modulo.pedidas.clear()
    borde_del_modulo.cabeceras_recibidas.clear()
    borde_del_modulo.nombres_tls.clear()
    return borde_del_modulo


# --- La pasada buena ------------------------------------------------------------------------------


@pytest.mark.ac("AC-43.18")
def test_con_lo_publicado_bien_sale_en_verde_con_todas_las_filas(borde: Borde) -> None:
    salida, texto = borde.correr()
    assert salida == 0, texto
    total = len(guion.filas(local=False))
    assert f"{total} de {total} filas comprobadas · 0 diferencias · 0 sin comprobar" in texto
    assert INGESTA not in texto and PROYECTO not in texto


@pytest.mark.ac("AC-43.18")
def test_sólo_lee_sin_credenciales_con_su_nombre_y_pocas_veces(borde: Borde) -> None:
    assert borde.correr()[0] == 0
    assert len(borde.pedidas) == len(guion.filas(local=False))
    assert {metodo for metodo, _, _ in borde.pedidas} == {"GET"}
    assert {nombre for _, nombre, _ in borde.pedidas} == {CARTA, PANEL}
    for cabeceras in borde.cabeceras_recibidas:
        assert cabeceras["user-agent"] == guion.AGENTE
        assert not {"cookie", "authorization"} & cabeceras.keys()
    assert "@" not in guion.AGENTE and "Python" not in guion.AGENTE


@pytest.mark.ac("AC-43.18")
def test_lo_inmutable_se_pide_con_una_consulta_nueva_para_no_leer_la_copia_del_borde(
    borde: Borde,
) -> None:
    assert borde.correr()[0] == 0
    primera = {ruta for _, _, ruta in borde.pedidas if "entrada-abc.js" in ruta}
    assert len(primera) == 2 and all("?comprobacion=" in ruta for ruta in primera)
    borde.pedidas.clear()
    assert borde.correr()[0] == 0
    assert not primera & {ruta for _, _, ruta in borde.pedidas}


@pytest.mark.ac("AC-43.18")
def test_lo_que_el_borde_cambia_y_es_normal_no_es_rojo(borde: Borde) -> None:
    """Comprimido, `ETag` débil, cabeceras suyas, mayúsculas y otro orden en la política."""

    def como_cloudflare(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        nuevas: Cabeceras = []
        for clave, valor in cabeceras:
            if clave.lower() == "etag":
                valor = "W/" + valor
            if clave.lower() == "content-security-policy":
                trozos = [t.split() for t in valor.split(";")]
                valor = ";".join(
                    " ".join([t[0].upper(), *reversed(t[1:])]) for t in reversed(trozos)
                )
            if clave.lower() == "strict-transport-security":
                valor = "includeSubdomains;max-age=31536000"
            nuevas.append((clave.upper(), f"  {valor} "))
        nuevas += [("Server", "cloudflare"), ("CF-RAY", "1"), ("NEL", "{}"), ("Report-To", "{}")]
        if cuerpo:
            nuevas.append(("Content-Encoding", "gzip"))
            cuerpo = gzip.compress(cuerpo)
        return estado, nuevas, cuerpo

    borde.alterar = como_cloudflare
    salida, texto = borde.correr()
    assert salida == 0, texto


# --- Los textos legales ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.1")
def test_los_textos_legales_valen_publicados_o_apagados_y_dice_cual(
    borde: Borde, con_textos: int
) -> None:
    salida, texto = borde.correr()
    assert salida == 0 and "Textos legales: sin publicar." in texto, texto
    borde.aplicacion = con_textos
    salida, texto = borde.correr()
    assert salida == 0 and "Textos legales: publicados." in texto, texto
    total = len(guion.filas(local=False))
    assert f"{total} de {total} filas comprobadas · 0 diferencias" in texto


@pytest.mark.ac("AC-49.1")
@pytest.mark.parametrize("otra", ["carta", "panel"])
def test_publicados_en_una_direccion_y_no_en_la_otra_es_rojo(
    borde: Borde, aplicacion: int, con_textos: int, otra: str
) -> None:
    sin_publicar = guion.Red(conectar_a=("127.0.0.1", borde.puerto), contexto=borde.contexto)

    class APartes:
        local = False

        def pedir(self, direccion: guion.Direccion, ruta: str) -> guion.Respuesta:
            borde.aplicacion = aplicacion if direccion.nombre == otra else con_textos
            return sin_publicar.pedir(direccion, ruta)

    informe = _pasada(borde, APartes())
    assert informe.salida == 1
    # Las cinco páginas y su hoja de una dirección no van con las de la otra.
    assert {d.direccion for d in informe.diferencias} == {borde.bases()[otra == "carta"]}
    assert {d.ruta for d in informe.diferencias} == {*HOJAS, HOJA}
    assert all(
        "como las demás páginas de los textos legales" in d.esperado for d in informe.diferencias
    )


@pytest.mark.ac("AC-49.28")
def test_si_el_borde_cambia_el_correo_del_reclamo_por_un_script_es_rojo(
    borde: Borde, con_textos: int
) -> None:
    """Lo que hace *Email Address Obfuscation* de Cloudflare con un HTML sin `no-transform`. Y lo que
    llegó no se imprime: lleva el nombre y el domicilio de una persona."""

    def esconde_los_correos(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        protegido = b'href="/cdn-cgi/l/email-protection#1a7275'
        return estado, cabeceras, cuerpo.replace(b'href="mailto:hola@carta.cooking', protegido)

    borde.aplicacion = con_textos
    borde.alterar = esconde_los_correos
    salida, texto = borde.correr()
    assert salida == 1 and texto.count("el borde cambió la página") >= 2, texto
    borde.alterar = lambda n, r, estado, cabeceras, cuerpo: (
        estado,
        cabeceras,
        cuerpo.replace(b"<title>", b"<title>Otra "),
    )
    salida, texto = borde.correr()
    assert salida == 1 and "no es «Aviso de privacidad»" in texto
    assert not [dato for dato in DATOS.values() if dato in texto]


# --- Rojo: algo no coincide -----------------------------------------------------------------------


@pytest.mark.ac("AC-43.19")
def test_sin_la_regla_del_borde_sale_en_rojo_y_dice_cual_falta(borde: Borde) -> None:
    borde.regla = False
    salida, texto = borde.correr()
    assert salida == 1, texto
    assert texto.count(REGLA) == 4
    assert "4 diferencias" in texto


@pytest.mark.ac("AC-43.19")
def test_el_rojo_dice_direccion_ruta_cabecera_esperado_recibido_y_que_no_se_deshace(
    borde: Borde,
) -> None:
    def relajada(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        if nombre == CARTA and ruta == "/":
            cabeceras = [
                (k, v.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"))
                for k, v in cabeceras
            ]
        return estado, cabeceras, cuerpo

    borde.alterar = relajada
    salida, texto = borde.correr()
    assert salida == 1
    assert f"https://{CARTA}:{borde.puerto}/ · Content-Security-Policy script-src" in texto
    assert "se esperaba: 'self'\n" in texto
    assert "llegó:       'self' 'unsafe-inline'" in texto
    assert "el despliegue YA ESTÁ HECHO y no se deshace solo" in texto


@pytest.mark.ac("AC-43.19")
def test_en_rojo_tampoco_se_imprimen_el_host_de_sentry_ni_el_proyecto(borde: Borde) -> None:
    def segunda_fuente(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        directiva = "frame-src " if nombre == PANEL else "connect-src "
        cabeceras = [
            (k, v.replace(directiva, f"{directiva}https://otra.example "))
            if k.lower() == "content-security-policy"
            else (k, v)
            for k, v in cabeceras
        ]
        return estado, cabeceras, cuerpo

    borde.alterar = segunda_fuente
    salida, texto = borde.correr()
    assert salida == 1, texto
    # Las dos diferencias salen, con lo que sí se puede ver.
    assert "Content-Security-Policy frame-src" in texto and "<proyecto>" in texto
    assert "Content-Security-Policy connect-src" in texto and "<host de Sentry>" in texto
    assert PROYECTO not in texto and INGESTA not in texto


def _una_regla_del_borde_anade(clave: str, valor: str) -> Alterar:
    def alterar(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        return estado, [*cabeceras, (clave, valor)], cuerpo

    return alterar


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    ("clave", "valor"),
    [
        ("X-Frame-Options", "DENY"),  # la misma dos veces también
        ("X-Frame-Options", "SAMEORIGIN"),
        ("Content-Security-Policy", "default-src *"),
        ("Cache-Control", "max-age=14400"),
        ("Content-Type", "text/html"),  # aunque el primero siga siendo el bueno
        ("Access-Control-Allow-Origin", "*"),
    ],
)
def test_una_cabecera_que_anade_el_borde_es_rojo(borde: Borde, clave: str, valor: str) -> None:
    borde.alterar = _una_regla_del_borde_anade(clave, valor)
    salida, texto = borde.correr()
    assert salida == 1, texto
    assert f"· {clave}" in texto


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    "respuesta",
    [
        (200, [("Content-Type", "text/html")], b"<title>Estamos en mantenimiento</title>"),
        (301, [("Location", "https://otro.example/")], b""),
    ],
    ids=["200-con-otra-cosa", "redireccion"],
)
def test_una_direccion_que_contesta_otra_cosa_es_rojo(
    borde: Borde, respuesta: tuple[int, Cabeceras, bytes]
) -> None:
    borde.alterar = lambda *_: respuesta
    salida, texto = borde.correr()
    assert salida == 1, texto
    assert "bien " not in texto


# --- Rojo: no se pudo comprobar -------------------------------------------------------------------


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    "respuesta",
    [
        (403, [("Content-Type", "text/plain")], b"error code: 1010"),
        (403, [("cf-mitigated", "challenge")], b"<title>Just a moment...</title>"),
        (429, [], b""),
        (502, [], b"<title>502 Bad Gateway</title>"),
        (521, [], b"error code: 521"),
        (200, [("Content-Encoding", "br")], b"\x0b\x00\x80x\x03"),
    ],
    ids=["1010", "reto", "429", "502", "521", "ilegible"],
)
def test_si_no_contesta_carta_no_se_pudo_comprobar(
    borde: Borde, respuesta: tuple[int, Cabeceras, bytes]
) -> None:
    borde.alterar = lambda *_: respuesta
    salida, texto = borde.correr()
    assert salida == 2, texto
    assert "0 diferencias" in texto and "sin comprobar:" in texto


@pytest.mark.ac("AC-43.19")
def test_una_sola_fila_sin_comprobar_ya_no_es_verde(borde: Borde) -> None:
    def una_cae(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        if ruta == "/sw.js" and nombre == PANEL:
            return 502, [], b""
        return estado, cabeceras, cuerpo

    borde.alterar = una_cae
    salida, texto = borde.correr()
    assert salida == 2, texto


@pytest.mark.ac("AC-43.19")
def test_sin_red_no_se_pudo_comprobar(borde: Borde) -> None:
    cerrada = guion.Red(conectar_a=("127.0.0.1", _puerto_libre()), contexto=borde.contexto)
    salida, texto = borde.correr(cerrada)
    assert salida == 2, texto
    assert f"0 de {len(guion.filas(local=False))} filas comprobadas" in texto


@pytest.mark.ac("AC-43.19")
def test_con_un_certificado_que_no_vale_no_se_pudo_comprobar(borde: Borde) -> None:
    salida, texto = borde.correr(guion.Red(conectar_a=("127.0.0.1", borde.puerto)))
    assert salida == 2, texto
    assert "CERTIFICATE_VERIFY_FAILED" in texto
    assert not borde.pedidas


@pytest.mark.ac("AC-43.19")
def test_una_respuesta_que_no_llega_corta_en_el_plazo(borde: Borde) -> None:
    def lenta(
        nombre: str, ruta: str, estado: int, cabeceras: Cabeceras, cuerpo: bytes
    ) -> tuple[int, Cabeceras, bytes]:
        time.sleep(1.5)
        return estado, cabeceras, cuerpo

    borde.alterar = lenta
    inicio = time.monotonic()
    salida, texto = borde.correr(borde.red(plazo=0.3))
    assert salida == 2, texto
    assert time.monotonic() - inicio < 10, "una dirección caída se deja de pedir"


# --- A través de un proxy (así se corre desde una sesión de la nube) ------------------------------

USUARIO, CLAVE = "usuaria", "clave" + "%40" + "inventada"
CREDENCIAL = base64.b64encode(f"{USUARIO}:{unquote(CLAVE)}".encode()).decode()


@dataclass
class Proxy:
    """Un proxy `CONNECT` de mentira: anota lo que le piden y lleva el túnel al borde de prueba."""

    destino: int
    rechaza: bool = False
    puerto: int = 0
    pedidos: list[tuple[str, dict[str, str]]] = field(default_factory=list)


def _puentear(uno: socket.socket, otro: socket.socket) -> None:
    while True:
        for listo in select.select([uno, otro], [], [], 10)[0] or [None]:
            trozo = listo.recv(65536) if listo else b""
            if not trozo:
                return
            (otro if listo is uno else uno).sendall(trozo)


@pytest.fixture
def proxy(borde: Borde, monkeypatch: pytest.MonkeyPatch) -> Iterator[Proxy]:
    propio = Proxy(destino=borde.puerto)

    class Manejador(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            pedido = b""
            while b"\r\n\r\n" not in pedido and (trozo := self.request.recv(4096)):
                pedido += trozo
            primera, *resto = pedido.split(b"\r\n\r\n")[0].decode("latin-1").split("\r\n")
            cabeceras = dict(linea.split(": ", 1) for linea in resto)
            propio.pedidos.append((primera, {k.lower(): v for k, v in cabeceras.items()}))
            if propio.rechaza:
                self.request.sendall(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                return
            with socket.create_connection(("127.0.0.1", propio.destino), timeout=10) as adentro:
                self.request.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
                with contextlib.suppress(OSError):
                    _puentear(self.request, adentro)

    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Manejador) as servidor:
        servidor.daemon_threads = True
        propio.puerto = servidor.server_address[1]
        hilo = threading.Thread(target=servidor.serve_forever, daemon=True)
        hilo.start()
        for variable in ("https_proxy", "no_proxy", "NO_PROXY", "REQUEST_METHOD"):
            monkeypatch.delenv(variable, raising=False)
        # De mitades: una dirección con usuario y clave tiene forma de credencial.
        direccion = "http://" + f"{USUARIO}:{CLAVE}" + "@" + f"127.0.0.1:{propio.puerto}"
        monkeypatch.setenv("HTTPS_PROXY", direccion)
        try:
            yield propio
        finally:
            servidor.shutdown()
            hilo.join(5)


@pytest.mark.ac("AC-43.18")
def test_con_proxy_el_tunel_va_al_nombre_y_el_nombre_no_cambia(borde: Borde, proxy: Proxy) -> None:
    salida, texto = borde.correr(guion.Red(contexto=borde.contexto))
    assert salida == 0, texto
    assert len(proxy.pedidos) == len(guion.filas(local=False))
    tuneles = {" ".join(primera.split()[:2]) for primera, _ in proxy.pedidos}
    assert tuneles == {f"CONNECT {CARTA}:{borde.puerto}", f"CONNECT {PANEL}:{borde.puerto}"}
    assert {c["proxy-authorization"] for _, c in proxy.pedidos} == {f"Basic {CREDENCIAL}"}
    assert set(borde.nombres_tls) == {CARTA, PANEL}
    hosts = {cabeceras["host"] for cabeceras in borde.cabeceras_recibidas}
    assert hosts == {f"{CARTA}:{borde.puerto}", f"{PANEL}:{borde.puerto}"}
    # La credencial es del proxy: ni llega a la aplicación ni se imprime.
    assert not any("proxy-authorization" in c for c in borde.cabeceras_recibidas)
    assert CREDENCIAL not in texto and CLAVE not in texto and unquote(CLAVE) not in texto


@pytest.mark.ac("AC-43.19")
def test_si_el_proxy_rechaza_no_se_pudo_y_no_dice_la_credencial(borde: Borde, proxy: Proxy) -> None:
    proxy.rechaza = True
    salida, texto = borde.correr(guion.Red(contexto=borde.contexto))
    assert salida == 2, texto
    assert proxy.pedidos and not borde.pedidas
    assert "407" in texto
    assert CREDENCIAL not in texto and CLAVE not in texto and unquote(CLAVE) not in texto


# --- Cada fila y cada cabecera --------------------------------------------------------------------

_MARCA = re.compile(r"\?comprobacion=[0-9a-f]{8}$")


@dataclass
class Grabada:
    """Las respuestas de una pasada buena, para repetirlas cambiadas."""

    respuestas: dict[tuple[str, str], guion.Respuesta]
    local: bool = False

    def pedir(self, direccion: guion.Direccion, ruta: str) -> guion.Respuesta:
        # Lo que no se grabó es una ruta inventada: el 404 de siempre.
        no_existe = self.respuestas[(direccion.nombre, "/panel.html")]
        return self.respuestas.get((direccion.nombre, _MARCA.sub("", ruta)), no_existe)


@pytest.fixture(scope="module")
def grabacion(borde_del_modulo: Borde, aplicacion: int) -> dict[tuple[str, str], guion.Respuesta]:
    return _grabar(borde_del_modulo, aplicacion)


@pytest.fixture(scope="module")
def grabacion_con_textos(
    borde_del_modulo: Borde, con_textos: int
) -> dict[tuple[str, str], guion.Respuesta]:
    return _grabar(borde_del_modulo, con_textos)


def _grabar(borde_del_modulo: Borde, puerto: int) -> dict[tuple[str, str], guion.Respuesta]:
    borde_del_modulo.aplicacion = puerto
    borde_del_modulo.regla, borde_del_modulo.alterar = True, None
    grabadas: dict[tuple[str, str], guion.Respuesta] = {}
    red = borde_del_modulo.red()

    class Grabadora:
        local = False

        def pedir(self, direccion: guion.Direccion, ruta: str) -> guion.Respuesta:
            respuesta = red.pedir(direccion, ruta)
            grabadas[(direccion.nombre, _MARCA.sub("", ruta))] = respuesta
            return respuesta

    informe = _pasada(borde_del_modulo, Grabadora())
    assert informe.salida == 0, informe.diferencias
    assert len(grabadas) == len(guion.filas(local=False))
    return grabadas


def _pasada(borde: Borde, red: Any) -> guion.Informe:
    carta, panel = borde.bases()
    return guion.comprobar(
        guion.leer_direccion("carta", carta, local=False),
        guion.leer_direccion("panel", panel, local=False),
        red,
        lambda _: None,
    )


REVISADAS = (
    "Content-Security-Policy",
    "X-Frame-Options",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "Permissions-Policy",
    "Cross-Origin-Opener-Policy",
    "Strict-Transport-Security",
    "Cache-Control",
    "Location",
    "X-Robots-Tag",
)


def _sin(respuesta: guion.Respuesta, nombre: str) -> tuple[tuple[str, str], ...]:
    return tuple((k, v) for k, v in respuesta.cabeceras if k.lower() != nombre.lower())


def _mutaciones(respuesta: guion.Respuesta) -> Iterator[tuple[str, str, guion.Respuesta]]:
    """(lo que se hizo, lo que el rojo debe nombrar, la respuesta cambiada)."""
    for nombre in REVISADAS:
        valores = respuesta.todas(nombre)
        if not valores:
            continue
        (valor,) = valores
        resto = _sin(respuesta, nombre)
        yield f"sin {nombre}", nombre, replace(respuesta, cabeceras=resto)
        for hecho, nuevas in (
            ("cambiada", [(nombre, "otra-cosa")]),
            ("repetida", [(nombre, valor), (nombre, valor)]),
        ):
            yield f"{nombre} {hecho}", nombre, replace(respuesta, cabeceras=(*resto, *nuevas))
    politica = respuesta.primera("Content-Security-Policy")
    directivas = politica.split("; ")
    for i, directiva in enumerate(directivas):
        nombre = directiva.split()[0]
        for hecho, nuevas in (
            ("sin ella", directivas[:i] + directivas[i + 1 :]),
            ("con una fuente de más", [*directivas[:i], f"{directiva} *", *directivas[i + 1 :]]),
            ("repetida", [*directivas, directiva]),
        ):
            cabeceras = (
                *_sin(respuesta, "Content-Security-Policy"),
                ("Content-Security-Policy", "; ".join(nuevas)),
            )
            yield (
                f"{nombre} {hecho}",
                f"Content-Security-Policy {nombre}",
                replace(respuesta, cabeceras=cabeceras),
            )
    de_mas = (*respuesta.cabeceras, ("Access-Control-Allow-Origin", "*"))
    yield "con CORS", "Access-Control-Allow-Origin", replace(respuesta, cabeceras=de_mas)
    if not respuesta.todas("Cross-Origin-Opener-Policy"):
        con_coop = (*respuesta.cabeceras, ("Cross-Origin-Opener-Policy", "same-origin"))
        yield "con COOP", "Cross-Origin-Opener-Policy", replace(respuesta, cabeceras=con_coop)
    otro = 200 if respuesta.estado != 200 else 404
    yield "otro estado", "estado", replace(respuesta, estado=otro)


_TODAS = guion.filas(local=False)
_LEGALES = [f for f in _TODAS if f.apagada is not None]


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize("fila", _TODAS, ids=[f"{f.sitio}-{f.ruta}" for f in _TODAS])
def test_cada_fila_de_la_tabla_se_pone_en_rojo(
    borde_del_modulo: Borde, grabacion: dict[tuple[str, str], guion.Respuesta], fila: guion.Fila
) -> None:
    _se_pone_en_rojo(borde_del_modulo, grabacion, fila)


@pytest.mark.ac("AC-49.1")
@pytest.mark.parametrize("fila", _LEGALES, ids=[f"{f.sitio}-{f.ruta}" for f in _LEGALES])
def test_cada_pagina_legal_publicada_se_pone_en_rojo(
    borde_del_modulo: Borde,
    grabacion_con_textos: dict[tuple[str, str], guion.Respuesta],
    fila: guion.Fila,
) -> None:
    assert grabacion_con_textos[_llave(fila, HOJA)].estado == 200
    _se_pone_en_rojo(borde_del_modulo, grabacion_con_textos, fila, HOJA)


_MITAD = "llegó cortada"
_HUECO = "se lee un hueco sin llenar"


def _cambiar(viejo: bytes, nuevo: bytes) -> Callable[[bytes], bytes]:
    def hacer(cuerpo: bytes) -> bytes:
        assert re.search(viejo, cuerpo), viejo
        return re.sub(viejo, nuevo, cuerpo)

    return hacer


@pytest.mark.ac("AC-49.1")
@pytest.mark.ac("AC-49.28")
@pytest.mark.parametrize("sitio", ["carta", "panel"])
@pytest.mark.parametrize(
    ("rutas", "romper", "dice"),
    [
        (tuple(HOJAS), lambda cuerpo: cuerpo[: len(cuerpo) // 2], _MITAD),
        (tuple(HOJAS), _cambiar(rb"</html>", b""), _MITAD),
        (tuple(HOJAS), _cambiar(rb"</h1>", b" [NOMBRE DEL RESPONSABLE]</h1>"), _HUECO),
        (tuple(HOJAS), _cambiar(rb"</h1>", " {qué cambia}</h1>".encode()), _HUECO),
        (tuple(HOJAS), _cambiar(rb'<link rel="stylesheet"[^>]*>', b""), "no pide su hoja"),
        (
            ("/terminos",),
            _cambiar(rb'<article id="restaurantes">', b"<article>"),
            "le falta el texto",
        ),
        ((RECLAMOS,), _cambiar(rb"&amp;body=[^\"]*", b"&amp;body="), "no trae su texto"),
        ((RECLAMOS,), _cambiar(rb"&amp;body=[^\"]*", b""), "no trae su texto"),
        ((RECLAMOS,), _cambiar(rb"subject=[^&]*", b"subject="), "no trae asunto"),
        ((RECLAMOS,), _cambiar(rb"&amp;body=", b"&amp;body=%5BSU%20NOMBRE%5D%0D%0A"), "un hueco"),
        ((RECLAMOS,), _cambiar(rb"mailto:[^?]*", b"mailto:otro@ejemplo.mx"), "no va a hola@"),
        ((RECLAMOS,), _cambiar(rb'href="mailto:[^"]*"', b'href="/terminos"'), "0 correos"),
        ((HOJA,), lambda cuerpo: cuerpo[: len(cuerpo) // 2], "no es la hoja de estilo entera"),
    ],
    ids=[
        *("a la mitad", "sin su cierre", "un corchete sin llenar", "una llave sin llenar"),
        *("sin pedir su hoja", "sin uno de sus textos", "correo vacío", "correo sin texto"),
        *("correo sin asunto", "correo con un hueco", "correo a otra dirección", "sin correos"),
        "la hoja a la mitad",
    ],
)
def test_una_pagina_legal_rota_es_rojo_en_cada_direccion(
    borde_del_modulo: Borde,
    grabacion_con_textos: dict[tuple[str, str], guion.Respuesta],
    sitio: str,
    rutas: tuple[str, ...],
    romper: Callable[[bytes], bytes],
    dice: str,
) -> None:
    for ruta in rutas:
        buena = grabacion_con_textos[(sitio, ruta)]
        rota = replace(buena, cuerpo=romper(buena.cuerpo))
        informe = _pasada(borde_del_modulo, Grabada({**grabacion_con_textos, (sitio, ruta): rota}))
        assert informe.salida == 1
        suyas = [d for d in informe.diferencias if d.ruta == ruta]
        assert [dice in d.recibido for d in suyas if d.que == "cuerpo"][:1] == [True], (ruta, suyas)
        dicho: list[str] = []
        guion.informar(informe, dicho.append)
        assert not [dato for dato in DATOS.values() if dato in "\n".join(dicho)]


@pytest.mark.ac("AC-49.1")
@pytest.mark.parametrize("sitio", ["carta", "panel"])
@pytest.mark.parametrize("ruta", [*HOJAS, HOJA])
@pytest.mark.parametrize("estado", [404, 500])
def test_una_sola_pagina_legal_que_no_abre_es_rojo(
    borde_del_modulo: Borde,
    grabacion_con_textos: dict[tuple[str, str], guion.Respuesta],
    sitio: str,
    ruta: str,
    estado: int,
) -> None:
    cerrada = replace(grabacion_con_textos[(sitio, "/panel.html")], estado=estado)
    informe = _pasada(borde_del_modulo, Grabada({**grabacion_con_textos, (sitio, ruta): cerrada}))
    assert informe.salida == 1
    assert ruta in {d.ruta for d in informe.diferencias}


def _llave(fila: guion.Fila, estilo: str) -> tuple[str, str]:
    """Qué se pidió por esa fila. `estilo`: la hoja de los textos legales, que apagados es otra."""
    halladas = {
        "carta_js": "/assets/entrada-abc.js",
        "panel_js": "/panel-assets/entrada-abc.js",
        "fuente": "/fonts/letra.woff2",
        "carta_estilo": estilo,
        "panel_estilo": estilo,
    }
    return fila.sitio, fila.ruta.format(**halladas)


def _se_pone_en_rojo(
    borde_del_modulo: Borde,
    grabacion: dict[tuple[str, str], guion.Respuesta],
    fila: guion.Fila,
    estilo: str = "/privacidad/estilo-comprobacion.css",
) -> None:
    llave = _llave(fila, estilo)
    buena = grabacion[llave]
    if fila.borde:
        propio = grabacion[("carta", "/panel.html")]
        cambios = [
            ("el 404 nuestro", "reparto", propio),
            ("un 200", "reparto", replace(buena, estado=200)),
            ("otro 403 nuestro", "reparto", grabacion[("carta", "/api/v1/op/mesas")]),
        ]
    else:
        cambios = list(_mutaciones(buena))
        if fila.cuerpo is not None:
            pagina = replace(buena, cuerpo=PAGINA_DEL_BORDE)
            cambios.append(("una página de error con estas cabeceras", "cuerpo", pagina))
    carta, panel = borde_del_modulo.bases()
    donde = (carta if fila.sitio == "carta" else panel) + llave[1]
    verdes = []
    for hecho, nombrado, cambiada in cambios:
        informe = _pasada(borde_del_modulo, Grabada({**grabacion, llave: cambiada}))
        nombrados = {d.que for d in informe.diferencias if d.direccion + d.ruta == donde}
        if informe.salida != 1 or not any(que.startswith(nombrado) for que in nombrados):
            verdes.append((hecho, informe.salida, sorted(nombrados)))
    assert not verdes
