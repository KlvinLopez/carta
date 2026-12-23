"""T-4.46: el interruptor «El capitán puede liberar mesas con consumo sin cobrar» con **conexiones
de verdad** (AC-36.8): dos cambios a la vez, el cambio cruzado con una liberación en camino y la
línea del capitán. Lo demás, por HTTP con la transacción de siempre, en `test_permisos_personal.py`.

**Qué gana.** `ciclo.liberar` vuelve a leer el permiso **después** del candado de la mesa y se queda
con la fila `FOR SHARE` hasta confirmar (`permisos.exigir_tras_candado`); el interruptor toma esa
fila `FOR UPDATE` y nada más. Entonces:

- si apagarlo **confirma antes** de que la liberación tome la mesa, gana apagarlo: la liberación da
  el 404 de siempre y la mesa queda como estaba;
- si la liberación **ya tenía la mesa y su permiso**, gana ella: termina a nombre del capitán, y
  apagarlo espera a que confirme y vale desde la siguiente;
- si la liberación **esperó la fila del permiso**, decide con lo que hay al despertar: el permiso, el
  rol y el alta de la persona y su aparato, no lo que leyó antes de esperar. Dos liberaciones de dos
  mesas no se esperan.

El orden se fuerza con una tercera conexión que retiene la fila que las dos quieren, o con una pausa
dentro de la transacción; nunca con esperas fijas (skill `/pruebas` §3).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.firebase import obtener_verificador
from app.core.seguridad import COOKIE_PERSONAL, Invitado
from app.db import async_session
from app.db.models import PersonalRestaurante, Restaurante, Usuario
from app.main import app
from app.services import avisos, ciclo
from tests import fabricas
from tests.aparato_pruebas import aparatos_de_prueba
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.avisos_pruebas import LineaCruda, cliente_confirmado, escucha_en_proceso
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import MesaReal, codigo, mesa_confirmada
from tests.integration.test_ciclo_concurrencia import _con_ronda, _fila
from tests.personal_pruebas import cabecera_de, token_de

OP = "/api/v1/op"
A = "/api/v1/admin"
PLAZO_S = 15
# Lo que ve `Local.como_quedo` de una mesa que sigue abierta con su ronda enviada.
SIN_LIBERAR = ("lista_para_enviar", False, None)


@dataclass
class Local:
    """Una mesa confirmada, Ernesto (capitán) en su aparato y Doña Lupe en su panel."""

    http: AsyncClient
    mesa: MesaReal
    ernesto: PersonalRestaurante
    token: str
    aparato: str
    cabecera_ernesto: dict[str, str]
    usuario_id: UUID
    lupe: dict[str, str]

    @property
    def url(self) -> str:
        return f"{A}/restaurantes/{self.mesa.restaurante_id}/capitan-libera-con-cargos"

    async def mover(self, valor: bool) -> Response:
        return await self.http.put(self.url, headers=self.lupe, json={"activo": valor})

    async def valor(self) -> bool | None:
        fila = await _fila(
            self.mesa,
            "SELECT permitido FROM permiso_rol WHERE restaurante_id = :r AND rol = 'capitan' "
            "AND permiso = 'liberar_con_cargos'",
            r=self.mesa.restaurante_id,
        )
        return None if fila is None else bool(fila[0])

    async def en_otra_mesa(self) -> Local:
        """La misma gente, en otra mesa del mismo restaurante."""
        async with self.mesa.fabrica() as s:
            restaurante = await s.get(Restaurante, self.mesa.restaurante_id)
            assert restaurante is not None
            otra = await fabricas.crear_mesa(s, restaurante)
        return replace(self, mesa=replace(self.mesa, mesa=otra))

    async def liberar(self, beto: Invitado) -> Response:
        return await self.http.post(
            f"{OP}/mesas/{self.mesa.mesa.id}/liberar",
            headers=self.cabecera_ernesto,
            json={"sesion_id": str(beto.sesion_id), "con_cargos": True},
        )

    async def como_quedo(self, beto: Invitado) -> tuple[str, bool, UUID | None]:
        """(estado de la mesa, «sin pago verificado», quién la liberó)."""
        fila = await _fila(
            self.mesa,
            "SELECT s.estado::text, s.liberada_sin_pago, (SELECT m.autor_personal_id "
            "FROM marca_ciclo m WHERE m.sesion_id = s.id AND m.paso LIKE 'liberada%') "
            "FROM sesion_grupal s WHERE s.id = :s",
            s=beto.sesion_id,
        )
        return str(fila[0]), bool(fila[1]), fila[2]


@pytest.fixture
async def local(motor_pruebas: AsyncEngine) -> AsyncIterator[Local]:
    app.dependency_overrides[obtener_verificador] = lambda: VERIFICADOR_DE_PRUEBA
    usuario_id: UUID | None = None
    try:
        async with mesa_confirmada(motor_pruebas) as mesa, await cliente_confirmado() as http:
            async with async_session() as s:
                restaurante = await s.get(Restaurante, mesa.restaurante_id)
                assert restaurante is not None
                ernesto = await fabricas.crear_personal(
                    s, restaurante, nombre="Ernesto", rol="capitan"
                )
                operador = await fabricas.crear_operador(s, restaurante)
                usuario = await s.get(Usuario, operador.usuario_id)
                assert usuario is not None
                usuario_id = usuario.id
                armado = Local(
                    http=http,
                    mesa=mesa,
                    ernesto=ernesto,
                    token=await token_de(s, ernesto),
                    aparato=await aparatos_de_prueba.de(s, restaurante.id),
                    cabecera_ernesto=await cabecera_de(s, ernesto),
                    usuario_id=usuario.id,
                    lupe=cabecera_admin(usuario.firebase_uid),
                )
            yield armado
    finally:
        app.dependency_overrides.pop(obtener_verificador, None)
        if usuario_id is not None:
            async with async_session() as s:
                async with borrado_fisico(s):
                    await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": usuario_id})
                await s.commit()


async def _esperan(cuantas: int) -> None:
    """Hasta que `cuantas` conexiones **de esta base** esperen un candado."""
    limite = asyncio.get_running_loop().time() + 5
    while True:
        async with async_session() as s:
            esperando = await s.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
        if (esperando or 0) >= cuantas:
            return
        assert asyncio.get_running_loop().time() < limite, f"no esperaron {cuantas}"
        await asyncio.sleep(0.01)


LA_FILA = (
    "SELECT 1 FROM permiso_rol WHERE restaurante_id = :r AND rol = 'capitan' "
    "AND permiso = 'liberar_con_cargos' FOR UPDATE"
)


def _del_interruptor(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.codigo for r in caplog.records if r.name == "carta.permisos"]  # type: ignore[attr-defined]


# ---------------------------------------------------------------------------
# El interruptor y una liberación en camino
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.8", "AC-29.12")
async def test_apagarlo_gana_a_la_liberacion_que_esperaba_la_mesa(local: Local) -> None:
    """Ernesto tocó «Liberar con cargos» con el permiso encendido y su petición espera la mesa.
    Doña Lupe lo apaga (sin esperar a nadie): cuando la mesa se suelta, la de Ernesto da 404 y la
    mesa sigue como estaba."""
    (beto,) = await _con_ronda(local.mesa, 1)
    assert (await local.mover(True)).status_code == 200
    async with local.mesa.fabrica() as otra:
        await otra.execute(
            text("SELECT 1 FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": beto.sesion_id}
        )
        liberacion = asyncio.create_task(local.liberar(beto))
        await _esperan(1)  # pasó la primera comprobación: si no, ya habría respondido 404
        apagado = await asyncio.wait_for(local.mover(False), PLAZO_S)
        assert (apagado.status_code, apagado.json()) == (200, {"activo": False})
        assert not liberacion.done()
        await otra.commit()
        respuesta = await asyncio.wait_for(liberacion, PLAZO_S)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    assert await local.como_quedo(beto) == SIN_LIBERAR


@pytest.mark.ac("AC-36.8", "AC-29.12")
async def test_la_liberacion_que_ya_tenia_la_mesa_termina_y_apagarlo_vale_desde_la_siguiente(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La liberación ya leyó su permiso con la mesa tomada: apagarlo espera a que confirme (nunca
    queda una mesa liberada después de que el panel dijo «apagado») y la siguiente se niega."""
    (beto,) = await _con_ronda(local.mesa, 1)
    assert (await local.mover(True)).status_code == 200
    dentro, sigue = asyncio.Event(), asyncio.Event()
    terminar = ciclo._terminar

    async def con_pausa(*args: Any, **kwargs: Any) -> Any:
        dentro.set()
        await sigue.wait()
        return await terminar(*args, **kwargs)

    monkeypatch.setattr(ciclo, "_terminar", con_pausa)
    liberacion = asyncio.create_task(local.liberar(beto))
    apagar: asyncio.Task[Response] | None = None
    try:
        await asyncio.wait_for(dentro.wait(), PLAZO_S)
        apagar = asyncio.create_task(local.mover(False))
        await _esperan(1)
        assert not apagar.done()
        assert await local.valor() is True
    finally:
        sigue.set()
        respuesta = await asyncio.wait_for(liberacion, PLAZO_S)
    assert apagar is not None
    apagado = await asyncio.wait_for(apagar, PLAZO_S)
    assert respuesta.status_code == 200, respuesta.text
    assert (apagado.status_code, apagado.json()) == (200, {"activo": False})
    assert await local.como_quedo(beto) == ("cerrada", True, local.ernesto.id)
    (carla,) = await _con_ronda(local.mesa, 1)
    assert codigo(await local.liberar(carla)) == (404, "RECURSO_NO_ENCONTRADO")
    assert await local.como_quedo(carla) == SIN_LIBERAR


