"""Límites de tasa del operador (`/api/v1/admin/**`, T-4.1, 04_API_Spec §1.5).

En la memoria de cada worker, como los del comensal y el personal (`app.api.publico.limites`):
con N workers, hasta N × el nominal; el techo grueso está en el borde (Cloudflare).

| Qué | Cubo | Límite |
|---|---|---|
| Escrituras, y lecturas sin token válido (también la línea del panel) | la IP | 600 por minuto |
| Lecturas con un token válido (revisión F3) | el operador (`uid` de Firebase) | 1200 por minuto [supuesto] |
| `POST`, `PUT`, `PATCH` y `DELETE` a `/admin/**` con un token válido | el operador (`uid` de Firebase) | 60 por minuto |
| Alta de personal y cambio de PIN (Argon2id, revisión de T-1.6) | el operador (`usuario`) | 10 por minuto [supuesto] |
| `GET …/resumen` (T-4.6) | el operador (`usuario`) | 30 por minuto [supuesto] |
| `GET …/liberadas-sin-pago` (T-4.54) | el operador (`usuario`) | 30 por minuto [supuesto] |
| Las dos `GET …/carta.csv`, juntas (T-4.47) | el operador (`usuario`) | 10 por minuto [supuesto] |
| `POST …/aparatos/pase` (T-4.64) | el operador (`usuario`) | 10 por minuto [supuesto] |

Las dos primeras se cuentan en un middleware ASGI (`MiddlewareLimitesAdmin`), **antes de leer
el cuerpo** y antes del enrutador: una petición limitada no gasta lectura ni validación, y un
JSON roto, una ruta que no existe o un 401 también cuentan en la IP. Las rutas de `/admin` no
comparten una clase de ruta (las subidas leen el cuerpo ellas mismas y los pedidos del dueño
usan la del tope de 16 KiB), así que un middleware cubre también las rutas nuevas sin tocarlas.

El cubo del operador sale del token **verificado** con el mismo verificador de la dependencia
`identidad_firebase` (respetando el que las pruebas sustituyen): un token falso, vencido o
ajeno no cuenta en el cubo de nadie (sólo en el de su IP) y su 401 lo da la ruta, como siempre.
La identidad verificada queda en `request.state` y la dependencia no vuelve a verificarla. Un
429 de un cubo no gasta el otro.
Contar por un `sub` sin verificar dejaría a quien conozca el `uid` de otro operador agotar su
cubo con tokens falsos.

La IP es `app.api.publico.limites.ip_de_peticion` (T-2.8: sólo con la cabecera secreta del
borde se cree en `CF-Connecting-IP`; sin ella, el cubo `DIRECTO`). **Nunca
`request.client.host`.**

El de los cambios de PIN es una dependencia (`contar_pin`) de las dos rutas que hashean: ya
pasó por los dos de arriba y por la autenticación; frena la ráfaga de Argon2id (≈ 40 ms y
64 MiB cada uno, en un pool de 2 hilos) que subía `/health` a ~300 ms. El del resumen
(`contar_resumen`) es igual: sus lecturas van por turnos (`app.services.metricas`), y sin él
quien lo pidiera en bucle haría esperar a las tarjetas de los demás. El de las liberadas
(`contar_liberadas`) es del mismo tamaño y aparte: la tarjeta lee las dos en cada visita, y con un
solo cupo el resumen aguantaría la mitad de las vueltas. El de la carta
(`contar_carta`) también: armar una de 5,000 platillos ocupa el procesador 119 ms (medido en la
revisión de T-4.47), y mientras tanto ese worker no atiende a nadie. El de «Usar este teléfono»
(`contar_pase`) no cuida al servidor, sino al dueño: cada petición vence el enlace anterior y deja una
fila un día; nadie autoriza diez teléfonos en un minuto.
"""

from __future__ import annotations

from typing import cast

from fastapi import Depends, FastAPI, Request
from starlette.types import ASGIApp, Receive, Scope, Send

from app.api.admin.dependencias import operador_actual
from app.api.publico.limites import VentanaMovil, demasiadas, ip_de_peticion
from app.core.config import LIMITE_ADMIN_POR_IP_SPEC, settings
from app.core.errores import ErrorCarta, mensaje_por_http, responder_error
from app.core.firebase import VerificadorFirebase, obtener_verificador, sin_credencial
from app.db import Usuario

