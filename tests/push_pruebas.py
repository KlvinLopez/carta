"""Un servicio de avisos de mentira y navegadores que descifran lo que les llega (T-4.59).

`Navegador` tiene sus llaves y descifra con su propio código, escrito aparte del de
`app.core.webpush`: así una prueba lee lo que leería el teléfono. `ServicioFalso` guarda cada petición y
contesta 201; `contesta[destino]` cambia la respuesta de un teléfono. Todo se genera al correr: ninguna
llave ni dirección vive en el repositorio.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import httpx
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.webpush import LlaveDeCarta, Mensajero, leer_llave
from app.db.models import SuscripcionAviso

CONTACTO = "https://panel.pruebas"
_SERVICIOS = {
    "android": "https://fcm.googleapis.com/fcm/send/{}",
    "firefox": "https://updates.push.services.mozilla.com/wpush/v2/{}",
    "iphone": "https://web.push.apple.com/{}",
}


def b64(crudo: bytes) -> str:
    return base64.urlsafe_b64encode(crudo).rstrip(b"=").decode()


def de_b64(texto: str) -> bytes:
    return base64.urlsafe_b64decode(texto + "=" * (-len(texto) % 4))


def valor_de_llave() -> str:
    """Lo que Calvin pega en `AVISOS_LLAVE`: 32 bytes al azar en base64."""
    return base64.b64encode(secrets.token_bytes(32)).decode()


def llave_nueva() -> LlaveDeCarta:
    return leer_llave(valor_de_llave())


def _hmac(llave: bytes, texto: bytes) -> bytes:
    return hmac.new(llave, texto, hashlib.sha256).digest()


@dataclass
class Navegador:
    destino: str = field(repr=False)
    privada: ec.EllipticCurvePrivateKey = field(repr=False)
    auth: bytes = field(repr=False)

    @classmethod
    def nuevo(cls, clase: str = "android") -> Navegador:
        return cls(
            _SERVICIOS[clase].format(secrets.token_urlsafe(40)),
            ec.generate_private_key(ec.SECP256R1()),
            secrets.token_bytes(16),
        )

    @property
    def punto(self) -> bytes:
        return self.privada.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)

    @property
    def datos(self) -> dict[str, str]:
        """Lo que la página manda a Carta."""
        return {"destino": self.destino, "p256dh": b64(self.punto), "auth": b64(self.auth)}

    def descifrar(self, cuerpo: bytes) -> bytes:
        sal, registro, largo = cuerpo[:16], int.from_bytes(cuerpo[16:20], "big"), cuerpo[20]
        suya, cifrado = cuerpo[21 : 21 + largo], cuerpo[21 + largo :]
        assert len(cifrado) <= registro and largo == 65 and len(cuerpo) <= 4096
        comun = self.privada.exchange(
            ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), suya)
        )
        ikm = _hmac(_hmac(self.auth, comun), b"WebPush: info\0" + self.punto + suya + b"\x01")
        prk = _hmac(sal, ikm)
        llave = _hmac(prk, b"Content-Encoding: aes128gcm\0\x01")[:16]
        unico = _hmac(prk, b"Content-Encoding: nonce\0\x01")[:12]
        claro = AESGCM(llave).decrypt(unico, cifrado, None)
        assert claro.endswith(b"\x02")
        return claro[:-1]


@dataclass
class Recibido:
    destino: str = field(repr=False)
    cabeceras: httpx.Headers = field(repr=False)
    cuerpo: bytes = field(repr=False)

    def leido_por(self, navegador: Navegador) -> dict[str, Any]:
        """La notificación, como la lee ese teléfono."""
        assert self.destino == navegador.destino
        carga = json.loads(navegador.descifrar(self.cuerpo))
        assert carga["web_push"] == 8030 and carga["mutable"] is True
        aviso = carga["notification"]
        assert isinstance(aviso, dict)
        return aviso


Respuesta = Callable[[httpx.Request], httpx.Response]


@dataclass
class ServicioFalso:
    llegaron: list[Recibido] = field(default_factory=list)
    contesta: dict[str, Respuesta] = field(default_factory=dict)
    al_llegar: Callable[[httpx.Request], Any] | None = None

    async def _contestar(self, peticion: httpx.Request) -> httpx.Response:
        destino = str(peticion.url)
        self.llegaron.append(Recibido(destino, peticion.headers, peticion.content))
        if self.al_llegar is not None:
            await self.al_llegar(peticion)
        return self.contesta.get(destino, lambda _: httpx.Response(201))(peticion)

    def cliente(self, **kw: Any) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self._contestar), **kw)

    def mensajero(self, llave: LlaveDeCarta | None = None, **kw: Any) -> Mensajero:
        kw.setdefault("cliente", self.cliente())
        return Mensajero(llave or llave_nueva(), CONTACTO, **kw)

    def a(self, navegador: Navegador) -> list[dict[str, Any]]:
        """Lo que le llegó a ese teléfono, ya leído."""
        return [r.leido_por(navegador) for r in self.llegaron if r.destino == navegador.destino]


def con_estado(estado: int, **cabeceras: str) -> Respuesta:
    return lambda _: httpx.Response(estado, headers=cabeceras)


def sin_respuesta(peticion: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout(f"nada de {peticion.url}")


async def conectado(
    sesion: AsyncSession, usuario_id: UUID, llave: LlaveDeCarta, clase: str = "android"
) -> tuple[Navegador, UUID]:
    """Un teléfono que esa persona ya conectó, sin pasar por las rutas. Confirma."""
    n = Navegador.nuevo(clase)
    ahora = datetime.now(UTC)
    fila = SuscripcionAviso(
        usuario_id=usuario_id,
        clase="iphone" if clase == "iphone" else "android",
        destino_huella=hashlib.sha256(n.destino.encode()).hexdigest(),
        llave_huella=llave.huella,
        conectada_en=ahora,
        confirmada_en=ahora,
        **n.datos,
    )
    sesion.add(fila)
    await sesion.commit()
    return n, fila.id
