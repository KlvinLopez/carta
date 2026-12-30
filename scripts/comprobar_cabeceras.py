"""Las cabeceras de seguridad y el reparto de las dos direcciones, contra lo desplegado.

AC-43.18 y AC-43.19 (spec 005, ADR-023 §9, T-4.43). Uso:

    python3 scripts/comprobar_cabeceras.py --carta https://carta.cooking \\
        --panel https://panel.carta.cooking
    python3 scripts/comprobar_cabeceras.py --local --carta http://localhost:8000 \\
        --panel http://panel.localhost:8000

Sale con **0** si todo coincide, con **1** si algo no coincide y con **2** si no pudo comprobar
(sin red, sin certificado, respuesta ilegible, el borde rechaza el guion). Cualquiera que no sea 0
es un rojo.

**La tabla de lo esperado está escrita aquí y no importa nada de `app/`, a propósito:** si alguien
relaja una cabecera en el código, esto tiene que ponerse en rojo. Quien cambie una cabecera de
`app/core/cabeceras.py` cambia también esta tabla (`tests/unit/test_comprobar_cabeceras.py` avisa
si dejan de decir lo mismo). Sólo usa la biblioteca estándar: en el despliegue corre con el
`python3` del runner, sin instalar nada.

Sólo lee (`GET`), sin credenciales ni cookies, sin seguir redirecciones, con el certificado
comprobado y con plazo por petición. **Una sola pasada y sin reintentos**: reintentar hasta que
salga verde escondería una diferencia que sólo aparece a veces. Contra lo publicado espera antes
de empezar, porque justo al desplegar todavía puede contestar la versión anterior.

**Lo que el borde cambia y es normal, y por qué no es un rojo:**

- Comprime el cuerpo (se pide sin comprimir; si llega en gzip se lee, y en otra cosa sale con 2).
- Debilita el `ETag` al comprimir (`W/`): no se compara.
- Añade cabeceras suyas (`CF-RAY`, `Server`, `NEL`, `Report-To`…): sólo se miran las de la tabla.
- Puede escribir los nombres, las directivas y las fuentes con otras mayúsculas o en otro orden.
- Con su *Browser Cache TTL* manda `max-age=14400` sobre los íconos, aunque el origen diga
  `no-cache` (visto el 12 de noviembre de 2026): no se piden. `/sw.js` sí, porque tiene su regla.
- Guarda un año lo inmutable con las cabeceras de entonces: se pide con una consulta nueva.

**Las páginas de los textos legales** (T-4.113) valen publicadas o apagadas (`LEGAL_PUBLICAR`),
con las mismas cabeceras de seguridad, y todas igual: unas sí y otras no es un rojo. Publicadas, se
piden las cinco y su hoja de estilo en las dos direcciones, y cada una tiene que llegar hasta su
cierre, sin un hueco por llenar y, la del reclamo, con sus dos correos escritos. Llevan el nombre y el
domicilio de una persona, así que de ellas nunca se imprime lo que llegó.

`--local` es para la API de esta máquina (CI y desarrollo): por HTTP, sin HSTS, y la API del
comensal en el panel contesta nuestro 404. Sin él (staging y producción) se exige HTTPS y HSTS, y
ahí contesta el 403 del borde (regla `la-carta-no-en-el-panel`, `deploy/railway/README.md`).
"""

from __future__ import annotations

import argparse
import gzip
import http.client
import json
import re
import secrets
import socket
import ssl
import sys
import time
import traceback
import urllib.request
import zlib
from base64 import b64encode
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from html import unescape
from urllib.parse import parse_qs, unquote, urlsplit

TODO_COINCIDE, NO_COINCIDE, NO_SE_PUDO = 0, 1, 2

# El borde niega con 1010 el `User-Agent` que Python manda por omisión. Sin nombres ni correos.
AGENTE = "Mozilla/5.0 (compatible; comprobacion-de-cabeceras/1.0)"
PLAZO_S = 10.0
# Supuesto: Railway da 5 s a la versión anterior para cerrar (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS`)
# y el paso de humo ya esperó a `/health`; el resto es holgura para el cambio de una a otra.
ESPERA_PUBLICADO_S = 30.0
CUERPO_MAXIMO = 4 * 1024 * 1024

CARTA, PANEL = "carta", "panel"

# --- Lo esperado ---------------------------------------------------------------------------------

# T-4.42: publicar con `TRUSTED_TYPES=informar` o `apagado` es un rojo, también a propósito.
EXIGE_TRUSTED_TYPES = True
TRUSTED_TYPES = {
    # La lista cerrada de nombres, sólo en la carta: en el panel los pone Google (ADR-023 §8).
    CARTA: {"require-trusted-types-for": ("'script'",), "trusted-types": ("carta",)},
    PANEL: {"require-trusted-types-for": ("'script'",)},
}

NINGUNO = ("'none'",)
CSP_CARTA: dict[str, tuple[str, ...]] = {
    "default-src": ("'self'",),
    "script-src": ("'self'",),
    "style-src": ("'self'",),
    "font-src": ("'self'",),
    "img-src": ("'self'",),
    "manifest-src": ("'self'",),
    "connect-src": ("'self'",),
    "frame-src": NINGUNO,
    "object-src": NINGUNO,
    "frame-ancestors": NINGUNO,
    "base-uri": NINGUNO,
    "form-action": ("'self'",),
}
# Sólo el panel se abre a Google (Firebase Auth), con lo que fija la guía de Railway.
CSP_PANEL: dict[str, tuple[str, ...]] = {
    **CSP_CARTA,
    "script-src": ("'self'", "https://apis.google.com"),
    "connect-src": (
        "'self'",
        "https://identitytoolkit.googleapis.com",
        "https://securetoken.googleapis.com",
    ),
    # Sin `'none'`: su única fuente es la del proyecto de Firebase, que cambia con el ambiente.
    "frame-src": (),
}
_SENTRY = re.compile(r"https://o\d+\.ingest(\.[a-z]{2})?\.sentry\.io")
_FIREBASE = re.compile(r"https://[a-z0-9-]+\.firebaseapp\.com")

