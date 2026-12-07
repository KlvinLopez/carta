"""T-3.4, ronda de revisión: carreras con datos **confirmados** y peticiones simultáneas de
verdad (el pool de la aplicación, no la transacción por prueba).

- A1: N intentos simultáneos sobre la misma persona no calculan más de
  `INTENTOS_ANTES_DE_BLOQUEO` hashes, aunque vengan de varias IP.
- C2: un cambio de turno de 10 personas con el PIN bueno desde la misma red, a la vez, entra
  sin 429.
- C3: atender, servir y atender una llamada esperan el candado de la sesión; dos meseros a la
  vez dejan la autoría de quien ganó.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.models import Comanda, PersonalRestaurante, Restaurante
from app.services import comanda as servicio
from app.services import comanda as servicio_comanda
from app.services import personal
from tests import fabricas
from tests.avisos_pruebas import cliente_confirmado
from tests.borde import activar as activar_borde
from tests.borde import via_borde
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.personal_pruebas import alguien_espera_un_candado

OP = "/api/v1/op"


@pytest.fixture
async def real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as datos:
        yield datos


@pytest.fixture
async def http(esquema_migrado: str) -> AsyncIterator[AsyncClient]:
    async with await cliente_confirmado() as cliente:
        yield cliente


async def _personas(real: MesaReal, cuantas: int) -> list[PersonalRestaurante]:
    async with real.fabrica() as s:
        restaurante = await s.get(Restaurante, real.restaurante_id)
        assert restaurante is not None
        return [await fabricas.crear_personal(s, restaurante) for _ in range(cuantas)]


async def _slug(real: MesaReal) -> str:
    async with real.fabrica() as s:
        slug = await s.scalar(select(Restaurante.slug).where(Restaurante.id == real.restaurante_id))
    assert slug is not None
    return slug


@pytest.fixture
def hashes_lentos(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Cada `verificar_pin` queda anotado y tarda 0.3 s más: los intentos se solapan."""
    llamadas: list[str] = []
    original = personal.verificar_pin

    async def lento(hash_guardado: str, pin: str) -> bool:
        llamadas.append(pin)
        await asyncio.sleep(0.3)
        return await original(hash_guardado, pin)

    monkeypatch.setattr(personal, "verificar_pin", lento)
    return llamadas


@pytest.mark.ac("AC-26.2")
async def test_diez_intentos_simultaneos_no_saltan_el_bloqueo(
    real: MesaReal,
    http: AsyncClient,
    hashes_lentos: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    activar_borde(monkeypatch)
    (persona,) = await _personas(real, 1)
    slug = await _slug(real)
    cuerpo = {"slug": slug, "personal_id": str(persona.id), "pin": "0000"}
    respuestas = await asyncio.gather(
        *(
            http.post(f"{OP}/entrar", json=cuerpo, headers=via_borde(f"203.0.113.{i % 2 + 1}"))
            for i in range(10)
        )
    )
    codigos = sorted(r.status_code for r in respuestas)
    assert len(hashes_lentos) <= servicio.INTENTOS_ANTES_DE_BLOQUEO, codigos
    assert codigos.count(401) == len(hashes_lentos)
    assert codigos.count(429) == 10 - len(hashes_lentos)
    async with real.fabrica() as s:
        fila = await s.get(PersonalRestaurante, persona.id)
        assert fila is not None
        assert fila.intentos_fallidos == len(hashes_lentos)
        assert fila.bloqueado_hasta is not None


@pytest.mark.ac("AC-26.2")
async def test_dos_fallos_simultaneos_cuentan_dos(
    real: MesaReal, http: AsyncClient, hashes_lentos: list[str]
) -> None:
    (persona,) = await _personas(real, 1)
    slug = await _slug(real)
    cuerpo = {"slug": slug, "personal_id": str(persona.id), "pin": "0000"}
    respuestas = await asyncio.gather(*(http.post(f"{OP}/entrar", json=cuerpo) for _ in range(2)))
    assert [r.status_code for r in respuestas] == [401, 401]
    async with real.fabrica() as s:
        fila = await s.get(PersonalRestaurante, persona.id)
        assert fila is not None and fila.intentos_fallidos == 2


@pytest.mark.ac("AC-26.2")
async def test_un_cambio_de_turno_de_diez_personas_a_la_vez_entra_sin_429(
    real: MesaReal, http: AsyncClient, hashes_lentos: list[str]
) -> None:
    personas = await _personas(real, 10)
    slug = await _slug(real)
    respuestas = await asyncio.gather(
        *(
            http.post(f"{OP}/entrar", json={"slug": slug, "personal_id": str(p.id), "pin": "1234"})
            for p in personas
        )
    )
    assert [r.status_code for r in respuestas] == [200] * 10, [r.text for r in respuestas]


# ---------------------------------------------------------------------------
# Candados de la sesión (C3)
# ---------------------------------------------------------------------------


async def _ronda(real: MesaReal) -> tuple[UUID, UUID, PersonalRestaurante]:
    invitado = await real.comensal()
    await real.agregar(invitado)
    await real.confirmar(invitado)
    (persona,) = await _personas(real, 1)
    async with real.fabrica() as s:
        comanda_id = await s.scalar(
            select(Comanda.id).where(Comanda.sesion_id == invitado.sesion_id)
        )
    assert comanda_id is not None
    return invitado.sesion_id, comanda_id, persona


async def _espera_el_candado(
    real: MesaReal, sesion_id: UUID, accion: Callable[[], Awaitable[Any]]
) -> Any:
    async with real.fabrica() as candado:
        await candado.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": sesion_id}
        )
        tarea = asyncio.create_task(accion())
        await alguien_espera_un_candado()
        assert not tarea.done(), "no esperó el candado de la sesión"
        await candado.rollback()
    return await asyncio.wait_for(tarea, 5)


