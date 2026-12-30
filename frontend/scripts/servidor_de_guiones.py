"""La app real de Carta para los guiones de navegador (T-4.34): sólo cambia quién es el dueño y a dónde van los correos y
los avisos al teléfono.

En una máquina de pruebas no hay Firebase, y sin dueño no se puede autorizar el aparato del personal (ADR-019), así
que este módulo sustituye `obtener_verificador` por uno que acepta un único token, que `comun.mjs` genera en cada
corrida, como el dueño de la semilla. Con `.ahora` detrás, ese token cuenta como «acaba de entrar»: es lo que la
baja de un restaurante pide (T-4.47). El correo que comprueba una dirección (T-4.58) no sale: queda como un archivo en
`correos/`, junto a la copia del build, con el enlace que recibiría esa persona. Los avisos al teléfono (T-4.60) tampoco
salen: lo que Carta le habría mandado al servicio de push queda en `avisos/`, y `verificar-panel.mjs` se lo entrega al
*service worker* con el protocolo del navegador. Todo lo demás es la app tal cual.

Con `CARTA_GUION_JUNTO=1` la app corre con **la separación apagada** (T-4.41): `/admin` y `/api/v1/admin` se atienden
como si hubieran llegado al panel, también en la carta, y sin `Cross-Origin-Opener-Policy`. Es el control de los
ataques de `verificar-panel.mjs`: con el panel dentro de la carta tienen que funcionar; si no, el ataque está mal
escrito y su «bloqueado» no dice nada.

Con `CARTA_GUION_APAGADO_SIN_ARREGLO=1` el panel sirve el *service worker* de apagado **sin** la línea que no recarga un
enlace de acceso: es el control de esa comprobación, que con él tiene que ver el código canjeado dos veces.

Con `CARTA_GUION_AVISO_ATRASADO_MS=700` los workers de **esta** API procesan cada aviso de la base 700 ms después de que
llega (T-4.87): es «el otro worker», que todavía no se enteró, y a él mandan sus lecturas `verificar-eventos.mjs` y
`verificar-personal.mjs` (`desviarLecturas`). La línea de esas páginas sigue en la API de siempre, sin atraso.

Con `CARTA_GUION_LECTURA=1` subir la carta está disponible y leerla **nunca llama a la API de Claude** (T-4.141): el
cliente contesta la respuesta grabada de `tests/fixtures/menus/`, y cada lectura que se habría pagado deja un archivo en
`lecturas/`, junto a la copia del build. Sin ella, `ANTHROPIC_API_KEY` va vacía y subir contesta 503.

Se niega a cargar fuera de desarrollo, contra una base que no esté en esta máquina (ni con parámetros en la URL ni
con las variables de libpq que cambian el destino) o sin un token largo. No viaja en la imagen (el `Dockerfile` sólo
copia `frontend/dist` de `frontend/`).

Si el guion que lo lanzó muere sin apagarlo (`kill -9`), apaga él mismo todo su grupo de procesos (Linux).
"""

import asyncio
import base64
import hashlib
import importlib.util
import json
import os
import secrets
import signal
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core import estaticos
from app.core.config import settings
from app.core.firebase import (
    IdentidadFirebase,
    VerificadorFirebase,
    obtener_verificador,
    sin_credencial,
)
from app.main import MiddlewareWorkerDePruebas
from app.main import app as carta
from scripts import seed

__all__ = ["app"]

# `verificar-panel.mjs` corre también el código de `v0.2.0` con este módulo (la marcha atrás): esa versión no manda
# correos ni sabe cuándo entró el dueño. Se pregunta si el módulo existe; un fallo al importarlo se ve como lo que es.
_CON_CORREO = importlib.util.find_spec("app.services.correo_comprobado") is not None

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
        if not _CON_CORREO:
            return IdentidadFirebase(uid=seed.FIREBASE_UID_OPERADOR, proveedor="google")
        # Con su correo verificado: sin él, Carta no le escribe a nadie por esta cuenta (T-4.58).
        return IdentidadFirebase(
            uid=seed.FIREBASE_UID_OPERADOR,
            proveedor="google",
            correo=seed.CORREO,
            entro_en=datetime.now(UTC) if recien else datetime.fromtimestamp(0, UTC),
        )


_verificador = _VerificadorDeGuion(proyecto="carta-guiones")
carta.dependency_overrides[obtener_verificador] = lambda: _verificador


class _BuzonDeGuion:
    """Donde caen los correos: `<hora en ns>.txt`, sólo el texto. Se van con la carpeta al apagar."""

    plazo = 1.0

    async def enviar(
        self, para: str, asunto: str, texto: str, clave: str, *, html: str | None = None
    ) -> None:
        carpeta = Path(settings.FRONTEND_DIST).parent / "correos"
        carpeta.mkdir(exist_ok=True)
        (carpeta / f"{time.time_ns()}.txt").write_text(texto, encoding="utf-8")


if _CON_CORREO:
    from app.services.correo_comprobado import Mandador, obtener_mandador

    _mandador = Mandador(_BuzonDeGuion())
    carta.dependency_overrides[obtener_mandador] = lambda: _mandador


