"""T-3.2: `Idempotency-Key` en `POST /p/orden/confirmar` (04_API_Spec §1.3, `app/core/idempotencia.py`).

La misma clave devuelve la respuesta original con `Idempotent-Replay: true`, **también si entre
el primer intento y el reintento el comensal cerró su cuenta** (no un 409 nuevo); en la base sólo
queda el SHA-256 de la clave; una clave de 500 caracteres no produce 500; una vencida (24 h) ya no
repite; un error no se guarda.
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core import idempotencia
from app.db.models import ClaveIdempotencia, Mesa, Platillo
from app.services import orden
from tests.comanda_pruebas import (
    MesaReal,
    agregar,
    codigo,
    comandas_de,
    comensales,
    confirmar,
    mesa_confirmada,
)
from tests.invitado_pruebas import P, con_token

CLAVE = "c0nf1rmar-7f3a9e2b-1c4d-4e5f-8a9b-0c1d2e3f4a5b"


async def _claves(sesion: AsyncSession) -> list[ClaveIdempotencia]:
    return list(
        (
            await sesion.scalars(
                select(ClaveIdempotencia)
                .where(ClaveIdempotencia.ambito.like("orden_confirmar:%"))
                .execution_options(populate_existing=True)
            )
        ).all()
    )


@pytest.mark.ac("AC-11.1")
async def test_la_misma_clave_devuelve_la_respuesta_original(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id)
    await agregar(cliente, beto, platillo.id)
    await confirmar(cliente, beto)
    primera = await confirmar(cliente, ana, CLAVE)
    assert primera.status_code == 200
    assert primera.json()["estado"] == "enviada"
    assert "idempotent-replay" not in primera.headers

    repetida = await confirmar(cliente, ana, CLAVE)
    assert repetida.status_code == 200
    assert repetida.headers["idempotent-replay"] == "true"
    assert repetida.headers["cache-control"] == "private, no-store"
    assert repetida.json() == primera.json()
    sesion_id = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["id"]
    assert len(await comandas_de(sesion, sesion_id)) == 1

    (guardada,) = await _claves(sesion)
    assert guardada.clave == hashlib.sha256(CLAVE.encode()).hexdigest()
    assert CLAVE not in guardada.clave
    assert (
        guardada.ambito
        == f"orden_confirmar:{(await cliente.get(f'{P}/sesion', headers=con_token(ana))).json()['yo']}"
    )
    assert guardada.estado_http == 200


@pytest.mark.ac("AC-11.1")
async def test_la_repeticion_vale_aunque_la_cuenta_se_haya_cerrado(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await agregar(cliente, ana, platillo.id)
    primera = await confirmar(cliente, ana, CLAVE)
    assert primera.status_code == 200
    yo = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["yo"]
    await sesion.execute(
        text(
            "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
            "WHERE id = :m"
        ),
        {"m": yo},
    )
    await sesion.commit()
    repetida = await confirmar(cliente, ana, CLAVE)
    assert repetida.status_code == 200, repetida.text
    assert repetida.headers["idempotent-replay"] == "true"
    assert repetida.json() == primera.json()
    # Sin la clave (u otra), la cuenta cerrada sí manda.
    assert codigo(await confirmar(cliente, ana, "otra")) == (409, "CUENTA_CERRADA")


@pytest.mark.ac("AC-11.2")
async def test_un_error_no_se_guarda_y_el_reintento_se_evalua_de_nuevo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert codigo(await confirmar(cliente, ana, CLAVE)) == (409, "ORDEN_VACIA")
    assert await _claves(sesion) == []
    await agregar(cliente, ana, platillo.id)
    respuesta = await confirmar(cliente, ana, CLAVE)
    assert respuesta.status_code == 200
    assert "idempotent-replay" not in respuesta.headers


@pytest.mark.ac("AC-11.1")
@pytest.mark.parametrize(("largo", "estado"), [(500, 422), (200, 200)])
async def test_una_clave_larga_no_produce_500(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo, largo: int, estado: int
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await agregar(cliente, ana, platillo.id)
    respuesta = await confirmar(cliente, ana, "k" * largo)
    assert respuesta.status_code == estado, respuesta.text
    if estado == 422:
        assert respuesta.json()["error"]["codigo"] == "PAYLOAD_INVALIDO"


@pytest.mark.ac("AC-11.1")
async def test_la_clave_es_de_cada_comensal(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """Dos comensales con la misma clave no se ven: el ámbito lleva al miembro."""
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id)
    await agregar(cliente, beto, platillo.id, 2)
    de_ana = await confirmar(cliente, ana, CLAVE)
    de_beto = await confirmar(cliente, beto, CLAVE)
    assert "idempotent-replay" not in de_beto.headers
    assert de_beto.json()["id"] != de_ana.json()["id"]
    assert de_beto.json()["subtotal"] == 200.0


@pytest.mark.ac("AC-11.1")
async def test_una_clave_vencida_no_repite_y_la_purga_la_borra(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)  # sin comanda: sigue confirmada
    await agregar(cliente, ana, platillo.id)
    await confirmar(cliente, ana, CLAVE)
    await sesion.execute(
        text("UPDATE clave_idempotencia SET creada_en = now() - interval '25 hours'")
    )
    await sesion.commit()
    otra = await confirmar(cliente, ana, CLAVE)
    assert otra.status_code == 200
    assert "idempotent-replay" not in otra.headers  # vencida: se evalúa (y se sobrescribe)
    (fila,) = await _claves(sesion)
    assert fila.creada_en > datetime.now(UTC) - timedelta(hours=1)

    await sesion.execute(
        text("UPDATE clave_idempotencia SET creada_en = now() - interval '25 hours'")
    )
    await sesion.commit()
    assert await idempotencia.purgar(sesion) >= 1
    assert await _claves(sesion) == []


async def test_la_purga_corre_una_vez_por_hora_por_worker() -> None:
    reloj = [0.0]
    turno = idempotencia.TurnoDePurga(reloj=lambda: reloj[0])
    assert turno.toca()
    assert not turno.toca()
    reloj[0] = 3599.0
    assert not turno.toca()
    reloj[0] = 3600.0
    assert turno.toca()


async def test_una_purga_que_falla_no_tumba_la_confirmacion(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def rota(*_: object, **__: object) -> int:
        raise RuntimeError("purga rota")

    monkeypatch.setattr(idempotencia, "purgar", rota)
    monkeypatch.setattr(idempotencia, "purga", idempotencia.TurnoDePurga())
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await agregar(cliente, ana, platillo.id)
    respuesta = await confirmar(cliente, ana, CLAVE)
    assert respuesta.status_code == 200
    assert (await sesion.scalar(select(func.count()).select_from(ClaveIdempotencia)) or 0) >= 1
    assert UUID(respuesta.json()["id"])


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


@pytest.mark.ac("AC-11.1")
async def test_dos_peticiones_simultaneas_con_la_misma_clave_ejecutan_una(
    mesa_real: MesaReal,
) -> None:
    """Las dos pasan la primera búsqueda; la segunda, ya con el candado de la sesión, ve la
    clave que confirmó la primera y devuelve lo guardado (dos conexiones reales)."""
    ana = await mesa_real.comensal()
    await mesa_real.comensal()  # Beto: sin él la comanda saldría y la orden no seguiría viva
    await mesa_real.agregar(ana)
    resultados = await asyncio.gather(
        mesa_real.confirmar(ana, CLAVE), mesa_real.confirmar(ana, CLAVE), return_exceptions=True
    )
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    confirmaciones = [r for r in resultados if isinstance(r, orden.Confirmacion)]
    assert sorted(c.repetida for c in confirmaciones) == [False, True]
    assert confirmaciones[0].cuerpo == confirmaciones[1].cuerpo
