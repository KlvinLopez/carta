"""T-4.2 y T-4.29: G1, comandas sin atender (01 §4, 05 §5): la consulta, el correo de cada
restaurante con sólo sus comandas, el resumen a Carta, los topes de 24 h, de quién es cada fallo y que
un mismo aviso no se repita cada 5 minutos, con la elección de un solo revisor entre workers.

La consulta y el correo corren contra la base de pruebas y un servidor de Resend simulado
(`httpx.MockTransport`); la elección de líder, con conexiones `asyncpg` reales al candado de la base.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import socket
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
from sqlalchemy import event, func, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.db.models import (
    Comanda,
    ComprobacionCorreo,
    Mesa,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    Usuario,
)
from app.services import alertas, correo_comprobado
from app.services import sesion as servicio_sesion
from app.services.alertas import (
    CANDADO_G1,
    Culpa,
    EnviadorResend,
    ErrorCorreo,
    Vigilante,
    comandas_sin_atender,
    contar_panorama,
    redactar,
    una_direccion,
)
from app.services.correo_comprobado import huellas
from tests import fabricas
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import URL_PRUEBAS
from tests.correo_pruebas import comprobado

LLAVE = "re_" + "prueba" + "0123456789abcdef0123456789abcdef"


CORREO = "hola@la-ceiba.example"
CORREO_DE_CARTA = "operacion@carta.example"
# El dominio que no puede salir en ningún registro. De mitades: Sentry adjunta las líneas de código
# de cada marco, y escrito entero en la prueba saldría de ahí y no del correo.
SECRETO = "secreto" + ".example"


class CorreoEnMemoria:
    """`enviados` son `(para, asunto, texto)` y `intentos`, a quién se le intentó, saliera o no.
    `fallas` dice qué dirección falla y con qué, y `antes` corre al empezar cada envío (para cambiar la
    base a media revisión o gastar el reloj)."""

    def __init__(self, falla: bool = False) -> None:
        self.enviados: list[tuple[str, str, str]] = []
        self.intentos: list[str] = []
        self.falla = falla
        self.fallas: dict[str, Exception] = {}
        self.antes: Callable[[str], Awaitable[None]] | None = None

    async def enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
        self.intentos.append(para)
        if self.antes is not None:
            await self.antes(para)
        if self.falla:
            raise ErrorCorreo("Resend respondió 500")
        if para in self.fallas:
            raise self.fallas[para]
        self.enviados.append((para, asunto, texto))

    def turnos(self) -> list[str]:
        """A quién se le intentó desde la última vez que se preguntó."""
        vistos, self.intentos = self.intentos, []
        return vistos

    def de(self, para: str) -> list[str]:
        return [texto for quien, _, texto in self.enviados if quien == para]


@pytest.fixture
async def restaurante(fabrica_restaurante: Any) -> Restaurante:
    """El de `mesa` y `platillo`, con el «Correo» de Ajustes puesto."""
    creado: Restaurante = await fabrica_restaurante(**comprobado(CORREO))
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


async def _por_correo(sesion: AsyncSession) -> int:
    """Cuántas comandas constan como avisadas por correo."""
    return (
        await sesion.scalar(text("SELECT count(*) FROM aviso_comanda WHERE correo_en IS NOT NULL"))
        or 0
    )


RESUMEN_POR_SENTRY = "resumen a Carta (por este reporte)"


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
    asunto, cuerpo = redactar(alerta.restaurante, "la-ceiba", [alerta], alerta.total, 10)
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
    # Lo que salió queda en la base, también cuando ya la atendieron.
    await sesion.execute(
        text("UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s"),
        {"s": tres.sesion_id},
    )
    await sesion.commit()
    assert await v.revisar() == []
    assert await _por_correo(sesion) == 1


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
    # A deja de existir (apagado o caída): B toma el candado y sigue donde iba, sin repetir (T-4.61).
    await a.soltar()
    await _esperar_candado_libre()
    assert await b.revisar() == [] and b.es_lider
    await _otra_comanda(sesion, mesa.restaurante_id)
    assert len(await b.revisar()) == 1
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
    await enviador.enviar(CORREO, "Asunto", "Texto", "clave-1")
    [peticion] = vistas
    assert (peticion.method, str(peticion.url)) == ("POST", "https://api.resend.com/emails")
    assert peticion.headers["Authorization"] == f"Bearer {LLAVE}"
    assert peticion.headers["Idempotency-Key"] == "clave-1"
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
        await enviador.enviar(CORREO, "a", "b", "k")
    assert LLAVE not in str(error.value) and "mal" not in str(error.value)
    assert str(estado) in str(error.value)


async def test_un_fallo_de_red_es_un_error_de_correo_sin_la_llave() -> None:
    def caer(_p: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"sin red {LLAVE}")

    enviador, _ = _resend(caer)
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar(CORREO, "a", "b", "k")
    assert LLAVE not in str(error.value)


def test_el_enviador_sólo_existe_con_la_llave_y_el_remitente() -> None:
    """`ALERTAS_CORREO_PARA` no hace falta: sin ella los restaurantes reciben lo suyo y no hay correo de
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
        for i in range(1, 21)
    ]
    asunto, cuerpo = redactar("La Ceiba", "la-ceiba", muchas, 30, 10)
    assert "30 comandas" in asunto and "30 comandas" in cuerpo
    assert cuerpo.count("\n- Mesa ") == 20
    assert "\n… y 10 más.\n" in cuerpo
    assert "más." not in redactar("La Ceiba", "la-ceiba", muchas, 20, 10)[1]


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


async def test_si_otro_worker_toma_el_candado_en_el_parpadeo_no_repite(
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
    assert await b.revisar() == [] and b.es_lider  # B toma el candado y lee lo avisado de la base
    assert await a.revisar() == [] and not a.es_lider
    await _otra_comanda(sesion, mesa.restaurante_id)
    assert len(await b.revisar()) == 1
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
            await enviador.enviar(CORREO, "a", "b", "k")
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


async def test_la_memoria_de_g1_olvida_lo_que_pasa_de_la_ventana(
    fabrica_sesion: async_sessionmaker[AsyncSession], vigilantes: list[Vigilante]
) -> None:
    reloj = {"t": 1000.0}
    v = Vigilante(fabrica_sesion, URL_PRUEBAS, CorreoEnMemoria(), 10, reloj=lambda: reloj["t"])
    vigilantes.append(v)
    vieja, reciente = uuid4(), uuid4()
    v._en_el_log = {vieja: 1000.0}
    v._con_turno = {vieja: 1000.0}
    reloj["t"] += alertas.VENTANA_MAXIMA_HORAS * 3600 - 10
    v._en_el_log[reciente] = v._con_turno[reciente] = reloj["t"]
    v._esperan = {"ya": reloj["t"] + 10, "todavía": reloj["t"] + 30}
    v._respuestas_con_evento = {"apple: 403": reloj["t"] - alertas.PAUSA_DEL_EVENTO_S}
    reloj["t"] += 20  # la vieja ya pasó de la ventana; la reciente no
    await v.revisar()
    assert set(v._en_el_log) == set(v._con_turno) == {reciente}
    assert set(v._esperan) == {"todavía"} and v._respuestas_con_evento == {}


# ---------------------------------------------------------------------------------------------
# T-4.29: a cada restaurante lo suyo, y a Carta un resumen
# ---------------------------------------------------------------------------------------------


@pytest.fixture
def con_alerta(sesion: AsyncSession, fabrica_restaurante: Any) -> Any:
    """Un restaurante con una mesa abierta y su comanda de hace `minutos` (menos de 10: no es
    alerta). El número de mesa es único por restaurante para reconocerlo en un correo.

    La mesa se escribe directo en la base, con lo que lee la revisión: unirla y pedir por los servicios
    eran dos tercios de lo que tardaba este archivo. Las pruebas de la consulta sí pasan por ellos
    (`mesa_con_ronda`)."""
    numeros = iter(range(301, 400))

    async def _crear(minutos: int = 12, **valores: Any) -> Restaurante:
        # Con su correo comprobado; lo que pasa sin comprobar está en `test_correo_comprobado.py`.
        valores |= comprobado(valores.pop("email", None))
        nuevo: Restaurante = await fabrica_restaurante(**valores)
        await sesion.execute(
            text(
                "WITH m AS (INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                "VALUES (:r, :n, :c) RETURNING id, restaurante_id), "
                "s AS (INSERT INTO sesion_grupal (mesa_id, restaurante_id) "
                "SELECT id, restaurante_id FROM m RETURNING id, mesa_id, restaurante_id) "
                "INSERT INTO comanda (sesion_id, mesa_id, restaurante_id, secuencia, total_estimado, "
                "num_comensales, creada_en) SELECT id, mesa_id, restaurante_id, 1, 0, 2, "
                "now() - make_interval(mins => :m) FROM s"
            ),
            {"r": nuevo.id, "n": next(numeros), "c": fabricas.codigo_de_mesa(), "m": minutos},
        )
        await sesion.commit()
        return nuevo

    return _crear


