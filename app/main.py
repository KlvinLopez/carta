"""Aplicación FastAPI de Carta.

Sin middleware de CORS: cada página llama a la API de su propia dirección (ADR-010, ADR-015). Hay
dos, la de la carta y la del panel del dueño, y `app.core.sitios` decide qué contesta cada una
(ADR-023). La PWA la sirve esta misma aplicación (`app.core.estaticos`) con las cabeceras de
seguridad de `app.core.cabeceras`, así la imagen no necesita ningún proxy delante.
"""

import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__
from app.api import esperas
from app.api import router as router_api_v1
from app.api.admin.limites import MiddlewareLimitesAdmin
from app.api.metricas import router as router_metricas
from app.api.salud import router as router_salud
from app.api.topes import tope_de
from app.core import observabilidad, textos_legales
from app.core.cabeceras import (
    RUTAS_DOCS,
    CabecerasPorDireccion,
    registrar_cabeceras_seguridad,
)
from app.core.config import settings
from app.core.errores import registrar_manejadores
from app.core.estaticos import EstaticosInmutables, montar_frontend
from app.core.peticion import MiddlewareRequestId
from app.core.registro import configurar_registro
from app.core.sitios import MiddlewareSitios, Sitios
from app.core.tope_cuerpo import MiddlewareTopeCuerpo
from app.db import async_session, close_db
from app.services import alertas, avisos, procesador, respaldos, sesion
from app.services.assets import obtener_almacen


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Arranque y apagado. El esquema lo crean las migraciones, no la aplicación.

    Arranca el procesador de importaciones de este worker (`app.services.procesador`, T-1.9):
    al arrancar y cada 10 s toma la cola con `SKIP LOCKED`, así que N workers son seguros. Si
    la tarea muere sola se relanza; al apagar se detiene y la importación en curso vuelve a
    `pendiente`.

    Arranca también el trabajo periódico de sesiones (`app.services.sesion`, T-3.18): cada 5 min
    (con la revisión de G1, `app.services.alertas`, T-4.2, y la de que salgan
    respaldos, `app.services.respaldos`, T-4.66) cierra las sesiones huérfanas (mesa o restaurante de baja) y purga aparatos y las solicitudes
    de entrada que quedaron de antes de T-4.22;
    ningún reloj cierra una mesa. Con N workers `SKIP LOCKED` reparte las filas.

    Si alguien puso el interruptor de los textos legales y no quedaron publicados, una línea en el
    registro dice qué falta (`app.core.textos_legales`, T-4.112); el arranque sigue igual.

    Y la escucha de avisos de la base (`app.services.avisos`, T-3.20): una conexión propia con
    `LISTEN` que invalida la memoria de estados y avisa a las líneas abiertas de este worker.
    """
    trabajador = procesador.Procesador(async_session, obtener_almacen)
    app.openapi()  # arma y guarda el contrato: las métricas lo usan para las plantillas de ruta
    procesador.instalar(trabajador)
    trabajador.iniciar()
    vigilante = alertas.Vigilante.desde_settings(async_session, settings)
    trabajo = sesion.TrabajoPeriodico(
        async_session,
        vigilante=vigilante,
        respaldos=respaldos.VigiaDeRespaldos.desde_settings(vigilante, settings),
    )
    trabajo.iniciar()
    escucha = avisos.Escucha(settings.DATABASE_URL)
    avisos.instalar(escucha)
    escucha.iniciar()
    textos_legales.registrar_estado(settings)
    try:
        yield
    finally:
        procesador.instalar(None)
        avisos.instalar(None)
        await escucha.detener()
        await trabajo.detener()
        await trabajador.detener()
        await close_db()


class MiddlewareWorkerDePruebas:
    """`X-Carta-Worker: <pid>` en cada respuesta (sólo `ENTORNO=pruebas`)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.pid = str(os.getpid()).encode()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def enviar(mensaje: Message) -> None:
            if mensaje["type"] == "http.response.start":
                pid = self.pid
                mensaje = {
                    **mensaje,
                    "headers": [*mensaje.get("headers", []), (b"x-carta-worker", pid)],
                }
            await send(mensaje)

        await self.app(scope, receive, enviar)


def create_app() -> FastAPI:
    configurar_registro()
    # Sentry (T-4.2): sin `SENTRY_DSN` no se importa ni manda nada. Antes de crear la
    # aplicación: el SDK engancha Starlette al construirse.
    observabilidad.iniciar(settings)

    # Swagger y ReDoc sólo en desarrollo: cargan desde un CDN con un script en línea y la CSP
    # los bloquea; en desarrollo sus rutas salen sin CSP. `/openapi.json` (lo que usa
    # `npm run tipos`) se publica siempre.
    con_docs = settings.ENTORNO == "desarrollo"
    app = FastAPI(
        title="Carta API",
        description="Menú visual por QR, orden compartida en la mesa y comanda directa al personal.",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if con_docs else None,
        redoc_url="/redoc" if con_docs else None,
    )

    registrar_manejadores(app)
    # Orden: el de cabeceras primero y `MiddlewareRequestId` al final, para que éste quede el
    # más externo (regla de CLAUDE.md: uno por fuera que falle pierde cabecera y línea de acceso).
    if settings.ENTORNO == "pruebas":
        # Sólo con `ENTORNO=pruebas` (staging y producción nunca lo son): las pruebas con
        # dos workers reales saben qué proceso atendió cada petición (T-3.20). El más interno:
        # no cambia el orden de los de cabeceras y de request id.
        app.add_middleware(MiddlewareWorkerDePruebas)
    # T-4.1, por dentro del de cabeceras (sus 413 y 429 llevan las de seguridad) y antes de
    # leer el cuerpo: primero el límite de `/admin` (una petición limitada no envía ni un
    # byte más) y después el tope y el plazo del cuerpo de cada ruta (`app.core.tope_cuerpo`,
    # política en `app.api.topes`).
    app.add_middleware(MiddlewareTopeCuerpo, politica=tope_de)
    app.add_middleware(MiddlewareLimitesAdmin)
    # T-4.39 (ADR-023 §2): qué contesta cada dirección. Por fuera de los límites y del cuerpo (lo
    # de la otra dirección no gasta nada) y por dentro del de cabeceras (su 404 las lleva).
    sitios = Sitios.de(settings)
    app.add_middleware(MiddlewareSitios, sitios=sitios)
    registrar_cabeceras_seguridad(
        app,
        CabecerasPorDireccion.de(settings, sitios),
        sin_csp=RUTAS_DOCS if con_docs else (),
    )
    app.add_middleware(MiddlewareRequestId)

    app.include_router(router_salud)
    app.include_router(router_metricas)
    app.include_router(router_api_v1, prefix="/api/v1")
    esperas.instalar(app)
    # Sólo en desarrollo con el almacén local: sus fotos (`AlmacenLocal`, URL `/almacen/…`)
    # se ven en el navegador. Fuera de desarrollo las sirve R2 y esta ruta no existe (404).
    if settings.ENTORNO == "desarrollo" and not settings.almacen_en_nube:
        publico = Path(settings.ALMACEN_LOCAL_RUTA) / "publico"
        app.mount("/almacen", EstaticosInmutables(directory=publico, check_dir=False), "almacen")
    # Al final: la SPA y los estáticos atienden sólo lo que ninguna ruta anterior reclamó.
    montar_frontend(app, Path(settings.FRONTEND_DIST), sitios)

    return app


app = create_app()
