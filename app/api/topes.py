"""Política de tope y plazo del cuerpo por ruta (`app.core.tope_cuerpo`, T-4.1, revisión A1–A3).

| Ruta | Tope | Plazo |
|---|---|---|
| `POST /admin/platillos/{id}/foto` | el doble del de la foto (15 MB + marco multipart) | el de la subida + 5 s |
| `POST /admin/restaurantes/{rid}/importaciones` | el doble del de la carta (20 MB + marco) | el de la subida + 5 s |
| `POST /admin/restaurantes/{rid}/importaciones/{id}/confirmar` | el doble del suyo (2 MB) | el de la ruta + 5 s |
| cualquier otra de `/admin` | `TOPE_JSON_ADMIN` (64 KiB) | `PLAZO_JSON_ADMIN` (10 s) |
| el resto (`/p`, `/op`, estáticos, rutas que no existen) | `TOPE_GLOBAL` | sin plazo aquí |

Las tres primeras tienen su propio tope y su propio plazo dentro de la ruta (con su mensaje);
aquí reciben el doble, así que el de la ruta es el que responde (A3, E5), también en
*chunked* con trozos grandes; su plazo de aquí arranca en la primera lectura (E2). Las subidas
leen el cuerpo ellas mismas **después** del 401 y del 404, con su tope: aquí el doble, para que
un archivo que se pasa por poco reciba el mensaje de la ruta («Tu carta pasa de 20 MB…») y un
anónimo con un `Content-Length` de más reciba su 401 sin leer nada. `/p` y `/op`
ya cortan antes de leer en `RutaComensal` y `RutaOp` (16 KiB, 10 s); `TOPE_GLOBAL` queda por
encima del mayor de todos.

**`TOPE_JSON_ADMIN` = 64 KiB [supuesto con cálculo].** El cuerpo JSON más grande de `/admin`
fuera de confirmar una importación es `reordenar` con su máximo de 500 ids (`Reordenar.ids`,
`max_length=500`): 500 × 39 bytes (UUID entre comillas y coma) ≈ 19.5 KB. El alta de un
platillo con la descripción al máximo (1000 puntos de código, hasta 6 bytes cada uno escapado en
JSON) y 30 + 30 claves de 40 caracteres queda por debajo de 15 KB. 64 KiB deja más de 3 veces de
margen. Dato por conseguir: el cuerpo más grande que manda el panel en el piloto (log de
`Content-Length` de `/admin` en staging tras T-4.7; 04 §11).
"""

from __future__ import annotations

import re

from app.api.admin import fotos, importaciones
from app.api.contrato import PLAZO_CUERPO, TOPE_CUERPO
from app.core.tope_cuerpo import Tope

ADMIN = "/api/v1/admin/"
MARGEN = 64 * 1024
MARGEN_PLAZO_S = 5.0
TOPE_JSON_ADMIN = 64 * 1024
PLAZO_JSON_ADMIN = 10.0

_SEGMENTO = r"[^/]+"
_FOTO = re.compile(rf"/api/v1/admin/platillos/{_SEGMENTO}/foto/?")
_IMPORTAR = re.compile(rf"/api/v1/admin/restaurantes/{_SEGMENTO}/importaciones/?")
_CONFIRMAR = re.compile(
    rf"/api/v1/admin/restaurantes/{_SEGMENTO}/importaciones/{_SEGMENTO}/confirmar/?"
)

TOPE_FOTO = Tope(2 * fotos.LIMITES.max_cuerpo, fotos.PLAZO_SUBIDA_SEGUNDOS + MARGEN_PLAZO_S)
TOPE_IMPORTAR = Tope(
    2 * importaciones.LIMITES.max_cuerpo,
    importaciones.PLAZO_SUBIDA_SEGUNDOS + MARGEN_PLAZO_S,
)
TOPE_CONFIRMAR = Tope(
    # El doble y no + `MARGEN` (revisión E5): en *chunked* un trozo de uvicorn puede ser de hasta
    # 64 KiB y saltar los dos topes a la vez; con el doble, el 413 siempre es el de la ruta.
    2 * importaciones.MAX_CUERPO_CONFIRMAR,
    importaciones.PLAZO_CUERPO_SEGUNDOS + MARGEN_PLAZO_S,
)
TOPE_ADMIN = Tope(TOPE_JSON_ADMIN, PLAZO_JSON_ADMIN)
TOPE_GLOBAL = Tope(
    max(TOPE_FOTO.maximo, TOPE_IMPORTAR.maximo, TOPE_CONFIRMAR.maximo, TOPE_CUERPO) + MARGEN
)

assert PLAZO_CUERPO <= PLAZO_JSON_ADMIN  # el plazo de `/op` y `/p` no pasa del de `/admin`


def tope_de(metodo: str, ruta: str) -> Tope:
    if not ruta.startswith(ADMIN):
        return TOPE_GLOBAL
    if metodo == "POST":
        if _FOTO.fullmatch(ruta):
            return TOPE_FOTO
        if _IMPORTAR.fullmatch(ruta):
            return TOPE_IMPORTAR
        if _CONFIRMAR.fullmatch(ruta):
            return TOPE_CONFIRMAR
    return TOPE_ADMIN


__all__ = ["TOPE_ADMIN", "TOPE_GLOBAL", "TOPE_JSON_ADMIN", "tope_de"]
