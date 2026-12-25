"""La app de Carta de cualquiera de las dos versiones, para los guiones de T-4.73.

Lo único que cambia es quién es el dueño: no hay Firebase en esta máquina, así que el token es
`dueno:<uid>` (o `dueno:<uid>:ahora`, que cuenta como «acaba de entrar») y vale sólo aquí. Se niega
a cargar si la base no es de esta máquina o no lleva `test` en el nombre.
"""

import os
import re
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

import app as paquete
from app.core.config import settings

_arbol = Path(os.environ["CRUCE_ARBOL"]).resolve()
_url = urlsplit(settings.DATABASE_URL)
if not Path(paquete.__file__).resolve().is_relative_to(_arbol):
    raise SystemExit(f"corre {paquete.__file__}, no el código de {_arbol}")
if (
    _url.hostname not in {"localhost", "127.0.0.1"}
    or not re.search(r"(^|_)test(_|$)", _url.path.strip("/"))
    or settings.ENTORNO != "pruebas"
):
    raise SystemExit("arranque: sólo con ENTORNO=pruebas y una base local de pruebas")

from app.core.firebase import (  # noqa: E402
    IdentidadFirebase,
    VerificadorFirebase,
    obtener_verificador,
    sin_credencial,
)
from app.main import app  # noqa: E402

_CAMPOS = IdentidadFirebase.__dataclass_fields__


class _Verificador(VerificadorFirebase):
    async def verificar(self, token: str) -> IdentidadFirebase:
        partes = token.split(":")
        if len(partes) not in (2, 3) or partes[0] != "dueno":
            raise sin_credencial("token de guion inválido")
        mas = {}
        if "entro_en" in _CAMPOS and partes[-1] == "ahora":
            mas["entro_en"] = datetime.now(UTC)
        if "correo" in _CAMPOS:
            mas["correo"] = f"{partes[1]}@ejemplo.test"
        return IdentidadFirebase(uid=partes[1], proveedor="google", **mas)


_verificador = _Verificador(proyecto="carta-guiones")
app.dependency_overrides[obtener_verificador] = lambda: _verificador
__all__ = ["app"]
