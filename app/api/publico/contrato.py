"""Rutas de contrato del comensal de la Fase 3 (T-3.0; ver `app/api/contrato.py`).

Todas pasan por `RutaComensal` (límite de tasa y tope del cuerpo) y exigen la cookie del invitado: sin ella, 401; con
ella, el 404 de una ruta que todavía no existe. Cada tarea borra aquí lo que implementa.
"""

from fastapi import APIRouter

from app.api.contrato import RutaDeContrato, registrar
from app.api.publico.tope import RutaComensal
from app.core.seguridad import invitado_actual
from app.schemas.sesion import NoLoConozcoRespuesta

# La llave de la mesa (contrato de T-4.22 para T-4.23, Spec 004): «No lo conozco» y sacar entre
# dos (lectura 5): el primero avisa al personal y pregunta a la mesa; el segundo confirma.
CON_COOKIE: list[RutaDeContrato] = [
    RutaDeContrato(
        "post",
        "/miembros/{miembro_id}/no-lo-conozco",
        "T-4.23",
        "«No lo conozco»: avisa al personal y pregunta a los demás; el segundo que lo confirma "
        "lo saca, si no responde por nada (AC-42.16, AC-42.17)",
        respuesta=NoLoConozcoRespuesta,
        estado=200,
        errores=(401, 403, 404, 409, 410),
    ),
]

SIN_COOKIE: list[RutaDeContrato] = []  # `GET /solicitud` ya la implementó T-3.10

router = APIRouter(route_class=RutaComensal)
registrar(router, CON_COOKIE, dependencias=[invitado_actual])
registrar(router, SIN_COOKIE)

RUTAS = [*CON_COOKIE, *SIN_COOKIE]
