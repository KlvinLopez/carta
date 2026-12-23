"""Las cabeceras de cada dirección, escritas a mano (02 §12, ADR-023 §5).

Son literales y no salen de `app/core/cabeceras.py`: una prueba que compara el módulo consigo mismo
aprobaría cualquier cambio. Los orígenes de Firebase son los de staging (04 §11, fila T-1.2).
"""

from __future__ import annotations

from typing import Any

import pytest

from app.core.config import settings

FIREBASE_STAGING = {
    "FIREBASE_CSP_CONNECT_SRC": (
        "https://identitytoolkit.googleapis.com https://securetoken.googleapis.com"
    ),
    "FIREBASE_CSP_SCRIPT_SRC": "https://apis.google.com",
    "FIREBASE_CSP_FRAME_SRC": "https://carta-staging.firebaseapp.com",
}

# La carta es siempre ésta, tenga o no Firebase el entorno.
CSP_CARTA = (
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; "
    "img-src 'self'; manifest-src 'self'; connect-src 'self'; "
    "frame-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; "
    "form-action 'self'"
)
CSP_PANEL = (
    "default-src 'self'; script-src 'self' https://apis.google.com; style-src 'self'; "
    "font-src 'self'; img-src 'self'; manifest-src 'self'; "
    "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com; "
    "frame-src https://carta-staging.firebaseapp.com; object-src 'none'; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
)
SIN_CAMARA = "camera=(), microphone=(), geolocation=()"
CON_CAMARA = "camera=(self), microphone=(), geolocation=()"
HSTS = "max-age=31536000; includeSubDomains"

COMUNES = {
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": SIN_CAMARA,
}
CABECERAS_CARTA: dict[str, str | None] = {
    **COMUNES,
    "content-security-policy": CSP_CARTA,
    "cross-origin-opener-policy": None,
}
CABECERAS_PANEL: dict[str, str | None] = {
    **COMUNES,
    "content-security-policy": CSP_PANEL,
    "cross-origin-opener-policy": "same-origin-allow-popups",
}


def poner_firebase(monkeypatch: pytest.MonkeyPatch) -> None:
    """Con Firebase puesto las dos políticas son distintas; sin él una prueba no vería el cambio."""
    for variable, valor in FIREBASE_STAGING.items():
        monkeypatch.setattr(settings, variable, valor)


def comprobar(respuesta: Any, esperadas: dict[str, str | None], *, camara: bool = False) -> None:
    """Cada cabecera, una sola vez y con su valor exacto; `None` es que no debe estar."""
    for nombre, valor in esperadas.items():
        if nombre == "permissions-policy" and camara:
            valor = CON_CAMARA
        assert respuesta.headers.get_list(nombre) == ([] if valor is None else [valor]), (
            nombre,
            dict(respuesta.headers),
        )


def comprobar_carta(respuesta: Any) -> None:
    comprobar(respuesta, CABECERAS_CARTA)


def comprobar_panel(respuesta: Any, *, camara: bool = False) -> None:
    comprobar(respuesta, CABECERAS_PANEL, camara=camara)
