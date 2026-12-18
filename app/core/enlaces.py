"""URLs públicas que Carta imprime o comparte (el QR de cada mesa)."""

from __future__ import annotations

from app.core.config import settings


def url_de_mesa(codigo_publico: str) -> str:
    """`https://{DOMINIO}/m/{codigo}`: lo que lleva el QR de la mesa. El código es
    `token_urlsafe` (letras, dígitos, `-` y `_`), así que va tal cual en la ruta."""
    return f"https://{settings.DOMINIO}/m/{codigo_publico}"


def url_de_llave(token: str) -> str:
    """`https://{DOMINIO}/m/llave#{secreto}`: lo que lleva el QR de una llave de la mesa (T-4.22,
    lectura 3 de la Spec 004). El secreto va en el **fragmento**, que el navegador nunca manda al
    servidor ni al borde: no queda en ningún registro de acceso (AC-42.11). La pantalla lo lee y
    lo manda en el cuerpo de `POST /p/sesion/entrar` (`llave`)."""
    return f"https://{settings.DOMINIO}/m/llave#{token}"
