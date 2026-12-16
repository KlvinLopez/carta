"""T-4.1 (revisión A6): `origen_permitido` compara el origen entero (`fullmatch`), no un
prefijo: `http://localhost.evil.com` no es `http://localhost`."""

from __future__ import annotations

import pytest

from app.api import origen
from app.core.config import settings

DOMINIO = "carta.cooking"


@pytest.fixture
def en(monkeypatch: pytest.MonkeyPatch):  # type: ignore[no-untyped-def]
    def poner(entorno: str) -> None:
        monkeypatch.setattr(settings, "ENTORNO", entorno)
        monkeypatch.setattr(settings, "DOMINIO", DOMINIO)

    return poner


@pytest.mark.parametrize(
    ("valor", "permitido"),
    [
        (f"https://{DOMINIO}", True),
        (f"http://{DOMINIO}", False),
        ("http://localhost:5173", False),
        ("http://127.0.0.1:8000", False),
        (f"https://{DOMINIO}.evil.com", False),
        (f"https://evil.{DOMINIO}", False),
        ("null", False),
    ],
)
def test_en_produccion(en, valor: str, permitido: bool) -> None:  # type: ignore[no-untyped-def]
    en("produccion")
    assert origen.origen_permitido(valor) is permitido


@pytest.mark.parametrize(
    ("valor", "permitido"),
    [
        ("http://localhost:5173", True),
        ("http://localhost", True),
        ("http://127.0.0.1:8000", True),
        (f"http://{DOMINIO}", True),
        ("http://localhost.evil.com", False),
        ("http://127.0.0.1.evil.com", False),
        ("http://localhost:80@evil.com", False),
        ("http://localhost:123456", False),
        ("https://localhost:5173", False),
    ],
)
def test_en_pruebas(en, valor: str, permitido: bool) -> None:  # type: ignore[no-untyped-def]
    en("pruebas")
    assert origen.origen_permitido(valor) is permitido
