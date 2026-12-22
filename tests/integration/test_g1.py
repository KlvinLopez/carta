"""T-4.2 y T-4.29: G1, comandas sin atender (01 §4, 05 §5): la consulta, el correo de cada
restaurante con sólo sus comandas, el resumen a Carta, el tope por día y que un mismo aviso no se
repita cada 5 minutos, con la elección de un solo revisor entre workers.

La consulta y el correo corren contra la base de pruebas y un servidor de Resend simulado
(`httpx.MockTransport`); la elección de líder, con conexiones `asyncpg` reales al candado de la base.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.db.models import Mesa, Platillo, Restaurante
from app.services import alertas
from app.services import sesion as servicio_sesion
from app.services.alertas import (
    CANDADO_G1,
    EnviadorResend,
    ErrorCorreo,
    Vigilante,
    comandas_sin_atender,
    redactar,
    una_direccion,
)
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import URL_PRUEBAS

LLAVE = "re_" + "prueba" + "0123456789abcdef0123456789abcdef"


CORREO = "hola@la-ceiba.example"
CORREO_DE_CARTA = "operacion@carta.example"
# El dominio que no puede salir en ningún registro. De mitades: Sentry adjunta las líneas de código
# de cada marco, y escrito entero en la prueba saldría de ahí y no del correo.
SECRETO = "secreto" + ".example"


class CorreoEnMemoria:
    """`enviados` son `(para, asunto, texto)`. `fallas` dice qué dirección falla y con qué, y
    `antes` corre al empezar cada envío (para cambiar la base a media revisión)."""

    def __init__(self, falla: bool = False) -> None:
        self.enviados: list[tuple[str, str, str]] = []
        self.falla = falla
        self.fallas: dict[str, Exception] = {}
        self.antes: Callable[[str], Awaitable[None]] | None = None

    async def enviar(self, para: str, asunto: str, texto: str) -> None:
        if self.antes is not None:
            await self.antes(para)
        if self.falla:
            raise ErrorCorreo("Resend respondió 500")
        if para in self.fallas:
            raise self.fallas[para]
        self.enviados.append((para, asunto, texto))

    def de(self, para: str) -> list[str]:
        return [texto for quien, _, texto in self.enviados if quien == para]


@pytest.fixture
async def restaurante(fabrica_restaurante: Any) -> Restaurante:
    """El de `mesa` y `platillo`, con el «Correo» de Ajustes puesto."""
    creado: Restaurante = await fabrica_restaurante(email=CORREO)
    return creado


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
    asunto, cuerpo = redactar(alerta.restaurante, [alerta], 10)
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
    assert correo.enviados[0][0] == CORREO and "Mesa" in correo.enviados[0][2]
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
    return EnviadorResend(LLAVE, "alertas@carta.example", cliente=cliente), vistas


async def test_resend_manda_un_post_con_la_llave_como_bearer_y_sin_datos_de_mas() -> None:
    enviador, vistas = _resend(lambda _p: httpx.Response(200, json={"id": "x"}))
    await enviador.enviar(CORREO, "Asunto", "Texto")
    [peticion] = vistas
    assert (peticion.method, str(peticion.url)) == ("POST", "https://api.resend.com/emails")
    assert peticion.headers["Authorization"] == f"Bearer {LLAVE}"
    assert json.loads(peticion.content) == {
        "from": "alertas@carta.example",
        "to": [CORREO],
        "subject": "Asunto",
        "text": "Texto",
    }


@pytest.mark.parametrize("estado", [400, 401, 429, 500])
async def test_un_error_de_resend_no_filtra_la_llave_ni_el_cuerpo(estado: int) -> None:
    enviador, _ = _resend(lambda _p: httpx.Response(estado, text=f"mal {LLAVE}"))
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar(CORREO, "a", "b")
    assert LLAVE not in str(error.value) and "mal" not in str(error.value)
    assert str(estado) in str(error.value)


async def test_un_fallo_de_red_es_un_error_de_correo_sin_la_llave() -> None:
    def caer(_p: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"sin red {LLAVE}")

    enviador, _ = _resend(caer)
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar(CORREO, "a", "b")
    assert LLAVE not in str(error.value)


def test_el_enviador_sólo_existe_con_la_llave_y_el_remitente() -> None:
    """`ALERTAS_CORREO_PARA` no hace falta: sin ella los restaurantes reciben lo suyo y no hay
    resumen a Carta (T-4.29)."""
    completo = {
        "RESEND_API_KEY": LLAVE,
        "ALERTAS_CORREO_DE": "alertas@carta.example",
    }
    assert isinstance(alertas.enviador_de(Settings(**completo)), EnviadorResend)
    for falta in completo:
        sin = {k: v for k, v in completo.items() if k != falta}
        assert alertas.enviador_de(Settings(**sin)) is None
    assert alertas.enviador_de(Settings()) is None


def test_la_llave_de_resend_no_sale_en_el_repr_de_settings() -> None:
    assert LLAVE not in repr(Settings(RESEND_API_KEY=LLAVE))


def test_el_correo_dice_cuantas_y_corta_la_lista() -> None:
    muchas = [
        alertas.ComandaSinAtender(UUID(int=i), UUID(int=0), "La Ceiba", i, 1, 15)
        for i in range(1, 31)
    ]
    asunto, cuerpo = redactar("La Ceiba", muchas, 10)
    assert "30 comandas" in asunto
    assert cuerpo.count("\n- Mesa ") == alertas.MAX_EN_EL_CORREO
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
        url=f"http://127.0.0.1:{puerto}/emails",
        plazo=0.5,
    )
    inicio = asyncio.get_running_loop().time()
    try:
        with pytest.raises(ErrorCorreo) as error:
            await enviador.enviar(CORREO, "a", "b")
    finally:
        servidor.close()
    assert asyncio.get_running_loop().time() - inicio < 2.0
    assert LLAVE not in str(error.value) and error.value.pudo_salir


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


# ---------------------------------------------------------------------------------------------
# T-4.29: a cada restaurante lo suyo, y a Carta un resumen
# ---------------------------------------------------------------------------------------------

MEXICO_MEDIODIA = datetime(2026, 12, 22, 18, 0, tzinfo=UTC)  # 12:00 en la Ciudad de México


@pytest.fixture
def con_alerta(
    sesion: AsyncSession,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> Any:
    """Un restaurante con una mesa abierta y su comanda de hace `minutos` (menos de 10: no es
    alerta). El número de mesa es único por restaurante para reconocerlo en un correo."""
    numeros = iter(range(301, 400))

    async def _crear(minutos: int = 12, **valores: Any) -> Restaurante:
        nuevo: Restaurante = await fabrica_restaurante(**valores)
        mesa = await fabrica_mesa(nuevo, numero=next(numeros))
        platillo = await fabrica_platillo(nuevo, await fabrica_categoria(nuevo))
        ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
        await _comanda_vieja(sesion, ronda.sesion_id, minutos)
        return nuevo

    return _crear


async def _otra_comanda(sesion: AsyncSession, restaurante_id: UUID, cuantas: int = 1) -> None:
    """`cuantas` comandas más en la sesión viva del restaurante, cada una 1 s más nueva que la
    anterior: la prueba entera es una transacción, `now()` no avanza, y con la misma hora el corte de
    las `MAX_POR_RESTAURANTE` más nuevas sería al azar."""
    await sesion.execute(
        text(
            "INSERT INTO comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, estado,"
            " total_estimado, num_comensales, creada_en) "
            "SELECT gen_random_uuid(), c.restaurante_id, c.mesa_id, c.sesion_id,"
            " (SELECT max(secuencia) FROM comanda x WHERE x.sesion_id = c.sesion_id) + g,"
            " 'abierta', 0, 1,"
            " (SELECT max(creada_en) FROM comanda x WHERE x.sesion_id = c.sesion_id)"
            " + g * interval '1 second' "
            "FROM comanda c, generate_series(1, :n) g "
            "WHERE c.restaurante_id = :r AND c.secuencia = 1"
        ),
        {"r": restaurante_id, "n": cuantas},
    )
    await sesion.commit()


async def _cambiar(sesion: AsyncSession, restaurante_id: UUID, columna: str, valor: Any) -> None:
    assert columna in {"email", "activo", "zona_horaria"}
    await sesion.execute(
        text(f"UPDATE restaurante SET {columna} = :v WHERE id = :r"),
        {"v": valor, "r": restaurante_id},
    )
    await sesion.commit()


async def _mesa_de(sesion: AsyncSession, restaurante: Restaurante) -> str:
    numero = await sesion.scalar(
        text("SELECT numero FROM mesa WHERE restaurante_id = :r"), {"r": restaurante.id}
    )
    return f"Mesa {numero},"


# --- Aislamiento: un correo, un restaurante ----------------------------------------------------


async def test_cada_correo_lleva_sólo_las_comandas_de_su_restaurante(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(nombre="La Ceiba", email="ceiba@a.example")
    b = await con_alerta(nombre="El Paso", email="paso@b.example")
    await _otra_comanda(sesion, b.id)
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    assert len(await v.revisar()) == 3
    assert sorted(para for para, _, _ in correo.enviados) == ["ceiba@a.example", "paso@b.example"]
    [de_a], [de_b] = correo.de("ceiba@a.example"), correo.de("paso@b.example")
    mesa_a, mesa_b = await _mesa_de(sesion, a), await _mesa_de(sesion, b)
    assert "La Ceiba: 1 comanda" in de_a and de_a.count(mesa_a) == 1
    assert "El Paso" not in de_a and mesa_b not in de_a
    assert "El Paso: 2 comandas" in de_b and de_b.count(mesa_b) == 2
    assert "La Ceiba" not in de_b and mesa_a not in de_b
    # Por qué llega y cómo dejar de recibirlo.
    assert "Por qué te llega" in de_a and "quítalo de ahí" in de_a


async def test_dos_restaurantes_con_la_misma_direccion_reciben_un_correo_cada_uno(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(nombre="La Ceiba", email="grupo@x.example")
    b = await con_alerta(nombre="El Paso", email="grupo@x.example")
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    await v.revisar()
    textos = correo.de("grupo@x.example")
    assert len(textos) == 2
    for texto in textos:
        assert ("La Ceiba" in texto) != ("El Paso" in texto)
        assert (await _mesa_de(sesion, a) in texto) != (await _mesa_de(sesion, b) in texto)


async def test_la_direccion_es_la_del_momento_de_enviar(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Mientras sale el correo de A, B cambia de dirección, C la quita y D se da de baja."""
    await con_alerta(minutos=60, email="a@x.example")  # la más vieja: sale primero
    b = await con_alerta(nombre="El Paso", email="viejo@b.example")
    c = await con_alerta(email="c@x.example")
    d = await con_alerta(email="d@x.example")
    correo = CorreoEnMemoria()

    async def a_media_revision(para: str) -> None:
        if para == "a@x.example":
            await _cambiar(sesion, b.id, "email", "nuevo@b.example")
            await _cambiar(sesion, c.id, "email", None)
            await _cambiar(sesion, d.id, "activo", False)

    correo.antes = a_media_revision
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    await v.revisar()
    assert [para for para, _, _ in correo.enviados] == ["a@x.example", "nuevo@b.example"]
    assert "El Paso" in correo.de("nuevo@b.example")[0]


