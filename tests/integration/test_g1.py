"""T-4.2: G1, comandas sin atender (01 §4, 05 §5): la consulta, el correo y que un mismo aviso
no se repita cada 5 minutos, con la elección de un solo revisor entre workers.

La consulta y el correo corren contra la base de pruebas y un servidor de Resend simulado
(`httpx.MockTransport`); la elección de líder, con conexiones `asyncpg` reales al candado de la base.
"""

from __future__ import annotations

import json
import logging
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.db.models import Mesa, Platillo
from app.services import alertas
from app.services import sesion as servicio_sesion
from app.services.alertas import (
    CANDADO_G1,
    EnviadorResend,
    ErrorCorreo,
    Vigilante,
    comandas_sin_atender,
    redactar,
)
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import URL_PRUEBAS

LLAVE = "re_" + "prueba" + "0123456789abcdef0123456789abcdef"


class CorreoEnMemoria:
    def __init__(self, falla: bool = False) -> None:
        self.enviados: list[tuple[str, str]] = []
        self.falla = falla

    async def enviar(self, asunto: str, texto: str) -> None:
        if self.falla:
            raise ErrorCorreo("Resend respondió 500")
        self.enviados.append((asunto, texto))


async def _comanda_vieja(sesion: AsyncSession, sesion_id: UUID, minutos: int) -> None:
    await sesion.execute(
        text(
            "UPDATE comanda SET creada_en = now() - make_interval(mins => :m) "
            "WHERE sesion_id = :s AND estado = 'abierta'"
        ),
        {"m": minutos, "s": sesion_id},
    )
    await sesion.commit()


def _vigilante(fabrica: async_sessionmaker[AsyncSession], enviador: Any, **kw: Any) -> Vigilante:
    return Vigilante(fabrica, URL_PRUEBAS, enviador, 10, **kw)


@pytest.fixture
async def vigilantes() -> Any:
    abiertos: list[Vigilante] = []
    yield abiertos
    for v in abiertos:
        await v.soltar()


async def test_la_consulta_trae_las_abiertas_con_mas_de_10_minutos_y_nada_del_comensal(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    assert await comandas_sin_atender(sesion, 10) == []  # recién creada
    await _comanda_vieja(sesion, tres.sesion_id, 9)
    assert await comandas_sin_atender(sesion, 10) == []  # 9 min: todavía no
    await _comanda_vieja(sesion, tres.sesion_id, 11)
    [alerta] = await comandas_sin_atender(sesion, 10)
    assert alerta.mesa == mesa.numero and alerta.ronda == 1 and alerta.minutos == 11
    asunto, cuerpo = redactar([alerta], 10)
    assert "1 comanda sin atender" in asunto
    assert str(mesa.numero) in cuerpo
    assert "alias" not in cuerpo.lower() and "@" not in cuerpo


async def test_una_comanda_atendida_o_de_un_restaurante_inactivo_no_es_alerta(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 30)
    assert len(await comandas_sin_atender(sesion, 10)) == 1
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": mesa.restaurante_id}
    )
    await sesion.commit()
    assert await comandas_sin_atender(sesion, 10) == []
    await sesion.execute(
        text("UPDATE restaurante SET activo = true WHERE id = :r"), {"r": mesa.restaurante_id}
    )
    await sesion.execute(
        text("UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s"),
        {"s": tres.sesion_id},
    )
    await sesion.commit()
    assert await comandas_sin_atender(sesion, 10) == []


async def test_un_mismo_aviso_no_se_repite_en_cada_ciclo(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 12)
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    assert len(await v.revisar()) == 1
    assert await v.revisar() == []  # 5 min después, la misma comanda: no se repite
    assert await v.revisar() == []
    assert len(correo.enviados) == 1
    assert "mesa" in correo.enviados[0][1]
    # Una atendida sale de la memoria; una nueva sin atender sí avisa.
    await sesion.execute(
        text("UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s"),
        {"s": tres.sesion_id},
    )
    await sesion.commit()
    assert await v.revisar() == []
    assert v._avisadas == set()


async def test_un_correo_que_falla_se_reintenta_en_el_ciclo_siguiente(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 12)
    correo = CorreoEnMemoria(falla=True)
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    assert await v.revisar() == []
    assert correo.enviados == []
    correo.falla = False
    assert len(await v.revisar()) == 1
    assert len(correo.enviados) == 1


async def test_sin_correo_configurado_sólo_escribe_en_el_log_una_vez(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 12)
    v = _vigilante(fabrica_sesion, None)
    vigilantes.append(v)
    with caplog.at_level(logging.ERROR, logger="carta.alertas"):
        await v.revisar()
        await v.revisar()
    lineas = [r for r in caplog.records if "comanda sin atender" in r.getMessage()]
    assert len(lineas) == 1


