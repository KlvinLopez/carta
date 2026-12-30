"""Credenciales de la API: el token del comensal (invitado, T-2.1) y el del personal (T-3.4).

**Token de invitado** (ADR-003, 04_API_Spec §1.1, AC-01.2): JWT HS256 firmado con
`SECRET_KEY` en la cookie `carta_invitado` (`HttpOnly; Secure; SameSite=Lax; Path=/api/v1/p`).
No lleva nada personal: identifica al miembro, su sesión y su restaurante (regla dura 5:
`restaurante_id` sale de aquí).

**Pase que se renueva al usarse** (ADR-017 punto 4, AC-30.1, AC-30.5; T-3.12): no tiene vigencia
fija mientras la mesa siga abierta; caduca tras 24 h **sin usarse** (`INVITADO_SIN_USO_HORAS`).
El último uso viaja en el propio token (`iat`): toda petición del comensal que lo presenta y
sale bien (200, 201 o 304) recibe uno nuevo con la hora de ahora si el suyo tiene más de
`RENOVAR_PASE_TRAS` (`renovar_pase`, que llama `RutaComensal`). `exp` = `iat` + 24 h +
`RENOVAR_PASE_TRAS`: un pase usado a las T caduca entre T + 24 h y T + 24 h 5 min, nunca antes.
Así se sigue validando **sin ir a la base** (ADR-003) y el pase no se guarda por miembro
(Spec 001 §7, «persona sin teléfono»). La mesa limpia lo deja sin efecto (AC-30.4) porque cada
servicio exige la sesión viva (410) y `entrar` sólo reanuda en la sesión viva de la mesa.

La cookie vive `CONSERVAR_PASE_CADUCADO` más que el pase: el navegador todavía manda un pase
caducado y `entrar` lo lee con `pase_caducado` (firma, audiencia y emisor buenos, sólo vencido)
para dejar flotante la cuenta anterior de su dueño (AC-30.5). Un pase caducado no autoriza nada
más: ninguna otra ruta lo acepta.

**`ant`: el pase de antes de un cambio de mesa** (AC-34.6, T-4.45). El pase que `entrar` da a quien
presentó el de otro miembro dice cuál era. La primera lectura de la mesa (`GET /p/sesion`) lo usa
para olvidar el registro del cambio, y devuelve el pase sin `ant`: desde ahí una copia del de antes
ya no vale por el nuevo. Hasta esa lectura `ant` sobrevive a `renovar_pase` y a reanudar.

- `aud = "carta:invitado"` e `iss = "carta"`: un token de otra audiencia (el del personal,
  T-3.4) firmado con la misma llave no pasa por invitado, ni al revés.
- El algoritmo es fijo: `alg: none` o uno distinto del de `Settings` es 401.
- 401 `SIN_CREDENCIAL` sin cookie; 401 `TOKEN_EXPIRADO` vencido; 401 `TOKEN_INVALIDO`
  manipulado, mal formado o de otra audiencia. Los tres sin pistas en el cuerpo.

Desde T-4.26 no hay otras cookies del comensal: la de la solicitud de entrada (`carta_solicitud`,
T-3.10) y la de la espera de la mesa por limpiar (`carta_espera`, T-3.25) se retiraron con lo
que se encendía desde fuera (Spec 004, A14). Un navegador que todavía las mande no cambia nada:
ninguna ruta las lee.

`invitado_actual` sólo verifica la firma: **no consulta la base**, para que el sondeo de 3 s
pueda responder 304 desde la memoria (02 §6). Lo que depende del estado (sesión cerrada →
410) lo decide cada servicio con la fila en la mano.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from itertools import islice
from typing import Any
from uuid import UUID

import jwt
from fastapi import Depends, Request, Response

from app.core import observabilidad
from app.core.config import settings
from app.core.errores import ErrorCarta

COOKIE_INVITADO = "carta_invitado"
RUTA_COOKIE_INVITADO = "/api/v1/p"
AUDIENCIA_INVITADO = "carta:invitado"
EMISOR = "carta"
# Renovar el pase en cada petición pondría un `Set-Cookie` en cada sondeo; con 5 min el pase
# caduca entre 24 h y 24 h 5 min después del último uso. [Supuesto: 5 min.]
RENOVAR_PASE_TRAS = timedelta(minutes=5)
# Cuánto más que el pase vive la cookie (para leer el pase caducado en `entrar`, AC-30.5).
# [Supuesto: 7 días, una mesa olvidada un fin de semana; dato por conseguir: cuánto vive una
# mesa en el piloto, 04 §11.]
CONSERVAR_PASE_CADUCADO = timedelta(days=7)
# Un token con más de esto no es nuestro: la cookie nunca crece así (4 KB es el tope del
# navegador) y no gastamos CPU en decodificarlo.
LARGO_MAXIMO_TOKEN = 1024


@dataclass(frozen=True)
class Invitado:
    """Lo que el token afirma; ya verificado (firma, audiencia y vigencia)."""

    miembro_id: UUID
    sesion_id: UUID
    restaurante_id: UUID
    # Último uso del pase (`iat`); `None` si no viene de un token. No cuenta al comparar.
    usado_en: datetime | None = field(default=None, compare=False)
    # El miembro del pase con el que se pidió éste, si era otro (`ant`; T-4.45): mientras no se lea la
    # mesa con el nuevo, el de antes todavía sirve para recuperar una respuesta perdida.
    anterior: UUID | None = field(default=None, compare=False)


def _ahora() -> datetime:
    return datetime.now(UTC)


def sin_uso_invitado() -> timedelta:
    """Lo que un pase aguanta sin usarse (AC-30.5)."""
    return timedelta(hours=settings.INVITADO_SIN_USO_HORAS)


def vigencia_invitado() -> timedelta:
    """De `iat` a `exp`: 24 h sin uso más el margen de renovación."""
    return sin_uso_invitado() + RENOVAR_PASE_TRAS


def emitir_token_invitado(invitado: Invitado, *, ahora: datetime | None = None) -> str:
    momento = ahora or _ahora()
    carga: dict[str, Any] = {
        "iss": EMISOR,
        "aud": AUDIENCIA_INVITADO,
        "sub": str(invitado.miembro_id),
        "sid": str(invitado.sesion_id),
        "rid": str(invitado.restaurante_id),
        "iat": int(momento.timestamp()),
        "exp": int((momento + vigencia_invitado()).timestamp()),
    }
    if invitado.anterior is not None:
        carga["ant"] = str(invitado.anterior)
    return jwt.encode(carga, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO)


def _invalido() -> ErrorCarta:
    return ErrorCarta("TOKEN_INVALIDO", "Tu acceso a la mesa no es válido; vuelve a escanear.", 401)


def _decodificar_invitado(token: str, *, vencido: bool = False) -> dict[str, Any]:
    return jwt.decode(
        token,
        settings.SECRET_KEY,
        algorithms=[settings.JWT_ALGORITMO],
        audience=AUDIENCIA_INVITADO,
        issuer=EMISOR,
        options={
            "require": ["exp", "iat", "iss", "aud", "sub", "sid", "rid"],
            "verify_exp": not vencido,
        },
    )


def _invitado_de(carga: dict[str, Any]) -> Invitado:
    iat = carga["iat"]
    if not isinstance(iat, int) or isinstance(iat, bool):
        raise TypeError("iat")
    return Invitado(
        miembro_id=UUID(str(carga["sub"])),
        sesion_id=UUID(str(carga["sid"])),
        restaurante_id=UUID(str(carga["rid"])),
        usado_en=datetime.fromtimestamp(iat, UTC),
        anterior=UUID(str(carga["ant"])) if "ant" in carga else None,
    )


def verificar_token_invitado(token: str) -> Invitado:
    """El invitado del token, o `ErrorCarta` 401. Nunca deja pasar una excepción de `jwt`."""
    if not token or len(token) > LARGO_MAXIMO_TOKEN:
        raise _invalido()
    try:
        carga = _decodificar_invitado(token)
    except jwt.ExpiredSignatureError as error:
        raise ErrorCarta(
            "TOKEN_EXPIRADO", "Tu acceso a la mesa venció; vuelve a escanear el QR.", 401
        ) from error
    except jwt.PyJWTError as error:
        raise _invalido() from error
    try:
        return _invitado_de(carga)
    except (ValueError, TypeError, OverflowError, OSError) as error:
        raise _invalido() from error


def pase_caducado(request: Request, *, ahora: datetime | None = None) -> Invitado | None:
    """El dueño de un pase **caducado** por falta de uso (AC-30.5): firma, audiencia y emisor
    buenos, `exp` ya pasado y no hace más de `CONSERVAR_PASE_CADUCADO`. `None` si no hay
    cookie, si el pase sigue vigente o si no vale. Sólo lo usa `entrar`, para dejar flotante la
    cuenta anterior; no autoriza nada."""
    token = token_de_peticion(request)
    if token is None or len(token) > LARGO_MAXIMO_TOKEN:
        return None
    try:
        carga = _decodificar_invitado(token, vencido=True)
        invitado = _invitado_de(carga)
        exp = carga["exp"]
        if not isinstance(exp, int) or isinstance(exp, bool):
            return None
        vence = datetime.fromtimestamp(exp, UTC)
    except (jwt.PyJWTError, ValueError, TypeError, OverflowError, OSError):
        return None
    momento = ahora or _ahora()
    if vence > momento or vence < momento - CONSERVAR_PASE_CADUCADO:
        return None
    return invitado


def poner_cookie_invitado(response: Response, token: str) -> None:
    """`Set-Cookie` del invitado. `Secure` siempre: los navegadores lo aceptan en
    `localhost`, y en staging y producción la app sólo va por HTTPS. Vive más que el pase
    (`CONSERVAR_PASE_CADUCADO`) para que `entrar` lea el caducado."""
    response.set_cookie(
        COOKIE_INVITADO,
        token,
        max_age=int((vigencia_invitado() + CONSERVAR_PASE_CADUCADO).total_seconds()),
        path=RUTA_COOKIE_INVITADO,
        secure=True,
        httponly=True,
        samesite="lax",
    )


def token_de_peticion(request: Request) -> str | None:
    return request.cookies.get(COOKIE_INVITADO) or None


_RENOVAR = "carta_renovar_invitado"


async def invitado_actual(request: Request) -> Invitado:
    """Dependencia de FastAPI para las rutas del comensal que exigen la cookie. Si el pase
    tiene más de `RENOVAR_PASE_TRAS`, lo anota para que `renovar_pase` lo renueve al responder."""
    token = token_de_peticion(request)
    if token is None:
        raise ErrorCarta("SIN_CREDENCIAL", "Escanea el QR de tu mesa para entrar.", 401)
    invitado = verificar_token_invitado(token)
    observabilidad.etiquetar_restaurante(invitado.restaurante_id)
    if invitado.usado_en is None or _ahora() - invitado.usado_en >= RENOVAR_PASE_TRAS:
        request.scope.setdefault("state", {})[_RENOVAR] = invitado
    return invitado


def olvidar_anterior(request: Request, invitado: Invitado) -> None:
    """Esta respuesta, si sale bien, lleva el pase sin `ant` aunque sea reciente: la lectura de la
    mesa ya olvidó el cambio (`entrada.olvidar_el_cambio`) y no hay nada más que recordar."""
    request.scope.setdefault("state", {})[_RENOVAR] = replace(invitado, anterior=None)


# Respuestas de una ruta que leyó y confirmó la identidad: la mesa, la orden, la cuenta, la
# llamada y la línea abierta. Un 202 (`POST /p/eventos`, que no la confirma) o un 204 (`salir`,
# que la suelta) no renuevan (ronda de la maestra, B2).
_RENUEVAN = frozenset({200, 201, 304})


def no_renovar(request: Request) -> None:
    """Esta respuesta no renueva el pase aunque salga bien: la línea que sólo manda `fin` a
    quien ya no está en la mesa."""
    request.scope.get("state", {}).pop(_RENOVAR, None)


def renovar_pase(request: Request, response: Response) -> None:
    """Usar el pase lo renueva (AC-30.1): una respuesta 200, 201 o 304 a una petición con un pase
    de más de `RENOVAR_PASE_TRAS` lleva uno nuevo con la hora de ahora. No renuevan un error
    (401, el 403 del retirado, 410 de la mesa cerrada), un 202 de `POST /p/eventos`, el 204 de
    `salir` ni la línea que sólo manda `fin` (`no_renovar`). Un flotante sigue leyendo la mesa
    (pregunta abierta de T-3.8): su lectura renueva."""
    invitado = request.scope.get("state", {}).get(_RENOVAR)
    if not isinstance(invitado, Invitado) or response.status_code not in _RENUEVAN:
        return
    poner_cookie_invitado(response, emitir_token_invitado(invitado))


def invitado_opcional(request: Request) -> Invitado | None:
    """El invitado si trae una cookie válida; `None` si no trae o no vale (para `entrar`,
    donde una cookie vieja o ajena no es un error: se entra como nuevo)."""
    token = token_de_peticion(request)
    if token is None:
        return None
    try:
        return verificar_token_invitado(token)
    except ErrorCarta:
        return None


# La sesión que la pantalla tenía a la vista al tocar (T-4.146, AC-34.7). Como `X-Carta-Version`, es
# opcional y no está en el contrato: sin ella la respuesta es la de siempre.
CABECERA_SESION = "X-Carta-Sesion"


def es_la_mesa_que_se_ve(request: Request, invitado: Invitado) -> bool:
    """La cookie es una por teléfono: una pestaña que sigue enseñando la mesa de antes escribiría en la
    de ahora. Se compara **sólo con el pase**, sin mirar si esa sesión existe: ajena, cerrada, inventada
    o sin forma no se distinguen, tampoco por el tiempo. Repetida no dice cuál se veía: no es ésta."""
    vistas = request.headers.getlist(CABECERA_SESION)
    if not vistas:
        return True
    suya = str(invitado.sesion_id).encode()
    return len(vistas) == 1 and hmac.compare_digest(vistas[0].encode(), suya)


async def invitado_de_la_mesa(
    request: Request, invitado: Invitado = Depends(invitado_actual)
) -> Invitado:
    """`invitado_actual` para toda ruta que escribe: además, la mesa que se ve tiene que ser la del pase.

    Corre antes de abrir la base y de buscar la `Idempotency-Key`: la repetición de algo que se tocó en
    la mesa de antes no contesta por la de ahora. Siempre la misma respuesta, sin `detalles`; lo que
    traía la cabecera no se registra."""
    if not es_la_mesa_que_se_ve(request, invitado):
        raise ErrorCarta(
            "SESION_NO_VIGENTE", "Esta mesa ya cambió; vuelve a abrirla para ver la actual.", 409
        )
    return invitado


# ---------------------------------------------------------------------------
# Personal (T-3.4, ADR-013, AC-26.3)
# ---------------------------------------------------------------------------

COOKIE_PERSONAL = "carta_personal"
RUTA_COOKIE_PERSONAL = "/api/v1/op"
AUDIENCIA_PERSONAL = "carta:personal"
VIGENCIA_PERSONAL = timedelta(hours=12)


@dataclass(frozen=True)
class CredencialPersonal:
    """Lo que afirma la cookie `carta_personal`, ya verificado (firma, audiencia y vigencia).

    `emitida_en` es la hora **de la base** (`clock_timestamp()`) al entrar, con microsegundos:
    la cookie vale sólo si no es anterior al sello `sesiones_desde` de la persona (nota de
    T-1.6). Ni el rol ni el nombre viajan en el token: se leen de la fila en cada petición.

    `aparato_id` es **la autorización** del aparato con la que se emitió (enmienda del ADR-019,
    AC-41.13, T-4.15): cada aprobación crea una fila nueva de `aparato_personal`, así que su id
    cambia con cada autorización y una baja, un vencimiento o una autorización en otro
    restaurante dejan sin valor, para siempre, toda cookie emitida con la anterior. Un token
    sin `apa` (emitido antes de T-4.15) no vale: la persona mete su PIN una vez más."""

    personal_id: UUID
    restaurante_id: UUID
    emitida_en: datetime
    aparato_id: UUID


def _microsegundos(momento: datetime) -> int:
    delta = momento - datetime(1970, 1, 1, tzinfo=UTC)
    return (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds


def emitir_token_personal(credencial: CredencialPersonal) -> str:
    """JWT HS256 de 12 h. `emi` guarda `emitida_en` en microsegundos enteros (`iat` sólo
    tiene segundos y una cookie emitida justo después de un cambio de PIN se rechazaría)."""
    emitida = credencial.emitida_en
    carga: dict[str, Any] = {
        "iss": EMISOR,
        "aud": AUDIENCIA_PERSONAL,
        "sub": str(credencial.personal_id),
        "rid": str(credencial.restaurante_id),
        "apa": str(credencial.aparato_id),
        "emi": _microsegundos(emitida),
        # `iat` con el reloj de esta réplica, no con el de la base: PyJWT rechaza un `iat`
        # futuro y la base puede ir adelantada (revisión de T-3.4, B4). El sello va en `emi`.
        "iat": int(min(emitida, _ahora()).timestamp()),
        "exp": int((emitida + VIGENCIA_PERSONAL).timestamp()),
    }
    return jwt.encode(carga, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO)


def _personal_invalido() -> ErrorCarta:
    return ErrorCarta("TOKEN_INVALIDO", "Tu acceso no es válido; vuelve a entrar con tu PIN.", 401)


def verificar_token_personal(token: str) -> CredencialPersonal:
    """La credencial del token, o `ErrorCarta` 401. Un token de invitado (otra audiencia) no
    pasa, ni al revés."""
    if not token or len(token) > LARGO_MAXIMO_TOKEN:
        raise _personal_invalido()
    try:
        carga = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.JWT_ALGORITMO],
            audience=AUDIENCIA_PERSONAL,
            issuer=EMISOR,
            options={"require": ["exp", "iat", "iss", "aud", "sub", "rid", "apa", "emi"]},
        )
    except jwt.ExpiredSignatureError as error:
        raise ErrorCarta(
            "TOKEN_EXPIRADO", "Tu turno venció; vuelve a entrar con tu PIN.", 401
        ) from error
    except jwt.PyJWTError as error:
        raise _personal_invalido() from error
    try:
        emi = carga["emi"]
        if not isinstance(emi, int) or isinstance(emi, bool):
            raise TypeError("emi")
        return CredencialPersonal(
            personal_id=UUID(str(carga["sub"])),
            restaurante_id=UUID(str(carga["rid"])),
            emitida_en=datetime(1970, 1, 1, tzinfo=UTC) + timedelta(microseconds=emi),
            aparato_id=UUID(str(carga["apa"])),
        )
    except (ValueError, TypeError, OverflowError) as error:
        raise _personal_invalido() from error


def token_personal_de_peticion(request: Request) -> str | None:
    return request.cookies.get(COOKIE_PERSONAL) or None


def credencial_personal_opcional(request: Request) -> CredencialPersonal | None:
    """La credencial si la cookie es válida (sólo firma, sin la base); `None` si no. Para el
    cubo del límite de tasa de `/op`."""
    token = token_personal_de_peticion(request)
    if token is None:
        return None
    try:
        return verificar_token_personal(token)
    except ErrorCarta:
        return None


def poner_cookie_personal(response: Response, token: str) -> None:
    """`Set-Cookie` del personal: `HttpOnly; Secure; SameSite=Lax; Path=/api/v1/op`, 12 h."""
    response.set_cookie(
        COOKIE_PERSONAL,
        token,
        max_age=int(VIGENCIA_PERSONAL.total_seconds()),
        path=RUTA_COOKIE_PERSONAL,
        secure=True,
        httponly=True,
        samesite="lax",
    )


def borrar_cookie_personal(response: Response) -> None:
    response.delete_cookie(
        COOKIE_PERSONAL, path=RUTA_COOKIE_PERSONAL, secure=True, httponly=True, samesite="lax"
    )


# ---------------------------------------------------------------------------
# Aparato del personal (T-3.27, ADR-019, Spec 003)
# ---------------------------------------------------------------------------
#
# **Dos credenciales en `/op`** (ADR-019 punto 1): la del aparato dice que ese navegador está
# autorizado para un restaurante; la de la persona (`carta_personal`) dice quién actúa. La del
# aparato es **opaca** y revocable en la base: `<id del aparato>.<secreto>` con 256 bits de
# azar. La base guarda sólo el SHA-256 del secreto (`aparato_personal.secreto_hash`): con 256
# bits un hash sin llave basta y sobrevive a un cambio de `SECRET_KEY`. Se compara con
# `hmac.compare_digest`.
#
# Mientras espera su aprobación, el aparato guarda **otra** cookie, `carta_aparato_codigo`
# (`<id del código>.<secreto>`): pedir un código en otro restaurante no le pisa la autorización
# que ya tiene hasta que el dueño lo apruebe (AC-41.9, AC-41.12). Al aprobarse, el mismo secreto
# pasa a `carta_aparato` (el aparato nunca recibe un secreto que no generó el servidor: sin
# fijación de sesión).
#
# El **código** que se teclea (8 símbolos de 32, 40 bits) se guarda con HMAC-SHA256 y
# `SECRET_KEY` (más el restaurante): 40 bits a secas se recorren en minutos si la base se filtra.
#
# Las dos cookies: `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/op` (ADR-019 punto 1).
#
# «Usar este teléfono» (T-4.64) trae otro secreto de la misma forma, el del enlace que pidió el dueño: vale
# una vez y dos minutos, no va en ninguna cookie y nunca pasa a ser el del aparato, que nace con uno nuevo.

COOKIE_APARATO = "carta_aparato"
COOKIE_CODIGO_APARATO = "carta_aparato_codigo"
# 400 días: el tope de `Max-Age` de los navegadores (RFC 6265bis). La autorización vence antes
# en la base (3 días sin usarse); la cookie sólo tiene que durar más que eso.
VIDA_COOKIE_APARATO = timedelta(days=400)
VIDA_COOKIE_CODIGO = timedelta(minutes=20)
ALFABETO_CODIGO = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"  # sin 0/O ni 1/I: se dicta en voz alta
LARGO_CODIGO = 8
_SECRETO = re.compile(r"[A-Za-z0-9_-]{43}")
_CODIGO = re.compile(f"[{ALFABETO_CODIGO}]{{{LARGO_CODIGO}}}")


@dataclass(frozen=True)
class CredencialAparato:
    """Lo que trae una cookie de aparato o de código: el id de la fila y el secreto. Sólo forma;
    si vale lo decide la base (`app.services.aparatos`)."""

    id: UUID
    secreto: str = field(repr=False)

    @property
    def valor(self) -> str:
        return f"{self.id}.{self.secreto}"


def nuevo_secreto() -> str:
    """256 bits de azar en base64url (43 caracteres)."""
    return secrets.token_urlsafe(32)


def es_secreto(texto: str) -> bool:
    """¿Tiene la forma de `nuevo_secreto`? Lo que no la tiene no se busca en la base."""
    return _SECRETO.fullmatch(texto) is not None


def hash_secreto(secreto: str) -> str:
    return hashlib.sha256(secreto.encode()).hexdigest()


def secreto_coincide(secreto: str, guardado: str) -> bool:
    """En tiempo constante (ADR-019): no delata cuántos caracteres del hash coinciden."""
    return hmac.compare_digest(hash_secreto(secreto), guardado)


def nuevo_codigo() -> str:
    return "".join(secrets.choice(ALFABETO_CODIGO) for _ in range(LARGO_CODIGO))


def normalizar_codigo(texto: str) -> str | None:
    """El código como lo guarda la base, o `None` si no tiene su forma: mayúsculas, sin
    espacios ni guiones (el aparato lo muestra como `ABCD-EFGH`)."""
    limpio = re.sub(r"[\s-]", "", texto).upper()
    return limpio if _CODIGO.fullmatch(limpio) else None


def mostrar_codigo(codigo: str) -> str:
    return f"{codigo[:4]}-{codigo[4:]}"


def hash_codigo(restaurante_id: UUID, codigo: str) -> str:
    """HMAC-SHA256 con `SECRET_KEY` del restaurante y el código normalizado."""
    return hmac.new(
        settings.SECRET_KEY.encode(),
        f"carta:aparato:{restaurante_id}:{codigo}".encode(),
        hashlib.sha256,
    ).hexdigest()


def leer_credencial_aparato(valor: str | None) -> CredencialAparato | None:
    """`None` si no hay cookie o no tiene la forma `<uuid>.<secreto>` (sin consultar)."""
    if not valor or len(valor) > 100 or "." not in valor:
        return None
    ident, _, secreto = valor.partition(".")
    if _SECRETO.fullmatch(secreto) is None:
        return None
    try:
        return CredencialAparato(UUID(ident), secreto)
    except ValueError:
        return None


def credencial_aparato_de_peticion(request: Request) -> CredencialAparato | None:
    return leer_credencial_aparato(request.cookies.get(COOKIE_APARATO))


def credencial_codigo_de_peticion(request: Request) -> CredencialAparato | None:
    return leer_credencial_aparato(request.cookies.get(COOKIE_CODIGO_APARATO))


def _poner_estricta(response: Response, nombre: str, valor: str, vida: timedelta) -> None:
    response.set_cookie(
        nombre,
        valor,
        max_age=int(vida.total_seconds()),
        path=RUTA_COOKIE_PERSONAL,
        secure=True,
        httponly=True,
        samesite="strict",
    )


def poner_cookie_aparato(response: Response, credencial: CredencialAparato) -> None:
    _poner_estricta(response, COOKIE_APARATO, credencial.valor, VIDA_COOKIE_APARATO)


def poner_cookie_codigo_aparato(response: Response, credencial: CredencialAparato) -> None:
    _poner_estricta(response, COOKIE_CODIGO_APARATO, credencial.valor, VIDA_COOKIE_CODIGO)


def borrar_cookie_codigo_aparato(response: Response) -> None:
    response.delete_cookie(
        COOKIE_CODIGO_APARATO,
        path=RUTA_COOKIE_PERSONAL,
        secure=True,
        httponly=True,
        samesite="strict",
    )


# ---------------------------------------------------------------------------
# Pase de la línea del panel del dueño (T-3.7, ADR-018 punto 9, opción (b))
# ---------------------------------------------------------------------------
#
# `EventSource` no manda `Authorization`: el panel canjea su token de operador
# (`POST /admin/restaurantes/{rid}/linea`) por esta cookie, que **sólo** viaja a
# `GET /api/v1/admin/eventos/{rid}` (`Path`, uno por restaurante: con un solo `Path` el navegador
# guarda un solo pase y dos pestañas de dos restaurantes se pisaban; enmienda del ADR-018 §9) y
# sólo desde el propio sitio (`SameSite=Strict`). Lleva el
# usuario y el restaurante (regla dura 5) con una audiencia propia: ninguna otra ruta la lee y un
# token de otra audiencia firmado con la misma llave no pasa por ella. Las acciones del dueño
# siguen con `Authorization`: el pase no abre ninguna escritura (no añade superficie de CSRF).

COOKIE_LINEA_PANEL = "carta_linea_panel"
RUTA_COOKIE_LINEA_PANEL = "/api/v1/admin/eventos"
AUDIENCIA_LINEA_PANEL = "carta:linea-panel"
# [supuesto] 30 min: el ADR proponía 1 h sin medirla. Más corto acota lo que vale un pase
# filtrado; la línea revalida además al operador en cada aviso y latido. El panel lo renueva
# **con el token** cada `RENOVAR_PASE_LINEA_TRAS` mientras tenga la línea abierta (temporizador de
# `FuenteConPase`, `frontend/src/admin/pedidos/servicio.ts`, con el mismo valor): el navegador
# reconecta solo tras cada cierre programado sin pasar por el panel, así que la renovación no
# puede depender de abrir una línea nueva. Se mide con el uso del piloto (04 §11).
VIDA_PASE_LINEA = timedelta(minutes=30)
RENOVAR_PASE_LINEA_TRAS = timedelta(minutes=15)


@dataclass(frozen=True)
class PaseLinea:
    usuario_id: UUID
    restaurante_id: UUID


def emitir_pase_linea(pase: PaseLinea, *, ahora: datetime | None = None) -> str:
    momento = ahora or _ahora()
    carga: dict[str, Any] = {
        "iss": EMISOR,
        "aud": AUDIENCIA_LINEA_PANEL,
        "sub": str(pase.usuario_id),
        "rid": str(pase.restaurante_id),
        "iat": int(momento.timestamp()),
        "exp": int((momento + VIDA_PASE_LINEA).timestamp()),
    }
    return jwt.encode(carga, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO)


def _pase_invalido() -> ErrorCarta:
    return ErrorCarta("TOKEN_INVALIDO", "Tu pase de la línea no es válido; vuelve a pedirlo.", 401)


def sin_pase_de_linea() -> ErrorCarta:
    """El 401 de una línea del panel sin pase (o con el pase de otro restaurante)."""
    return ErrorCarta("SIN_CREDENCIAL", "Necesitas identificarte para hacer esto.", 401)


# Cuántas cookies con el mismo nombre se prueban: cada una cuesta comprobar una firma. Las falsas
# no alcanzan a dejar fuera a la buena. Otra página del dominio puede poner una por cada ruta que
# cubra la de la línea, y el navegador manda primero las de ruta más larga (RFC 6265 §5.4), que es
# la de la buena: delante sólo caben las que repitan justo esa ruta.
MAXIMO_DE_COOKIES_IGUALES = 32


def _cookies_con_nombre(request: Request, nombre: str) -> list[str]:
    """Los valores que llegaron con ese nombre, en orden y hasta `MAXIMO_DE_COOKIES_IGUALES`;
    `request.cookies` se queda sólo con el último."""
    pares = (
        par.partition("=")
        for cabecera in request.headers.getlist("cookie")
        for par in cabecera.split(";")
    )
    valores = (
        valor.strip() for clave, _, valor in pares if clave.strip() == nombre and valor.strip()
    )
    return list(islice(valores, MAXIMO_DE_COOKIES_IGUALES))


def pase_linea_de_peticion(request: Request, restaurante_id: UUID) -> PaseLinea:
    """El pase de línea **de ese restaurante** o `ErrorCarta` 401 (sin pase, vencido, manipulado, de
    otra audiencia o de otro restaurante), sin consultar la base: la ruta comprueba después al
    operador.

    Prueba las cookies con ese nombre, no sólo la última (ADR-023 §3): una página de la carta puede
    poner una falsa para todo el dominio, y el navegador manda las dos. Una falsa no gana, porque
    hay que firmarla, ni tapa a la buena."""
    rechazo: ErrorCarta | None = None
    for token in _cookies_con_nombre(request, COOKIE_LINEA_PANEL):
        try:
            pase = _leer_pase_linea(token)
        except ErrorCarta as error:
            rechazo = rechazo or error
            continue
        if pase.restaurante_id == restaurante_id:
            return pase
    raise rechazo or sin_pase_de_linea()


def _leer_pase_linea(token: str) -> PaseLinea:
    if len(token) > LARGO_MAXIMO_TOKEN:
        raise _pase_invalido()
    try:
        carga = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.JWT_ALGORITMO],
            audience=AUDIENCIA_LINEA_PANEL,
            issuer=EMISOR,
            options={"require": ["exp", "iat", "iss", "aud", "sub", "rid"]},
        )
    except jwt.ExpiredSignatureError as error:
        raise ErrorCarta(
            "TOKEN_EXPIRADO", "Tu pase de la línea venció; vuelve a pedirlo.", 401
        ) from error
    except jwt.PyJWTError as error:
        raise _pase_invalido() from error
    try:
        return PaseLinea(usuario_id=UUID(str(carga["sub"])), restaurante_id=UUID(str(carga["rid"])))
    except (ValueError, TypeError) as error:
        raise _pase_invalido() from error


def ruta_cookie_linea_panel(restaurante_id: UUID) -> str:
    return f"{RUTA_COOKIE_LINEA_PANEL}/{restaurante_id}"


def poner_cookie_linea_panel(response: Response, token: str, restaurante_id: UUID) -> None:
    """`HttpOnly; Secure; SameSite=Strict; Path=/api/v1/admin/eventos/<rid>`, `VIDA_PASE_LINEA`."""
    response.set_cookie(
        COOKIE_LINEA_PANEL,
        token,
        max_age=int(VIDA_PASE_LINEA.total_seconds()),
        path=ruta_cookie_linea_panel(restaurante_id),
        secure=True,
        httponly=True,
        samesite="strict",
    )
