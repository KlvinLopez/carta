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

if os.environ.get("CRUCE_SIN_LIMITES"):
    # Para apretar los candados con pocas identidades: los límites por minuto cortarían antes.
    from app.api.operacion import limites as _op
    from app.api.publico import limites as _p

    _p.VentanaMovil.espera = _p.VentanaMovil.intentar = lambda self, *a, **k: None
    _op.VentanaDeFallos.espera = lambda self, *a, **k: None
    if hasattr(_ses := __import__("app.services.sesion", fromlist=["x"]), "TrabajoPeriodico"):
        # Los trabajos de fondo corren cada 5 min: aquí cada 2 s, para que coincidan con lo demás.
        _inicia = _ses.TrabajoPeriodico.__init__

        def _cada_dos(self, *a, **k):
            _inicia(self, *a, **{**k, "intervalo": 2.0})

        _ses.TrabajoPeriodico.__init__ = _cada_dos
    # Una pausa al azar antes de cada sentencia abre las ventanas entre candados, sin detener al worker.
    import asyncio
    import random

    from sqlalchemy import event
    from sqlalchemy.engine import Engine
    from sqlalchemy.util import await_only

    @event.listens_for(Engine, "before_cursor_execute")
    def _pausa(conn, cursor, statement, parameters, context, executemany):
        if random.random() < 0.5:
            await_only(asyncio.sleep(random.random() * 0.012))
