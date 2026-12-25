"""T-3.20: la escucha de avisos de un worker (`app.services.avisos`, ADR-018).

En proceso, sobre la base de pruebas y con datos **confirmados** (`tests/avisos_pruebas.py`):
el `NOTIFY` del disparador de T-3.0 sólo sale al confirmar. Se prueba la escucha (recibe,
ignora lo que no es un UUID, se recupera si la matan, baja la memoria a 2 s mientras está caída
y `/ready` da 503 pasados 15 s), el reparto de los avisos al recuperarla y la memoria de 60 s
frente a una lectura que empezó antes de una escritura.
"""

from __future__ import annotations

import asyncio
import gc
import logging
import secrets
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


async def _al_dia(url_bd: str) -> None:
    """Espera a que la escucha haya atendido todo lo confirmado hasta ahora: los avisos llegan en
    orden, así que al llegar éste ya llegaron los de antes. Sin esto, el aviso que deja `entrar`
    puede atenderse a mitad de la lectura siguiente, que entonces no guarda su foto."""
    marca = uuid4()
    await _notificar(url_bd, avisos.CANAL_MESA, str(marca))
    await esperar(lambda: marca in servicio_sesion.cache_estados._generaciones)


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
    esquema_migrado: str, mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    assert escucha.sana
    assert servicio_sesion.cache_estados.vida == 60.0
    token = await entrar(http, mesa.codigo)
    await _al_dia(esquema_migrado)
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
    valido = str(uuid4())  # el último: al llegar éste ya llegaron los demás (en orden)
    await _notificar(esquema_migrado, avisos.CANAL_RESTAURANTE, valido)
    await esperar(lambda: escucha.avisos_recibidos >= recibidos + 1)
    # Un centinela posterior (revisión de T-2.8, C5): cuando llega, todo lo anterior ya se
    # procesó, sin una espera fija.
    await _notificar(esquema_migrado, avisos.CANAL_MESA, str(uuid4()))
    await esperar(lambda: escucha.avisos_recibidos >= recibidos + 2)
    # C5: ninguno de los inválidos contó (con la forma sin comprobar, los dos UUID con otra
    # escritura habrían contado) y la escucha sigue sana.
    assert escucha.avisos_recibidos == recibidos + 2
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
    await esperar(lambda: len(llegadas) == 20, 3)  # C4: hasta que lleguen, sin plazo fijo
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
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = await entrar(http, mesa.codigo)
    linea = await LineaCruda(token).abrir()
    try:
        await linea.siguiente()
        original = avisos.registro.mesa.lector
        fallos = 0

        async def falla(_: UUID) -> Any:
            nonlocal fallos
            fallos += 1
            raise ConnectionError("la base no contesta")

        # La pausa, corta: los dos intentos de este aviso caben en la espera (T-4.87).
        monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.05)
        monkeypatch.setattr(avisos.registro.mesa, "lector", falla)
        caplog.set_level(logging.ERROR, logger="asyncio")
        await _alias(http, token, "Sin aviso")
        await linea.nada_en(0.5)
        assert fallos == 2 and not linea.terminada
        gc.collect()  # una tarea que murió con excepción lo dice al recogerse
        assert "exception was never retrieved" not in caplog.text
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


# ---------------------------------------------------------------------------
# Ronda de revisión (B3, B4, C3)
# ---------------------------------------------------------------------------


def test_la_escucha_congelada_se_detecta_en_8_s_o_menos() -> None:
    """B3: un backend congelado no cierra la conexión; el sondeo lo nota."""
    assert avisos.SONDEO_ESCUCHA_S + avisos.PLAZO_SONDEO_S <= 8.0


@pytest.mark.timeout(30)
async def test_una_escucha_congelada_pasa_a_caida_en_sondeo_mas_plazo(
    escucha: avisos.Escucha,
) -> None:
    """B3: con los plazos de verdad, la sonda que se cuelga deja la escucha caída (y la
    memoria en 2 s) en ≤ SONDEO + PLAZO."""
    assert escucha.sondeo == avisos.SONDEO_ESCUCHA_S
    colgada = asyncio.Event()

    async def sonda(_conexion: asyncpg.Connection) -> None:
        colgada.set()
        await asyncio.sleep(3600)

    escucha._sondear = sonda  # type: ignore[method-assign]
    inicio = time.monotonic()
    cota = 8.0  # la del ADR-018 (revisión de T-3.20, B3), no la de las constantes
    await esperar(lambda: not escucha.sana, cota + 2)
    assert time.monotonic() - inicio <= cota + 0.5
    assert colgada.is_set()
    assert servicio_sesion.cache_estados.vida == 2.0


