"""Límites de tasa y origen de las peticiones del personal (T-3.4, 04_API_Spec §1.5, AC-26.2).
En la memoria de cada worker, como los del comensal (`app.api.publico.limites`): con N
workers, hasta N × el nominal.

| Qué | Cubo | Límite |
|---|---|---|
| Petición a `/op` con cookie del personal válida (firma) | la persona | 600 por minuto |
| ídem | además, la IP (techo) | `LIMITE_TECHO_POR_IP` por minuto |
| Petición a `/op` sin cookie válida, o desde el cubo `DIRECTO` | la IP | 600 por minuto |
| `POST /op/entrar`, antes de leer el cuerpo | la IP | `LIMITE_ENTRAR_POR_IP` por minuto |
| Fallos de PIN | restaurante + IP | 5 por minuto (AC-26.2) |
| Intentos de PIN en vuelo a la vez | restaurante + IP | `MAX_EN_VUELO_POR_DIRECCION` |
| Fallos de PIN | restaurante | `LIMITE_FALLOS_POR_RESTAURANTE` por minuto |
| Avisos de prueba (T-4.70) | el aparato | `PRUEBAS_POR_HORA` por hora |

Como en el comensal (fila de T-2.3 en 04 §11), con cookie válida se cuenta por persona: todo
el personal de un restaurante sale por la misma IP del local y cada aviso hace que cada
teléfono lea `/op/mesas` y `/op/comandas`. Como cualquier cookie firmada (también una revocada
o de un restaurante desechable) saca del cubo por IP, la IP conserva un techo (revisión de
T-3.4, B6), y desde el cubo `DIRECTO` (sin la cabecera del borde) se cuenta siempre por IP.

Los fallos de PIN se comprueban **antes** del hash y se anotan al fallar; los intentos en
vuelo de una dirección tienen su propio tope. Un cambio de turno de
hasta `MAX_EN_VUELO_POR_DIRECCION` personas entrando a la vez desde el wifi del local no recibe
429 (revisión de T-3.4, C2); la carrera sobre una misma persona la frena la base
(`comanda._reservar_intento`).

**Origen** (revisión de T-3.4, B3): las escrituras pasan por `app.api.origen.comprobar_origen`
(403 `ORIGEN_NO_PERMITIDO` antes de leer nada), la misma guarda que el comensal (T-4.1).
"""

from __future__ import annotations

import math
import time
from collections import Counter, OrderedDict, deque
from collections.abc import Callable, Coroutine
from typing import Any
from uuid import UUID

from fastapi import Request, Response
from fastapi.routing import APIRoute

from app.api.admin.subidas import ruta_con_tope
from app.api.contrato import PLAZO_CUERPO, TOPE_CUERPO
from app.api.origen import METODOS_SEGUROS, comprobar_origen
from app.api.publico.limites import (
    DIRECTO,
    MAX_CLAVES,
    VENTANA_SEGUNDOS,
    VentanaMovil,
    demasiadas,
    ip_de_peticion,
)
from app.core.errores import ErrorCarta
from app.core.seguridad import credencial_personal_opcional
from app.services import avisos
from app.services.comanda import demasiados_intentos
from app.services.telefonos_comun import PRUEBAS_POR_HORA

LIMITE_POR_PERSONA = 600  # 04_API_Spec §1.5
LIMITE_POR_IP = 600  # 04_API_Spec §1.5
# [supuesto] Techo por IP con cookie válida: 10 veces el de una persona (B6).
LIMITE_TECHO_POR_IP = 10 * LIMITE_POR_PERSONA
# [supuesto] Intentos de entrar por IP y minuto, a cualquier restaurante: un cambio de turno
# grande desde una sola IP cabe; quien prueba PIN en muchos restaurantes, no.
LIMITE_ENTRAR_POR_IP = 30
LIMITE_FALLOS_POR_DIRECCION = 5  # AC-26.2: por restaurante y dirección
# [supuesto] Un cambio de turno de hasta 10 personas en la misma red a la vez (C2).
MAX_EN_VUELO_POR_DIRECCION = 10
# [supuesto] Fallos por restaurante desde todas las IP: frena a quien reparte el ataque entre
# muchas direcciones (los fallos de cada persona ya los frena su bloqueo progresivo).
LIMITE_FALLOS_POR_RESTAURANTE = 30
# Por aparato y no en su suscripción: quitar los avisos y activarlos otra vez no la pone en cero.
VENTANA_DE_PRUEBAS_S = 3600.0


