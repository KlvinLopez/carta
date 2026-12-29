"""El contrato dice que cualquier ruta puede pedir que esperes (T-4.98).

Las rutas de las tres audiencias usan la base, y la base puede cortar una espera, quedarse sin
conexiones libres o perderse (02 §10.4, `app.core.errores`). Se escribe en `/openapi.json` desde aquí
para todas: ninguna lo declara y una ruta nueva lo trae sola. Lo que una ruta diga de su propio 503
(`app.schemas.comun.error_503`) queda delante. No cambia lo que contesta ninguna.
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI

AUDIENCIAS = ("/api/v1/p/", "/api/v1/op/", "/api/v1/admin/")
LECTURAS = ("get", "head")
METODOS = (*LECTURAS, "post", "put", "patch", "delete")
# Lista cerrada de las que no lo llevan (`tests/unit/test_contrato_esperas.py`).
SIN_ESPERAS = frozenset(
    {
        ("get", "/api/v1/admin/avisos/llave"),  # no toca la base
        # Los textos legales salen de los archivos de la imagen (T-4.112).
        ("get", "/api/v1/admin/textos"),
        ("get", "/api/v1/p/textos"),
        ("post", "/api/v1/p/eventos"),  # `registrar_lote` atrapa todo: 202 (04_API_Spec §2.6)
        # Las líneas de avisos se quedan como estaban en el contrato; poder, pueden: las tres
        # contestan 503 con `Retry-After` con el pool lleno, y `/op/eventos` también si la base
        # corta una sentencia.
        ("get", "/api/v1/p/sesion/eventos"),
        ("get", "/api/v1/op/eventos"),
        ("get", "/api/v1/admin/eventos/{rid}"),
    }
)

ESPERA = (
    "De la base, con `Retry-After` (espera lo que pide y repite): "
    "`SERVICIO_OCUPADO` (mucha gente a la vez)"
)
SIN_CONEXION = " o `BASE_NO_DISPONIBLE` (se perdió la conexión)"
# Una escritura sin conexión no es un 503: el panel lee todo 503 como «no se aplicó» (T-4.94).
SIN_SABER = (
    "`BASE_NO_DISPONIBLE`: se perdió la conexión con la base y no se sabe si se hizo. "
    "Revisa cómo quedó antes de repetir; va sin `Retry-After`."
)


def _sumar(respuestas: dict[str, Any], codigo: str, texto: str) -> None:
    propia = respuestas.get(codigo)
    respuestas[codigo] = {
        "description": f"{propia['description']} {texto}" if propia else texto,
        "content": {
            "application/json": {"schema": {"$ref": "#/components/schemas/ErrorRespuesta"}}
        },
    }


def anunciar(documento: dict[str, Any]) -> None:
    for ruta, operaciones in documento["paths"].items():
        if not ruta.startswith(AUDIENCIAS):
            continue
        for metodo, operacion in operaciones.items():
            if metodo not in METODOS or (metodo, ruta) in SIN_ESPERAS:
                continue
            lectura = metodo in LECTURAS
            _sumar(operacion["responses"], "503", f"{ESPERA}{SIN_CONEXION if lectura else ''}.")
            if not lectura:
                _sumar(operacion["responses"], "500", SIN_SABER)


def instalar(app: FastAPI) -> None:
    """`app.openapi()` sale anunciado. FastAPI rehace el documento si cambian las rutas: se anuncia
    una vez cada documento."""
    generar = app.openapi
    anunciado: dict[str, Any] | None = None

    def openapi() -> dict[str, Any]:
        nonlocal anunciado
        documento = generar()
        if documento is not anunciado:
            anunciar(documento)
            anunciado = documento
        return documento

    app.openapi = openapi  # type: ignore[method-assign]