async def _guardar_foto(http: AsyncClient, token: str) -> UUID:
    await etag_actual(http, token)
    sesion_id = verificar_token_invitado(token).sesion_id
    assert servicio_sesion.cache_estados.obtener(sesion_id) is not None
    return sesion_id


async def _alias_directo(token: str, alias: str) -> None:
    async with async_session() as sesion:
        await sesion.execute(
            text("UPDATE miembro_sesion SET alias = :a WHERE id = :m"),
            {"a": alias, "m": verificar_token_invitado(token).miembro_id},
        )
        await sesion.commit()


async def test_al_caer_la_escucha_se_vacia_la_memoria(
    esquema_migrado: str, mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    """Mutación 10: la foto de 60 s guardada con la escucha sana no sobrevive a la caída."""
    token = await entrar(http, mesa.codigo)
    await _al_dia(esquema_migrado)
    sesion_id = await _guardar_foto(http, token)
    antes = await etag_actual(http, token)
    escucha._retroceso = lambda _i: 2.0  # type: ignore[method-assign]
    await _matar_escucha(esquema_migrado)
    await esperar(lambda: not escucha.sana)
    assert servicio_sesion.cache_estados.obtener(sesion_id) is None
    await _alias_directo(token, "Sin aviso")
    assert await etag_actual(http, token) != antes


async def test_al_recuperar_la_escucha_se_vacia_la_memoria(
    esquema_migrado: str, mesa: MesaConfirmada, http: AsyncClient, escucha: avisos.Escucha
) -> None:
    """Mutación 10b: una foto leída con la escucha caída (2 s) y una escritura cuyo aviso se
    perdió: al recuperarla, la foto se olvida."""
    token = await entrar(http, mesa.codigo)
    escucha._retroceso = lambda _i: 0.5  # type: ignore[method-assign]
    recuperaciones = escucha.recuperaciones
    await _matar_escucha(esquema_migrado)
    await esperar(lambda: not escucha.sana)
    sesion_id = await _guardar_foto(http, token)
    await _alias_directo(token, "Aviso perdido")
    await esperar(lambda: escucha.recuperaciones > recuperaciones, 5)
    assert servicio_sesion.cache_estados.obtener(sesion_id) is None


@pytest.mark.parametrize(
    ("entorno", "con"), [("desarrollo", False), ("produccion", False), ("pruebas", True)]
)
def test_x_carta_worker_solo_con_entorno_de_pruebas(
    monkeypatch: pytest.MonkeyPatch, entorno: str, con: bool
) -> None:
    """Mutación 16."""
    from app.main import MiddlewareWorkerDePruebas, create_app

    monkeypatch.setattr(settings, "ENTORNO", entorno)
    clases = [m.cls for m in create_app().user_middleware]
    assert (MiddlewareWorkerDePruebas in clases) is con


def _foto(restaurante: UUID, *miembros: UUID, retirados: tuple[UUID, ...] = ()) -> Any:
    return servicio_sesion.FotoEstado(
        sesion_id=uuid4(),
        restaurante_id=restaurante,
        contenido={},
        huella="h",
        miembros=frozenset(miembros),
        retirados=frozenset(retirados),
    )


@pytest.mark.ac("AC-40.11")
def test_la_version_del_miembro_revalida_restaurante_pertenencia_y_retiro() -> None:
    """Mutaciones 22 y 22b; ronda 3: un miembro que falta de la foto no es un retirado (la
    foto es de antes de que entrara): `FotoVieja`, que obliga a releer."""
    r, ana = uuid4(), uuid4()
    version = avisos.version_del_miembro(r, ana)
    assert version(_foto(r, ana)) == _foto(r, ana).etag(ana)
    for ajena in (_foto(uuid4(), ana), _foto(r, ana, retirados=(ana,))):
        with pytest.raises(avisos.SinAcceso) as error:
            version(ajena)
        assert error.value.motivo == "retirado"
    with pytest.raises(avisos.FotoVieja):
        version(_foto(r, uuid4()))


def _registro_con(lector: Any) -> avisos.Registro:
    registro = avisos.Registro()
    registro.mesa.lector = lector
    return registro


def _abrir(registro: avisos.Registro, clave: UUID, identidad: UUID, **otros: Any) -> avisos.Linea:
    return registro.abrir(
        registro.mesa,
        clave,
        restaurante_id=otros.get("restaurante", UUID(int=1)),
        identidad=identidad,
        ip=otros.get("ip", "203.0.113.1"),
        version=lambda foto: str(foto),
        tope_restaurante=otros.get("tope", 1000),
    )


async def test_un_aviso_a_mitad_de_una_lectura_vuelve_a_leer() -> None:
    """Mutación 37: el segundo aviso llega mientras se lee el primero; hay 2 lecturas y la
    línea termina con la versión de la última."""
    estado = {"version": "v1", "lecturas": 0}
    soltar = asyncio.Event()

    async def lector(_clave: UUID) -> str:
        estado["lecturas"] += 1
        version = estado["version"]
        if estado["lecturas"] == 1:
            await soltar.wait()
        return version

    registro = _registro_con(lector)
    clave = uuid4()
    linea = _abrir(registro, clave, uuid4())
    registro.mesa.avisar(clave)
    await esperar(lambda: estado["lecturas"] == 1)
    estado["version"] = "v2"
    registro.mesa.avisar(clave)  # a mitad de la lectura
    soltar.set()
    await esperar(lambda: not registro.mesa._tareas)
    assert estado["lecturas"] == 2
    assert linea.tomar_cambio() == "v2"


async def test_nunca_hay_mas_lecturas_a_la_vez_que_el_tope() -> None:
    """Mutación 40: 20 mesas avisadas a la vez."""
    a_la_vez = maximo = 0

    async def lector(_clave: UUID) -> str:
        nonlocal a_la_vez, maximo
        a_la_vez += 1
        maximo = max(maximo, a_la_vez)
        await asyncio.sleep(0.05)
        a_la_vez -= 1
        return "v"

    registro = _registro_con(lector)
    claves = [uuid4() for _ in range(20)]
    for clave in claves:
        _abrir(registro, clave, uuid4())
    for clave in claves:
        registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas, 5)
    assert maximo == avisos.LECTURAS_SIMULTANEAS
    assert registro.lecturas_hechas == 20


