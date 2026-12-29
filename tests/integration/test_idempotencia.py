"""T-3.2: `Idempotency-Key` en `POST /p/orden/confirmar` (04_API_Spec §1.3, `app/core/idempotencia.py`).

La misma clave devuelve la respuesta original con `Idempotent-Replay: true`, **también si entre
el primer intento y el reintento el comensal cerró su cuenta** (no un 409 nuevo); en la base sólo
queda el SHA-256 de la clave; una clave de 500 caracteres no produce 500; una vencida (24 h) ya no
repite; un error no se guarda.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core import idempotencia
from app.db.models import ClaveIdempotencia, Mesa, Platillo
from app.services import orden
from app.services.sesion import TrabajoPeriodico
from tests.comanda_pruebas import (
    MesaReal,
    agregar,
    codigo,
    comandas_de,
    comensales,
    confirmar,
    deshacer,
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
    # Vencida: se evalúa. Con la orden otra vez armándose, confirmar la congela y la clave se
    # sobrescribe (una clave nueva sobre la orden ya confirmada no guardaría nada, A1).
    assert (await deshacer(cliente, ana)).status_code == 200
    otra = await confirmar(cliente, ana, CLAVE)
    assert otra.status_code == 200
    assert "idempotent-replay" not in otra.headers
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


# ---------------------------------------------------------------------------
# Ronda de revisión (A1): la tabla no crece sin tope
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-11.1")
async def test_clave_nueva_sobre_orden_ya_confirmada_no_crea_fila(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)  # Beto retiene la comanda
    await agregar(cliente, ana, platillo.id)
    assert (await confirmar(cliente, ana, CLAVE)).status_code == 200
    antes = len(await _claves(sesion))
    for n in range(5):
        respuesta = await confirmar(cliente, ana, f"otra-{n}")
        assert respuesta.status_code == 200
        assert respuesta.json()["estado"] == "confirmada"
    assert len(await _claves(sesion)) == antes == 1


@pytest.mark.ac("AC-11.1")
async def test_veinte_transiciones_dejan_como_mucho_tres_claves(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id)
    for n in range(20):
        assert (await confirmar(cliente, ana, f"intento-{n}")).status_code == 200
        assert (await deshacer(cliente, ana)).status_code == 200
    claves = await _claves(sesion)
    assert len(claves) == idempotencia.MAX_CLAVES_POR_AMBITO == 3
    # Se quedan las más recientes: la última repite, la primera ya no.
    assert (await confirmar(cliente, ana, "intento-19")).headers["idempotent-replay"] == "true"
    assert "idempotent-replay" not in (await confirmar(cliente, ana, "intento-0")).headers


async def test_la_purga_vacia_mas_de_un_lote(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    vieja = datetime.now(UTC) - timedelta(hours=30)
    for n in range(7):
        await idempotencia.guardar(sesion, f"prueba_purga:{n}", f"k{n}", 200, {"n": n}, ahora=vieja)
    await sesion.commit()
    monkeypatch.setattr(idempotencia, "purga", idempotencia.TurnoDePurga())
    await idempotencia.purgar_si_toca(sesion, lote=2)
    restantes = await sesion.scalar(
        select(func.count())
        .select_from(ClaveIdempotencia)
        .where(ClaveIdempotencia.ambito.like("prueba_purga:%"))
    )
    assert restantes == 0  # 4 lotes de 2, no uno solo


async def test_la_purga_se_detiene_al_agotar_su_plazo(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    vieja = datetime.now(UTC) - timedelta(hours=30)
    for n in range(7):
        await idempotencia.guardar(sesion, f"prueba_plazo:{n}", f"k{n}", 200, {}, ahora=vieja)
    await sesion.commit()
    monkeypatch.setattr(idempotencia, "purga", idempotencia.TurnoDePurga())
    tiempo = iter([0.0, 5.0, 10.0, 15.0])  # el plazo (2 s) se agota tras el primer lote
    await idempotencia.purgar_si_toca(sesion, lote=2, reloj=lambda: next(tiempo))
    restantes = await sesion.scalar(
        select(func.count())
        .select_from(ClaveIdempotencia)
        .where(ClaveIdempotencia.ambito.like("prueba_plazo:%"))
    )
    assert restantes == 5


# ---------------------------------------------------------------------------
# Ronda 2 de revisión
# ---------------------------------------------------------------------------


async def test_purga_respeta_plazo_total(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """B1: el plazo se comprobaba sólo entre lotes y un lote lento lo rebasaba (2.5 s con
    600 000 filas vencidas). Cada lote corre con `statement_timeout` = lo que queda del plazo: un
    lote de 3 s se cancela, la purga se detiene sin error y lo vencido queda para después."""
    vieja = datetime.now(UTC) - timedelta(hours=30)
    for n in range(5):
        await idempotencia.guardar(sesion, f"prueba_lenta:{n}", f"k{n}", 200, {}, ahora=vieja)
    await sesion.commit()
    monkeypatch.setattr(idempotencia, "purga", idempotencia.TurnoDePurga())
    original = sesion.execute

    async def lote_lento(sentencia: object, *args: object, **kwargs: object) -> object:
        if "DELETE FROM clave_idempotencia" in str(sentencia):
            await original(text("SELECT pg_sleep(3)"))  # bajo el `SET LOCAL` del lote
        return await original(sentencia, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(sesion, "execute", lote_lento)
    inicio = time.monotonic()
    await idempotencia.purgar_si_toca(sesion, plazo=0.3, lote=2)  # no lanza
    assert time.monotonic() - inicio < 1.5
    monkeypatch.setattr(sesion, "execute", original)
    restantes = await sesion.scalar(
        select(func.count())
        .select_from(ClaveIdempotencia)
        .where(ClaveIdempotencia.ambito.like("prueba_lenta:%"))
    )
    assert restantes == 5


@pytest.mark.ac("AC-11.1")
async def test_con_el_reloj_atras_la_clave_recien_guardada_no_se_recorta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """B2: `creada_en` sale del reloj de Python. Con el reloj 5 min atrás, la clave nueva era
    la más vieja del ámbito y el recorte la borraba en la misma transacción: su reintento se
    volvía a evaluar (200 sin `Idempotent-Replay`)."""
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    await agregar(cliente, ana, platillo.id)
    for n in range(3):
        assert (await confirmar(cliente, ana, f"intento-{n}")).status_code == 200
        assert (await deshacer(cliente, ana)).status_code == 200
    monkeypatch.setattr(idempotencia, "_ahora", lambda: datetime.now(UTC) - timedelta(minutes=5))
    primera = await confirmar(cliente, ana, "k-nueva")
    assert primera.status_code == 200 and "idempotent-replay" not in primera.headers
    repetida = await confirmar(cliente, ana, "k-nueva")
    assert repetida.headers.get("idempotent-replay") == "true"
    assert repetida.json() == primera.json()
    assert len(await _claves(sesion)) <= idempotencia.MAX_CLAVES_POR_AMBITO + 1


@pytest.mark.ac("AC-48.2")
async def test_lo_vencido_se_va_aunque_nadie_vuelva_a_escribir(
    motor_pruebas: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Lo guardado repite las notas para la cocina. Con el restaurante cerrado una semana nadie escribe, y
    la purga que corre quien escribe no llegaba nunca: la borra el trabajo de fondo."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    ahora = datetime.now(UTC)
    de_prueba = ClaveIdempotencia.ambito.like("prueba_de_fondo:%")
    try:
        async with fabrica() as s:
            for n, horas in enumerate((25, 30, 40, 23)):
                await idempotencia.guardar(
                    s, f"prueba_de_fondo:{n}", "k", 200, {}, ahora=ahora - timedelta(hours=horas)
                )
            await s.commit()
        # Aunque a este worker todavía no le toque la purga de quien escribe.
        turno = idempotencia.TurnoDePurga()
        assert turno.toca() and not turno.toca()
        monkeypatch.setattr(idempotencia, "purga", turno)
        await TrabajoPeriodico(fabrica, lote=2).ciclo()
        async with fabrica() as s:
            quedan = (await s.scalars(select(ClaveIdempotencia.ambito).where(de_prueba))).all()
        assert quedan == ["prueba_de_fondo:3"]
    finally:
        async with fabrica() as s:
            await s.execute(delete(ClaveIdempotencia).where(de_prueba))
            await s.commit()
