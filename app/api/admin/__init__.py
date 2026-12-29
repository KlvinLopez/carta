"""Operador: `/api/v1/admin/*`, `Authorization: Bearer <Firebase ID token>` (T-1.2).

Todo el router depende de `operador_actual` (AC-15.1): sin token válido, 401 con la
envoltura única antes de validar nada más. `restaurantes.py` y `menu.py` (T-1.3) tienen las
rutas de restaurantes, categorías y platillos, `fotos.py` (T-1.4) la foto del platillo,
`mesas.py` (T-1.5) las mesas y su PDF de QR, `importaciones.py` (T-1.9) la importación de la
carta, `personal.py` (T-1.6) el personal y su PIN y `aparatos.py` (T-3.27) los aparatos
autorizados del personal (sólo el `propietario`), `pedidos.py` (T-3.7) los pedidos en vivo
del dueño y `resumen.py` (T-4.6) las cuentas del restaurante, todas aisladas por restaurante
(`app.api.admin.dependencias`); `bajas.py` (T-4.47) dar de baja un restaurante y volver a abrirlo,
`correo.py` (T-4.58) comprobar su correo, `avisos.py` (T-4.59) los teléfonos del dueño y
`aceptaciones.py` (T-4.116) aceptar los términos y `avisos_legales.py` (T-4.117) lo que falta leer o
aceptar de los textos. Ya no quedan rutas de ejemplo (`ejemplos.py` y
`solo_desarrollo` se quitaron con T-1.6).
"""

from fastapi import APIRouter, Depends

from app.api.admin import (
    aceptaciones,
    aparatos,
    aviso_equipo,
    avisos,
    avisos_legales,
    bajas,
    correo,
    fotos,
    importaciones,
    menu,
    mesas,
    pedidos,
    personal,
    restaurantes,
    resumen,
)
from app.api.admin.dependencias import operador_actual
from app.schemas.comun import errores

# Toda ruta del operador puede responder 400 (cuerpo que no es JSON, o multipart roto), 401 (sin
# token), 404 (no existe o es de otro restaurante), 408 y 413 (plazo y tope del cuerpo por ruta,
# T-4.1), 422 y 429 (límites de tasa de `/admin`, T-4.1) con la envoltura de 04_API_Spec §1.2;
# declararlo aquí sustituye el `HTTPValidationError` que FastAPI publicaría por defecto y que la
# API nunca responde. El 400 queda declarado de más en las `GET` sin cuerpo: se acepta así a
# propósito, por no repetirlo ruta por ruta. Una respuesta nueva de toda `/admin` (429, 413…) se
# declara aquí, en este `errores(...)`; una de una sola ruta, en el `responses=` de la ruta
# (`schemathesis` en la CI, T-4.9, falla con «Undocumented status code» si falta).
router = APIRouter(
    tags=["operador"],
    responses=errores(400, 401, 404, 408, 413, 422, 429),
    dependencies=[Depends(operador_actual)],
)
router.include_router(restaurantes.router)
router.include_router(menu.router)
router.include_router(fotos.router)
router.include_router(mesas.router)
router.include_router(importaciones.router)
router.include_router(personal.router)
# El aviso de privacidad que leerá el equipo (T-4.115).
router.include_router(aviso_equipo.router)
# Aparatos autorizados del personal (T-3.27): sólo el `propietario`.
router.include_router(aparatos.router)
# Pedidos en vivo del dueño (T-3.7): mesas, comandas, acciones y el canje del pase de línea.
router.include_router(pedidos.router)
# El resumen del restaurante (T-4.6): las cuentas de la tarjeta del panel y M1–M4 y G1.
router.include_router(resumen.router)
# Dar de baja y volver a abrir, y la carta en un archivo (T-4.47): sólo el `propietario`.
router.include_router(bajas.router)
# Aceptar los términos por un restaurante (T-4.116): sólo el `propietario`.
router.include_router(aceptaciones.router)
# Lo que falta leer o aceptar de los textos legales (T-4.117): cada quien, lo suyo.
router.include_router(avisos_legales.router)
# Comprobar el correo de los avisos (T-4.58). Las rutas de su enlace van aparte, sin sesión.
router.include_router(correo.router)
# Los teléfonos que reciben los avisos del dueño (T-4.59). Las de su página van aparte, sin sesión.
router.include_router(avisos.router)

__all__ = ["router"]