@pytest.mark.ac("AC-40.12")
async def test_el_tope_por_identidad_no_mezcla_miembros() -> None:
    """Mutación 46: dos miembros de la misma mesa abren 3 líneas cada uno."""
    registro = _registro_con(None)
    clave, ana, beto = uuid4(), uuid4(), uuid4()
    lineas = [_abrir(registro, clave, quien) for quien in (ana, beto) * 3]
    assert registro.total == 6
    assert all(linea.tomar_fin() is None for linea in lineas)
    cuarta = _abrir(registro, clave, ana)
    assert lineas[0].tomar_fin() == "reemplazada" and registro.total == 6
    assert all(linea.tomar_fin() is None for linea in lineas[1:]) and cuarta.tomar_fin() is None


@pytest.mark.ac("AC-40.12")
async def test_el_tope_del_restaurante_se_recuenta_cada_minuto(
    sesion: Any, fabrica_restaurante: Any, fabrica_mesa: Any, fabrica_personal: Any
) -> None:
    """Mutaciones 47 y 48: 2 × 12 × mesas activas + 2 × personal activo, recontado al
    minuto (reloj inyectado)."""
    reloj = [0.0]
    registro = avisos.Registro(reloj=lambda: reloj[0])
    restaurante = await fabrica_restaurante()
    for _ in range(3):
        await fabrica_mesa(restaurante)
    await fabrica_mesa(restaurante, activa=False)
    for _ in range(2):
        await fabrica_personal(restaurante)
    assert await registro.tope_del_restaurante(sesion, restaurante.id) == 2 * 12 * 3 + 2 * 2
    await fabrica_mesa(restaurante)
    reloj[0] = 59.0
    assert await registro.tope_del_restaurante(sesion, restaurante.id) == 76  # aún en memoria
    reloj[0] = 60.5
    assert await registro.tope_del_restaurante(sesion, restaurante.id) == 2 * 12 * 4 + 2 * 2


