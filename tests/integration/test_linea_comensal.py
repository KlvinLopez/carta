"""T-3.20: la línea de avisos del comensal, `GET /p/sesion/eventos` (ADR-018, US-40).

Un solo worker (este proceso), con datos **confirmados** (`tests/avisos_pruebas.py`) y la
escucha de avisos sobre la base de pruebas cuando la prueba la necesita. Los plazos se acortan
dentro de sus cotas (`Settings`: latido 1 s, vida 5 s); los del ADR (25 s y 10 min ± 20 %) se
comprueban con la misma función que los calcula. Lo que cruza procesos (otro worker, un worker
muerto) está en `test_avisos_dos_workers.py`.
"""

from __future__ import annotations

import asyncio
import functools
import gc
import logging
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from app.api.publico import limites
from app.core.config import settings
from app.core.seguridad import Invitado, emitir_token_invitado, verificar_token_invitado
from app.db import async_session
from app.services import avisos
from app.services import sesion as servicio_sesion
from tests.avisos_pruebas import (
    LineaCruda,
    Mensaje,
    MesaConfirmada,
    cliente_confirmado,
    con_cookie,
    entrar,
    escucha_en_proceso,
    esperar,
    etag_actual,
)
from tests.borde import activar as activar_borde
from tests.borde import via_borde


@pytest.fixture(autouse=True)
def memoria_limpia() -> None:
    servicio_sesion.cache_estados.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
    servicio_sesion.cache_estados.vaciar()


@pytest.fixture
def plazos_cortos(monkeypatch: pytest.MonkeyPatch) -> None:
    """Latido de 1 s y vida de 5 s: las cotas mínimas de `Settings`."""
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 1.0)
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 5.0)


