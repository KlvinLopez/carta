"""T-3.25 (microrronda de la maestra): la cookie de la espera (`carta_espera`) y el pase del
comensal se separan **por la audiencia**: con las mismas reclamaciones y la llave buena, un token
de la otra audiencia no vale."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import jwt
import pytest
from fastapi import Request

from app.core.config import settings
from app.core.errores import ErrorCarta
from app.core.seguridad import (
    AUDIENCIA_ESPERA,
    AUDIENCIA_INVITADO,
    COOKIE_ESPERA,
    Invitado,
    emitir_token_invitado,
    pase_de_espera,
    verificar_token_invitado,
)


def _firmar(carga: dict[str, Any]) -> str:
    return jwt.encode(carga, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO)


def _carga_de_espera(audiencia: str) -> dict[str, Any]:
    ahora = datetime.now(UTC)
    return {
        "iss": "carta",
        "aud": audiencia,
        "sub": str(uuid4()),
        "mid": str(uuid4()),
        "iat": int(ahora.timestamp()),
        "exp": int((ahora + timedelta(minutes=20)).timestamp()),
    }


def _peticion(token: str) -> Request:
    return Request({"type": "http", "headers": [(b"cookie", f"{COOKIE_ESPERA}={token}".encode())]})


# AC-29.15 ELIMINADO (Spec 004): la cookie `carta_espera` sigue hasta T-4.26.
def test_una_espera_con_audiencia_de_invitado_no_es_una_espera() -> None:
    assert pase_de_espera(_peticion(_firmar(_carga_de_espera(AUDIENCIA_ESPERA)))) is not None
    assert pase_de_espera(_peticion(_firmar(_carga_de_espera(AUDIENCIA_INVITADO)))) is None


def test_un_pase_con_audiencia_de_espera_no_es_un_pase() -> None:
    bueno = emitir_token_invitado(Invitado(uuid4(), uuid4(), uuid4()))
    carga = jwt.decode(bueno, options={"verify_signature": False})
    assert verificar_token_invitado(_firmar(carga)) is not None
    with pytest.raises(ErrorCarta) as error:
        verificar_token_invitado(_firmar({**carga, "aud": AUDIENCIA_ESPERA}))
    assert error.value.http == 401