def _staging(**extra: Any) -> Any:
    from app.core.config import Settings

    return Settings(
        ENTORNO="staging",
        DOMINIO="staging.carta.cooking",
        DOMINIO_PANEL="panel-staging.carta.cooking",
        SECRET_KEY=secrets.token_urlsafe(32),
        R2_ENDPOINT="https://cuenta.r2.cloudflarestorage.com",
        R2_ACCESS_KEY_ID="id",
        R2_SECRET_ACCESS_KEY="secreto",
        R2_BUCKET_PUBLICO="publico",
        R2_BUCKET_PRIVADO="privado",
        R2_URL_PUBLICA="https://img-staging.carta.cooking",
        SECRETO_DEL_BORDE=secrets.token_hex(32),
        **extra,
    )


@pytest.mark.parametrize(
    ("campo", "valor"),
    [("LINEA_LATIDO_CON_VERSION", False), ("LINEA_LATIDO_S", 0.5), ("LINEA_VENTANA_MIN_S", 4)],
)
def test_en_staging_rigen_los_valores_del_adr(campo: str, valor: Any) -> None:
    """Mutaciones 15b, 15e y 15f."""
    from pydantic import ValidationError

    assert _staging().LINEA_LATIDO_CON_VERSION is True  # el resto de la configuración vale
    with pytest.raises(ValidationError, match=campo):
        _staging(**{campo: valor})


async def test_un_latido_con_la_version_no_la_repite_como_cambio(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C3: un aviso llega a mitad de la lectura de un latido con su misma versión; el latido
    la lleva y el `cambio` pendiente ya no sale."""
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 1.0)
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 60.0)
    leyendo = asyncio.Event()
    soltar = asyncio.Event()
    linea_ref: list[avisos.Linea] = []

    async def lector(_clave: UUID) -> str:
        leyendo.set()
        linea_ref[0].avisar_cambio("v2")  # el aviso llega a mitad del latido
        await soltar.wait()
        return "v2"

    registro = _registro_con(lector)
    linea = _abrir(registro, uuid4(), uuid4())
    linea_ref.append(linea)
    flujo = avisos.flujo(linea, "v1")
    try:
        assert b"event: hola" in await anext(flujo)
        siguiente = asyncio.ensure_future(anext(flujo))
        await asyncio.wait_for(leyendo.wait(), 3)
        soltar.set()
        latido = await asyncio.wait_for(siguiente, 3)
        assert b"event: latido" in latido and b"v2" in latido
        otro = await asyncio.wait_for(anext(flujo), 3)
        assert b"event: latido" in otro  # no un `cambio` con v2
    finally:
        await flujo.aclose()


async def test_un_aviso_a_mitad_de_un_latido_sale_como_cambio_y_el_latido_no_se_repite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ronda 2: el latido lee despacio la versión E; a mitad llega un aviso con E'. Sale el
    latido con E, después el `cambio` con E' y nunca un `cambio` con E."""
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 1.0)
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 60.0)
    lecturas = 0
    linea_ref: list[avisos.Linea] = []

    async def lector(_clave: UUID) -> str:
        nonlocal lecturas
        lecturas += 1
        if lecturas == 1:
            await asyncio.sleep(0.2)
            linea_ref[0].avisar_cambio("E2")  # el aviso llega a mitad de la lectura lenta
            await asyncio.sleep(0.2)
            return "E"
        return "E2"

    registro = _registro_con(lector)
    linea = _abrir(registro, uuid4(), uuid4())
    linea_ref.append(linea)
    flujo = avisos.flujo(linea, "E0")
    try:
        assert b"event: hola" in await anext(flujo)
        latido = await asyncio.wait_for(anext(flujo), 3)
        assert b"event: latido" in latido and b'"etag":"E"' in latido
        cambio = await asyncio.wait_for(anext(flujo), 3)
        assert b"event: cambio" in cambio and b'"etag":"E2"' in cambio
        siguiente = await asyncio.wait_for(anext(flujo), 3)
        assert b"event: latido" in siguiente and b'"etag":"E2"' in siguiente
    finally:
        await flujo.aclose()


