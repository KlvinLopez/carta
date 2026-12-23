"""Los tiempos y los sonidos de una mesa sin movimiento (T-4.55, registro A4). Sin FastAPI.

Es el único sitio que escribe esas columnas de `ajuste_restaurante` (aparte de la siembra de la
base) y el que dice cómo se llaman y en qué orden van las cuatro zonas. El piso las publica
(`comanda.leer_foto`) y el teléfono decide con ellas el color, el sonido y «cerrar primero»: el
servidor no hace nada con estos relojes (AC-30.8).

**El orden se comprueba con la fila tomada.** Un `PATCH` puede traer un solo tiempo, y los demás son
los que ya están guardados: sin candado, uno que sube el rojo y otro que baja revisar pasarían los
dos y chocarían con `ck_ajuste_orden`.

**Orden de los candados:** `restaurante` → `ajuste_restaurante` → `foto_por_borrar`. Quien llama trae
ya tomada la fila del restaurante (`operadores.actualizar_restaurante`): un cambio de logo y uno de
tiempos la toman en el mismo sitio y no se abrazan.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import pairwise
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import AjusteRestaurante

CAMPO = "mesas_sin_movimiento"  # el nombre en el cuerpo del `PATCH` y en la respuesta


@dataclass(frozen=True)
class Zona:
    clave: str  # la de `sonidos`; el tiempo es `<clave>_min`
    columna_min: str
    columna_sonido: str
    nombre: str  # como lo dice la pantalla, al empezar una frase
    tras: str  # y después de «va después»
    de_fabrica: int


# De menor a mayor: el orden en que van siempre los tiempos.
ZONAS = (
    Zona("amarillo", "estatus_amarillo_min", "sonido_amarillo", "Amarillo", "del amarillo", 20),
    Zona("rojo", "estatus_rojo_min", "sonido_rojo", "Rojo", "del rojo", 40),
    Zona("revisar", "revisar_min", "sonido_revisar", "Revisar", "de revisar", 80),
    Zona(
        "cerrar_primero",
        "cerrar_primero_min",
        "sonido_cerrar_primero",
        "Cerrar primero",
        "de cerrar primero",
        120,
    ),
)
SUENA_DE_FABRICA = "revisar"


def de_fabrica() -> dict[str, Any]:
    """Los valores con los que nace un restaurante: los mismos de la base (`0004` y `0017`). Sólo
    hacen falta si faltara la fila, que siembra `tr_restaurante_siembra`."""
    return {
        **{f"{z.clave}_min": z.de_fabrica for z in ZONAS},
        "sonidos": {z.clave: z.clave == SUENA_DE_FABRICA for z in ZONAS},
    }


def publicar(fila: Any) -> dict[str, Any]:
    """La forma del contrato (`MesasSinMovimiento`) desde una fila con esas columnas."""
    return {
        **{f"{z.clave}_min": getattr(fila, z.columna_min) for z in ZONAS},
        "sonidos": {z.clave: getattr(fila, z.columna_sonido) for z in ZONAS},
    }


async def de_los_restaurantes(
    sesion: AsyncSession, restaurante_ids: Sequence[UUID]
) -> dict[UUID, dict[str, Any]]:
    """Los ajustes de cada restaurante, en una consulta."""
    filas = await sesion.scalars(
        select(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id.in_(restaurante_ids))
        .execution_options(populate_existing=True)
    )
    guardados = {fila.restaurante_id: publicar(fila) for fila in filas}
    return {rid: guardados.get(rid) or de_fabrica() for rid in restaurante_ids}


def errores_de_orden(tiempos: Mapping[str, int]) -> list[dict[str, str]]:
    """Qué zona no va después de la anterior, con las palabras de la pantalla. El error es siempre
    de la que va **después**, cambie el dueño una u otra: así su renglón en Ajustes es siempre el
    mismo. Dice en cuánto está la de antes y no cuánto poner: con el rojo en el máximo no hay
    número que valga, y toca bajarlo."""
    return [
        {
            "campo": f"body.{CAMPO}.{zona.clave}_min",
            "mensaje": (
                f"{zona.nombre} va después {anterior.tras}, "
                f"que está en {tiempos[anterior.columna_min]} min."
            ),
            "tipo": "orden_de_tiempos",
        }
        for anterior, zona in pairwise(ZONAS)
        if tiempos[zona.columna_min] <= tiempos[anterior.columna_min]
    ]


async def _tomar(sesion: AsyncSession, restaurante_id: UUID) -> AjusteRestaurante:
    """La fila de ajustes `FOR NO KEY UPDATE`, releída; si faltara, la crea."""
    con_candado = (
        select(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id == restaurante_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    fila = await sesion.scalar(con_candado)
    if fila is None:
        await sesion.execute(
            insert(AjusteRestaurante)
            .values(restaurante_id=restaurante_id)
            .on_conflict_do_nothing(index_elements=[AjusteRestaurante.restaurante_id])
        )
        fila = (await sesion.scalars(con_candado)).one()
    return fila


async def aplicar(sesion: AsyncSession, restaurante_id: UUID, cambios: Mapping[str, Any]) -> None:
    """Pone en la fila lo que trae `cambios` (`MesasSinMovimientoCambios.model_dump(
    exclude_unset=True)`), sin confirmar. 422 `PAYLOAD_INVALIDO` si los cuatro tiempos, con lo ya
    guardado, no quedan de menor a mayor; entonces no cambia nada, tampoco los sonidos."""
    fila = await _tomar(sesion, restaurante_id)
    tiempos = {
        z.columna_min: cambios.get(f"{z.clave}_min", getattr(fila, z.columna_min)) for z in ZONAS
    }
    if errores := errores_de_orden(tiempos):
        raise ErrorCarta("PAYLOAD_INVALIDO", errores[0]["mensaje"], 422, {"errores": errores})
    for columna, minutos in tiempos.items():
        setattr(fila, columna, minutos)
    sonidos = cambios.get("sonidos", {})
    for zona in ZONAS:
        if zona.clave in sonidos:
            setattr(fila, zona.columna_sonido, sonidos[zona.clave])
