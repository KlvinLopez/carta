"""T-3.10, ronda de revisión (A1): entrar → salir no crea identidades sin límite con un solo QR.

Cada vuelta deja un miembro `retirado` (la spec quiere que quien vuelve sea persona nueva) y el
tope de la mesa no los cuenta; el tope duro de filas por sesión (3 × máximo, supuesto) sí."""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_INVITADO, verificar_token_invitado
from app.db.models import MiembroSesion
from app.services import entrada
from tests.entrada_pruebas import escanear, valor_de
from tests.invitado_pruebas import P, con_token


@pytest.mark.usefixtures("sin_tope_de_entradas")
@pytest.mark.ac("AC-33.7")
async def test_entrar_y_salir_no_crea_identidades_sin_limite(
    cliente: AsyncClient, sesion: AsyncSession, fabrica_restaurante: Any, fabrica_mesa: Any
) -> None:
    restaurante = await fabrica_restaurante(nombre="La Ceiba")
    mesa = await fabrica_mesa(restaurante, numero=7)
    creadas = 0
    token = None
    ultima = None
    for _ in range(40):
        r = await escanear(cliente, mesa.codigo_publico)
        ultima = r
        if r.status_code != 200:
            break
        token = valor_de(r, COOKIE_INVITADO)
        creadas += 1
        assert (await cliente.post(f"{P}/mesa/salir", headers=con_token(token))).status_code == 204
    assert token is not None
    sid = verificar_token_invitado(token).sesion_id
    total = await sesion.scalar(
        select(func.count()).select_from(MiembroSesion).where(MiembroSesion.sesion_id == sid)
    )
    assert total == entrada.FACTOR_FILAS_POR_SESION * 12 == creadas
    assert ultima is not None and ultima.json()["error"]["codigo"] == "SESION_LLENA"


@pytest.mark.usefixtures("sin_tope_de_entradas")
@pytest.mark.ac("AC-01.4", "AC-33.7")
async def test_en_el_tope_de_filas_un_miembro_en_lugar_sigue_entrando(
    cliente: AsyncClient, sesion: AsyncSession, fabrica_restaurante: Any, fabrica_mesa: Any
) -> None:
    """La reanudación de un miembro en lugar no pasa por el tope (AC-01.4)."""
    restaurante = await fabrica_restaurante()
    mesa = await fabrica_mesa(restaurante)
    ana = valor_de(await escanear(cliente, mesa.codigo_publico), COOKIE_INVITADO)
    for _ in range(entrada.FACTOR_FILAS_POR_SESION * 12 - 1):
        r = await escanear(cliente, mesa.codigo_publico)
        token = valor_de(r, COOKIE_INVITADO)
        await cliente.post(f"{P}/mesa/salir", headers=con_token(token))
    assert (await escanear(cliente, mesa.codigo_publico)).status_code == 409
    vuelve = await escanear(cliente, mesa.codigo_publico, invitado=ana)
    assert vuelve.status_code == 200