# ---------------------------------------------------------------------------
# Ronda 3 (code-review del PR 53)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.11")
async def test_una_foto_anterior_a_la_entrada_no_cierra_la_linea_del_recien_llegado() -> None:
    """Fallo 1: la lectura de reparto empezó antes de que N entrara; su foto no tiene a N.
    La línea de N no recibe `fin` (no lo retiraron): se relee de la base y recibe el `cambio`
    con la foto buena."""
    r, ana, nuevo = uuid4(), uuid4(), uuid4()
    vieja = _foto(r, ana)
    buena = _foto(r, ana, nuevo)
    lecturas: list[bool] = []

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        lecturas.append(de_la_base)
        return buena if de_la_base else vieja  # la memoria aún tiene la de antes

    registro = _registro_con(lector)
    clave = uuid4()
    linea = registro.abrir(
        registro.mesa,
        clave,
        restaurante_id=r,
        identidad=nuevo,
        ip="203.0.113.1",
        version=avisos.version_del_miembro(r, nuevo),
        tope_restaurante=100,
    )
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert linea.tomar_fin() is None
    assert linea.tomar_cambio() == buena.etag(nuevo)
    assert lecturas == [False, True]


@pytest.mark.ac("AC-40.11")
async def test_si_tampoco_esta_en_la_base_si_es_un_fin() -> None:
    r, nuevo = uuid4(), uuid4()

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        return _foto(r, uuid4())

    registro = _registro_con(lector)
    clave = uuid4()
    linea = registro.abrir(
        registro.mesa,
        clave,
        restaurante_id=r,
        identidad=nuevo,
        ip="203.0.113.1",
        version=avisos.version_del_miembro(r, nuevo),
        tope_restaurante=100,
    )
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert linea.tomar_fin() == "retirado"


@pytest.mark.ac("AC-40.12")
async def test_con_el_restaurante_lleno_la_cuarta_reemplaza_y_no_da_429() -> None:
    """Fallo 2: tope del restaurante en el límite exacto (24) y un comensal con 3 líneas
    que reconecta: se reemplaza su línea más vieja, no 429."""
    registro = _registro_con(None)
    clave, ana = uuid4(), uuid4()
    propias = [_abrir(registro, clave, ana, tope=24) for _ in range(3)]
    for _ in range(21):
        _abrir(registro, clave, uuid4(), tope=24)
    assert registro.total == 24
    nueva = _abrir(registro, clave, ana, tope=24)
    assert propias[0].tomar_fin() == "reemplazada" and nueva.tomar_fin() is None
    assert registro.total == 24
    with pytest.raises(Exception) as error:  # alguien sin líneas propias sí topa
        _abrir(registro, clave, uuid4(), tope=24)
    assert getattr(error.value, "http", None) == 429


