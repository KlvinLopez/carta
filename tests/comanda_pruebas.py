"""Ayudantes de las pruebas de rutas de la orden y la comanda (T-3.2): hablar como comensal con
`/p/orden/*` y leer lo que quedó en la base; y una mesa con datos **confirmados** de verdad
para las carreras de dos conexiones (`mesa_confirmada`, para la fixture `mesa_real` de cada módulo)."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from httpx import AsyncClient, Response
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.seguridad import Invitado
from app.db.models import CategoriaMenu, Comanda, Mesa, Platillo, Restaurante
from app.services import orden
from app.services import sesion as servicio_sesion
from tests.borrado_pruebas import borrado_fisico
from tests.fabricas import codigo_de_mesa
from tests.invitado_pruebas import P, con_token, entrar
from tests.llave_pruebas import entrar_con_llave


async def comensales(cliente: AsyncClient, codigo: str, cuantos: int) -> list[str]:
    """`cuantos` comensales en la mesa; regresa sus tokens."""
    tokens = []
    for _ in range(cuantos):
        respuesta, token = await entrar(cliente, codigo)
        assert respuesta.status_code == 200, respuesta.text
        assert token is not None
        tokens.append(token)
    return tokens


async def agregar(
    cliente: AsyncClient, token: str, platillo_id: UUID, cantidad: int = 1, **extra: Any
) -> Response:
    cuerpo = {"platillo_id": str(platillo_id), "cantidad": cantidad, **extra}
    return await cliente.post(f"{P}/orden/items", json=cuerpo, headers=con_token(token))


async def confirmar(cliente: AsyncClient, token: str, clave: str | None = None) -> Response:
    cabeceras = con_token(token)
    if clave is not None:
        cabeceras["Idempotency-Key"] = clave
    return await cliente.post(f"{P}/orden/confirmar", headers=cabeceras)


async def no_voy_a_pedir(cliente: AsyncClient, token: str, clave: str | None = None) -> Response:
    cabeceras = con_token(token)
    if clave is not None:
        cabeceras["Idempotency-Key"] = clave
    return await cliente.post(f"{P}/orden/no-voy-a-pedir", headers=cabeceras)


async def deshacer(cliente: AsyncClient, token: str) -> Response:
    return await cliente.post(f"{P}/orden/deshacer", headers=con_token(token))


async def pedir_y_confirmar(cliente: AsyncClient, token: str, platillo_id: UUID) -> Response:
    agregado = await agregar(cliente, token, platillo_id)
    assert agregado.status_code == 201, agregado.text
    respuesta = await confirmar(cliente, token)
    assert respuesta.status_code == 200, respuesta.text
    return respuesta


async def comandas_de(sesion: AsyncSession, sesion_id: UUID | str) -> list[Comanda]:
    return list(
        (
            await sesion.scalars(
                select(Comanda)
                .where(Comanda.sesion_id == UUID(str(sesion_id)))
                .order_by(Comanda.secuencia)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


def codigo(respuesta: Response) -> tuple[int, str]:
    return respuesta.status_code, respuesta.json()["error"]["codigo"]


@dataclass
class MesaReal:
    fabrica: async_sessionmaker[AsyncSession]
    restaurante_id: UUID
    mesa: Mesa
    platillo_id: UUID

    async def comensal(self) -> Invitado:
        async with self.fabrica() as s:
            return (await entrar_con_llave(s, self.mesa.codigo_publico)).invitado

    async def agregar(self, invitado: Invitado) -> None:
        async with self.fabrica() as s:
            await orden.agregar(s, invitado, self.platillo_id)

    async def confirmar(self, invitado: Invitado, clave: str | None = None) -> orden.Confirmacion:
        async with self.fabrica() as s:
            return await orden.confirmar(s, invitado, clave=clave)

    async def no_voy_a_pedir(self, invitado: Invitado) -> orden.Confirmacion:
        async with self.fabrica() as s:
            return await orden.no_voy_a_pedir(s, invitado)


@asynccontextmanager
async def mesa_confirmada(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    """Restaurante, mesa y platillo confirmados; al final se desbloquean y borran las órdenes
    (INV-3 no deja borrar una bloqueada) y el restaurante arrastra lo demás."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    # Restos de una corrida interrumpida (más de 10 min): tumbarían pruebas que cuentan filas.
    await borrar_por_prefijo(fabrica, PREFIJO_CARRERA, viejos=True)
    async with fabrica() as s:
        restaurante = Restaurante(
            nombre="Carrera comanda", slug=f"{PREFIJO_CARRERA}{os.getpid()}-{uuid4().hex[:8]}"
        )
        s.add(restaurante)
        await s.flush()
        mesa = Mesa(restaurante_id=restaurante.id, numero=1, codigo_publico=codigo_de_mesa())
        categoria = CategoriaMenu(restaurante_id=restaurante.id, nombre="Bebidas", orden=1)
        s.add(categoria)
        await s.flush()
        platillo = Platillo(
            restaurante_id=restaurante.id,
            categoria_id=categoria.id,
            nombre="Café",
            precio=Decimal("33.33"),
        )
        s.add_all([mesa, platillo])
        await s.commit()
    try:
        yield MesaReal(fabrica, restaurante.id, mesa, platillo.id)
    finally:
        servicio_sesion.cache_estados.vaciar()
        # Por prefijo de este proceso: también lo que una prueba anterior no pudo borrar
        # (revisión B6 de T-3.2), sin tocar lo de otra corrida simultánea.
        await borrar_por_prefijo(fabrica, f"{PREFIJO_CARRERA}{os.getpid()}-")


