"""T-4.94: las dos conexiones que viven fuera del pool, cuando mueren sin avisar.

- La escucha de avisos: si muere mientras pide los avisos, vuelve a pedirlos sola.
- La del candado de G1: si el worker que revisa desaparece, otro lo releva; y si está sano, no lo pierde
  por estar callado entre dos vueltas.

`tests/cable_pruebas.py` rompe la conexión sin que nadie se entere, y cada prueba comprueba que la rompió.
"""

from __future__ import annotations

import ast
import asyncio
import inspect
import textwrap
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import uuid4

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db import async_session, engine
from app.db.models import Mesa, Platillo, Restaurante
from app.services import (
    alertas,
    assets,
    avisos,
    fotos_sin_uso,
    purga_importaciones,
)
from app.services import sesion as servicio_sesion
from scripts import predespliegue
from tests.cable_pruebas import Cable, cable_a
from tests.candado_pruebas import esperar_candado_libre, soltar_y_esperar
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import URL_PRUEBAS
from tests.correo_pruebas import comprobado

TOPE_S = 10.0


@pytest.fixture
async def cable(esquema_migrado: str) -> AsyncIterator[Cable]:
    async with cable_a(URL_PRUEBAS) as cable:
        yield cable


async def hasta(cumple: Callable[[], Awaitable[bool]], tope: float = TOPE_S) -> None:
    async with asyncio.timeout(tope):
        while not await cumple():
            await asyncio.sleep(0.05)


# --- La escucha ------------------------------------------------------------------------------------


