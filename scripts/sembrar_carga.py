"""Siembra de las pruebas de carga (T-4.4, skill `/carga`, 05 §7): restaurantes de prueba listos
para que los robots de `pruebas/carga/` los usen.

    ENTORNO=desarrollo DATABASE_URL=…/carta_carga_t44 \\
        uv run python scripts/sembrar_carga.py --restaurantes 100 --mesas 6 --personal 3 \\
        --platillos 100 --salida /ruta/fuera/del/repo/manifiesto.json

Crea, **con los servicios reales** (como `scripts/seed.py`: invariantes, hashes y disparadores
quedan como en producción), `--restaurantes` restaurantes `carga-001`, `carga-002`… cada uno con su
dueño (un usuario con `firebase_uid` ficticio `carga-NNN`, que ningún token de Firebase emite),
`--platillos` platillos en 5 categorías, `--mesas` mesas de `--capacidad` lugares y `--personal`
meseros con un PIN al azar (`--desde` elige el número del primero, para sembrar restaurantes de
otra forma en otra serie). Por corrida autoriza **un aparato nuevo** por restaurante (la fila con
el SHA-256 de su secreto, como `tests/aparato_pruebas.py`) y da de baja los de corridas anteriores.

**Idempotente y sin borrar nada** (regla dura 9): un restaurante que ya existe se reutiliza y sólo
se completa lo que falta; al personal que ya existe se le reasigna un PIN nuevo (revoca sus
sesiones). Las mesas que una corrida anterior dejó abiertas se liberan como su dueño (sus comandas
pendientes se sirven antes con `comanda.servir`, y la mesa con `ciclo.liberar` con cargos, o
`ciclo.mesa_limpia` si está pagada: queda su marca en el historial). `--solo-liberar`
sólo hace eso, sin tocar PIN ni aparatos (el manifiesto sigue valiendo), y `--retirar` deja
inactivos los restaurantes `carga-*` (baja lógica); los dos terminan ahí.

**Dónde corre:** con `ENTORNO=desarrollo` sólo contra una base cuyo nombre lleve `carga` (una base
nueva para medir, nunca `carta_db` ni la de pruebas), y con `ENTORNO=staging` sólo con
`--confirmo-staging` (lo corre Calvin con la URL de la base de staging; esta sesión no tiene acceso
a ella, 04 §8 T-4.4, nota de la maestra punto 5). Nunca con `produccion`: sale con 2 sin conectarse.

**El manifiesto** (`--salida`) lleva credenciales de prueba en claro (los códigos de las mesas, los
PIN y la cookie de cada aparato): se escribe con permisos 0600 y **se niega a escribirse dentro
del repositorio**. Nunca se sube ni se pega en un chat. Sin FastAPI.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import func, select, update

from app.core.config import settings
from app.core.seguridad import CredencialAparato, hash_secreto, nuevo_secreto
from app.db.models import (
    AparatoPersonal,
    CategoriaMenu,
    Comanda,
    Mesa,
    OperadorRestaurante,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    RolPersonal,
    SesionGrupal,
)
from app.services import ciclo, comanda, menu, mesas, operadores, personal
from app.services.entrada import AutorPersonal
from app.services.sesion import ESTADOS_VIVOS

PREFIJO = "carga-"
PROVEEDOR = "google"  # el CHECK de `usuario` sólo admite google o email_link
CATEGORIAS = ("Entradas", "Tacos", "Platos fuertes", "Bebidas", "Postres")
NOMBRE_APARATO = "Robot de carga"
CODIGO_ENTORNO = 2
RAIZ_REPO = Path(__file__).resolve().parent.parent


class Negativa(Exception):  # noqa: N818 — una negativa del guion, no un error de programación
    """El guion no corre aquí (entorno, base o salida): sale con `CODIGO_ENTORNO`."""


def nombre_de_base(url: str) -> str:
    return urlsplit(url).path.lstrip("/")


def exigir_entorno(confirmo_staging: bool) -> None:
    entorno = settings.ENTORNO
    if entorno == "desarrollo":
        if "carga" not in nombre_de_base(settings.DATABASE_URL):
            raise Negativa(
                "con ENTORNO=desarrollo sólo siembra una base cuyo nombre lleve «carga» "
                "(crea una nueva: el hook no deja borrar bases)"
            )
        return
    if entorno == "staging":
        if not confirmo_staging:
            raise Negativa("contra staging hace falta --confirmo-staging (lo corre Calvin)")
        return
    raise Negativa(f"no corre con ENTORNO={entorno}: sólo desarrollo (base de carga) o staging")


def exigir_salida(ruta: Path) -> Path:
    destino = ruta.expanduser().resolve()
    if destino == RAIZ_REPO or RAIZ_REPO in destino.parents:
        raise Negativa(
            "el manifiesto lleva credenciales de prueba: escríbelo fuera del repositorio"
        )
    return destino


def slug_de(n: int) -> str:
    return f"{PREFIJO}{n:03d}"


def pin_nuevo() -> str:
    return f"{secrets.randbelow(10**6):06d}"


async def _restaurante(sesion: Any, n: int) -> Restaurante:
    slug = slug_de(n)
    existente = await sesion.scalar(select(Restaurante).where(Restaurante.slug == slug))
    if existente is not None:
        if not existente.activo:
            existente.activo = True
            await sesion.commit()
        return existente
    usuario = await operadores.usuario_de_identidad(sesion, slug, PROVEEDOR, f"Dueño {slug}")
    return await operadores.crear_restaurante(
        sesion, usuario, {"nombre": f"Carga {n:03d}", "slug": slug}
    )


async def _platillos(sesion: Any, rid: Any, cuantos: int) -> int:
    hay = await sesion.scalar(
        select(func.count()).select_from(Platillo).where(Platillo.restaurante_id == rid)
    )
    if (hay or 0) >= cuantos:
        return int(hay or 0)
    categorias = list(
        (
            await sesion.scalars(
                select(CategoriaMenu.id)
                .where(CategoriaMenu.restaurante_id == rid)
                .order_by(CategoriaMenu.orden)
            )
        ).all()
    )
    for nombre in CATEGORIAS[len(categorias) :]:
        categorias.append((await menu.crear_categoria(sesion, rid, nombre)).id)
    for i in range(int(hay or 0), cuantos):
        await menu.crear_platillo(
            sesion,
            rid,
            {
                "categoria_id": categorias[i % len(categorias)],
                "nombre": f"Platillo {i + 1:03d}",
                "descripcion": "Platillo de la prueba de carga.",
                "precio": Decimal(45 + (i * 7) % 180),
                "alergenos": [],
                "etiquetas": [],
                "destacado": i < 3,
                "disponible": True,
            },
        )
    return cuantos


async def _mesas(sesion: Any, rid: Any, cuantas: int, capacidad: int) -> list[Mesa]:
    activas = list(
        (
            await sesion.scalars(
                select(Mesa).where(Mesa.restaurante_id == rid, Mesa.activa.is_(True))
            )
        ).all()
    )
    if len(activas) < cuantas:
        await mesas.crear_mesas(sesion, rid, cuantas - len(activas), capacidad)
    return list(
        (
            await sesion.scalars(
                select(Mesa)
                .where(Mesa.restaurante_id == rid, Mesa.activa.is_(True))
                .order_by(Mesa.numero)
                .limit(cuantas)
            )
        ).all()
    )


async def _personal(sesion: Any, rid: Any, cuantos: int) -> list[dict[str, str]]:
    activos = list(
        (
            await sesion.scalars(
                select(PersonalRestaurante)
                .where(
                    PersonalRestaurante.restaurante_id == rid,
                    PersonalRestaurante.activo.is_(True),
                )
                .order_by(PersonalRestaurante.nombre)
            )
        ).all()
    )
    salida = []
    for persona in activos[:cuantos]:
        pin = pin_nuevo()
        await personal.reasignar_pin(sesion, persona.id, rid, pin)
        salida.append({"id": str(persona.id), "nombre": persona.nombre, "pin": pin})
    for i in range(len(activos), cuantos):
        pin = pin_nuevo()
        persona = await personal.crear_personal(
            sesion, rid, f"Robot {i + 1:02d}", RolPersonal.mesero, pin
        )
        salida.append({"id": str(persona.id), "nombre": persona.nombre, "pin": pin})
    return salida


async def _aparato(sesion: Any, rid: Any) -> str:
    """Da de baja los aparatos de corridas anteriores y autoriza uno nuevo."""
    await sesion.execute(
        update(AparatoPersonal)
        .where(
            AparatoPersonal.restaurante_id == rid,
            AparatoPersonal.nombre == NOMBRE_APARATO,
            AparatoPersonal.activo.is_(True),
        )
        .values(activo=False, baja_en=func.clock_timestamp(), motivo_baja="dueno")
    )
    secreto = nuevo_secreto()
    aparato = AparatoPersonal(
        restaurante_id=rid, nombre=NOMBRE_APARATO, secreto_hash=hash_secreto(secreto)
    )
    sesion.add(aparato)
    await sesion.commit()
    return CredencialAparato(aparato.id, secreto).valor


async def liberar_mesas(sesion: Any, rid: Any) -> int:
    """Deja libres las mesas del restaurante (una corrida anterior las deja abiertas): como su
    dueño, «Mesa limpia» si la mesa está pagada y si no «Liberar» con cargos, con el servicio real
    (`app.services.ciclo`, que deja su marca en el historial; nada se borra)."""
    dueno = await sesion.scalar(
        select(OperadorRestaurante.usuario_id).where(
            OperadorRestaurante.restaurante_id == rid, OperadorRestaurante.activo.is_(True)
        )
    )
    if dueno is None:
        return 0
    autor = AutorPersonal(usuario_id=dueno)
    # Las comandas que una corrida dejó sin servir se sirven antes (como el dueño): una comanda
    # nunca se pierde (regla dura 8) y, sin esto, `GET /op/comandas` las arrastra corrida tras
    # corrida (no tiene tope, nota del brief de T-4.4).
    pendientes = (
        await sesion.scalars(
            select(Comanda.id).where(
                Comanda.restaurante_id == rid,
                Comanda.estado.in_(("abierta", "atendida")),
            )
        )
    ).all()
    for comanda_id in pendientes:
        await comanda.servir(sesion, rid, comanda_id, None, usuario_id=dueno)
    vivas = list(
        (
            await sesion.execute(
                select(SesionGrupal.id, SesionGrupal.estado).where(
                    SesionGrupal.restaurante_id == rid, SesionGrupal.estado.in_(ESTADOS_VIVOS)
                )
            )
        ).all()
    )
    for sesion_id, estado in vivas:
        if estado == "pagada":
            await ciclo.mesa_limpia(sesion, rid, sesion_id, autor)
        else:
            await ciclo.liberar(sesion, rid, sesion_id, autor, con_cargos=True)
    return len(vivas)


async def solo_liberar() -> int:
    from app.db.database import async_session, close_db

    total = 0
    try:
        async with async_session() as sesion:
            ids = (
                await sesion.scalars(
                    select(Restaurante.id).where(
                        Restaurante.slug.like(f"{PREFIJO}%"), Restaurante.activo.is_(True)
                    )
                )
            ).all()
            for rid in ids:
                total += await liberar_mesas(sesion, rid)
    finally:
        await close_db()
    return total


async def sembrar(argumentos: argparse.Namespace) -> dict[str, Any]:
    from app.db.database import async_session, close_db

    restaurantes = []
    try:
        async with async_session() as sesion:
            for n in range(argumentos.desde, argumentos.desde + argumentos.restaurantes):
                restaurante = await _restaurante(sesion, n)
                rid = restaurante.id
                await liberar_mesas(sesion, rid)
                platillos = await _platillos(sesion, rid, argumentos.platillos)
                mesas_ = await _mesas(sesion, rid, argumentos.mesas, argumentos.capacidad)
                personas = await _personal(sesion, rid, argumentos.personal)
                aparato = await _aparato(sesion, rid)
                restaurantes.append(
                    {
                        "id": str(rid),
                        "slug": restaurante.slug,
                        "platillos": platillos,
                        "mesas": [
                            {"id": str(m.id), "numero": m.numero, "codigo": m.codigo_publico}
                            for m in mesas_
                        ],
                        "personal": personas,
                        "aparato": aparato,
                    }
                )
                print(f"  {restaurante.slug}: listo", file=sys.stderr)
    finally:
        await close_db()
    return {
        "entorno": settings.ENTORNO,
        "base": nombre_de_base(settings.DATABASE_URL),
        "capacidad": argumentos.capacidad,
        "restaurantes": restaurantes,
    }


async def retirar() -> int:
    from app.db.database import async_session, close_db

    try:
        async with async_session() as sesion:
            hechos = await sesion.execute(
                update(Restaurante)
                .where(Restaurante.slug.like(f"{PREFIJO}%"), Restaurante.activo.is_(True))
                .values(activo=False)
            )
            await sesion.commit()
            return int(getattr(hechos, "rowcount", 0) or 0)
    finally:
        await close_db()


def leer_argumentos(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0] if __doc__ else None)
    p.add_argument("--restaurantes", type=int, default=10)
    p.add_argument("--desde", type=int, default=1, help="número del primero (carga-NNN)")
    p.add_argument("--mesas", type=int, default=6, help="por restaurante (Chef: 6)")
    p.add_argument("--capacidad", type=int, default=12, help="lugares por mesa")
    p.add_argument("--personal", type=int, default=3, help="por restaurante (Chef: 3)")
    p.add_argument("--platillos", type=int, default=50, help="por restaurante (Chef: 50)")
    p.add_argument("--salida", type=Path, help="manifiesto JSON, fuera del repositorio")
    p.add_argument("--retirar", action="store_true", help="baja lógica de los carga-*")
    p.add_argument(
        "--solo-liberar", action="store_true", help="sólo deja libres las mesas de los carga-*"
    )
    p.add_argument("--confirmo-staging", action="store_true")
    a = p.parse_args(argv)
    if not (a.retirar or a.solo_liberar) and a.salida is None:
        p.error("falta --salida")
    for campo, minimo, maximo in (
        ("restaurantes", 1, 999),
        ("desde", 1, 999),
        ("mesas", 1, mesas.MAX_MESAS_ACTIVAS),
        ("capacidad", 1, 12),
        ("personal", 1, personal.MAX_PERSONAL_ACTIVO),
        ("platillos", 1, 1000),
    ):
        valor = getattr(a, campo)
        if not minimo <= valor <= maximo:
            p.error(f"--{campo} entre {minimo} y {maximo}")
    return a


def main(argv: list[str] | None = None) -> int:
    argumentos = leer_argumentos(argv)
    try:
        exigir_entorno(argumentos.confirmo_staging)
        if argumentos.retirar:
            print(f"Restaurantes de carga dados de baja: {asyncio.run(retirar())}")
            return 0
        if argumentos.solo_liberar:
            print(f"Mesas de carga liberadas: {asyncio.run(solo_liberar())}")
            return 0
        destino = exigir_salida(argumentos.salida)
    except Negativa as negativa:
        print(f"scripts/sembrar_carga.py: {negativa}. No se tocó nada.", file=sys.stderr)
        return CODIGO_ENTORNO
    manifiesto = asyncio.run(sembrar(argumentos))
    descriptor = os.open(destino, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as archivo:
        json.dump(manifiesto, archivo, ensure_ascii=False, indent=1)
    os.chmod(destino, 0o600)
    total_mesas = sum(len(r["mesas"]) for r in manifiesto["restaurantes"])
    print(
        f"Sembrados {len(manifiesto['restaurantes'])} restaurantes de carga y {total_mesas} mesas "
        f"en «{manifiesto['base']}». Manifiesto (con credenciales de prueba): {destino}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
