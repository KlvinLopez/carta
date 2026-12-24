"""Web Push a mano (T-4.59, ADR-025 §3, §4 y §6): a dónde se puede enviar, cómo se cifra y cómo se envía.

No sabe de dueños, de comandas ni de la base: recibe una suscripción y un mensaje, y dice qué contestó el
servicio de avisos. Quién la recibe lo decide `app.services.telefonos_dueno`.

**A dónde.** La dirección la manda un navegador, así que es una URL que escribió otra persona. `leer_destino`
es **el único sitio que decide si Carta puede llamar ahí**, y se llama al guardarla y otra vez al enviar.
Admite `https`, sin puerto, usuario ni fragmento, en uno de los tres servicios, y sólo en la forma exacta en
que la escribe un navegador: con mayúsculas, un punto al final, un puerto o un nombre internacional no pasa,
y así la que se comprueba y la que se usa son la misma. Se manda con el certificado comprobado, sin seguir
redirecciones, sin el proxy del entorno y con `PLAZO_S` para todo: si el nombre se resolviera a otro sitio,
ahí no hay certificado de ese servicio y la petición no llega a salir.

**La dirección es un secreto** (RFC 8030 §8.3). No sale en ningún `repr` ni en ninguna excepción, y `enviar`
no lanza: contesta un `Resultado`, que lleva como mucho el nombre del tipo de fallo. El registro de `httpx`
la escribiría en cada petición: `app.core.registro` lo calla. Y por si una aparece en el texto de un error
que nadie previó, `tachar_destinos` la quita del registro y de Sentry.

**Qué va.** El mensaje cifrado de punta a punta (RFC 8291) y la firma de Carta (VAPID, RFC 8292). La llave
efímera y la sal son nuevas en cada mensaje; la firma es una por servicio y se reutiliza `FIRMA_VALE_S`, que
Apple pide no renovar más de una vez por hora ni pasar de un día.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

PLAZO_S = 5.0  # [supuesto, ADR-025 §4] todo el envío, con el DNS y el TLS
LARGO_MAXIMO_DESTINO = 1024  # la columna `suscripcion_aviso.destino`
FIRMA_VALE_S = 12 * 3600
FIRMAS_EN_MEMORIA = 32  # `*.push.apple.com` admite muchos nombres
ESPERA_MAXIMA_S = 3600  # lo más que se le hace caso a un `Retry-After` (ADR-025 §5)
ESPERA_SIN_DECIR_S = 300  # [supuesto] un 429 sin `Retry-After`: hasta la revisión siguiente
CARGA_MAXIMA = 3993  # 4,096 menos la cabecera (86), el separador (1) y la marca (16): RFC 8291 §4
_REGISTRO = 4096
_LEER_COMO_MUCHO = 1024  # de la respuesta sólo importa el estado


class Servicio(StrEnum):
    GOOGLE = "google"
    MOZILLA = "mozilla"
    APPLE = "apple"


class ErrorSuscripcion(ValueError):
    """Esta suscripción no sirve. No dice qué parte ni repite nada de ella."""

    def __init__(self) -> None:
        super().__init__("la suscripción de avisos no es de un navegador conocido")


class ErrorLlave(ValueError):
    """`AVISOS_LLAVE` no sirve. El mensaje nunca lleva el valor."""


# ---------------------------------------------------------------------------
# A dónde
# ---------------------------------------------------------------------------

_POR_NOMBRE = {
    "fcm.googleapis.com": Servicio.GOOGLE,
    "updates.push.services.mozilla.com": Servicio.MOZILLA,
}
# Con al menos un nombre delante y su punto: ni `malopush.apple.com` ni `push.apple.com`.
_DE_APPLE = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+push\.apple\.com")
_FORMA = re.compile(r"https://([a-z0-9.-]+)/(?:[A-Za-z0-9!$&'()*+,./:;=?@_~-]|%[0-9A-Fa-f]{2})+")


# Sobrar es inocuo: en un texto se tacha todo lo que siga al nombre de uno de los tres, con o sin `https://`.
_EN_UN_TEXTO = re.compile(
    r"(?i)[^\s\"'<>(]*(?:"
    + "|".join(re.escape(n) for n in (*_POR_NOMBRE, "push.apple.com"))
    + r")[^\s\"'<>]*"
)


def tachar_destinos(texto: str) -> str:
    """El texto sin direcciones de los tres servicios."""
    return _EN_UN_TEXTO.sub("<aviso>", texto)


@dataclass(frozen=True, slots=True)
class Destino:
    url: httpx.URL = field(repr=False)
    servicio: Servicio


def leer_destino(texto: str) -> Destino:
    """La dirección ya analizada, si Carta puede llamar ahí; si no, `ErrorSuscripcion`."""
    destino = _analizar(texto)
    if destino is None:
        raise ErrorSuscripcion
    return destino


def _analizar(texto: str) -> Destino | None:
    forma = _FORMA.fullmatch(texto) if len(texto) <= LARGO_MAXIMO_DESTINO else None
    if forma is None:
        return None
    try:
        url = httpx.URL(texto)
    except httpx.InvalidURL:
        return None
    # La forma ya no admite puerto, usuario ni fragmento. Se mira otra vez en la URL que se va a usar:
    # que quien comprueba y quien llama entiendan lo mismo.
    if (url.scheme, url.host, url.port, url.userinfo, str(url)) != (
        "https",
        forma[1],
        None,
        b"",
        texto,
    ):
        return None
    servicio = _POR_NOMBRE.get(url.host)
    if servicio is None and _DE_APPLE.fullmatch(url.host):
        servicio = Servicio.APPLE
    return Destino(url, servicio) if servicio is not None else None


# ---------------------------------------------------------------------------
# Las llaves del navegador y la de Carta
# ---------------------------------------------------------------------------


def _b64(crudo: bytes) -> str:
    return base64.urlsafe_b64encode(crudo).rstrip(b"=").decode()


def _de_b64(texto: str, largo: int) -> bytes:
    """Exactamente `largo` bytes. `urlsafe_b64decode` se salta lo que no entiende, por eso la forma."""
    if not re.fullmatch(r"[A-Za-z0-9_-]+={0,2}", texto) or len(texto) > 2 * largo + 4:
        raise ErrorSuscripcion
    sin_relleno = texto.rstrip("=")
    try:
        crudo = base64.urlsafe_b64decode(sin_relleno + "=" * (-len(sin_relleno) % 4))
    except ValueError:
        raise ErrorSuscripcion from None
    if len(crudo) != largo:
        raise ErrorSuscripcion
    return crudo


@dataclass(frozen=True, slots=True)
class Suscripcion:
    """Lo que hace falta para escribirle a un navegador. Todo es secreto."""

    destino: str = field(repr=False)
    p256dh: str = field(repr=False)
    auth: str = field(repr=False)


def leer_suscripcion(destino: str, p256dh: str, auth: str) -> tuple[Suscripcion, Servicio]:
    """La suscripción que mandó un navegador, comprobada y con sus llaves en una sola forma. La llave tiene
    que ser un punto de la curva P-256 y el secreto medir 16 bytes: con otra cosa, cada envío fallaría."""
    servicio = leer_destino(destino).servicio
    punto, secreto = _de_b64(p256dh, 65), _de_b64(auth, 16)
    _punto(punto)
    return Suscripcion(destino, _b64(punto), _b64(secreto)), servicio


def _punto(crudo: bytes) -> ec.EllipticCurvePublicKey:
    try:
        return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), crudo)
    except ValueError:
        raise ErrorSuscripcion from None


def _sin_comprimir(publica: ec.EllipticCurvePublicKey) -> bytes:
    return publica.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


@dataclass(frozen=True, slots=True)
class LlaveDeCarta:
    """`AVISOS_LLAVE` ya leída. `publica` es la que pide el navegador al suscribirse y `huella` la que se
    guarda en cada teléfono: con otra llave, el servicio rechaza los de antes."""

    privada: ec.EllipticCurvePrivateKey = field(repr=False)
    publica: str
    huella: str


def leer_llave(texto: str) -> LlaveDeCarta:
    """32 bytes al azar en base64 (44 caracteres). `ErrorLlave` dice qué le falta, sin repetirla."""
    try:
        crudo = base64.b64decode(texto.encode("ascii"), validate=True)
    except ValueError:  # también el `UnicodeEncodeError`
        raise ErrorLlave("no es base64") from None
    if len(crudo) != 32:
        raise ErrorLlave(f"mide {len(crudo)} bytes y tienen que ser 32")
    if len(set(crudo)) < 16:
        raise ErrorLlave("no es al azar: repite casi siempre los mismos bytes")
    try:
        privada = ec.derive_private_key(int.from_bytes(crudo, "big"), ec.SECP256R1())
    except ValueError:
        raise ErrorLlave("no cabe en la curva P-256: saca otra") from None
    publica = _sin_comprimir(privada.public_key())
    return LlaveDeCarta(privada, _b64(publica), hashlib.sha256(publica).hexdigest())


# ---------------------------------------------------------------------------
# El mensaje
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Mensaje:
    """`tema` sustituye al que siga en la cola con el mismo: viaja sin cifrar, así que nunca es el nombre ni
    el id de nadie. `vida_s` es cuánto lo guarda el servicio si el teléfono no tiene red. Van siempre con
    urgencia alta: sin ella, un Android quieto lo retrasa (ADR-025 §3)."""

    carga: bytes = field(repr=False)
    vida_s: int
    tema: str


def carga_declarativa(
    *, titulo: str, cuerpo: str, abre: str, etiqueta: str, datos: Mapping[str, Any]
) -> bytes:
    """El formato declarativo de Safari (`web_push: 8030`): un iPhone lo enseña aunque el worker falle, y
    para los demás es un JSON. `renotify` hace que vuelva a sonar al sustituir al anterior."""
    return json.dumps(
        {
            "web_push": 8030,
            "mutable": True,
            "notification": {
                "title": titulo,
                "body": cuerpo,
                "navigate": abre,
                "lang": "es-MX",
                "dir": "ltr",
                "tag": etiqueta,
                "renotify": True,
                "silent": False,
                "data": dict(datos),
            },
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()


def _hmac(llave: bytes, texto: bytes) -> bytes:
    return hmac.new(llave, texto, hashlib.sha256).digest()


def cifrar_con(
    carga: bytes, p256dh: bytes, auth: bytes, efimera: ec.EllipticCurvePrivateKey, sal: bytes
) -> bytes:
    """RFC 8291 §3.4 sobre `aes128gcm` (RFC 8188), en un solo registro. Sin azar propio, para poder
    compararlo con el ejemplo del estándar: quien envía usa `cifrar`."""
    if len(carga) > CARGA_MAXIMA:
        raise ValueError(f"el aviso mide {len(carga)} bytes y caben {CARGA_MAXIMA}")
    publica = _sin_comprimir(efimera.public_key())
    comun = efimera.exchange(ec.ECDH(), _punto(p256dh))
    entrada = _hmac(_hmac(auth, comun), b"WebPush: info\0" + p256dh + publica + b"\x01")
    base = _hmac(sal, entrada)
    llave = _hmac(base, b"Content-Encoding: aes128gcm\0\x01")[:16]
    unico = _hmac(base, b"Content-Encoding: nonce\0\x01")[:12]
    cabecera = sal + _REGISTRO.to_bytes(4, "big") + bytes([len(publica)]) + publica
    return cabecera + AESGCM(llave).encrypt(unico, carga + b"\x02", None)


def cifrar(carga: bytes, suscripcion: Suscripcion) -> bytes:
    """Con una llave efímera y una sal nuevas cada vez: repetir cualquiera de las dos descubriría el texto."""
    return cifrar_con(
        carga,
        _de_b64(suscripcion.p256dh, 65),
        _de_b64(suscripcion.auth, 16),
        ec.generate_private_key(ec.SECP256R1()),
        os.urandom(16),
    )


# ---------------------------------------------------------------------------
# El envío
# ---------------------------------------------------------------------------


class Que(StrEnum):
    """Qué contestó el servicio (ADR-025 §5)."""

    SALIO = "salio"  # lo aceptó: que el teléfono lo enseñe lo dice su acuse, no esto
    YA_NO_EXISTE = "ya_no_existe"  # lo único que borra a un teléfono
    RECHAZADO = "rechazado"  # quizá es un error de Carta: no se borra
    ESPERAR = "esperar"
    QUIZA = "quiza"  # 5xx o nada


@dataclass(frozen=True, slots=True)
class Resultado:
    que: Que
    servicio: Servicio | None  # `None`: la dirección no es de ninguno y no se llamó a nadie
    detalle: str  # el estado HTTP o el tipo del fallo: nunca la dirección
    esperar_s: int = 0


def _interpretar(servicio: Servicio, estado: int, retry_after: str | None) -> Resultado:
    detalle = str(estado)
    if 200 <= estado < 300:
        return Resultado(Que.SALIO, servicio, detalle)
    # En Apple un 404 es una ruta mal armada, o sea un error de Carta.
    if estado == 410 or (estado == 404 and servicio is not Servicio.APPLE):
        return Resultado(Que.YA_NO_EXISTE, servicio, detalle)
    if estado == 429:
        dicho = (retry_after or "").strip()
        # Diez cifras: `int` acepta miles, y lo escribe otro.
        espera = int(dicho[:10]) if dicho.isascii() and dicho.isdigit() else ESPERA_SIN_DECIR_S
        return Resultado(Que.ESPERAR, servicio, detalle, min(espera, ESPERA_MAXIMA_S))
    if estado >= 500:
        return Resultado(Que.QUIZA, servicio, detalle)
    return Resultado(Que.RECHAZADO, servicio, detalle)


def _cliente() -> httpx.AsyncClient:
    # `trust_env=False`: ni `HTTPS_PROXY` ni `SSL_CERT_FILE` del entorno. El certificado se comprueba por
    # omisión.
    return httpx.AsyncClient(
        trust_env=False,
        follow_redirects=False,
        timeout=httpx.Timeout(PLAZO_S, connect=PLAZO_S / 2),
        limits=httpx.Limits(max_connections=20, max_keepalive_connections=5),
    )


class Mensajero:
    """El camino a los tres servicios en un proceso. `contacto` es la dirección del panel: el estándar pide
    a quién buscar si algo va mal."""

    def __init__(
        self,
        llave: LlaveDeCarta,
        contacto: str,
        *,
        cliente: httpx.AsyncClient | None = None,
        plazo_s: float = PLAZO_S,
        reloj: Callable[[], float] = time.time,
    ) -> None:
        self.llave = llave
        self._contacto = contacto
        self._http = cliente or _cliente()
        self._plazo_s = plazo_s
        self._reloj = reloj
        self._firmas: dict[str, tuple[str, float]] = {}

    def _firma(self, destino: Destino) -> str:
        """El JWT para ese servicio. Vence después de lo que se reutiliza y antes de un día."""
        origen, ahora = f"https://{destino.url.host}", self._reloj()
        firma, hasta = self._firmas.get(origen, ("", 0.0))
        if ahora < hasta:
            return firma
        firma = jwt.encode(
            {"aud": origen, "exp": int(ahora) + FIRMA_VALE_S + 3600, "sub": self._contacto},
            self.llave.privada,
            algorithm="ES256",
        )
        self._firmas.pop(origen, None)
        while len(self._firmas) >= FIRMAS_EN_MEMORIA:
            del self._firmas[next(iter(self._firmas))]
        self._firmas[origen] = firma, ahora + FIRMA_VALE_S
        return firma

    async def enviar(self, suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
        """Un envío. No lanza por nada que haga el servicio o la red. `ErrorSuscripcion` si la dirección no
        es de uno de los tres: ahí no se llega a llamar."""
        destino = leer_destino(suscripcion.destino)
        cuerpo = cifrar(mensaje.carga, suscripcion)
        cabeceras = {
            "Authorization": f"vapid t={self._firma(destino)}, k={self.llave.publica}",
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": str(mensaje.vida_s),
            "Topic": mensaje.tema,
            "Urgency": "high",
            "User-Agent": "carta",
        }
        resultado: Resultado | None = None
        try:
            async with asyncio.timeout(self._plazo_s):
                peticion = self._http.build_request(
                    "POST", destino.url, content=cuerpo, headers=cabeceras
                )
                respuesta = await self._http.send(peticion, stream=True, follow_redirects=False)
                resultado = _interpretar(
                    destino.servicio, respuesta.status_code, respuesta.headers.get("retry-after")
                )
                await _terminar(respuesta)
        except Exception as error:  # su mensaje podría llevar la dirección: sólo sale su tipo
            # Si el estado ya llegó, lo que falle después no lo cambia.
            return resultado or Resultado(Que.QUIZA, destino.servicio, type(error).__name__)
        return resultado


async def _terminar(respuesta: httpx.Response) -> None:
    """Lee un poco para que la conexión se pueda usar otra vez; si trae más, se corta."""
    leidos = 0
    try:
        async for trozo in respuesta.aiter_raw():
            leidos += len(trozo)
            if leidos > _LEER_COMO_MUCHO:
                break
    finally:
        await respuesta.aclose()


__all__ = [
    "CARGA_MAXIMA",
    "Destino",
    "ErrorLlave",
    "ErrorSuscripcion",
    "LlaveDeCarta",
    "Mensaje",
    "Mensajero",
    "Que",
    "Resultado",
    "Servicio",
    "Suscripcion",
    "carga_declarativa",
    "cifrar",
    "cifrar_con",
    "leer_destino",
    "leer_llave",
    "leer_suscripcion",
]
