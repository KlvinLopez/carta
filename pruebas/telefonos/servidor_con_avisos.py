"""La API de los guiones, pero con el mensajero **de verdad** (T-4.100): los avisos salen a Apple y a Google.

`servidor_de_guiones.py` sustituye el mensajero por uno que deja cada aviso en un archivo; aquí se quita ese cambio, así que
Carta firma con la llave de la corrida (`AVISOS_LLAVE`, al azar y sólo en memoria) y llama al servicio de push del
teléfono simulado. Lo que viaja va cifrado para ese teléfono y sale de la semilla.
"""

import os

from servidor_de_guiones import app

from app.core.config import settings
from app.core.webpush import Mensajero, leer_llave
from app.main import app as carta
from app.services.telefonos_dueno import obtener_mensajero

__all__ = ["app"]

if settings.AVISOS_LLAVE is None:
    raise SystemExit(
        "servidor_con_avisos: falta AVISOS_LLAVE, que el guion genera en cada corrida."
    )

# El contacto que pide el estándar. Apple no acepta cualquiera: se puede cambiar sin tocar el producto.
_mensajero = Mensajero(
    leer_llave(settings.AVISOS_LLAVE.get_secret_value()),
    os.environ.get("CARTA_CONTACTO_DE_AVISOS") or f"https://{settings.DOMINIO_PANEL}",
)
carta.dependency_overrides[obtener_mensajero] = lambda: _mensajero
