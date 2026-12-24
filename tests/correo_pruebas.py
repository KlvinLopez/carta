"""Correos de prueba (T-4.58): un Resend simulado con su enviador de verdad, y un restaurante con el
correo ya comprobado.

**Un restaurante de prueba que deba recibir un correo lo lleva comprobado:**
`fabrica_restaurante(**comprobado("a@x.example"))`. Con `email=` a secas no le llega nada, como en
producción.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.services.alertas import EnviadorResend
from app.services.correo_comprobado import Mandador, huellas

LLAVE = "re_" + "de_mentira"
REMITENTE = "Carta <avisos@carta.example>"
_ENLACE = re.compile(r"https://\S+/admin/correo#(\S+)")

Respuesta = Callable[[httpx.Request], httpx.Response]


def comprobado(correo: str | None) -> dict[str, Any]:
    """Los valores de un restaurante con ese correo confirmado con el botón."""
    suyas = huellas(correo)
    return {"email": correo, "correo_comprobado_huella": suyas and suyas.exacta}


@dataclass
class Recibido:
    para: str
    clave: str
    cuerpo: dict[str, Any]

    @property
    def pase(self) -> str:
        encontrado = _ENLACE.search(self.cuerpo["text"])
        assert encontrado, self.cuerpo["text"]
        return encontrado[1]


@dataclass
class Resend:
    """Acepta todo. `fallas` contesta los siguientes, en orden; `llegaron` es lo que recibió, también lo
    que contestó mal."""

    llegaron: list[Recibido] = field(default_factory=list)
    fallas: list[Respuesta] = field(default_factory=list)
    ahora: float = 1000.0

    def _contestar(self, p: httpx.Request) -> httpx.Response:
        cuerpo = json.loads(p.content)
        self.llegaron.append(Recibido(cuerpo["to"][0], p.headers["Idempotency-Key"], cuerpo))
        if self.fallas:
            return self.fallas.pop(0)(p)
        return httpx.Response(200, json={"id": "1"})

    @property
    def enviador(self) -> EnviadorResend:
        cliente = httpx.AsyncClient(transport=httpx.MockTransport(self._contestar))
        return EnviadorResend(LLAVE, REMITENTE, cliente=cliente)

    def mandador(self) -> Mandador:
        """Con un reloj que avanza un minuto en cada consulta: el freno por minuto no estorba."""

        def reloj() -> float:
            self.ahora += 61
            return self.ahora

        return Mandador(self.enviador, reloj=reloj)

    def a(self) -> list[str]:
        return [r.para for r in self.llegaron]


def contesta(estado: int, **kw: Any) -> Respuesta:
    return lambda _p: httpx.Response(estado, **kw)


def sin_conexion(_p: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("sin red hacia alguien@x.example")


def colgado(_p: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("se colgó con alguien@x.example")
