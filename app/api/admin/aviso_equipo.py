"""«El aviso que leerá tu equipo» (T-4.115, AC-49.14 y AC-49.15): el mismo aviso del personal que
enseña la pantalla del PIN, armado en el servidor con los datos del restaurante. El panel no
sustituye datos en ningún texto. De cualquier operador del restaurante; ajeno = inexistente."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response

from app.api.admin.dependencias import restaurante_del_operador
from app.core import textos_legales
from app.core.config import settings
from app.db import Restaurante
from app.schemas.personal_op import AvisoDelEquipo
from app.services.aviso_del_equipo import aviso_del_restaurante, datos_que_faltan

router = APIRouter()


@router.get(
    "/restaurantes/{rid}/aviso-del-equipo",
    response_model=AvisoDelEquipo,
    summary="El aviso de privacidad que leerá el personal",
)
async def aviso_del_equipo(
    response: Response,
    restaurante: Restaurante = Depends(restaurante_del_operador),
) -> AvisoDelEquipo:
    response.headers["Cache-Control"] = "private, no-store"
    publicados = textos_legales.publicacion(settings).publicados
    aviso = aviso_del_restaurante(
        settings,
        restaurante_id=restaurante.id,
        nombre=restaurante.nombre,
        direccion=restaurante.direccion,
        correo=restaurante.email,
    )
    return AvisoDelEquipo(
        publicados=publicados,
        en_revision=aviso is not None and aviso.en_revision,
        corto=None if aviso is None else aviso.corto,
        completo=None if aviso is None else aviso.completo,
        falta=list(datos_que_faltan(restaurante.direccion, restaurante.email))
        if publicados
        else [],
    )