@pytest.fixture
async def escucha(cable: Cable, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[avisos.Escucha]:
    """La del worker, por el cable y sin arrancar. Su reloj va 60 s por delante desde que cayó."""
    monkeypatch.setattr(avisos, "PLAZO_SONDEO_S", 0.5)
    monkeypatch.setattr(avisos, "RETROCESO_S", (0.1,))
    escucha = avisos.Escucha(cable.url, sondeo=0.2)
    assert escucha.caida_desde is not None
    escucha.caida_desde -= 60
    avisos.instalar(escucha)
    try:
        yield escucha
    finally:
        avisos.instalar(None)
        await escucha.detener()
        servicio_sesion.cache_estados.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
        servicio_sesion.cache_estados.vaciar()


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("canal", [avisos.CANAL_MESA, avisos.CANAL_RESTAURANTE])
async def test_si_muere_al_pedir_los_avisos_los_vuelve_a_pedir(
    cable: Cable, escucha: avisos.Escucha, cliente: AsyncClient, canal: str
) -> None:
    """Sin plazo ahí, el worker se quedaba sin avisos y con `/ready` en 503 hasta que alguien lo reiniciara."""
    cable.matar_al_ver(f'LISTEN "{canal}"'.encode(), llega=False)
    antes = await cliente.get("/ready")
    assert antes.status_code == 503, antes.text
    assert antes.json()["error"]["codigo"] == "ESCUCHA_DETENIDA"

    escucha.iniciar()
    async with asyncio.timeout(TOPE_S):
        await escucha.conectada.wait()
    assert cable.vistos == 1, "ninguna murió al pedir los avisos"
    assert cable.muertos == 0, "la muerta sigue abierta"

    # Vuelve a avisar, por los dos canales; no sólo a estar conectada.
    async with async_session() as sesion:
        for uno in (avisos.CANAL_MESA, avisos.CANAL_RESTAURANTE):
            await sesion.execute(
                text("SELECT pg_notify(:c, :carga)"), {"c": uno, "carga": str(uuid4())}
            )
        await sesion.commit()

    async def llegaron() -> bool:
        return escucha.avisos_recibidos >= 2

    await hasta(llegaron)
    despues = await cliente.get("/ready")
    assert despues.status_code == 200, despues.text


@pytest.mark.ac("AC-40.5")
async def test_si_muere_una_y_otra_vez_espera_cada_vez_mas(
    cable: Cable, escucha: avisos.Escucha, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El plazo no se salta el retroceso: cada intento cuenta y va detrás de su espera."""
    intentos: list[int] = []

    def retroceso(intento: int) -> float:
        intentos.append(intento)
        return 0.05

    monkeypatch.setattr(escucha, "_retroceso", retroceso)
    monkeypatch.setattr(avisos, "PLAZO_SONDEO_S", 0.2)
    cable.matar_al_ver(b"LISTEN", llega=False, veces=4)
    escucha.iniciar()
    async with asyncio.timeout(TOPE_S):
        await escucha.conectada.wait()
    assert cable.vistos == 4
    assert intentos == [0, 1, 2, 3]
    assert len(cable.tubos) == 5, "un intento abrió más de una conexión"


async def test_una_escucha_sana_y_callada_no_se_corta(
    cable: Cable, escucha: avisos.Escucha, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Esperar callada es su trabajo: el plazo es de pedir los avisos y del sondeo, no de escuchar."""
    monkeypatch.setattr(avisos, "PLAZO_SONDEO_S", 0.3)
    escucha.iniciar()
    async with asyncio.timeout(TOPE_S):
        await escucha.conectada.wait()
    conexion = escucha._conexion
    await asyncio.sleep(1.5)  # cinco veces ese plazo
    assert escucha._conexion is conexion and escucha.recuperaciones == 1
    assert len(cable.tubos) == 1


# --- El candado de G1 ------------------------------------------------------------------------------


def _vigilante(url: str) -> alertas.Vigilante:
    return alertas.Vigilante(async_session, url, None, 10)


@pytest.fixture
async def vigilantes(esquema_migrado: str) -> AsyncIterator[list[alertas.Vigilante]]:
    await esperar_candado_libre()
    abiertos: list[alertas.Vigilante] = []
    yield abiertos
    await soltar_y_esperar(*abiertos)


async def test_muerto_quien_revisa_otro_worker_lo_releva(
    cable: Cable, vigilantes: list[alertas.Vigilante], monkeypatch: pytest.MonkeyPatch
) -> None:
    """La base conservaba el candado de un worker que ya no existe ≈ 2 h, o para siempre con algo mudo en
    medio, y ningún restaurante recibía avisos de comandas sin atender."""
    monkeypatch.setattr(alertas, "CANDADO_QUIETO_S", 1.0, raising=False)
    muerto, otro = _vigilante(cable.url), _vigilante(URL_PRUEBAS)
    vigilantes += [otro]
    assert await muerto._ser_lider()
    assert cable.matar(la_base_se_entera=False) == 1
    assert not await otro._ser_lider(), "la base sí se enteró: la prueba no prueba nada"
    await hasta(otro._ser_lider, 5)
    assert otro.es_lider


async def test_el_mismo_worker_lo_recupera_si_lo_que_murio_fue_su_conexion(
    cable: Cable, vigilantes: list[alertas.Vigilante], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(alertas, "CANDADO_QUIETO_S", 1.0, raising=False)
    monkeypatch.setattr(alertas, "PLAZO_CONSULTA_S", 0.3)
    uno = _vigilante(cable.url)
    vigilantes += [uno]
    assert await uno._ser_lider()
    assert cable.matar(la_base_se_entera=False) == 1
    assert not await uno._ser_lider(), "su candado lo tiene todavía la conexión muerta"
    await hasta(uno._ser_lider, 5)


async def test_quien_esta_sano_no_lo_pierde_por_callar_entre_dos_vueltas(
    vigilantes: list[alertas.Vigilante], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cinco vueltas con la conexión quieta entre ellas: más que el plazo en total, menos cada una."""
    monkeypatch.setattr(alertas, "CANDADO_QUIETO_S", 1.0, raising=False)
    lider, otro = _vigilante(URL_PRUEBAS), _vigilante(URL_PRUEBAS)
    vigilantes += [lider, otro]
    assert await lider._ser_lider()
    conexion = lider._conexion
    assert conexion is not None
    assert await conexion.fetchval("SHOW idle_session_timeout") == "1s"
    for _ in range(5):
        await asyncio.sleep(0.4)
        assert await lider._ser_lider()
        assert not await otro._ser_lider()
    assert lider._conexion is conexion, "se volvió a elegir en medio"


@pytest.mark.parametrize(("plazo", "avisos_de_mas"), [(0.5, 1), (10.0, 0)])
async def test_con_un_plazo_menor_que_la_revision_la_misma_comanda_suena_dos_veces(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[alertas.Vigilante],
    monkeypatch: pytest.MonkeyPatch,
    plazo: float,
    avisos_de_mas: int,
) -> None:
    """Por qué el plazo es largo: si vence mientras el líder todavía avisa, otro gana el candado y repite."""
    monkeypatch.setattr(alertas, "CANDADO_QUIETO_S", plazo, raising=False)
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await sesion.execute(
        text("UPDATE comanda SET creada_en = now() - interval '12 min' WHERE sesion_id = :s"),
        {"s": tres.sesion_id},
    )
    await sesion.execute(
        update(Restaurante)
        .where(Restaurante.id == mesa.restaurante_id)
        .values(**comprobado("hola@la-ceiba.example"))
    )
    await sesion.commit()

    class Correo:
        def __init__(self) -> None:
            self.enviados = 0
            self.mientras: Callable[[], Awaitable[Any]] | None = None

        async def enviar(self, *_: str) -> None:
            if self.mientras is not None:
                await self.mientras()
            self.enviados += 1

    del_lider, del_otro = Correo(), Correo()
    lider = alertas.Vigilante(fabrica_sesion, URL_PRUEBAS, del_lider, 10)
    otro = alertas.Vigilante(fabrica_sesion, URL_PRUEBAS, del_otro, 10)
    vigilantes += [lider, otro]

    async def tarda() -> None:
        await asyncio.sleep(1.0)
        await otro.revisar()

    del_lider.mientras = tarda
    await lider.revisar()
    assert del_lider.enviados == 1
    assert del_otro.enviados == avisos_de_mas


def _pasos_de_una_vuelta() -> int:
    """Los que `TrabajoPeriodico.ciclo` corre antes de G1: las huérfanas y la lista `pasos`."""
    codigo = textwrap.dedent(inspect.getsource(servicio_sesion.TrabajoPeriodico.ciclo))
    [pasos] = [
        nodo.value
        for nodo in ast.walk(ast.parse(codigo))
        if isinstance(nodo, ast.Assign) and ast.unparse(nodo.targets[0]) == "pasos"
    ]
    assert isinstance(pasos, ast.Tuple)
    return 1 + len(pasos.elts)


def test_el_plazo_del_candado_cabe_en_la_vuelta_mas_larga() -> None:
    """Si el plazo fuera menor que lo que calla un líder sano, la base le quitaría el candado en plena
    revisión y la misma comanda sonaría dos veces. La cuenta, término por término, está en
    `docs/plan/perf/2026-12-26-conexiones-muertas.md`; aquí sale de las constantes de cada paso."""
    from app.db.conexion import PLAZOS

    # Un paso que sólo usa la base: esperar una conexión del pool y una sentencia que vence.
    pool_s = engine.sync_engine.pool._timeout  # type: ignore[attr-defined]
    un_paso = pool_s + PLAZOS.sentencia_s
    # Después de tocar la conexión: los avisos (y el envío en curso, que termina), los respaldos con su
    # correo, las fotos y las dos purgas de importaciones, cada una con el archivo que ya empezó.
    avisar = alertas.PLAZO_DE_LA_RONDA_S + alertas.PLAZO_CORREO_S + 2 * un_paso
    respaldos = assets.PLAZO_ALMACEN_SEGUNDOS + alertas.PLAZO_CORREO_S
    fotos = fotos_sin_uso.PLAZO_VUELTA_S + fotos_sin_uso.PLAZO_ARCHIVO_S + un_paso
    importaciones = (
        2 * (purga_importaciones.PLAZO_VUELTA_S + purga_importaciones.PLAZO_ARCHIVO_S) + un_paso
    )
    resto = avisar + respaldos + fotos + importaciones
    intervalo = servicio_sesion.INTERVALO_CIERRE_SEGUNDOS
    pausa = max(intervalo - resto, intervalo / 10)
    callado = resto + pausa + _pasos_de_una_vuelta() * un_paso

    assert 1.25 * callado <= alertas.CANDADO_QUIETO_S, f"calla hasta {callado:.0f} s"
    assert 2 * intervalo <= alertas.CANDADO_QUIETO_S


async def test_el_plazo_es_solo_de_la_conexion_del_candado(
    vigilantes: list[alertas.Vigilante], esquema_migrado: str
) -> None:
    """A una conexión del pool o a la escucha, estar quieta es lo suyo: ese plazo las cortaría sanas."""
    lider = _vigilante(URL_PRUEBAS)
    vigilantes += [lider]
    assert await lider._ser_lider()
    assert lider._conexion is not None
    pregunta = "SELECT setting::int FROM pg_settings WHERE name = 'idle_session_timeout'"
    assert await lider._conexion.fetchval(pregunta) == alertas.CANDADO_QUIETO_S * 1000

    async with engine.connect() as del_pool:
        assert (await del_pool.execute(text(pregunta))).scalar() == 0
    ajustes: list[dict[str, Any]] = []
    conectar = asyncpg.connect

    async def anotar(*args: Any, **kw: Any) -> asyncpg.Connection:
        ajustes.append(kw.get("server_settings", {}))
        return await conectar(*args, **kw)

    escucha = avisos.Escucha(URL_PRUEBAS)
    with pytest.MonkeyPatch.context() as parche:
        parche.setattr(avisos.asyncpg, "connect", anotar)
        escucha.iniciar()
        try:
            async with asyncio.timeout(TOPE_S):
                await escucha.conectada.wait()
            assert escucha._conexion is not None
            assert await escucha._conexion.fetchval(pregunta) == 0
        finally:
            await escucha.detener()
    assert len(ajustes) == 1 and "idle_session_timeout" not in ajustes[0]


# --- El comando previo al despliegue -----------------------------------------------------------------


async def test_el_comando_previo_no_se_queda_esperando(
    cable: Cable, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(predespliegue, "PLAZO_DE_LA_MIRADA_SEGUNDOS", 0.5, raising=False)
    cable.matar_al_ver(b"to_regclass", llega=False)
    desde = time.monotonic()
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(predespliegue.revisiones_en_la_base(cable.url), TOPE_S)
    assert cable.vistos == 1
    assert time.monotonic() - desde < TOPE_S / 2, "lo cortó la prueba, no el comando"