@pytest.mark.parametrize("valor", [None, "", "   ", "sin-arroba", "a@x.example, b@y.example"])
async def test_sin_una_direccion_no_sale_nada_y_queda_en_el_log_una_vez(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    valor: str | None,
) -> None:
    a = await con_alerta(email=valor)
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    with caplog.at_level(logging.INFO, logger="carta.alertas"):
        await v.revisar()
        await v.revisar()
    assert correo.enviados == []
    lineas = [r for r in caplog.records if "comanda sin atender" in r.getMessage()]
    assert [(r.restaurante_id, r.codigo) for r in lineas] == [  # type: ignore[attr-defined]
        (str(a.id), "COMANDA_SIN_ATENDER")
    ]
    # No salió ningún correo, así que no está avisada: al poner el correo, sale.
    await _cambiar(sesion, a.id, "email", CORREO)
    await v.revisar()
    assert len(correo.de(CORREO)) == 1


async def test_un_restaurante_inactivo_no_recibe_nada(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(email=CORREO)
    await _cambiar(sesion, a.id, "activo", False)
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    assert await v.revisar() == [] and correo.enviados == []


async def test_las_comandas_de_diez_restaurantes_no_callan_al_undecimo(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Diez con `MAX_POR_RESTAURANTE` comandas viejas suman 200, el tope **global** que tenía la
    consulta de T-4.2: con él, el undécimo (el más nuevo) no recibía nada."""
    for _ in range(10):
        lleno = await con_alerta(minutos=60, email=CORREO)
        await _otra_comanda(sesion, lleno.id, alertas.MAX_POR_RESTAURANTE - 1)
    await sesion.execute(text("UPDATE comanda SET creada_en = now() - interval '1 hour'"))
    await sesion.commit()
    await con_alerta(minutos=11, email="undecimo@x.example")
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    assert len(await v.revisar()) == 10 * alertas.MAX_POR_RESTAURANTE + 1
    assert len(correo.de("undecimo@x.example")) == 1


# --- Un fallo no arrastra a los demás ----------------------------------------------------------


def _colgado(_p: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("se colgó con a@x.example")


def _inesperado(_p: httpx.Request) -> httpx.Response:
    raise RuntimeError("a@x.example")


@pytest.mark.parametrize(
    ("falla", "pudo_salir"),
    [
        (lambda _p: httpx.Response(422, json={"message": "a@x.example"}), False),
        (lambda _p: httpx.Response(429, json={"name": "daily_quota_exceeded"}), False),
        (lambda _p: httpx.Response(500, text="a@x.example"), True),
        (lambda _p: httpx.Response(302, headers={"Location": "https://x.example"}), True),
        (lambda _p: httpx.Response(200, text="<html>a@x.example</html>"), True),
        (lambda _p: httpx.Response(200, json=["a@x.example"]), True),
        (lambda _p: httpx.Response(200, json={"id": ""}), True),
        (_colgado, True),
        (_inesperado, True),
    ],
    ids=["422", "429", "500", "302", "html", "lista", "sin-id", "plazo", "inesperado"],
)
async def test_un_restaurante_que_falla_no_detiene_al_otro_ni_queda_avisado(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    falla: Callable[[httpx.Request], httpx.Response],
    pudo_salir: bool,
) -> None:
    a = await con_alerta(minutos=60, email="a@x.example")  # la más vieja: se intenta primero
    b = await con_alerta(email="b@x.example")
    roto = True

    def responder(p: httpx.Request) -> httpx.Response:
        para = json.loads(p.content)["to"]
        return (
            falla(p) if roto and para == ["a@x.example"] else httpx.Response(200, json={"id": "1"})
        )

    enviador, vistas = _resend(responder)
    v = _vigilante(fabrica_sesion, enviador)
    vigilantes.append(v)

    def destinos() -> list[str]:
        vistos = [json.loads(p.content)["to"][0] for p in vistas]
        vistas.clear()
        return vistos

    assert [c.restaurante_id for c in await v.revisar()] == [b.id]
    assert destinos() == ["a@x.example", "b@x.example"]
    # El que quizá salió cuenta para el tope; el que seguro no salió, no.
    assert (v._correos[a.id][1] if a.id in v._correos else 0) == int(pudo_salir)
    assert v._correos[b.id][1] == 1
    roto = False
    assert [c.restaurante_id for c in await v.revisar()] == [a.id]
    assert destinos() == ["a@x.example"]  # B no se repite
    assert await v.revisar() == [] and destinos() == []


async def test_un_error_de_la_base_en_un_restaurante_no_detiene_al_otro(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a = await con_alerta(minutos=60, email="a@x.example")
    await con_alerta(email="b@x.example")
    leer = alertas.leer_destino

    async def leer_o_fallar(s: AsyncSession, rid: UUID) -> Any:
        if rid == a.id:
            raise RuntimeError("la base no contestó")
        return await leer(s, rid)

    monkeypatch.setattr(alertas, "leer_destino", leer_o_fallar)
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    await v.revisar()
    assert [para for para, _, _ in correo.enviados] == ["b@x.example"]


async def test_con_resend_colgado_la_ronda_se_corta_y_la_siguiente_empieza_por_los_que_faltan(
    fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Nueve restaurantes y cada envío gasta sus 10 s: la ronda intenta seis y se corta a los 60 s.
    La siguiente empieza por los tres que no se intentaron."""
    direcciones = [f"r{i}@x.example" for i in range(9)]
    for i, para in enumerate(direcciones):
        await con_alerta(minutos=60 - i, email=para)
    reloj = {"t": 1000.0}
    intentos: list[str] = []
    correo = CorreoEnMemoria()

    async def gastar_el_plazo(para: str) -> None:
        intentos.append(para)
        reloj["t"] += alertas.PLAZO_CORREO_S

    correo.antes, correo.falla = gastar_el_plazo, True
    v = _vigilante(fabrica_sesion, correo, reloj=lambda: reloj["t"])
    vigilantes.append(v)
    await v.revisar()
    assert intentos == direcciones[:6]
    intentos.clear()
    await v.revisar()
    assert intentos == [*direcciones[6:], *direcciones[:3]]


# --- El tope por restaurante y día de su zona ---------------------------------------------------


def _con_reloj(fabrica: Any, correo: Any, ahora: dict[str, datetime], **kw: Any) -> Vigilante:
    return _vigilante(fabrica, correo, ahora=lambda: ahora["t"], **kw)


async def test_el_tope_del_día_corta_a_ese_restaurante_y_a_nadie_más(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a = await con_alerta(email="a@x.example")
    b = await con_alerta(email="b@x.example")
    correo, ahora = CorreoEnMemoria(), {"t": MEXICO_MEDIODIA}
    v = _con_reloj(fabrica_sesion, correo, ahora)
    vigilantes.append(v)
    for _ in range(24):
        await v.revisar()
        await _otra_comanda(sesion, a.id)
    assert len(correo.de("a@x.example")) == 24 == alertas.MAX_CORREOS_POR_DIA
    await _otra_comanda(sesion, b.id)
    with caplog.at_level(logging.INFO, logger="carta.alertas"):
        await v.revisar()
        await v.revisar()
    assert len(correo.de("a@x.example")) == 24
    assert len(correo.de("b@x.example")) == 2  # el tope de A no le quita nada a B
    topes = [r for r in caplog.records if getattr(r, "codigo", None) == "TOPE_DE_CORREOS"]
    assert [r.restaurante_id for r in topes] == [str(a.id)]  # type: ignore[attr-defined]
    # Otro día suyo: vuelve a recibir, también lo que ayer sólo quedó en el log.
    ahora["t"] = datetime(2026, 12, 23, 6, 1, tzinfo=UTC)  # 00:01 en la Ciudad de México
    await v.revisar()
    assert len(correo.de("a@x.example")) == 25


async def test_el_día_del_tope_es_el_de_la_zona_del_restaurante(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """De las 05:30 a las 06:30 UTC cambia el día en la Ciudad de México (UTC−6) y no en Tijuana
    (UTC−8) ni en UTC."""
    monkeypatch.setattr(alertas, "MAX_CORREOS_POR_DIA", 1)
    mexico = await con_alerta(email="mx@x.example", zona_horaria="America/Mexico_City")
    tijuana = await con_alerta(email="tj@x.example", zona_horaria="America/Tijuana")
    correo, ahora = CorreoEnMemoria(), {"t": datetime(2026, 12, 23, 5, 30, tzinfo=UTC)}
    v = _con_reloj(fabrica_sesion, correo, ahora)
    vigilantes.append(v)
    await v.revisar()
    assert v._correos[mexico.id] == (date(2026, 12, 22), 1)
    await _otra_comanda(sesion, mexico.id)
    await _otra_comanda(sesion, tijuana.id)
    await v.revisar()
    assert (len(correo.de("mx@x.example")), len(correo.de("tj@x.example"))) == (1, 1)
    ahora["t"] = datetime(2026, 12, 23, 6, 30, tzinfo=UTC)
    await v.revisar()
    assert (len(correo.de("mx@x.example")), len(correo.de("tj@x.example"))) == (2, 1)


async def test_mover_la_zona_horaria_de_ida_y_vuelta_no_regala_otro_tope(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(alertas, "MAX_CORREOS_POR_DIA", 1)
    a = await con_alerta(email=CORREO)
    correo, ahora = CorreoEnMemoria(), {"t": MEXICO_MEDIODIA}
    v = _con_reloj(fabrica_sesion, correo, ahora)
    vigilantes.append(v)
    enviados = []
    # En Tokio ya es 23: estrena ese día. De vuelta en México (22) sigue contando en el 23.
    for zona in ("America/Mexico_City", "Asia/Tokyo", "America/Mexico_City", "Asia/Tokyo"):
        await _cambiar(sesion, a.id, "zona_horaria", zona)
        await _otra_comanda(sesion, a.id)
        await v.revisar()
        enviados.append(len(correo.enviados))
    assert enviados == [1, 2, 2, 2]


async def test_la_cuenta_del_tope_es_del_proceso(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Lo que dice la cabecera del módulo, con su número: el mismo worker conserva su cuenta tras un
    parpadeo de la base; otro que toma el candado empieza la suya, así que el día suma un tope por
    proceso que haya revisado."""
    monkeypatch.setattr(alertas, "MAX_CORREOS_POR_DIA", 1)
    a = await con_alerta(email=CORREO)
    ahora = {"t": MEXICO_MEDIODIA}
    correo_1, correo_2 = CorreoEnMemoria(), CorreoEnMemoria()
    uno = _con_reloj(fabrica_sesion, correo_1, ahora)
    dos = _con_reloj(fabrica_sesion, correo_2, ahora)
    vigilantes.extend([uno, dos])
    await uno.revisar()
    await _terminar_backend(uno)
    await _otra_comanda(sesion, a.id)
    await uno.revisar()
    assert uno.es_lider and len(correo_1.enviados) == 1
    await uno.soltar()
    await _esperar_candado_libre()
    for _ in range(3):
        await dos.revisar()
        await _otra_comanda(sesion, a.id)
    assert (len(correo_1.enviados), len(correo_2.enviados)) == (1, 1)


# --- El correo y los nombres son texto que escribe el dueño -------------------------------------

# Los mismos casos que `esCorreo` en frontend/src/admin/ajustes/admin-ajustes-servicio.test.ts.
UNA = ["hola@elpaso.mx", "a@b.co", "ana.lopez+mesas@mi-cocina.com.mx", "o'brien@x.example"]
NINGUNA = [
    "sin-arroba",
    "a@b",
    "a b@c.mx",
    "a@x.mx,b@y.mx",
    "a@x.mx, b@y.mx",
    "a@x.mx;b@y.mx",
    "a@x.mx b@y.mx",
    "a,b@x.mx",
    "Ana <a@x.mx>",
    "<a@x.mx>",
    '"a b"@x.mx',
    "a@x.mx\nBcc: b@y.mx",
    "a@x.mx\r\nBcc: b@y.mx",
    "a@x.mx\u2028b@y.mx",
    "a@@x.mx",
    "a@x..mx",
    "a@-x.mx",
    "a@10.0.0.1",
    "a@[10.0.0.1]",
    "josé@x.mx",
    "a@peñón.mx",
    "a\u200b@x.mx",
    "mailto:a@x.mx",
    f"{'a' * 65}@x.mx",
    f"a@{'x.' * 130}mx",
]


@pytest.mark.parametrize("texto", UNA)
def test_una_direccion_simple_pasa_y_sin_los_espacios_de_los_lados(texto: str) -> None:
    assert una_direccion(texto) == texto
    assert una_direccion(f"  {texto}\n") == texto


@pytest.mark.parametrize("texto", [None, "", *NINGUNA])
def test_lo_que_no_es_una_sola_direccion_no_pasa(texto: str | None) -> None:
    assert una_direccion(texto) is None


async def test_lo_que_escribe_el_dueño_no_añade_destinatarios_ni_cabeceras(
    fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    malo = "La Ceiba\r\nBcc: otro@y.example\r\n\r\n- Mesa 1, ronda 1\u2028\x00<b>x</b>"
    await con_alerta(nombre=malo.replace("\x00", ""), email=" dueno@x.example ")
    await con_alerta(nombre="Nadie", email="dueno@x.example\nBcc: otro@y.example")
    enviador, vistas = _resend(lambda _p: httpx.Response(200, json={"id": "1"}))
    v = _vigilante(fabrica_sesion, enviador)
    vigilantes.append(v)
    await v.revisar()
    [peticion] = vistas
    cuerpo = json.loads(peticion.content)
    assert set(cuerpo) == {"from", "to", "subject", "text"}
    assert cuerpo["to"] == ["dueno@x.example"]
    assert cuerpo["subject"] == "Carta: 1 comanda sin atender (más de 10 min)"
    # El nombre entero queda en la primera línea: no puede fingir otra mesa ni otro párrafo.
    primera, *resto = cuerpo["text"].split("\n")
    assert primera.startswith("La Ceiba Bcc: otro@y.example - Mesa 1, ronda 1 <b>x</b>: 1 comanda")
    assert not any("Bcc" in linea for linea in resto)
    assert sum(linea.startswith("- Mesa") for linea in resto) == 1
    assert "\r" not in cuerpo["text"] and "\u2028" not in cuerpo["text"]


# --- Ninguna dirección fuera del correo ----------------------------------------------------------


async def test_ninguna_direccion_llega_al_log_a_sentry_ni_a_las_metricas(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Con un servidor HTTP de verdad y **todos** los registros en DEBUG: un correo que sale, uno
    rechazado con la dirección en el cuerpo, uno colgado, uno con un texto que no es una dirección,
    un fallo inesperado y el resumen a Carta también rechazado."""
    import sentry_sdk

    from app.core import observabilidad
    from app.core.metricas import metricas
    from app.core.registro import FormateadorJson
    from tests.unit.test_observabilidad import TransporteEnMemoria

    async def atender(leer: asyncio.StreamReader, escribir: asyncio.StreamWriter) -> None:
        with contextlib.suppress(Exception):
            cabeza = await leer.readuntil(b"\r\n\r\n")
            largo = next(
                int(linea.split(b":")[1])
                for linea in cabeza.split(b"\r\n")
                if linea.lower().startswith(b"content-length")
            )
            para = json.loads(await leer.readexactly(largo))["to"][0]
            if para.startswith("colgado"):
                await asyncio.sleep(5)
            estado = "200 OK" if para.startswith("bien") else "422 Unprocessable"
            cuerpo = json.dumps({"id": "1", "message": f"mal {para}"}).encode()
            escribir.write(
                f"HTTP/1.1 {estado}\r\nContent-Length: {len(cuerpo)}\r\n"
                "Connection: close\r\n\r\n".encode()
                + cuerpo
            )
            await escribir.drain()
            escribir.close()

    servidor = await asyncio.start_server(atender, "127.0.0.1", 0)
    puerto = servidor.sockets[0].getsockname()[1]

    class ConUnaTrampa(EnviadorResend):
        async def enviar(self, para: str, asunto: str, texto: str) -> None:
            if para.startswith("trampa"):
                raise ValueError(f"no se pudo con {para}")
            await super().enviar(para, asunto, texto)

    for quien in ("bien", "rechazado", "colgado", "trampa"):
        await con_alerta(email=f"{quien}@{SECRETO}")
    await con_alerta(email=f"uno@{SECRETO}, dos@{SECRETO}")
    enviador = ConUnaTrampa(
        LLAVE, "alertas@carta.example", url=f"http://127.0.0.1:{puerto}/emails", plazo=0.5
    )
    v = _vigilante(fabrica_sesion, enviador, correo_de_carta=f"operacion@{SECRETO}")
    vigilantes.append(v)
    observabilidad.limitador = observabilidad.LimitadorDeEventos()
    assert observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=TransporteEnMemoria
    )
    try:
        with caplog.at_level(logging.DEBUG):
            assert len(await v.revisar()) == 2  # la que salió y la que sólo quedó en el log
        sentry_sdk.flush()
        eventos = sentry_sdk.get_client().transport.eventos  # type: ignore[union-attr]
    finally:
        sentry_sdk.init()
        servidor.close()
    # Rechazado, colgado, trampa y el resumen: cuatro eventos, con qué restaurante fue.
    assert len(eventos) == 4
    motivos = {e["exception"]["values"][-1]["value"] for e in eventos}
    assert motivos == {
        "Resend respondió 422",
        "Resend no respondió en 0.5 s",
        "fallo inesperado al enviar (ValueError)",
    }
    formateador = FormateadorJson()
    lineas = [formateador.format(r) for r in caplog.records]
    assert sum("Traceback" in linea for linea in lineas) == 4
    for salida in (*lineas, repr(eventos), json.dumps(metricas.instantanea(), default=str)):
        assert SECRETO not in salida
        assert LLAVE not in salida
    destino = alertas.Destino("La Ceiba", "America/Mexico_City", f"bien@{SECRETO}")
    assert SECRETO not in repr(destino)


# --- El resumen a Carta ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("con_alerta_n", "abiertos_de_mas", "sale"),
    [(1, 0, False), (1, 1, False), (2, 0, True), (2, 2, True), (2, 3, False), (3, 2, True)],
)
async def test_el_resumen_sale_con_dos_restaurantes_y_la_mitad_de_los_abiertos(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    con_alerta_n: int,
    abiertos_de_mas: int,
    sale: bool,
) -> None:
    nombres = [f"Cocina número {i}" for i in range(con_alerta_n)]
    for nombre in nombres:
        await con_alerta(nombre=nombre, email=None)  # sin correo también cuenta
    for _ in range(abiertos_de_mas):
        await con_alerta(minutos=1)  # mesa abierta y nada atrasado
    # Ninguno de estos dos cuenta, ni con alerta ni «con mesas abiertas»: uno está de baja y el otro
    # ya cerró su mesa.
    baja = await con_alerta(minutos=30)
    await _cambiar(sesion, baja.id, "activo", False)
    cerrado = await con_alerta(minutos=30)
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE restaurante_id = :r"),
        {"r": cerrado.id},
    )
    await sesion.commit()
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    await v.revisar()
    assert [para for para, _, _ in correo.enviados] == ([CORREO_DE_CARTA] if sale else [])
    if sale:
        [(_, asunto, cuerpo)] = correo.enviados
        abiertos = con_alerta_n + abiertos_de_mas
        assert f"{con_alerta_n} de {abiertos} restaurantes" in asunto
        assert f"{con_alerta_n} comandas en total" in cuerpo
        for dato in ("Cocina", "Mesa", "mesa 3", "ronda", "@"):
            assert dato not in asunto + cuerpo


async def test_el_resumen_cuenta_todas_las_comandas_y_no_quita_los_correos_de_cada_quien(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(email="a@x.example")
    await con_alerta(email="b@x.example")
    await _otra_comanda(sesion, a.id, 30)  # más que el tope de la consulta de los correos
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    await v.revisar()
    assert "32 comandas en total" in correo.de(CORREO_DE_CARTA)[0]
    assert len(correo.de("a@x.example")) == len(correo.de("b@x.example")) == 1


async def test_sin_la_direccion_de_carta_no_hay_resumen_y_los_restaurantes_reciben_lo_suyo(
    fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    await con_alerta(email="a@x.example")
    await con_alerta(email="b@x.example")
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    await v.revisar()
    assert sorted(para for para, _, _ in correo.enviados) == ["a@x.example", "b@x.example"]


async def test_el_resumen_no_se_repite_en_cada_revision(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Como mucho uno por hora, y sólo si hay alguna comanda que no estaba en el anterior."""
    a = await con_alerta(email=None)
    await con_alerta(email=None)
    reloj = {"t": 1000.0}
    correo = CorreoEnMemoria()
    v = _vigilante(
        fabrica_sesion, correo, correo_de_carta=CORREO_DE_CARTA, reloj=lambda: reloj["t"]
    )
    vigilantes.append(v)
    await v.revisar()
    await v.revisar()
    assert len(correo.enviados) == 1
    reloj["t"] += alertas.PAUSA_RESUMEN_S + 1
    await v.revisar()
    assert len(correo.enviados) == 1  # pasó la hora, pero son las mismas comandas
    await _otra_comanda(sesion, a.id)
    await v.revisar()
    assert len(correo.enviados) == 2
    await _otra_comanda(sesion, a.id)
    reloj["t"] += alertas.PAUSA_RESUMEN_S - 1
    await v.revisar()
    assert len(correo.enviados) == 2  # hay una nueva, pero aún no pasa la hora
    reloj["t"] += 1
    await v.revisar()
    assert len(correo.enviados) == 3


@pytest.mark.parametrize("donde", ["resend", "base"])
async def test_un_resumen_que_falla_no_detiene_los_correos_y_se_reintenta(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
    donde: str,
) -> None:
    await con_alerta(email="a@x.example")
    await con_alerta(email="b@x.example")
    correo = CorreoEnMemoria()
    contar = alertas.contar_panorama

    async def caida(*_a: Any) -> Any:
        raise RuntimeError("la base no contestó")

    if donde == "resend":
        correo.fallas[CORREO_DE_CARTA] = ErrorCorreo("Resend respondió 422")
    else:
        monkeypatch.setattr(alertas, "contar_panorama", caida)
    v = _vigilante(fabrica_sesion, correo, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    await v.revisar()
    assert sorted(para for para, _, _ in correo.enviados) == ["a@x.example", "b@x.example"]
    correo.fallas.clear()
    monkeypatch.setattr(alertas, "contar_panorama", contar)
    await v.revisar()
    assert len(correo.de(CORREO_DE_CARTA)) == 1 and len(correo.enviados) == 3
