"""La app real de Carta para los guiones de navegador (T-4.34): sólo cambia quién es el dueño.

En una máquina de pruebas no hay Firebase, y sin dueño no se puede autorizar el aparato del personal (ADR-019), así
que este módulo sustituye `obtener_verificador` por uno que acepta un único token, que `comun.mjs` genera en cada
corrida, como el dueño de la semilla. Todo lo demás es la app tal cual.

Se niega a cargar fuera de desarrollo, contra una base que no esté en esta máquina o sin un token largo. No viaja en
la imagen (el `Dockerfile` sólo copia `frontend/dist` de `frontend/`).
"""

import os
import secrets
from urllib.parse import urlsplit

from app.core.config import settings
from app.core.firebase import (
    IdentidadFirebase,
    VerificadorFirebase,
    obtener_verificador,
    sin_credencial,
)
from app.main import app
from scripts.seed import FIREBASE_UID_OPERADOR

__all__ = ["app"]

_TOKEN = os.environ.get("CARTA_GUION_TOKEN", "")
_BASE_LOCAL = urlsplit(settings.DATABASE_URL).hostname in {"localhost", "127.0.0.1"}
if settings.ENTORNO != "desarrollo" or not _BASE_LOCAL or len(_TOKEN) < 32:
    raise SystemExit(
        "servidor_de_guiones: sólo en desarrollo, con una base de esta máquina y el token."
    )


class _VerificadorDeGuion(VerificadorFirebase):
    async def verificar(self, token: str) -> IdentidadFirebase:
        if not secrets.compare_digest(token.encode(), _TOKEN.encode()):
            raise sin_credencial("token de guion inválido")
        return IdentidadFirebase(uid=FIREBASE_UID_OPERADOR, proveedor="google")


_verificador = _VerificadorDeGuion(proyecto="carta-guiones")
app.dependency_overrides[obtener_verificador] = lambda: _verificador
