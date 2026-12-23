"""Cuántas fotos sin dueño hay en el almacén y cuánto pesan (T-4.44, 05 §4.1). **Sólo cuenta.**

    uv run python scripts/fotos_sin_dueno.py

Compara lo que hay en R2 con lo que nombran los platillos y con el libro de lo que espera su borrado
(`foto_por_borrar`). Lo que no está en ninguno de los dos es de antes de T-4.44, o de una versión que
no conoce el libro: el trabajo de fondo no lo borra, y qué hacer con eso se decide con esta cuenta.

**No borra, y no tiene con qué:**

- No importa el almacén de la aplicación. Su cliente es propio y `_solo_listar` rechaza, antes de
  armar la petición, cualquier operación que no sea `ListObjectsV2`.
- La conexión a la base es de sólo lectura (`default_transaction_read_only`), con plazo, y se suelta
  al terminar.
- No escribe ningún archivo, y no dice cuáles son: ni claves, ni direcciones, ni credenciales.

Mira sólo las carpetas de fotos (`platillos/` y `originales/`). El bucket privado guarda además los
respaldos y los PDF de las cartas: de ésos no lista nada.

Contra staging o producción se corre **dentro** del contenedor de la API (05 §4.1).

Sale con 0 si imprimió la cuenta y con 1 si faltan variables o si R2 o la base no respondieron.
"""

from __future__ import annotations

import argparse
import asyncio
import re
import sys
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:  # `python scripts/fotos_sin_dueno.py` no pone la raíz en el path
    sys.path.insert(0, str(RAIZ))

PATRON_VARIABLE = re.compile(r"\b(?:[A-Z][A-Z0-9]*_[A-Z0-9_]+|DOMINIO)\b")
try:
    from app.core.config import settings
except ValidationError as error:
    # Los nombres y nada más: el mensaje de una variable que no vale puede traer su valor.
    _nombres: set[str] = set()
    for _e in error.errors():
        _antes = _e["msg"].partition("ENTORNO")[0]
        _nombres |= {str(_e["loc"][0])} if _e["loc"] else set(PATRON_VARIABLE.findall(_antes))
    raise SystemExit(
        f"Faltan variables de la API o no valen: {', '.join(sorted(_nombres))}. "
        "El guion las toma del servicio donde corre (05 §4.1)."
    ) from None

from app.db.models import FotoPorBorrar, Platillo, Restaurante  # noqa: E402
from app.services.fotos_sin_uso import (  # noqa: E402
    CARPETAS,
    PLAZO,
    PLAZO_DIAS,
    Archivo,
    Bucket,
    archivo_en,
    archivos_de,
)

AJUSTES_DE_LA_CONEXION = {
    "application_name": "carta-fotos-sin-dueno",  # para reconocerla en `pg_stat_activity`
    "default_transaction_read_only": "on",
    "statement_timeout": "10000",  # [supuesto], como el reporte semanal
}
UNICA_OPERACION = "ListObjectsV2"


class Objeto(NamedTuple):
    archivo: Archivo
    bytes: int
    guardado_en: datetime


# ---------------------------------------------------------------------------
# Lo que hay en el almacén
# ---------------------------------------------------------------------------


def _solo_listar(model: Any, **_: Any) -> None:
    if model.name != UNICA_OPERACION:
        raise PermissionError(f"Este guion sólo lista: {model.name} no está permitido.")


def cliente_que_solo_lista() -> Any:
    llave = settings.R2_SECRET_ACCESS_KEY
    cliente = boto3.session.Session().client(
        "s3",
        endpoint_url=settings.R2_ENDPOINT,
        aws_access_key_id=settings.R2_ACCESS_KEY_ID,
        aws_secret_access_key=llave.get_secret_value() if llave else None,
        config=Config(
            region_name="auto",
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=3,
            read_timeout=30,
            retries={"max_attempts": 3, "mode": "standard"},
        ),
    )
    cliente.meta.events.register_first("before-parameter-build.s3", _solo_listar)
    return cliente


def _en_la_nube() -> Iterator[Objeto]:
    cliente = cliente_que_solo_lista()
    buckets: dict[Bucket, str | None] = {
        "publico": settings.R2_BUCKET_PUBLICO,
        "privado": settings.R2_BUCKET_PRIVADO,
    }
    for bucket, nombre in buckets.items():
        paginas = cliente.get_paginator("list_objects_v2").paginate(
            Bucket=nombre, Prefix=f"{CARPETAS[bucket]}/"
        )
        for pagina in paginas:
            for o in pagina.get("Contents", []):
                yield Objeto(Archivo(bucket, o["Key"]), int(o["Size"]), o["LastModified"])


def _en_la_carpeta() -> Iterator[Objeto]:
    """El almacén local de desarrollo."""
    for bucket, carpeta in CARPETAS.items():
        raiz = Path(settings.ALMACEN_LOCAL_RUTA) / bucket
        for ruta in (raiz / carpeta).rglob("*"):
            if ruta.is_file():
                datos = ruta.stat()
                yield Objeto(
                    Archivo(bucket, ruta.relative_to(raiz).as_posix()),
                    datos.st_size,
                    datetime.fromtimestamp(datos.st_mtime, UTC),
                )


