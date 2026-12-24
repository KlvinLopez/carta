"""La app real de Carta para los guiones de navegador (T-4.34): sólo cambia quién es el dueño y a dónde van los correos.

En una máquina de pruebas no hay Firebase, y sin dueño no se puede autorizar el aparato del personal (ADR-019), así
que este módulo sustituye `obtener_verificador` por uno que acepta un único token, que `comun.mjs` genera en cada
corrida, como el dueño de la semilla. Con `.ahora` detrás, ese token cuenta como «acaba de entrar»: es lo que la
baja de un restaurante pide (T-4.47). El correo que comprueba una dirección (T-4.58) no sale: queda como un archivo en
`correos/`, junto a la copia del build, con el enlace que recibiría esa persona. Todo lo demás es la app tal cual.

Se niega a cargar fuera de desarrollo, contra una base que no esté en esta máquina (ni con parámetros en la URL ni
con las variables de libpq que cambian el destino) o sin un token largo. No viaja en la imagen (el `Dockerfile` sólo
copia `frontend/dist` de `frontend/`).

Si el guion que lo lanzó muere sin apagarlo (`kill -9`), apaga él mismo todo su grupo de procesos (Linux).
"""

import os
import secrets
import signal
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

from app.core.config import settings
from app.core.firebase import (
    IdentidadFirebase,
    VerificadorFirebase,
    obtener_verificador,
    sin_credencial,
)
from app.main import app
from app.services.correo_comprobado import Mandador, obtener_mandador
from scripts.seed import CORREO, FIREBASE_UID_OPERADOR

__all__ = ["app"]

_TOKEN = os.environ.get("CARTA_GUION_TOKEN", "")
_URL = urlsplit(settings.DATABASE_URL)
_BASE_LOCAL = (
    _URL.hostname in {"localhost", "127.0.0.1"}
    and not _URL.query
    and not {"PGHOSTADDR", "PGHOST", "PGSERVICE", "PGSERVICEFILE"} & set(os.environ)
)
if settings.ENTORNO != "desarrollo" or not _BASE_LOCAL or len(_TOKEN) < 32:
    raise SystemExit(
        "servidor_de_guiones: sólo en desarrollo, con una base de esta máquina y el token."
    )


def _vida(pid: int) -> str | None:
    """Cuándo arrancó el proceso `pid`, o `None` si ya no está (o sólo queda como zombi)."""
    try:
        campos = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    except OSError:
        return None
    return None if campos[0] in {"Z", "X"} else campos[19]


def _morir_con_el_guion(guion: int) -> None:
    """Vigila al guion desde cada worker y, si desaparece, mata el grupo (uv, uvicorn, workers).

    Sólo cuando el servidor tiene grupo propio, como lo lanza `comun.mjs`: a mano desde una
    terminal no, para no llevarse la sesión."""
    inicio = _vida(guion)
    if inicio is not None and os.getpgid(guion) == os.getpgrp():
        return

    def vigilar() -> None:
        while inicio is not None and _vida(guion) == inicio:
            time.sleep(1)
        os.killpg(os.getpgrp(), signal.SIGKILL)

    threading.Thread(target=vigilar, daemon=True).start()


if os.environ.get("CARTA_GUION_PADRE"):
    _morir_con_el_guion(int(os.environ["CARTA_GUION_PADRE"]))


class _VerificadorDeGuion(VerificadorFirebase):
    async def verificar(self, token: str) -> IdentidadFirebase:
        recien = secrets.compare_digest(token.encode(), f"{_TOKEN}.ahora".encode())
        if not (recien or secrets.compare_digest(token.encode(), _TOKEN.encode())):
            raise sin_credencial("token de guion inválido")
        # Con su correo verificado: sin él, Carta no le escribe a nadie por esta cuenta (T-4.58).
        return IdentidadFirebase(
            uid=FIREBASE_UID_OPERADOR,
            proveedor="google",
            correo=CORREO,
            entro_en=datetime.now(UTC) if recien else datetime.fromtimestamp(0, UTC),
        )


_verificador = _VerificadorDeGuion(proyecto="carta-guiones")
app.dependency_overrides[obtener_verificador] = lambda: _verificador


class _BuzonDeGuion:
    """Donde caen los correos: `<hora en ns>.txt`, sólo el texto. Se van con la carpeta al apagar."""

    plazo = 1.0

    async def enviar(
        self, para: str, asunto: str, texto: str, clave: str, *, html: str | None = None
    ) -> None:
        carpeta = Path(settings.FRONTEND_DIST).parent / "correos"
        carpeta.mkdir(exist_ok=True)
        (carpeta / f"{time.time_ns()}.txt").write_text(texto, encoding="utf-8")


_mandador = Mandador(_BuzonDeGuion())
app.dependency_overrides[obtener_mandador] = lambda: _mandador
