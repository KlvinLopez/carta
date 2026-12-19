"""T-4.13: tope de personas nuevas por red y mesa (AC-33.9, Spec 001, enmienda del 16 de
diciembre), **en su sentido nuevo desde T-4.22** (Spec 004, AC-42.13 y AC-42.12): el tope sólo
cierra la ventana de la variante cómoda. Pasado el tope, quien escaneó necesita la llave
(`LLAVE_NECESARIA`), nunca queda en solicitud, y con una llave entra igual. Por HTTP con la
transacción de la prueba y, para la carrera en el borde del tope, con conexiones reales y datos
confirmados (skill /pruebas §3). Todo restaurante de este módulo está en la variante cómoda y
cada `_entrar` va sin llave (`SIN_LLAVE`).

El tope es [supuesto] 6 personas nuevas por cubo de IP y mesa en 10 min; quien abre la mesa no
cuenta (brief de T-4.13, punto 2): con la mesa recién abierta entran el anfitrión y 6 más, y la
séptima persona **contada** necesita la llave.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.errores import ErrorCarta
from app.core.seguridad import COOKIE_INVITADO
from app.db.models import AjusteRestaurante, Mesa, Restaurante, SesionGrupal, SolicitudEntrada
from app.services import entrada, tope_entradas
from tests import borde
from tests.entrada_pruebas import valor_de
from tests.fabricas import codigo_de_mesa
from tests.integration.test_entrada_mesa import _borrar_restaurante, _esperar_bloqueo
from tests.invitado_pruebas import P
from tests.llave_pruebas import SIN_LLAVE

WIFI = "198.51.100.7"
DATOS_MOVILES = "203.0.113.40"


class Reloj:
    def __init__(self) -> None:
        self.ahora = 1000.0

    def __call__(self) -> float:
        return self.ahora


@pytest.fixture
def reloj(monkeypatch: pytest.MonkeyPatch) -> Iterator[Reloj]:
    r = Reloj()
    monkeypatch.setattr(tope_entradas.tope, "reloj", r)
    yield r


@pytest.fixture
def via_borde(monkeypatch: pytest.MonkeyPatch) -> None:
    """IP distintas por la cabecera del borde (T-2.8), como en staging."""
    borde.activar(monkeypatch)


@pytest.fixture
async def comoda(sesion: AsyncSession, restaurante: Restaurante) -> None:
    """El restaurante de la prueba en la variante cómoda: el tope sólo decide su ventana."""
    await sesion.execute(
        update(Restaurante)
        .where(Restaurante.id == restaurante.id)
        .values(variante_entrada="comoda")
    )
    await sesion.commit()
    await sesion.refresh(restaurante)


async def _entrar(
    cliente: AsyncClient,
    codigo: str,
    ip: str,
    *,
    invitado: str | None = None,
    con_llave: bool = False,
) -> Response:
    """Unirse desde la red `ip`: por la ventana de la variante cómoda o, con `con_llave`, con la
    llave del dueño de pruebas (`tests/llave_pruebas.py`)."""
    cuerpo: dict[str, Any] = {"codigo_mesa": codigo}
    cabeceras = borde.via_borde(ip)
    if not con_llave:
        cabeceras[SIN_LLAVE] = "1"
    if invitado:
        cabeceras["Cookie"] = f"{COOKIE_INVITADO}={invitado}"
    return await cliente.post(f"{P}/sesion/entrar", json=cuerpo, headers=cabeceras)


async def _llenar(cliente: AsyncClient, codigo: str, ip: str, n: int) -> list[str]:
    """El anfitrión y `n` personas nuevas más desde `ip`; devuelve sus pases."""
    pases = []
    for _ in range(n + 1):
        respuesta = await _entrar(cliente, codigo, ip)
        assert respuesta.status_code == 200, respuesta.json()
        pase = valor_de(respuesta, COOKIE_INVITADO)
        assert pase
        pases.append(pase)
    return pases


def borde_cubo(ip: str) -> str:
    return ip  # una IPv4 es su propio cubo (`limites.cubo_de`)


def _pide_por_tope(respuesta: Response) -> None:
    """Pasado el tope, la ventana se cierra para esa red: la llave, sin solicitud (A14)."""
    assert respuesta.status_code == 409, respuesta.json()
    assert respuesta.json()["error"]["codigo"] == "LLAVE_NECESARIA"


@pytest.mark.ac("AC-33.9", "AC-42.13", "AC-42.12")
async def test_la_septima_persona_nueva_por_el_mismo_wifi_necesita_la_llave(
    cliente: AsyncClient,
    mesa: Mesa,
    via_borde: None,
    comoda: None,
    reloj: Reloj,
    sesion: AsyncSession,
) -> None:
    await _llenar(cliente, mesa.codigo_publico, WIFI, 6)  # la sexta contada entra
    septima = await _entrar(cliente, mesa.codigo_publico, WIFI)
    _pide_por_tope(septima)
    assert valor_de(septima, "carta_solicitud") is None  # la cookie que retiró T-4.26
    assert (await sesion.scalars(select(SolicitudEntrada))).all() == []
    # Con la llave nadie queda fuera por el tope.
    con_llave = await _entrar(cliente, mesa.codigo_publico, WIFI, con_llave=True)
    assert con_llave.status_code == 200, con_llave.json()


@pytest.mark.ac("AC-33.9")
async def test_otra_red_entra_directo_y_otra_mesa_tiene_su_propio_tope(
    cliente: AsyncClient,
    mesa: Mesa,
    fabrica_mesa: Any,
    restaurante: Restaurante,
    via_borde: None,
    comoda: None,
    reloj: Reloj,
) -> None:
    await _llenar(cliente, mesa.codigo_publico, WIFI, 6)
    _pide_por_tope(await _entrar(cliente, mesa.codigo_publico, WIFI))
    assert (await _entrar(cliente, mesa.codigo_publico, DATOS_MOVILES)).status_code == 200
    otra = await fabrica_mesa(restaurante)
    await _llenar(cliente, otra.codigo_publico, WIFI, 6)


@pytest.mark.ac("AC-33.9")
async def test_reanudar_no_cuenta(
    cliente: AsyncClient, mesa: Mesa, via_borde: None, comoda: None, reloj: Reloj
) -> None:
    """Un miembro que vuelve con su pase se reanuda siempre (AC-01.4), con el tope lleno y sin
    gastarlo: con cinco contadas y veinte reanudaciones, la sexta persona nueva entra."""
    pases = await _llenar(cliente, mesa.codigo_publico, WIFI, 5)
    for _ in range(4):
        for pase in pases:
            r = await _entrar(cliente, mesa.codigo_publico, WIFI, invitado=pase)
            assert r.status_code == 200, r.json()
    assert (await _entrar(cliente, mesa.codigo_publico, WIFI)).status_code == 200
    _pide_por_tope(await _entrar(cliente, mesa.codigo_publico, WIFI))
    r = await _entrar(cliente, mesa.codigo_publico, WIFI, invitado=pases[3])
    assert r.status_code == 200, r.json()


@pytest.mark.ac("AC-33.9")
async def test_la_ventana_se_vence(
    cliente: AsyncClient, mesa: Mesa, via_borde: None, comoda: None, reloj: Reloj
) -> None:
    await _llenar(cliente, mesa.codigo_publico, WIFI, 6)
    reloj.ahora += settings.TOPE_ENTRADAS_VENTANA_S - 1
    _pide_por_tope(await _entrar(cliente, mesa.codigo_publico, WIFI))
    reloj.ahora += 1  # diez minutos justos desde las seis: ya no cuentan
    assert (await _entrar(cliente, mesa.codigo_publico, WIFI)).status_code == 200


@pytest.mark.ac("AC-33.9")
async def test_la_ventana_es_deslizante(
    cliente: AsyncClient, mesa: Mesa, via_borde: None, comoda: None, reloj: Reloj
) -> None:
    """Tres personas en t y tres en t + 300 s: en t + 600 s las tres primeras ya no cuentan y
    caben tres más; la que sigue a esas tres necesita la llave (las de t + 300 aún cuentan)."""
    await _llenar(cliente, mesa.codigo_publico, WIFI, 3)  # anfitrión y tres contadas en t
    reloj.ahora += 300
    for _ in range(3):
        assert (await _entrar(cliente, mesa.codigo_publico, WIFI)).status_code == 200
    _pide_por_tope(await _entrar(cliente, mesa.codigo_publico, WIFI))
    reloj.ahora += 300  # t + 600: vencen las tres primeras
    for _ in range(3):
        assert (await _entrar(cliente, mesa.codigo_publico, WIFI)).status_code == 200
    _pide_por_tope(await _entrar(cliente, mesa.codigo_publico, WIFI))


@pytest.mark.ac("AC-33.9")
async def test_una_entrada_que_no_crea_a_nadie_no_gasta_el_tope(
    cliente: AsyncClient,
    mesa: Mesa,
    restaurante: Restaurante,
    via_borde: None,
    comoda: None,
    reloj: Reloj,
    sesion: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con la mesa llena (AC-33.7) cada intento reserva y devuelve su lugar en el tope: al
    liberarse un lugar, la persona entra por la ventana en vez de necesitar la llave."""
    monkeypatch.setattr(settings, "TOPE_ENTRADAS_POR_RED", 3)
    await sesion.execute(
        update(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id == restaurante.id)
        .values(max_comensales=3)
    )
    pases = await _llenar(cliente, mesa.codigo_publico, WIFI, 2)  # dos contadas de tres
    for _ in range(5):
        llena = await _entrar(cliente, mesa.codigo_publico, WIFI)
        assert llena.json()["error"]["codigo"] == "SESION_LLENA"
    sale = await cliente.post(
        f"{P}/mesa/salir",
        headers={**borde.via_borde(WIFI), "Cookie": f"{COOKIE_INVITADO}={pases[1]}"},
    )
    assert sale.status_code == 204, sale.text
    assert not tope_entradas.tope.excedido(borde_cubo(WIFI), mesa.id)
    assert (await _entrar(cliente, mesa.codigo_publico, WIFI)).status_code == 200
    assert tope_entradas.tope.excedido(borde_cubo(WIFI), mesa.id)  # ahora sí, tres contadas


