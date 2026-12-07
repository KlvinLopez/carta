"""Personal (mesero y capitán): `/api/v1/op/*`, cookie `carta_personal` (ADR-013). Fase 3.

`piso.py` tiene las rutas reales (T-3.4); `contrato.py`, las que T-3.11 todavía no implementa
(responden 404 tras la autenticación del personal). Toda ruta cuenta en el límite de tasa de
`/op` y tiene tope de cuerpo antes de leerlo (`limites.RutaOp`).
"""

from fastapi import APIRouter

from app.api.operacion import contrato, piso
from app.schemas.comun import errores

# Como en las demás audiencias: el 422 sale con la envoltura, nunca el `HTTPValidationError`.
router = APIRouter(tags=["personal"], responses=errores(422))
router.include_router(piso.router)
router.include_router(contrato.router)

__all__ = ["router"]
