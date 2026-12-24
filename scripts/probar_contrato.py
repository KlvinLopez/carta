"""Prueba de contrato con `schemathesis` contra la API viva (T-4.9).

    ENTORNO=desarrollo uv run python scripts/seed.py            # base migrada y sembrada
    ENTORNO=desarrollo LIMITE_ADMIN_POR_IP=1000000 AVISOS_LLAVE="$(openssl rand -base64 32)" \\
        uv run uvicorn app.main:app --port 8000
    ENTORNO=desarrollo uv run python scripts/probar_contrato.py --url http://127.0.0.1:8000

**Dos direcciones** (ADR-023): la API sabe a cuál le hablan por el `Host`, así que cada petición
lleva el suyo (`DOMINIO` para todo, `DOMINIO_PANEL` para `/api/v1/admin`); `--url` dice sólo a
dónde conectar. Con el `Host` equivocado casi todo responde 404, que muchas rutas declaran: por
eso cada pasada falla si ninguna de sus respuestas pasó de 404 o 410 (`llego_a_la_api`).

**Con `AVISOS_LLAVE`** (T-4.59), una nueva cada vez: sin ella las cuatro rutas de avisos sin sesión
contestan siempre 503, que aquí es un fallo, y no se probaría nada de lo que hay detrás.

Lee `/openapi.json` de la API que corre y comprueba que cada ruta responde sólo lo que su
contrato declara (códigos, envoltura de error, esquema de la respuesta, cabeceras, sin 5xx):
todas las comprobaciones de la 4.36.2 listadas en `COMPROBACIONES`, menos
`positive_data_acceptance` (abajo). Cuatro pasadas:

1. **Sin credencial**, todas las rutas, en dos tandas (las de la carta y las del panel): cada una
   debe responder lo declarado (401, 403, 404, 422, 429…) con la envoltura de error, nunca un 500.
2. **Con la cookie de invitado** de la mesa 1 de «La Ceiba» (la que deja `scripts/seed.py`), las
   rutas de `/p`: así llegan a la lógica del comensal. Va a 110 peticiones por minuto: el límite
   del comensal es de 120 por minuto por miembro y un 429 ocultaría lo que hay detrás.
3. **Salir de la mesa**, aparte y al final: retira al miembro de la cookie y todo lo que venga
   después daría 403.

**Por qué `ENTORNO=desarrollo`.** La semilla se niega en cualquier otro entorno (borra y recrea
«La Ceiba»: es el único borrado físico del proyecto) y la API tiene que correr sobre esa base.
`/openapi.json` se publica igual en todos los entornos; lo que cambia en desarrollo es Swagger y
`/almacen`, que esta prueba no toca. El script se niega si la API no responde como desarrollo.

**Qué queda fuera** (por operación, método y ruta: `EXCLUIDAS`, cinco exactas).
- Las subidas `multipart` (`POST …/platillos/{id}/foto` y `POST …/restaurantes/{rid}/importaciones`):
  `schemathesis` genera partes de archivo al azar, que no son imágenes ni PDF y gastan el turno
  único de procesamiento; sus respuestas las cubren `tests/integration/test_fotos.py` y
  `test_importaciones.py`. `DELETE …/foto` sí se prueba.
- Las tres líneas SSE (`GET /p/sesion/eventos`, `/op/eventos`, `/admin/eventos/{rid}`): abren una
  respuesta que no termina (10 min); las cubren las pruebas de `test_linea_*`. `POST /p/eventos`
  (la analítica) sí se prueba.
- `positive_data_acceptance` («un dato válido según el esquema debe aceptarse»): varios campos
  de texto se validan con reglas de Pydantic que JSON Schema no expresa (sin caracteres de
  control, con al menos un carácter visible, `app/schemas/comun.py`) y rutas sin parámetros que
  responden 410 o 409 por el estado. El 422 o el 410 declarado es ahí la respuesta correcta.
  Se pierde la señal «el esquema publicado es más estrecho que la validación» (04 §11, fila de
  T-4.9, dice dónde avisa `schemathesis` y qué no se ve).

**Mínimos.** Cada pasada falla si prueba menos operaciones de `MINIMO_*`: un `/openapi.json` que
pierde rutas no puede pasar en verde.

Cómo declarar una respuesta nueva para que esta prueba no falle: ver 04 §11, fila de T-4.9.

Sale con 0 si todas las pasadas pasan, con 1 si alguna encuentra un fallo y con 2 si no pudo
prepararse (API caída, entorno que no es desarrollo, semilla ausente).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.config import settings
from app.core.seguridad import COOKIE_INVITADO
from app.db.models import Mesa, OperadorRestaurante, Platillo, Restaurante
from app.services import llaves, permisos
from app.services.entrada import AutorPersonal

SLUG = "la-ceiba"
SEMILLA = 20261216
# Operaciones que quedan fuera de las pasadas, por método y ruta (lista cerrada: un patrón sobre
# la ruta atrapaba también `POST /p/eventos`, la analítica, y `DELETE …/foto`, que no son lo que
# se quería sacar). `tests/unit/test_probar_contrato.py` la compara con `app.openapi()`: una ruta
# SSE o multipart nueva, o una que desaparezca, la rompe.
LINEAS_SSE = (
    "GET /api/v1/p/sesion/eventos",
    "GET /api/v1/op/eventos",
    "GET /api/v1/admin/eventos/{rid}",
)
SUBIDAS = (
    "POST /api/v1/admin/platillos/{platillo_id}/foto",
    "POST /api/v1/admin/restaurantes/{rid}/importaciones",
)
EXCLUIDAS = (*LINEAS_SSE, *SUBIDAS)
SALIR = "POST /api/v1/p/mesa/salir"
# Todas las comprobaciones de `schemathesis` 4.36.2 menos `positive_data_acceptance` (ver arriba):
# listadas a propósito para que la exclusión se vea en el comando.
COMPROBACIONES = (
    "not_a_server_error",
    "status_code_conformance",
    "content_type_conformance",
    "response_headers_conformance",
    "response_schema_conformance",
    "negative_data_rejection",
    "missing_required_header",
    "unsupported_method",
    "allow_header_conformance",
    "use_after_free",
    "ensure_resource_availability",
    "ignored_auth",
    "object_level_authorization",
)
# Mínimo de operaciones que cada pasada debe probar (línea «Tested: N» del resumen de
# `schemathesis`): un `/openapi.json` que pierde rutas hace fallar el job en vez de pasar con menos.
# Origen: las de `/p` y «salir», medidas en la corrida de T-4.9 (04 §11, su fila); las dos tandas
# sin credencial, el 23 de diciembre de 2026 en la de T-4.41.
MINIMO_DE_LA_CARTA = 52
MINIMO_DEL_PANEL = 57
MINIMO_CON_COOKIE = 18
MINIMO_SALIR = 1
CODIGO_PREPARACION = 2
# Las rutas que sólo existen en la dirección del panel (`app.core.sitios.API_PANEL`).
RUTAS_DEL_PANEL = r"^/api/v1/admin"
RE_PROBADAS = re.compile(r"^\s*Tested:\s+(\d+)\s*$", re.MULTILINE)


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


def de_la_carta() -> dict[str, str]:
    return {"Host": settings.DOMINIO}


def del_panel() -> dict[str, str]:
    return {"Host": settings.DOMINIO_PANEL}


def exigir_direcciones(url: str) -> None:
    """La API conoce las mismas dos direcciones que este guion: sin eso todo sería 404."""
    panel = httpx.get(f"{url}/api/v1/admin/restaurantes", headers=del_panel(), timeout=5)
    if panel.status_code != 401:
        print(
            f"El panel ({settings.DOMINIO_PANEL}) respondió {panel.status_code} y no 401: la API "
            "y este guion deben correr con los mismos DOMINIO y DOMINIO_PANEL.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


def exigir_desarrollo(url: str) -> None:
    """En desarrollo FastAPI publica Swagger en `/docs`; en los demás entornos no."""
    if httpx.get(f"{url}/docs", headers=de_la_carta(), timeout=5).status_code != 200:
        print(
            "La API no corre con ENTORNO=desarrollo (no publica /docs): esta prueba y la "
            "semilla sólo valen en desarrollo.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


def exigir_avisos(url: str) -> None:
    """Los avisos al teléfono están encendidos (`AVISOS_LLAVE`)."""
    llave = httpx.get(f"{url}/api/v1/admin/avisos/llave", headers=del_panel(), timeout=5)
    if llave.status_code != 200:
        print(
            f"Los avisos al teléfono respondieron {llave.status_code} y no 200: la API corre sin "
            'AVISOS_LLAVE. Arráncala con AVISOS_LLAVE="$(openssl rand -base64 32)".',
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


async def _datos_de_la_semilla() -> tuple[str, str, str] | None:
    """(código público de la mesa 1, id de un platillo, secreto del QR de una llave nueva del
    dueño para esa mesa) de «La Ceiba», o `None` sin semilla. Desde T-4.22 escanear no une a
    nadie (Spec 004): la cookie del comensal sale de unirse con la llave, que se pide aquí al
    servicio, como el dueño, y sólo vive en memoria."""
    motor = create_async_engine(settings.DATABASE_URL)
    try:
        async with AsyncSession(motor, expire_on_commit=False) as sesion:
            mesa = await sesion.scalar(
                select(Mesa)
                .join(Restaurante, Restaurante.id == Mesa.restaurante_id)
                .where(Restaurante.slug == SLUG, Mesa.numero == 1)
            )
            platillo = await sesion.scalar(
                select(Platillo.id)
                .join(Restaurante, Restaurante.id == Platillo.restaurante_id)
                .where(Restaurante.slug == SLUG, Platillo.activo.is_(True))
                .order_by(Platillo.id)
                .limit(1)
            )
            if mesa is None or platillo is None:
                return None
            dueno = await sesion.scalar(
                select(OperadorRestaurante.usuario_id).where(
                    OperadorRestaurante.restaurante_id == mesa.restaurante_id,
                    OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
                    OperadorRestaurante.activo.is_(True),
                )
            )
            if dueno is None:
                return None
            dada = await llaves.dar_del_personal(
                sesion, mesa.restaurante_id, mesa.id, AutorPersonal(usuario_id=dueno)
            )
            return mesa.codigo_publico, str(platillo), dada.token
    finally:
        await motor.dispose()


def datos_de_la_semilla() -> tuple[str, str, str]:
    datos = asyncio.run(_datos_de_la_semilla())
    if datos is None:
        print("No hay «la-ceiba» sembrada: corre scripts/seed.py antes.", file=sys.stderr)
        raise SystemExit(CODIGO_PREPARACION)
    return datos


def cookie_de_invitado(url: str, codigo: str, llave: str) -> str:
    """Se une a la mesa 1 de la semilla con la llave y devuelve `carta_invitado=<pase>` listo
    para `-H Cookie`."""
    respuesta = httpx.post(
        f"{url}/api/v1/p/sesion/entrar",
        json={"codigo_mesa": codigo, "llave": llave},
        headers=de_la_carta(),
        timeout=10,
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


def llego_a_la_api(informe: Path) -> bool:
    """Si alguna respuesta de `/api/` pasó del 404 y del 410, que es lo que contesta la dirección
    equivocada. `informe` es el HAR de la pasada."""
    entradas = json.loads(informe.read_text(encoding="utf-8"))["log"]["entries"]
    return any(
        "/api/" in e["request"]["url"] and e["response"]["status"] not in (404, 410)
        for e in entradas
    )


def correr(
    url: str,
    contrato: Path,
    titulo: str,
    *extra: str,
    host: dict[str, str],
    ejemplos: int,
    semilla: int,
    minimo: int,
    config: Path | None = None,
    excluir: tuple[str, ...] = (),
) -> bool:
    """Una pasada de `schemathesis`. Falla si encuentra algo, si prueba menos de `minimo`
    operaciones (una lista de rutas que se encoge no puede pasar en verde) o si sus peticiones no
    llegaron a la API (`llego_a_la_api`)."""
    print(f"\n=== {titulo} ===", flush=True)
    informe = contrato.with_name("pasada.har")
    informe.unlink(missing_ok=True)
    orden = [
        "schemathesis",
        *(["--config-file", str(config)] if config else []),
        "run",
        str(contrato),
        "--url",
        url,
        *(arg for nombre, valor in host.items() for arg in ("-H", f"{nombre}: {valor}")),
        "--report-har-path",
        str(informe),
        "--checks",
        ",".join(COMPROBACIONES),
        "--max-examples",
        str(ejemplos),
        "--seed",
        str(semilla),
        "--workers",
        "1",
        *(arg for nombre in (*EXCLUIDAS, *excluir) for arg in ("--exclude-name", nombre)),
        "--suppress-health-check",
        "all",
        *extra,
    ]
    salida: list[str] = []
    with subprocess.Popen(
        orden, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
    ) as proceso:
        assert proceso.stdout is not None
        for linea in proceso.stdout:
            print(linea, end="", flush=True)
            salida.append(linea)
    probadas = RE_PROBADAS.findall("".join(salida))
    n = int(probadas[-1]) if probadas else 0
    if proceso.returncode != 0:
        return False
    if n < minimo:
        print(
            f"FALLA: la pasada probó {n} operaciones y se esperaban al menos {minimo}: "
            "¿`/openapi.json` perdió rutas?",
            file=sys.stderr,
        )
        return False
    if not llego_a_la_api(informe):
        print(
            "FALLA: ninguna respuesta pasó de 404 o 410: las peticiones no llegaron a la API "
            f"por {host}.",
            file=sys.stderr,
        )
        return False
    print(f"operaciones probadas: {n} (mínimo {minimo})")
    return True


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
    exigir_direcciones(url)
    exigir_desarrollo(url)
    exigir_avisos(url)
    codigo, platillo, llave = datos_de_la_semilla()
    cookie = cookie_de_invitado(url, codigo, llave)

    with tempfile.TemporaryDirectory() as carpeta:
        # Valores reales para los parámetros de ruta que el azar no acierta: sin ellos el menú
        # y el detalle del platillo sólo se prueban con un 404.
        config = Path(carpeta) / "schemathesis.toml"
        config.write_text(
            f'[parameters]\nslug = "{SLUG}"\nplatillo_id = "{platillo}"\n', encoding="utf-8"
        )
        # El contrato sólo se publica en la carta; las rutas del panel se prueban desde el archivo.
        contrato = Path(carpeta) / "openapi.json"
        publicado = httpx.get(f"{url}/openapi.json", headers=de_la_carta(), timeout=10)
        contrato.write_bytes(publicado.raise_for_status().content)
        pasadas = {
            "sin credencial, carta": correr(
                url,
                contrato,
                "Las rutas de la carta, sin credencial",
                "--exclude-path-regex",
                RUTAS_DEL_PANEL,
                host=de_la_carta(),
                ejemplos=args.ejemplos,
                semilla=args.semilla,
                minimo=MINIMO_DE_LA_CARTA,
                config=config,
            ),
            "sin credencial, panel": correr(
                url,
                contrato,
                "Las rutas del panel, sin credencial",
                "--include-path-regex",
                RUTAS_DEL_PANEL,
                host=del_panel(),
                ejemplos=args.ejemplos,
                semilla=args.semilla,
                minimo=MINIMO_DEL_PANEL,
                config=config,
            ),
            "con cookie de invitado": correr(
                url,
                contrato,
                "Rutas de /p con la cookie de invitado de la mesa 1",
                "-H",
                f"Cookie: {cookie}",
                "--include-path-regex",
                r"^/api/v1/p/",
                "--rate-limit",
                "110/m",
                host=de_la_carta(),
                ejemplos=args.ejemplos_con_cookie,
                semilla=args.semilla,
                minimo=MINIMO_CON_COOKIE,
                config=config,
                excluir=(SALIR,),
            ),
            # Salir retira al miembro: va aparte y al final, porque después todo da 403.
            "salir": correr(
                url,
                contrato,
                "Salir de la mesa (retira al miembro de la cookie)",
                "-H",
                f"Cookie: {cookie}",
                "--include-name",
                SALIR,
                host=de_la_carta(),
                ejemplos=args.ejemplos_con_cookie,
                semilla=args.semilla,
                minimo=MINIMO_SALIR,
            ),
        }
    print("\n" + " · ".join(f"{n}: {'ok' if bien else 'FALLA'}" for n, bien in pasadas.items()))
    return 0 if all(pasadas.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