@pytest.mark.ac("AC-33.9")
async def test_sin_la_cabecera_del_borde_todo_cuenta_en_directo(
    cliente: AsyncClient, mesa: Mesa, via_borde: None, comoda: None, reloj: Reloj
) -> None:
    for ip in ("192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5", "192.0.2.6"):
        r = await cliente.post(
            f"{P}/sesion/entrar",
            json={"codigo_mesa": mesa.codigo_publico},
            headers={"CF-Connecting-IP": ip, SIN_LLAVE: "1"},  # sin `X-Carta-Borde`: un cubo
        )
        assert r.status_code == 200, r.json()
    sin_borde = await cliente.post(
        f"{P}/sesion/entrar",
        json={"codigo_mesa": mesa.codigo_publico},
        headers={"CF-Connecting-IP": "192.0.2.99", SIN_LLAVE: "1"},
    )
    assert sin_borde.status_code == 200  # el anfitrión no contó: seis contadas
    _pide_por_tope(
        await cliente.post(
            f"{P}/sesion/entrar",
            json={"codigo_mesa": mesa.codigo_publico},
            headers={"CF-Connecting-IP": "192.0.2.100", SIN_LLAVE: "1"},
        )
    )
    assert (await _entrar(cliente, mesa.codigo_publico, WIFI)).status_code == 200