@pytest.mark.ac("AC-40.12")
async def test_en_el_tope_de_ip_y_de_worker_la_cuarta_tambien_reemplaza(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(avisos, "MAX_POR_IP", 3)
    monkeypatch.setattr(avisos, "MAX_POR_WORKER", 3)
    registro = _registro_con(None)
    clave, ana = uuid4(), uuid4()
    propias = [_abrir(registro, clave, ana) for _ in range(3)]
    nueva = _abrir(registro, clave, ana)
    assert propias[0].tomar_fin() == "reemplazada" and nueva.tomar_fin() is None


async def test_un_aviso_durante_una_lectura_fallida_no_se_pierde() -> None:
    """Menor (a): la lectura falla mientras llega un segundo aviso; el segundo sale."""
    estado = {"lecturas": 0}
    soltar = asyncio.Event()

    async def lector(_clave: UUID) -> str:
        estado["lecturas"] += 1
        if estado["lecturas"] == 1:
            await soltar.wait()
            raise ConnectionError("la base no contesta")
        return "v2"

    registro = _registro_con(lector)
    clave = uuid4()
    linea = _abrir(registro, clave, uuid4())
    registro.mesa.avisar(clave)
    await esperar(lambda: estado["lecturas"] == 1)
    registro.mesa.avisar(clave)  # segundo aviso, a mitad de la lectura que va a fallar
    soltar.set()
    await esperar(lambda: not registro.mesa._tareas, 3)
    assert estado["lecturas"] == 2
    assert linea.tomar_cambio() == "v2"


# ---------------------------------------------------------------------------
# Menores de la tercera vuelta adversarial de T-3.20, hechos en T-2.8
# ---------------------------------------------------------------------------


def _abrir_miembro(registro: avisos.Registro, clave: UUID, r: UUID, miembro: UUID) -> avisos.Linea:
    return registro.abrir(
        registro.mesa,
        clave,
        restaurante_id=r,
        identidad=miembro,
        ip="203.0.113.1",
        version=avisos.version_del_miembro(r, miembro),
        tope_restaurante=100,
    )


@pytest.mark.ac("AC-40.11")
async def test_los_recien_llegados_de_un_reparto_comparten_una_relectura() -> None:
    """C1: cinco líneas con la foto vieja en el mismo reparto hacen **una** lectura de la
    base, no cinco; cada una recibe su `cambio` y la que tampoco está en la base, `fin`."""
    r, ana = uuid4(), uuid4()
    nuevos = [uuid4() for _ in range(5)]
    retirado = uuid4()
    vieja = _foto(r, ana)
    buena = _foto(r, ana, *nuevos)
    lecturas: list[bool] = []

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        lecturas.append(de_la_base)
        return buena if de_la_base else vieja

    registro = _registro_con(lector)
    clave = uuid4()
    lineas = [_abrir_miembro(registro, clave, r, n) for n in nuevos]
    sin_mesa = _abrir_miembro(registro, clave, r, retirado)
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert lecturas == [False, True]
    assert registro.lecturas_hechas == 2
    for linea, miembro in zip(lineas, nuevos, strict=True):
        assert linea.tomar_fin() is None
        assert linea.tomar_cambio() == buena.etag(miembro)
    assert sin_mesa.tomar_fin() == "retirado"


def _defectuosa(linea: avisos.Linea, *, vieja: Any = None) -> None:
    """La línea lanza un error que no es del dominio al calcular su versión. Con `vieja`, ante
    esa foto lanza `FotoVieja` (como un recién llegado), así que llega a la relectura
    compartida y su `KeyError` sale en `_releer_para`, no en el primer bucle."""

    def version(foto: Any) -> Any:
        if vieja is not None and foto is vieja:
            raise avisos.FotoVieja
        raise KeyError("defecto")

    linea.version = version  # type: ignore[method-assign]


@pytest.mark.parametrize("en_la_relectura", [True, False], ids=["relectura", "reparto"])
async def test_una_linea_defectuosa_no_deja_sin_cambio_a_las_demas(
    caplog: pytest.LogCaptureFixture, en_la_relectura: bool
) -> None:
    """Revisión de T-2.8, ronda 3, B3: si `linea.version` lanza algo que no es `FotoVieja` ni
    `SinAcceso`, la tarea de `_repartir` no muere («Task exception was never retrieved»): las
    demás líneas reciben su `cambio` y el log lleva sólo el nombre del tipo. Se prueba en la
    relectura compartida de los recién llegados y en el reparto normal."""
    r, ana = uuid4(), uuid4()
    nuevos = [uuid4() for _ in range(3)]
    buena = _foto(r, ana, *nuevos)
    # En «relectura» la memoria aún no los tiene y pasan todos por la relectura de la base.
    primera = _foto(r, ana) if en_la_relectura else buena

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        return buena if de_la_base else primera

    registro = _registro_con(lector)
    clave = uuid4()
    lineas = [_abrir_miembro(registro, clave, r, n) for n in nuevos]
    _defectuosa(lineas[1], vieja=primera if en_la_relectura else None)
    with caplog.at_level(logging.WARNING, logger="carta.avisos"):
        registro.mesa.avisar(clave)
        tarea = registro.mesa._tareas[clave]
        await asyncio.wait_for(tarea, 3)
    assert tarea.exception() is None
    for i in (0, 2):
        assert lineas[i].tomar_fin() is None
        assert lineas[i].tomar_cambio() == buena.etag(nuevos[i])
    assert lineas[1].tomar_cambio() is None
    avisos_log = [rec.getMessage() for rec in caplog.records if rec.name == "carta.avisos"]
    assert any("(KeyError)" in m for m in avisos_log), avisos_log
    assert all("defecto" not in m for m in avisos_log)


async def test_si_la_relectura_falla_se_reintenta_una_vez_y_todas_reciben_cambio(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C1 y C2 de la revisión de T-2.8: la relectura compartida falla una vez; nadie recibe
    `fin`, la mesa se vuelve a marcar y la segunda relectura da `cambio` a todas."""
    monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.01)
    r = uuid4()
    nuevos = [uuid4() for _ in range(3)]
    buena = _foto(r, *nuevos)
    lecturas: list[bool] = []

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        lecturas.append(de_la_base)
        if de_la_base and lecturas.count(True) == 1:
            raise ConnectionError("la base no contesta")
        return buena if de_la_base else _foto(r)

    registro = _registro_con(lector)
    clave = uuid4()
    lineas = [_abrir_miembro(registro, clave, r, n) for n in nuevos]
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert lecturas == [False, True, False, True]
    for linea, miembro in zip(lineas, nuevos, strict=True):
        assert linea.tomar_fin() is None
        assert linea.tomar_cambio() == buena.etag(miembro)


async def test_si_la_relectura_sigue_fallando_se_reintenta_una_sola_vez(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con la base caída no hay bucle: una relectura, un reintento, y el respaldo del teléfono
    cubre; nadie recibe `fin`."""
    monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.01)
    r = uuid4()
    lecturas: list[bool] = []

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        lecturas.append(de_la_base)
        if de_la_base:
            raise ConnectionError("la base no contesta")
        return _foto(r)

    registro = _registro_con(lector)
    clave = uuid4()
    lineas = [_abrir_miembro(registro, clave, r, uuid4()) for _ in range(3)]
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert lecturas == [False, True, False, True]
    assert all(linea.tomar_fin() is None and linea.tomar_cambio() is None for linea in lineas)


@pytest.mark.ac("AC-40.2")
async def test_si_la_lectura_del_aviso_falla_una_vez_el_cambio_sale_igual(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-4.87: nadie vuelve a avisar de ese cambio. Sin otro intento, la pantalla se quedaba con
    lo de antes hasta el latido (23.5 s, medido por la maestra B el 25 de diciembre de 2026)."""
    monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.01)
    lecturas = 0

    async def lector(_clave: UUID) -> Any:
        nonlocal lecturas
        lecturas += 1
        if lecturas == 1:
            raise ConnectionError("la base no contesta")
        return "v2"

    registro = _registro_con(lector)
    clave = uuid4()
    linea = _abrir(registro, clave, uuid4())
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert (lecturas, linea.tomar_cambio(), linea.tomar_fin()) == (2, "v2", None)


async def test_si_la_lectura_del_aviso_falla_siempre_hay_un_solo_reintento(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con la base caída no gira sin fin, y otro aviso empieza su propia cuenta."""
    monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.01)
    lecturas = 0

    async def lector(_clave: UUID) -> Any:
        nonlocal lecturas
        lecturas += 1
        raise ConnectionError("la base no contesta")

    registro = _registro_con(lector)
    clave = uuid4()
    linea = _abrir(registro, clave, uuid4())
    for esperadas in (2, 4):
        registro.mesa.avisar(clave)
        await esperar(lambda: not registro.mesa._tareas)
        assert lecturas == esperadas
    assert linea.tomar_cambio() is None and linea.tomar_fin() is None


@pytest.mark.parametrize(
    ("aviso_en", "fallan"),
    [(1, {1, 2}), (2, {1, 3}), (2, {1, 2})],
    ids=["la-primera", "el-reintento-bueno", "el-reintento-fallido"],
)
async def test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento(
    monkeypatch: pytest.MonkeyPatch, aviso_en: int, fallan: set[int]
) -> None:
    """Es otro cambio: llegue durante la primera lectura o durante el reintento, salga éste bien o
    mal, se lee; y si esa lectura falla, todavía le queda un intento."""
    monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.01)
    lecturas = 0
    clave = uuid4()

    async def lector(_clave: UUID) -> Any:
        nonlocal lecturas
        lecturas += 1
        if lecturas == aviso_en:
            registro.mesa.avisar(clave)
        if lecturas in fallan:
            raise ConnectionError("la base no contesta")
        return f"v{lecturas}"

    registro = _registro_con(lector)
    linea = _abrir(registro, clave, uuid4())
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    ultima = max(fallan) + 1
    assert (lecturas, linea.tomar_cambio()) == (ultima, f"v{ultima}")


