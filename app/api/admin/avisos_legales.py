"""`GET /admin/restaurantes/{rid}/avisos-legales` (T-4.117, ADR-027 §7): la franja del panel.

La leen el propietario y el gerente; qué le toca a cada uno lo decide `app.services.avisos_legales`, sin
FastAPI. Aceptar los términos es de `aceptaciones.py`.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin.dependencias import operador_actual, restaurante_del_operador
from app.db import Restaurante, Usuario, get_db_session
from app.schemas.textos import AvisoDeTextos, AvisosDeTextos, bloques_de
from app.services import avisos_legales

router = APIRouter()


@router.get(
    "/restaurantes/{rid}/avisos-legales",
    response_model=AvisosDeTextos,
    summary="Lo que falta leer o aceptar de los textos legales",
)
async def ver_avisos_legales(
    restaurante: Restaurante = Depends(restaurante_del_operador),
    usuario: Usuario = Depends(operador_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> AvisosDeTextos:
    """Que falta aceptar los términos, que van a cambiar o que cambia un servicio que guarda datos del personal,
    sólo al propietario; que los datos se van a usar para algo nuevo, también al gerente."""
    suyos = await avisos_legales.de(sesion, usuario, restaurante)
    return AvisosDeTextos(
        en_revision=suyos.en_revision,
        avisos=[
            AvisoDeTextos(
                tipo=a.tipo,
                clave=a.clave,
                bloques=bloques_de(a.frase),
                acepta=a.acepta,
                pagina=a.pagina,
                pagina_aceptada=a.pagina_aceptada,
            )
            for a in suyos.avisos
        ],
    )
