"""Lo que comparten los avisos al teléfono del dueño y a los aparatos del personal (T-4.59, T-4.70, ADR-025). Sin
FastAPI y sin base: no sabe de quién es un teléfono ni decide a quién se le envía. Eso lo dice cada uno en su
sitio (`telefonos_dueno._a_quien` y `telefonos_personal.a_quien`).

**La dirección es un secreto** (RFC 8030 §8.3): se busca por su huella y sale sólo hacia `app.core.webpush`."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum
from math import ceil
from typing import Any

import jwt

from app.core.config import settings
from app.core.errores import ErrorCarta
from app.core.webpush import ErrorSuscripcion, Mensaje, Mensajero, Que, Resultado, Suscripcion
from app.services.alertas import sin_enlaces
from app.services.analitica import zona_de
from app.services.correo_comprobado import sin_telefonos

log = logging.getLogger("carta.telefonos")

PRUEBAS_POR_HORA = 20  # [supuesto]
VIDA_DE_UN_AVISO_S = 240  # caduca antes de la revisión siguiente (ADR-025 §3)
ACUSE_VALE = timedelta(minutes=10)
ENVIOS_A_LA_VEZ = 8  # [supuesto]
LARGO_DEL_TEXTO = 40
PLAZO_CANDADO_MS = 3_000


class Tipo(StrEnum):
    PRUEBA = "prueba"
    COMANDAS = "comandas"
    CUENTA = "cuenta"  # nadie lo confirma


@dataclass(frozen=True, slots=True)
class DatosDelNavegador:
    destino: str = field(repr=False)
    p256dh: str = field(repr=False)
    auth: str = field(repr=False)


def suscripcion_no_valida() -> ErrorCarta:
    """La misma para una dirección mala, una de otro tipo de teléfono y una que ya es de otro."""
    return ErrorCarta(
        "SUSCRIPCION_NO_VALIDA", "No pudimos activar los avisos aquí. Inténtalo otra vez.", 409
    )


# ---------------------------------------------------------------------------
# Huellas y etiquetas
# ---------------------------------------------------------------------------


def hmac_de(que: str) -> bytes:
    return hmac.new(settings.SECRET_KEY.encode(), f"carta:avisos:{que}".encode(), "sha256").digest()


def huella_destino(destino: str) -> str:
    """SHA-256 sin llave: una dirección lleva al menos 100 bits al azar y no se adivina probando."""
    return hashlib.sha256(destino.encode()).hexdigest()


def etiqueta_de(que: str) -> str:
    """Con la que un aviso sustituye al anterior, en la pantalla y en la cola del servicio (`Topic`, que
    viaja sin cifrar y admite 32 caracteres)."""
    return base64.urlsafe_b64encode(hmac_de(f"etiqueta:{que}")[:24]).decode()


def bloque_de(ip: str) -> str:
    """El `/48` de una IPv6: dentro caben 65,536 redes, y a una conexión fija se le puede dar entero. En una
    red móvil puede ser de varios clientes, y entonces cuentan juntos. Lo demás es su propio bloque."""
    try:
        red = ipaddress.ip_network(ip, strict=False)
    except ValueError:  # sin la cabecera del borde no es una dirección
        return ip
    if isinstance(red, ipaddress.IPv6Network) and red.prefixlen > 48:
        return str(red.supernet(new_prefix=48))
    return ip


# ---------------------------------------------------------------------------
# El acuse
# ---------------------------------------------------------------------------


def firmar_acuse(de: str, dicho: Mapping[str, str], revisada_en: datetime) -> str:
    """Lo que el teléfono devuelve al enseñar el aviso: vence con su revisión. `de` separa las firmas: uno del
    personal no vale por uno del dueño, ni al revés."""
    return jwt.encode(
        {
            **dicho,
            "rev": revisada_en.isoformat(),
            "exp": ceil((revisada_en + ACUSE_VALE).timestamp()),
        },
        hmac_de(de),
        algorithm="HS256",
    )


def leer_acuse(de: str, texto: str) -> tuple[dict[str, Any], datetime] | None:
    """Lo que dice y de qué revisión, o `None` si no lo firmó Carta para `de` o ya venció."""
    try:
        dicho = jwt.decode(texto, hmac_de(de), algorithms=["HS256"], options={"require": ["exp"]})
        return dicho, datetime.fromisoformat(dicho["rev"])
    except (jwt.PyJWTError, KeyError, TypeError, ValueError):
        return None


# ---------------------------------------------------------------------------
# Qué dice y cómo se manda
# ---------------------------------------------------------------------------


def corto(texto: str) -> str:
    """Lo que escribe un dueño (el nombre de su restaurante, el de una mesa) puede llegar al teléfono de quien
    escribió su código por error: sin enlaces, sin teléfonos y corto."""
    limpio = sin_telefonos(sin_enlaces(texto))
    if len(limpio) > LARGO_DEL_TEXTO:
        limpio = f"{limpio[: LARGO_DEL_TEXTO - 1].rstrip()}…"
    return limpio


def texto_de_comandas(
    *, restaurante: str, zona: str, cuantas: int, mesa: str, desde: datetime
) -> tuple[str, str]:
    """Título y cuerpo (AC-45.13): `mesa` y `desde`, los de la más antigua. Nunca un alias, un platillo ni una
    nota."""
    una = cuantas == 1
    hora = desde.astimezone(zona_de(zona)).strftime("%H:%M")
    return (
        f"{'1 comanda' if una else f'{cuantas} comandas'} sin atender · {corto(restaurante)}",
        f"{'Mesa' if una else 'La más antigua: mesa'} {corto(mesa)}, desde las {hora}.",
    )


async def repartir(
    mensajero: Mensajero, envios: Sequence[tuple[Suscripcion, Mensaje]]
) -> list[Resultado]:
    """Cada mensaje a su teléfono, `ENVIOS_A_LA_VEZ` como mucho; los resultados, en el mismo orden. El fallo
    de uno no toca a los demás. **Quien llama ya confirmó:** no se espera con una transacción abierta."""
    turno = asyncio.Semaphore(ENVIOS_A_LA_VEZ)

    async def uno(suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
        async with turno:
            try:
                return await mensajero.enviar(suscripcion, mensaje)
            except ErrorSuscripcion:
                return Resultado(Que.RECHAZADO, None, "fuera de la lista")

    resultados = list(await asyncio.gather(*(uno(*e) for e in envios)))
    for r in resultados:
        if r.que is not Que.SALIO:
            log.warning(
                "avisos: el envío a un teléfono no salió bien (%s, %s: %s)",
                r.que,
                r.servicio,
                r.detalle,
            )
    return resultados


class Salio(StrEnum):
    """Cómo salió una de prueba."""

    SI = "si"
    QUIZA = "quiza"
    NO = "no"
    YA_NO_EXISTE = "ya_no_existe"  # y Carta lo quitó


def como_salio(resultado: Resultado) -> Salio:
    return {
        Que.SALIO: Salio.SI,
        Que.QUIZA: Salio.QUIZA,
        Que.YA_NO_EXISTE: Salio.YA_NO_EXISTE,
    }.get(resultado.que, Salio.NO)