async def test_mientras_espera_para_reintentar_no_retiene_el_turno_de_nadie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con un solo turno de lectura, la mesa que falló espera su pausa sin él: el aviso de otra
    mesa se lee y sale mientras tanto."""
    en_pausa, seguir = asyncio.Event(), asyncio.Event()
    dormir = asyncio.sleep

    async def pausa(segundos: float, *args: Any, **kwargs: Any) -> Any:
        if segundos != avisos.PAUSA_TRAS_FALLO_S:
            return await dormir(segundos, *args, **kwargs)
        en_pausa.set()
        await seguir.wait()

    monkeypatch.setattr(avisos.asyncio, "sleep", pausa)
    falla, otra = uuid4(), uuid4()
    turno = asyncio.Semaphore(1)

    async def lector(clave: UUID) -> Any:
        async with turno:
            if clave == falla and not seguir.is_set():
                raise ConnectionError("la base no contesta")
            return "v2"

    registro = _registro_con(lector)
    lineas = {clave: _abrir(registro, clave, uuid4()) for clave in (falla, otra)}
    registro.mesa.avisar(falla)
    await asyncio.wait_for(en_pausa.wait(), 5)
    registro.mesa.avisar(otra)
    await esperar(lambda: lineas[otra].tomar_cambio() == "v2")
    assert not turno.locked() and lineas[falla].tomar_cambio() is None
    seguir.set()
    await esperar(lambda: lineas[falla].tomar_cambio() == "v2")


@pytest.mark.ac("AC-40.11")
async def test_si_la_relectura_dice_sesion_cerrada_todas_las_viejas_reciben_fin() -> None:
    """B2 de la revisión de T-2.8 (mutación M41): la relectura compartida lanza `SinAcceso`;
    cada línea vieja recibe ese `fin`, con una sola relectura."""
    r = uuid4()
    nuevos = [uuid4() for _ in range(3)]
    lecturas: list[bool] = []

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        lecturas.append(de_la_base)
        if de_la_base:
            raise avisos.SinAcceso("sesion_cerrada")
        return _foto(r)

    registro = _registro_con(lector)
    clave = uuid4()
    lineas = [_abrir_miembro(registro, clave, r, n) for n in nuevos]
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    assert lecturas == [False, True]
    assert [linea.tomar_fin() for linea in lineas] == ["sesion_cerrada"] * 3


async def test_una_linea_que_arranca_despues_del_plazo_no_manda_hola(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C2: el registro sacó la línea porque su flujo no arrancó en `PLAZO_ARRANQUE_S`; si
    arranca después, no manda `hola` (ningún aviso le llegaría) y termina sin nada."""
    monkeypatch.setattr(avisos, "PLAZO_ARRANQUE_S", 0.01)
    registro = _registro_con(None)
    clave = uuid4()
    linea = _abrir(registro, clave, uuid4())
    await esperar(lambda: linea.cerrada)
    assert registro.total == 0
    mensajes = [m async for m in avisos.flujo(linea, '"v1"')]
    assert mensajes == []
    assert registro.total == 0