def test_el_tope_reserva_suelta_y_olvida_lo_que_vence() -> None:
    reloj = Reloj()
    tope = tope_entradas.TopeEntradas(reloj=reloj, max_claves=2)
    mesa = uuid4()
    reservas = [tope.reservar("a", mesa) for _ in range(settings.TOPE_ENTRADAS_POR_RED)]
    assert all(reservas) and tope.excedido("a", mesa)
    assert tope.reservar("a", mesa) is None
    primera = reservas[0]
    assert primera is not None
    tope.soltar(primera)
    assert not tope.excedido("a", mesa)
    assert tope.reservar("b", mesa) and tope.reservar("c", mesa)
    assert len(tope) == 2  # se olvidó la clave más quieta
    reloj.ahora += settings.TOPE_ENTRADAS_VENTANA_S
    assert tope.reservar("d", mesa) and len(tope) == 1


# ---------------------------------------------------------------------------
# Carrera en el borde del tope, con conexiones reales
# ---------------------------------------------------------------------------


@dataclass
class MesaReal:
    fabrica: async_sessionmaker[AsyncSession]
    restaurante_id: UUID
    mesa: Mesa

    async def entrar(self, **valores: Any) -> Any:
        """Por la ventana de la variante cómoda, desde el Wi-Fi."""
        async with self.fabrica() as s:
            try:
                return await entrada.entrar(s, self.mesa.codigo_publico, cubo=WIFI, **valores)
            except ErrorCarta as error:
                return error


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante = Restaurante(
            nombre="Carrera tope",
            slug=f"carrera-tope-{uuid4().hex[:8]}",
            variante_entrada="comoda",
        )
        s.add(restaurante)
        await s.flush()
        mesa = Mesa(restaurante_id=restaurante.id, numero=1, codigo_publico=codigo_de_mesa())
        s.add(mesa)
        await s.commit()
    try:
        yield MesaReal(fabrica, restaurante.id, mesa)
    finally:
        async with fabrica() as s:
            await _borrar_restaurante(s, restaurante.id)