# La versión de antes tampoco tiene avisos al teléfono.
if importlib.util.find_spec("app.services.telefonos_dueno") is not None:
    from app.core.webpush import (
        Mensaje,
        Mensajero,
        Que,
        Resultado,
        Suscripcion,
        leer_destino,
        leer_llave,
    )
    from app.services.telefonos_dueno import obtener_mensajero

    class _MensajeroDeGuion(Mensajero):
        """Acepta todo, como un servicio de push que funciona, y deja en un archivo a quién iba y qué llevaba."""

        async def enviar(self, suscripcion: Suscripcion, mensaje: Mensaje) -> Resultado:
            destino = leer_destino(suscripcion.destino)
            carpeta = Path(settings.FRONTEND_DIST).parent / "avisos"
            carpeta.mkdir(exist_ok=True)
            envio = {"destino": suscripcion.destino, "carga": mensaje.carga.decode()}
            (carpeta / f"{time.time_ns()}.json").write_text(json.dumps(envio), encoding="utf-8")
            return Resultado(Que.SALIO, destino.servicio, "201")

    # La llave sale del token de la corrida: es la misma en los dos workers y no queda escrita en ningún sitio.
    _llave = base64.b64encode(hashlib.sha256(_TOKEN.encode()).digest()).decode()
    _mensajero = _MensajeroDeGuion(leer_llave(_llave), f"https://{settings.DOMINIO_PANEL}")
    carta.dependency_overrides[obtener_mensajero] = lambda: _mensajero


if os.environ.get("CARTA_GUION_LECTURA") == "1":
    import anthropic
    import httpx2
    from pydantic import SecretStr

    from app.services import importacion_menu

    _LLAVE_DE_GUION = "lectura-de-guion"

    def _contestar(peticion: httpx2.Request) -> httpx2.Response:
        """La carta grabada a quien manda un documento; a quien pide propuestas, un «no» (se termina sin ellas)."""
        [mensaje] = json.loads(peticion.content)["messages"]
        if all(bloque["type"] == "text" for bloque in mensaje["content"]):
            return httpx2.Response(400, json={"type": "error", "error": {"type": "sin_propuestas"}})
        carpeta = Path(settings.FRONTEND_DIST).parent / "lecturas"
        carpeta.mkdir(exist_ok=True)
        (carpeta / f"{time.time_ns()}.txt").touch()
        return httpx2.Response(
            200, json=json.loads((seed.MENUS / "la-ceiba.respuesta.json").read_text("utf-8"))
        )

    def _cliente_de_guion() -> anthropic.AsyncAnthropic:
        transporte = httpx2.MockTransport(_contestar)
        return anthropic.AsyncAnthropic(
            api_key=_LLAVE_DE_GUION,
            max_retries=0,
            http_client=anthropic.DefaultAsyncHttpxClient(transport=transporte),
        )

    importacion_menu.crear_cliente = _cliente_de_guion
    settings.ANTHROPIC_API_KEY = SecretStr(_LLAVE_DE_GUION)


_ATRASO_S = int(os.environ.get("CARTA_GUION_AVISO_ATRASADO_MS") or 0) / 1000
if _ATRASO_S:
    from app.services.avisos import Escucha

    _al_recibir = Escucha._al_recibir

    def _tarde(self: Escucha, _conexion: object, _pid: int, canal: str, carga: str) -> None:
        asyncio.get_running_loop().call_later(
            _ATRASO_S, _al_recibir, self, _conexion, _pid, canal, carga
        )

    Escucha._al_recibir = _tarde  # type: ignore[method-assign]


class _PanelEnLaCarta:
    """La separación apagada. Va por fuera de todos los middlewares: cambia el `Host` antes de que lo lean."""

    def __init__(self, dentro: ASGIApp) -> None:
        self.dentro = dentro

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        ruta = scope.get("path", "")
        del_panel = ruta == "/admin" or ruta.startswith(
            ("/admin/", "/panel-assets/", "/api/v1/admin")
        )
        if scope["type"] != "http" or not del_panel:
            await self.dentro(scope, receive, send)
            return
        cabeceras = [(k, v) for k, v in scope["headers"] if k != b"host"]
        cabeceras.append((b"host", settings.DOMINIO_PANEL.encode()))

        async def sin_aislamiento(mensaje: Message) -> None:
            if mensaje["type"] == "http.response.start":
                mensaje["headers"] = [
                    (k, v)
                    for k, v in mensaje["headers"]
                    if k.lower() != b"cross-origin-opener-policy"
                ]
            await send(mensaje)

        await self.dentro({**scope, "headers": cabeceras}, receive, sin_aislamiento)


if os.environ.get("CARTA_GUION_APAGADO_SIN_ARREGLO") == "1":
    _ARREGLO = "if (new URL(pagina.url).searchParams.has('oobCode')) continue;"
    if _ARREGLO not in estaticos.WORKER_DE_APAGADO:
        raise RuntimeError("El worker de apagado ya no tiene esa línea: el control no sirve.")
    estaticos.WORKER_DE_APAGADO = estaticos.WORKER_DE_APAGADO.replace(_ARREGLO, "")


# `X-Carta-Worker` en cada respuesta, para saber qué worker contestó cuando un guion falle (T-4.74): la app sólo lo pone
# con `ENTORNO=pruebas`, y los guiones corren en `desarrollo`.
app: ASGIApp = MiddlewareWorkerDePruebas(
    _PanelEnLaCarta(carta) if os.environ.get("CARTA_GUION_JUNTO") == "1" else carta
)
