"""Límites de tasa del personal (T-3.4, 04_API_Spec §1.5, AC-26.2). En la memoria de cada
worker, como los del comensal (`app.api.publico.limites`): con N workers, hasta N × el nominal.

| Qué | Cubo | Límite |
|---|---|---|
| Toda petición a `/op` con cookie del personal válida (firma) | la persona | 600 por minuto |
| Toda petición a `/op` sin cookie válida | la IP | 600 por minuto |
| `POST /op/entrar`, antes de leer el cuerpo | la IP | `LIMITE_ENTRAR_POR_IP` por minuto |
| Intentos fallidos de PIN | restaurante + IP | 5 por minuto (AC-26.2) |
| Intentos fallidos de PIN | restaurante | `LIMITE_FALLOS_POR_RESTAURANTE` por minuto |

Como en el comensal (fila de T-2.3 en 04 §11), con cookie válida no se cuenta por IP: todo el
personal de un restaurante sale por la misma IP del local y cada aviso hace que cada teléfono
lea `/op/mesas` y `/op/comandas`. Las dos ventanas de fallos se comprueban **antes** del hash:
`reservar` anota el intento (dos intentos simultáneos no se cuelan mientras el primero
calcula) y `devolver` lo quita si el PIN fue bueno, así que sólo cuentan los fallos y un cambio
de turno con ocho personas entrando a la vez desde el wifi del local no choca con el tope.
"""

from __future__ import annotations

import time
from collections import OrderedDict, deque
from collections.abc import Callable, Coroutine
from typing import Any
from uuid import UUID

from fastapi import Request, Response
from fastapi.routing import APIRoute

from app.api.admin.subidas import ruta_con_tope
from app.api.contrato import PLAZO_CUERPO, TOPE_CUERPO
from app.api.publico.limites import (
    MAX_CLAVES,
    VENTANA_SEGUNDOS,
    VentanaMovil,
    demasiadas,
    ip_de_peticion,
)
from app.core.seguridad import credencial_personal_opcional
from app.services.comanda import demasiados_intentos

LIMITE_POR_PERSONA = 600  # 04_API_Spec §1.5
LIMITE_POR_IP = 600  # 04_API_Spec §1.5
# [supuesto] Intentos de entrar por IP y minuto, a cualquier restaurante: un cambio de turno
# grande desde una sola IP cabe; quien prueba PIN en muchos restaurantes, no.
LIMITE_ENTRAR_POR_IP = 30
LIMITE_FALLOS_POR_DIRECCION = 5  # AC-26.2: por restaurante y dirección
# [supuesto] Fallos por restaurante desde todas las IP: frena a quien reparte el ataque entre
# muchas direcciones (los fallos de cada persona ya los frena su bloqueo progresivo).
LIMITE_FALLOS_POR_RESTAURANTE = 30


class VentanaDeIntentos:
    """`limite` intentos por clave en cualquier ventana de `ventana` segundos. `reservar`
    anota uno o dice cuánto esperar; `devolver` quita el último anotado de esa clave."""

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

    def reservar(self, clave: str) -> float | None:
        ahora = self.reloj()
        marcas = self._marcas.get(clave) or deque()
        while marcas and marcas[0] <= ahora - self.ventana:
            marcas.popleft()
        if len(marcas) >= self.limite:
            return max(marcas[0] + self.ventana - ahora, 0.001)
        marcas.append(ahora)
        self._marcas[clave] = marcas
        self._marcas.move_to_end(clave)
        while len(self._marcas) > self.max_claves:
            self._marcas.popitem(last=False)
        return None

    def devolver(self, clave: str) -> None:
        marcas = self._marcas.get(clave)
        if marcas:
            marcas.pop()
            if not marcas:
                del self._marcas[clave]


por_persona = VentanaMovil(LIMITE_POR_PERSONA)
por_ip = VentanaMovil(LIMITE_POR_IP)
entrar_por_ip = VentanaMovil(LIMITE_ENTRAR_POR_IP)
fallos_por_direccion = VentanaDeIntentos(LIMITE_FALLOS_POR_DIRECCION)
fallos_por_restaurante = VentanaDeIntentos(LIMITE_FALLOS_POR_RESTAURANTE)


def vaciar() -> None:
    """Olvida todas las cuentas de este worker (pruebas)."""
    for ventana in (por_persona, por_ip, entrar_por_ip):
        ventana.vaciar()
    fallos_por_direccion.vaciar()
    fallos_por_restaurante.vaciar()


def contar(request: Request, *, entrar: bool = False) -> None:
    """Cuenta la petición antes de leer el cuerpo; 429 con `Retry-After` al pasarse."""
    credencial = None if entrar else credencial_personal_opcional(request)
    if credencial is not None:
        espera = por_persona.intentar(str(credencial.personal_id))
    else:
        espera = por_ip.intentar(ip_de_peticion(request))
    if espera is None and entrar:
        espera = entrar_por_ip.intentar(ip_de_peticion(request))
    if espera is not None:
        raise demasiadas(espera)


class TopesDeEntrada:
    """Los topes de fallos de PIN de una petición (`comanda.Topes`)."""

    def __init__(self, ip: str) -> None:
        self.ip = ip

    def reservar(self, restaurante_id: UUID) -> None:
        direccion = f"{restaurante_id}:{self.ip}"
        espera = fallos_por_direccion.reservar(direccion)
        if espera is not None:
            raise demasiados_intentos(espera)
        espera = fallos_por_restaurante.reservar(str(restaurante_id))
        if espera is not None:
            fallos_por_direccion.devolver(direccion)
            raise demasiados_intentos(espera)

    def devolver(self, restaurante_id: UUID) -> None:
        fallos_por_direccion.devolver(f"{restaurante_id}:{self.ip}")
        fallos_por_restaurante.devolver(str(restaurante_id))


_RutaConTope: type[APIRoute] = ruta_con_tope(TOPE_CUERPO, PLAZO_CUERPO)


class RutaOp(_RutaConTope):  # type: ignore[misc,valid-type]
    """Toda ruta de `/op`: cuenta en su cubo y después el tope del cuerpo (16 KiB, 10 s)."""

    entrar = False

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        con_tope = super().get_route_handler()
        entrar = self.entrar

        async def manejador(request: Request) -> Response:
            contar(request, entrar=entrar)
            return await con_tope(request)

        return manejador


class RutaEntrarOp(RutaOp):
    """`POST /op/entrar`: siempre por IP y, además, en el tope de intentos por IP."""

    entrar = True


__all__ = ["RutaEntrarOp", "RutaOp", "TopesDeEntrada", "contar", "vaciar"]