PREFIJO_CARRERA = "carrera-cmd-"


async def borrar_por_prefijo(
    fabrica: async_sessionmaker[AsyncSession], prefijo: str, *, viejos: bool = False
) -> None:
    """Borra los restaurantes cuyo `slug` empieza con `prefijo` (con `viejos`, sólo los de hace
    más de 10 min), cada uno con `borrar_restaurante`."""
    antiguedad = " AND creado_en < now() - interval '10 minutes'" if viejos else ""
    async with fabrica() as s:
        ids = (
            await s.scalars(
                text(f"SELECT id FROM restaurante WHERE slug LIKE :p{antiguedad}"),
                {"p": prefijo.replace("_", r"\_") + "%"},
            )
        ).all()
    for rid in ids:
        await borrar_restaurante(fabrica, rid)


async def borrar_restaurante(fabrica: async_sessionmaker[AsyncSession], rid: UUID) -> None:
    """Orden por orden: desbloquearla y borrarla en seguida (dos `armando` del mismo miembro
    chocarían con `uq_orden_viva_por_miembro`); las claves de idempotencia de sus miembros;
    después el restaurante arrastra lo demás. Corre también si la prueba falla."""
    async with fabrica() as s:
        ordenes = (
            await s.scalars(
                text(
                    "SELECT o.id FROM orden_personal o JOIN sesion_grupal g "
                    "ON g.id = o.sesion_id WHERE g.restaurante_id = :r "
                    # Primero las vivas (armando, luego confirmada) y al final las enviadas: al
                    # desbloquear una enviada, el miembro ya no tiene otra viva.
                    "ORDER BY o.bloqueada, o.estado <> 'confirmada'"
                ),
                {"r": rid},
            )
        ).all()
        for orden_id in ordenes:
            await s.execute(
                text(
                    "UPDATE orden_personal SET estado = 'armando', bloqueada = false, "
                    "confirmada_en = NULL WHERE id = :o"
                ),
                {"o": orden_id},
            )
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM orden_personal WHERE id = :o"), {"o": orden_id})
        # Las claves de idempotencia no cuelgan del restaurante: se borran por sus miembros.
        await s.execute(
            text(
                "DELETE FROM clave_idempotencia WHERE ambito IN (SELECT op || ':' || m.id "
                "FROM miembro_sesion m JOIN sesion_grupal g ON g.id = m.sesion_id, "
                "unnest(ARRAY['orden_confirmar', 'orden_no_pedir']) AS op "
                "WHERE g.restaurante_id = :r)"
            ),
            {"r": rid},
        )
        async with borrado_fisico(s):
            await s.execute(delete(Restaurante).where(Restaurante.id == rid))
        await s.commit()
