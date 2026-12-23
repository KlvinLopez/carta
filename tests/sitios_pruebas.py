"""Las dos direcciones en las pruebas (T-4.39, ADR-023 §2).

El filtro está encendido siempre: `/api/v1/admin` y `/admin` sólo contestan en `SITIO_PANEL`, y lo
demás en `SITIO_CARTA`. Casi todas las pruebas ejercitan rutas y no el reparto, así que el cliente
de `tests/conftest.py` elige el nombre por el prefijo (`por_su_direccion`). **Las pruebas del
reparto no lo usan**: escriben el `Host` a mano (`tests/integration/test_sitios.py`), y así una
ruta mal clasificada no queda escondida detrás del cliente. Un `Host` escrito a mano se respeta
también con ese cliente: por eso su `base_url` (`BASE_DEL_CLIENTE`) es un nombre que no es de nadie.
"""

from __future__ import annotations

from collections.abc import MutableMapping

from httpx import Request

SITIO_CARTA = "pruebas"
SITIO_PANEL = "panel.pruebas"
# El que pone httpx si la prueba no escribe otro. No es ninguna de las dos direcciones: una petición
# que llegara así, sin pasar por `por_su_direccion`, recibiría un 404 y no un acierto por casualidad.
BASE_DEL_CLIENTE = "http://cliente-de-pruebas"
# Lo que lee `Settings` en un proceso aparte (uvicorn de verdad).
VARIABLES_DE_LOS_SITIOS = {"DOMINIO": SITIO_CARTA, "DOMINIO_PANEL": SITIO_PANEL}

_PREFIJOS_DEL_PANEL = ("/admin", "/api/v1/admin", "/panel-assets")


def sitio_de_ruta(ruta: str) -> str:
    """La dirección en la que vive una ruta, escrita aquí a mano y no leída de la tabla."""
    limpia = ruta.split("?", 1)[0]
    if any(limpia == p or limpia.startswith(p + "/") for p in _PREFIJOS_DEL_PANEL):
        return SITIO_PANEL
    return SITIO_CARTA


def poner_host(cabeceras: MutableMapping[str, str], ruta: str) -> None:
    cabeceras["Host"] = sitio_de_ruta(ruta)


async def por_su_direccion(peticion: Request) -> None:
    """`event_hooks={"request": [por_su_direccion]}`: cada petición, con el `Host` de su ruta, salvo
    la que ya trae uno escrito por la prueba."""
    if peticion.headers.get("host") == peticion.url.netloc.decode("ascii"):
        poner_host(peticion.headers, peticion.url.path)
