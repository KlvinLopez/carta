"""T-4.2: G1, comandas sin atender (01 §4, 05 §5): la consulta, el correo y que un mismo aviso
no se repita cada 5 minutos, con la elección de un solo revisor entre workers.

La consulta y el correo corren contra la base de pruebas y un servidor de Resend simulado
(`httpx.MockTransport`); la elección de líder, con conexiones `asyncpg` reales al candado de la base.
"""

from __future__ import annotations

import asyncio
import contextlib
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
    # Con los alias reales de quienes pidieron: ninguno sale en el correo.
    alias = (
        await sesion.scalars(
            text("SELECT alias FROM miembro_sesion WHERE sesion_id = :s").bindparams(
                s=tres.sesion_id
            )
        )
    ).all()
    assert len(alias) == 2 and all(a for a in alias)
    assert not any(a in cuerpo or a in asunto for a in alias)
    assert "@" not in cuerpo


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
    assert len(v._avisadas) == 1  # se poda por antigüedad, no por lo que trae la consulta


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
    await _esperar_candado_libre()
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
        await v.soltar()  # `terminate()`: el servidor libera el candado al ver caer la conexión
        for _ in range(100):
            if await prueba.fetchval("SELECT pg_try_advisory_lock($1)", CANDADO_G1):
                break
            await asyncio.sleep(0.02)
        else:
            raise AssertionError("el candado no se liberó al cerrar la conexión del líder")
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


# ---------------------------------------------------------------------------------------------
# Ronda 1 de revisión (T-4.2)


async def _esperar_candado_libre() -> None:
    """El servidor libera el candado cuando ve caer la conexión del líder (`terminate()`, sin
    esperar): se mira desde otra conexión hasta que se pueda tomar (y se suelta al instante)."""
    otra = await asyncpg.connect(URL_PRUEBAS.replace("postgresql+asyncpg://", "postgresql://"))
    try:
        for _ in range(150):
            if await otra.fetchval("SELECT pg_try_advisory_lock($1)", CANDADO_G1):
                await otra.execute("SELECT pg_advisory_unlock($1)", CANDADO_G1)
                return
            await asyncio.sleep(0.02)
    finally:
        await otra.close()
    raise AssertionError("el candado de G1 no se liberó")


async def _terminar_backend(v: Vigilante) -> None:
    """`pg_terminate_backend` de la conexión del líder: lo que hace un parpadeo de la red o de la base."""
    assert v._conexion is not None
    pid = v._conexion.get_server_pid()
    otra = await asyncpg.connect(URL_PRUEBAS.replace("postgresql+asyncpg://", "postgresql://"))
    try:
        await otra.execute("SELECT pg_terminate_backend($1)", pid)
    finally:
        await otra.close()
    for _ in range(50):  # el cierre llega al cliente de forma asíncrona
        if v._conexion.is_closed():
            return
        await asyncio.sleep(0.02)


async def test_el_mismo_worker_que_recupera_el_candado_tras_un_parpadeo_no_repite(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 12)
    correo = CorreoEnMemoria()
    a = _vigilante(fabrica_sesion, correo)
    vigilantes.append(a)
    assert len(await a.revisar()) == 1
    await _terminar_backend(a)
    assert await a.revisar() == []  # se reconecta, recupera el candado y recuerda lo avisado
    assert a.es_lider
    assert len(correo.enviados) == 1


async def test_si_otro_worker_toma_el_candado_en_el_parpadeo_repite_una_sola_vez(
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
    await _terminar_backend(a)
    assert len(await b.revisar()) == 1  # B toma el candado y, sin memoria, avisa una vez
    assert await a.revisar() == [] and not a.es_lider
    assert await b.revisar() == []
    assert (len(correo_a.enviados), len(correo_b.enviados)) == (1, 1)


async def test_una_comanda_de_una_mesa_ya_cerrada_no_es_alerta(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 30)
    assert len(await comandas_sin_atender(sesion, 10)) == 1
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": tres.sesion_id},
    )
    await sesion.commit()
    assert await comandas_sin_atender(sesion, 10) == []


async def test_una_comanda_mas_vieja_que_la_ventana_ya_no_es_alerta(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, alertas.VENTANA_MAXIMA_HORAS * 60 - 5)
    assert len(await comandas_sin_atender(sesion, 10)) == 1
    await _comanda_vieja(sesion, tres.sesion_id, alertas.VENTANA_MAXIMA_HORAS * 60 + 5)
    assert await comandas_sin_atender(sesion, 10) == []


async def test_las_comandas_viejas_de_un_restaurante_no_ciegan_a_los_demas(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> None:
    a = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, a.sesion_id, 60)
    otro = await fabrica_restaurante()
    mesa_b = await fabrica_mesa(otro)
    platillo_b = await fabrica_platillo(otro, await fabrica_categoria(otro))
    b = await mesa_con_ronda(sesion, mesa_b, platillo_b.id, servir=False)
    await _comanda_vieja(sesion, b.sesion_id, 11)
    # 250 comandas más del restaurante A, todas más viejas que la de B.
    await sesion.execute(
        text(
            "INSERT INTO comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, estado,"
            " total_estimado, num_comensales, creada_en) "
            "SELECT gen_random_uuid(), restaurante_id, mesa_id, sesion_id, 100 + g, 'abierta', 0, 1,"
            " now() - interval '90 minutes' FROM comanda, generate_series(1, 250) g "
            "WHERE sesion_id = :s AND secuencia = 1"
        ),
        {"s": a.sesion_id},
    )
    await sesion.commit()
    alertas_vistas = await comandas_sin_atender(sesion, 10)
    del_a = [x for x in alertas_vistas if x.restaurante != otro.nombre]
    del_b = [x for x in alertas_vistas if x.restaurante == otro.nombre]
    assert len(del_a) == alertas.MAX_POR_RESTAURANTE
    assert len(del_b) == 1


