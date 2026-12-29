"""Ayudantes de las pruebas del aparato del personal (T-3.27, ADR-019).

Desde T-3.27 toda ruta de `/op` (salvo el código del aparato) exige la cookie `carta_aparato`
de un aparato autorizado para el restaurante. Para no tocar cada prueba del personal:

- `cabecera_de` (`tests/personal_pruebas.py`) ya trae la del aparato del restaurante.
- El `cliente` de `tests/conftest.py` añade, a toda petición a `/op` que no la traiga, la de un
  aparato autorizado del restaurante de la petición (el de la cookie de la persona, el `slug` de
  la ruta o el del cuerpo de `entrar`). Una prueba que quiere un aparato **sin** autorizar manda
  la cabecera `SIN_APARATO` (el cliente la quita) o su propia cookie `carta_aparato`.

El secreto se genera en cada prueba (`seguridad.nuevo_secreto`): ninguna cadena con forma de
llave en el repositorio (job «Escaneo de secretos», T-4.10).
"""

from __future__ import annotations

import json
import re
from typing import Any
from uuid import UUID

import httpx
import jwt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import (
    COOKIE_APARATO,
    COOKIE_PERSONAL,
    CredencialAparato,
    hash_secreto,
    nuevo_secreto,
)
from app.db.models import AparatoPersonal, Restaurante

SIN_APARATO = "x-pruebas-sin-aparato"
_SLUG = re.compile(r"[a-z0-9-]{1,100}")
OP = "/api/v1/op/"
CODIGO = "/api/v1/op/aparatos/"


async def autorizar(
    sesion: AsyncSession, restaurante_id: UUID, nombre: str = "Tablet de pruebas"
) -> tuple[AparatoPersonal, str]:
    """Un aparato autorizado (sin pasar por el código) y el valor de su cookie."""
    secreto = nuevo_secreto()
    aparato = AparatoPersonal(
        restaurante_id=restaurante_id, nombre=nombre, secreto_hash=hash_secreto(secreto)
    )
    sesion.add(aparato)
    await sesion.commit()
    return aparato, CredencialAparato(aparato.id, secreto).valor


def galleta(valor: str) -> str:
    return f"{COOKIE_APARATO}={valor}"


def con_cookie_aparato(valor: str) -> dict[str, str]:
    return {"Cookie": galleta(valor)}


async def cabecera_aparato(sesion: AsyncSession, restaurante_id: UUID) -> dict[str, str]:
    """Sólo la cookie del aparato del restaurante (para una petición sin la de la persona)."""
    return con_cookie_aparato(await aparatos_de_prueba.de(sesion, restaurante_id))


class AparatosDePrueba:
    """Un aparato autorizado por restaurante, creado la primera vez que se necesita."""

    def __init__(self) -> None:
        self.valores: dict[UUID, str] = {}

    async def de(self, sesion: AsyncSession, restaurante_id: UUID) -> str:
        if restaurante_id not in self.valores:
            _, self.valores[restaurante_id] = await autorizar(sesion, restaurante_id)
        return self.valores[restaurante_id]


aparatos_de_prueba = AparatosDePrueba()


def _cookies(cabecera: str) -> dict[str, str]:
    partes = (p.strip().partition("=") for p in cabecera.split(";") if "=" in p)
    return {nombre: valor for nombre, _, valor in partes}


def _restaurante_del_token(token: str) -> UUID | None:
    try:
        carga: dict[str, Any] = jwt.decode(token, options={"verify_signature": False})
        return UUID(str(carga["rid"]))
    except (jwt.PyJWTError, KeyError, ValueError):
        return None


def _slug(request: httpx.Request) -> str | None:
    ruta = request.url.path
    if ruta.startswith(OP + "personal/"):
        return ruta.removeprefix(OP + "personal/").partition("/")[0] or None
    if ruta == OP + "entrar":
        try:
            cuerpo = json.loads(request.content or b"{}")
        except ValueError:
            return None
        slug = cuerpo.get("slug") if isinstance(cuerpo, dict) else None
        return slug if isinstance(slug, str) else None
    return None


async def poner_aparato(request: httpx.Request, sesion: AsyncSession) -> None:
    """El gancho del `cliente`: la cookie del aparato del restaurante de la petición."""
    if not request.url.path.startswith(OP) or request.url.path.startswith(CODIGO):
        return
    if SIN_APARATO in request.headers:
        del request.headers[SIN_APARATO]
        return
    cabecera = request.headers.get("cookie", "")
    cookies = _cookies(cabecera)
    if COOKIE_APARATO in cookies:
        return
    rid = _restaurante_del_token(cookies[COOKIE_PERSONAL]) if COOKIE_PERSONAL in cookies else None
    if rid is not None:  # un token de un restaurante que no existe no lleva aparato
        rid = await sesion.scalar(select(Restaurante.id).where(Restaurante.id == rid))
    if rid is None and (slug := _slug(request)) is not None and _SLUG.fullmatch(slug):
        rid = await sesion.scalar(select(Restaurante.id).where(Restaurante.slug == slug))
    if rid is None:  # sin forma de saber el restaurante: la prueba pasa su aparato
        return
    valor = await aparatos_de_prueba.de(sesion, rid)
    request.headers["cookie"] = f"{cabecera}; {galleta(valor)}" if cabecera else galleta(valor)
