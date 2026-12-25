"""El aparato sin autorizar pide su código y pregunta si ya lo aprobaron (T-3.27, AC-41.1,
AC-41.2, AC-41.7, AC-41.8; ADR-019 punto 2).

Con las del enlace de «Usar este teléfono» y el acuse de un aviso (`avisos.py`) son las **únicas** rutas
de `/op` que no exigen un aparato autorizado (es lo que vienen a conseguir). No entregan nada del personal: ni nombres, ni
mesas, ni aceptan un PIN. Cuentan en los límites de `/op` y comprueban el origen como todas
(`RutaOp`).

- `POST /op/aparatos/codigo` crea un código de un solo uso para el restaurante del `slug` (10
  min) y pone la cookie de espera `carta_aparato_codigo`. El código sólo se ve en esta respuesta.
- `GET /op/aparatos/codigo` (cada 5 s, sólo con la pantalla visible): `pendiente`; o, durante
  10 min tras la aprobación, `autorizado` con la cookie `carta_aparato` y sin la de espera; o
  410 `CODIGO_VENCIDO`.
- `POST /op/aparatos/pase/mirar` y `/canjear`: el teléfono que abrió el enlace de «Usar este teléfono»
  del panel (T-4.64, AC-41.15 a AC-41.17). El secreto va en el cuerpo, nunca en la ruta. Mirar no cambia
  nada; canjear lo gasta y pone la cookie `carta_aparato`.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion.limites import RutaOp
from app.api.publico.limites import ip_de_peticion
from app.core import observabilidad
from app.core.seguridad import (
    borrar_cookie_codigo_aparato,
    credencial_aparato_de_peticion,
    credencial_codigo_de_peticion,
    poner_cookie_aparato,
    poner_cookie_codigo_aparato,
)
from app.db import get_db_session
from app.schemas.aparato import (
    CodigoAparatoRespuesta,
    EstadoCodigoAparato,
    PaseCanjeadoRespuesta,
    PaseMiradoRespuesta,
    PedirCodigoAparato,
    PresentarPase,
)
from app.schemas.comun import errores
from app.services import aparatos, comanda

SIN_CACHE = "private, no-store"

router = APIRouter(route_class=RutaOp)


@router.post(
    "/aparatos/codigo",
    response_model=CodigoAparatoRespuesta,
    status_code=status.HTTP_201_CREATED,
    summary="Pedir un código para que el dueño autorice este aparato",
    responses=errores(403, 404, 409, 413, 429),
)
async def pedir_codigo(
    cuerpo: PedirCodigoAparato,
    request: Request,
    response: Response,
    sesion: AsyncSession = Depends(get_db_session),
) -> CodigoAparatoRespuesta:
    """Un código de un solo uso que vence a los 10 min (AC-41.1), con la cookie de espera
    `carta_aparato_codigo` (`HttpOnly; Secure; SameSite=Strict; Path=/api/v1/op`). Pedir otro
    vence el anterior de este aparato. 404 si el restaurante no existe o está inactivo; 409
    `APARATO_YA_AUTORIZADO` si este aparato ya opera ese restaurante; 409 `DEMASIADOS_CODIGOS`
    con 3 códigos esperando desde la misma IP o 10 en el restaurante (AC-41.8: «habla con el
    dueño»)."""
    restaurante = await comanda.restaurante_por_slug(sesion, cuerpo.slug)
    nuevo = await aparatos.pedir_codigo(
        sesion,
        restaurante,
        credencial_aparato_de_peticion(request),
        credencial_codigo_de_peticion(request),
        ip_de_peticion(request),
    )
    poner_cookie_codigo_aparato(response, nuevo.credencial)
    response.headers["Cache-Control"] = SIN_CACHE
    return CodigoAparatoRespuesta(
        codigo=nuevo.codigo,
        vence_en=nuevo.vence_en,
        consulta_cada_s=aparatos.CONSULTA_CADA_S,
    )


@router.get(
    "/aparatos/codigo",
    response_model=EstadoCodigoAparato,
    summary="¿Ya aprobó el dueño este aparato? (cada 5 s, sólo con la pantalla visible)",
    responses=errores(403, 410, 429),
)
async def consultar_codigo(
    request: Request,
    response: Response,
    sesion: AsyncSession = Depends(get_db_session),
) -> EstadoCodigoAparato:
    """`pendiente` mientras el dueño no lo apruebe. Al aprobarse:
    `autorizado`, con la cookie `carta_aparato` y sin la de espera (AC-41.2); se repite igual
    durante 10 min tras la aprobación, por si la respuesta se perdió. Vencido, ya
    entregado, sin cookie de espera o con el aparato ya dado de baja: 410 `CODIGO_VENCIDO`."""
    estado = await aparatos.consultar_codigo(
        sesion, credencial_codigo_de_peticion(request), credencial_aparato_de_peticion(request)
    )
    response.headers["Cache-Control"] = SIN_CACHE
    if estado.estado == "pendiente":
        return EstadoCodigoAparato(estado="pendiente", vence_en=estado.vence_en)
    assert estado.credencial is not None
    poner_cookie_aparato(response, estado.credencial)
    borrar_cookie_codigo_aparato(response)
    return EstadoCodigoAparato.model_validate(
        {
            "estado": "autorizado",
            "restaurante": {
                "nombre": estado.restaurante_nombre,
                "slug": estado.restaurante_slug,
            },
        }
    )


async def _etiquetar(sesion: AsyncSession, pase: str) -> None:
    """El restaurante sale del pase, no del `slug` de la barra: también en un error."""
    restaurante_id = await aparatos.restaurante_del_pase(sesion, pase)
    if restaurante_id is not None:
        observabilidad.etiquetar_restaurante(restaurante_id)


@router.post(
    "/aparatos/pase/mirar",
    response_model=PaseMiradoRespuesta,
    summary="Qué restaurante autoriza el enlace de «Usar este teléfono», sin gastarlo",
    responses=errores(403, 410, 413, 429),
)
async def mirar_pase(
    cuerpo: PresentarPase,
    request: Request,
    response: Response,
    sesion: AsyncSession = Depends(get_db_session),
) -> PaseMiradoRespuesta:
    """De qué restaurante es, si este teléfono ya lo opera y en cuál otro dejaría de servir (AC-41.17). No
    cambia nada. 410 `ENLACE_NO_VALIDO` si no sirve, sin decir por qué (AC-41.16)."""
    await _etiquetar(sesion, cuerpo.pase)
    visto = await aparatos.mirar_pase(
        sesion, cuerpo.pase, cuerpo.slug, credencial_aparato_de_peticion(request)
    )
    response.headers["Cache-Control"] = SIN_CACHE
    return PaseMiradoRespuesta.model_validate(
        {
            "restaurante": {"nombre": visto.restaurante_nombre, "slug": visto.restaurante_slug},
            "ya_autorizado": visto.ya_autorizado,
            "dejara_de_servir_en": visto.dejara_de_servir_en,
        }
    )


@router.post(
    "/aparatos/pase/canjear",
    response_model=PaseCanjeadoRespuesta,
    summary="La persona dijo que sí: este teléfono queda autorizado",
    responses=errores(403, 409, 410, 413, 429),
)
async def canjear_pase(
    cuerpo: PresentarPase,
    request: Request,
    response: Response,
    sesion: AsyncSession = Depends(get_db_session),
) -> PaseCanjeadoRespuesta:
    """Gasta el enlace y pone la cookie `carta_aparato`; si el teléfono estaba autorizado en otro
    restaurante, allí deja de estarlo. Falta el PIN de siempre. 410 `ENLACE_NO_VALIDO` si no sirve; 409
    `DEMASIADOS_APARATOS` con 20 autorizados, sin gastarlo. Un teléfono que ya operaba este restaurante
    conserva su autorización y el enlace no se gasta. El código que esperaba vence. La entrega no se
    repite."""
    await _etiquetar(sesion, cuerpo.pase)
    hecho = await aparatos.canjear_pase(
        sesion,
        cuerpo.pase,
        cuerpo.slug,
        credencial_aparato_de_peticion(request),
        credencial_codigo_de_peticion(request),
    )
    if hecho.credencial is not None:
        poner_cookie_aparato(response, hecho.credencial)
        borrar_cookie_codigo_aparato(response)  # si esperaba un código, venció
    response.headers["Cache-Control"] = SIN_CACHE
    return PaseCanjeadoRespuesta.model_validate(
        {"restaurante": {"nombre": hecho.restaurante_nombre, "slug": hecho.restaurante_slug}}
    )