HSTS = "max-age=31536000; includeSubDomains"
PERMISOS = "camera=(), microphone=(), geolocation=()"
# Sólo el documento del panel: el dueño lee con la cámara el QR de un aparato.
PERMISOS_DOCUMENTO_PANEL = "camera=(self), microphone=(), geolocation=()"
FIJAS = {
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
}
SOLO_PANEL = {"Cross-Origin-Opener-Policy": "same-origin-allow-popups"}
# Carta no usa CORS: cada página llama a la API de su propia dirección.
NUNCA = ("Access-Control-Allow-Origin",)

SIN_GUARDAR = "no-store"
REVALIDAR = "no-cache"
# Sin `no-transform`, Cloudflare cambia los correos de la página por un script suyo (ADR-027 §1).
REVALIDAR_TAL_CUAL = "no-cache, no-transform"
SIN_BUSCADORES = "noindex, noarchive"
INMUTABLE = "public, max-age=31536000, immutable"

SIGNIFICA = {
    "Content-Security-Policy": "cambia de dónde puede cargar código, imágenes o datos la página",
    "Content-Security-Policy require-trusted-types-for": (
        "un texto podría volverse código: ¿`TRUSTED_TYPES` está en `informar` o `apagado`?"
    ),
    "X-Frame-Options": "otra página podría enmarcar ésta y robar toques (el PIN)",
    "X-Content-Type-Options": "el navegador podría adivinar el tipo y ejecutar lo que no es código",
    "Referrer-Policy": "la dirección de la página (con el código de mesa) podría salir a otro sitio",
    "Permissions-Policy": "cambia quién puede pedir cámara, micrófono o ubicación",
    "Cross-Origin-Opener-Policy": "cambia si la ventana que abrió el panel conserva el control",
    "Strict-Transport-Security": "el navegador podría volver a entrar sin HTTPS",
    "Access-Control-Allow-Origin": "otro sitio podría leer respuestas de Carta",
    "Cache-Control": "el borde o el navegador guardarían lo que no deben (o dejarían de guardar)",
    "X-Robots-Tag": "un buscador guardaría el nombre y el domicilio de quien opera Carta",
    "Location": "la mudanza manda a otro sitio o pierde la ruta",
    "Content-Type": "no es la respuesta que se pidió, o el navegador no sabe cuál creer",
}

# --- Red -----------------------------------------------------------------------------------------


class NoSePudo(Exception):
    """No hay con qué comparar: sin red, sin certificado o una respuesta que no se entiende."""


@dataclass(frozen=True)
class Direccion:
    nombre: str  # CARTA o PANEL
    esquema: str
    host: str
    puerto: int

    @property
    def base(self) -> str:
        omitido = self.puerto == (443 if self.esquema == "https" else 80)
        return f"{self.esquema}://{self.host}" + ("" if omitido else f":{self.puerto}")


@dataclass(frozen=True)
class Respuesta:
    estado: int
    cabeceras: tuple[tuple[str, str], ...]
    cuerpo: bytes

    def todas(self, nombre: str) -> list[str]:
        """Todas las líneas con ese nombre: una regla del borde que añade la suya no sustituye a la
        del origen, y mirar sólo la primera no la vería."""
        buscado = nombre.lower()
        return [valor.strip() for clave, valor in self.cabeceras if clave.lower() == buscado]

    def primera(self, nombre: str) -> str:
        return next(iter(self.todas(nombre)), "")


@dataclass(frozen=True)
class Red:
    """Cómo se llega a cada nombre. `conectar_a` y `contexto` son de las pruebas."""

    local: bool = False
    conectar_a: tuple[str, int] | None = None
    contexto: ssl.SSLContext | None = None
    plazo: float = PLAZO_S

    def pedir(self, direccion: Direccion, ruta: str) -> Respuesta:
        limite = time.monotonic() + self.plazo
        conexion = self._conexion(direccion)
        try:
            conexion.request(
                "GET",
                ruta,
                headers={
                    "User-Agent": AGENTE,
                    "Accept": "*/*",
                    "Accept-Encoding": "identity",
                    "Connection": "close",
                },
            )
            respuesta = conexion.getresponse()
            cuerpo = bytearray()
            while len(cuerpo) < CUERPO_MAXIMO:
                trozo = respuesta.read1(65536)
                if not trozo:
                    break
                cuerpo += trozo
                if time.monotonic() > limite:
                    raise NoSePudo(f"la respuesta tardó más de {self.plazo:g} s")
            # Nada de esto lanza solo: `read1` devuelve vacío ante un corte, y tras una línea de
            # cabecera mal formada las que van detrás (quizá la que sobra) ya no se leen.
            if len(cuerpo) >= CUERPO_MAXIMO:
                raise NoSePudo(f"el cuerpo pasa de {CUERPO_MAXIMO} bytes y no se leyó entero")
            if respuesta.length:
                raise NoSePudo(f"la respuesta llegó cortada: faltan {respuesta.length} bytes")
            if respuesta.headers.defects:
                raise NoSePudo("hay una línea de cabecera mal formada: no se leen las de detrás")
            cabeceras = tuple(respuesta.getheaders())
            return Respuesta(
                respuesta.status, cabeceras, _descomprimir(bytes(cuerpo), respuesta.headers)
            )
        except (OSError, http.client.HTTPException) as error:
            raise NoSePudo(f"{type(error).__name__}: {error}") from error
        finally:
            conexion.close()

    def _conexion(self, direccion: Direccion) -> http.client.HTTPConnection:
        host, puerto = direccion.host, direccion.puerto
        proxy = None
        destino = self.conectar_a
        if self.local:
            # Python no resuelve `panel.localhost`: se conecta a la máquina y el nombre va en `Host`.
            destino = ("127.0.0.1", puerto)
        elif destino is None and not urllib.request.proxy_bypass(host):
            proxy = urllib.request.getproxies().get(direccion.esquema)
        conexion: http.client.HTTPConnection
        if direccion.esquema == "https":
            contexto = self.contexto or ssl.create_default_context()
            if proxy:
                partes = urlsplit(proxy)
                conexion = http.client.HTTPSConnection(
                    partes.hostname or "", partes.port or 80, timeout=self.plazo, context=contexto
                )
                extra = {}
                if partes.username:
                    clave = f"{unquote(partes.username)}:{unquote(partes.password or '')}"
                    extra["Proxy-Authorization"] = "Basic " + b64encode(clave.encode()).decode()
                conexion.set_tunnel(host, puerto, headers=extra)
                return conexion
            conexion = http.client.HTTPSConnection(
                host, puerto, timeout=self.plazo, context=contexto
            )
        else:
            conexion = http.client.HTTPConnection(host, puerto, timeout=self.plazo)
        if destino is not None:
            fijo = destino
            # El nombre (y con él `Host`, SNI y la comprobación del certificado) no cambia.
            conexion._create_connection = (  # type: ignore[attr-defined]
                lambda _direccion, *resto: socket.create_connection(fijo, *resto)
            )
        return conexion


