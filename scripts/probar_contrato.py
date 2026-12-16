"""Prueba de contrato con `schemathesis` contra la API viva (T-4.9).

    ENTORNO=desarrollo uv run python scripts/seed.py            # base migrada y sembrada
    ENTORNO=desarrollo uv run uvicorn app.main:app --port 8000   # la API sobre esa base
    ENTORNO=desarrollo uv run python scripts/probar_contrato.py --url http://127.0.0.1:8000

Lee `/openapi.json` de la API que corre y comprueba que cada ruta responde sólo lo que su
contrato declara (códigos, envoltura de error, esquema de la respuesta, cabeceras, sin 5xx):
`--checks all` salvo `positive_data_acceptance` (abajo). Tres pasadas:

1. **Sin credencial**, todas las rutas: cada una debe responder lo declarado (401, 403, 404, 422,
   429…) con la envoltura de error, nunca un 500.
2. **Con la cookie de invitado** de la mesa 1 de «La Ceiba» (la que deja `scripts/seed.py`), las
   rutas de `/p`: así llegan a la lógica del comensal. Va a 110 peticiones por minuto: el límite
   del comensal es de 120 por minuto por miembro y un 429 ocultaría lo que hay detrás.
3. **Salir de la mesa**, aparte y al final: retira al miembro de la cookie y todo lo que venga
   después daría 403.

**Por qué `ENTORNO=desarrollo`.** La semilla se niega en cualquier otro entorno (borra y recrea
«La Ceiba»: es el único borrado físico del proyecto) y la API tiene que correr sobre esa base.
`/openapi.json` se publica igual en todos los entornos; lo que cambia en desarrollo es Swagger y
`/almacen`, que esta prueba no toca. El script se niega si la API no responde como desarrollo.

**Qué queda fuera.**
- Las subidas `multipart` (`POST …/foto` y `POST …/importaciones`): `schemathesis` genera partes
  de archivo al azar, que no son imágenes ni PDF y gastan el turno único de procesamiento; sus
  respuestas las cubren `tests/integration/test_fotos.py` y `test_importaciones.py`.
- Las líneas SSE (`…/eventos`): abren una respuesta que no termina (10 min); las cubren las
  pruebas de `test_linea_*`.
- `positive_data_acceptance` («un dato válido según el esquema debe aceptarse»): varios campos
  de texto se validan con reglas de Pydantic que JSON Schema no expresa (sin caracteres de
  control, con al menos un carácter visible, `app/schemas/comun.py`) y rutas sin parámetros que
  responden 410 o 409 por el estado. El 422 o el 410 declarado es ahí la respuesta correcta.
  Las demás comprobaciones de `--checks all` siguen encendidas.

Cómo declarar una respuesta nueva para que esta prueba no falle: ver 04 §11, fila de T-4.9.

Sale con 0 si las tres pasadas pasan, con 1 si alguna encuentra un fallo y con 2 si no pudo
prepararse (API caída, entorno que no es desarrollo, semilla ausente).
"""

from __future__ import annotations

import argparse
import asyncio
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import settings
from app.core.seguridad import COOKIE_INVITADO
from app.db.models import Mesa, Platillo, Restaurante

SLUG = "la-ceiba"
SEMILLA = 20261216
SIN_SUBIDAS = r"/(foto|importaciones)$"
SIN_LINEAS = r"/eventos(/|$)"
SALIR = r"/mesa/salir"
COMPROBACIONES_FUERA = "positive_data_acceptance"
CODIGO_PREPARACION = 2


def esperar_api(url: str, segundos: int = 60) -> None:
    limite = time.monotonic() + segundos
    while time.monotonic() < limite:
        try:
            if httpx.get(f"{url}/health", timeout=2).status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(1)
    print(f"La API no responde en {url}/health tras {segundos} s.", file=sys.stderr)
    raise SystemExit(CODIGO_PREPARACION)