class VentanaDeFallos:
    """Fallos por clave en cualquier ventana de `ventana` segundos. `espera(clave, extra)`
    dice cuánto esperar si los fallos más `extra` (los en vuelo) ya llegan a `limite`."""

    def __init__(
        self,
        limite: int,
        ventana: float = VENTANA_SEGUNDOS,
        *,
        max_claves: int = MAX_CLAVES,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limite = limite
        self.ventana = ventana
        self.max_claves = max_claves
        self.reloj = reloj
        self._marcas: OrderedDict[str, deque[float]] = OrderedDict()

    def vaciar(self) -> None:
        self._marcas.clear()

    def _vigentes(self, clave: str) -> deque[float]:
        marcas = self._marcas.get(clave)
        if marcas is None:
            return deque()
        ahora = self.reloj()
        while marcas and marcas[0] <= ahora - self.ventana:
            marcas.popleft()
        if not marcas:
            del self._marcas[clave]
        return marcas

    def espera(self, clave: str, extra: int = 0) -> float | None:
        marcas = self._vigentes(clave)
        if len(marcas) + extra < self.limite:
            return None
        if not marcas:  # sólo los en vuelo llenan el tope: en cuanto terminen
            return 1.0
        return max(marcas[0] + self.ventana - self.reloj(), 0.001)

    def anotar(self, clave: str) -> None:
        marcas = self._vigentes(clave)
        marcas.append(self.reloj())
        self._marcas[clave] = marcas
        self._marcas.move_to_end(clave)
        while len(self._marcas) > self.max_claves:
            self._marcas.popitem(last=False)


por_persona = VentanaMovil(LIMITE_POR_PERSONA)
por_ip = VentanaMovil(LIMITE_POR_IP)
techo_por_ip = VentanaMovil(LIMITE_TECHO_POR_IP)
entrar_por_ip = VentanaMovil(LIMITE_ENTRAR_POR_IP)
fallos_por_direccion = VentanaDeFallos(LIMITE_FALLOS_POR_DIRECCION)
fallos_por_restaurante = VentanaDeFallos(LIMITE_FALLOS_POR_RESTAURANTE)
pruebas_de_aviso = VentanaMovil(PRUEBAS_POR_HORA, VENTANA_DE_PRUEBAS_S)
en_vuelo: Counter[str] = Counter()


def vaciar() -> None:
    """Olvida todas las cuentas de este worker (pruebas)."""
    for ventana in (por_persona, por_ip, techo_por_ip, entrar_por_ip, pruebas_de_aviso):
        ventana.vaciar()
    fallos_por_direccion.vaciar()
    fallos_por_restaurante.vaciar()
    en_vuelo.clear()


def contar(request: Request, *, entrar: bool = False) -> None:
    """Cuenta la petición antes de leer el cuerpo; 429 con `Retry-After` al pasarse."""
    ip = ip_de_peticion(request)
    credencial = None if entrar or ip == DIRECTO else credencial_personal_opcional(request)
    if credencial is not None:
        espera = techo_por_ip.intentar(ip)
        if espera is None:
            # Persona **y** autorización del aparato (`apa`, T-4.15): una cookie de un aparato
            # dado de baja (firma válida 12 h) sólo gasta el cubo de esa sesión muerta, no el de
            # la persona en su aparato nuevo (AC-41.5, AC-41.13; 04_API_Spec §1.5).
            espera = por_persona.intentar(f"{credencial.personal_id}:{credencial.aparato_id}")
    else:
        espera = por_ip.intentar(ip)
    if espera is None and entrar:
        espera = entrar_por_ip.intentar(ip)
    if espera is not None:
        raise demasiadas(espera)


def contar_prueba_de_aviso(aparato_id: UUID) -> None:
    """Un aviso de prueba que pide este aparato; 429 con `Retry-After` al pasarse. Los demás aparatos del
    restaurante siguen teniendo los suyos."""
    espera = pruebas_de_aviso.intentar(str(aparato_id))
    if espera is not None:
        raise ErrorCarta(
            "DEMASIADOS_INTENTOS",
            "Ya mandaste muchos avisos de prueba. Espera un rato.",
            429,
            cabeceras={"Retry-After": str(max(1, math.ceil(espera)))},
        )


class TopesDeEntrada:
    """Los topes de fallos de PIN de una petición (`comanda.Topes`)."""

    def __init__(self, ip: str) -> None:
        self.ip = ip

    def _direccion(self, restaurante_id: UUID) -> str:
        return f"{restaurante_id}:{self.ip}"

    def reservar(self, restaurante_id: UUID) -> None:
        direccion = self._direccion(restaurante_id)
        vuelo = en_vuelo[direccion]
        espera = fallos_por_direccion.espera(direccion)
        if espera is None and vuelo >= MAX_EN_VUELO_POR_DIRECCION:
            espera = 1.0
        if espera is None:
            espera = fallos_por_restaurante.espera(str(restaurante_id))
        if espera is not None:
            raise demasiados_intentos(espera)
        en_vuelo[direccion] += 1

    def soltar(self, restaurante_id: UUID, *, fallo: bool) -> None:
        direccion = self._direccion(restaurante_id)
        en_vuelo[direccion] -= 1
        if en_vuelo[direccion] <= 0:
            del en_vuelo[direccion]
        if fallo:
            fallos_por_direccion.anotar(direccion)
            fallos_por_restaurante.anotar(str(restaurante_id))


_RutaConTope: type[APIRoute] = ruta_con_tope(TOPE_CUERPO, PLAZO_CUERPO)


class RutaOp(_RutaConTope):  # type: ignore[misc,valid-type]
    """Toda ruta de `/op`: cuenta en su cubo, comprueba el origen de las escrituras y después
    el tope del cuerpo (16 KiB, 10 s)."""

    entrar = False

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        con_tope = super().get_route_handler()
        entrar = self.entrar

        async def manejador(request: Request) -> Response:
            contar(request, entrar=entrar)
            comprobar_origen(request)
            respuesta = await con_tope(request)
            if request.method not in METODOS_SEGUROS:
                # Lo que escribió esta persona lo ve ya su siguiente lectura en este worker,
                # aunque el `NOTIFY` todavía no haya llegado a su escucha (memoria del piso, T-4.4).
                credencial = credencial_personal_opcional(request)
                if credencial is not None:
                    avisos.memoria_piso.invalidar(credencial.restaurante_id)
            return respuesta

        return manejador


class RutaEntrarOp(RutaOp):
    """`POST /op/entrar`: siempre por IP y, además, en el tope de intentos por IP."""

    entrar = True


__all__ = ["RutaEntrarOp", "RutaOp", "TopesDeEntrada", "comprobar_origen", "contar", "vaciar"]
