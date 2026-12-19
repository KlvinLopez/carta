"""Configuración del horario del restaurante (US-38, T-3.19). Sin FastAPI.

Traduce el cuerpo parcial de `RestauranteCambios.horario` a las columnas de `restaurante`
(`horarios` y `zona_horaria`; el ajuste `fuera_de_horario` lo retiró T-4.26 y su columna ya no
se escribe). La evaluación al escanear es de
`app.services.entrada.en_horario`, que lee el restaurante de la base en cada escaneo: lo que
se guarda aquí aplica en el siguiente (AC-38.7), sin caché de por medio.
"""

from __future__ import annotations

from typing import Any

from app.schemas.horario import VERSION_HORARIO


def columnas_del_horario(cambios: dict[str, Any]) -> dict[str, Any]:
    """`cambios` es `HorarioCambios.model_dump(exclude_unset=True, mode="json")`. `horario`
    en `null` borra el horario: la base guarda `{}` (AC-38.4). Un día sin tramos se omite:
    cerrado es lo mismo que ausente, y se guarda una sola forma. El esquema ya rechazó, al
    escribir, un horario sin ningún día con tramo (`HorarioCambios`): aquí siempre queda uno."""
    columnas: dict[str, Any] = {}
    if "horario" in cambios:
        horario = cambios["horario"]
        if horario is None:
            columnas["horarios"] = {}
        else:
            dias = {dia: tramos for dia, tramos in horario["dias"].items() if tramos}
            columnas["horarios"] = {"version": VERSION_HORARIO, **horario, "dias": dias}
    if "zona_horaria" in cambios:
        columnas["zona_horaria"] = cambios["zona_horaria"]
    return columnas
