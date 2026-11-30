"""T-3.20: la escucha de avisos de un worker (`app.services.avisos`, ADR-018).

En proceso, sobre la base de pruebas y con datos **confirmados** (`tests/avisos_pruebas.py`):
el `NOTIFY` del disparador de T-3.0 sólo sale al confirmar. Se prueba la escucha (recibe,
ignora lo que no es un UUID, se recupera si la matan, baja la memoria a 2 s mientras está caída
y `/ready` da 503 pasados 15 s), el reparto de los avisos al recuperarla y la memoria de 60 s
frente a una lectura que empezó antes de una escritura.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID, uuid4

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import text

from app.core.config import settings
from app.core.seguridad import verificar_token_invitado
from app.db import async_session
from app.services import avisos
from app.services import sesion as servicio_sesion
from tests.avisos_pruebas import (
    LineaCruda,
    MesaConfirmada,
    cliente_confirmado,
    con_cookie,
    entrar,
    escucha_en_proceso,
    esperar,
    etag_actual,
)


@pytest.fixture(autouse=True)
def memoria_limpia() -> None:
    servicio_sesion.cache_estados.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
    servicio_sesion.cache_estados.vaciar()


@pytest.fixture
async def mesa(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
    datos = await MesaConfirmada.crear()
    try:
        yield datos
    finally:
        await datos.borrar()


@pytest.fixture
async def http(esquema_migrado: str) -> AsyncIterator[AsyncClient]:
    async with await cliente_confirmado() as cliente:
        yield cliente


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for escucha in escucha_en_proceso(reparto=0.5):
        yield escucha


def _url(url_bd: str) -> str:
    return url_bd.replace("postgresql+asyncpg://", "postgresql://", 1)


async def _notificar(url_bd: str, canal: str, carga: str) -> None:
    conexion = await asyncpg.connect(_url(url_bd))
    try:
        await conexion.execute("SELECT pg_notify($1, $2)", canal, carga)
    finally:
        await conexion.close()


async def _matar_escucha(url_bd: str) -> int:
    """`pg_terminate_backend` de la conexión de la escucha de este proceso."""
    import os

    conexion = await asyncpg.connect(_url(url_bd))
    try:
        return int(
            await conexion.fetchval(
                "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity "
                "WHERE application_name = $1",
                f"carta-escucha-{os.getpid()}",
            )
        )
    finally:
        await conexion.close()


async def _alias(http: AsyncClient, token: str, alias: str) -> None:
    respuesta = await http.patch(
        "/api/v1/p/miembro", json={"alias": alias}, headers=con_cookie(token)
    )
    assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# Recibir
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.1")
async def test_un_aviso_invalida_la_memoria_y_la_vida_es_de_60_s(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    assert escucha.sana
    assert servicio_sesion.cache_estados.vida == 60.0
    token = await entrar(http, mesa.codigo)
    sesion_id = verificar_token_invitado(token).sesion_id
    antes = await etag_actual(http, token)
    assert servicio_sesion.cache_estados.obtener(sesion_id) is not None
    # «Otro worker» escribe: directo en la base, sin `cache_estados.invalidar`.
    async with async_session() as sesion:
        await sesion.execute(
            text("UPDATE miembro_sesion SET alias = 'Otro worker' WHERE id = :m"),
            {"m": verificar_token_invitado(token).miembro_id},
        )
        await sesion.commit()
    await esperar(lambda: servicio_sesion.cache_estados.obtener(sesion_id) is None)
    assert await etag_actual(http, token) != antes


async def test_lo_que_no_es_un_uuid_se_ignora(
    esquema_migrado: str, escucha: avisos.Escucha
) -> None:
    recibidos = escucha.avisos_recibidos
    for carga in ("x", "", "' OR 1=1", str(uuid4()).upper(), "{" + str(uuid4()) + "}"):
        await _notificar(esquema_migrado, avisos.CANAL_MESA, carga)
    valido = str(uuid4())
    await _notificar(esquema_migrado, avisos.CANAL_RESTAURANTE, valido)
    await esperar(lambda: escucha.avisos_recibidos == recibidos + 1)
    assert escucha.sana


# ---------------------------------------------------------------------------
# Perderla y recuperarla (AC-40.8)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.8")
async def test_matar_la_escucha_baja_la_memoria_y_se_recupera_con_reparto(
    esquema_migrado: str, mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    ana = await entrar(http, mesa.codigo)
    beto = await entrar(http, mesa.codigo)
    linea = await LineaCruda(ana).abrir()
    try:
        await linea.siguiente()
        recuperaciones = escucha.recuperaciones
        assert await _matar_escucha(esquema_migrado) == 1
        await esperar(lambda: not escucha.sana)
        assert servicio_sesion.cache_estados.vida == 2.0  # caída: memoria de 2 s
        assert avisos.estado() == {
            "sana": False,
            "caida_hace_s": pytest.approx(0, abs=1),
            "detenida": False,
        }
        # Una escritura mientras está caída: su aviso se pierde para este worker...
        await _alias(http, beto, "Beto")
        await esperar(lambda: escucha.sana and escucha.recuperaciones > recuperaciones, 10)
        assert servicio_sesion.cache_estados.vida == 60.0
        # ...y al recuperarla el aviso repartido la pone al día.
        cambio = await linea.siguiente(5)
        assert cambio.evento == "cambio"
        assert cambio.datos["etag"] == await etag_actual(http, ana)
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.8")
async def test_al_recuperarla_los_avisos_se_reparten_en_el_plazo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Un aviso por clave con líneas, al azar dentro del plazo, nunca todos de golpe."""
    registro = avisos.Registro()
    registro.mesa.lector = None
    claves = [uuid4() for _ in range(20)]
    for clave in claves:
        registro.mesa.lineas[clave] = set()
    llegadas: list[tuple[float, UUID]] = []
    bucle = asyncio.get_running_loop()
    monkeypatch.setattr(
        registro.mesa, "avisar", lambda clave: llegadas.append((bucle.time(), clave))
    )
    inicio = bucle.time()
    assert registro.repartir(1.0) == 20
    await asyncio.sleep(1.2)
    assert sorted(c for _, c in llegadas) == sorted(claves)
    momentos = sorted(t - inicio for t, _ in llegadas)
    assert momentos[0] < 0.1 and 0.85 <= momentos[-1] <= 1.1
    assert sum(1 for t in momentos if t < 0.5) <= 12  # repartidos, no de golpe