def exigir_desarrollo(url: str) -> None:
    """En desarrollo FastAPI publica Swagger en `/docs`; en los demás entornos no."""
    if httpx.get(f"{url}/docs", timeout=5).status_code != 200:
        print(
            "La API no corre con ENTORNO=desarrollo (no publica /docs): esta prueba y la "
            "semilla sólo valen en desarrollo.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


async def _datos_de_la_semilla() -> tuple[str, str] | None:
    """(código público de la mesa 1, id de un platillo) de «La Ceiba», o `None` sin semilla."""
    motor = create_async_engine(settings.DATABASE_URL)
    try:
        async with motor.connect() as conexion:
            codigo = (
                await conexion.execute(
                    select(Mesa.codigo_publico)
                    .join(Restaurante, Restaurante.id == Mesa.restaurante_id)
                    .where(Restaurante.slug == SLUG, Mesa.numero == 1)
                )
            ).scalar_one_or_none()
            platillo = (
                await conexion.execute(
                    select(Platillo.id)
                    .join(Restaurante, Restaurante.id == Platillo.restaurante_id)
                    .where(Restaurante.slug == SLUG, Platillo.activo.is_(True))
                    .order_by(Platillo.id)
                    .limit(1)
                )
            ).scalar_one_or_none()
            return None if codigo is None or platillo is None else (codigo, str(platillo))
    finally:
        await motor.dispose()


def datos_de_la_semilla() -> tuple[str, str]:
    datos = asyncio.run(_datos_de_la_semilla())
    if datos is None:
        print("No hay «la-ceiba» sembrada: corre scripts/seed.py antes.", file=sys.stderr)
        raise SystemExit(CODIGO_PREPARACION)
    return datos


def cookie_de_invitado(url: str, codigo: str) -> str:
    """Entra a la mesa 1 de la semilla y devuelve `carta_invitado=<pase>` listo para `-H Cookie`."""
    respuesta = httpx.post(
        f"{url}/api/v1/p/sesion/entrar", json={"codigo_mesa": codigo}, timeout=10
    )
    if respuesta.status_code not in (200, 201):
        print(
            f"Entrar a la mesa 1 dio {respuesta.status_code}: la prueba fuerza la mesa hasta "
            "dejarla cerrada; vuelve a correr scripts/seed.py antes de repetirla.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)
    for cabecera in respuesta.headers.get_list("set-cookie"):
        if cabecera.startswith(f"{COOKIE_INVITADO}="):
            return cabecera.split(";", 1)[0]
    print("La entrada no dejó la cookie de invitado.", file=sys.stderr)
    raise SystemExit(CODIGO_PREPARACION)


def correr(
    url: str,
    titulo: str,
    *extra: str,
    ejemplos: int,
    semilla: int,
    config: Path | None = None,
    excluir: str = "",
) -> int:
    print(f"\n=== {titulo} ===", flush=True)
    fuera = "|".join(parte for parte in (SIN_SUBIDAS, SIN_LINEAS, excluir) if parte)
    orden = [
        "schemathesis",
        *(["--config-file", str(config)] if config else []),
        "run",
        f"{url}/openapi.json",
        "--checks",
        "all",
        "--exclude-checks",
        COMPROBACIONES_FUERA,
        "--max-examples",
        str(ejemplos),
        "--seed",
        str(semilla),
        "--workers",
        "1",
        "--exclude-path-regex",
        fuera,
        "--suppress-health-check",
        "all",
        *extra,
    ]
    return subprocess.run(orden, check=False).returncode


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--url", default="http://127.0.0.1:8000", help="la API que corre")
    p.add_argument("--ejemplos", type=int, default=25, help="casos por operación y fase")
    p.add_argument(
        "--ejemplos-con-cookie", type=int, default=4, help="lo mismo, en las pasadas de /p"
    )
    p.add_argument("--semilla", type=int, default=SEMILLA, help="fija el azar: corrida repetible")
    args = p.parse_args()
    url = args.url.rstrip("/")

    esperar_api(url)
    exigir_desarrollo(url)
    codigo, platillo = datos_de_la_semilla()
    cookie = cookie_de_invitado(url, codigo)

    with tempfile.TemporaryDirectory() as carpeta:
        # Valores reales para los parámetros de ruta que el azar no acierta: sin ellos el menú
        # y el detalle del platillo sólo se prueban con un 404.
        config = Path(carpeta) / "schemathesis.toml"
        config.write_text(
            f'[parameters]\nslug = "{SLUG}"\nplatillo_id = "{platillo}"\n', encoding="utf-8"
        )
        sin_credencial = correr(
            url,
            "Todas las rutas, sin credencial",
            ejemplos=args.ejemplos,
            semilla=args.semilla,
            config=config,
        )
        con_cookie = correr(
            url,
            "Rutas de /p con la cookie de invitado de la mesa 1",
            "-H",
            f"Cookie: {cookie}",
            "--include-path-regex",
            r"^/api/v1/p/",
            "--rate-limit",
            "110/m",
            ejemplos=args.ejemplos_con_cookie,
            semilla=args.semilla,
            config=config,
            excluir=SALIR,
        )
        # Salir retira al miembro: va aparte y al final, porque después todo da 403.
        saliendo = correr(
            url,
            "Salir de la mesa (retira al miembro de la cookie)",
            "-H",
            f"Cookie: {cookie}",
            "--include-path-regex",
            f"^/api/v1/p{SALIR}$",
            ejemplos=args.ejemplos_con_cookie,
            semilla=args.semilla,
        )
    pasadas = {
        "sin credencial": sin_credencial,
        "con cookie de invitado": con_cookie,
        "salir": saliendo,
    }
    print("\n" + " · ".join(f"{n}: {'ok' if c == 0 else 'FALLA'}" for n, c in pasadas.items()))
    return 0 if all(c == 0 for c in pasadas.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