@pytest.mark.ac("AC-36.8", "AC-36.7")
async def test_un_capitan_que_paso_a_mesero_mientras_esperaba_no_libera(local: Local) -> None:
    """A un mesero nunca le da el permiso: se lee con el rol que la persona tiene **ahora**, no con
    el que traía al empezar la petición."""
    (beto,) = await _con_ronda(local.mesa, 1)
    assert (await local.mover(True)).status_code == 200
    async with local.mesa.fabrica() as otra:
        await otra.execute(
            text("SELECT 1 FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": beto.sesion_id}
        )
        liberacion = asyncio.create_task(local.liberar(beto))
        await _esperan(1)
        cambio = await local.http.patch(
            f"{A}/personal/{local.ernesto.id}", headers=local.lupe, json={"rol": "mesero"}
        )
        assert cambio.status_code == 200, cambio.text
        await otra.commit()
        respuesta = await asyncio.wait_for(liberacion, PLAZO_S)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    assert await local.como_quedo(beto) == SIN_LIBERAR
    assert await local.valor() is True


async def _a_mesero(local: Local) -> Response:
    return await local.http.patch(
        f"{A}/personal/{local.ernesto.id}", headers=local.lupe, json={"rol": "mesero"}
    )


async def _de_baja(local: Local) -> Response:
    return await local.http.patch(
        f"{A}/personal/{local.ernesto.id}", headers=local.lupe, json={"activo": False}
    )