PREFIJO = "/api/v1/admin"
METODOS_QUE_ESCRIBEN = frozenset({"POST", "PUT", "PATCH", "DELETE"})
LIMITE_POR_IP = LIMITE_ADMIN_POR_IP_SPEC  # 04_API_Spec §1.5, «Global por IP, /admin/**»
LIMITE_ESCRITURAS_POR_OPERADOR = 60  # 04_API_Spec §1.5, «POST /admin/**»
# [supuesto] Altas de personal y cambios de PIN por operador y minuto: un dueño que da de alta
# a su equipo entero lo hace en menos de 10 por minuto (el tope de personal activo es 50,
# T-1.6). Dato por conseguir: cuántos cambios de PIN por minuto hace un dueño real en el piloto
# (logs de `POST /admin/personal/{id}/pin` en staging tras T-4.7; 04 §11).
LIMITE_PIN_POR_OPERADOR = 10
# [supuesto] Resúmenes por operador y minuto: la tarjeta lee uno al entrar y otro cada vez que se
# vuelve a la pestaña. Dato por conseguir: cuántos pide un operador real en el piloto (log de acceso
# de `GET /admin/restaurantes/{rid}/resumen` en staging tras T-4.7; 04 §11).
LIMITE_RESUMEN_POR_OPERADOR = 30
# [supuesto] Lecturas de las liberadas sin cobrar por operador y minuto: la misma cadencia que el
# resumen, porque la tarjeta las pide juntas. Dato por conseguir: cuántas pide un dueño real en el
# piloto (log de acceso de `GET /admin/restaurantes/{rid}/liberadas-sin-pago` en staging tras T-4.7).
LIMITE_LIBERADAS_POR_OPERADOR = 30
# [supuesto] Descargas de la carta por operador y minuto, con el restaurante abierto o dado de baja: nadie
# necesita más de una o dos. Dato por conseguir: cuántas pide un dueño real en el piloto (log de acceso
# de `GET /admin/…/carta.csv` en staging tras T-4.7; 04 §11).
LIMITE_CARTA_POR_OPERADOR = 10
# [supuesto] Enlaces de «Usar este teléfono» por operador y minuto: con uno por teléfono basta, y tocar otra
# vez tras perder la señal son unos pocos. Dato por conseguir: cuántos pide un dueño real en el piloto (log
# de acceso de `POST /admin/restaurantes/{rid}/aparatos/pase` en staging tras T-4.7; 04 §11).
LIMITE_PASES_POR_OPERADOR = 10
# [supuesto] Lecturas por minuto de un operador con token válido (revisión F3). El panel de
# Pedidos en vivo relee mesas y comandas en cada `cambio` (2 lecturas): con ~150 cambios por
# minuto en pleno servicio y el panel abierto en dos aparatos son ~600 por minuto; el doble de
# margen. Dato por conseguir: lecturas por minuto y operador en el piloto (log de acceso de
# `GET /admin/…/pedidos` y `mesas-vivo` en staging tras T-4.7; 04 §11).
LIMITE_LECTURAS_POR_OPERADOR = 1200

# `Settings.LIMITE_ADMIN_POR_IP`: el de la spec salvo en desarrollo y pruebas (contrato en la CI).
por_ip = VentanaMovil(settings.LIMITE_ADMIN_POR_IP)
escrituras_por_operador = VentanaMovil(LIMITE_ESCRITURAS_POR_OPERADOR)
pin_por_operador = VentanaMovil(LIMITE_PIN_POR_OPERADOR)
resumen_por_operador = VentanaMovil(LIMITE_RESUMEN_POR_OPERADOR)
liberadas_por_operador = VentanaMovil(LIMITE_LIBERADAS_POR_OPERADOR)
carta_por_operador = VentanaMovil(LIMITE_CARTA_POR_OPERADOR)
pases_por_operador = VentanaMovil(LIMITE_PASES_POR_OPERADOR)
lecturas_por_operador = VentanaMovil(LIMITE_LECTURAS_POR_OPERADOR)


def vaciar() -> None:
    """Olvida todas las cuentas de este worker (pruebas)."""
    por_ip.vaciar()
    escrituras_por_operador.vaciar()
    pin_por_operador.vaciar()
    resumen_por_operador.vaciar()
    liberadas_por_operador.vaciar()
    carta_por_operador.vaciar()
    pases_por_operador.vaciar()
    lecturas_por_operador.vaciar()


def _verificador(request: Request) -> VerificadorFirebase:
    """El verificador que usaría la dependencia `identidad_firebase`, con la sustitución de las
    pruebas si la hay (`app.dependency_overrides`)."""
    app = cast(FastAPI, request.scope["app"])
    fabrica = app.dependency_overrides.get(obtener_verificador, obtener_verificador)
    return cast(VerificadorFirebase, fabrica())


async def _uid_verificado(request: Request) -> str | None:
    autorizacion = request.headers.get("authorization", "")
    esquema, _, token = autorizacion.partition(" ")
    if esquema.lower() != "bearer" or not token.strip():
        return None
    try:
        identidad = await _verificador(request).verificar(token.strip())
    except ErrorCarta:
        return None  # el 401 lo da la ruta, con su mensaje (token vencido o inválido)
    # La dependencia `identidad_firebase` la reutiliza si el token es el mismo (revisión B5).
    request.state.identidad_firebase = (token.strip(), identidad)
    return identidad.uid


def _limitada(espera: float) -> ErrorCarta:
    error = demasiadas(espera)
    return ErrorCarta(
        "DEMASIADAS_PETICIONES",
        mensaje_por_http(429),
        429,
        cabeceras=error.headers,
    )


