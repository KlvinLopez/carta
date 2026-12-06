"""Rutas de contrato del comensal de la Fase 3 (T-3.0; ver `app/api/contrato.py`).

Todas pasan por `RutaComensal` (límite de tasa y tope del cuerpo) y exigen la cookie del invitado: sin ella, 401; con
ella, el 404 de una ruta que todavía no existe. Cada tarea borra aquí lo que implementa.
"""

from fastapi import APIRouter

from app.api.contrato import RutaDeContrato, registrar
from app.api.publico.tope import RutaComensal
from app.core.seguridad import invitado_actual

# Las rutas de mi cuenta (T-3.8) ya están en `cuenta.py`: no queda ninguna con cookie.
CON_COOKIE: list[RutaDeContrato] = []

SIN_COOKIE: list[RutaDeContrato] = []  # `GET /solicitud` ya la implementó T-3.10

router = APIRouter(route_class=RutaComensal)
registrar(router, CON_COOKIE, dependencias=[invitado_actual])
registrar(router, SIN_COOKIE)

RUTAS = [*CON_COOKIE, *SIN_COOKIE]
