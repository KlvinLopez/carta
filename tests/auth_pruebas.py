"""Autenticación del operador en pruebas de rutas (T-1.2).

`conftest.cliente` sustituye `app.core.firebase.obtener_verificador` por
`VerificadorDePrueba` (*dependency override*, como pide el brief): el token
`prueba:<firebase_uid>[:<proveedor>]` identifica a ese usuario sin llamar a Google. Lo demás
es 401, como con el verificador real. El verificador real se prueba aparte, con llaves
propias y `httpx.MockTransport` (`tests/unit/test_firebase.py`).

Quien usa `cabecera_de(uid)` **acaba de entrar**. Para quien entró hace rato, o con el correo de su
cuenta (T-4.47), `cabecera_de(uid, hace=timedelta(...), correo="…")`: van en el mismo token.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import get_args

from app.core.firebase import IdentidadFirebase, Proveedor, VerificadorFirebase, sin_credencial

PREFIJO = "prueba:"


def token_de(
    uid: str,
    proveedor: Proveedor = "google",
    *,
    hace: timedelta = timedelta(0),
    correo: str | None = None,
) -> str:
    token = f"{PREFIJO}{uid}:{proveedor}"
    if hace or correo:
        token += ":" + json.dumps({"hace": hace.total_seconds(), "correo": correo})
    return token


def cabecera_de(
    uid: str,
    proveedor: Proveedor = "google",
    *,
    hace: timedelta = timedelta(0),
    correo: str | None = None,
) -> dict[str, str]:
    return {"Authorization": f"Bearer {token_de(uid, proveedor, hace=hace, correo=correo)}"}


class VerificadorDePrueba(VerificadorFirebase):
    def __init__(self) -> None:
        super().__init__(proyecto="carta-pruebas")

    async def verificar(self, token: str) -> IdentidadFirebase:
        if not token.startswith(PREFIJO):
            raise sin_credencial("token de prueba inválido")
        uid, _, resto = token.removeprefix(PREFIJO).partition(":")
        proveedor, _, extra = resto.partition(":")
        if not uid or proveedor not in get_args(Proveedor):
            raise sin_credencial("token de prueba inválido")
        mas = json.loads(extra) if extra else {"hace": 0, "correo": None}
        return IdentidadFirebase(
            uid=uid,
            proveedor=proveedor,  # type: ignore[arg-type]
            entro_en=datetime.now(UTC) - timedelta(seconds=mas["hace"]),
            correo=mas["correo"],
        )


VERIFICADOR_DE_PRUEBA = VerificadorDePrueba()