@pytest.mark.ac("AC-40.8")
async def test_ready_da_503_si_la_escucha_lleva_caida_mas_de_15_s(
    cliente: AsyncClient,
) -> None:
    reloj = [1000.0]
    # Una base que no existe: la escucha nunca conecta.
    caida = avisos.Escucha("postgresql://nadie:nada@127.0.0.1:1/ninguna", reloj=lambda: reloj[0])
    avisos.instalar(caida)
    try:
        reloj[0] += 14.0
        respuesta = await cliente.get("/ready")
        assert respuesta.status_code == 200
        assert respuesta.json()["escucha"] == {"caida_hace_s": 14.0}
        reloj[0] += 2.0
        respuesta = await cliente.get("/ready")
        assert respuesta.status_code == 503
        assert respuesta.json()["error"]["codigo"] == "ESCUCHA_DETENIDA"
        assert respuesta.headers["cache-control"] == "no-store"
    finally:
        avisos.instalar(None)


async def test_ready_dice_ok_con_la_escucha_sana(
    cliente: AsyncClient, escucha: avisos.Escucha
) -> None:
    respuesta = await cliente.get("/ready")
    assert respuesta.status_code == 200
    assert respuesta.json()["escucha"] == "ok"


async def test_sin_escucha_ready_no_la_menciona(cliente: AsyncClient) -> None:
    respuesta = await cliente.get("/ready")
    assert respuesta.status_code == 200 and "escucha" not in respuesta.json()


