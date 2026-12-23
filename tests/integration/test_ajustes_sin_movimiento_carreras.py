"""T-4.55 · los tiempos de una mesa sin movimiento con **conexiones de verdad** (AC-30.15): dos
personas que guardan a la vez, el logo y los tiempos juntos, y la línea del teléfono del personal.
Lo demás, por HTTP con la transacción de siempre, en `test_ajustes_sin_movimiento.py`.

`operadores.actualizar_restaurante` toma siempre `restaurante` y después `ajuste_restaurante`, y
compara los cuatro tiempos con lo que lee ya con la fila tomada. Entonces:

- de dos cambios que por separado valen y juntos no, entra el primero y el segundo recibe el 422 que
  dice qué va después de qué; nunca un 500 ni el mensaje genérico del CHECK;
- dos `PATCH` que traen tiempos y otra cosa (logo, nombre) se forman y pasan los dos.

El orden se fuerza con una tercera conexión que retiene la fila que las dos quieren, o con una pausa
dentro de la transacción; nunca con esperas fijas (skill `/pruebas` §3).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.firebase import obtener_verificador
from app.core.seguridad import COOKIE_PERSONAL
from app.db import async_session
from app.db.models import Restaurante, Usuario
from app.main import app
from app.services import avisos, sin_movimiento
from tests import fabricas
from tests.aparato_pruebas import aparatos_de_prueba
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.avisos_pruebas import LineaCruda, cliente_confirmado, escucha_en_proceso
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.personal_pruebas import cabecera_de, token_de

OP = "/api/v1/op"
A = "/api/v1/admin"
PLAZO_S = 15


@dataclass
class Local:
    http: AsyncClient
    mesa: MesaReal
    lupe: dict[str, str]
    marisol: dict[str, str]
    token: str
    aparato: str

    @property
    def rid(self) -> UUID:
        return self.mesa.restaurante_id

    def guardar(self, mas: dict[str, Any] | None = None, **tiempos: Any) -> asyncio.Task[Response]:
        cuerpo = {"mesas_sin_movimiento": tiempos, **(mas or {})}
        return asyncio.create_task(
            self.http.patch(f"{A}/restaurantes/{self.rid}", headers=self.lupe, json=cuerpo)
        )

    async def tiempos(self) -> tuple[int, ...]:
        async with self.mesa.fabrica() as s:
            fila = (
                await s.execute(
                    text(
                        "SELECT estatus_amarillo_min, estatus_rojo_min, revisar_min, "
                        "cerrar_primero_min FROM ajuste_restaurante WHERE restaurante_id = :r"
                    ),
                    {"r": self.rid},
                )
            ).one()
            return tuple(fila)


@pytest.fixture
async def local(motor_pruebas: AsyncEngine) -> AsyncIterator[Local]:
    app.dependency_overrides[obtener_verificador] = lambda: VERIFICADOR_DE_PRUEBA
    usuario_id: UUID | None = None
    try:
        async with mesa_confirmada(motor_pruebas) as mesa, await cliente_confirmado() as http:
            async with async_session() as s:
                restaurante = await s.get(Restaurante, mesa.restaurante_id)
                assert restaurante is not None
                marisol = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
                operador = await fabricas.crear_operador(s, restaurante)
                usuario = await s.get(Usuario, operador.usuario_id)
                assert usuario is not None
                usuario_id = usuario.id
                armado = Local(
                    http=http,
                    mesa=mesa,
                    lupe=cabecera_admin(usuario.firebase_uid),
                    marisol=await cabecera_de(s, marisol),
                    token=await token_de(s, marisol),
                    aparato=await aparatos_de_prueba.de(s, restaurante.id),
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


# Dos cambios que valen contra lo guardado (20, 40, 80, 120) y no juntos, con lo que recibe el
# segundo y lo que queda, en cada orden.
SUBE_EL_ROJO: dict[str, Any] = {"rojo_min": 75}
BAJA_REVISAR: dict[str, Any] = {"revisar_min": 60}


@pytest.mark.ac("AC-30.15")
@pytest.mark.parametrize("retiene", ["restaurante", "ajuste_restaurante"])
@pytest.mark.parametrize(
    ("primero", "segundo", "mensaje", "queda"),
    [
        (
            SUBE_EL_ROJO,
            BAJA_REVISAR,
            "Revisar va después del rojo, que está en 75 min.",
            (20, 75, 80, 120),
        ),
        (
            BAJA_REVISAR,
            SUBE_EL_ROJO,
            "Revisar va después del rojo, que está en 75 min.",
            (20, 40, 60, 120),
        ),
    ],
    ids=["gana el rojo", "gana revisar"],
)
async def test_dos_cambios_que_juntos_no_valen_entra_el_primero_y_el_otro_lee_por_que(
    local: Local,
    retiene: str,
    primero: dict[str, Any],
    segundo: dict[str, Any],
    mensaje: str,
    queda: tuple[int, ...],
) -> None:
    columna = "id" if retiene == "restaurante" else "restaurante_id"
    async with local.mesa.fabrica() as otra:
        await otra.execute(
            text(f"SELECT 1 FROM {retiene} WHERE {columna} = :r FOR NO KEY UPDATE"),
            {"r": local.rid},
        )
        uno = local.guardar(**primero)
        await _esperan(1)
        dos = local.guardar(**segundo)
        await _esperan(2)
        await otra.commit()
        entro, rechazado = await asyncio.wait_for(asyncio.gather(uno, dos), PLAZO_S)
    assert entro.status_code == 200, entro.text
    assert rechazado.status_code == 422, rechazado.text
    error = rechazado.json()["error"]
    assert (error["codigo"], error["mensaje"]) == ("PAYLOAD_INVALIDO", mensaje)
    assert [e["campo"] for e in error["detalles"]["errores"]] == [
        "body.mesas_sin_movimiento.revisar_min"
    ]
    assert await local.tiempos() == queda


@pytest.mark.ac("AC-30.15")
async def test_un_cambio_a_mano_en_la_base_tambien_se_compara(local: Local) -> None:
    """Calvin puede cambiar esa fila por SQL, sin tomar la del restaurante. Con su rojo en 75 a medio
    confirmar, Doña Lupe guarda revisar en 60: espera, compara con el 75 y lee por qué no; sin el
    candado sobre los ajustes compararía con el 40 de antes y toparía con el CHECK."""
    async with local.mesa.fabrica() as otra:
        await otra.execute(
            text("UPDATE ajuste_restaurante SET estatus_rojo_min = 75 WHERE restaurante_id = :r"),
            {"r": local.rid},
        )
        guarda = local.guardar(revisar_min=60)
        await _esperan(1)
        await otra.commit()
        respuesta = await asyncio.wait_for(guarda, PLAZO_S)
    assert respuesta.status_code == 422, respuesta.text
    assert respuesta.json()["error"]["mensaje"] == (
        "Revisar va después del rojo, que está en 75 min."
    )
    assert await local.tiempos() == (20, 75, 80, 120)


@pytest.mark.ac("AC-30.15")
@pytest.mark.parametrize("con_logo_primero", [True, False])
async def test_el_logo_y_los_tiempos_juntos_no_se_abrazan_con_otro_que_guarda(
    local: Local, monkeypatch: pytest.MonkeyPatch, con_logo_primero: bool
) -> None:
    """El primero se detiene con `restaurante` tomada y antes de `ajuste_restaurante`. El segundo
    trae tiempos y otra columna del restaurante: si empezara por los ajustes, cada uno tendría la
    fila que quiere el otro. Mientras tanto el personal sigue leyendo su piso y nadie que sólo
    referencie al restaurante espera."""
    dentro, sigue = asyncio.Event(), asyncio.Event()
    aplicar = sin_movimiento.aplicar

    async def con_pausa(*args: Any, **kwargs: Any) -> None:
        if not dentro.is_set():
            dentro.set()
            await sigue.wait()
        await aplicar(*args, **kwargs)

    monkeypatch.setattr(sin_movimiento, "aplicar", con_pausa)
    con_logo = {"logo_url": "https://ejemplo.mx/logo.png"}
    con_nombre = {"nombre": "La Ceiba de Lupe"}
    de_uno, de_otro = (con_logo, con_nombre) if con_logo_primero else (con_nombre, con_logo)
    uno = local.guardar(de_uno, amarillo_min=15)
    try:
        await asyncio.wait_for(dentro.wait(), PLAZO_S)
        otro = local.guardar(de_otro, revisar_min=60)
        await _esperan(1)
        piso = await asyncio.wait_for(local.http.get(f"{OP}/mesas", headers=local.marisol), PLAZO_S)
        assert piso.status_code == 200 and piso.json()["ajustes"]["amarillo_min"] == 20
        async with local.mesa.fabrica() as s:  # una llave foránea hacia el restaurante no espera
            await s.execute(text("SET LOCAL lock_timeout = '2s'"))
            await s.execute(
                text("INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'Postres')"),
                {"r": local.rid},
            )
            await s.rollback()
        assert not uno.done() and not otro.done()
    finally:
        sigue.set()
    respuestas = await asyncio.wait_for(asyncio.gather(uno, otro), PLAZO_S)
    assert [r.status_code for r in respuestas] == [200, 200], [r.text for r in respuestas]
    assert await local.tiempos() == (15, 40, 60, 120)
    ultima = respuestas[1].json()
    assert (ultima["logo_url"], ultima["nombre"]) == (con_logo["logo_url"], con_nombre["nombre"])


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for instalada in escucha_en_proceso():
        yield instalada


@pytest.mark.ac("AC-30.15")
async def test_la_linea_del_personal_avisa_al_guardar_y_no_si_nada_cambio(
    local: Local, escucha: avisos.Escucha
) -> None:
    """El teléfono de Marisol, con su línea abierta, recibe `cambio` con la versión que va a leer, y
    lee los tiempos nuevos: nadie recarga. Guardar lo mismo no avisa."""
    linea = await LineaCruda(
        local.token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=local.aparato
    ).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        cambios: tuple[dict[str, Any], ...] = (
            {"revisar_min": 60},
            {"sonidos": {"rojo": True}},
        )
        for cambio in cambios:
            guardado = await local.guardar(**cambio)
            assert guardado.status_code == 200, guardado.text
            aviso = await linea.siguiente()
            assert aviso.evento == "cambio"
            piso = await local.http.get(f"{OP}/mesas", headers=local.marisol)
            assert aviso.datos["etag"] == piso.headers["etag"]
            ajustes = piso.json()["ajustes"]
            assert {k: ajustes[k] for k in guardado.json()["mesas_sin_movimiento"]} == (
                guardado.json()["mesas_sin_movimiento"]
            )
            assert (await local.guardar(**cambio)).status_code == 200
            await linea.nada_en(0.7)  # más que el intervalo entre lecturas del restaurante
    finally:
        await linea.cerrar()