async def test_con_dos_workers_sólo_uno_revisa_y_otro_toma_el_relevo(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 12)
    correo_a, correo_b = CorreoEnMemoria(), CorreoEnMemoria()
    a, b = _vigilante(fabrica_sesion, correo_a), _vigilante(fabrica_sesion, correo_b)
    vigilantes.extend([a, b])
    assert len(await a.revisar()) == 1
    assert await b.revisar() == [] and not b.es_lider  # el candado es de A
    assert await a.revisar() == [] and await b.revisar() == []
    assert (len(correo_a.enviados), len(correo_b.enviados)) == (1, 0)
    # A deja de existir (apagado o caída): B toma el candado y, sin memoria, repite una vez.
    await a.soltar()
    assert len(await b.revisar()) == 1 and b.es_lider
    assert await b.revisar() == []
    assert len(correo_b.enviados) == 1


async def test_el_candado_vive_en_una_conexion_propia_y_se_libera_al_cerrarla(
    fabrica_sesion: async_sessionmaker[AsyncSession], vigilantes: list[Vigilante]
) -> None:
    v = _vigilante(fabrica_sesion, None)
    vigilantes.append(v)
    await v.revisar()
    prueba = await asyncpg.connect(URL_PRUEBAS.replace("postgresql+asyncpg://", "postgresql://"))
    try:
        assert await prueba.fetchval("SELECT pg_try_advisory_lock($1)", CANDADO_G1) is False
        await v.soltar()
        assert await prueba.fetchval("SELECT pg_try_advisory_lock($1)", CANDADO_G1) is True
    finally:
        await prueba.close()


async def test_el_trabajo_periodico_revisa_g1_y_su_fallo_no_detiene_a_los_demas(
    fabrica_sesion: async_sessionmaker[AsyncSession], caplog: pytest.LogCaptureFixture
) -> None:
    class Roto:
        llamadas = 0

        async def revisar(self) -> list[Any]:
            self.llamadas += 1
            raise RuntimeError("falló")

        async def soltar(self) -> None:
            return None

    roto = Roto()
    trabajo = servicio_sesion.TrabajoPeriodico(fabrica_sesion, vigilante=roto)  # type: ignore[arg-type]
    with caplog.at_level(logging.ERROR, logger="carta.sesion"):
        assert await trabajo.ciclo() == 0
    assert roto.llamadas == 1
    assert any("G1" in r.getMessage() for r in caplog.records)
    await trabajo.detener()


# --- Resend ---------------------------------------------------------------------------------


def _resend(responder: Any) -> tuple[EnviadorResend, list[httpx.Request]]:
    vistas: list[httpx.Request] = []

    def manejar(peticion: httpx.Request) -> httpx.Response:
        vistas.append(peticion)
        return responder(peticion)

    cliente = httpx.AsyncClient(transport=httpx.MockTransport(manejar))
    return EnviadorResend(
        LLAVE, "alertas@carta.example", "operacion@carta.example", cliente=cliente
    ), vistas


async def test_resend_manda_un_post_con_la_llave_como_bearer_y_sin_datos_de_mas() -> None:
    enviador, vistas = _resend(lambda _p: httpx.Response(200, json={"id": "x"}))
    await enviador.enviar("Asunto", "Texto")
    [peticion] = vistas
    assert (peticion.method, str(peticion.url)) == ("POST", "https://api.resend.com/emails")
    assert peticion.headers["Authorization"] == f"Bearer {LLAVE}"
    assert json.loads(peticion.content) == {
        "from": "alertas@carta.example",
        "to": ["operacion@carta.example"],
        "subject": "Asunto",
        "text": "Texto",
    }


@pytest.mark.parametrize("estado", [400, 401, 429, 500])
async def test_un_error_de_resend_no_filtra_la_llave_ni_el_cuerpo(estado: int) -> None:
    enviador, _ = _resend(lambda _p: httpx.Response(estado, text=f"mal {LLAVE}"))
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar("a", "b")
    assert LLAVE not in str(error.value) and "mal" not in str(error.value)
    assert str(estado) in str(error.value)


async def test_un_fallo_de_red_es_un_error_de_correo_sin_la_llave() -> None:
    def caer(_p: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"sin red {LLAVE}")

    enviador, _ = _resend(caer)
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar("a", "b")
    assert LLAVE not in str(error.value)


def test_el_enviador_sólo_existe_con_las_tres_variables() -> None:
    completo = {
        "RESEND_API_KEY": LLAVE,
        "ALERTAS_CORREO_DE": "alertas@carta.example",
        "ALERTAS_CORREO_PARA": "operacion@carta.example",
    }
    assert isinstance(alertas.enviador_de(Settings(**completo)), EnviadorResend)
    for falta in completo:
        sin = {k: v for k, v in completo.items() if k != falta}
        assert alertas.enviador_de(Settings(**sin)) is None
    assert alertas.enviador_de(Settings()) is None


def test_la_llave_de_resend_no_sale_en_el_repr_de_settings() -> None:
    assert LLAVE not in repr(Settings(RESEND_API_KEY=LLAVE))


def test_el_correo_dice_cuantas_y_corta_la_lista() -> None:
    muchas = [alertas.ComandaSinAtender(UUID(int=i), "La Ceiba", i, 1, 15) for i in range(1, 31)]
    asunto, cuerpo = redactar(muchas, 10)
    assert "30 comandas" in asunto
    assert cuerpo.count("- La Ceiba") == alertas.MAX_EN_EL_CORREO
    assert "y 10 más" in cuerpo