@pytest.mark.ac("AC-13.3")
@pytest.mark.parametrize("accion", ["atender", "servir"])
async def test_atender_y_servir_esperan_el_candado_de_la_sesion(
    real: MesaReal, accion: str
) -> None:
    sesion_id, comanda_id, persona = await _ronda(real)

    async def hacer() -> str:
        async with real.fabrica() as s:
            funcion = getattr(servicio_comanda, accion)
            hecho = await funcion(s, real.restaurante_id, comanda_id, persona.id)
            return str(hecho.estado)

    estado = await _espera_el_candado(real, sesion_id, hacer)
    assert estado == ("atendida" if accion == "atender" else "servida")


@pytest.mark.ac("AC-14.1")
async def test_atender_una_llamada_espera_el_candado_de_la_sesion(real: MesaReal) -> None:
    sesion_id, _, persona = await _ronda(real)
    async with real.fabrica() as s:
        llamada = await fabricas.crear_llamada(s, sesion_id)

    async def hacer() -> object:
        async with real.fabrica() as s:
            hecho = await servicio_comanda.atender_llamada(
                s, real.restaurante_id, llamada.id, persona.id
            )
            return hecho.atendida_en

    assert await _espera_el_candado(real, sesion_id, hacer) is not None


@pytest.mark.ac("AC-13.3")
async def test_dos_meseros_a_la_vez_la_autoria_es_de_quien_gano(real: MesaReal) -> None:
    sesion_id, comanda_id, marisol = await _ronda(real)
    (ernesto,) = await _personas(real, 1)

    async def atender(persona: PersonalRestaurante) -> object:
        async with real.fabrica() as s:
            return await servicio_comanda.atender(s, real.restaurante_id, comanda_id, persona.id)

    uno, dos = await asyncio.gather(atender(marisol), atender(ernesto))
    assert uno == dos  # los dos ven lo mismo: la comanda de quien ganó
    async with real.fabrica() as s:
        fila = await s.get(Comanda, comanda_id)
        assert fila is not None
        ganador = {marisol.id: marisol.nombre, ernesto.id: ernesto.nombre}
        assert fila.atendida_por_personal_id in ganador
        assert uno.atendida_por == ganador[fila.atendida_por_personal_id]  # type: ignore[attr-defined]
    _ = sesion_id
