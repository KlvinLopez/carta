"""Personal (mesero y capitán): `/api/v1/op/*`, cookie `carta_personal` (ADR-013). Fase 3.

`aparato.py` tiene el código del aparato sin autorizar (T-3.27); `piso.py` tiene las de T-3.4 (piso, comandas, llamadas), `mesa.py` las de T-3.11 (ciclo,
entrada y correcciones), `llave.py` «Dar entrada» (T-4.23, Spec 004) y `avisos.py` los avisos de cada
aparato (T-4.70); `contrato.py`, la definición y el permiso de cada acción. Toda ruta cuenta en el límite de tasa de
`/op` y tiene tope de cuerpo antes de leerlo (`limites.RutaOp`).
"""

from fastapi import APIRouter, Depends

from app.api.operacion import aparato, avisos, llave, mesa, piso
from app.api.operacion.dependencias import aparato_autorizado
from app.schemas.comun import errores

# Como en las demás audiencias: el 422 sale con la envoltura, nunca el `HTTPValidationError`.
# 400 (cuerpo que no es JSON), 403 (aparato no autorizado u origen no permitido) y 429 (límite
# de `/op`) los puede dar cualquier ruta antes de llegar a su lógica. Quedan declarados de más en
# las `GET` sin cuerpo (no hay JSON que malformar para el 400) y en `GET /op/aparatos/codigo`
# (no pasa por el aparato): se acepta así a propósito, por no repetirlos ruta por ruta.
router = APIRouter(tags=["personal"], responses=errores(400, 403, 422, 429))
# T-3.27 (ADR-019): todo `/op` exige un aparato autorizado **antes** que la cookie de la
# persona, salvo las cuatro de `aparato.py`, que es cómo se consigue: pedir y consultar el código, y
# mirar y canjear el enlace de «Usar este teléfono» (T-4.64). Tampoco lo pide el acuse de un aviso
# (T-4.70): lo manda el worker, también con la sesión terminada, y lleva firmado quién lo enseñó.
CON_APARATO = [Depends(aparato_autorizado)]
router.include_router(aparato.router)
router.include_router(avisos.router_sin_sesion)
router.include_router(piso.router, dependencies=CON_APARATO)
router.include_router(mesa.router, dependencies=CON_APARATO)
router.include_router(llave.router, dependencies=CON_APARATO)
router.include_router(avisos.router, dependencies=CON_APARATO)

__all__ = ["router"]