def listar() -> list[Objeto]:
    return list(_en_la_nube() if settings.almacen_en_nube else _en_la_carpeta())


# ---------------------------------------------------------------------------
# Lo que dice la base
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Libro:
    nombrados: frozenset[Archivo]
    pendientes: frozenset[Archivo]


async def leer_libro() -> Libro:
    motor = create_async_engine(
        settings.DATABASE_URL,
        poolclass=NullPool,
        isolation_level="REPEATABLE READ",
        connect_args={"timeout": 10, "server_settings": AJUSTES_DE_LA_CONEXION},
        hide_parameters=True,
    )
    try:
        async with motor.connect() as c:
            platillos = await c.execute(
                select(
                    Platillo.restaurante_id,
                    Platillo.foto_url,
                    Platillo.foto_thumb_url,
                    Platillo.foto_detalle_url,
                    Platillo.foto_original_url,
                )
            )
            nombrados = {archivo for fila in platillos for archivo in archivos_de(fila)}
            for rid, logo in await c.execute(select(Restaurante.id, Restaurante.logo_url)):
                archivo = archivo_en("publico", rid, logo)
                if archivo is not None:
                    nombrados.add(archivo)
            filas = await c.execute(select(FotoPorBorrar.bucket, FotoPorBorrar.clave))
            pendientes = {Archivo(fila.bucket, fila.clave) for fila in filas}
        return Libro(frozenset(nombrados), frozenset(pendientes))
    finally:
        await motor.dispose()


# ---------------------------------------------------------------------------
# La cuenta
# ---------------------------------------------------------------------------


def _peso(total: int) -> str:
    return f"{total / 1_000_000:,.1f} MB"


def _renglon(que: str, objetos: Sequence[Objeto]) -> str:
    celdas = []
    for de in (
        [o for o in objetos if o.archivo.bucket == "publico"],
        [o for o in objetos if o.archivo.bucket == "privado"],
        objetos,
    ):
        celdas.append(f"{len(de):,} · {_peso(sum(o.bytes for o in de))}")
    return f"| {que} | {' | '.join(celdas)} |"


def escribir(objetos: Sequence[Objeto], antes: Libro, despues: Libro, ahora: datetime) -> str:
    """`antes` y `despues` son la base a los dos lados de la lista: lo que se subió o se quitó
    mientras tanto no cuenta como sin dueño ni como perdido."""
    en_uso = [o for o in objetos if o.archivo in despues.nombrados]
    pendientes = [
        o for o in objetos if o.archivo in despues.pendientes and o.archivo not in despues.nombrados
    ]
    conocidos = despues.nombrados | despues.pendientes | antes.nombrados | antes.pendientes
    sin_dueno = [o for o in objetos if o.archivo not in conocidos]
    viejas = [o for o in sin_dueno if o.guardado_en <= ahora - PLAZO]
    faltan = (antes.nombrados & despues.nombrados) - {o.archivo for o in objetos}
    lineas = [
        f"# Fotos en el almacén, {ahora:%Y-%m-%d %H:%M} UTC",
        "",
        "| Archivos | Variantes (público) | Originales (privado) | Los dos |",
        "|---|---|---|---|",
        _renglon("En uso: los nombra un platillo o el logo", en_uso),
        _renglon(f"Esperan sus {PLAZO_DIAS} días para borrarse", pendientes),
        _renglon("**Sin dueño: nadie los nombra ni los espera**", sin_dueno),
        _renglon(f"— de ellos, guardados hace más de {PLAZO_DIAS} días", viejas),
        _renglon("Todos", objetos),
        "",
    ]
    if faltan:
        lineas += [f"**Faltan {len(faltan):,}:** un platillo los nombra y no están.", ""]
    lineas += ["Sólo es una cuenta: no se borró nada.", ""]
    return "\n".join(lineas)


async def contar() -> str:
    antes = await leer_libro()
    objetos = await asyncio.to_thread(listar)
    return escribir(objetos, antes, await leer_libro(), datetime.now(UTC))


def main(argv: Sequence[str] | None = None) -> int:
    argparse.ArgumentParser(
        description="Cuenta las fotos sin dueño que hay en el almacén y lo que pesan. No borra nada."
    ).parse_args(argv)
    try:
        cuenta = asyncio.run(contar())
    except (BotoCoreError, ClientError) as error:
        # Sólo el tipo: el mensaje puede traer la dirección del almacén o el nombre del bucket.
        print(f"El almacén no respondió ({type(error).__name__}).", file=sys.stderr)
        return 1
    except (SQLAlchemyError, OSError) as error:
        print(f"La base no respondió ({type(error).__name__}).", file=sys.stderr)
        return 1
    # En bytes: con otra codificación en la terminal del contenedor, un acento tumbaría el guion.
    sys.stdout.buffer.write(cuenta.encode())
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