def _descomprimir(cuerpo: bytes, cabeceras: http.client.HTTPMessage) -> bytes:
    codificacion = (cabeceras.get("content-encoding") or "identity").strip().lower()
    try:
        if codificacion == "identity":
            return cuerpo
        if codificacion == "gzip":
            return gzip.decompress(cuerpo)
        if codificacion == "deflate":
            return zlib.decompress(cuerpo)
    except (OSError, EOFError, zlib.error) as error:
        raise NoSePudo(f"el cuerpo en {codificacion} no se puede leer") from error
    raise NoSePudo(f"llegó comprimido con «{codificacion}», que no se pidió ni se puede leer")


# --- Las filas -----------------------------------------------------------------------------------


def _codigo_de(respuesta: Respuesta) -> str | None:
    """El `codigo` de nuestra envoltura de error, o `None` si el cuerpo no es nuestro."""
    try:
        codigo = json.loads(respuesta.cuerpo)["error"]["codigo"]
    except (ValueError, KeyError, TypeError):
        return None
    return codigo if isinstance(codigo, str) else None


Cuerpo = Callable[[Respuesta], str | None]


def error_nuestro(codigo: str) -> Cuerpo:
    def mirar(respuesta: Respuesta) -> str | None:
        llego = _codigo_de(respuesta)
        if llego == codigo:
            return None
        return f"se esperaba nuestro error {codigo} y llegó {llego or _muestra(respuesta)}"

    return mirar


def salud_de(sitio: str) -> Cuerpo:
    def mirar(respuesta: Respuesta) -> str | None:
        try:
            datos = json.loads(respuesta.cuerpo)
            estado, llego = datos["status"], datos["sitio"]
        except (ValueError, KeyError, TypeError):
            return f"no es la respuesta de /health: {_muestra(respuesta)}"
        if estado == "ok" and llego == sitio:
            return None
        return (
            f"se esperaba sitio «{sitio}» y llegó «{llego}»: revisa DOMINIO y DOMINIO_PANEL "
            "(con «null» ninguna otra página abre)"
        )

    return mirar


def con_texto(*trozos: str, sin: str = "") -> Cuerpo:
    def mirar(respuesta: Respuesta) -> str | None:
        texto = respuesta.cuerpo.decode("utf-8", "replace")
        if all(t in texto for t in trozos) and not (sin and sin in texto):
            return None
        return f"no es el archivo esperado: {_muestra(respuesta)}"

    return mirar


# Lo que un texto lleva mientras nadie lo llena: `[NOMBRE DEL RESPONSABLE]`, `{qué cambia}`.
_POR_LLENAR = re.compile(r"\[[A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ ]+\]|\{[^{}]*\}")
_HOJA_LEGAL = r'<link rel="stylesheet" href="(/privacidad/estilo-[0-9a-f]+\.css)">'


def texto_legal(titulo: str, *articulos: str, correos: int = 0) -> Cuerpo:
    """La página entera: su título, sus artículos, su hoja y sus correos ya escritos."""

    def mirar(respuesta: Respuesta) -> str | None:
        texto = respuesta.cuerpo.decode("utf-8", "replace")
        if "/cdn-cgi/" in texto:
            return "el borde cambió la página: metió un script suyo donde había un correo"
        if f"<title>{titulo} · Carta</title>" not in texto:
            return f"no es «{titulo}»: {len(respuesta.cuerpo)} bytes (no se imprimen)"
        if not texto.rstrip().endswith("</html>"):
            return f"llegó cortada: {len(respuesta.cuerpo)} bytes, sin su cierre"
        if faltan := [a for a in articulos if f'<article id="{a}">' not in texto]:
            return f"le falta el texto de {', '.join(faltan)}"
        if _POR_LLENAR.search(texto):
            return "se lee un hueco sin llenar, entre corchetes o llaves"
        if not re.search(_HOJA_LEGAL, texto):
            return "no pide su hoja de estilo"
        escritos = re.findall(r'href="(mailto:[^"]*\?[^"]*)"', texto)
        if len(escritos) != correos:
            return f"trae {len(escritos)} correos ya escritos, y son {correos}"
        return "; ".join(p for p in map(_correo_escrito, escritos) if p) or None

    return mirar


