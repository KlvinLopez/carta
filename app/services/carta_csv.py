"""La carta de un restaurante en un archivo que abre Excel (T-4.47, AC-44.23). Sin FastAPI.

Una fila por platillo, en el orden del menú: categoría, platillo, descripción, «¿Qué lleva?», precio,
alérgenos y etiquetas. Van los agotados y no lo dado de baja; una categoría vacía sale con su nombre y nada más.
UTF-8 con BOM, que es como Excel reconoce los acentos, y todas las celdas entre comillas.

**Ninguna celda se ejecuta.** Excel toma por fórmula lo que empieza con `=`, `+`, `-` o `@`, y una
fórmula puede abrir un programa o mandar datos fuera. Los textos los escribió quien edita el menú, o
salieron de un PDF. Delante de esos signos va un apóstrofo, también cuando antes hay espacios,
comillas o caracteres que no se ven, y al principio de cada renglón o tras un punto y coma: un Excel
configurado con `;` como separador parte la celda justo ahí
(https://owasp.org/www-community/attacks/CSV_Injection).
"""

from __future__ import annotations

import csv
import io
import re
from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CategoriaMenu, Platillo

ENCABEZADO = (
    "Categoría",
    "Platillo",
    "Descripción",
    "¿Qué lleva?",
    "Precio",
    "Alérgenos",
    "Etiquetas",
)

_CORTE = r"(?:\A|[;\t\r\n])"
# Los saltos y el tabulador no van aquí: ya son un corte. En los dos sitios, cada uno de una fila de
# saltos volvería a recorrer todos los que le siguen, y la descarga tardaría segundos.
_QUE_NO_CUENTA = "(?:[^\\S\\t\\r\\n]|[\"'“”‘’«»\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff])*"
_FORMULA = re.compile(rf"({_CORTE})(?={_QUE_NO_CUENTA}[=+\-@＝＋－＠])")
_CONTROL_AL_PRINCIPIO = re.compile(r"\A(?=[\t\r\n])")


def celda(texto: str) -> str:
    """`texto` sin nada que Excel tome por una fórmula."""
    seguro = _FORMULA.sub(r"\1'", texto)
    return _CONTROL_AL_PRINCIPIO.sub("'", seguro)


def _claves(claves: Iterable[str]) -> str:
    """`["lacteos", "frutos_secos"]` → `lacteos, frutos secos`."""
    return ", ".join(clave.replace("_", " ") for clave in claves)


async def carta_en_csv(sesion: AsyncSession, restaurante_id: UUID) -> bytes:
    filas = await sesion.execute(
        select(
            CategoriaMenu.nombre.label("categoria"),
            Platillo.nombre.label("platillo"),
            Platillo.descripcion,
            Platillo.que_lleva,
            Platillo.precio,
            Platillo.alergenos,
            Platillo.etiquetas,
        )
        .outerjoin(
            Platillo,
            and_(
                Platillo.categoria_id == CategoriaMenu.id,
                Platillo.restaurante_id == CategoriaMenu.restaurante_id,
                Platillo.activo.is_(True),
            ),
        )
        .where(CategoriaMenu.restaurante_id == restaurante_id, CategoriaMenu.activa.is_(True))
        .order_by(
            CategoriaMenu.orden,
            CategoriaMenu.nombre,
            CategoriaMenu.id,
            Platillo.orden,
            Platillo.nombre,
            Platillo.id,
        )
    )
    salida = io.StringIO(newline="")
    escritor = csv.writer(salida, quoting=csv.QUOTE_ALL)
    escritor.writerow(ENCABEZADO)
    for fila in filas:
        escritor.writerow(
            [
                celda(fila.categoria),
                celda(fila.platillo or ""),
                celda(fila.descripcion or ""),
                celda(fila.que_lleva or ""),
                "" if fila.precio is None else f"{fila.precio:.2f}",
                celda(_claves(fila.alergenos or [])),
                celda(_claves(fila.etiquetas or [])),
            ]
        )
    return salida.getvalue().encode("utf-8-sig")


def nombre_de_archivo(slug: str) -> str:
    """Para `Content-Disposition`: sólo `[a-z0-9-]` del `slug`, nunca el nombre en crudo."""
    limpio = re.sub(r"[^a-z0-9-]", "", slug.lower())[:60].strip("-")
    return f"carta-{limpio}.csv" if limpio else "carta.csv"


__all__ = ["ENCABEZADO", "carta_en_csv", "celda", "nombre_de_archivo"]