async def _aparato_de_baja(local: Local) -> Response:
    aparatos = f"{A}/restaurantes/{local.mesa.restaurante_id}/aparatos"
    lista = await local.http.get(aparatos, headers=local.lupe)
    (el_suyo,) = lista.json()["aparatos"]
    return await local.http.post(f"{aparatos}/{el_suyo['id']}/baja", headers=local.lupe)


@pytest.mark.ac("AC-36.8", "AC-36.7", "AC-29.12")
@pytest.mark.parametrize(
    ("cambiar", "negada"),
    [
        (_a_mesero, (404, "RECURSO_NO_ENCONTRADO")),
        (_de_baja, (404, "RECURSO_NO_ENCONTRADO")),
        (_aparato_de_baja, (403, "APARATO_NO_AUTORIZADO")),
    ],
    ids=["pasó a mesero", "lo dieron de baja", "dieron de baja su aparato"],
)
async def test_lo_que_cambio_mientras_esperaba_su_permiso_tambien_cuenta(
    local: Local,
    cambiar: Callable[[Local], Awaitable[Response]],
    negada: tuple[int, str],
) -> None:
    """Ronda de la maestra: la liberación ya tenía la mesa y esperaba la fila del permiso. Al
    despertar, PostgreSQL relee **esa** fila y ninguna otra de la sentencia: si el rol, el alta y el
    aparato no se leen después, decide con los de antes y libera."""
    (beto,) = await _con_ronda(local.mesa, 1)
    assert (await local.mover(True)).status_code == 200
    async with local.mesa.fabrica() as otra:
        await otra.execute(text(LA_FILA), {"r": local.mesa.restaurante_id})
        liberacion = asyncio.create_task(local.liberar(beto))
        await _esperan(1)
        cambio = await asyncio.wait_for(cambiar(local), PLAZO_S)
        assert cambio.status_code in (200, 204), cambio.text
        assert not liberacion.done()
        await otra.commit()
        respuesta = await asyncio.wait_for(liberacion, PLAZO_S)
    assert codigo(respuesta) == negada
    assert await local.como_quedo(beto) == SIN_LIBERAR
    assert await local.valor() is True