async def contar(request: Request) -> None:
    """Cuenta la petición y lanza 429 con la envoltura y `Retry-After` al pasarse.

    - **Escrituras:** primero la IP, antes de verificar nada (revisión E3: con la IP llena, ni
      una verificación de firma); después la IP y el operador se comprueban **antes** de anotar
      en ninguno (revisión B1), sin `await` entre la comprobación y las anotaciones.
    - **Lecturas con un token válido:** cuentan en el operador (`lecturas_por_operador`) y
      **no** en la IP (revisión F3: con el panel de Pedidos en vivo en una tablet y un teléfono
      del mismo wifi, cada `cambio` relee mesas y comandas y llenaba el cubo de la IP en pleno
      servicio, y con él el de sus escrituras). Como `/op` cuenta por persona.
    - **Lecturas sin token válido** (y la línea del panel, que va con su pase): la IP."""
    ip = ip_de_peticion(request)
    if request.method not in METODOS_QUE_ESCRIBEN:
        uid = await _uid_verificado(request)
        espera = lecturas_por_operador.intentar(uid) if uid is not None else por_ip.intentar(ip)
        if espera is not None:
            raise _limitada(espera)
        return
    espera = por_ip.espera(ip)
    if espera is not None:
        raise _limitada(espera)
    uid = await _uid_verificado(request)
    esperas = [por_ip.espera(ip)]
    if uid is not None:
        esperas.append(escrituras_por_operador.espera(uid))
    peores = [e for e in esperas if e is not None]
    if peores:
        raise _limitada(max(peores))
    por_ip.anotar(ip)
    if uid is not None:
        escrituras_por_operador.anotar(uid)


async def identidad_antes_de_leer(request: Request) -> None:
    """Para una ruta que lee su cuerpo antes de las dependencias (confirmar una importación,
    hasta 2 MB): el 401 antes de leer un byte (revisión E4). Con la identidad que ya verificó
    `contar`, nada; si no, verifica aquí, con el mismo verificador y los mismos errores
    (`SIN_CREDENCIAL`, `TOKEN_EXPIRADO`) que la dependencia `identidad_firebase`."""
    if getattr(request.state, "identidad_firebase", None) is not None:
        return
    autorizacion = request.headers.get("authorization", "")
    esquema, _, token = autorizacion.partition(" ")
    if esquema.lower() != "bearer" or not token.strip():
        raise sin_credencial("sin Authorization: Bearer")
    identidad = await _verificador(request).verificar(token.strip())
    request.state.identidad_firebase = (token.strip(), identidad)


class MiddlewareLimitesAdmin:
    """`contar` para toda petición HTTP bajo `/api/v1/admin`, antes del enrutador."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        ruta = scope.get("path", "") if scope["type"] == "http" else ""
        if ruta == PREFIJO or ruta.startswith(PREFIJO + "/"):
            try:
                await contar(Request(scope))
            except ErrorCarta as error:
                await responder_error(scope, receive, send, error)
                return
        await self.app(scope, receive, send)


async def contar_pin(usuario: Usuario = Depends(operador_actual)) -> None:
    """Dependencia de las rutas que hashean un PIN: 429 al pasar de
    `LIMITE_PIN_POR_OPERADOR` por minuto."""
    espera = pin_por_operador.intentar(str(usuario.id))
    if espera is not None:
        raise _limitada(espera)


async def contar_resumen(usuario: Usuario = Depends(operador_actual)) -> None:
    """Dependencia de la ruta del resumen: 429 al pasar de `LIMITE_RESUMEN_POR_OPERADOR` por
    minuto, antes de leer nada del restaurante."""
    espera = resumen_por_operador.intentar(str(usuario.id))
    if espera is not None:
        raise _limitada(espera)


async def contar_liberadas(usuario: Usuario = Depends(operador_actual)) -> None:
    """Dependencia de la ruta de las liberadas sin cobrar: 429 al pasar de
    `LIMITE_LIBERADAS_POR_OPERADOR` por minuto, antes de leer nada del restaurante."""
    espera = liberadas_por_operador.intentar(str(usuario.id))
    if espera is not None:
        raise _limitada(espera)


async def contar_carta(usuario: Usuario = Depends(operador_actual)) -> None:
    """Dependencia de las dos descargas de la carta, que cuentan juntas: 429 al pasar de
    `LIMITE_CARTA_POR_OPERADOR` por minuto, antes de leer nada del restaurante."""
    espera = carta_por_operador.intentar(str(usuario.id))
    if espera is not None:
        raise _limitada(espera)


async def contar_pase(usuario: Usuario = Depends(operador_actual)) -> None:
    """Dependencia de «Usar este teléfono»: 429 al pasar de `LIMITE_PASES_POR_OPERADOR` por
    minuto, antes de leer nada del restaurante."""
    espera = pases_por_operador.intentar(str(usuario.id))
    if espera is not None:
        raise _limitada(espera)


__all__ = [
    "MiddlewareLimitesAdmin",
    "contar_carta",
    "contar_liberadas",
    "contar_pase",
    "contar_pin",
    "contar_resumen",
    "vaciar",
]
