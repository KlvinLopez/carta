"""T-3.4: la línea de avisos del personal, `GET /op/eventos` (ADR-018, US-40).

Como la del comensal (`test_linea_comensal.py`): un worker (este proceso), datos
**confirmados** (`tests/avisos_pruebas.py`) y la escucha de avisos sobre la base de pruebas.
La línea es del restaurante de la cookie: `hola` con el `ETag` de `GET /op/mesas`, `cambio`
con cada aviso del restaurante (y de ningún otro), y `fin` si la persona ya no vale.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from app.core.config import settings
from app.core.seguridad import COOKIE_PERSONAL
from app.db import async_session
from app.db.models import PersonalRestaurante, Restaurante
from app.services import avisos, personal
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from tests import fabricas
from tests.aparato_pruebas import aparatos_de_prueba
from tests.avisos_pruebas import (
    LineaCruda,
    MesaConfirmada,
    cliente_confirmado,
    con_cookie,
    entrar,
    escucha_en_proceso,
)
from tests.comanda_pruebas import borrar_restaurante
from tests.personal_pruebas import con_cookie_personal, token_de

RUTA = "/api/v1/op/eventos"


@pytest.fixture(autouse=True)
def memoria_limpia() -> None:
    servicio_sesion.cache_estados.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
    servicio_sesion.cache_estados.vaciar()


@pytest.fixture
def plazos_cortos(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 1.0)
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 5.0)


@dataclass
class Local:
    """Un restaurante confirmado con una mesa, un platillo y una persona del personal."""

    mesa: MesaConfirmada
    platillo_id: UUID
    persona: PersonalRestaurante
    token: str
    aparato: str  # la cookie de un aparato autorizado del restaurante (T-3.27)

    @property
    def restaurante_id(self) -> UUID:
        return self.mesa.restaurante

    def linea(self, **extra: object) -> LineaCruda:
        extra.setdefault("aparato", self.aparato)
        return LineaCruda(self.token, ruta=RUTA, cookie=COOKIE_PERSONAL, **extra)  # type: ignore[arg-type]


async def _local() -> Local:
    mesa = await MesaConfirmada.crear()
    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        categoria = await fabricas.crear_categoria(s, restaurante)
        platillo = await fabricas.crear_platillo(s, restaurante, categoria)
        persona = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
        # El aparato de prueba del restaurante (el que pone el cliente `http` a toda petición
        # de `/op`): la cookie de la persona sólo vale con esa autorización (AC-41.13).
        aparato = await aparatos_de_prueba.de(s, restaurante.id)
        token = await token_de(s, persona)
    return Local(mesa, platillo.id, persona, token, aparato)


@pytest.fixture
async def locales(esquema_migrado: str) -> AsyncIterator[tuple[Local, Local]]:
    uno, otro = await _local(), await _local()
    try:
        yield uno, otro
    finally:
        # Orden por orden (un miembro con dos rondas enviadas choca con el borrado de
        # `MesaConfirmada`, que desbloquea todas a la vez).
        await borrar_restaurante(async_session, uno.restaurante_id)
        await borrar_restaurante(async_session, otro.restaurante_id)


@pytest.fixture
async def http(esquema_migrado: str) -> AsyncIterator[AsyncClient]:
    async with await cliente_confirmado() as cliente:
        yield cliente


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for escucha in escucha_en_proceso():
        yield escucha


async def _etag_mesas(http: AsyncClient, local: Local) -> str:
    respuesta = await http.get("/api/v1/op/mesas", headers=con_cookie_personal(local.token))
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.headers["etag"]


async def _comanda(http: AsyncClient, local: Local) -> None:
    """Un comensal entra, pide y confirma: sale la comanda de la ronda 1."""
    token = await entrar(http, local.mesa.codigo)
    agregado = await http.post(
        "/api/v1/p/orden/items",
        json={"platillo_id": str(local.platillo_id), "cantidad": 1},
        headers=con_cookie(token),
    )
    assert agregado.status_code == 201, agregado.text
    confirmado = await http.post("/api/v1/p/orden/confirmar", headers=con_cookie(token))
    assert confirmado.status_code == 200, confirmado.text


@pytest.mark.ac("AC-40.1")
async def test_el_hola_trae_el_etag_de_las_mesas(
    locales: tuple[Local, Local], http: AsyncClient
) -> None:
    uno, _ = locales
    linea = await uno.linea().abrir()
    try:
        assert linea.estado == 200
        cabeceras = linea.cabeceras_respuesta
        assert cabeceras["content-type"].startswith("text/event-stream")
        assert cabeceras["cache-control"] == "no-store, no-transform"
        assert cabeceras["x-accel-buffering"] == "no"
        hola = await linea.siguiente()
        assert hola.evento == "hola" and hola.retry == 3000
        assert hola.datos["etag"] == await _etag_mesas(http, uno)
        assert hola.datos["ventana_reconexion_s"] >= 5
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.1")
@pytest.mark.ac("AC-13.4")
async def test_una_comanda_llega_como_cambio_a_su_restaurante_y_no_a_otro(
    locales: tuple[Local, Local], http: AsyncClient, escucha: avisos.Escucha
) -> None:
    uno, otro = locales
    linea_uno = await uno.linea().abrir()
    linea_otro = await otro.linea().abrir()
    try:
        assert (await linea_uno.siguiente()).evento == "hola"
        assert (await linea_otro.siguiente()).evento == "hola"
        await _comanda(http, uno)
        # Entrar y pedir también avisan: se toma el último cambio y se compara con la lectura.
        cambio = await linea_uno.siguiente()
        assert cambio.evento == "cambio"
        etag = await _etag_mesas(http, uno)
        while cambio.datos["etag"] != etag:
            cambio = await linea_uno.siguiente()
            assert cambio.evento == "cambio"
        assert set(cambio.datos) == {"evento", "etag"}  # sin datos del negocio
        await linea_otro.nada_en(0.5)
    finally:
        await linea_uno.cerrar()
        await linea_otro.cerrar()


@pytest.mark.ac("AC-14.1")
async def test_una_llamada_tambien_avisa(
    locales: tuple[Local, Local], http: AsyncClient, escucha: avisos.Escucha
) -> None:
    uno, _ = locales
    token = await entrar(http, uno.mesa.codigo)
    linea = await uno.linea().abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        llamada = await http.post("/api/v1/p/llamar-mesero", headers=con_cookie(token))
        assert llamada.status_code in (200, 201), llamada.text
        cambio = await linea.siguiente()
        assert cambio.evento == "cambio"
        assert cambio.datos["etag"] == await _etag_mesas(http, uno)
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_reasignar_el_pin_cierra_la_linea_con_fin(
    locales: tuple[Local, Local], escucha: avisos.Escucha
) -> None:
    uno, _ = locales
    linea = await uno.linea().abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        async with async_session() as s:
            await personal.reasignar_pin(s, uno.persona.id, uno.restaurante_id, "5678")
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "sesion_revocada")
        await linea.esperar_fin()
        await linea.nada_en(0.2)
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.11")
async def test_dar_de_baja_a_la_persona_cierra_su_linea(
    locales: tuple[Local, Local], escucha: avisos.Escucha
) -> None:
    uno, _ = locales
    linea = await uno.linea().abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        async with async_session() as s:
            await personal.cambiar_personal(s, uno.persona.id, uno.restaurante_id, activo=False)
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "persona_inactiva")
        await linea.esperar_fin()
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_un_restaurante_inactivo_cierra_sus_lineas(
    locales: tuple[Local, Local], escucha: avisos.Escucha
) -> None:
    uno, otro = locales
    linea = await uno.linea().abrir()
    linea_otro = await otro.linea().abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        assert (await linea_otro.siguiente()).evento == "hola"
        async with async_session() as s:
            await s.execute(
                text("UPDATE restaurante SET activo = false WHERE id = :r"),
                {"r": uno.restaurante_id},
            )
            await s.commit()
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "restaurante_inactivo")
        await linea_otro.nada_en(0.3)
    finally:
        await linea.cerrar()
        await linea_otro.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_sin_aviso_el_latido_revalida_y_cierra(
    locales: tuple[Local, Local], plazos_cortos: None
) -> None:
    """Sin escucha (ningún aviso llega): el siguiente latido lee la base y manda `fin`."""
    uno, _ = locales
    linea = await uno.linea().abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        latido = await linea.siguiente(3)
        assert latido.evento == "latido"
        async with async_session() as s:
            await personal.reasignar_pin(s, uno.persona.id, uno.restaurante_id, "5678")
        fin = await linea.siguiente(3)
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "sesion_revocada")
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_sin_cookie_o_desde_otro_sitio_no_hay_linea(
    locales: tuple[Local, Local], http: AsyncClient
) -> None:
    uno, _ = locales
    sin = await LineaCruda(None, ruta=RUTA, cookie=COOKIE_PERSONAL, aparato=uno.aparato).abrir()
    await sin.esperar_fin()
    assert sin.estado == 401
    # T-3.27: sin aparato autorizado, ni siquiera con la cookie de la persona (AC-41.3).
    sin_aparato = await LineaCruda(uno.token, ruta=RUTA, cookie=COOKIE_PERSONAL).abrir()
    await sin_aparato.esperar_fin()
    assert sin_aparato.estado == 403
    otro_sitio = await uno.linea(cabeceras={"Sec-Fetch-Site": "cross-site"}).abrir()
    await otro_sitio.esperar_fin()
    assert otro_sitio.estado == 403
    navegacion = await uno.linea(cabeceras={"Sec-Fetch-Mode": "navigate"}).abrir()
    await navegacion.esperar_fin()
    assert navegacion.estado == 403
    # La cookie de un comensal no abre la línea del personal.
    token = await entrar(http, uno.mesa.codigo)
    comensal = await LineaCruda(token, ruta=RUTA, aparato=uno.aparato).abrir()
    await comensal.esperar_fin()
    assert comensal.estado == 401
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.1")
async def test_la_cuarta_linea_de_la_misma_persona_cierra_la_mas_antigua(
    locales: tuple[Local, Local],
) -> None:
    uno, _ = locales
    lineas = [await uno.linea().abrir() for _ in range(3)]
    try:
        for linea in lineas:
            assert (await linea.siguiente()).evento == "hola"
        cuarta = await uno.linea().abrir()
        lineas.append(cuarta)
        assert (await cuarta.siguiente()).evento == "hola"
        fin = await lineas[0].siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "reemplazada")
    finally:
        for linea in lineas:
            await linea.cerrar()
    assert avisos.registro.total == 0


# ---------------------------------------------------------------------------
# Ronda de revisión de T-3.4 (B1, B7)
# ---------------------------------------------------------------------------


async def _dos_rondas(http: AsyncClient, local: Local) -> list[str]:
    """Un comensal con dos comandas abiertas en la misma mesa; regresa sus ids por secuencia."""
    token = await entrar(http, local.mesa.codigo)
    for _ in range(2):
        agregado = await http.post(
            "/api/v1/p/orden/items",
            json={"platillo_id": str(local.platillo_id), "cantidad": 1},
            headers=con_cookie(token),
        )
        assert agregado.status_code == 201, agregado.text
        confirmado = await http.post("/api/v1/p/orden/confirmar", headers=con_cookie(token))
        assert confirmado.status_code == 200, confirmado.text
    async with async_session() as s:
        filas = await s.scalars(
            text("SELECT c.id FROM comanda c WHERE c.restaurante_id = :r ORDER BY c.secuencia"),
            {"r": local.restaurante_id},
        )
        return [str(c) for c in filas.all()]


@pytest.mark.ac("AC-40.1")
@pytest.mark.ac("AC-13.4")
async def test_atender_la_comanda_1_con_la_2_abierta_manda_cambio(
    locales: tuple[Local, Local], http: AsyncClient, escucha: avisos.Escucha
) -> None:
    uno, _ = locales
    primera, _segunda = await _dos_rondas(http, uno)
    linea = await uno.linea().abrir()
    try:
        hola = await linea.siguiente()
        assert hola.evento == "hola"
        atendida = await http.post(
            f"/api/v1/op/comandas/{primera}/atender", headers=con_cookie_personal(uno.token)
        )
        assert atendida.status_code == 200, atendida.text
        cambio = await linea.siguiente()
        assert cambio.evento == "cambio"
        assert cambio.datos["etag"] != hola.datos["etag"]
        assert cambio.datos["etag"] == await _etag_mesas(http, uno)
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.11")
async def test_cambiar_el_rol_cierra_la_linea(
    locales: tuple[Local, Local], escucha: avisos.Escucha
) -> None:
    uno, _ = locales
    linea = await uno.linea().abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        async with async_session() as s:
            await personal.cambiar_personal(s, uno.persona.id, uno.restaurante_id, rol="capitan")
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "sesion_revocada")
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-40.1")
async def test_la_linea_se_cierra_sola_al_cumplir_su_vida(
    locales: tuple[Local, Local], plazos_cortos: None
) -> None:
    uno, _ = locales
    linea = await uno.linea().abrir()
    try:
        hola = await linea.siguiente()
        assert hola.retry == 3000
        await linea.esperar_fin(5.0 * 1.2 + 1.5)
        eventos = []
        while not linea.mensajes.empty():
            eventos.append(linea.mensajes.get_nowait().evento)
        assert "fin" not in eventos  # termina sin `fin`: el navegador vuelve solo
        assert linea.terminada
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.11")
async def test_quien_deja_de_valer_al_abrir_recibe_un_solo_fin(
    locales: tuple[Local, Local], monkeypatch: pytest.MonkeyPatch
) -> None:
    """La persona se da de baja entre la cookie y la lectura del `hola`: 200 con un solo
    `fin`, sin `hola` ni registro."""
    uno, _ = locales
    original = servicio_comanda.leer_foto

    async def leer_tras_la_baja(sesion: Any, rid: Any) -> Any:
        async with async_session() as s:
            await s.execute(
                text("UPDATE personal_restaurante SET activo = false WHERE id = :p"),
                {"p": uno.persona.id},
            )
            await s.commit()
        return await original(sesion, rid)

    monkeypatch.setattr(servicio_comanda, "leer_foto", leer_tras_la_baja)
    linea = await uno.linea().abrir()
    try:
        await linea.esperar_fin()
        assert linea.estado == 200
        mensajes = []
        while not linea.mensajes.empty():
            mensajes.append(linea.mensajes.get_nowait())
        assert [(m.evento, m.datos.get("motivo")) for m in mensajes] == [
            ("fin", "persona_inactiva")
        ]
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-40.1")
async def test_topes_de_lineas_por_ip_y_por_restaurante(
    locales: tuple[Local, Local], monkeypatch: pytest.MonkeyPatch
) -> None:
    uno, otro = locales
    abiertas: list[LineaCruda] = []
    try:
        # Por restaurante: tope de 2; la de otro restaurante no cuenta.
        async def tope(_sesion: Any, _rid: Any) -> int:
            return 2

        monkeypatch.setattr(avisos.registro, "tope_del_restaurante", tope)
        for _ in range(2):
            abiertas.append(await uno.linea().abrir())
        tercera = await uno.linea().abrir()
        await tercera.esperar_fin()
        assert tercera.estado == 429
        assert "retry-after" in tercera.cabeceras_respuesta
        assert b"DEMASIADAS_LINEAS" in tercera.cuerpo
        del_otro = await otro.linea().abrir()
        abiertas.append(del_otro)
        assert del_otro.estado == 200
        # Por IP: con el tope en 3 (todas desde 127.0.0.1), la siguiente es 429.
        monkeypatch.setattr(avisos, "MAX_POR_IP", 3)
        cuarta = await otro.linea().abrir()
        await cuarta.esperar_fin()
        assert cuarta.estado == 429
    finally:
        for linea in abiertas:
            await linea.cerrar()
    assert avisos.registro.total == 0