def _correo_escrito(enlace: str) -> str | None:
    """Qué le falta al enlace que abre el correo del reclamo."""
    partes = urlsplit(unescape(enlace))
    campos = parse_qs(partes.query)
    if partes.path != "hola@carta.cooking":
        return "un correo ya escrito no va a hola@carta.cooking"
    if not "".join(campos.get("subject", [])).strip():
        return "un correo ya escrito no trae asunto"
    cuerpo = "".join(campos.get("body", []))
    if len(cuerpo.splitlines()) < 2:
        return "un correo ya escrito no trae su texto"
    return "un correo ya escrito trae un hueco sin llenar" if _POR_LLENAR.search(cuerpo) else None


def hoja_legal(respuesta: Respuesta) -> str | None:
    texto = respuesta.cuerpo.decode("utf-8", "replace").strip()
    if texto.startswith("/*") and "\nbody {" in texto and texto.endswith("}"):
        return None
    return f"no es la hoja de estilo entera: {_muestra(respuesta)}"


def archivo(comienzo: bytes = b"") -> Cuerpo:
    def mirar(respuesta: Respuesta) -> str | None:
        cuerpo = respuesta.cuerpo
        if cuerpo and cuerpo.startswith(comienzo) and not cuerpo.lstrip().startswith(b"<"):
            return None
        return f"no es el archivo esperado: {_muestra(respuesta)}"

    return mirar


def _muestra(respuesta: Respuesta) -> str:
    texto = " ".join(respuesta.cuerpo[:160].decode("utf-8", "replace").split())
    return f"«{texto}»" if texto else "un cuerpo vacío"


def _puede_traer_datos(fila: Fila, respuesta: Respuesta) -> bool:
    """Un 2xx donde se espera un rechazo puede ser la autenticación rota: el cuerpo llevaría datos
    de un restaurante, y el registro del despliegue es público."""
    return fila.estado >= 400 and 200 <= respuesta.estado < 300


def _sin_imprimir(respuesta: Respuesta) -> str:
    return (
        f"un {respuesta.estado} con {len(respuesta.cuerpo)} bytes "
        "(no se imprimen: podrían ser datos)"
    )


@dataclass(frozen=True)
class Fila:
    sitio: str
    ruta: str  # puede llevar `{carta_js}`, `{fuente}`…, que salen de los documentos
    estado: int = 200
    tipo: str = ""  # el `Content-Type` contiene esto
    cache: str = SIN_GUARDAR
    cuerpo: Cuerpo | None = None
    documento: bool = False  # el documento del panel lleva la cámara
    destino: str = ""  # `Location`; `{panel}` es la dirección del panel
    borde: bool = False  # lo contesta el 403 del borde: no se miran cabeceras
    hallar: tuple[tuple[str, str], ...] = ()  # (nombre, patrón) a sacar del cuerpo
    robots: str = ""  # `X-Robots-Tag`
    apagada: Fila | None = None  # lo que también vale, con los textos legales sin publicar
    si_no_se_hallo: str = ""  # qué pedir si ningún documento dijo cuál