@pytest.mark.ac("AC-36.8", "AC-29.12")
async def test_dos_mesas_se_liberan_a_la_vez_sin_esperarse(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La primera liberación está a medias, con su mesa y la fila del permiso tomadas; la de otra
    mesa del mismo restaurante termina sin esperarla: la fila se toma `FOR SHARE`."""
    la_ocho = await local.en_otra_mesa()
    (beto,), (carla,) = await _con_ronda(local.mesa, 1), await _con_ronda(la_ocho.mesa, 1)
    assert (await local.mover(True)).status_code == 200
    dentro, sigue = asyncio.Event(), asyncio.Event()
    terminar = ciclo._terminar

    async def con_pausa(sesion: Any, grupal: Any, *args: Any, **kwargs: Any) -> Any:
        if grupal.id == beto.sesion_id:
            dentro.set()
            await sigue.wait()
        return await terminar(sesion, grupal, *args, **kwargs)

    monkeypatch.setattr(ciclo, "_terminar", con_pausa)
    primera = asyncio.create_task(local.liberar(beto))
    try:
        await asyncio.wait_for(dentro.wait(), PLAZO_S)
        segunda = await asyncio.wait_for(la_ocho.liberar(carla), PLAZO_S)
        assert segunda.status_code == 200, segunda.text
        assert not primera.done()
        assert await local.como_quedo(carla) == ("cerrada", True, local.ernesto.id)
        assert await local.como_quedo(beto) == SIN_LIBERAR
    finally:
        sigue.set()
        respuesta = await asyncio.wait_for(primera, PLAZO_S)
    assert respuesta.status_code == 200, respuesta.text
    assert await local.como_quedo(beto) == ("cerrada", True, local.ernesto.id)


# ---------------------------------------------------------------------------
# Dos cambios a la vez
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.8")
@pytest.mark.parametrize(
    ("primero", "segundo", "registro"),
    [
        (True, False, ["CAPITAN_LIBERA_ENCENDIDO", "CAPITAN_LIBERA_APAGADO"]),
        (False, True, ["CAPITAN_LIBERA_ENCENDIDO"]),
        (True, True, ["CAPITAN_LIBERA_ENCENDIDO"]),
    ],
)
async def test_de_dos_cambios_a_la_vez_queda_el_ultimo(
    local: Local,
    caplog: pytest.LogCaptureFixture,
    primero: bool,
    segundo: bool,
    registro: list[str],
) -> None:
    """Desde dos pestañas: se atienden en el orden en que llegaron a la fila, cada quien recibe lo
    que guardó, queda el último y el registro sólo cuenta los cambios de verdad."""
    with caplog.at_level(logging.INFO, logger="carta"):
        async with local.mesa.fabrica() as otra:
            await otra.execute(text(LA_FILA), {"r": local.mesa.restaurante_id})
            uno = asyncio.create_task(local.mover(primero))
            await _esperan(1)
            dos = asyncio.create_task(local.mover(segundo))
            await _esperan(2)
            await otra.commit()
            respuestas = await asyncio.wait_for(asyncio.gather(uno, dos), PLAZO_S)
    assert [(r.status_code, r.json()) for r in respuestas] == [
        (200, {"activo": primero}),
        (200, {"activo": segundo}),
    ]
    assert await local.valor() is segundo
    assert _del_interruptor(caplog) == registro


@pytest.mark.ac("AC-36.8")
async def test_dos_cambios_a_la_vez_sin_la_fila_la_crean_una_vez(
    local: Local, caplog: pytest.LogCaptureFixture
) -> None:
    """Falta la fila y las dos peticiones la quieren crear: ninguna da un 409 ni un 500."""
    parametros = {"r": local.mesa.restaurante_id}
    async with local.mesa.fabrica() as s:
        await s.execute(
            text(
                "DELETE FROM permiso_rol WHERE restaurante_id = :r AND rol = 'capitan' "
                "AND permiso = 'liberar_con_cargos'"
            ),
            parametros,
        )
        await s.commit()
    with caplog.at_level(logging.INFO, logger="carta"):
        async with local.mesa.fabrica() as otra:
            await otra.execute(
                text(
                    "INSERT INTO permiso_rol (restaurante_id, rol, permiso, permitido) "
                    "VALUES (:r, 'capitan', 'liberar_con_cargos', false)"
                ),
                parametros,
            )
            tareas = [asyncio.create_task(local.mover(True)) for _ in range(2)]
            await _esperan(2)
            await otra.rollback()
            respuestas = await asyncio.wait_for(asyncio.gather(*tareas), PLAZO_S)
    assert [(r.status_code, r.json()) for r in respuestas] == [(200, {"activo": True})] * 2
    assert await local.valor() is True
    assert _del_interruptor(caplog) == ["CAPITAN_LIBERA_ENCENDIDO"]


@pytest.mark.ac("AC-36.8")
@pytest.mark.parametrize(
    "baja",
    [
        "UPDATE operador_restaurante SET activo = false WHERE usuario_id = :u",
        "UPDATE operador_restaurante SET rol = 'gerente' WHERE usuario_id = :u",
        "UPDATE restaurante SET activo = false WHERE id = "
        "(SELECT restaurante_id FROM operador_restaurante WHERE usuario_id = :u)",
    ],
    ids=["dada de baja", "ya no es dueña", "restaurante inactivo"],
)
async def test_quien_dejo_de_ser_dueno_mientras_esperaba_no_mueve_nada(
    local: Local, caplog: pytest.LogCaptureFixture, baja: str
) -> None:
    """La cuenta se vuelve a comprobar con la fila ya tomada, como en toda acción del dueño."""
    with caplog.at_level(logging.INFO, logger="carta"):
        async with local.mesa.fabrica() as otra:
            await otra.execute(text(LA_FILA), {"r": local.mesa.restaurante_id})
            cambio = asyncio.create_task(local.mover(True))
            await _esperan(1)
            async with local.mesa.fabrica() as s:
                await s.execute(text(baja), {"u": local.usuario_id})
                await s.commit()
            await otra.commit()
            respuesta = await asyncio.wait_for(cambio, PLAZO_S)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    assert await local.valor() is False
    assert _del_interruptor(caplog) == []


# ---------------------------------------------------------------------------
# El aviso al piso
# ---------------------------------------------------------------------------


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for viva in escucha_en_proceso():
        yield viva


@pytest.mark.ac("AC-36.8")
async def test_la_linea_del_capitan_avisa_al_moverlo_y_sigue_abierta(
    local: Local, escucha: avisos.Escucha
) -> None:
    """El teléfono de Ernesto, con su línea abierta, recibe `cambio` con la versión que va a leer
    y ve (o deja de ver) el permiso; no recibe `fin`: no tiene que volver a entrar. Guardar lo
    mismo no avisa."""
    linea = await LineaCruda(
        local.token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=local.aparato
    ).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        for valor in (True, False):
            assert (await local.mover(valor)).status_code == 200
            cambio = await linea.siguiente()
            assert cambio.evento == "cambio"
            piso = await local.http.get(f"{OP}/mesas", headers=local.cabecera_ernesto)
            assert cambio.datos["etag"] == piso.headers["etag"]
            assert ("liberar_con_cargos" in piso.json()["yo"]["permisos"]) is valor
            assert (await local.mover(valor)).status_code == 200
            await linea.nada_en(0.7)  # más que el intervalo entre lecturas del restaurante
    finally:
        await linea.cerrar()
