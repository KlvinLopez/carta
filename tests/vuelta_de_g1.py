"""Lo más que calla la conexión del candado de G1 en un worker sano, término por término (T-4.94).

Lo usan la prueba del plazo y el informe `docs/plan/perf/2026-12-26-conexiones-muertas.md`.
"""

from __future__ import annotations

import ast
import inspect
import textwrap

from app.core import webpush
from app.db import engine
from app.db.conexion import PLAZOS
from app.services import alertas, assets, fotos_sin_uso, purga_importaciones, sesion

MARGEN = 1.25  # cuántas veces cabe esto, como poco, en `alertas.CANDADO_QUIETO_S` [supuesto]


def pasos_antes_de_g1() -> int:
    """Los que `TrabajoPeriodico.ciclo` corre antes de G1: las huérfanas y la lista `pasos`."""
    codigo = textwrap.dedent(inspect.getsource(sesion.TrabajoPeriodico.ciclo))
    [pasos] = [
        nodo.value
        for nodo in ast.walk(ast.parse(codigo))
        if isinstance(nodo, ast.Assign) and ast.unparse(nodo.targets[0]) == "pasos"
    ]
    assert isinstance(pasos, ast.Tuple)
    return 1 + len(pasos.elts)


def terminos() -> list[tuple[str, float]]:
    """Desde el último `SELECT 1` de esa conexión hasta el siguiente. Un paso que sólo usa la base es
    esperar una conexión del pool y una sentencia que vence."""
    pool_s: float = engine.sync_engine.pool._timeout  # type: ignore[attr-defined]
    un_paso = pool_s + PLAZOS.sentencia_s
    fotos, importaciones = fotos_sin_uso, purga_importaciones
    una_purga = importaciones.PLAZO_VUELTA_S + importaciones.PLAZO_ARCHIVO_S
    # T-4.61: anotar lo que le toca al dueño; las notificaciones, con el turno que ya había empezado al
    # cortarse (el personal y el dueño, cada uno con su lectura y su envío); el resumen a Carta y la lectura de
    # los correos. O bien la ronda se corta con un correo en camino, que lee antes y anota después. Al final, en
    # los dos casos, un restaurante sin ninguna vía: uno se mira aunque la ronda ya se haya cortado.
    las_notificaciones = alertas.PLAZO_DE_LAS_NOTIFICACIONES_S + 2 * (un_paso + webpush.PLAZO_S)
    resto = [
        (
            "los avisos de G1 y el correo en camino al vencer la ronda",
            max(
                3 * un_paso + las_notificaciones,
                alertas.PLAZO_DE_LA_RONDA_S + 2 * un_paso + alertas.PLAZO_CORREO_S,
            )
            + un_paso,
        ),
        ("la lista de respaldos en R2", assets.PLAZO_ALMACEN_SEGUNDOS),
        ("el correo de los respaldos", alertas.PLAZO_CORREO_S),
        ("las fotos sin uso", fotos.PLAZO_VUELTA_S + fotos.PLAZO_ARCHIVO_S + un_paso),
        ("las dos purgas de importaciones", 2 * una_purga + un_paso),
    ]
    intervalo = sesion.INTERVALO_CIERRE_SEGUNDOS
    pausa = max(intervalo - sum(s for _, s in resto), intervalo / 10)
    antes = pasos_antes_de_g1()
    return [
        *resto,
        ("la pausa hasta la vuelta siguiente", pausa),
        (f"los {antes} pasos que van antes de G1", antes * un_paso),
    ]