@pytest.fixture
async def mesa(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
    datos = await MesaConfirmada.crear(cuantas=2)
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
    async for escucha in escucha_en_proceso():
        yield escucha


async def _alias(http: AsyncClient, token: str, alias: str) -> None:
    respuesta = await http.patch(
        "/api/v1/p/miembro", json={"alias": alias}, headers=con_cookie(token)
    )
    assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# hola y cambio
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.2")
async def test_el_hola_trae_la_version_vigente_y_la_ventana(
    mesa: MesaConfirmada, http: AsyncClient
) -> None:
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        assert linea.estado == 200
        cabeceras = linea.cabeceras_respuesta
        assert cabeceras["content-type"].startswith("text/event-stream")
        assert cabeceras["cache-control"] == "no-store, no-transform"
        assert cabeceras["x-accel-buffering"] == "no"
        assert "content-length" not in cabeceras
        assert not [c for c in cabeceras if c.startswith("access-control-")]  # sin CORS
        hola = await linea.siguiente()
        assert hola.evento == "hola" and hola.retry == 3000
        assert hola.datos["etag"] == await etag_actual(http, token)
        assert hola.datos["ventana_reconexion_s"] == settings.LINEA_VENTANA_MIN_S == 5
        assert set(hola.datos) == {"evento", "etag", "ventana_reconexion_s"}
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.1")
@pytest.mark.ac("AC-40.2")
async def test_cada_aviso_llega_como_cambio_con_la_version_nueva(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    ana = await entrar(http, mesa.codigo)
    beto = await entrar(http, mesa.codigo)
    otra_mesa = await entrar(http, mesa.mesas[1][1])
    linea_ana = await LineaCruda(ana).abrir()
    linea_otra = await LineaCruda(otra_mesa).abrir()
    try:
        await linea_ana.siguiente()
        await linea_otra.siguiente()
        await _alias(http, beto, "Beto")  # escribe otro miembro de la mesa
        cambio = await linea_ana.siguiente(3)  # AC-02.3: el cambio se ve en 3 s o menos
        assert cambio.evento == "cambio"
        assert set(cambio.datos) == {"evento", "etag"}  # sin datos del negocio
        assert cambio.datos["etag"] == await etag_actual(http, ana)
        await linea_otra.nada_en(0.5)  # la otra mesa no se entera
    finally:
        await linea_ana.cerrar()
        await linea_otra.cerrar()


async def test_un_aviso_que_no_cambia_la_version_no_manda_cambio(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        hola = await linea.siguiente()
        sesion_id = verificar_token_invitado(token).sesion_id
        # `fin` avisa (`UPDATE OF`) pero no sale en la foto de una sesión viva (`entrada_cerrada`
        # sí sale desde T-3.10).
        async with async_session() as sesion:
            await sesion.execute(
                text("UPDATE sesion_grupal SET fin = now() WHERE id = :s"),
                {"s": sesion_id},
            )
            await sesion.commit()
        await linea.nada_en(0.6)
        assert hola.datos["etag"] == await etag_actual(http, token)
    finally:
        await linea.cerrar()


# ---------------------------------------------------------------------------
# Lo que queda por tiempo
# ---------------------------------------------------------------------------


class _RelojDeLaLinea:
    """El reloj de la línea en la mano de la prueba (T-4.74). Sólo avanza cuando ella lo dice:
    cuánto lleva la línea en silencio no depende de lo que tarde la máquina. El servidor sigue
    durmiendo en tiempo de verdad y mira este reloj cada vez que despierta."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.ahora = 1000.0  # con pasos de octavos de segundo, las restas son exactas
        self._aparcada = asyncio.Event()
        flujo = functools.partial(avisos.flujo, reloj=lambda: self.ahora)
        monkeypatch.setattr(avisos, "flujo", flujo)
        esperar_de_verdad = avisos.Linea.esperar

        async def esperar_a_la_vista(linea: avisos.Linea, segundos: float) -> None:
            self._aparcada.set()
            await esperar_de_verdad(linea, segundos)

        monkeypatch.setattr(avisos.Linea, "esperar", esperar_a_la_vista)

    async def la_linea_vuelve_a_dormir(self) -> None:
        """Vuelve cuando el servidor ya miró el reloj de ahora, mandó lo que tocaba y se durmió."""
        self._aparcada.clear()
        await asyncio.wait_for(self._aparcada.wait(), 10)


@pytest.mark.ac("AC-40.3")
async def test_dos_cambios_seguidos_no_dan_latido_y_el_silencio_si(
    mesa: MesaConfirmada,
    http: AsyncClient,
    escucha: avisos.Escucha,
    plazos_cortos: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 60.0)  # que no se cierre a media prueba
    reloj = _RelojDeLaLinea(monkeypatch)
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()

    async def silencio_hasta_el_latido() -> Mensaje:
        """Un octavo antes de cumplirse el plazo no sale nada; al cumplirse, sale el latido."""
        reloj.ahora += settings.LINEA_LATIDO_S - 0.125
        await reloj.la_linea_vuelve_a_dormir()
        await linea.nada_en(0.1)
        reloj.ahora += 0.125
        return await linea.siguiente()

    try:
        await linea.siguiente()
        await reloj.la_linea_vuelve_a_dormir()
        for i in range(5):  # un cambio cada medio latido: 2.5 latidos sin que salga ninguno
            reloj.ahora += settings.LINEA_LATIDO_S / 2
            await _alias(http, token, f"Ana {i}")
            mensaje = await linea.siguiente()
            assert mensaje.evento == "cambio", mensaje
            await reloj.la_linea_vuelve_a_dormir()
        latido = await silencio_hasta_el_latido()
        assert latido.evento == "latido", latido
        # Con la decisión 4.2 del ADR-018, el latido lleva la versión vigente.
        assert latido.datos["etag"] == await etag_actual(http, token)
        await reloj.la_linea_vuelve_a_dormir()
        siguiente = await silencio_hasta_el_latido()
        assert siguiente.evento == "latido", siguiente
    finally:
        await linea.cerrar()


async def test_sin_version_el_latido_lleva_null(
    mesa: MesaConfirmada, http: AsyncClient, plazos_cortos: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "LINEA_LATIDO_CON_VERSION", False)
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        latido = await linea.siguiente(3)
        assert latido.datos == {"evento": "latido", "etag": None}
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.4")
async def test_la_linea_se_cierra_sola_al_cumplir_su_vida_sin_fin(
    mesa: MesaConfirmada, http: AsyncClient, plazos_cortos: None
) -> None:
    token = await entrar(http, mesa.codigo)
    inicio = time.monotonic()
    linea = await LineaCruda(token).abrir()
    try:
        await linea.esperar_fin(plazo=8)
        duracion = time.monotonic() - inicio
        assert 4.0 - 0.1 <= duracion <= 6.0 + 0.5, duracion  # 5 s ± 20 %
        eventos = []
        while not linea.mensajes.empty():
            eventos.append(linea.mensajes.get_nowait().evento)
        assert "fin" not in eventos and eventos[0] == "hola"
        assert linea.cuerpo.startswith(b"retry: 3000\n")
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.4")
@pytest.mark.parametrize(("azar", "segundos"), [(0.8, 480.0), (1.2, 720.0), (1.0, 600.0)])
def test_con_el_plazo_del_adr_la_vida_va_de_8_a_12_minutos(azar: float, segundos: float) -> None:
    assert settings.LINEA_VIDA_S == 600.0
    vida = avisos.vida_de_linea(settings.LINEA_VIDA_S, lambda a, b: azar)
    assert vida == pytest.approx(segundos)
    muestras = [avisos.vida_de_linea(600.0) for _ in range(500)]
    assert 480.0 <= min(muestras) and max(muestras) <= 720.0


@pytest.mark.ac("AC-40.4")
def test_la_ventana_de_reconexion_crece_con_las_lineas(monkeypatch: pytest.MonkeyPatch) -> None:
    """Líneas del worker × el costo de reabrir una ÷ 0.5 núcleo, mínimo 5 s (ADR-018 punto 8; el
    costo lo midió T-4.4: 10 ms)."""
    registro = avisos.Registro()
    assert registro.ventana_reconexion() == 5
    monkeypatch.setattr(registro, "total", 5000)
    assert registro.ventana_reconexion() == 100
    monkeypatch.setattr(registro, "total", 10**6)
    assert registro.ventana_reconexion() == 600  # el esquema publica `le=600`


def test_fuera_de_pruebas_rigen_los_plazos_del_adr() -> None:
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError, match="LINEA_LATIDO_S"):
        Settings(ENTORNO="desarrollo", LINEA_LATIDO_S=1)
    with pytest.raises(ValidationError, match="LINEA_VIDA_S"):
        Settings(ENTORNO="desarrollo", LINEA_VIDA_S=5)
    with pytest.raises(ValidationError):
        Settings(ENTORNO="pruebas", LINEA_LATIDO_S=26)  # cota del latido
    with pytest.raises(ValidationError):
        Settings(ENTORNO="pruebas", LINEA_VIDA_S=721)  # cota de la vida (12 min)
    assert Settings(ENTORNO="pruebas", LINEA_LATIDO_S=1, LINEA_VIDA_S=5).LINEA_VIDA_S == 5


# ---------------------------------------------------------------------------
# La identidad se revalida (AC-40.11)
# ---------------------------------------------------------------------------


async def _retirar(sesion_id: uuid.UUID, miembro_id: uuid.UUID) -> None:
    """Sólo en pruebas: escribir `retirado` es de T-3.11 (y del rollback de Calvin)."""
    async with async_session() as sesion:
        await sesion.execute(
            text(
                "UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() "
                "WHERE id = :m AND sesion_id = :s"
            ),
            {"m": miembro_id, "s": sesion_id},
        )
        await sesion.commit()


async def _cerrar_mesa(sesion_id: uuid.UUID) -> None:
    async with async_session() as sesion:
        await sesion.execute(
            text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
            {"s": sesion_id},
        )
        await sesion.commit()


@pytest.mark.ac("AC-40.11")
async def test_retirar_al_comensal_cierra_su_linea_en_el_siguiente_aviso(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    ana = await entrar(http, mesa.codigo)
    beto = await entrar(http, mesa.codigo)
    linea_ana = await LineaCruda(ana).abrir()
    linea_beto = await LineaCruda(beto).abrir()
    try:
        await linea_ana.siguiente()
        await linea_beto.siguiente()
        invitado = verificar_token_invitado(beto)
        await _retirar(invitado.sesion_id, invitado.miembro_id)
        fin = await linea_beto.siguiente()
        assert fin.evento == "fin" and fin.datos == {"evento": "fin", "motivo": "retirado"}
        await linea_beto.esperar_fin()
        assert linea_beto.mensajes.empty()  # nada más después del fin
        # Ana sigue en la mesa: su línea no recibe `fin`, sólo un `cambio` (desde la ronda de
        # T-3.2 la foto ya no lista al retirado ni lo cuenta en `total_miembros`).
        cambio = await linea_ana.siguiente()
        assert cambio.evento == "cambio"
        await linea_ana.nada_en(0.5)
        assert not linea_ana.terminada
    finally:
        await linea_ana.cerrar()
        await linea_beto.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_cerrar_la_mesa_cierra_sus_lineas(
    mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        await _cerrar_mesa(verificar_token_invitado(token).sesion_id)
        fin = await linea.siguiente()
        assert fin.datos == {"evento": "fin", "motivo": "sesion_cerrada"}
        await linea.esperar_fin()
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_sin_aviso_el_latido_revalida_y_cierra(
    mesa: MesaConfirmada, http: AsyncClient, plazos_cortos: None
) -> None:
    """Sin escucha (un aviso perdido): el latido lee la memoria, que vive 2 s, y después la
    base; ahí ve que el comensal ya no vale y cierra con `fin` en lugar del latido."""
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        invitado = verificar_token_invitado(token)
        await _retirar(invitado.sesion_id, invitado.miembro_id)
        servicio_sesion.cache_estados.invalidar(invitado.sesion_id)
        fin = await linea.siguiente(3)
        assert fin.datos == {"evento": "fin", "motivo": "retirado"}
        await linea.esperar_fin()
    finally:
        await linea.cerrar()


# ---------------------------------------------------------------------------
# Quién abre línea y cuántas (AC-40.12)
# ---------------------------------------------------------------------------


async def test_sin_cookie_no_hay_linea(esquema_migrado: str) -> None:
    linea = await LineaCruda(None).abrir()
    await linea.esperar_fin()
    assert linea.estado == 401
    assert b'"SIN_CREDENCIAL"' in linea.cuerpo
    assert linea.cabeceras_respuesta["cache-control"] == "no-store"
    assert avisos.registro.total == 0


async def test_con_la_cookie_de_otra_mesa_no_hay_linea(
    mesa: MesaConfirmada, http: AsyncClient
) -> None:
    """Un miembro de la mesa 2 con el `sesion_id` de la mesa 1 (token firmado a mano): 401."""
    uno = verificar_token_invitado(await entrar(http, mesa.mesas[0][1]))
    dos = verificar_token_invitado(await entrar(http, mesa.mesas[1][1]))
    cruzado = emitir_token_invitado(Invitado(dos.miembro_id, uno.sesion_id, uno.restaurante_id))
    linea = await LineaCruda(cruzado).abrir()
    await linea.esperar_fin()
    assert linea.estado == 401 and b'"TOKEN_INVALIDO"' in linea.cuerpo
    assert avisos.registro.total == 0


async def test_una_mesa_cerrada_responde_410_sin_abrir_linea(
    mesa: MesaConfirmada, http: AsyncClient
) -> None:
    token = await entrar(http, mesa.codigo)
    await _cerrar_mesa(verificar_token_invitado(token).sesion_id)
    linea = await LineaCruda(token).abrir()
    await linea.esperar_fin()
    assert linea.estado == 410 and b'"SESION_CERRADA"' in linea.cuerpo
    assert linea.cabeceras_respuesta["cache-control"] == "no-store"
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.12")
async def test_la_cuarta_linea_del_mismo_comensal_cierra_la_mas_antigua(
    mesa: MesaConfirmada, http: AsyncClient
) -> None:
    token = await entrar(http, mesa.codigo)
    lineas = [await LineaCruda(token).abrir() for _ in range(3)]
    try:
        for linea in lineas:
            assert (await linea.siguiente()).evento == "hola"
        cuarta = await LineaCruda(token).abrir()
        lineas.append(cuarta)
        assert cuarta.estado == 200
        fin = await lineas[0].siguiente()
        assert fin.datos == {"evento": "fin", "motivo": "reemplazada"}
        await lineas[0].esperar_fin()
        assert (await cuarta.siguiente()).evento == "hola"
        assert not lineas[1].terminada and not lineas[2].terminada
        assert avisos.registro.total == 3
    finally:
        for linea in lineas:
            await linea.cerrar()
    assert avisos.registro.total == 0


async def _es_429(linea: LineaCruda) -> None:
    await linea.esperar_fin()
    assert linea.estado == 429, linea.cuerpo
    assert b'"DEMASIADAS_LINEAS"' in linea.cuerpo
    assert linea.cabeceras_respuesta["retry-after"] == str(avisos.RETRY_AFTER_S)
    assert linea.cabeceras_respuesta["cache-control"] == "no-store"


@pytest.mark.ac("AC-40.12")
async def test_tope_de_lineas_por_ip(
    mesa: MesaConfirmada, http: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(avisos, "MAX_POR_IP", 2)
    activar_borde(monkeypatch)
    tokens = [await entrar(http, mesa.codigo) for _ in range(3)]
    desde = via_borde("203.0.113.7")
    abiertas = [await LineaCruda(t, desde).abrir() for t in tokens[:2]]
    try:
        await _es_429(await LineaCruda(tokens[2], desde).abrir())
        otra_ip = await LineaCruda(tokens[2], via_borde("203.0.113.8")).abrir()
        abiertas.append(otra_ip)
        assert otra_ip.estado == 200
    finally:
        for linea in abiertas:
            await linea.cerrar()


@pytest.mark.ac("AC-40.12")
async def test_entrando_directo_rotar_cabeceras_no_cambia_el_cubo_de_lineas(
    mesa: MesaConfirmada, http: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """T-2.8 (nota de la revisión de T-3.20): sin la cabecera del borde, rotar
    `X-Forwarded-For` y `CF-Connecting-IP` no da un cubo nuevo ni llena el de otra IP."""
    monkeypatch.setattr(avisos, "MAX_POR_IP", 2)
    activar_borde(monkeypatch)
    tokens = [await entrar(http, mesa.codigo) for _ in range(4)]

    def falsas(n: int) -> dict[str, str]:
        return {"X-Forwarded-For": f"203.0.113.{n}", "CF-Connecting-IP": f"203.0.113.{n}"}

    abiertas = [await LineaCruda(t, falsas(n)).abrir() for n, t in enumerate(tokens[:2])]
    try:
        assert [linea.estado for linea in abiertas] == [200, 200]
        await _es_429(await LineaCruda(tokens[2], falsas(9)).abrir())
        # La IP que el cliente fingía sigue con su cupo entero por el borde.
        ajena = await LineaCruda(tokens[3], via_borde("203.0.113.0")).abrir()
        abiertas.append(ajena)
        assert ajena.estado == 200
    finally:
        for linea in abiertas:
            await linea.cerrar()


@pytest.mark.ac("AC-40.12")
async def test_con_el_borde_roto_las_lineas_avisan_una_vez(
    mesa: MesaConfirmada,
    http: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Ronda 2 de T-2.8, C1: con la regla del borde rota las líneas (con cookie, sin la
    cabecera) comparten el cubo directo; al pasar el tope reciben 429 y el vigía deja **un**
    `warning`, aunque ninguna pasó por el límite de peticiones. Con los topes reducidos (2
    líneas por IP, aviso al pasar de 2) en vez de 300 y 100."""
    monkeypatch.setattr(avisos, "MAX_POR_IP", 2)
    activar_borde(monkeypatch)
    tokens = [await entrar(http, mesa.codigo) for _ in range(3)]
    # Después de entrar (las `entrar` también caen en el cubo directo y avisarían antes).
    monkeypatch.setattr(limites, "vigia_directo", limites.VigiaDirecto(2))
    with caplog.at_level("WARNING", logger="carta.limites"):
        caplog.clear()
        abiertas = [await LineaCruda(t).abrir() for t in tokens[:2]]
        try:
            assert [linea.estado for linea in abiertas] == [200, 200]
            await _es_429(await LineaCruda(tokens[2]).abrir())
        finally:
            for linea in abiertas:
                await linea.cerrar()
    avisos_log = [r for r in caplog.records if r.name == "carta.limites"]
    assert len(avisos_log) == 1
    assert "cabecera del borde" in avisos_log[0].getMessage()


@pytest.mark.ac("AC-40.12")
async def test_tope_de_lineas_por_restaurante_y_por_worker(
    mesa: MesaConfirmada, http: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 2 mesas activas × 1 línea por mesa (en vez de 24) = 2 líneas para el restaurante.
    monkeypatch.setattr(avisos, "LINEAS_POR_MESA_ACTIVA", 1)
    monkeypatch.setattr(avisos.registro, "_topes", {})
    tokens = [await entrar(http, mesa.codigo) for _ in range(3)]
    abiertas = [await LineaCruda(t).abrir() for t in tokens[:2]]
    try:
        await _es_429(await LineaCruda(tokens[2]).abrir())
        for linea in abiertas:
            await linea.cerrar()
        monkeypatch.setattr(avisos, "MAX_POR_WORKER", 1)
        abiertas = [await LineaCruda(tokens[0]).abrir()]
        await _es_429(await LineaCruda(tokens[1]).abrir())
    finally:
        for linea in abiertas:
            await linea.cerrar()
        avisos.registro._topes.clear()


async def test_abrir_una_linea_cuenta_en_el_limite_de_tasa(
    mesa: MesaConfirmada, http: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.publico import limites

    monkeypatch.setattr(limites, "por_token", limites.VentanaMovil(1))
    token = await entrar(http, mesa.codigo)
    primera = await LineaCruda(token).abrir()
    try:
        segunda = await LineaCruda(token).abrir()
        await segunda.esperar_fin()
        assert segunda.estado == 429 and b'"DEMASIADAS_PETICIONES"' in segunda.cuerpo
    finally:
        await primera.cerrar()


async def test_el_log_no_lleva_el_codigo_de_mesa(
    mesa: MesaConfirmada,
    http: AsyncClient,
    escucha: avisos.Escucha,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        await _alias(http, token, "Carla")
        await linea.siguiente()
    finally:
        await linea.cerrar()
    registros = "\n".join(f"{r.getMessage()} {getattr(r, 'ruta', '')}" for r in caplog.records)
    assert "/api/v1/p/sesion/eventos" in registros
    assert mesa.codigo not in registros


# ---------------------------------------------------------------------------
# Ronda de revisión (B1, C1, mutaciones 07 y 25)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.11")
async def test_un_retirado_no_abre_linea(mesa: MesaConfirmada, http: AsyncClient) -> None:
    """B1: sólo `fin` (`retirado`), sin `hola` ni registro; no 401 (el teléfono volvería a
    entrar solo con la reentrada de T-2.4 después de que el personal lo quitó)."""
    token = await entrar(http, mesa.codigo)
    invitado = verificar_token_invitado(token)
    # Tres líneas suyas de antes, sin escucha: no se enteran del retiro (se cerrarían en su
    # siguiente latido). Abrir otra no debe registrarla: si contara, cerraría la más antigua
    # con `fin` (`reemplazada`).
    viejas = [await LineaCruda(token).abrir() for _ in range(3)]
    for vieja in viejas:
        await vieja.siguiente()
    await _retirar(invitado.sesion_id, invitado.miembro_id)
    servicio_sesion.cache_estados.invalidar(invitado.sesion_id)
    linea = await LineaCruda(token).abrir()
    await linea.esperar_fin()
    await viejas[0].nada_en(0.3)
    assert avisos.registro.total == 3
    for vieja in viejas:
        await vieja.cerrar()
    assert linea.estado == 200
    assert linea.cabeceras_respuesta["content-type"].startswith("text/event-stream")
    mensajes = []
    while not linea.mensajes.empty():
        mensajes.append(linea.mensajes.get_nowait())
    assert [(m.evento, m.datos) for m in mensajes] == [
        ("fin", {"evento": "fin", "motivo": "retirado"})
    ]
    assert avisos.registro.total == 0


@pytest.mark.parametrize(
    "cabeceras",
    [
        {"Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "same-origin"},
        {"Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "cross-site"},
        # Ronda 2: `staging.carta.cooking` y `carta.cooking` son el mismo sitio.
        {"Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-site"},
        {"Sec-Fetch-Site": "same-site"},
        {"Sec-Fetch-Mode": "no-cors"},
        {"Sec-Fetch-Mode": "same-origin", "Sec-Fetch-Site": "same-origin"},
    ],
)
async def test_una_navegacion_o_otro_sitio_no_abre_linea(
    mesa: MesaConfirmada, http: AsyncClient, cabeceras: dict[str, str]
) -> None:
    """C1: la cookie `SameSite=Lax` viaja en una navegación desde otro sitio; tres de ellas
    cerrarían la línea real con `fin` (`reemplazada`)."""
    token = await entrar(http, mesa.codigo)
    real = await LineaCruda(token).abrir()
    try:
        await real.siguiente()
        for _ in range(3):
            ajena = await LineaCruda(token, cabeceras).abrir()
            await ajena.esperar_fin()
            assert ajena.estado == 403 and b'"LINEA_NO_PERMITIDA"' in ajena.cuerpo
            assert ajena.cabeceras_respuesta["cache-control"] == "no-store"
        await real.nada_en(0.3)
        assert not real.terminada and avisos.registro.total == 1
    finally:
        await real.cerrar()


@pytest.mark.parametrize(
    "propias",
    [{"Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin"}, {}],
    ids=["same-origin-cors", "sin-cabeceras"],
)
async def test_el_eventsource_del_mismo_origen_si_abre_linea(
    mesa: MesaConfirmada, http: AsyncClient, propias: dict[str, str]
) -> None:
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token, propias).abrir()
    try:
        assert linea.estado == 200 and (await linea.siguiente()).evento == "hola"
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.2")
async def test_un_cambio_entre_abrir_y_leer_no_se_pierde(
    mesa: MesaConfirmada,
    http: AsyncClient,
    escucha: avisos.Escucha,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mutación 07: la lectura del `hola` ve el estado viejo y la escritura confirma (y su
    aviso llega) antes de que la línea empiece a mandar. Suscrita antes de leer, la línea
    recibe el `cambio`; suscrita después, se perdería."""
    ana = await entrar(http, mesa.codigo)
    beto = await entrar(http, mesa.codigo)
    original = servicio_sesion.estado
    llamadas = 0

    async def lenta(sesion: object, invitado: Invitado) -> servicio_sesion.FotoEstado:
        nonlocal llamadas
        llamadas += 1
        foto = await original(sesion, invitado)  # type: ignore[arg-type]
        if llamadas == 2:  # la lectura del `hola`, ya suscrita
            recibidos = escucha.avisos_recibidos
            await _alias(http, beto, "Beto a mitad")
            limite = time.monotonic() + 5
            while escucha.avisos_recibidos == recibidos:
                assert time.monotonic() < limite
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.2)  # el reparto del aviso ya corrió
        return foto

    monkeypatch.setattr(servicio_sesion, "estado", lenta)
    linea = await LineaCruda(ana).abrir()
    try:
        hola = await linea.siguiente()
        monkeypatch.setattr(servicio_sesion, "estado", original)
        nueva = await etag_actual(http, ana)
        assert hola.datos["etag"] != nueva  # el `hola` salió con la versión vieja
        cambio = await linea.siguiente()
        assert cambio.evento == "cambio" and cambio.datos["etag"] == nueva
    finally:
        await linea.cerrar()


async def test_una_linea_abierta_no_retiene_conexiones_del_pool(
    mesa: MesaConfirmada, http: AsyncClient
) -> None:
    """Mutación 25: la sesión de la petición se suelta antes de empezar a mandar."""
    from app.db.database import engine

    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        assert engine.pool.checkedout() == 0  # type: ignore[attr-defined]
    finally:
        await linea.cerrar()


# ---------------------------------------------------------------------------
# Ronda 3 (code-review del PR 53): la línea nunca se queda en el registro
# ---------------------------------------------------------------------------


async def test_si_falla_despues_de_abrir_la_linea_no_queda_en_el_registro(
    mesa: MesaConfirmada, http: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Fallo 3: soltar la conexión de la base falla después de registrar la línea."""
    from sqlalchemy.ext.asyncio import AsyncSession

    token = await entrar(http, mesa.codigo)
    original = AsyncSession.close
    llamadas = 0

    async def falla(self: AsyncSession) -> None:
        nonlocal llamadas
        llamadas += 1
        await original(self)
        if llamadas == 1:
            raise RuntimeError("se cayó al soltar la conexión")

    monkeypatch.setattr(AsyncSession, "close", falla)
    linea = await LineaCruda(token).abrir()
    await linea.esperar_fin()
    assert linea.estado == 500
    assert avisos.registro.total == 0
    assert not avisos.registro._por_ip and not avisos.registro._por_restaurante
    assert not avisos.registro.mesa.lineas


async def test_una_respuesta_que_nunca_se_manda_suelta_su_linea(
    mesa: MesaConfirmada, http: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Fallo 3: un middleware que falla (o una cancelación) antes de llamar a la respuesta;
    el generador nunca arranca y su `finally` no corre. La línea sale del registro al pasar
    `PLAZO_ARRANQUE_S` sin arrancar."""
    from app.api import linea as modulo_linea

    monkeypatch.setattr(avisos, "PLAZO_ARRANQUE_S", 0.3)
    token = await entrar(http, mesa.codigo)

    async def nunca(self: modulo_linea.RespuestaLinea, *_: object) -> None:
        raise RuntimeError("un middleware falló antes de mandar")

    monkeypatch.setattr(modulo_linea.RespuestaLinea, "__call__", nunca)
    linea = await LineaCruda(token).abrir()
    await linea.esperar_fin()
    assert linea.estado == 500
    assert avisos.registro.total == 1  # registrada y sin arrancar...
    await esperar(lambda: avisos.registro.total == 0, 2)  # ...hasta el plazo
    assert not avisos.registro._por_ip and not avisos.registro.mesa.lineas


@pytest.mark.ac("AC-40.3")
@pytest.mark.parametrize("cuando", ["esperandola", "tras-el-plazo", "al-acabar-su-vida"])
async def test_si_el_telefono_se_va_con_la_base_sin_contestar_no_queda_un_error(
    mesa: MesaConfirmada,
    http: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    cuando: str,
) -> None:
    """T-4.89, ronda (A3): la lectura del latido se cancela con la consulta a medias, en una conexión
    de verdad. Cancelada dos veces, SQLAlchemy dejaba «Exception terminating connection» con su traza
    (un evento de Sentry por línea); y la ruta acababa con una cancelación que nadie pidió. Lo mismo
    si la que se va es la línea, porque se le acabó la vida (AC-40.4)."""
    gc.collect()  # las tareas que otras pruebas dejaron morir con error se quejan aquí, no abajo
    caplog.clear()
    leyendo = asyncio.Event()
    lecturas: list[asyncio.Task[Any] | None] = []

    async def sin_contestar(_: uuid.UUID) -> None:
        lecturas.append(asyncio.current_task())
        async with async_session() as sesion:
            leyendo.set()
            await sesion.execute(text("SELECT pg_sleep(30)"))

    se_acaba = cuando == "al-acabar-su-vida"
    reloj = _RelojDeLaLinea(monkeypatch) if se_acaba else None  # la hora la pone la prueba
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 0.125)
    monkeypatch.setattr(avisos, "vida_de_linea", lambda _base: 0.375 if se_acaba else 600.0)
    monkeypatch.setattr(avisos, "PLAZO_LECTURA_LATIDO_S", 0.3 if cuando == "tras-el-plazo" else 20)
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    assert (await linea.siguiente()).evento == "hola"
    monkeypatch.setattr(avisos.registro.mesa, "lector", sin_contestar)
    caplog.set_level(logging.WARNING)
    if reloj is not None:
        reloj.ahora += 0.125
    await asyncio.wait_for(leyendo.wait(), 10)
    if cuando == "tras-el-plazo":
        assert (await linea.siguiente()).datos["etag"] is None
    if reloj is not None:
        reloj.ahora += 0.25
        await linea.esperar_fin()
        assert linea.mensajes.empty()  # se cerró sin latido
    else:
        await asyncio.sleep(0.1)  # que la consulta ya esté en PostgreSQL
    await linea.cerrar()  # espera a la ruta: si acaba con un error, sale aquí
    [lectura] = lecturas
    assert lectura is not None and lectura.get_name() == "latido-mesa"
    await asyncio.wait({lectura}, timeout=10)
    assert lectura.cancelled()
    del lectura
    lecturas.clear()
    gc.collect()  # y las de ésta, antes de mirar
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR] == []
    assert avisos.registro.lecturas._value == avisos.LECTURAS_SIMULTANEAS
