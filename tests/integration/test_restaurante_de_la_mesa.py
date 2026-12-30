"""T-4.145: `GET /p/sesion` dice de qué restaurante es la mesa, con lo mismo que `entrar`.

Sin esto, `/m/mesa` lo adivinaba de lo guardado en el teléfono y del historial de la pestaña, y
podía enseñar la carta de otro restaurante, con sus alérgenos. Los cambios del dueño (nombre, logo
y dirección) llegan a una mesa abierta por el aviso que ya daba `fn_avisar_cambio`: con la memoria
de 60 s y sin que nadie de la mesa escriba.
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import event, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import async_session
from app.db.models import Mesa, Restaurante
from app.services import avisos
from app.services import sesion as servicio
from tests import invitado_pruebas
from tests.avisos_pruebas import (
    LineaCruda,
    MesaConfirmada,
    cliente_confirmado,
    con_cookie,
    entrar,
    escucha_en_proceso,
)

LOGO = "https://fotos.carta.example/ceiba/logo.png"


@pytest.fixture(autouse=True)
def memoria_limpia() -> None:
    servicio.cache_estados.vida = servicio.VIDA_ESTADO_SEGUNDOS
    servicio.cache_estados.vaciar()


# ---------------------------------------------------------------------------
# Qué dice
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-01.4")
@pytest.mark.ac("AC-02.3")
async def test_dice_lo_mismo_que_la_entrada_y_es_igual_para_toda_la_mesa(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    await sesion.execute(
        update(Restaurante)
        .where(Restaurante.id == mesa.restaurante_id)
        .values(logo_url=LOGO, tema="verde")
    )
    await sesion.commit()
    entrada, ana = await invitado_pruebas.entrar(cliente, mesa.codigo_publico)
    _, beto = await invitado_pruebas.entrar(cliente, mesa.codigo_publico)
    assert ana is not None and beto is not None
    de_ana = (await invitado_pruebas.estado(cliente, ana)).json()
    de_beto = (await invitado_pruebas.estado(cliente, beto)).json()
    assert de_ana["restaurante"] == entrada.json()["sesion"]["restaurante"]
    assert de_ana["restaurante"]["id"] == str(mesa.restaurante_id)
    assert de_ana["restaurante"]["logo_url"] == LOGO
    assert de_ana["restaurante"]["tema"] == "verde"  # "vino" es el de omisión: no probaría nada
    assert de_beto["restaurante"] == de_ana["restaurante"]


@pytest.mark.ac("AC-02.3")
async def test_el_restaurante_sale_en_la_sentencia_que_ya_lo_cruzaba(
    cliente: AsyncClient, sesion: AsyncSession, conexion_pruebas: Any, mesa: Mesa
) -> None:
    """La lectura corre una vez por aviso y mesa: una sentencia más se paga en todas."""
    respuesta, _ = await invitado_pruebas.entrar(cliente, mesa.codigo_publico)
    sentencias: list[str] = []

    def _anotar(conn: Any, cursor: Any, statement: str, *resto: Any) -> None:
        sentencias.append(statement)

    event.listen(conexion_pruebas.sync_connection, "before_cursor_execute", _anotar)
    try:
        foto = await servicio.leer_estado(sesion, UUID(respuesta.json()["sesion"]["id"]))
    finally:
        event.remove(conexion_pruebas.sync_connection, "before_cursor_execute", _anotar)
    assert foto.contenido["restaurante"]["id"] == str(mesa.restaurante_id)
    cruzan = [q for q in sentencias if re.search(r"\b(FROM|JOIN) restaurante\b", q)]
    assert len(cruzan) == 1, cruzan
    # Sólo lo que se publica: la fila trae el correo y el teléfono del dueño.
    assert not re.search(r"\brestaurante\.(email|telefono|direccion|horarios)\b", cruzan[0])


# ---------------------------------------------------------------------------
# Un cambio del dueño con la mesa abierta (AC-04.4)
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_abierta(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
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
    async for escucha in escucha_en_proceso():
        yield escucha


async def _cambiar(restaurante: UUID, columna: str, valor: str) -> None:
    """Directo en la base: lo que ve este worker cuando el panel escribió en otro."""
    async with async_session() as sesion:
        await sesion.execute(
            text(f"UPDATE restaurante SET {columna} = :v WHERE id = :r"),
            {"v": valor, "r": restaurante},
        )
        await sesion.commit()


async def _leer(http: AsyncClient, token: str, etag: str | None = None) -> Any:
    condicion = {"If-None-Match": etag} if etag else {}
    return await http.get("/api/v1/p/sesion", headers={**con_cookie(token), **condicion})


@pytest.mark.ac("AC-02.3")
@pytest.mark.ac("AC-04.4")
async def test_nombre_logo_direccion_y_tema_nuevos_llegan_a_la_mesa_abierta_con_un_solo_aviso(
    mesa_abierta: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    assert servicio.cache_estados.vida == 60.0  # sin el aviso, la foto de antes duraría 60 s
    ana = await entrar(http, mesa_abierta.codigo)
    beto = await entrar(http, mesa_abierta.codigo)
    lineas = {ana: await LineaCruda(ana).abrir(), beto: await LineaCruda(beto).abrir()}
    slug = f"ceiba-{uuid4().hex[:8]}"
    try:
        for linea in lineas.values():
            assert (await linea.siguiente()).evento == "hola"
        for columna, valor in (
            ("nombre", "La Ceiba Nueva"),
            ("logo_url", LOGO),
            ("slug", slug),
            ("tema", "azul"),
        ):
            antes = {token: (await _leer(http, token)).headers["etag"] for token in lineas}
            await _cambiar(mesa_abierta.restaurante, columna, valor)
            for token, linea in lineas.items():
                cambio = await linea.siguiente(3)
                assert cambio.evento == "cambio", columna
                nueva = await _leer(http, token, antes[token])
                assert nueva.status_code == 200, columna
                assert nueva.json()["restaurante"][columna] == valor
                assert nueva.headers["etag"] == cambio.datos["etag"]
                # Se lee una vez: la siguiente, con esa versión, ya es un 304.
                assert (await _leer(http, token, nueva.headers["etag"])).status_code == 304
            for linea in lineas.values():
                await linea.nada_en(0.4)
        # Lo que la mesa no ve (el teléfono del dueño) despierta la foto y no molesta a nadie.
        await _cambiar(mesa_abierta.restaurante, "telefono", "5512345678")
        for linea in lineas.values():
            await linea.nada_en(0.4)
    finally:
        for linea in lineas.values():
            await linea.cerrar()
