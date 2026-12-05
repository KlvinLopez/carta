"""Rutas de contrato del comensal de la Fase 3 (T-3.0; ver `app/api/contrato.py`).

Todas pasan por `RutaComensal` (límite de tasa y tope del cuerpo) y exigen la cookie del invitado: sin ella, 401; con
ella, el 404 de una ruta que todavía no existe. Cada tarea borra aquí lo que implementa.
"""

from fastapi import APIRouter

from app.api.contrato import RutaDeContrato, registrar
from app.api.publico.tope import RutaComensal
from app.core.seguridad import invitado_actual
from app.schemas.ciclo import CerrarMiCuenta, CuentaComensal, PropinaDeclarada
from app.schemas.orden import LlamadaRespuesta

CON_COOKIE = [
    # T-3.3 · llamada
    RutaDeContrato(
        "post",
        "/llamar-mesero",
        "T-3.3",
        "Llama al mesero (una por minuto por sesión, `Idempotency-Key`)",
        respuesta=LlamadaRespuesta,
        estado=201,
        idempotente=True,
        errores=(401, 410),
    ),
    # T-3.8 · mi cuenta y mi propina declarada
    RutaDeContrato(
        "get",
        "/cuenta",
        "T-3.8",
        "Mi cuenta: partidas, consumo, propina declarada y total (AC-29.6)",
        respuesta=CuentaComensal,
        etag=True,
        errores=(401, 410),
    ),
    RutaDeContrato(
        "post",
        "/cuenta/cerrar",
        "T-3.8",
        "Cierro mi cuenta con mi propina declarada (AC-29.3, AC-37.5)",
        cuerpo=CerrarMiCuenta,
        respuesta=CuentaComensal,
        errores=(401, 409, 410),
    ),
    RutaDeContrato(
        "put",
        "/cuenta/propina",
        "T-3.8",
        "Cambio mi propina declarada hasta que el personal valide el pago (AC-37.8)",
        cuerpo=PropinaDeclarada,
        respuesta=CuentaComensal,
        errores=(401, 409, 410),
    ),
    RutaDeContrato(
        "post",
        "/cuenta/ya-pague",
        "T-3.8",
        "«Ya pagué»: un aviso al personal, no un pago (AC-29.7)",
        respuesta=CuentaComensal,
        errores=(401, 409, 410),
    ),
]

SIN_COOKIE: list[RutaDeContrato] = []  # `GET /solicitud` ya la implementó T-3.10

router = APIRouter(route_class=RutaComensal)
registrar(router, CON_COOKIE, dependencias=[invitado_actual])
registrar(router, SIN_COOKIE)

RUTAS = [*CON_COOKIE, *SIN_COOKIE]
