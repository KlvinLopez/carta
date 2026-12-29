"""T-4.94: una conexión con la base que muere sin avisar no deja mudo al worker.

Todas pasan por un cable (`tests/cable_pruebas.py`) que se rompe sin cerrar nada, con el motor de la
aplicación y plazos cortos. Cada una comprueba que la conexión estaba muerta y que la aplicación todavía
la creía abierta: si no, no se probó nada. Con la red que se traga los paquetes de verdad (`iptables`),
que pide ser root: `tests/red/test_red_que_se_traga_los_paquetes.py`, a mano.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import Any
from uuid import uuid4

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.core import idempotencia
from app.core.errores import sqlstate_de
from app.db import get_db_session
from app.db.conexion import ConexionConPlazo
from app.db.database import crear_motor
from app.main import app
from tests import fabricas
from tests.avisos_pruebas import MesaConfirmada, cliente_confirmado, con_cookie, entrar, esperar
from tests.cable_pruebas import Cable, cable_a
from tests.motor_pruebas import PLAZOS_CORTOS, TOPE_S, leer, llenar, motor_por


@pytest.fixture
async def cable(esquema_migrado: str) -> AsyncIterator[Cable]:
    async with cable_a(esquema_migrado) as cable:
        yield cable


@pytest.fixture
async def mesa_confirmada(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
    """Se pide **antes** que el cable: así él se suelta primero, y una conexión muerta con la mesa tomada no
    deja esperando a quien la borra."""
    mesa = await MesaConfirmada.crear()
    yield mesa
    await mesa.borrar()


@asynccontextmanager
async def app_por(motor: AsyncEngine) -> AsyncIterator[AsyncClient]:
    """La aplicación con sus sesiones por el cable. Lo que ponen los ayudantes (aparato, llave) va por
    la base de siempre."""
    http = await cliente_confirmado()
    fabrica = async_sessionmaker(motor, expire_on_commit=False)

    async def sesion_por_el_cable() -> AsyncIterator[Any]:
        async with fabrica() as sesion:
            yield sesion

    app.dependency_overrides[get_db_session] = sesion_por_el_cable
    try:
        async with http:
            yield http
    finally:
        app.dependency_overrides.pop(get_db_session, None)


# --- los tres momentos ----------------------------------------------------------------------------


@pytest.mark.ac("AC-40.2")
async def test_muere_guardada_en_el_pool_y_quien_llega_se_lleva_otra(cable: Cable) -> None:
    async with motor_por(cable) as motor:
        await llenar(motor, 5)
        assert cable.matar() == 5 == cable.muertos
        antes = len(cable.tubos)
        leido = await asyncio.wait_for(asyncio.gather(*[leer(motor) for _ in range(5)]), TOPE_S)
        assert leido == [1] * 5
        assert len(cable.tubos) - antes <= 5  # una por cada una que se fue
        await esperar(lambda: cable.muertos == 0)


@pytest.mark.ac("AC-40.2")
async def test_que_murio_en_el_pool_se_nota_con_el_plazo_corto(cable: Cable) -> None:
    """La comprobación del pool empieza con un `BEGIN`: con el plazo de una sentencia, `/ready` daría 503."""
    plazos = replace(PLAZOS_CORTOS, sentencia_s=TOPE_S * 3, sentencia_base_s=TOPE_S * 3 - 1)
    async with motor_por(cable, plazos=plazos) as motor:
        await llenar(motor, 1)
        assert cable.matar() == 1 == cable.muertos
        assert await asyncio.wait_for(leer(motor), TOPE_S / 2) == 1


async def test_tras_un_silencio_nadie_se_despide_de_las_muertas(
    cable: Cable, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El pool las cierra una por petición, y cada despedida sería esperar un plazo entero."""
    despedidas = 0
    cerrar = asyncpg.Connection.close

    async def anotar(conexion: asyncpg.Connection, **kwargs: Any) -> None:
        nonlocal despedidas
        despedidas += 1
        await cerrar(conexion, **kwargs)

    monkeypatch.setattr(asyncpg.Connection, "close", anotar)
    async with motor_por(cable) as motor:
        await llenar(motor, 5)
        assert cable.matar() == 5 == cable.muertos
        for _ in range(5):
            assert await asyncio.wait_for(leer(motor), TOPE_S) == 1
        await esperar(lambda: cable.muertos == 0)
        assert despedidas == 0
    assert despedidas >= 1  # de las sanas sí: la prueba las ve


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("momento", ["al-prepararla", "corriendo"])
async def test_muere_a_mitad_de_una_sentencia_y_no_vuelve_al_pool(
    cable: Cable, momento: str
) -> None:
    async with motor_por(cable, pool=1, de_mas=0) as motor:
        if momento == "al-prepararla":
            cable.matar_al_ver(b"pg_sleep", llega=True)
        lectura = asyncio.create_task(leer(motor, "SELECT pg_sleep(0.4)"))
        if momento == "corriendo":
            await asyncio.sleep(0.2)
            assert cable.matar(la_base_se_entera=False) == 1
        with pytest.raises(DBAPIError) as error:
            await asyncio.wait_for(lectura, TOPE_S)
        assert len(cable.tubos) == 1 and cable.tubos[0].muerto
        assert error.value.connection_invalidated
        # Con una sola en el pool: si la muerta hubiera vuelto, ésta se la llevaría.
        assert await asyncio.wait_for(leer(motor), TOPE_S) == 1
        await esperar(lambda: cable.muertos == 0)


