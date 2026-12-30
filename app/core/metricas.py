"""Métricas básicas de la API en la memoria de cada worker (T-4.2, 05 §5).

Peticiones por método, ruta (la plantilla: `/api/v1/p/menu/{slug}`, nunca el valor) y estado, y
latencias p50, p95 y p99 por método y ruta, sobre una ventana móvil de 5 minutos (diez
rebanadas de 30 s). Sin Redis ni base (CLAUDE.md): **cada worker cuenta lo suyo**, así que
`GET /metrics` responde por el worker que atendió la petición e incluye su `worker` (pid) y cuánto
lleva vivo; con dos workers dos lecturas seguidas pueden dar cifras distintas, y el total del
servicio es la suma de los workers.

Los percentiles salen de un histograma de cajones que crecen 10 % (de 0.1 ms a unas 5 h): el
valor que se informa es el borde alto del cajón, así que el error es de hasta +10 % y nunca
subestima. La memoria es acotada: como mucho `MAX_CLAVES` combinaciones de método, ruta y estado
por rebanada; las demás cuentan como `otras`.

Los avisos de comandas sin atender (T-4.61) se cuentan **desde que el worker nació**, sin ventana: son unos
cuantos por hora. Cuentan envíos, no personas, y nunca dicen de quién. Los envía el worker que revisa y los
confirma el que recibe el acuse, así que se suman los de todos.
"""

from __future__ import annotations

import math
import os
import time
from collections import deque
from typing import Any, Literal

VENTANA_SEGUNDOS = 300.0
REBANADA_SEGUNDOS = 30.0
MAX_CLAVES = 400
# Cupo aparte para los 5xx: 582 peticiones a rutas reales con 405 llenan las 400 claves de una
# rebanada y un 500 de verdad caería en `otras`, justo lo que la lectura necesita ver.
RESERVA_5XX = 100
FACTOR = 1.1
BASE_MS = 0.1
MAX_CAJON = 200  # BASE_MS * FACTOR ** 200 ≈ 5 h: cubre las líneas de avisos de 10 a 12 min y cualquier plazo
CLAVE_OTRAS = ("otras", "otras", 0)
CLAVE_OTRAS_5XX = ("otras", "otras", 599)
# `SONDA` no es un método HTTP: son las comprobaciones propias del servidor (almacén, T-4.2).
METODOS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "SONDA", "SSE"})

_LN_FACTOR = math.log(FACTOR)


def cajon_de(latencia_ms: float) -> int:
    if latencia_ms <= BASE_MS:
        return 0
    return min(MAX_CAJON, math.ceil(math.log(latencia_ms / BASE_MS) / _LN_FACTOR))


def borde_alto(cajon: int) -> float:
    return BASE_MS * FACTOR**cajon


class _Rebanada:
    __slots__ = ("claves_5xx", "cuentas", "inicio", "latencias")

    def __init__(self, inicio: float) -> None:
        self.inicio = inicio
        self.cuentas: dict[tuple[str, str, int], int] = {}
        self.claves_5xx = 0  # cuántas de `cuentas` son 5xx (cupo aparte, `RESERVA_5XX`)
        self.latencias: dict[tuple[str, str], dict[int, int]] = {}