def filas(local: bool) -> list[Fila]:
    """Lo que se pide: cada tipo de respuesta en cada dirección y el reparto entre ellas."""
    json_, html, js = "application/json", "text/html", "javascript"
    carta = con_texto("<title>Carta</title>", 'id="app"')
    panel = con_texto("<title>Carta · Panel</title>", 'id="app"')
    de_la_carta = (
        ("carta_js", r'src="(/assets/[^"?#]+\.js)"'),
        ("fuente", r'href="(/fonts/[^"?#]+\.woff2)"'),
    )
    del_panel = (("panel_js", r'src="(/panel-assets/[^"?#]+\.js)"'),)
    no_existe = error_nuestro("RECURSO_NO_ENCONTRADO")

    def documento(sitio: str, ruta: str, cuerpo: Cuerpo, **mas: object) -> Fila:
        return Fila(sitio, ruta, tipo=html, cache=REVALIDAR, cuerpo=cuerpo, **mas)  # type: ignore[arg-type]

    def salud(sitio: str) -> Fila:
        return Fila(sitio, "/health", tipo=json_, cuerpo=salud_de(sitio))

    def error(sitio: str, ruta: str, estado: int, codigo: str) -> Fila:
        return Fila(sitio, ruta, estado, tipo=json_, cuerpo=error_nuestro(codigo))

    def estatico(sitio: str, ruta: str, tipo: str, cuerpo: Cuerpo) -> Fila:
        return Fila(sitio, ruta, tipo=tipo, cache=INMUTABLE, cuerpo=cuerpo)

    def legales(sitio: str) -> list[Fila]:
        """Las cinco páginas y, al final, la hoja de estilo que dijo la primera."""
        paginas = {
            "/privacidad": texto_legal("Aviso de privacidad", "privacidad"),
            "/privacidad/personal": texto_legal("Aviso de privacidad para el personal", "personal"),
            "/terminos": texto_legal("Condiciones y términos", "comensal", "restaurantes"),
            "/acerca": texto_legal("Acerca de Carta", "acerca"),
            "/derechos-de-autor": texto_legal(
                "Reclamar una foto o un texto", "reclamos", correos=2
            ),
        }
        la_hoja = f"{sitio}_estilo"
        return [
            *(
                Fila(
                    sitio,
                    ruta,
                    tipo=html,
                    cache=REVALIDAR_TAL_CUAL,
                    cuerpo=cuerpo,
                    robots=SIN_BUSCADORES,
                    hallar=((la_hoja, _HOJA_LEGAL),) if ruta == "/privacidad" else (),
                    apagada=error(sitio, ruta, 404, "RECURSO_NO_ENCONTRADO"),
                )
                for ruta, cuerpo in paginas.items()
            ),
            Fila(
                sitio,
                f"{{{la_hoja}}}",
                tipo="text/css",
                cache=INMUTABLE,
                cuerpo=hoja_legal,
                robots=SIN_BUSCADORES,
                apagada=error(sitio, f"{{{la_hoja}}}", 404, "RECURSO_NO_ENCONTRADO"),
                si_no_se_hallo="/privacidad/estilo-comprobacion.css",
            ),
        ]

    def de_la_carta_en_el_panel(ruta: str) -> Fila:
        if local:
            return Fila(PANEL, ruta, 404, tipo=json_, cuerpo=no_existe)
        return Fila(PANEL, ruta, 403, borde=True)

    menu = "/api/v1/p/menu/comprobacion-de-cabeceras"
    personal = "/staff/comprobacion-de-cabeceras"
    return [
        salud(CARTA),
        documento(CARTA, "/", carta, hallar=de_la_carta),
        documento(CARTA, "/m/comprobacion-de-cabeceras", carta),
        documento(CARTA, "/index.html", carta),
        estatico(CARTA, "{carta_js}", js, archivo()),
        estatico(CARTA, "{fuente}", "font/woff2", archivo(b"wOF2")),
        Fila(CARTA, "/sw.js", tipo=js, cache=REVALIDAR, cuerpo=con_texto("self.")),
        # El worker de avisos del personal (ADR-025 §10): el mismo archivo que el del dueño.
        Fila(
            CARTA,
            "/staff/_avisos/sw.js",
            tipo=js,
            cache=REVALIDAR,
            cuerpo=con_texto("notificationclick"),
        ),
        # El ícono del personal: contesta igual exista o no el restaurante.
        Fila(
            CARTA,
            f"{personal}/app.webmanifest",
            tipo="application/manifest+json",
            cache=REVALIDAR,
            cuerpo=con_texto(f'"start_url": "{personal}"'),
        ),
        error(CARTA, "/assets/comprobacion-de-cabeceras.js", 404, "RECURSO_NO_ENCONTRADO"),
        error(CARTA, "/panel.html", 404, "RECURSO_NO_ENCONTRADO"),
        # Control del reparto: la API del comensal sí existe aquí (y la base contesta).
        error(CARTA, menu, 404, "RECURSO_NO_ENCONTRADO"),
        error(CARTA, "/api/v1/op/mesas", 403, "APARATO_NO_AUTORIZADO"),
        error(CARTA, "/api/v1/admin/restaurantes", 410, "PANEL_EN_OTRA_DIRECCION"),
        Fila(
            CARTA,
            "/admin/personal?comprobacion=1",
            302,
            destino="{panel}/admin/personal?comprobacion=1",
        ),
        *legales(CARTA),
        salud(PANEL),
        Fila(PANEL, "/", 302, destino="/admin"),
        documento(PANEL, "/admin", panel, documento=True, hallar=del_panel),
        estatico(PANEL, "{panel_js}", js, archivo()),
        # El panel no lleva *service worker*: sólo el que quita uno anterior.
        Fila(
            PANEL,
            "/sw.js",
            tipo=js,
            cache=REVALIDAR,
            cuerpo=con_texto("registration.unregister", sin="precache"),
        ),
        error(PANEL, "/api/v1/admin/restaurantes", 401, "SIN_CREDENCIAL"),
        error(PANEL, "/panel.html", 404, "RECURSO_NO_ENCONTRADO"),
        # «Carta Avisos» (ADR-025 §2): su documento, sin la cámara del panel, y su worker.
        documento(PANEL, "/admin/avisos/", con_texto("<title>Carta Avisos</title>", 'id="app"')),
        Fila(
            PANEL,
            "/admin/avisos/sw.js",
            tipo=js,
            cache=REVALIDAR,
            cuerpo=con_texto("notificationclick"),
        ),
        *legales(PANEL),
        de_la_carta_en_el_panel("/m/comprobacion-de-cabeceras"),
        de_la_carta_en_el_panel("/staff/comprobacion-de-cabeceras"),
        de_la_carta_en_el_panel(menu),
        de_la_carta_en_el_panel("/api/v1/op/mesas"),
    ]


# --- La comparación ------------------------------------------------------------------------------


@dataclass(frozen=True)
class Diferencia:
    direccion: str
    ruta: str
    que: str
    esperado: str
    recibido: str
    significa: str = ""

    def __str__(self) -> str:
        texto = (
            f"{self.direccion}{self.ruta} · {self.que}\n"
            f"      se esperaba: {self.esperado}\n"
            f"      llegó:       {self.recibido}"
        )
        return texto + (f"\n      significa:   {self.significa}" if self.significa else "")


def _partes(valor: str, separador: str) -> frozenset[str]:
    return frozenset(p.strip().lower() for p in valor.split(separador) if p.strip())


def _permisos(valor: str) -> frozenset[str]:
    return frozenset("".join(p.split()) for p in _partes(valor, ","))


def _como_conjunto(nombre: str) -> Callable[[str], object]:
    if nombre == "Permissions-Policy":
        return _permisos
    if nombre == "Strict-Transport-Security":
        return lambda valor: _partes(valor, ";")
    if nombre == "Cache-Control":
        return lambda valor: _partes(valor, ",")
    if nombre == "Location":
        return lambda valor: valor
    return str.lower


