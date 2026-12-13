"""Ayudantes de las pruebas de las rutas del personal sobre una mesa (T-3.11): La Ceiba con la
mesa 7, Marisol (mesera) y Ernesto (capitán), comensales que entran y piden por HTTP y las
acciones del personal por `/op` (Spec 001 US-29, US-31, US-33)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import verificar_token_invitado
from app.db.models import ItemOrden, OrdenPersonal, Restaurante
from app.services import sesion as servicio_sesion
from tests.comanda_pruebas import agregar, confirmar, pedir_y_confirmar
from tests.conftest import Fabrica
from tests.invitado_pruebas import con_token, entrar
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"


@dataclass
class Ceiba:
    """La mesa 7 de La Ceiba con su personal, vista por HTTP."""

    cliente: AsyncClient
    sesion: AsyncSession
    restaurante: Restaurante
    mesa_id: UUID
    codigo: str
    platillo_id: UUID
    marisol: dict[str, str]  # cabecera de la mesera
    ernesto: dict[str, str]  # cabecera del capitán

    async def comensal(self) -> str:
        respuesta, token = await entrar(self.cliente, self.codigo)
        assert respuesta.status_code == 200, respuesta.text
        assert token is not None
        return token

    async def comensales(self, cuantos: int) -> list[str]:
        return [await self.comensal() for _ in range(cuantos)]

    async def pide_y_confirma(self, token: str) -> None:
        await pedir_y_confirmar(self.cliente, token, self.platillo_id)

    async def agrega(self, token: str) -> Response:
        respuesta = await agregar(self.cliente, token, self.platillo_id)
        assert respuesta.status_code == 201, respuesta.text
        return respuesta

    async def confirma(self, token: str) -> Response:
        return await confirmar(self.cliente, token)

    async def ronda(self, tokens: list[str], *, cocina: str | None = None) -> None:
        """Cada uno pide un platillo y confirma; sale la comanda. Con `cocina`, la cocina la
        deja `atendida` o `servida`."""
        for token in tokens:
            await self.agrega(token)
        for token in tokens:
            respuesta = await self.confirma(token)
            assert respuesta.status_code == 200, respuesta.text
        if cocina:
            await self.cocina(cocina)

    async def cocina(self, estado: str) -> None:
        """La cocina atiende (o sirve) las comandas abiertas de la sesión viva."""
        servida = ", servida_en = now()" if estado == "servida" else ""
        await self.sesion.execute(
            text(
                f"UPDATE comanda SET estado = :e, atendida_en = now(){servida} "
                "WHERE mesa_id = :m AND estado = 'abierta'"
            ),
            {"e": estado, "m": self.mesa_id},
        )
        await self.sesion.commit()
        servicio_sesion.cache_estados.vaciar()

    def sesion_id(self, token: str) -> str:
        return str(verificar_token_invitado(token).sesion_id)

    def miembro(self, token: str) -> str:
        return str(verificar_token_invitado(token).miembro_id)

    async def accion(
        self,
        ruta: str,
        cuerpo: dict[str, Any] | None = None,
        *,
        quien: dict[str, str] | None = None,
    ) -> Response:
        return await self.cliente.post(f"{OP}{ruta}", headers=quien or self.marisol, json=cuerpo)

    async def en_mesa(
        self, accion: str, token: str, *, quien: dict[str, str] | None = None, **extra: Any
    ) -> Response:
        """`POST /op/mesas/{mesa}/{accion}` con la sesión que se ve (la del comensal)."""
        cuerpo = {"sesion_id": self.sesion_id(token), **extra}
        return await self.accion(f"/mesas/{self.mesa_id}/{accion}", cuerpo, quien=quien)

    async def en_miembro(
        self,
        accion: str,
        token: str,
        *,
        sesion_de: str | None = None,
        quien: dict[str, str] | None = None,
        **extra: Any,
    ) -> Response:
        """`POST /op/miembros/{miembro}/{accion}` sobre el comensal de `token`."""
        cuerpo = {"sesion_id": self.sesion_id(sesion_de or token), **extra}
        return await self.accion(f"/miembros/{self.miembro(token)}/{accion}", cuerpo, quien=quien)

    async def detalle(self) -> dict[str, Any]:
        respuesta = await self.cliente.get(f"{OP}/mesas/{self.mesa_id}", headers=self.marisol)
        assert respuesta.status_code == 200, respuesta.text
        cuerpo: dict[str, Any] = respuesta.json()
        return cuerpo

    async def etag_mesas(self) -> str:
        respuesta = await self.cliente.get(f"{OP}/mesas", headers=self.marisol)
        assert respuesta.status_code == 200, respuesta.text
        return respuesta.headers["etag"]

    async def etag_comensal(self, token: str, *, vaciar: bool = True) -> str:
        """El `ETag` de `GET /p/sesion`. Con `vaciar=False` no toca la memoria de estados (para
        probar que una escritura la invalida)."""
        if vaciar:
            servicio_sesion.cache_estados.vaciar()
        respuesta = await self.cliente.get("/api/v1/p/sesion", headers=con_token(token))
        assert respuesta.status_code == 200, respuesta.text
        return respuesta.headers["etag"]

    async def items_de(self, token: str) -> list[ItemOrden]:
        return list(
            (
                await self.sesion.scalars(
                    select(ItemOrden)
                    .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
                    .where(OrdenPersonal.miembro_id == UUID(self.miembro(token)))
                    .order_by(ItemOrden.id)
                    .execution_options(populate_existing=True)
                )
            ).all()
        )


def codigo(respuesta: Response) -> tuple[int, str]:
    return respuesta.status_code, respuesta.json()["error"]["codigo"]


@pytest.fixture
async def ceiba(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
) -> Ceiba:
    restaurante = await fabrica_restaurante(nombre="La Ceiba")
    mesa = await fabrica_mesa(restaurante, numero=7)
    categoria = await fabrica_categoria(restaurante)
    platillo = await fabrica_platillo(restaurante, categoria)
    marisol = await fabrica_personal(restaurante, nombre="Marisol", rol="mesero")
    ernesto = await fabrica_personal(restaurante, nombre="Ernesto", rol="capitan")
    return Ceiba(
        cliente=cliente,
        sesion=sesion,
        restaurante=restaurante,
        mesa_id=mesa.id,
        codigo=mesa.codigo_publico,
        platillo_id=platillo.id,
        marisol=await cabecera_de(sesion, marisol),
        ernesto=await cabecera_de(sesion, ernesto),
    )