def _lento(commit: Any) -> Any:
    async def commit_lento() -> None:
        await commit()
        await asyncio.sleep(0.3)

    return commit_lento


@pytest.mark.ac("AC-33.9")
async def test_dos_a_la_vez_en_el_borde_del_tope_no_pasan_las_dos(mesa_real: MesaReal) -> None:
    """Con cinco contadas, A tiene la sesión bloqueada y dos personas nuevas de la misma red
    esperan su candado; al soltarla, una entra y la otra necesita la llave. La reserva se
    decide con la sesión bloqueada y sin `await` entre comprobar y anotar, **antes** del
    `commit()`: si se comprobara antes del candado, o se anotara después de confirmar (el
    `commit()` de la primera tarda en volver y la segunda ya tiene el candado), las dos verían
    cinco y entrarían."""
    anfitrion = await mesa_real.entrar()
    assert isinstance(anfitrion, entrada.Entrada)
    for _ in range(5):
        assert isinstance(await mesa_real.entrar(), entrada.Entrada)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b, mesa_real.fabrica() as c:
        await a.scalar(
            select(SesionGrupal.id)
            .where(SesionGrupal.id == anfitrion.sesion.id)
            .with_for_update(key_share=True)
        )
        pid_b = int(await b.scalar(text("SELECT pg_backend_pid()")) or 0)
        pid_c = int(await c.scalar(text("SELECT pg_backend_pid()")) or 0)

        for s in (b, c):  # el `commit()` vuelve tarde, como bajo carga: no abre hueco
            s.commit = _lento(s.commit)  # type: ignore[method-assign]

        async def entrar_con(s: AsyncSession) -> Any:
            try:
                return await entrada.entrar(s, mesa_real.mesa.codigo_publico, cubo=WIFI)
            except ErrorCarta as error:
                return error

        tareas = [asyncio.create_task(entrar_con(b)), asyncio.create_task(entrar_con(c))]
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        await _esperar_bloqueo(mesa_real.fabrica, pid_c)
        await a.commit()
        resultados = await asyncio.wait_for(asyncio.gather(*tareas), timeout=10)
    assert sorted(type(r).__name__ for r in resultados) == ["Entrada", "ErrorCarta"]
    error = next(r for r in resultados if isinstance(r, ErrorCarta))
    assert error.codigo == "LLAVE_NECESARIA"
