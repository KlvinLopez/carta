"""Ayudantes de las pruebas del canal de avisos (T-3.20).

Los avisos de `NOTIFY` sólo salen al **confirmar**, y la transacción por prueba de
`tests/conftest.py` nunca confirma. Estas pruebas trabajan con datos confirmados de verdad:

- `MesaConfirmada` crea un restaurante con mesas con la sesión de la aplicación (que en las
  pruebas apunta a la base de pruebas) y lo borra al terminar con todo lo que cuelga de él;
- `cliente_confirmado` habla con la aplicación **sin** sustituir `get_db_session`: cada
  petición confirma de verdad (no se puede usar a la vez que `cliente`);
- `LineaCruda` abre `GET /p/sesion/eventos` llamando a la aplicación ASGI a mano: httpx sobre
  `ASGITransport` junta el cuerpo entero antes de devolverlo y una línea nunca termina sola.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from httpx import ASGITransport, AsyncClient, Request
from sqlalchemy import text

from app.core.seguridad import COOKIE_APARATO, COOKIE_INVITADO
from app.db import async_session
from app.db.database import get_db_session
from app.db.models import Mesa, Restaurante
from app.main import app
from app.services import avisos
from app.services import sesion as servicio_sesion
from tests import fabricas
from tests.aparato_pruebas import poner_aparato
from tests.borrado_pruebas import borrado_fisico
from tests.llave_pruebas import llaves_confirmadas, poner_llave

RUTA_LINEA = "/api/v1/p/sesion/eventos"


@dataclass
class MesaConfirmada:
    restaurante: UUID
    mesas: list[tuple[UUID, str]]  # (id, código)

    @property
    def codigo(self) -> str:
        return self.mesas[0][1]

    @classmethod
    async def crear(cls, cuantas: int = 1) -> MesaConfirmada:
        async with async_session() as sesion:
            restaurante = await fabricas.crear_restaurante(sesion)
            mesas: list[Mesa] = [
                await fabricas.crear_mesa(sesion, restaurante) for _ in range(cuantas)
            ]
            return cls(restaurante.id, [(m.id, m.codigo_publico) for m in mesas])

    async def borrar(self) -> None:
        """Todo lo que cuelga del restaurante; ninguna fila queda en `carta_test`."""
        async with async_session() as sesion:
            parametros = {"r": self.restaurante}
            await sesion.execute(
                text(
                    "UPDATE orden_personal SET estado = 'armando', bloqueada = false "
                    "WHERE sesion_id IN (SELECT id FROM sesion_grupal WHERE restaurante_id = :r)"
                ),
                parametros,
            )
            await sesion.execute(
                text("DELETE FROM evento_analitica WHERE restaurante_id = :r"), parametros
            )
            # Las claves de idempotencia no cuelgan del restaurante (`<operación>:<miembro>`,
            # `app.core.idempotencia.ambito`): se borran por sus miembros, o las pruebas que
            # cuentan todas las claves de una operación (`test_idempotencia.py`) ven las de ésta.
            await sesion.execute(
                text(
                    "DELETE FROM clave_idempotencia WHERE split_part(ambito, ':', 2) IN "
                    "(SELECT m.id::text FROM miembro_sesion m "
                    " JOIN sesion_grupal g ON g.id = m.sesion_id WHERE g.restaurante_id = :r)"
                ),
                parametros,
            )
            async with borrado_fisico(sesion):
                await sesion.execute(
                    text("DELETE FROM sesion_grupal WHERE restaurante_id = :r"), parametros
                )
            # El dueño de pruebas que da la llave (T-4.22, `tests/llave_pruebas.py`): su usuario
            # no se va con el restaurante.
            usuarios = (
                (
                    await sesion.execute(
                        text(
                            "SELECT usuario_id FROM operador_restaurante WHERE restaurante_id = :r"
                        ),
                        parametros,
                    )
                )
                .scalars()
                .all()
            )
            async with borrado_fisico(sesion):
                await sesion.execute(text("DELETE FROM restaurante WHERE id = :r"), parametros)
            await sesion.execute(
                text(
                    "DELETE FROM usuario u WHERE u.id = ANY(:u) AND NOT EXISTS "
                    "(SELECT 1 FROM operador_restaurante o WHERE o.usuario_id = u.id)"
                ),
                {"u": list(usuarios)},
            )
            await sesion.commit()
            assert await sesion.get(Restaurante, self.restaurante) is None


async def cliente_confirmado() -> AsyncClient:
    """Cliente sobre la app con la base real (datos confirmados). Como el `cliente` de
    `tests/conftest.py`, pone a cada petición a `/op` la cookie de un aparato autorizado de su
    restaurante (T-3.27, `tests/aparato_pruebas.py`), aquí confirmado de verdad."""
    assert get_db_session not in app.dependency_overrides, "no se combina con `cliente`"
    transporte = ASGITransport(app=app, raise_app_exceptions=False)

    async def con_aparato(request: Request) -> None:
        async with async_session() as sesion:
            await poner_aparato(request, sesion)
            # T-4.22: unirse con la llave de pruebas de la mesa (`tests/llave_pruebas.py`).
            await poner_llave(request, sesion, llaves_confirmadas)

    return AsyncClient(
        transport=transporte, base_url="http://pruebas", event_hooks={"request": [con_aparato]}
    )


def con_cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"{COOKIE_INVITADO}={token}"}


@dataclass
class Mensaje:
    evento: str
    datos: dict[str, Any]
    retry: int | None
    en: float


@dataclass
class LineaCruda:
    """`GET /p/sesion/eventos` (o, con `ruta` y `cookie`, otra línea: `/op/eventos` de T-3.4)
    contra la aplicación ASGI, mensaje a mensaje."""

    token: str | None
    cabeceras: dict[str, str] = field(default_factory=dict)
    ruta: str = RUTA_LINEA
    cookie: str = COOKIE_INVITADO
    # T-3.27: el valor de la cookie `carta_aparato` (la línea del personal la exige).
    aparato: str | None = None
    estado: int | None = None
    cabeceras_respuesta: dict[str, str] = field(default_factory=dict)
    cuerpo: bytes = b""
    terminada: bool = False
    mensajes: asyncio.Queue[Mensaje] = field(default_factory=asyncio.Queue)
    _desconectar: asyncio.Event = field(default_factory=asyncio.Event)
    _tarea: asyncio.Task[None] | None = None
    _arrancada: asyncio.Event = field(default_factory=asyncio.Event)
    _resto: str = ""

    async def abrir(self) -> LineaCruda:
        crudas = [(b"host", b"pruebas")]
        galletas = [f"{self.cookie}={self.token}"] if self.token else []
        if self.aparato:
            galletas.append(f"{COOKIE_APARATO}={self.aparato}")
        if galletas:
            crudas.append((b"cookie", "; ".join(galletas).encode()))
        crudas += [(k.lower().encode(), v.encode()) for k, v in self.cabeceras.items()]
        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.4"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": self.ruta,
            "raw_path": self.ruta.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": crudas,
            "client": ("127.0.0.1", 50000),
            "server": ("pruebas", 80),
        }
        pedido = False

        async def recibir() -> dict[str, Any]:
            nonlocal pedido
            if not pedido:
                pedido = True
                return {"type": "http.request", "body": b"", "more_body": False}
            await self._desconectar.wait()
            return {"type": "http.disconnect"}

        async def enviar(mensaje: dict[str, Any]) -> None:
            if mensaje["type"] == "http.response.start":
                self.estado = mensaje["status"]
                self.cabeceras_respuesta = {
                    k.decode().lower(): v.decode() for k, v in mensaje["headers"]
                }
                self._arrancada.set()
            elif mensaje["type"] == "http.response.body":
                trozo = mensaje.get("body", b"")
                self.cuerpo += trozo
                if self.cabeceras_respuesta.get("content-type", "").startswith("text/event-stream"):
                    self._analizar(trozo.decode())
                if not mensaje.get("more_body", False):
                    self.terminada = True

        async def correr() -> None:
            try:
                await app(scope, recibir, enviar)
            finally:
                self.terminada = True
                self._arrancada.set()

        self._tarea = asyncio.create_task(correr())
        await asyncio.wait_for(self._arrancada.wait(), 10)
        return self

    def _analizar(self, texto: str) -> None:
        self._resto += texto
        while "\n\n" in self._resto:
            bloque, self._resto = self._resto.split("\n\n", 1)
            evento, datos, retry = "", "", None
            for renglon in bloque.split("\n"):
                if renglon.startswith("event: "):
                    evento = renglon[7:]
                elif renglon.startswith("data: "):
                    datos = renglon[6:]
                elif renglon.startswith("retry: "):
                    retry = int(renglon[7:])
            self.mensajes.put_nowait(
                Mensaje(evento, json.loads(datos) if datos else {}, retry, time.monotonic())
            )

    async def siguiente(self, plazo: float = 5.0) -> Mensaje:
        return await asyncio.wait_for(self.mensajes.get(), plazo)

    async def nada_en(self, segundos: float) -> None:
        """Comprueba que no llega ningún mensaje en `segundos`."""
        try:
            mensaje = await asyncio.wait_for(self.mensajes.get(), segundos)
        except TimeoutError:
            return
        raise AssertionError(f"llegó un mensaje inesperado: {mensaje}")

    async def esperar_fin(self, plazo: float = 5.0) -> None:
        limite = time.monotonic() + plazo
        while not self.terminada:
            assert time.monotonic() < limite, "la línea no terminó"
            await asyncio.sleep(0.02)

    async def cerrar(self) -> None:
        self._desconectar.set()
        if self._tarea is not None:
            await asyncio.wait_for(self._tarea, 5)


async def entrar(cliente: AsyncClient, codigo: str, token: str | None = None) -> str:
    respuesta = await cliente.post(
        "/api/v1/p/sesion/entrar",
        json={"codigo_mesa": codigo},
        headers=con_cookie(token) if token else {},
    )
    assert respuesta.status_code == 200, respuesta.text
    for valor in respuesta.headers.get_list("set-cookie"):
        if valor.startswith(f"{COOKIE_INVITADO}="):
            return valor.split(";", 1)[0].split("=", 1)[1]
    raise AssertionError("sin cookie")


async def etag_actual(cliente: AsyncClient, token: str) -> str:
    respuesta = await cliente.get("/api/v1/p/sesion", headers=con_cookie(token))
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.headers["etag"]


async def esperar(condicion: Any, plazo: float = 5.0) -> None:
    limite = time.monotonic() + plazo
    while not condicion():
        assert time.monotonic() < limite, "la condición no se cumplió a tiempo"
        await asyncio.sleep(0.02)


async def escucha_en_proceso(**opciones: Any) -> AsyncIterator[avisos.Escucha]:
    """Una escucha de este proceso sobre la base de pruebas, instalada como la del worker."""
    from app.core.config import settings

    escucha = avisos.Escucha(settings.DATABASE_URL, **opciones)
    avisos.instalar(escucha)
    escucha.iniciar()
    try:
        await asyncio.wait_for(escucha.conectada.wait(), 10)
        yield escucha
    finally:
        avisos.instalar(None)
        await escucha.detener()
        servicio_sesion.cache_estados.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
        servicio_sesion.cache_estados.vaciar()
        assert avisos.registro.total == 0, "quedaron líneas abiertas en el registro"