async def _confirmar(http: AsyncClient, token: str, clave: str) -> Any:
    return await asyncio.wait_for(
        http.post(
            "/api/v1/p/orden/confirmar", headers={**con_cookie(token), "Idempotency-Key": clave}
        ),
        TOPE_S * 2,
    )


async def _con_un_platillo(http: AsyncClient, mesa: MesaConfirmada) -> str:
    from app.db import async_session
    from app.db.models import Restaurante

    async with async_session() as sesion:
        restaurante = await sesion.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        categoria = await fabricas.crear_categoria(sesion, restaurante)
        platillo = (await fabricas.crear_platillo(sesion, restaurante, categoria)).id
    token = await entrar(http, mesa.codigo)
    agregado = await http.post(
        "/api/v1/p/orden/items",
        headers=con_cookie(token),
        json={"platillo_id": str(platillo), "cantidad": 1},
    )
    assert agregado.status_code == 201, agregado.text
    return token


async def _comandas(mesa: MesaConfirmada) -> int:
    from app.db import async_session

    async with async_session() as sesion:
        cuantas = await sesion.scalar(
            text(
                "SELECT count(*) FROM comanda c JOIN sesion_grupal g ON g.id = c.sesion_id "
                "WHERE g.restaurante_id = :r"
            ),
            {"r": mesa.restaurante},
        )
    return int(cuantas or 0)


@pytest.mark.ac("AC-40.5")
@pytest.mark.parametrize("llego", [True, False], ids=["la-base-confirmo", "la-base-no-lo-supo"])
async def test_muere_al_confirmar_y_el_telefono_repite_con_su_clave(
    mesa_confirmada: MesaConfirmada, cable: Cable, caplog: pytest.LogCaptureFixture, llego: bool
) -> None:
    """Quien no sabe si confirmó no dice «no se hizo»: 500, y la misma clave da la misma comanda."""
    async with motor_por(cable) as motor, app_por(motor) as http:
        token = await _con_un_platillo(http, mesa_confirmada)
        clave = f"muere-{uuid4().hex}"
        cable.matar_al_ver(b"COMMIT;", llega=llego)
        with caplog.at_level(logging.WARNING):
            respuesta = await _confirmar(http, token, clave)
        assert cable.vistos == 1
        # Ni 503 ni `SERVICIO_OCUPADO`: el panel del dueño los lee como «no se hizo» (`noSeAplico`,
        # `armazon/bajas.ts`). Ni `Retry-After`: que nada la repita sola.
        assert respuesta.status_code == 500, respuesta.text
        error = respuesta.json()["error"]
        assert error["codigo"] == "BASE_NO_DISPONIBLE" and error["detalles"] == {}
        assert "retry-after" not in respuesta.headers
        assert not [no for no in ("no se", "no pudimos") if no in error["mensaje"].lower()]
        assert await _comandas(mesa_confirmada) == int(llego)

        # La base que no lo supo se queda con la mesa tomada hasta que su propio plazo la suelta.
        limite = time.monotonic() + TOPE_S
        while (otra := await _confirmar(http, token, clave)).status_code >= 500:
            assert not llego and time.monotonic() < limite, otra.text
        assert otra.status_code == 200, otra.text
        assert await _comandas(mesa_confirmada) == 1
        repetida = await _confirmar(http, token, clave)
        assert (repetida.status_code, repetida.json()) == (200, otra.json())
        assert await _comandas(mesa_confirmada) == 1