@dataclass
class _Mirada:
    """Una respuesta frente a su fila."""

    direccion: Direccion
    ruta: str
    respuesta: Respuesta
    diferencias: list[Diferencia] = field(default_factory=list)

    def rojo(self, que: str, esperado: str, recibido: str, significa: str = "") -> None:
        self.diferencias.append(
            Diferencia(
                self.direccion.base,
                self.ruta,
                que,
                esperado,
                recibido,
                significa or SIGNIFICA.get(que) or SIGNIFICA.get(que.split(" ")[0], ""),
            )
        )

    def una_sola(self, nombre: str) -> str | None:
        """El valor de la cabecera, o `None` si falta o se repite (que ya es un rojo)."""
        valores = self.respuesta.todas(nombre)
        if len(valores) > 1:
            self.rojo(
                nombre,
                "una sola vez",
                f"{len(valores)} veces: " + " | ".join(f"«{v}»" for v in valores),
            )
        return valores[0] if len(valores) == 1 else None

    def igual(self, nombre: str, esperado: str | None) -> None:
        llego = self.una_sola(nombre)
        if len(self.respuesta.todas(nombre)) > 1:
            return
        if esperado is None:
            if llego is not None:
                self.rojo(nombre, "que no venga", f"«{llego}»")
            return
        como = _como_conjunto(nombre)
        if llego is None or como(llego) != como(esperado):
            self.rojo(nombre, f"«{esperado}»", "no vino" if llego is None else f"«{llego}»")

    def csp(self, sitio: str, dominio: str) -> None:
        nombre = "Content-Security-Policy"
        valor = self.una_sola(nombre)
        if valor is None:
            if not self.respuesta.todas(nombre):
                self.rojo(nombre, "la política de esta dirección", "no vino")
            return
        if "," in valor:  # dos políticas en una línea: lo mismo que repetirla
            self.rojo(nombre, "una sola política", f"«{valor}»")
            return
        llego: dict[str, frozenset[str]] = {}
        for trozo in valor.split(";"):
            palabras = trozo.lower().split()
            if not palabras:
                continue
            if palabras[0] in llego:
                self.rojo(f"{nombre} {palabras[0]}", "una sola vez", "repetida")
            llego.setdefault(palabras[0], frozenset(palabras[1:]))
        esperada = dict(CSP_PANEL if sitio == PANEL else CSP_CARTA)
        if EXIGE_TRUSTED_TYPES:
            esperada.update(TRUSTED_TYPES[sitio])
        for directiva in sorted(esperada.keys() | llego.keys()):
            que = f"{nombre} {directiva}"
            if directiva not in llego:
                self.rojo(que, _fuentes(sitio, directiva, esperada[directiva]), "no vino")
            elif directiva not in esperada:
                self.rojo(que, "que no venga", " ".join(sorted(llego[directiva])))
            elif not _fuentes_bien(sitio, directiva, esperada, llego[directiva], dominio):
                self.rojo(
                    que,
                    _fuentes(sitio, directiva, esperada[directiva]),
                    " ".join(sorted(llego[directiva])) or "sin fuentes",
                )


def _formas(sitio: str, directiva: str, dominio: str) -> tuple[Callable[[str], bool] | None, bool]:
    """La fuente que cambia con el ambiente: qué forma tiene y si es obligatoria."""
    if directiva == "img-src":
        # El origen público de las fotos (R2), un nombre bajo el dominio de la carta.
        def de_fotos(fuente: str) -> bool:
            if not re.fullmatch(r"https://[a-z0-9.-]+", fuente):
                return False
            host = fuente.removeprefix("https://")
            return host == dominio or host.endswith("." + dominio)

        return de_fotos, False
    if directiva == "connect-src":
        return lambda fuente: bool(_SENTRY.fullmatch(fuente)), False
    if directiva == "frame-src" and sitio == PANEL:
        return lambda fuente: bool(_FIREBASE.fullmatch(fuente)), True
    return None, False


def _fuentes_bien(
    sitio: str,
    directiva: str,
    esperada: dict[str, tuple[str, ...]],
    llego: frozenset[str],
    dominio: str,
) -> bool:
    fijas = frozenset(esperada[directiva])
    if not fijas <= llego:
        return False
    de_mas = llego - fijas
    forma, obligatoria = _formas(sitio, directiva, dominio)
    if forma is None:
        return not de_mas
    if len(de_mas) > 1 or (obligatoria and not de_mas):
        return False
    return all(forma(fuente) for fuente in de_mas)


def _fuentes(sitio: str, directiva: str, fijas: tuple[str, ...]) -> str:
    texto = " ".join(fijas)
    extra = {
        "img-src": " (y, si acaso, un origen https bajo el dominio de la carta)",
        "connect-src": " (y, si acaso, un host de ingesta de Sentry)",
    }.get(directiva, "")
    if directiva == "frame-src" and sitio == PANEL:
        return "https://<proyecto>.firebaseapp.com"
    return texto + extra


