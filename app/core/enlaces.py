"""URLs públicas que Carta imprime o comparte (el QR de cada mesa, la entrada del personal)."""

from __future__ import annotations

from app.core.config import settings


def url_de_mesa(codigo_publico: str) -> str:
    """`https://{DOMINIO}/m/{codigo}`: lo que lleva el QR de la mesa. El código es
    `token_urlsafe` (letras, dígitos, `-` y `_`), así que va tal cual en la ruta."""
    return f"https://{settings.DOMINIO}/m/{codigo_publico}"


def url_del_personal(slug: str) -> str:
    """`https://{DOMINIO}/staff/{slug}`: la entrada del personal. La enseña y la copia el panel, que
    vive en otra dirección (ADR-023 §3): con el origen de la página saldría la del panel, donde
    `/staff` no existe (AC-43.9). El `slug` son letras minúsculas, dígitos y guiones."""
    return f"https://{settings.DOMINIO}/staff/{slug}"


def url_de_llave(token: str) -> str:
    """`https://{DOMINIO}/m/llave#{secreto}`: lo que lleva el QR de una llave de la mesa (T-4.22,
    lectura 3 de la Spec 004). El secreto va en el **fragmento**, que el navegador nunca manda al
    servidor ni al borde: no queda en ningún registro de acceso (AC-42.11). La pantalla lo lee y
    lo manda en el cuerpo de `POST /p/sesion/entrar` (`llave`)."""
    return f"https://{settings.DOMINIO}/m/llave#{token}"


def url_de_este_telefono(slug: str, secreto: str) -> str:
    """`https://{DOMINIO}/staff/{slug}#pase={secreto}`: a dónde va el teléfono del dueño al tocar «Usar
    este teléfono» en su panel (T-4.64, AC-41.15). El secreto va en el **fragmento**, como el de la llave de
    la mesa: el navegador no lo manda a nadie. La app del personal lo quita de la barra al abrir."""
    return f"{url_del_personal(slug)}#pase={secreto}"