# --- lo que queda del lado de la base -------------------------------------------------------------


@pytest.mark.ac("AC-40.5")
async def test_la_base_suelta_el_candado_de_quien_murio_con_la_mesa_tomada(
    mesa_confirmada: MesaConfirmada, cable: Cable, url_bd: str
) -> None:
    mesa_id = mesa_confirmada.mesas[0][0]
    otra = await asyncpg.connect(url_bd.replace("+asyncpg", ""))
    try:
        async with motor_por(cable) as motor, motor.connect() as conexion:
            await conexion.execute(
                text("SELECT 1 FROM mesa WHERE id = :m FOR UPDATE"), {"m": mesa_id}
            )
            await otra.execute("SET lock_timeout = '50ms'")
            tomada = "SELECT 1 FROM mesa WHERE id = $1 FOR UPDATE"
            cable.matar(la_base_se_entera=False)
            with pytest.raises(asyncpg.LockNotAvailableError):
                await otra.fetchval(tomada, mesa_id)
            assert cable.muertos == 1
            await otra.execute(f"SET lock_timeout = '{TOPE_S}s'")
            assert await asyncio.wait_for(otra.fetchval(tomada, mesa_id), TOPE_S * 2) == 1
            await conexion.invalidate()
    finally:
        await otra.close()


