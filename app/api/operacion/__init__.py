"""Personal (mesero y capitán): `/api/v1/op/*`, cookie `carta_personal` (ADR-013). Fase 3.

`piso.py` tiene las de T-3.4 (piso, comandas, llamadas) y `mesa.py` las de T-3.11 (ciclo,
entrada y correcciones); `contrato.py`, la definición y el permiso de cada acción. Toda ruta cuenta en el límite de tasa de
`/op` y tiene tope de cuerpo antes de leerlo (`limites.RutaOp`).
"""

from fastapi import APIRouter

from app.api.operacion import mesa, piso
from app.schemas.comun import errores

# Como en las demás audiencias: el 422 sale con la envoltura, nunca el `HTTPValidationError`.
router = APIRouter(tags=["personal"], responses=errores(422))
router.include_router(piso.router)
router.include_router(mesa.router)

__all__ = ["router"]