@pytest.fixture
async def escucha_que_sondea(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for escucha in escucha_en_proceso(sondeo=0.1):
        yield escucha


async def test_si_la_base_no_contesta_la_escucha_reconecta(
    escucha_que_sondea: avisos.Escucha,
) -> None:
    """Un `SELECT 1` de sondeo que no vuelve en su plazo cuenta como pérdida."""
    escucha = escucha_que_sondea
    recuperaciones = escucha.recuperaciones
    original = escucha._sondear
    llamadas = 0

    async def colgada(conexion: asyncpg.Connection) -> None:
        nonlocal llamadas
        llamadas += 1
        if llamadas == 1:
            await asyncio.sleep(3600)
        await original(conexion)

    escucha._sondear = colgada  # type: ignore[method-assign]
    await esperar(lambda: not escucha.sana, avisos.PLAZO_SONDEO_S + 2)
    await esperar(lambda: escucha.recuperaciones > recuperaciones, 10)
    assert escucha.sana


# ---------------------------------------------------------------------------
# La memoria de 60 s y las carreras (nota 2 de la maestra)
# ---------------------------------------------------------------------------


async def test_una_lectura_anterior_a_la_escritura_no_queda_60_s(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    """La lectura empieza (y toma su generación) antes del `commit()` de una escritura y se
    guarda **después** de que llegó el aviso: se descarta, aunque la memoria viva 60 s."""
    token = await entrar(http, mesa.codigo)
    invitado = verificar_token_invitado(token)
    memoria = servicio_sesion.cache_estados
    memoria.vaciar()
    generacion = memoria.generacion(invitado.sesion_id)
    async with async_session() as sesion:
        vieja = await servicio_sesion.leer_estado(sesion, invitado.sesion_id)
    recibidos = escucha.avisos_recibidos
    async with async_session() as sesion:
        await sesion.execute(
            text("UPDATE miembro_sesion SET alias = 'Después' WHERE id = :m"),
            {"m": invitado.miembro_id},
        )
        await sesion.commit()
    await esperar(lambda: escucha.avisos_recibidos > recibidos)
    memoria.guardar(vieja, generacion)
    assert memoria.obtener(invitado.sesion_id) is None
    async with async_session() as sesion:
        nueva = await servicio_sesion.foto_de_sesion(sesion, invitado.sesion_id)
    assert nueva.huella != vieja.huella


async def test_rafaga_con_la_memoria_fria_da_una_sola_version(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    token = await entrar(http, mesa.codigo)
    servicio_sesion.cache_estados.vaciar()
    respuestas = await asyncio.gather(
        *(http.get("/api/v1/p/sesion", headers=con_cookie(token)) for _ in range(20))
    )
    assert {r.status_code for r in respuestas} == {200}
    assert len({r.headers["etag"] for r in respuestas}) == 1


async def test_escucha_caida_a_mitad_de_una_rafaga_termina_al_dia(
    esquema_migrado: str, mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    ana = await entrar(http, mesa.codigo)
    beto = await entrar(http, mesa.codigo)
    linea = await LineaCruda(ana).abrir()
    try:
        await linea.siguiente()
        recuperaciones = escucha.recuperaciones
        for i in range(10):
            if i == 4:
                await _matar_escucha(esquema_migrado)
            await _alias(http, beto, f"Beto {i}")
            await asyncio.sleep(0.05)
        await esperar(lambda: escucha.recuperaciones > recuperaciones, 10)
        final = await etag_actual(http, ana)
        limite = time.monotonic() + 5
        ultimo = None
        while ultimo != final:
            assert time.monotonic() < limite, "la línea no quedó al día tras recuperar"
            mensaje = await linea.siguiente(5)
            if mensaje.evento == "cambio":
                ultimo = mensaje.datos["etag"]
        # La memoria (60 s otra vez) no guarda una foto de antes de la recuperación.
        assert await etag_actual(http, ana) == final
    finally:
        await linea.cerrar()


async def test_un_fallo_de_lectura_no_tumba_la_linea(
    mesa: MesaConfirmada,
    http: AsyncClient,
    escucha: avisos.Escucha,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        original = avisos.registro.mesa.lector

        async def falla(_: UUID) -> Any:
            raise ConnectionError("la base no contesta")

        monkeypatch.setattr(avisos.registro.mesa, "lector", falla)
        await _alias(http, token, "Sin aviso")
        await linea.nada_en(0.5)
        assert not linea.terminada
        monkeypatch.setattr(avisos.registro.mesa, "lector", original)
        await _alias(http, token, "Con aviso")
        assert (await linea.siguiente()).datos["etag"] == await etag_actual(http, token)
    finally:
        await linea.cerrar()


def test_los_plazos_por_defecto_son_los_del_adr() -> None:
    assert settings.LINEA_LATIDO_S == 25.0
    assert settings.LINEA_VIDA_S == 600.0
    assert avisos.CAIDA_MAXIMA_S == 15.0
    assert avisos.REPARTO_S == 30.0
    assert (avisos.MAX_POR_IDENTIDAD, avisos.MAX_POR_IP, avisos.MAX_POR_WORKER) == (3, 300, 6000)