async def test_el_correo_tiene_un_plazo_total_aunque_el_servidor_gotee() -> None:
    """Sin cliente inyectado (la rama que arma el cliente real): un servidor que contesta a
    goteo no alarga el envío más allá de su plazo, y el error no lleva la llave."""

    async def gotear(_leer: asyncio.StreamReader, escribir: asyncio.StreamWriter) -> None:
        with contextlib.suppress(Exception):
            escribir.write(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n")
            for _ in range(100):
                await asyncio.sleep(0.1)
                escribir.write(b"x")
                await escribir.drain()

    servidor = await asyncio.start_server(gotear, "127.0.0.1", 0)
    puerto = servidor.sockets[0].getsockname()[1]
    enviador = EnviadorResend(
        LLAVE,
        "a@carta.example",
        "b@carta.example",
        url=f"http://127.0.0.1:{puerto}/emails",
        plazo=0.5,
    )
    inicio = asyncio.get_running_loop().time()
    try:
        with pytest.raises(ErrorCorreo) as error:
            await enviador.enviar("a", "b")
    finally:
        servidor.close()
    assert asyncio.get_running_loop().time() - inicio < 2.0
    assert LLAVE not in str(error.value)


async def test_un_correo_que_falla_llega_a_sentry_con_traza_y_sin_la_llave(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
) -> None:
    """Una llave de Resend revocada (401) no deja la alerta muda: el fallo es un evento."""
    import sentry_sdk

    from tests.unit.test_observabilidad import TransporteEnMemoria

    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _comanda_vieja(sesion, tres.sesion_id, 12)
    enviador, _ = _resend(
        lambda _p: httpx.Response(401, text=f"llave {LLAVE} cuerpo-de-la-respuesta")
    )
    v = _vigilante(fabrica_sesion, enviador)
    vigilantes.append(v)
    from app.core import observabilidad

    observabilidad.limitador = observabilidad.LimitadorDeEventos()
    assert observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=TransporteEnMemoria
    )
    try:
        assert await v.revisar() == []
        sentry_sdk.flush()
        transporte = sentry_sdk.get_client().transport
        [evento] = transporte.eventos  # type: ignore[union-attr]
        assert "Resend respondió 401" in evento["exception"]["values"][0]["value"]
        assert LLAVE not in repr(evento)
        assert "cuerpo-de-la-respuesta" not in repr(evento)
    finally:
        sentry_sdk.init()


async def test_una_comanda_avisada_que_sale_del_tope_y_vuelve_no_se_reenvia(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    vigilantes: list[Vigilante],
) -> None:
    """21 comandas de un restaurante: la consulta trae las 20 más nuevas. Al llegar 2 más, las 2 más
    viejas salen del tope; al atenderse esas 2, vuelven a entrar. Una memoria que olvida lo que no
    trajo la consulta las avisaría otra vez."""
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)

    async def clonar(desde: int, hasta: int, minutos: int) -> None:
        await sesion.execute(
            text(
                "INSERT INTO comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, estado,"
                " total_estimado, num_comensales, creada_en) "
                "SELECT gen_random_uuid(), restaurante_id, mesa_id, sesion_id, g, 'abierta', 0, 1,"
                " now() - make_interval(mins => CAST(:m AS int) + (g - CAST(:d AS int))) "
                "FROM comanda, generate_series(CAST(:d AS int), CAST(:h AS int)) g WHERE sesion_id = :s AND secuencia = 1"
            ),
            {"s": tres.sesion_id, "d": desde, "h": hasta, "m": minutos},
        )
        await sesion.commit()

    await _comanda_vieja(sesion, tres.sesion_id, 60)  # la secuencia 1: la más vieja de todas
    await clonar(100, 119, 20)  # 19 más, de 20 a 38 min: 20 en total
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    assert len(await v.revisar()) == 20
    await clonar(200, 201, 11)  # 2 más nuevas: la más vieja y la siguiente salen del tope
    assert len(await v.revisar()) == 2
    await sesion.execute(
        text(
            "UPDATE comanda SET estado = 'atendida', atendida_en = now() "
            "WHERE sesion_id = :s AND secuencia IN (200, 201)"
        ),
        {"s": tres.sesion_id},
    )
    await sesion.commit()
    assert await v.revisar() == []  # las 2 viejas vuelven a entrar al tope: ya estaban avisadas
    assert sum(len(c[1].splitlines()) for c in correo.enviados) > 0
    assert len(correo.enviados) == 2


async def test_la_memoria_de_g1_olvida_lo_que_pasa_de_la_ventana(
    fabrica_sesion: async_sessionmaker[AsyncSession], vigilantes: list[Vigilante]
) -> None:
    from uuid import uuid4

    reloj = {"t": 1000.0}
    v = Vigilante(fabrica_sesion, URL_PRUEBAS, CorreoEnMemoria(), 10, reloj=lambda: reloj["t"])
    vigilantes.append(v)
    vieja, reciente = uuid4(), uuid4()
    v._avisadas = {vieja: 1000.0}
    reloj["t"] += alertas.VENTANA_MAXIMA_HORAS * 3600 - 10
    v._avisadas[reciente] = reloj["t"]
    reloj["t"] += 20  # la vieja ya pasó de la ventana; la reciente no
    await v.revisar()
    assert set(v._avisadas) == {reciente}