def comparar(
    fila: Fila,
    direccion: Direccion,
    ruta: str,
    respuesta: Respuesta,
    *,
    panel: Direccion,
    dominio: str,
    local: bool,
) -> list[Diferencia]:
    """Las diferencias entre lo que dice la fila y lo que contestó."""
    mirada = _Mirada(direccion, ruta, respuesta)
    if fila.borde:
        if respuesta.estado == 404 and _codigo_de(respuesta) is not None:
            mirada.rojo(
                "reparto",
                "403 del borde",
                "nuestro 404",
                "falta la regla la-carta-no-en-el-panel en Cloudflare (deploy/railway/README.md, "
                "«Para la maestra: Cloudflare»): tras un Rollback la carta se abriría en el panel",
            )
        elif respuesta.estado != 403 or _codigo_de(respuesta) is not None:
            llego = (
                _sin_imprimir(respuesta)
                if _puede_traer_datos(fila, respuesta)
                else f"{respuesta.estado} {_codigo_de(respuesta) or _muestra(respuesta)}"
            )
            mirada.rojo(
                "reparto",
                "403 del borde",
                llego,
                "la carta no está cerrada en la dirección del panel",
            )
        return mirada.diferencias

    if respuesta.estado != fila.estado:
        mirada.rojo(
            "estado",
            str(fila.estado),
            f"{respuesta.estado} {_codigo_de(respuesta) or ''}".strip(),
            "no contesta lo que esta dirección debe contestar",
        )
    tipo = mirada.una_sola("Content-Type")
    if fila.tipo and len(respuesta.todas("Content-Type")) <= 1:
        if fila.tipo not in (tipo or "").lower():
            mirada.rojo("Content-Type", fila.tipo, f"«{tipo or ''}»")
    if fila.cuerpo is not None:
        if _puede_traer_datos(fila, respuesta):
            mirada.rojo("cuerpo", f"el de {fila.ruta}", _sin_imprimir(respuesta))
        elif (problema := fila.cuerpo(respuesta)) is not None:
            mirada.rojo("cuerpo", f"el de {fila.ruta}", problema)

    mirada.csp(fila.sitio, dominio)
    for nombre, valor in FIJAS.items():
        mirada.igual(nombre, valor)
    mirada.igual("Permissions-Policy", PERMISOS_DOCUMENTO_PANEL if fila.documento else PERMISOS)
    for nombre, valor in SOLO_PANEL.items():
        mirada.igual(nombre, valor if fila.sitio == PANEL else None)
    mirada.igual("Strict-Transport-Security", None if local else HSTS)
    for nombre in NUNCA:
        mirada.igual(nombre, None)
    mirada.igual("Cache-Control", fila.cache)
    if fila.robots:
        mirada.igual("X-Robots-Tag", fila.robots)
    if fila.destino:
        mirada.igual("Location", fila.destino.format(panel=panel.base))
    return mirada.diferencias


def _rechazo_del_borde(fila: Fila, respuesta: Respuesta) -> str | None:
    """Lo que no es Carta contestando: no hay con qué comparar (salida 2, no 1)."""
    estado = respuesta.estado
    if estado == 429:
        return "429: demasiadas peticiones; vuelve a correrlo en un minuto"
    if respuesta.primera("cf-mitigated").lower() == "challenge":
        return "el borde pide un reto de navegador a este guion"
    if estado == 403 and b"error code: 1010" in respuesta.cuerpo:
        return "el borde niega el guion (error 1010, Browser Integrity Check)"
    if estado in (502, 503, 504) or 520 <= estado <= 530:
        if _codigo_de(respuesta) is None:
            return f"{estado}: el borde o el proveedor no llegan a la aplicación"
    return None


@dataclass
class Informe:
    pedidas: int = 0
    comprobadas: int = 0
    diferencias: list[Diferencia] = field(default_factory=list)
    sin_comprobar: list[str] = field(default_factory=list)
    # De cada página de los textos legales, su dirección y su ruta, y si está publicada.
    textos: list[tuple[str, str, bool]] = field(default_factory=list)

    @property
    def salida(self) -> int:
        if self.diferencias:
            return NO_COINCIDE
        # Verde sólo si corrieron todas las filas, y hay filas.
        if self.sin_comprobar or not self.pedidas or self.comprobadas != self.pedidas:
            return NO_SE_PUDO
        return TODO_COINCIDE


def _textos_a_medias(textos: Sequence[tuple[str, str, bool]]) -> list[Diferencia]:
    """Las que no van con las demás: si faltan en una dirección, quien está en ella no las lee."""
    publicadas = sum(publicada for _, _, publicada in textos)
    casi_todas = publicadas * 2 > len(textos)
    como = {True: "publicada", False: "sin publicar"}
    return [
        Diferencia(
            direccion,
            ruta,
            "estado",
            f"{como[casi_todas]}, como las demás páginas de los textos legales",
            como[publicada],
            "un enlace a los textos legales da 404",
        )
        for direccion, ruta, publicada in textos
        if publicada is not casi_todas
    ]


def dominio_comun(carta: str, panel: str) -> str:
    """El dominio que comparten las dos direcciones (`carta.cooking`)."""
    comunes: list[str] = []
    for una, otra in zip(reversed(carta.split(".")), reversed(panel.split(".")), strict=False):
        if una != otra:
            break
        comunes.insert(0, una)
    dominio = ".".join(comunes)
    if carta == panel or (len(comunes) < 2 and dominio != "localhost"):
        raise NoSePudo("la carta y el panel deben ser dos nombres del mismo dominio")
    return dominio


def leer_direccion(nombre: str, url: str, *, local: bool) -> Direccion:
    partes = urlsplit(url)
    host = (partes.hostname or "").lower()
    if not host or partes.path not in ("", "/") or partes.query or "@" in partes.netloc:
        raise NoSePudo(f"--{nombre} debe ser sólo esquema y nombre, sin ruta: {url}")
    if local:
        if partes.scheme not in ("http", "https") or not (
            host in ("localhost", "127.0.0.1") or host.endswith(".localhost")
        ):
            raise NoSePudo(f"--local es sólo para esta máquina, no para {url}")
    elif partes.scheme != "https":
        raise NoSePudo(f"--{nombre} debe ser https (o usa --local): {url}")
    puerto = partes.port or (443 if partes.scheme == "https" else 80)
    return Direccion(nombre, partes.scheme, host, puerto)


