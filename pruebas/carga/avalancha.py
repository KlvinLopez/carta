"""Avalancha de avisos sobre una mesa (T-4.4, nota de la revisión de T-3.20), en proceso.

    uv run python -m pruebas.carga.avalancha > avalancha.jsonl

La lente adversarial de T-3.20 mandó 2,000 avisos de una misma mesa en 2.3 s y vio 49 lecturas:
sin *debounce*, una lectura por cada vez que termina la anterior (≈ 21 por segundo y worker). Aquí
se repite con el `Canal` **real** de `app.services.avisos` y un lector que tarda lo que una lectura
de la mesa (`--lectura-ms`, 20 ms por omisión: el p95 de `GET /p/sesion` con cuerpo en la corrida
«sábado» de T-4.4 fue de ese orden), con tres líneas abiertas, sin intervalo (lo de antes) y con el
de T-4.4 (`INTERVALO_LECTURA_MESA_S`). Imprime una línea JSON por variante: lecturas, avisos,
duración y cuánto tardó en salir el primer `cambio`. Sin base ni red: sólo el reparto.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from uuid import UUID, uuid4

from app.services import avisos


async def una(
    intervalo: float, avisos_n: int, duracion_s: float, lectura_s: float
) -> dict[str, float]:
    lecturas: list[float] = []

    async def lector(_clave: UUID, **_: object) -> str:
        lecturas.append(time.monotonic())
        await asyncio.sleep(lectura_s)
        return f"v{len(lecturas)}"

    registro = avisos.Registro()
    registro.mesa.lector = lector
    registro.mesa.intervalo = intervalo
    clave = uuid4()
    lineas = [
        registro.abrir(
            registro.mesa,
            clave,
            restaurante_id=UUID(int=1),
            identidad=uuid4(),
            ip="203.0.113.1",
            version=str,
            tope_restaurante=1000,
        )
        for _ in range(3)
    ]
    inicio = time.monotonic()
    pausa = duracion_s / avisos_n
    for i in range(avisos_n):
        registro.mesa.avisar(clave)
        objetivo = inicio + (i + 1) * pausa
        await asyncio.sleep(max(0.0, objetivo - time.monotonic()))
    while registro.mesa._tareas:
        await asyncio.sleep(0.01)
    fin = time.monotonic()
    for linea in lineas:
        registro.cerrar(linea)
    return {
        "intervalo_s": intervalo,
        "avisos": avisos_n,
        "duracion_s": round(fin - inicio, 2),
        "lecturas": len(lecturas),
        "lecturas_por_s": round(len(lecturas) / (fin - inicio), 1),
        "primera_lectura_ms": round((lecturas[0] - inicio) * 1000, 1),
    }


async def principal(a: argparse.Namespace) -> None:
    for intervalo in (0.0, avisos.INTERVALO_LECTURA_MESA_S):
        fila = await una(intervalo, a.avisos, a.duracion_s, a.lectura_ms / 1000)
        print(json.dumps({"tipo": "avalancha", "lectura_ms": a.lectura_ms, **fila}))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0] if __doc__ else None)
    p.add_argument("--avisos", type=int, default=2000)
    p.add_argument("--duracion-s", type=float, default=2.3)
    p.add_argument("--lectura-ms", type=float, default=20.0)
    asyncio.run(principal(p.parse_args()))


if __name__ == "__main__":
    main()
