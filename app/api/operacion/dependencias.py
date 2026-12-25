"""Dependencias del personal (T-3.4): quién opera, a partir de la cookie `carta_personal`.

- `aparato_autorizado` (T-3.27, ADR-019): **toda** ruta de `/op` salvo las cuatro que sirven para
  conseguirla (`aparato.py`: el código y el enlace) y el acuse de un aviso (`avisos.py`) la exige, antes que la cookie de la persona
  (dependencia del `include_router` en `app/api/operacion/__init__.py`). Un aparato sin autorizar, vencido, dado de baja o de otro
  restaurante recibe **el mismo** 403 `APARATO_NO_AUTORIZADO` (`aparatos.rechazo`), sin
  cookies en la respuesta. «De este restaurante» lo comprueban `personal_actual` (contra el
  restaurante de la cookie de la persona) y las rutas por `slug` (`/personal/{slug}`, `entrar`).
  La cookie de la persona sólo vale con **la misma autorización** del aparato con la que se
  emitió (`apa` del token, AC-41.13, T-4.15): si no, 401 `SESION_REVOCADA` y el PIN otra vez.

- `personal_actual`: verifica la firma (401 sin cookie o con una mala) y **consulta la base en
  cada petición** (03 §2.1): persona activa de su restaurante, restaurante activo y cookie
  emitida en o después de `sesiones_desde` (AC-26.3). El rol sale de la fila.
- `permiso_requerido(permiso)`: la acción pasa por el punto único de permisos
  (`app.services.permisos.puede`, T-3.13); sin permiso, el 404 de una ruta que no existe
  (ADR-013, AC-36.3).
- `liberar_permitido`: liberar con cargos sin pagar exige `liberar_con_cargos` (el permiso
  depende del cuerpo; FastAPI comparte el `cuerpo` con la ruta, sin cambiar el contrato).

**Orden real de las comprobaciones** (medido en T-3.27 con FastAPI 0.167): límites y tope del
cuerpo (`RutaOp`, 429 y 413) → origen (403 `ORIGEN_NO_PERMITIDO`) → lectura del JSON (422
`PAYLOAD_INVALIDO` si no se puede decodificar: FastAPI lee el cuerpo antes de resolver
cualquier dependencia) → **aparato** (403 `APARATO_NO_AUTORIZADO`) → cookie de la persona
(`personal_actual`, 401) → **permiso** (404) → ids de la ruta y esquema del cuerpo (422). Un
método equivocado da 405 con `Allow` antes de todo. Ninguno de los que van antes del aparato
entrega datos del restaurante ni toca un PIN.
El 404 del permiso esconde que **falta el permiso**, no que la ruta exista: `/openapi.json` es
público, y el 405, el 413 y el 422 de un JSON mal formado tampoco la esconden (aceptado). En
`liberar_permitido` el cuerpo se valida antes del permiso (lo necesita para leer
`con_cargos`): un cuerpo con otra forma da 422 aunque falte el permiso.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import replace

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico.limites import ip_de_peticion, red_confiable
from app.core import observabilidad
from app.core.errores import ErrorCarta
from app.core.seguridad import (
    credencial_aparato_de_peticion,
    token_personal_de_peticion,
    verificar_token_personal,
)
from app.db import get_db_session
from app.schemas.personal_op import LiberarMesa
from app.services import aparatos, comanda, permisos
from app.services.aparatos import AparatoVigente
from app.services.comanda import PersonaActual


async def aparato_autorizado(
    request: Request, sesion: AsyncSession = Depends(get_db_session)
) -> AparatoVigente:
    """El aparato de la cookie `carta_aparato`, si sigue autorizado (en algún restaurante). La
    red de la petición (sólo con una IP confiable) sirve al conteo de AC-42.25 (T-4.22)."""
    cubo = ip_de_peticion(request)
    vigente = await aparatos.comprobar(
        sesion, credencial_aparato_de_peticion(request), red=red_confiable(cubo)
    )
    # El restaurante de la autorización del aparato (no el de la ruta): la línea de acceso y Sentry.
    observabilidad.etiquetar_restaurante(vigente.restaurante_id)
    return vigente


async def personal_actual(
    request: Request,
    aparato: AparatoVigente = Depends(aparato_autorizado),
    sesion: AsyncSession = Depends(get_db_session),
) -> PersonaActual:
    token = token_personal_de_peticion(request)
    if token is None:
        raise ErrorCarta("SIN_CREDENCIAL", "Entra con tu nombre y tu PIN.", 401)
    credencial = verificar_token_personal(token)
    if credencial.restaurante_id != aparato.restaurante_id:
        # Una cookie de otro restaurante en este aparato: para ese restaurante el aparato no
        # está autorizado (AC-41.9), con el mismo rechazo.
        raise aparatos.rechazo()
    if credencial.aparato_id != aparato.id:
        # Emitida con otra autorización (AC-41.13, T-4.15): el aparato se dio de baja, venció o
        # se autorizó en otro restaurante y lo volvieron a autorizar. El aparato vale; la
        # sesión de la persona no, para siempre: el PIN otra vez (401, como un PIN reasignado).
        raise comanda.sesion_revocada()
    persona = await comanda.persona_actual(sesion, credencial)
    observabilidad.etiquetar_restaurante(persona.restaurante_id)
    return replace(persona, aparato_id=aparato.id)


def permiso_requerido(permiso: str) -> Callable[..., Awaitable[PersonaActual]]:
    """Dependencia de una ruta de `/op` que exige `permiso` (Spec 001 §5)."""
    if permiso not in permisos.PERMISOS:
        raise ValueError(f"Permiso desconocido: {permiso!r}")

    async def con_permiso(
        persona: PersonaActual = Depends(personal_actual),
        sesion: AsyncSession = Depends(get_db_session),
    ) -> PersonaActual:
        await permisos.exigir(sesion, persona, permiso)
        return persona

    con_permiso.permiso = permiso  # type: ignore[attr-defined]
    return con_permiso


async def liberar_permitido(
    cuerpo: LiberarMesa,
    persona: PersonaActual = Depends(personal_actual),
    sesion: AsyncSession = Depends(get_db_session),
) -> PersonaActual:
    """Liberar sin cargos lo hace todo el personal; con cargos sin pagar, sólo quien tiene
    `liberar_con_cargos` (AC-29.12, AC-36.3): el dueño y, si él lo encendió en su panel, el
    capitán (AC-36.8). `ciclo.liberar` lo vuelve a leer con la mesa ya tomada."""
    if cuerpo.con_cargos:
        await permisos.exigir(sesion, persona, "liberar_con_cargos")
    return persona


liberar_permitido.permiso = "liberar_con_cargos"  # type: ignore[attr-defined]
