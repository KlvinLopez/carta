"""API v1: tres audiencias, tres prefijos (02_Arquitectura_v1 §5, 04_API_Spec §1.1).

`router` se monta en `/api/v1` desde `app.main`; las rutas de infraestructura (`/health`,
`/ready`) viven en `app.api.salud` y se montan aparte, sin prefijo.
"""

from fastapi import APIRouter

from app.api.admin import router as router_admin
from app.api.admin.avisos import router_sin_sesion as router_de_avisos_sin_sesion
from app.api.admin.correo import router_del_enlace as router_del_enlace_del_correo
from app.api.admin.pedidos import router_linea as router_linea_admin
from app.api.admin.textos import router_sin_sesion as router_de_textos_del_panel
from app.api.operacion import router as router_operacion
from app.api.publico import router as router_publico

router = APIRouter()
router.include_router(router_publico, prefix="/p")
router.include_router(router_operacion, prefix="/op")
router.include_router(router_admin, prefix="/admin")
# `GET /admin/eventos` abre con el pase de línea, no con el token (ADR-018 punto 9, T-3.7).
router.include_router(router_linea_admin, prefix="/admin")
# La página del enlace de un correo: su credencial es el pase del enlace (ADR-025 §7, T-4.58).
router.include_router(router_del_enlace_del_correo, prefix="/admin")
# La página de avisos del iPhone y su worker: sin cuenta (ADR-025 §4, T-4.59).
router.include_router(router_de_avisos_sin_sesion, prefix="/admin")
# Los textos legales del panel: se enseñan antes de que haya sesión (ADR-027 §4, T-4.112).
router.include_router(router_de_textos_del_panel, prefix="/admin")

__all__ = ["router"]