@pytest.mark.ac("AC-40.5")
async def test_quien_calla_con_la_mesa_tomada_no_sabe_si_quedo_y_el_registro_dice_por_que(
    mesa_confirmada: MesaConfirmada,
    cable: Cable,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Un worker sano que se queda pensando con la transacción abierta: la base también lo corta."""
    guardar = idempotencia.guardar
    callar = PLAZOS_CORTOS.transaccion_quieta_s * 1.5

    async def guardar_y_callar(*args: Any, **kwargs: Any) -> Any:
        guardado = await guardar(*args, **kwargs)
        await asyncio.sleep(callar)
        return guardado

    async with motor_por(cable, pool=1, de_mas=0) as motor, app_por(motor) as http:
        token = await _con_un_platillo(http, mesa_confirmada)
        clave = f"calla-{uuid4().hex}"
        antes = await leer(motor, "SELECT pg_backend_pid()")
        with monkeypatch.context() as parche, caplog.at_level(logging.WARNING):
            parche.setattr(idempotencia, "guardar", guardar_y_callar)
            respuesta = await _confirmar(http, token, clave)
        assert respuesta.status_code == 500, respuesta.text
        assert respuesta.json()["error"]["codigo"] == "BASE_NO_DISPONIBLE"
        causa = "la base cortó una transacción que llevaba"
        assert len([r for r in caplog.records if r.getMessage().startswith(causa)]) == 1
        assert await _comandas(mesa_confirmada) == 0

        assert await leer(motor, "SELECT pg_backend_pid()") != antes  # no volvió al pool
        otra = await _confirmar(http, token, clave)
        assert otra.status_code == 200, otra.text
        assert await _comandas(mesa_confirmada) == 1


# --- con la base parada ----------------------------------------------------------------------------


@pytest.mark.ac("AC-40.5")
async def test_con_la_base_parada_no_se_amontonan_conexiones(cable: Cable) -> None:
    """Una parada de varias veces cada plazo. Todos fallan pronto, y PostgreSQL se encuentra al volver
    pocas: con una por intento serían tantas como `fallos`."""
    async with motor_por(cable) as motor:
        await llenar(motor, 5)
        antes = len(cable.tubos)
        cable.callar()
        empezo = time.monotonic()
        fin = empezo + 8 * PLAZOS_CORTOS.conectar_s
        fallos = 0

        async def insistir() -> None:
            nonlocal fallos
            while time.monotonic() < fin:
                with pytest.raises((DBAPIError, asyncpg.PostgresError)):
                    await asyncio.wait_for(leer(motor), TOPE_S)
                fallos += 1

        await asyncio.gather(*[insistir() for _ in range(10)])
        nuevas = len(cable.tubos) - antes
        parada = time.monotonic() - empezo
        assert fallos >= 50  # insistieron de verdad
        # Las 5 que ya iban en camino cuando se supo, y después una prueba tras otra.
        assert 7 <= nuevas <= 5 + parada / PLAZOS_CORTOS.conectar_s + 1
        assert cable.abiertas <= 1

        cable.volver()
        assert (
            await asyncio.wait_for(asyncio.gather(*[leer(motor) for _ in range(10)]), TOPE_S)
            == [1] * 10
        )


async def test_si_ya_estaba_parada_al_abrir_la_primera_tambien_prueba_uno(cable: Cable) -> None:
    """Un worker que arranca con la base parada: nada en el pool que diga que la base calla."""
    async with motor_por(cable) as motor:
        cable.callar()
        for abren in (5, 1):
            antes = len(cable.tubos)
            leidas = [leer(motor) for _ in range(5)]
            fallos = await asyncio.wait_for(asyncio.gather(*leidas, return_exceptions=True), TOPE_S)
            assert all(isinstance(f, DBAPIError) for f in fallos)
            assert len(cable.tubos) - antes == abren


async def test_si_quien_prueba_se_va_prueba_el_siguiente(cable: Cable) -> None:
    async with motor_por(cable) as motor:
        await llenar(motor, 1)
        cable.callar()
        with pytest.raises(DBAPIError):
            await asyncio.wait_for(leer(motor), TOPE_S)
        prueba = asyncio.create_task(leer(motor))
        antes = len(cable.tubos)
        await esperar(lambda: len(cable.tubos) == antes + 1)
        espera = asyncio.create_task(leer(motor))
        await asyncio.sleep(0.05)
        assert len(cable.tubos) == antes + 1  # espera a la primera
        cable.volver()
        cable.callado = True  # vuelve sólo para las de ahora: la primera ya no la quiere nadie
        prueba.cancel()
        cable.callado = False
        assert await asyncio.wait_for(espera, TOPE_S) == 1


async def test_que_la_base_rechace_no_es_un_silencio(cable: Cable) -> None:
    """Un servidor que se reinicia contesta «no» al instante: nadie hace fila detrás de nadie."""
    url_que_no_es = cable.url.rsplit("/", 1)[0] + "/carta_test_que_no_existe"
    motor = crear_motor(url_que_no_es, pool=5, de_mas=5, plazos=PLAZOS_CORTOS)
    fallos = await asyncio.wait_for(
        asyncio.gather(*[leer(motor) for _ in range(5)], return_exceptions=True), TOPE_S
    )
    assert {sqlstate_de(f) for f in fallos if isinstance(f, DBAPIError)} == {"3D000"}
    assert len(cable.tubos) == 5


# --- lo que el plazo no corta -----------------------------------------------------------------------


async def test_lo_que_tarda_lo_corta_la_base_y_la_conexion_se_queda(cable: Cable) -> None:
    """Una base viva siempre contesta antes que el plazo del worker: por eso quien no contesta no es
    lento."""
    async with motor_por(cable, pool=1, de_mas=0) as motor:
        pid = await leer(motor, "SELECT pg_backend_pid()")
        with pytest.raises(DBAPIError) as error:
            await asyncio.wait_for(leer(motor, "SELECT pg_sleep(30)"), TOPE_S)
        assert sqlstate_de(error.value) == "57014" and not error.value.connection_invalidated
        assert await leer(motor, "SELECT pg_backend_pid()") == pid


async def test_lo_lento_que_cabe_en_el_plazo_no_se_corta(cable: Cable) -> None:
    async with motor_por(cable, pool=1, de_mas=0) as motor:
        lento = PLAZOS_CORTOS.instante_s * 2  # más que el plazo corto, menos que el de la base
        assert lento < PLAZOS_CORTOS.sentencia_base_s
        assert await leer(motor, f"SELECT pg_sleep({lento}) IS NOT NULL") is True
        assert len(cable.tubos) == 1


async def test_un_worker_atascado_no_mata_conexiones_sanas(esquema_migrado: str) -> None:
    """El reloj vence en la misma vuelta del bucle en que llega la respuesta: gana la respuesta. Directo a
    la base, porque el cable vive en este mismo bucle y se atascaría con él."""
    motor = crear_motor(esquema_migrado, pool=1, de_mas=0, plazos=PLAZOS_CORTOS)
    try:
        async with motor.connect() as conexion:
            await conexion.execute(text("SELECT 1"))
            cruda = (await conexion.get_raw_connection()).driver_connection
            assert isinstance(cruda, ConexionConPlazo)
            deshacer = asyncio.create_task(conexion.rollback())
            await asyncio.sleep(0)
            assert cruda._viaje is not None  # ya salió, y nadie ha leído la respuesta
            time.sleep(PLAZOS_CORTOS.instante_s * 1.5)
            await asyncio.wait_for(deshacer, TOPE_S)
            assert not cruda.is_closed()
    finally:
        await motor.dispose()


async def test_un_worker_atascado_si_suelta_la_que_no_contesto_nunca(cable: Cable) -> None:
    """La otra mitad: haberse atascado no perdona a una muerta."""
    async with motor_por(cable, pool=1, de_mas=0) as motor, motor.connect() as conexion:
        await conexion.execute(text("SELECT 1"))
        cable.callar()
        lectura = asyncio.create_task(conexion.execute(text("SELECT 1")))
        for _ in range(3):
            await asyncio.sleep(0)
        time.sleep(PLAZOS_CORTOS.sentencia_s * 1.2)
        with pytest.raises(DBAPIError) as error:
            await asyncio.wait_for(lectura, TOPE_S)
        assert error.value.connection_invalidated


# --- una alarma por conexión, y no por viaje (sus reglas: tests/unit/test_alarma_de_la_conexion.py) ---


async def test_la_alarma_de_una_sentencia_no_retrasa_la_de_lo_que_se_contesta_al_instante(
    cable: Cable,
) -> None:
    """La del `BEGIN` suena a mitad de la sentencia y se pone para dentro de `sentencia_s`; el `ROLLBACK`
    vence mucho antes. Sin el plazo de la base para quien calla, que cerraría la conexión por su lado."""
    plazos = replace(PLAZOS_CORTOS, sentencia_s=TOPE_S * 3, transaccion_quieta_s=TOPE_S * 3)
    async with motor_por(cable, pool=1, de_mas=0, plazos=plazos) as motor:
        async with motor.connect() as conexion:
            await conexion.execute(text(f"SELECT pg_sleep({plazos.instante_s * 1.5})"))
            cable.callar()
            with pytest.raises(DBAPIError):
                await asyncio.wait_for(conexion.rollback(), TOPE_S)


async def test_al_cerrar_la_conexion_no_queda_ninguna_alarma(cable: Cable) -> None:
    plazos = replace(PLAZOS_CORTOS, instante_s=TOPE_S * 3, sentencia_s=TOPE_S * 3)
    async with motor_por(cable, pool=1, de_mas=0, plazos=plazos) as motor:
        for soltarla in (False, True):
            async with motor.connect() as conexion:
                await conexion.execute(text("SELECT 1"))
                cruda = (await conexion.get_raw_connection()).driver_connection
                assert isinstance(cruda, ConexionConPlazo) and cruda._alarma is not None
                if soltarla:
                    await conexion.invalidate()
            await motor.dispose()
            async with asyncio.timeout(TOPE_S):
                while cruda._alarma is not None:
                    await asyncio.sleep(0.01)


async def test_una_transaccion_que_calla_media_vez_su_plazo_se_anota_y_sigue(
    cable: Cable, caplog: pytest.LogCaptureFixture
) -> None:
    """Así se sabe que el plazo se queda corto antes de que corte nada (02 §10.4)."""
    plazos = replace(PLAZOS_CORTOS, transaccion_quieta_s=4.0)
    dice = "una transacción pasó"
    async with motor_por(cable, pool=1, de_mas=0, plazos=plazos) as motor:
        with caplog.at_level(logging.WARNING):
            async with motor.connect() as conexion:
                await conexion.execute(text("SELECT 1"))
                await conexion.execute(text("SELECT 1"))
                assert not [r for r in caplog.records if r.getMessage().startswith(dice)]
                await asyncio.sleep(plazos.transaccion_quieta_s * 0.55)
                await conexion.execute(text("SELECT 1"))
                await conexion.commit()
                # Callar sin transacción, con la conexión en la mano, no retiene nada.
                await asyncio.sleep(plazos.transaccion_quieta_s * 0.55)
                await conexion.execute(text("SELECT 1"))
        assert len([r for r in caplog.records if r.getMessage().startswith(dice)]) == 1


# --- todo lo que SQLAlchemy hace con una conexión ----------------------------------------------------


@pytest.mark.parametrize(
    "hacer",
    ["conectar", "sentencia", "por-filas", "en-lote", "confirmar", "deshacer", "punto", "cerrar"],
)
async def test_nada_espera_sin_plazo(cable: Cable, hacer: str) -> None:
    """La base se calla justo antes de cada cosa."""
    async with motor_por(cable, pool=1, de_mas=0) as motor:
        if hacer == "conectar":
            cable.callar()
            with pytest.raises(DBAPIError):
                await asyncio.wait_for(leer(motor), TOPE_S)
            return
        conexion = await motor.connect()
        await conexion.execute(text("CREATE TEMP TABLE prueba (n int)"))
        cable.callar()
        filas = [{"n": n} for n in range(3)]
        pasos = {
            "sentencia": lambda: conexion.execute(text("SELECT 1")),
            "por-filas": lambda: conexion.execute(text("INSERT INTO prueba VALUES (:n)"), filas),
            "en-lote": lambda: conexion.exec_driver_sql(
                "INSERT INTO prueba VALUES ($1)", [(1,), (2,)]
            ),
            "confirmar": conexion.commit,
            "deshacer": conexion.rollback,
            "punto": conexion.begin_nested,
            "cerrar": conexion.close,
        }
        with pytest.raises(DBAPIError) as error:
            await asyncio.wait_for(pasos[hacer](), TOPE_S)
        assert error.value.connection_invalidated
        await asyncio.wait_for(conexion.close(), TOPE_S)
        await esperar(lambda: cable.abiertas == 0)


async def test_la_que_sobra_se_suelta_aunque_no_conteste_a_la_despedida(cable: Cable) -> None:
    """Con el pool lleno, SQLAlchemy cierra la que sobra sin decir cuánto esperar, y esperaba siempre."""
    async with motor_por(cable, pool=1, de_mas=1) as motor:
        cabe, sobra = await motor.connect(), await motor.connect()
        for conexion in (cabe, sobra):
            await conexion.execute(text("SELECT 1"))
            await conexion.commit()  # así lo único que falta por mandar es la despedida
        await cabe.close()
        assert cable.abiertas == 2
        cable.callar()
        await asyncio.wait_for(sobra.close(), TOPE_S)
        await esperar(lambda: cable.abiertas == 1)


def test_no_hay_otra_manera_de_usar_la_conexion() -> None:
    """Lo que el dialecto de SQLAlchemy le pide a la conexión de asyncpg, leído de su código. Si una
    versión nueva pide otra cosa, aquí se decide su plazo."""
    import re
    from pathlib import Path

    import sqlalchemy.dialects.postgresql.asyncpg as dialecto

    codigo = Path(dialecto.__file__).read_text(encoding="utf-8")
    pide = set(
        re.findall(r"(?<!\w)(?:self\.|connection\.|asyncpg)_connection\.([a-z_]+)\(", codigo)
    )
    sin_red = {"is_closed", "transaction", "terminate"}  # `transaction` usa `execute`
    propios = {nombre for nombre in vars(ConexionConPlazo) if not nombre.startswith("_")}
    assert len(pide) >= 6
    assert pide - sin_red - propios == set()


# --- /ready -------------------------------------------------------------------------------------------


async def test_ready_cambia_las_muertas_y_solo_se_queja_de_una_base_parada(cable: Cable) -> None:
    async with motor_por(cable) as motor, app_por(motor) as http:
        assert (await http.get("/ready")).json() == {"db": "ok"}
        assert cable.matar() == 1
        assert (await asyncio.wait_for(http.get("/ready"), TOPE_S)).json() == {"db": "ok"}
        cable.callar()
        respuesta = await asyncio.wait_for(http.get("/ready"), TOPE_S)
        assert respuesta.status_code == 503
        assert respuesta.json()["error"]["codigo"] == "BASE_NO_DISPONIBLE"
