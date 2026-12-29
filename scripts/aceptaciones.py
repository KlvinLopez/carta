"""A quién escribirle de cada restaurante, y quién ha aceptado los términos (T-4.116, ADR-027 §7).

    python scripts/aceptaciones.py

Para avisar que cambian los términos o un proveedor (30 días antes) y para una falla de seguridad (términos
§9, 72 horas). Lo corre alguien de Carta, **dentro** del contenedor de la API, como dice 05 §12, que también
dice cuándo se manda cada correo. Salen **todos** los restaurantes, también los cerrados: Carta sigue
guardando sus datos. También con los textos legales sin publicar.

**Son correos y nombres de personas, y salen sólo por esta terminal.** No escribe archivos, no registra
nada y de un error dice su tipo, nunca su mensaje. Abre una sola conexión, de sólo lectura y con plazo.
Lo que dice de cada quien sale de `app/services/aceptaciones.py`; aquí sólo se escribe.

Sale con 0 si imprimió la lista; con 1 si la base no respondió o faltan variables de la API; con 2 si la
línea lleva algo de más.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:  # `python scripts/aceptaciones.py` no pone la raíz en el path
    sys.path.insert(0, str(RAIZ))

try:
    from app.core.config import settings
except ValidationError as error:
    # Los nombres y nada más: el mensaje de una variable que no vale puede traer su valor.
    _nombres = {str(e["loc"][0]) for e in error.errors() if e["loc"]}
    raise SystemExit(
        f"Faltan variables de la API o no valen: {', '.join(sorted(_nombres)) or 'varias'}. "
        "El comando las toma del servicio donde corre (05 §12)."
    ) from None

from app.core.textos_legales import fecha_larga  # noqa: E402
from app.services import aceptaciones  # noqa: E402
from app.services.aceptaciones import Aceptacion, Contrato, Destinatario, Terminos  # noqa: E402
from app.services.alertas import nombre_citado  # noqa: E402
from app.services.analitica import dia_del_restaurante  # noqa: E402

CONEXION_TIMEOUT_S = 10
PLAZO_SENTENCIA_MS = 10_000
AJUSTES_DE_LA_CONEXION = {
    "application_name": "carta-aceptaciones",  # para reconocerla en `pg_stat_activity`
    "default_transaction_read_only": "on",
    "statement_timeout": str(PLAZO_SENTENCIA_MS),
}


def _cuantos(n: int, uno: str, varios: str) -> str:
    return f"{n} {uno if n == 1 else varios}"


def _acepto(a: Aceptacion, zona: str) -> str:
    dia = fecha_larga(dia_del_restaurante(a.aceptada_en, zona))
    return f"aceptó la versión {a.version} el {dia}"


def _nombre(d: Destinatario) -> str:
    return nombre_citado(d.nombre) if d.nombre else "Sin nombre"


def _estado(c: Contrato) -> str:
    if c.abierto:
        return "abierto"
    return "dado de baja por su dueño" if c.lo_cerro_su_dueno else "cerrado por Carta"


def _restaurante(c: Contrato, terminos: Terminos | None) -> list[str]:
    lineas = [f"{nombre_citado(c.nombre)} ({c.slug}), {_estado(c)}"]
    if terminos is not None:
        lineas[0] += ". FALTA ACEPTAR" if c.falta(terminos) else ". Aceptado"
    for d in c.duenos:
        acepto = _acepto(d.aceptada, c.zona_horaria) if d.aceptada else "no ha aceptado"
        lineas += [
            f"  {_nombre(d)}: {acepto}",
            f"    {d.correo or f'Su correo se busca en Firebase: {d.firebase_uid}'}",
        ]
    lineas += [f"  Alguien que ya no es su dueño: {_acepto(a, c.zona_horaria)}" for a in c.de_antes]
    if c.correo_del_restaurante:
        lineas += [
            "  Correo comprobado con el botón, que puede no ser de un dueño:",
            f"    {c.correo_del_restaurante}",
        ]
    elif not c.duenos:
        lineas.append("  No tiene dueño: no hay a quién escribirle.")
    return lineas


def escribir(contratos: Sequence[Contrato], terminos: Terminos | None) -> str:
    abiertos = sum(c.abierto for c in contratos)
    lineas = [
        "Son datos de personas: no los guardes, no los pegues en un chat y cierra la terminal al terminar.",
        "",
        f"{_cuantos(len(contratos), 'restaurante', 'restaurantes')}: "
        f"{_cuantos(abiertos, 'abierto', 'abiertos')} y "
        f"{_cuantos(len(contratos) - abiertos, 'cerrado', 'cerrados')}.",
    ]
    if terminos is None:
        lineas.append(
            "Los textos legales no están publicados: todavía nadie puede aceptar los términos."
        )
    else:
        faltan = sum(c.falta(terminos) for c in contratos)
        lineas.append(
            f"Hoy vale la versión {terminos.version} de los términos. "
            f"{_cuantos(faltan, 'restaurante no la ha', 'restaurantes no la han')} aceptado."
            if terminos.pedida == terminos.version
            else f"Hoy vale la versión {terminos.version} de los términos, que no pide aceptarse otra vez. "
            f"{_cuantos(faltan, 'restaurante no ha', 'restaurantes no han')} aceptado la "
            f"{terminos.pedida} ni una más nueva."
        )
    for c in contratos:
        lineas += ["", *_restaurante(c, terminos)]

    # Una vez cada quien, aunque tenga varios restaurantes.
    duenos = [d for c in contratos for d in c.duenos]
    correos = dict.fromkeys(c.correo for c in contratos if c.correo)
    sin_correo = dict.fromkeys(d.firebase_uid for d in duenos if not d.correo)
    if correos:
        lineas += ["", f"Correos comprobados ({len(correos)}):", "", *map(str, correos)]
    if sin_correo:
        lineas += [
            "",
            f"Cuentas cuyo correo se busca en Firebase, en Authentication ({len(sin_correo)}):",
            "",
            *sin_correo,
        ]
    if duenos:
        lineas += [
            "",
            "Escribe uno por uno, o a todos con copia oculta (CCO): nadie debe ver el correo de otro.",
        ]
    return "\n".join(lineas) + "\n"


async def _correr() -> str:
    motor = create_async_engine(
        settings.DATABASE_URL,
        poolclass=NullPool,
        isolation_level="REPEATABLE READ",
        connect_args={"timeout": CONEXION_TIMEOUT_S, "server_settings": AJUSTES_DE_LA_CONEXION},
        hide_parameters=True,
    )
    try:
        async with AsyncSession(motor) as sesion:
            return escribir(await aceptaciones.todos(sesion), aceptaciones.terminos_de_hoy())
    finally:
        await motor.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    argparse.ArgumentParser(
        description="A quién escribirle de cada restaurante, y quién ha aceptado los términos."
    ).parse_args(argv)
    try:
        lista = asyncio.run(_correr())
    except (SQLAlchemyError, OSError) as error:
        # Sólo el tipo: el mensaje de un fallo de conexión puede traer el host y el usuario.
        print(f"La base no respondió ({type(error).__name__}).", file=sys.stderr)
        return 1
    # En bytes: con otra codificación en la terminal del contenedor, un acento tumbaría el comando.
    sys.stdout.buffer.write(lista.encode())
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