async def test_una_linea_que_arranca_a_tiempo_si_manda_hola(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C2, el otro lado: arrancada antes del plazo, el primer mensaje es `hola`."""
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 5.0)
    registro = _registro_con(None)
    linea = _abrir(registro, uuid4(), uuid4())
    flujo = avisos.flujo(linea, '"v1"')
    primero = await anext(flujo)
    assert b'"evento":"hola"' in primero.replace(b" ", b"")
    await flujo.aclose()
    assert registro.total == 0


async def test_el_reintento_espera_la_pausa(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ronda 2 de T-2.8, C4 (M16): tras una relectura compartida fallida, la segunda espera
    `PAUSA_TRAS_FALLO_S` antes de leer otra vez."""
    monkeypatch.setattr(avisos, "PAUSA_TRAS_FALLO_S", 0.01)
    sucesos: list[Any] = []
    dormir = asyncio.sleep

    async def espia(segundos: float, *args: Any, **kwargs: Any) -> Any:
        sucesos.append(("pausa", segundos))
        return await dormir(segundos, *args, **kwargs)

    monkeypatch.setattr(avisos.asyncio, "sleep", espia)
    r = uuid4()
    nuevos = [uuid4() for _ in range(2)]

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> Any:
        sucesos.append(("lectura", de_la_base))
        if de_la_base and sucesos.count(("lectura", True)) == 1:
            raise ConnectionError("la base no contesta")
        return _foto(r, *nuevos) if de_la_base else _foto(r)

    registro = _registro_con(lector)
    clave = uuid4()
    for miembro in nuevos:
        _abrir_miembro(registro, clave, r, miembro)
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    propios = [s for s in sucesos if s[0] == "lectura" or s == ("pausa", 0.01)]
    assert propios == [
        ("lectura", False),
        ("lectura", True),
        ("pausa", 0.01),
        ("lectura", False),
        ("lectura", True),
    ]
