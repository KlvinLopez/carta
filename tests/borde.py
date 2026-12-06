"""Peticiones «por Cloudflare» en las pruebas (T-2.8).

En pruebas `SECRETO_DEL_BORDE` va vacío y la IP es el par de la conexión (siempre la misma con
el cliente ASGI). Una prueba que necesita IP distintas activa el secreto con la fixture
con `activar(monkeypatch)` y manda `via_borde(ip)`: lo mismo que añade la regla de Cloudflare.
"""

from __future__ import annotations

import pytest
from pydantic import SecretStr

from app.core.config import settings

SECRETO = "secreto-de-pruebas-del-borde-0123456789"


def via_borde(ip: str) -> dict[str, str]:
    return {"X-Carta-Borde": SECRETO, "CF-Connecting-IP": ip}


def activar(monkeypatch: pytest.MonkeyPatch) -> None:
    """Como en staging y producción: sólo lo que trae la cabecera del borde tiene IP."""
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", SecretStr(SECRETO))