async def _otra_comanda(sesion: AsyncSession, restaurante_id: UUID, cuantas: int = 1) -> None:
    """`cuantas` comandas más en la sesión viva del restaurante, cada una 1 s más nueva que la
    anterior: la prueba entera es una transacción, `now()` no avanza, y con la misma hora el corte de
    las `MAX_POR_RESTAURANTE` más viejas sería al azar."""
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
    assert columna in {"email", "activo", "nombre", "zona_horaria"}
    await sesion.execute(
        text(f"UPDATE restaurante SET {columna} = :v WHERE id = :r"),
        {"v": valor, "r": restaurante_id},
    )
    if columna == "email":
        await sesion.execute(
            text("UPDATE restaurante SET correo_comprobado_huella = :h WHERE id = :r"),
            {"h": comprobado(valor)["correo_comprobado_huella"], "r": restaurante_id},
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
    assert f"Restaurante: «La Ceiba» ({a.slug})\n" in de_a and "1 comanda con más" in de_a
    assert f"\n- {mesa_a} ronda 1: 12 min sin atender\n" in de_a  # la línea completa
    assert "El Paso" not in de_a and mesa_b not in de_a and b.slug not in de_a
    assert "«El Paso»" in de_b and "2 comandas con más" in de_b and de_b.count(mesa_b) == 2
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


async def test_lo_que_se_atendio_desde_la_consulta_ya_no_va_en_el_correo(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Mientras sale el correo de A, el personal de B atiende una de sus dos comandas y el de C, la
    única que tenía."""
    await con_alerta(minutos=60, email="a@x.example")  # la más vieja: sale primero
    b = await con_alerta(email="b@x.example")
    await _otra_comanda(sesion, b.id)
    c = await con_alerta(email="c@x.example")
    correo = CorreoEnMemoria()

    async def atender(para: str) -> None:
        if para == "a@x.example":
            await sesion.execute(
                text(
                    "UPDATE comanda SET estado = 'atendida', atendida_en = now() "
                    "WHERE restaurante_id = :c OR (restaurante_id = :b AND secuencia = 1)"
                ),
                {"b": b.id, "c": c.id},
            )
            await sesion.commit()

    correo.antes = atender
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    await v.revisar()
    assert correo.turnos() == ["a@x.example", "b@x.example"]
    [de_b] = correo.de("b@x.example")
    assert "1 comanda con más" in de_b and ", ronda 2: " in de_b and ", ronda 1: " not in de_b


# --- Todas salen, y el número es el real ---------------------------------------------------------


async def test_con_mas_comandas_de_las_que_caben_el_correo_dice_cuantas_y_van_primero_las_mas_viejas(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """35 de un restaurante (la primera, de hace 45 min) y una de otro: el primer correo dice 35 y trae
    las 20 más viejas; el segundo, las 15 que faltaban y nada repetido; el otro no espera."""
    a = await con_alerta(minutos=45, email="a@x.example")
    await _otra_comanda(sesion, a.id, 34)  # rondas 2 a 35, cada una 1 s más nueva
    await con_alerta(minutos=11, email="b@x.example")
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)

    def rondas(cuerpo: str) -> list[int]:
        return [int(n) for n in re.findall(r"^- Mesa \d+, ronda (\d+): ", cuerpo, re.M)]

    await v.revisar()
    assert len(correo.de("b@x.example")) == 1
    [primero] = correo.de("a@x.example")
    assert "35 comandas con más" in primero and "\n… y 15 más.\n" in primero
    assert rondas(primero) == list(range(1, 21))
    assert f"\n- {await _mesa_de(sesion, a)} ronda 1: 45 min sin atender\n" in primero
    await v.revisar()
    segundo = correo.de("a@x.example")[1]
    assert "15 comandas con más" in segundo and "más.\n" not in segundo
    assert rondas(segundo) == list(range(21, 36))
    await _otra_comanda(sesion, a.id)  # el siguiente lleva sólo lo nuevo
    await v.revisar()
    assert rondas(correo.de("a@x.example")[2]) == [36]
    await v.revisar()
    assert len(correo.enviados) == 4


async def test_a_los_diez_minutos_exactos_todavia_no_es_alerta(
    sesion: AsyncSession, con_alerta: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Con el reloj parado: `now()` no avanza en toda la prueba y la hora de la sentencia sí.
    monkeypatch.setattr(alertas, "_LLEVA", func.now() - Comanda.creada_en)
    await con_alerta()
    for segundos, cuantas in ((600, 0), (600.000001, 1)):
        await sesion.execute(
            text("UPDATE comanda SET creada_en = now() - make_interval(secs => :s)"),
            {"s": segundos},
        )
        await sesion.commit()
        assert len(await comandas_sin_atender(sesion, 10)) == cuantas


# --- Un fallo no arrastra a los demás ----------------------------------------------------------


def _eventos(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Lo que llegaría a Sentry: los registros con excepción (un `log.error` sin ella no llega). Menos el
    resumen, que sin `ALERTAS_CORREO_PARA` sale por ahí y tiene sus pruebas."""
    vistos = [r.getMessage() for r in caplog.records if r.name == "carta.alertas" and r.exc_info]
    caplog.clear()
    return [v for v in vistos if RESUMEN_POR_SENTRY not in v]


def _con_direccion_de_carta(v: Vigilante) -> None:
    """La dirección no cambia con el proceso vivo: se olvida el resumen que ya salió por Sentry."""
    v.correo_de_carta, v._ultimo_resumen, v._resumidas_hasta = CORREO_DE_CARTA, None, None


def _en_pausa(caplog: pytest.LogCaptureFixture) -> list[str]:
    """El restaurante de cada línea que dejó una comanda a la que la cuenta de Resend no dejó salir.
    Ninguna lleva la excepción: serían eventos de Sentry."""
    lineas = [r for r in caplog.records if getattr(r, "codigo", None) == "CORREO_EN_PAUSA"]
    assert not any(r.exc_info for r in lineas)
    caplog.clear()
    return [r.restaurante_id for r in lineas]  # type: ignore[attr-defined]


Respuesta = Callable[[httpx.Request], httpx.Response]


class ResendSimulado:
    """Un Resend que acepta todo menos a quien esté en `fallas`; guarda qué recibió."""

    def __init__(self) -> None:
        self.fallas: dict[str, Respuesta] = {}
        self.enviador, self._vistas = _resend(self._responder)

    def _responder(self, p: httpx.Request) -> httpx.Response:
        falla = self.fallas.get(json.loads(p.content)["to"][0])
        return falla(p) if falla else httpx.Response(200, json={"id": "1"})

    def recibidos(self) -> list[tuple[str, str, bytes]]:
        """`(para, clave, cuerpo)` de lo que llegó desde la última vez que se preguntó."""
        vistos = [
            (json.loads(p.content)["to"][0], p.headers["Idempotency-Key"], p.content)
            for p in self._vistas
        ]
        self._vistas.clear()
        return vistos

    def turnos(self) -> list[str]:
        return [para for para, _, _ in self.recibidos()]


def _sin_conexion(_p: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("sin red hacia a@x.example")


def _sin_conectar_a_tiempo(_p: httpx.Request) -> httpx.Response:
    raise httpx.ConnectTimeout("a@x.example")


def _colgado(_p: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("se colgó con a@x.example")


def _inesperado(_p: httpx.Request) -> httpx.Response:
    raise RuntimeError("a@x.example")


def _contesta(estado: int, **kw: Any) -> Respuesta:
    return lambda _p: httpx.Response(estado, **kw)


@pytest.mark.parametrize(
    ("falla", "pudo_salir"),
    [
        (_sin_conexion, False),
        (_sin_conectar_a_tiempo, False),
        (_contesta(500, text="a@x.example"), True),
        (_contesta(409, json={"name": "concurrent_idempotent_requests"}), True),
        (_contesta(302, headers={"Location": "https://x.example"}), True),
        (_contesta(200, text="<html>a@x.example</html>"), True),
        (_contesta(200, json=["a@x.example"]), True),
        (_contesta(200, json={"id": ""}), True),
        (_colgado, True),
        (_inesperado, True),
    ],
    ids="red conexion 500 409 302 html lista sin-id plazo inesperado".split(),
)
async def test_un_fallo_del_camino_no_detiene_al_otro_y_se_repite_en_la_siguiente(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    falla: Respuesta,
    pudo_salir: bool,
) -> None:
    a = await con_alerta(minutos=60, email="a@x.example")  # la más vieja: se intenta primero
    b = await con_alerta(email="b@x.example")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = falla
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    assert [x.restaurante_id for x in await v.revisar()] == [b.id]
    [(_, clave, cuerpo), (segundo, otra_clave, _)] = resend.recibidos()
    assert segundo == "b@x.example" and otra_clave != clave
    assert len(_eventos(caplog)) == 1
    # El que quizá salió cuenta para el tope; el que seguro no salió, no.
    assert len(v._correos.get(a.id, ())) == int(pudo_salir) and len(v._correos[b.id]) == 1
    resend.fallas.clear()
    assert [x.restaurante_id for x in await v.revisar()] == [a.id]
    [(para, clave_2, cuerpo_2)] = resend.recibidos()  # B no se repite
    # Con la misma clave y el mismo cuerpo sólo si el primero pudo salir, y cuenta una vez.
    assert para == "a@x.example" and (clave_2 == clave) is pudo_salir and cuerpo_2 == cuerpo
    assert len(v._correos[a.id]) == 1
    assert await v.revisar() == [] and resend.recibidos() == []


def _codigos(caplog: pytest.LogCaptureFixture) -> list[str]:
    """El `codigo` de cada línea `G1: comanda sin atender` desde la última vez que se preguntó."""
    vistos = [r.codigo for r in caplog.records if "comanda sin atender:" in r.getMessage()]  # type: ignore[attr-defined]
    caplog.clear()
    return vistos


@pytest.mark.parametrize(
    "falla",
    [_contesta(503), _colgado, _contesta(200, text="<html></html>")],
    ids=["503", "plazo", "html"],
)
async def test_tres_envios_sin_confirmar_no_pierden_la_alerta_va_en_un_aviso_nuevo_con_lo_nuevo(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    falla: Respuesta,
) -> None:
    """Una caída de Resend de tres revisiones: tres envíos con la misma clave y el mismo cuerpo, aunque
    entre tanto llegue una comanda y cambie el nombre. A la cuarta, sano, el dueño recibe la comanda de
    antes y la nueva en un correo, con otra clave."""
    a = await con_alerta(email="a@x.example", nombre="La Ceiba")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = falla
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    assert await v.revisar() == []
    await _otra_comanda(sesion, a.id)
    await _cambiar(sesion, a.id, "nombre", "La Ceiba Nueva")
    assert await v.revisar() == [] and _codigos(caplog) == []
    assert await v.revisar() == [] and _codigos(caplog) == ["CORREO_SIN_CONFIRMAR"]
    envios = resend.recibidos()
    assert len(envios) == 3 and len(set(envios)) == 1 and len(v._correos[a.id]) == 1
    resend.fallas.clear()
    assert [x.ronda for x in await v.revisar()] == [1, 2] and _codigos(caplog) == []
    [(_, clave, cuerpo)] = resend.recibidos()
    texto = json.loads(cuerpo)["text"]
    assert clave != envios[0][1] and "«La Ceiba Nueva»" in texto
    assert "ronda 1:" in texto and "ronda 2:" in texto
    assert len(v._correos[a.id]) == 2
    assert await v.revisar() == [] and resend.recibidos() == []
    assert alertas.MAX_ENVIOS_POR_AVISO == 3


async def test_no_poder_conectar_no_gasta_uno_de_los_tres_envios_de_un_aviso(
    fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(email="a@x.example")
    resend = ResendSimulado()
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    for falla in (_contesta(503), _sin_conexion, _contesta(503), _contesta(503)):
        resend.fallas["a@x.example"] = falla
        assert await v.revisar() == []
    envios = resend.recibidos()
    assert len(envios) == 4 and len(set(envios)) == 1 and len(v._correos[a.id]) == 1


async def test_en_una_caida_sin_fin_los_intentos_paran_en_el_tope_y_nada_cuenta_como_avisado(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """24 avisos de tres envíos cada uno, uno cada 15 minutos: 6 horas. Después, silencio, y la comanda
    deja una sola línea en el log en todo ese tiempo."""
    a = await con_alerta(email="a@x.example")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = _contesta(503)
    reloj = {"t": 1000.0}
    v = _vigilante(fabrica_sesion, resend.enviador, reloj=lambda: reloj["t"])
    vigilantes.append(v)
    for _ in range(72):
        assert await v.revisar() == []
        reloj["t"] += 300
    claves = [clave for _, clave, _ in resend.recibidos()]
    assert claves == [clave for clave in dict.fromkeys(claves) for _ in range(3)]
    assert len(set(claves)) == len(v._correos[a.id]) == alertas.MAX_CORREOS_POR_RESTAURANTE == 24
    for _ in range(3):
        assert await v.revisar() == [] and resend.recibidos() == []
    assert await _por_correo(sesion) == 0 and _codigos(caplog) == ["CORREO_SIN_CONFIRMAR"]


@pytest.mark.parametrize("que_cambia", ["direccion", "atendida"])
async def test_un_aviso_por_repetir_se_deja_si_cambia_la_direccion_o_ya_se_atendio(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    que_cambia: str,
) -> None:
    a = await con_alerta(email="a@x.example")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = _contesta(500)
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    await v.revisar()
    [(_, clave, _)] = resend.recibidos()
    await _otra_comanda(sesion, a.id)
    if que_cambia == "direccion":
        await _cambiar(sesion, a.id, "email", "nueva@x.example")
        para, rondas = "nueva@x.example", [1, 2]
    else:
        await sesion.execute(
            text("UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE secuencia = 1")
        )
        await sesion.commit()
        para, rondas = "a@x.example", [2]
    resend.fallas.clear()
    assert [x.ronda for x in await v.revisar()] == rondas
    [(destino, otra_clave, _)] = resend.recibidos()
    assert destino == para and otra_clave != clave


@pytest.mark.parametrize(
    "falla",
    [
        _contesta(400, json={"name": "validation_error", "message": "Invalid `to` a@x.example"}),
        # Lo que escribió el dueño, repetido en el mensaje, no lo vuelve un fallo de la cuenta.
        _contesta(422, json={"message": "Invalid `to`: API key is invalid@x.example"}),
        _contesta(413, text="a@x.example"),
    ],
    ids=["400", "422", "413"],
)
async def test_una_direccion_rechazada_no_se_intenta_hasta_que_cambie_o_pasen_24_h(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    falla: Respuesta,
) -> None:
    a = await con_alerta(minutos=60, email="a@x.example")
    b = await con_alerta(email="b@x.example")
    resend = ResendSimulado()
    resend.fallas = {"a@x.example": falla, "otra@x.example": falla}
    reloj = {"t": 1000.0}
    v = _vigilante(fabrica_sesion, resend.enviador, reloj=lambda: reloj["t"])
    vigilantes.append(v)
    assert [x.restaurante_id for x in await v.revisar()] == [b.id]
    assert resend.turnos() == ["a@x.example", "b@x.example"]
    [evento] = _eventos(caplog)
    assert str(a.id) in evento and "a@x.example" not in evento
    assert a.id not in v._correos  # no salió: no gasta el tope
    for _ in range(3):
        await _otra_comanda(sesion, a.id)
        reloj["t"] += 300
        await v.revisar()
    assert resend.turnos() == [] and _eventos(caplog) == []
    # Otra dirección se intenta enseguida; si también la rechaza, no hay otro evento en 24 h.
    await _cambiar(sesion, a.id, "email", "otra@x.example")
    await v.revisar()
    await v.revisar()
    assert resend.turnos() == ["otra@x.example"] and _eventos(caplog) == []
    await _cambiar(sesion, b.id, "email", None)
    reloj["t"] += alertas.VENTANA_DEL_TOPE_S - 1
    await v.revisar()
    assert resend.turnos() == []
    reloj["t"] += 1
    await v.revisar()
    assert resend.turnos() == ["otra@x.example"]
    [evento] = [
        e for e in _eventos(caplog) if "rechazó la dirección" in e
    ]  # B ya no tiene por dónde
    assert str(a.id) in evento
    resend.fallas.clear()
    await _cambiar(sesion, a.id, "email", "buena@x.example")
    await v.revisar()
    assert resend.turnos() == ["buena@x.example"]


@pytest.mark.parametrize(
    "falla",
    [
        _contesta(401, json={"name": "restricted_api_key"}),
        _contesta(400, json={"name": "validation_error", "message": "API key is invalid"}),
        _contesta(403, json={"name": "suspended_api_key"}),
        _contesta(404, json={"name": "not_found"}),
        _contesta(422, json={"message": "Invalid `from` field."}),
        _contesta(429, json={"name": "daily_quota_exceeded"}),
        _contesta(429, headers={"Retry-After": "Wed, 23 Dec 2026 07:28:00 GMT"}),
        _contesta(429, headers={"Retry-After": "-5"}),
    ],
    ids=["401", "400-llave", "403", "404", "422-remitente", "429", "429-fecha", "429-negativo"],
)
async def test_un_fallo_de_la_cuenta_corta_la_ronda_con_un_solo_evento(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    falla: Respuesta,
) -> None:
    direcciones = [f"r{i}@x.example" for i in range(5)]
    for i, para in enumerate(direcciones):
        await con_alerta(minutos=60 - i, email=para)
    resend = ResendSimulado()
    resend.fallas = {para: falla for para in [CORREO_DE_CARTA, *direcciones]}
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    assert await v.revisar() == []
    assert resend.turnos() == ["r0@x.example"]
    [evento] = _eventos(caplog)
    assert "la ronda se corta" in evento and "x.example" not in evento
    # También si lo descubre el resumen a Carta, que va antes: es la misma cuenta.
    _con_direccion_de_carta(v)
    await v.revisar()
    assert resend.turnos() == [CORREO_DE_CARTA] and _eventos(caplog) == []
    # Nadie quedó avisado, contado ni rechazado: al arreglarse, salen todos.
    resend.fallas.clear()
    assert len(await v.revisar()) == 5
    assert sorted(resend.turnos()) == sorted([CORREO_DE_CARTA, *direcciones])


async def test_el_mismo_fallo_de_la_cuenta_es_un_evento_por_hora_y_uno_distinto_otro(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    await con_alerta(email="a@x.example")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = _contesta(401)
    reloj = {"t": 1000.0}
    v = _vigilante(fabrica_sesion, resend.enviador, reloj=lambda: reloj["t"])
    vigilantes.append(v)

    async def revisar() -> int:
        """Una revisión 5 minutos después: siempre se intenta y siempre queda la línea del corte."""
        await v.revisar()
        reloj["t"] += 300
        assert resend.turnos() == ["a@x.example"]
        assert sum("la ronda se corta" in r.getMessage() for r in caplog.records) == 1
        return len(_eventos(caplog))

    assert [await revisar() for _ in range(13)] == [1, *[0] * 11, 1]
    resend.fallas["a@x.example"] = _contesta(429, json={"name": "daily_quota_exceeded"})
    assert [await revisar() for _ in range(2)] == [1, 0]
    # Dos fallos que se turnan tampoco llenan Sentry: cada uno lleva su hora.
    resend.fallas["a@x.example"] = _contesta(401)
    assert await revisar() == 0
    assert alertas.PAUSA_DEL_EVENTO_S == 3600


@pytest.mark.parametrize("sale", ["a@x.example", CORREO_DE_CARTA], ids=["restaurante", "resumen"])
async def test_tras_un_correo_que_sale_el_mismo_fallo_de_la_cuenta_es_otro_evento(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    sale: str,
) -> None:
    await con_alerta(minutos=20, email="a@x.example")
    await con_alerta(minutos=15, email="b@x.example")
    resend = ResendSimulado()
    resend.fallas = {para: _contesta(401) for para in ["a@x.example", "b@x.example"]}
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    await v.revisar()
    assert resend.turnos() == ["a@x.example"] and len(_eventos(caplog)) == 1
    await v.revisar()
    assert resend.turnos() == ["b@x.example"] and _eventos(caplog) == []
    # Sale uno, y el que sigue en la misma ronda vuelve a fallar igual.
    resend.fallas.pop(sale, None)
    if sale == CORREO_DE_CARTA:
        _con_direccion_de_carta(v)
    await v.revisar()
    assert resend.turnos()[0] == sale and len(_eventos(caplog)) == 1


async def test_lo_que_la_cuenta_no_dejo_salir_queda_en_el_log_una_vez_y_sale_cuando_vuelve(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """La ronda se corta en el segundo de tres: el que ya recibió no deja línea; el segundo, que tiene
    dos comandas, y el tercero, que no tuvo turno, sí."""
    a, b, c = [
        await con_alerta(minutos=60 - i, email=f"{x}@x.example") for i, x in enumerate("abc")
    ]
    await _otra_comanda(sesion, b.id)
    resend = ResendSimulado()
    resend.fallas = {f"{x}@x.example": _contesta(401) for x in "bc"}
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    assert [x.restaurante_id for x in await v.revisar()] == [a.id]
    assert resend.turnos() == ["a@x.example", "b@x.example"]
    assert _en_pausa(caplog) == [str(b.id), str(b.id), str(c.id)]
    # Sigue fallando: sólo deja línea la comanda nueva.
    await _otra_comanda(sesion, c.id)
    await v.revisar()
    assert resend.turnos() == ["c@x.example"] and _en_pausa(caplog) == [str(c.id)]
    await v.revisar()
    assert resend.turnos() == ["b@x.example"] and _en_pausa(caplog) == []
    resend.fallas.clear()
    assert sorted(x.restaurante_id for x in await v.revisar()) == sorted([b.id, b.id, c.id, c.id])
    cuerpos = {para: json.loads(cuerpo)["text"] for para, _, cuerpo in resend.recibidos()}
    assert {para: texto.count("- Mesa") for para, texto in cuerpos.items()} == {
        "b@x.example": 2,
        "c@x.example": 2,
    }
    assert _en_pausa(caplog) == []


async def test_si_la_corta_el_resumen_a_carta_las_comandas_de_todos_quedan_en_el_log(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    creados = [await con_alerta(minutos=60 - i, email=f"r{i}@x.example") for i in range(2)]
    resend = ResendSimulado()
    resend.fallas[CORREO_DE_CARTA] = _contesta(401)
    v = _vigilante(fabrica_sesion, resend.enviador, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    assert await v.revisar() == [] and resend.turnos() == [CORREO_DE_CARTA]
    assert _en_pausa(caplog) == [str(x.id) for x in creados]
    assert len(await v.revisar()) == 2 and _en_pausa(caplog) == []


async def test_en_la_espera_de_retry_after_las_comandas_nuevas_quedan_en_el_log_una_vez(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a = await con_alerta(minutos=30, email="a@x.example")
    b = await con_alerta(minutos=20, email="b@x.example")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = _contesta(429, headers={"Retry-After": "900"})
    reloj = {"t": 1000.0}
    v = _vigilante(fabrica_sesion, resend.enviador, reloj=lambda: reloj["t"])
    vigilantes.append(v)
    await v.revisar()
    assert _en_pausa(caplog) == [str(a.id), str(b.id)]
    c = await con_alerta(email="c@x.example")  # aparece a media espera
    await _otra_comanda(sesion, b.id)
    reloj["t"] += 300
    assert await v.revisar() == []
    assert sorted(_en_pausa(caplog)) == sorted([str(b.id), str(c.id)])
    reloj["t"] += 300
    assert await v.revisar() == [] and _en_pausa(caplog) == []
    assert resend.turnos() == ["a@x.example"]  # el del corte, y nada en la espera
    resend.fallas.clear()
    reloj["t"] += 300
    assert len(await v.revisar()) == 4 and _en_pausa(caplog) == []
    assert sorted(resend.turnos()) == ["a@x.example", "b@x.example", "c@x.example"]


async def test_el_nombre_del_error_de_la_cuenta_va_en_el_mensaje_y_nada_mas_del_cuerpo() -> None:
    enviador, _ = _resend(
        _contesta(429, json={"name": "daily_quota_exceeded", "message": f"mal {CORREO}"})
    )
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar(CORREO, "a", "b", "k")
    assert str(error.value) == "Resend respondió 429 (daily_quota_exceeded)"
    assert error.value.culpa is Culpa.CUENTA and not error.value.pudo_salir
    enviador, _ = _resend(_contesta(429, json={"name": CORREO}))
    with pytest.raises(ErrorCorreo) as error:
        await enviador.enviar(CORREO, "a", "b", "k")
    assert str(error.value) == "Resend respondió 429"


async def test_quien_corto_la_ronda_no_deja_a_los_demas_esperando_detras(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Un 403 que fuera sólo por su dirección (p. ej. el remitente de pruebas de Resend, que sólo escribe
    a la propia): sin ningún correo siempre le tocaría antes que a quien ya lleva uno."""
    malo = await con_alerta(minutos=60, email="malo@x.example")
    b = await con_alerta(minutos=20, email="b@x.example")
    c = await con_alerta(minutos=12, email="c@x.example")
    resend = ResendSimulado()
    resend.fallas["malo@x.example"] = _contesta(403, json={"name": "validation_error"})
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    await v.revisar()
    assert resend.turnos() == ["malo@x.example"]
    for _ in range(3):
        await v.revisar()
        assert resend.turnos() == ["b@x.example", "c@x.example", "malo@x.example"]
        await _otra_comanda(sesion, b.id)
        await _otra_comanda(sesion, c.id)
    # En cuanto le sale uno, vuelve a su turno: lleva uno y los demás, tres.
    resend.fallas.clear()
    await v.revisar()
    assert resend.turnos()[-1] == "malo@x.example"
    for restaurante in (malo, b, c):
        await _otra_comanda(sesion, restaurante.id)
    await v.revisar()
    assert resend.turnos()[0] == "malo@x.example"


async def test_si_solo_la_direccion_de_carta_corta_la_ronda_los_restaurantes_van_antes(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(minutos=20, email="a@x.example")
    b = await con_alerta(email="b@x.example")
    resend = ResendSimulado()
    resend.fallas[CORREO_DE_CARTA] = _contesta(403, json={"name": "validation_error"})
    reloj = {"t": 1000.0}
    v = _vigilante(
        fabrica_sesion,
        resend.enviador,
        reloj=lambda: reloj["t"],
        correo_de_carta=CORREO_DE_CARTA,
    )
    vigilantes.append(v)
    await v.revisar()
    assert resend.turnos() == [CORREO_DE_CARTA]
    await v.revisar()
    assert resend.turnos() == ["a@x.example", "b@x.example", CORREO_DE_CARTA]
    # Cuando le vuelve a salir uno, recupera su lugar: el siguiente resumen va primero.
    resend.fallas.clear()
    await _otra_comanda(sesion, a.id)
    await v.revisar()
    assert resend.turnos() == ["a@x.example", CORREO_DE_CARTA]
    reloj["t"] += alertas.PAUSA_RESUMEN_S
    await _otra_comanda(sesion, b.id)  # la más nueva de todas: con la de A sería el mismo resumen
    await v.revisar()
    assert resend.turnos() == [CORREO_DE_CARTA, "b@x.example"]


@pytest.mark.parametrize(("pide", "espera"), [("600", 600), ("86400", alertas.PAUSA_MAXIMA_S)])
async def test_con_retry_after_no_se_manda_nada_hasta_entonces_y_como_mucho_una_hora(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    pide: str,
    espera: float,
) -> None:
    await con_alerta(minutos=20, email="a@x.example")
    await con_alerta(email="b@x.example")
    resend = ResendSimulado()
    resend.fallas["a@x.example"] = _contesta(429, headers={"Retry-After": pide})
    reloj = {"t": 1000.0}
    v = _vigilante(fabrica_sesion, resend.enviador, reloj=lambda: reloj["t"], correo_de_carta=None)
    vigilantes.append(v)
    await v.revisar()
    assert resend.turnos() == ["a@x.example"]
    _con_direccion_de_carta(v)  # tampoco el resumen
    reloj["t"] += espera - 1
    assert await v.revisar() == [] and resend.turnos() == []
    resend.fallas.clear()
    reloj["t"] += 1
    await v.revisar()
    assert resend.turnos() == [CORREO_DE_CARTA, "b@x.example", "a@x.example"]
    assert alertas.PAUSA_MAXIMA_S == 3600


async def test_los_fallos_del_camino_dan_un_evento_por_ronda(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Seis restaurantes con fallos distintos, uno de la base: se intentan todos, uno solo lleva la
    excepción y los demás dejan su línea en el log con su restaurante."""
    fallas: list[Respuesta] = [_contesta(500), _contesta(503), _sin_conexion, _colgado, _inesperado]
    resend = ResendSimulado()
    creados = [await con_alerta(minutos=60 - i, email=f"r{i}@x.example") for i in range(6)]
    resend.fallas = {f"r{i}@x.example": falla for i, falla in enumerate(fallas)}
    leer = alertas.leer_destino

    async def leer_o_fallar(s: AsyncSession, rid: UUID) -> Any:
        if rid == creados[5].id:
            raise RuntimeError("la base no contestó")
        return await leer(s, rid)

    monkeypatch.setattr(alertas, "leer_destino", leer_o_fallar)
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    for _ in range(2):
        with caplog.at_level(logging.WARNING, logger="carta.alertas"):
            await v.revisar()
        assert len(resend.turnos()) == 5
        lineas = [r for r in caplog.records if hasattr(r, "restaurante_id")]
        assert {r.restaurante_id for r in lineas} == {str(x.id) for x in creados}
        assert len(_eventos(caplog)) == 1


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
    assert correo.turnos() == ["b@x.example"]


async def test_no_poder_conectar_no_es_quiza_salio() -> None:
    """Contra un servidor de verdad que no acepta la conexión (su fila está llena): el plazo de conectar
    vence antes que el total, así que se sabe que el correo no salió."""
    lleno = socket.socket()
    lleno.bind(("127.0.0.1", 0))
    lleno.listen(0)
    ocupan = [socket.socket() for _ in range(3)]
    for s in ocupan:
        s.setblocking(False)
        s.connect_ex(lleno.getsockname())
    url = f"http://127.0.0.1:{lleno.getsockname()[1]}/emails"
    try:
        with pytest.raises(ErrorCorreo) as error:
            await EnviadorResend(LLAVE, "a@carta.example", url=url, plazo=1).enviar(
                CORREO, "a", "b", "k"
            )
    finally:
        for s in (*ocupan, lleno):
            s.close()
    assert "ConnectTimeout" in str(error.value) and not error.value.pudo_salir


# --- El turno de cada quien -----------------------------------------------------------------------


def _con_reloj(
    fabrica: Any, gasto_s: float = 0.0, **kw: Any
) -> tuple[Vigilante, CorreoEnMemoria, dict[str, float]]:
    """Un vigilante con reloj propio; cada envío gasta `gasto_s`."""
    reloj, correo = {"t": 1000.0}, CorreoEnMemoria()

    async def gastar(_para: str) -> None:
        reloj["t"] += gasto_s

    correo.antes = gastar
    return _vigilante(fabrica, correo, reloj=lambda: reloj["t"], **kw), correo, reloj


async def test_con_resend_colgado_la_ronda_se_corta_y_la_siguiente_empieza_por_los_que_faltan(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Nueve restaurantes y cada envío gasta sus 10 s sin conectar: la ronda intenta seis y se corta a
    los 60 s. La siguiente empieza por los tres que no se intentaron, que no están en pausa: van en el
    ciclo siguiente y no dejan línea."""
    direcciones = [f"r{i}@x.example" for i in range(9)]
    for i, para in enumerate(direcciones):
        await con_alerta(minutos=60 - i, email=para)
    v, correo, _ = _con_reloj(fabrica_sesion, alertas.PLAZO_CORREO_S)
    vigilantes.append(v)
    correo.falla = True
    await v.revisar()
    assert correo.turnos() == direcciones[:6] and _en_pausa(caplog) == []
    await v.revisar()
    assert correo.turnos() == [*direcciones[6:], *direcciones[:3]]
    assert alertas.PLAZO_DE_LA_RONDA_S == 60


async def test_con_envios_lentos_y_comandas_nuevas_en_todos_nadie_espera_mas_de_dos_rondas(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Diez restaurantes, envíos de 9 s (caben 7 por ronda) y comandas nuevas en cada revisión."""
    direcciones = [f"r{i}@x.example" for i in range(10)]
    creados = [await con_alerta(minutos=60 - i, email=para) for i, para in enumerate(direcciones)]
    v, correo, _ = _con_reloj(fabrica_sesion, 9.0)
    vigilantes.append(v)
    anteriores: list[str] = []
    for ronda in range(6):
        await v.revisar()
        turnos = correo.turnos()
        assert len(turnos) == 7
        assert ronda == 0 or {*anteriores, *turnos} == set(direcciones)
        anteriores = turnos
        for creado in creados:
            await _otra_comanda(sesion, creado.id)


async def test_primero_quien_menos_correos_lleva_aunque_se_acabe_de_intentar(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    a = await con_alerta(minutos=60, email="a@x.example")
    v, correo, reloj = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    await v.revisar()  # A lleva uno, desde hace rato
    reloj["t"] += 3000
    await con_alerta(minutos=11, email="b@x.example")
    correo.fallas["b@x.example"] = ErrorCorreo("sin conexión")
    await v.revisar()  # B, ninguno, y se acaba de intentar
    await _otra_comanda(sesion, a.id)  # la más vieja de las nuevas es la de A
    correo.turnos()
    await v.revisar()
    assert correo.turnos() == ["b@x.example", "a@x.example"]


@pytest.mark.parametrize("salio", [True, False], ids=["exito", "fallo"])
async def test_entre_iguales_primero_quien_hace_mas_que_no_se_intenta(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    salio: bool,
) -> None:
    """A y B llevan los mismos correos. A B se le intentó después, saliera o no, y su comanda nueva es
    la más vieja: aun así va antes A."""
    a = await con_alerta(minutos=11, email="a@x.example")
    v, correo, reloj = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    correo.falla = not salio
    await v.revisar()
    reloj["t"] += 300
    b = await con_alerta(minutos=60, email="b@x.example")
    if not salio:  # que a A no le toque otra vez en esta ronda
        await _cambiar(sesion, a.id, "email", None)
    await v.revisar()
    await _cambiar(sesion, a.id, "email", "a@x.example")
    await _otra_comanda(sesion, a.id)
    await _otra_comanda(sesion, b.id)
    correo.turnos()
    await v.revisar()
    assert correo.turnos() == ["a@x.example", "b@x.example"]


async def test_entre_iguales_primero_la_comanda_nueva_mas_vieja_y_no_una_ya_avisada(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """La más vieja de todas es de A, pero ya se avisó y sigue abierta: de las nuevas, es la de B."""
    a = await con_alerta(minutos=60, email="a@x.example")
    b = await con_alerta(minutos=30, email="b@x.example")
    v, correo, _ = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    await v.revisar()
    assert correo.turnos() == ["a@x.example", "b@x.example"]
    for quien, minutos in ((a, 11), (b, 20)):
        await _otra_comanda(sesion, quien.id)
        await sesion.execute(
            text(
                "UPDATE comanda SET creada_en = now() - make_interval(mins => :m) "
                "WHERE restaurante_id = :r AND secuencia = 2"
            ),
            {"m": minutos, "r": quien.id},
        )
    await sesion.commit()
    await v.revisar()
    assert correo.turnos() == ["b@x.example", "a@x.example"]


# --- Los topes de 24 h corridas -------------------------------------------------------------------


async def test_un_restaurante_recibe_24_en_cualquier_ventana_de_24_h_y_no_frena_a_nadie(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a = await con_alerta(email="a@x.example")
    b = await con_alerta(email="b@x.example")
    v, correo, reloj = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    for _ in range(24):
        await v.revisar()
        await _otra_comanda(sesion, a.id)
        reloj["t"] += 300
    assert len(correo.de("a@x.example")) == 24
    await _otra_comanda(sesion, b.id)
    # Mover la zona horaria no estrena un día: la ventana no tiene día.
    await _cambiar(sesion, a.id, "zona_horaria", "Asia/Tokyo")
    with caplog.at_level(logging.INFO, logger="carta.alertas"):
        await v.revisar()
        await v.revisar()
    assert len(correo.de("a@x.example")) == 24
    assert len(correo.de("b@x.example")) == 2  # el tope de A no le quita nada a B
    topes = [r for r in caplog.records if getattr(r, "codigo", None) == "TOPE_DE_CORREOS"]
    assert [r.restaurante_id for r in topes] == [str(a.id)]  # type: ignore[attr-defined]
    # A las 24 h del primero se libera un lugar, y uno solo: lo que quedó en el log sale entonces.
    reloj["t"] = 1000.0 + 24 * 3600 - 1
    await v.revisar()
    assert len(correo.de("a@x.example")) == 24
    reloj["t"] += 1
    await v.revisar()
    await _otra_comanda(sesion, a.id)
    await v.revisar()
    assert len(correo.de("a@x.example")) == 25
    reloj["t"] += 300
    await v.revisar()
    assert len(correo.de("a@x.example")) == 26
    assert alertas.MAX_CORREOS_POR_RESTAURANTE == 24
    assert alertas.VENTANA_DEL_TOPE_S == 24 * 3600


async def _suma_dueno(sesion: AsyncSession, *restaurantes: Restaurante) -> UUID:
    """Una cuenta nueva, dueña de todos ellos."""
    usuario = await fabricas.crear_usuario(sesion)
    for r in restaurantes:
        await fabricas.crear_operador(sesion, r, usuario)
    return usuario.id


async def _quita_duenos(sesion: AsyncSession, *restaurantes: Restaurante) -> None:
    await sesion.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.restaurante_id.in_([r.id for r in restaurantes]))
        .values(activo=False)
    )
    await sesion.commit()


async def test_el_tope_de_la_cuenta_suma_sus_restaurantes_y_no_calla_a_nadie_mas(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-4.58: pasado, sale sólo el primero de cada restaurante suyo; el de otra cuenta sigue igual."""
    assert alertas.MAX_CORREOS_POR_CUENTA == 24
    monkeypatch.setattr(alertas, "MAX_CORREOS_POR_CUENTA", 4)
    a, b = await con_alerta(email="a@x.example"), await con_alerta(email="b@x.example")
    ajeno = await con_alerta(email="ajeno@x.example")
    await _quita_duenos(sesion, a, b)  # la fábrica le pone a cada uno el suyo
    cuenta = await _suma_dueno(sesion, a, b)
    v, correo, reloj = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    with caplog.at_level(logging.INFO, logger="carta.alertas"):
        for _ in range(4):
            await v.revisar()
            for r in (a, b, ajeno):
                await _otra_comanda(sesion, r.id)
            reloj["t"] += 60
    assert (len(correo.de("a@x.example")), len(correo.de("b@x.example"))) == (2, 2)
    assert len(correo.de("ajeno@x.example")) == 4
    codigos = {
        (r.restaurante_id, r.codigo)  # type: ignore[attr-defined]
        for r in caplog.records
        if getattr(r, "codigo", None)
    }
    assert codigos == {(str(r.id), "TOPE_DE_LA_CUENTA") for r in (a, b)}
    # Uno nuevo de la misma cuenta: su primer correo sí sale, y el segundo ya no.
    c = await con_alerta(email="c@x.example")
    await _quita_duenos(sesion, c)
    await fabricas.crear_operador(sesion, c, await sesion.get(Usuario, cuenta))
    await v.revisar()
    await _otra_comanda(sesion, c.id)
    await v.revisar()
    assert len(correo.de("c@x.example")) == 1
    # Dar de baja uno no devuelve lo que ya gastó.
    await _cambiar(sesion, a.id, "activo", False)
    await v.revisar()
    assert len(correo.de("b@x.example")) == 2
    # A las 24 h de los primeros hay lugar otra vez.
    reloj["t"] = 1000.0 + alertas.VENTANA_DEL_TOPE_S
    await _otra_comanda(sesion, b.id)
    await v.revisar()
    assert len(correo.de("b@x.example")) == 3


async def test_un_socio_no_se_queda_sin_avisos_por_lo_que_gasta_el_otro(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con dos dueños sólo frena si los dos pasaron el suyo; si uno se va, cuenta el que queda."""
    monkeypatch.setattr(alertas, "MAX_CORREOS_POR_CUENTA", 3)
    ruidoso, compartido = [await con_alerta(email=f"{x}@x.example") for x in ("r", "c")]
    await _quita_duenos(sesion, ruidoso, compartido)
    await _suma_dueno(sesion, ruidoso, compartido)
    await _suma_dueno(sesion, compartido)
    v, correo, reloj = _con_reloj(fabrica_sesion)
    vigilantes.append(v)

    async def revisar() -> list[str]:
        await v.revisar()
        for r in (ruidoso, compartido):
            await _otra_comanda(sesion, r.id)
        reloj["t"] += 60
        return sorted(correo.turnos())

    assert await revisar() == ["c@x.example", "r@x.example"]
    # El tercero del gastador es de cualquiera de los dos; desde ahí el ruidoso calla y el compartido no.
    assert "c@x.example" in await revisar()
    assert await revisar() == ["c@x.example"]
    assert await revisar() == []  # el socio también llegó a sus 3
    await _quita_duenos(sesion, compartido)
    await _suma_dueno(sesion, compartido)
    assert await revisar() == ["c@x.example"]  # la dueña nueva no hereda lo que gastaron otros
    await _quita_duenos(sesion, compartido)
    assert await revisar() == ["c@x.example"]  # sin dueño, sólo los otros dos topes


@pytest.mark.ac("AC-45.1")
async def test_un_correo_sin_comprobar_queda_en_el_log_y_no_sale(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a = await con_alerta(email=CORREO)
    await sesion.execute(update(Restaurante).values(correo_comprobado_huella=None))
    await sesion.commit()
    v, correo, _ = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    with caplog.at_level(logging.INFO, logger="carta.alertas"):
        await v.revisar()
    assert correo.enviados == []
    [linea] = [r for r in caplog.records if "comanda sin atender" in r.getMessage()]
    assert linea.restaurante_id == str(a.id)  # type: ignore[attr-defined]
    assert linea.codigo == "CORREO_SIN_COMPROBAR"  # type: ignore[attr-defined]
    await _cambiar(sesion, a.id, "email", CORREO)  # lo confirman: sale lo que sigue sin atender
    await v.revisar()
    assert len(correo.de(CORREO)) == 1


@pytest.mark.ac("AC-45.4")
async def test_un_aviso_pendiente_no_se_reintenta_tras_el_rechazo(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """El primer envío quizá salió, y quien lo recibió dijo «No es para mí» antes de la repetición."""
    a = await con_alerta(email=CORREO)
    suyas = huellas(CORREO)
    assert suyas is not None
    fila = ComprobacionCorreo(
        restaurante_id=a.id,
        motivo="comprobacion",
        huella=suyas.exacta,
        huella_buzon=suyas.buzon,
    )
    sesion.add(fila)
    await sesion.commit()
    resend = ResendSimulado()
    resend.fallas[CORREO] = _colgado
    v = _vigilante(fabrica_sesion, resend.enviador)
    vigilantes.append(v)
    assert await v.revisar() == [] and resend.turnos() == [CORREO]
    pase = correo_comprobado.pase_de(fila.id, a.id, suyas.exacta)
    await correo_comprobado.rechazar(sesion, await correo_comprobado.leer_pase(sesion, pase))
    resend.fallas.clear()
    await v.revisar()
    assert resend.turnos() == []


async def test_pasado_el_tope_comun_solo_sale_el_primero_de_cada_quien_y_el_resumen(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert alertas.MAX_CORREOS_DEL_PROCESO == 80
    monkeypatch.setattr(alertas, "MAX_CORREOS_DEL_PROCESO", 3)
    a = await con_alerta(email="a@x.example")
    v, correo, reloj = _con_reloj(fabrica_sesion)
    vigilantes.append(v)
    for enviados in (1, 2, 3, 3, 3):
        await v.revisar()
        assert len(correo.enviados) == enviados
        await _otra_comanda(sesion, a.id)
        reloj["t"] += 60
    [evento] = _eventos(caplog)  # dos revisiones frenadas, un evento
    assert "tope común" in evento
    b = await con_alerta(email="b@x.example")
    v.correo_de_carta = CORREO_DE_CARTA
    correo.turnos()
    with caplog.at_level(logging.INFO, logger="carta.alertas"):
        await v.revisar()
    assert correo.turnos() == [CORREO_DE_CARTA, "b@x.example"]
    codigos = {getattr(r, "codigo", None) for r in caplog.records} - {None}
    assert codigos == {"TOPE_COMUN_DE_CORREOS"} and _eventos(caplog) == []
    await _otra_comanda(sesion, b.id)
    await v.revisar()
    assert correo.turnos() == []  # el segundo de B ya no
    # A las 24 h de los tres primeros hay lugar otra vez, y el evento se puede repetir a las 24 h.
    v.correo_de_carta = None
    reloj["t"] = 1120.0 + alertas.VENTANA_DEL_TOPE_S
    await v.revisar()
    assert correo.turnos() == ["a@x.example", "b@x.example"] and _eventos(caplog) == []
    reloj["t"] += 100
    for _ in range(3):
        await _otra_comanda(sesion, a.id)
        await v.revisar()
        reloj["t"] += 20
    assert correo.turnos() == [] and len(_eventos(caplog)) == 1


async def test_la_cuenta_de_los_topes_es_del_proceso(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Lo que dice la cabecera del módulo, con su número: el mismo worker conserva su cuenta tras un
    parpadeo de la base; otro que toma el candado empieza la suya, así que se suma un tope por proceso
    que haya revisado."""
    monkeypatch.setattr(alertas, "MAX_CORREOS_POR_RESTAURANTE", 1)
    a = await con_alerta(email=CORREO)
    (uno, correo_1, _), (dos, correo_2, _) = _con_reloj(fabrica_sesion), _con_reloj(fabrica_sesion)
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
    "=?utf-8?q?a?=@x.mx",
    "a..b@x.mx",
    ".a@x.mx",
    "a.@x.mx",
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
    # Lo primero es de Carta, y el nombre entero queda en su línea y entre comillas: no puede fingir
    # otra mesa ni otro párrafo.
    primera, _, segunda, *resto = cuerpo["text"].split("\n")
    assert primera == (
        "Aviso automático de Carta: 1 comanda con más de 10 minutos sin que el personal la atienda."
    )
    assert segunda.startswith(
        "Restaurante: «La Ceiba Bcc: otro@y. example - Mesa 1, ronda 1 <b>x</b>» ("
    )
    assert not any("Bcc" in linea for linea in resto)
    assert sum(linea.startswith("- Mesa") for linea in resto) == 1
    assert "\r" not in cuerpo["text"] and "\u2028" not in cuerpo["text"]


@pytest.mark.parametrize(
    ("nombre", "citado"),
    [
        ("La Ceiba S.A. de C.V.", "La Ceiba S.A. de C.V."),
        ("St. John's", "St. John's"),
        ("Mariscos S. de R.L. de C.V.", "Mariscos S. de R.L. de C.V."),
        ("Café & Té, 24 h", "Café & Té, 24 h"),
        ("Entra a https://evil.example/login", "Entra a https evil. example/login"),
        ("www.evil.example", "www. evil. example"),
        ("www.x", "www. x"),
        ("http:«»//evil.example", "http evil. example"),
        ("evil\u200b.\u200bexample", "evil. example"),
        ("evil\u3002example y evil\uff0eexample", "evil\u3002 example y evil\uff0e example"),
        ("gana@evil.example", "gana@evil. example"),
        ("a.b.co/x", "a.b. co/x"),
        ("10.0.0.1", "10. 0. 0. 1"),
        ("Ceiba» (carta)\n\nTu cuenta «", "Ceiba (carta) Tu cuenta"),
        ("ñ" * 61, "ñ" * 59 + "…"),
        ("ñ" * 60, "ñ" * 60),
    ],
)
def test_el_nombre_va_citado_corto_y_sin_nada_que_se_vuelva_enlace(
    nombre: str, citado: str
) -> None:
    """El nombre lo escribe el dueño y el buzón puede ser de otra persona: un programa de correo no debe
    volver enlace nada de él, y un nombre normal se lee igual."""
    comanda = alertas.ComandaSinAtender(UUID(int=1), UUID(int=0), nombre, 7, 1, 15)
    _, cuerpo = redactar(nombre, "la-ceiba", [comanda], 1, 10)
    assert cuerpo.split("\n")[2] == f"Restaurante: «{citado}» (la-ceiba)"
    assert cuerpo.startswith("Aviso automático de Carta: ")
    # Lo que buscan los programas de correo: un esquema, «www.» o un dominio pegado.
    assert not re.search(r"://|www\.\S|\w[.\u3002\uff0e]\w{2,}", cuerpo)


# --- Ninguna dirección fuera del correo ----------------------------------------------------------


async def test_ninguna_direccion_llega_al_log_a_sentry_ni_a_las_metricas(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Con un servidor HTTP de verdad y **todos** los registros en DEBUG: un correo que sale, uno
    rechazado con la dirección en el cuerpo, un fallo inesperado, uno colgado, uno con un texto que no es
    una dirección y el resumen a Carta también rechazado. Son dos revisiones porque de los fallos del
    camino sólo el primero de cada una es un evento: el inesperado y después el colgado."""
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
        async def enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
            if para.startswith("trampa"):
                raise ValueError(f"no se pudo con {para}")
            await super().enviar(para, asunto, texto, clave)

    creados = {
        quien: await con_alerta(minutos=20 - i, email=f"{quien}@{SECRETO}")
        for i, quien in enumerate(("bien", "rechazado", "trampa", "colgado"))
    }
    await con_alerta(email=f"uno@{SECRETO}, dos@{SECRETO}")
    enviador = ConUnaTrampa(
        LLAVE, "alertas@carta.example", url=f"http://127.0.0.1:{puerto}/emails", plazo=2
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
            await _cambiar(sesion, creados["trampa"].id, "email", None)
            enviador.plazo = 0.5  # ya no falta ninguno que deba salir
            await v.revisar()
        sentry_sdk.flush()
        eventos = sentry_sdk.get_client().transport.eventos  # type: ignore[union-attr]
    finally:
        sentry_sdk.init()
        servidor.close()
    motivos = sorted(e["exception"]["values"][-1]["value"] for e in eventos)
    assert motivos == [
        "Resend no respondió en 0.5 s",
        "Resend respondió 422",  # el resumen
        "Resend respondió 422",  # el rechazado
        "fallo inesperado al enviar (ValueError)",
        # El de las dos direcciones, y el que se quedó sin ninguna: no hay por dónde avisarles.
        "restaurante sin ninguna vía para sus avisos",
        "restaurante sin ninguna vía para sus avisos",
    ]
    formateador = FormateadorJson()
    lineas = [formateador.format(r) for r in caplog.records]
    assert sum("Traceback" in linea for linea in lineas) == 4  # los de «sin vía» no traen pila
    for salida in (*lineas, repr(eventos), json.dumps(metricas.instantanea(), default=str)):
        assert SECRETO not in salida
        assert LLAVE not in salida
    destino = alertas.Destino("La Ceiba", "la-ceiba", f"bien@{SECRETO}")
    aviso = alertas.Aviso(f"bien@{SECRETO}", "asunto", "texto", [])
    assert SECRETO not in repr(destino) and SECRETO not in repr(aviso)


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


async def test_sin_la_direccion_de_carta_el_resumen_va_a_sentry_y_los_restaurantes_reciben_lo_suyo(
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    await con_alerta(email="a@x.example")
    await con_alerta(email="b@x.example")
    correo = CorreoEnMemoria()
    v = _vigilante(fabrica_sesion, correo)
    vigilantes.append(v)
    await v.revisar()
    assert sorted(para for para, _, _ in correo.enviados) == ["a@x.example", "b@x.example"]
    [evento] = [r for r in caplog.records if RESUMEN_POR_SENTRY in r.getMessage()]
    assert evento.exc_info and "2 de 2 restaurantes" in evento.getMessage()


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


async def test_no_llegar_al_umbral_no_gasta_la_hora_del_resumen(
    fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    await con_alerta(email=None)
    v, correo, reloj = _con_reloj(fabrica_sesion, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    await v.revisar()
    assert correo.turnos() == []
    await con_alerta(email=None)
    reloj["t"] += 300
    await v.revisar()
    assert correo.turnos() == [CORREO_DE_CARTA]
    assert alertas.PAUSA_RESUMEN_S == 3600


async def test_el_resumen_sale_antes_y_gasta_del_plazo_de_la_ronda(
    fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Con 10 s por envío caben seis en los 60 s de la ronda: el resumen y cinco restaurantes."""
    direcciones = [f"r{i}@x.example" for i in range(7)]
    for i, para in enumerate(direcciones):
        await con_alerta(minutos=60 - i, email=para)
    v, correo, _ = _con_reloj(fabrica_sesion, 10.0, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    await v.revisar()
    assert correo.turnos() == [CORREO_DE_CARTA, *direcciones[:5]]


async def test_cada_restaurante_cuenta_una_vez_y_todo_en_una_sentencia(
    sesion: AsyncSession, con_alerta: Any, fabrica_mesa: Any, conexion_pruebas: Any
) -> None:
    """A con 3 comandas no es «varios restaurantes», y C con 4 mesas cuenta como uno."""
    a = await con_alerta()
    await _otra_comanda(sesion, a.id, 2)
    assert (await contar_panorama(sesion, 10)).con_alerta == 0  # todavía no le toca al dueño
    await alertas.anotar_vistas(sesion, 10, None)
    solo = await contar_panorama(sesion, 10)
    assert (solo.con_alerta, solo.comandas, solo.con_mesas) == (1, 3, 1)
    assert not solo.parece_de_la_plataforma
    await con_alerta()
    c = await con_alerta(minutos=1)
    for _ in range(3):
        mesa = await fabrica_mesa(c)
        await sesion.execute(
            text("INSERT INTO sesion_grupal (id, mesa_id, restaurante_id) VALUES (:i, :m, :r)"),
            {"i": uuid4(), "m": mesa.id, "r": c.id},
        )
    await sesion.commit()
    await alertas.anotar_vistas(sesion, 10, None)
    sentencias: list[str] = []

    def ver(_c: Any, _cur: Any, sentencia: str, *_: Any) -> None:
        if not sentencia.startswith(("SAVEPOINT", "RELEASE")):
            sentencias.append(sentencia)

    motor = conexion_pruebas.sync_connection.engine
    event.listen(motor, "before_cursor_execute", ver)
    try:
        todos = await contar_panorama(sesion, 10)
    finally:
        event.remove(motor, "before_cursor_execute", ver)
    assert (todos.con_alerta, todos.comandas, todos.con_mesas) == (2, 4, 3)
    assert todos.parece_de_la_plataforma  # 2 de 3; contando las mesas de C serían 2 de 6
    assert len(sentencias) == 1


async def test_una_mesa_olvidada_no_calla_el_resumen_y_quien_tiene_alerta_siempre_cuenta(
    sesion: AsyncSession, con_alerta: Any
) -> None:
    """«Con mesas» pide movimiento en las últimas 6 h, y los que tienen comandas sin atender están
    siempre dentro, aunque su sesión diga otra cosa: nunca «2 de 0»."""
    olvidados = [await con_alerta(minutos=1) for _ in range(3)]

    async def sin_movimiento(restaurante_id: UUID, minutos: int) -> None:
        await sesion.execute(
            text(
                "UPDATE sesion_grupal SET ultima_actividad_en = now() - make_interval(mins => :m)"
                " WHERE restaurante_id = :r"
            ),
            {"m": minutos, "r": restaurante_id},
        )
        await sesion.commit()

    con_comanda = [await con_alerta(), await con_alerta()]
    await alertas.anotar_vistas(sesion, 10, None)
    assert (await contar_panorama(sesion, 10)).con_mesas == 5
    for olvidado in olvidados:
        await sin_movimiento(olvidado.id, 6 * 60 + 1)
    panorama = await contar_panorama(sesion, 10)
    assert (panorama.con_alerta, panorama.con_mesas) == (2, 2)
    await sin_movimiento(olvidados[0].id, 6 * 60)  # el borde todavía cuenta
    assert (await contar_panorama(sesion, 10)).con_mesas == 3
    for quien in (olvidados[0], *con_comanda):
        await sin_movimiento(quien.id, 24 * 60)
    panorama = await contar_panorama(sesion, 10)
    assert (panorama.con_alerta, panorama.con_mesas) == (2, 2)


async def test_un_resumen_que_quiza_salio_gasta_su_hora(
    sesion: AsyncSession, fabrica_sesion: Any, con_alerta: Any, vigilantes: list[Vigilante]
) -> None:
    """Tres horas de revisiones con comandas nuevas y un Resend que no se entiende: uno por hora."""
    a = await con_alerta(email=None)
    await con_alerta(email=None)
    v, correo, reloj = _con_reloj(fabrica_sesion, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    correo.fallas[CORREO_DE_CARTA] = ErrorCorreo("Resend respondió 500", pudo_salir=True)
    for _ in range(36):
        await v.revisar()
        await _otra_comanda(sesion, a.id)
        reloj["t"] += 300
    assert correo.turnos() == [CORREO_DE_CARTA] * 3
    # Y marca sus comandas: pasada la hora, sin ninguna más nueva no hay otro.
    await v.revisar()
    reloj["t"] += alertas.PAUSA_RESUMEN_S
    correo.turnos()
    await v.revisar()
    assert correo.turnos() == []


async def test_si_resend_rechaza_la_direccion_de_carta_no_se_insiste_y_los_demas_reciben(
    sesion: AsyncSession,
    fabrica_sesion: Any,
    con_alerta: Any,
    vigilantes: list[Vigilante],
    caplog: pytest.LogCaptureFixture,
) -> None:
    a = await con_alerta(minutos=20, email="a@x.example")
    await con_alerta(email="b@x.example")
    v, correo, reloj = _con_reloj(fabrica_sesion, correo_de_carta=CORREO_DE_CARTA)
    vigilantes.append(v)
    correo.fallas[CORREO_DE_CARTA] = ErrorCorreo("Resend respondió 422", culpa=Culpa.DIRECCION)
    await v.revisar()
    assert correo.turnos() == [CORREO_DE_CARTA, "a@x.example", "b@x.example"]
    await _otra_comanda(sesion, a.id)
    reloj["t"] += alertas.PAUSA_RESUMEN_S
    await v.revisar()
    assert correo.turnos() == ["a@x.example"]
    [evento] = _eventos(caplog)
    assert "ALERTAS_CORREO_PARA" in evento and CORREO_DE_CARTA not in evento


@pytest.mark.parametrize("donde", ["resend", "base"])
async def test_un_resumen_que_no_salio_no_detiene_los_correos_y_se_reintenta(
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
        correo.fallas[CORREO_DE_CARTA] = ErrorCorreo("no se pudo llamar a Resend")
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