class Metricas:
    def __init__(self, reloj: Any = time.monotonic) -> None:
        self._reloj = reloj
        self._avisos: dict[str, dict[str, int]] = {
            "personal": {"enviadas": 0, "confirmadas": 0},
            "dueno": {"enviadas": 0, "confirmadas": 0, "por_correo": 0},
        }
        self._rebanadas: deque[_Rebanada] = deque()
        self._nacio = reloj()

    def _rebanada(self, ahora: float) -> _Rebanada:
        while self._rebanadas and ahora - self._rebanadas[0].inicio >= VENTANA_SEGUNDOS:
            self._rebanadas.popleft()
        if not self._rebanadas or ahora - self._rebanadas[-1].inicio >= REBANADA_SEGUNDOS:
            self._rebanadas.append(_Rebanada(ahora))
        return self._rebanadas[-1]

    def registrar(
        self, metodo: str, ruta: str, estado: int, latencia_ms: float, *, sse: bool = False
    ) -> None:
        """Una petición terminada. Nunca lanza: una métrica no tumba una petición.

        Una línea de avisos (`sse`, vive unos 10 min) se cuenta como petición, pero su duración va
        aparte (método `SSE`): mezclada con las lecturas de milisegundos arrastraría el p95 de su
        ruta a minutos."""
        try:
            metodo = metodo if metodo in METODOS else "OTRO"
            rebanada = self._rebanada(self._reloj())
            clave = (metodo, ruta, estado)
            if clave not in rebanada.cuentas:
                if estado >= 500:
                    if rebanada.claves_5xx >= RESERVA_5XX:
                        clave = CLAVE_OTRAS_5XX
                    if clave not in rebanada.cuentas:
                        rebanada.claves_5xx += 1
                elif len(rebanada.cuentas) - rebanada.claves_5xx >= MAX_CLAVES:
                    clave = CLAVE_OTRAS
            rebanada.cuentas[clave] = rebanada.cuentas.get(clave, 0) + 1
            cajones = rebanada.latencias.setdefault(("SSE" if sse else clave[0], clave[1]), {})
            cajon = cajon_de(latencia_ms)
            cajones[cajon] = cajones.get(cajon, 0) + 1
        except Exception:  # pragma: no cover - defensivo
            return

    def contar_avisos(
        self,
        de: Literal["personal", "dueno"],
        que: Literal["enviadas", "confirmadas", "por_correo"],
        n: int = 1,
    ) -> None:
        """`enviadas`: las que aceptó el servicio, que no quiere decir que alguien las vio. `confirmadas`: las
        que un teléfono enseñó. `por_correo`: correos que aceptó Resend."""
        self._avisos[de][que] += n

    def instantanea(self) -> dict[str, Any]:
        ahora = self._reloj()
        self._rebanada(ahora)  # vence las rebanadas que ya salieron de la ventana
        cuentas: dict[tuple[str, str, int], int] = {}
        latencias: dict[tuple[str, str], dict[int, int]] = {}
        for rebanada in self._rebanadas:
            for clave, n in rebanada.cuentas.items():
                cuentas[clave] = cuentas.get(clave, 0) + n
            for ruta, cajones in rebanada.latencias.items():
                total = latencias.setdefault(ruta, {})
                for cajon, n in cajones.items():
                    total[cajon] = total.get(cajon, 0) + n
        return {
            "ventana_s": int(VENTANA_SEGUNDOS),
            "vivo_s": int(min(ahora - self._nacio, VENTANA_SEGUNDOS)),
            "worker": os.getpid(),
            "avisos": {de: dict(cuentas) for de, cuentas in self._avisos.items()},
            "peticiones": [
                {"metodo": m, "ruta": r, "estado": e, "n": n}
                for (m, r, e), n in sorted(cuentas.items())
            ],
            "latencias": [
                {"metodo": m, "ruta": r, "n": sum(c.values()), **_percentiles(c)}
                for (m, r), c in sorted(latencias.items())
            ],
        }


def _percentiles(cajones: dict[int, int]) -> dict[str, float]:
    total = sum(cajones.values())
    resultado: dict[str, float] = {}
    for nombre, q in (("p50_ms", 0.50), ("p95_ms", 0.95), ("p99_ms", 0.99)):
        objetivo = math.ceil(total * q)
        acumulado = 0
        for cajon in sorted(cajones):
            acumulado += cajones[cajon]
            if acumulado >= objetivo:
                resultado[nombre] = round(borde_alto(cajon), 2)
                break
    return resultado


# Una por proceso, como `app.services.cache_menu`.
metricas = Metricas()