def comprobar(
    carta: Direccion,
    panel: Direccion,
    red: Red,
    decir: Callable[[str], None] = print,
) -> Informe:
    """Pide cada fila una vez y la compara. Una dirección que no contesta se deja de pedir."""
    dominio = dominio_comun(carta.host, panel.host)
    tabla = filas(red.local)
    informe = Informe(pedidas=len(tabla))
    halladas: dict[str, str] = {}
    caidas: dict[str, str] = {}
    marca = secrets.token_hex(4)
    for fila in tabla:
        direccion = carta if fila.sitio == CARTA else panel
        try:
            ruta = fila.ruta.format(**halladas)
        except KeyError:
            if not fila.si_no_se_hallo:
                informe.sin_comprobar.append(
                    f"{direccion.base} {fila.ruta}: el documento no dijo qué archivo pedir"
                )
                continue
            ruta = fila.si_no_se_hallo
        if fila.sitio in caidas:
            informe.sin_comprobar.append(f"{direccion.base}{ruta}: {caidas[fila.sitio]}")
            continue
        # Lo inmutable se guarda un año en el borde, con sus cabeceras de entonces: una consulta
        # que nadie ha pedido hace que conteste la aplicación de ahora.
        pedida = f"{ruta}?comprobacion={marca}" if fila.cache == INMUTABLE else ruta
        try:
            respuesta = red.pedir(direccion, pedida)
        except NoSePudo as error:
            caidas[fila.sitio] = str(error)
            informe.sin_comprobar.append(f"{direccion.base}{ruta}: {error}")
            continue
        if (motivo := _rechazo_del_borde(fila, respuesta)) is not None:
            informe.sin_comprobar.append(f"{direccion.base}{ruta}: {motivo}")
            continue
        informe.comprobadas += 1
        if fila.apagada is not None:
            publicada = respuesta.estado != fila.apagada.estado
            informe.textos.append((direccion.base, ruta, publicada))
            fila = fila if publicada else fila.apagada
        nuevas = comparar(
            fila,
            direccion,
            ruta,
            respuesta,
            panel=panel,
            dominio=dominio,
            local=red.local,
        )
        for nombre, patron in fila.hallar:
            hallado = re.search(patron, respuesta.cuerpo.decode("utf-8", "replace"))
            if hallado:
                halladas[nombre] = hallado[1]
            else:
                nuevas.append(
                    Diferencia(direccion.base, ruta, "cuerpo", f"que pida {patron}", "no lo pide")
                )
        informe.diferencias += nuevas
        decir(f"  {'ROJO' if nuevas else 'bien'}  {direccion.base}{ruta}")
    informe.diferencias += _textos_a_medias(informe.textos)
    return informe


def tapar(texto: str) -> str:
    """El host de Sentry y el proyecto de Firebase no se imprimen (los registros se conservan)."""
    texto = _SENTRY.sub("https://<host de Sentry>", texto)
    return _FIREBASE.sub("https://<proyecto>.firebaseapp.com", texto)


def informar(informe: Informe, decir: Callable[[str], None] = print) -> None:
    for diferencia in informe.diferencias:
        decir(f"\n  ✗ {diferencia}")
    for motivo in informe.sin_comprobar:
        decir(f"\n  ? sin comprobar: {motivo}")
    decir(
        f"\n{informe.comprobadas} de {informe.pedidas} filas comprobadas · "
        f"{len(informe.diferencias)} diferencias · {len(informe.sin_comprobar)} sin comprobar"
    )
    if informe.salida == TODO_COINCIDE:
        publicados = informe.textos and informe.textos[0][2]
        decir(f"Textos legales: {'publicados' if publicados else 'sin publicar'}.")
        decir("Las cabeceras y el reparto de las dos direcciones coinciden.")
        return
    decir(
        "ROJO. Si esto corrió tras un despliegue: el despliegue YA ESTÁ HECHO y no se deshace solo.\n"
        "Si la versión anterior todavía contestaba, vuelve a correr el trabajo en unos minutos; si\n"
        "se repite, es de verdad (qué hacer: deploy/README.md)."
    )


def ejecutar(
    argumentos: Sequence[str],
    *,
    red: Red | None = None,
    decir: Callable[[str], None] = print,
) -> int:
    analizador = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    analizador.add_argument("--carta", required=True, help="p. ej. https://carta.cooking")
    analizador.add_argument("--panel", required=True, help="p. ej. https://panel.carta.cooking")
    analizador.add_argument(
        "--local", action="store_true", help="la API de esta máquina, sin borde"
    )
    analizador.add_argument(
        "--espera",
        type=float,
        help=f"segundos antes de empezar (por omisión {ESPERA_PUBLICADO_S:g}; con --local, 0)",
    )
    dados = analizador.parse_args(argumentos)
    red = red or Red(local=dados.local)

    def con_tapa(texto: str) -> None:
        decir(tapar(texto))

    try:
        carta = leer_direccion(CARTA, dados.carta, local=red.local)
        panel = leer_direccion(PANEL, dados.panel, local=red.local)
        dominio_comun(carta.host, panel.host)
        espera = (
            dados.espera if dados.espera is not None else 0 if red.local else ESPERA_PUBLICADO_S
        )
        con_tapa(f"Cabeceras y reparto: carta {carta.base} · panel {panel.base}")
        if espera > 0:
            con_tapa(f"Espera de {espera:g} s antes de empezar (por si contesta la anterior).")
            time.sleep(espera)
        informe = comprobar(carta, panel, red, con_tapa)
    except NoSePudo as error:
        con_tapa(f"No se pudo comprobar: {error}")
        return NO_SE_PUDO
    except Exception:
        # Un error del guion no es «no coincide» ni, mucho menos, «coincide».
        con_tapa(f"No se pudo comprobar: el guion falló.\n{traceback.format_exc()}")
        return NO_SE_PUDO
    informar(informe, con_tapa)
    return informe.salida


if __name__ == "__main__":
    sys.exit(ejecutar(sys.argv[1:]))
