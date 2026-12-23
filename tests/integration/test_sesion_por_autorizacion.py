"""T-4.15 · la sesión de la persona depende de la autorización del aparato (AC-41.13).

Enmienda del ADR-019 del 16 de diciembre de 2026 (decisión de Calvin): la cookie
`carta_personal` sólo vale con **la misma autorización** del aparato con la que se emitió. Cada
aprobación crea una fila nueva de `aparato_personal`, así que su id identifica la autorización y
viaja en el token (`apa`). Una baja, un vencimiento o una autorización en otro restaurante la
invalidan para siempre: si el aparato se vuelve a autorizar, el PIN otra vez.

Se prueba en cada camino que acepta la cookie de la persona: las rutas de `/op` (la dependencia
`personal_actual`), la línea `/op/eventos` (al abrir y en el siguiente aviso) y la comprobación
después del candado (`entrada.autor_activo`, `comanda._aparato_tras_candado`). El dueño en
`/admin/…/pedidos` no tiene aparato y no cambia.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import jwt
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion import limites as limites_op
from app.core.config import settings
from app.core.seguridad import COOKIE_PERSONAL, CredencialPersonal, verificar_token_personal
from app.db import async_session
from app.db.models import Comanda, Mesa, PersonalRestaurante, Platillo, Restaurante
from app.services import aparatos, avisos, entrada
from app.services import comanda as servicio_comanda
from tests import fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, galleta
from tests.avisos_pruebas import LineaCruda, escucha_en_proceso
from tests.borde import activar as activar_borde
from tests.borde import via_borde
from tests.borrado_pruebas import borrado_fisico
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import Fabrica
from tests.integration.test_aparatos_personal import (
    _autorizar_por_codigo,
    _cookie,
    _dueno,
    _galletas,
    _sin_id,
)
from tests.personal_pruebas import alguien_espera_un_candado, aparato_del_valor, token_de

OP = "/api/v1/op"
A = "/api/v1/admin"
PIN = "1234"


async def _baja(
    cliente: AsyncClient, restaurante: Restaurante, dueno: dict[str, str], valor: str
) -> None:
    baja = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/aparatos/{aparato_del_valor(valor)}/baja",
        headers=dueno,
    )
    assert baja.status_code == 204, baja.text


async def _entrar(
    cliente: AsyncClient, restaurante: Restaurante, persona: PersonalRestaurante, valor: str
) -> str:
    """`POST /op/entrar` con el PIN desde el aparato `valor`; devuelve la cookie de la persona."""
    entra = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(persona.id), "pin": PIN},
        headers=_cookie(galleta(valor)),
    )
    assert entra.status_code == 200, entra.text
    return _galletas(entra)[COOKIE_PERSONAL].value


async def _pide_pin(
    cliente: AsyncClient,
    restaurante: Restaurante,
    persona: PersonalRestaurante,
    token: str,
    nuevo: str,
) -> None:
    """La cookie vieja ya no vale en el aparato reautorizado (401, el PIN otra vez), la lista de
    nombres sí, y tras el PIN la persona vuelve a operar."""
    for ruta in ("/mesas", "/comandas", "/eventos"):
        fuera = await cliente.get(
            f"{OP}{ruta}",
            headers={
                **_cookie(f"{COOKIE_PERSONAL}={token}", galleta(nuevo)),
                "Sec-Fetch-Site": "same-origin",
                "Sec-Fetch-Mode": "cors",
            },
        )
        assert fuera.status_code == 401, (ruta, fuera.text)
        assert _sin_id(fuera)["codigo"] == "SESION_REVOCADA"
    nombres = await cliente.get(
        f"{OP}/personal/{restaurante.slug}", headers=_cookie(galleta(nuevo))
    )
    assert nombres.status_code == 200
    otra = await _entrar(cliente, restaurante, persona, nuevo)
    assert verificar_token_personal(otra).aparato_id == aparato_del_valor(nuevo)
    dentro = await cliente.get(
        f"{OP}/mesas", headers=_cookie(f"{COOKIE_PERSONAL}={otra}", galleta(nuevo))
    )
    assert dentro.status_code == 200, dentro.text


# ---------------------------------------------------------------------------
# Rutas de /op
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.13")
async def test_baja_y_nueva_autorizacion_a_los_cinco_minutos_piden_el_pin(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """El escenario de la Spec 003: Luis dentro en la tablet de la barra; Doña Lupe la da de baja
    y la vuelve a autorizar enseguida (mucho antes de las 12 h de la cookie)."""
    lupe = await _dueno(sesion, restaurante)
    luis = await fabrica_personal(restaurante, nombre="Luis")
    barra = await _autorizar_por_codigo(cliente, restaurante, lupe, "Tablet de la barra")
    token = await _entrar(cliente, restaurante, luis, barra)
    assert verificar_token_personal(token).aparato_id == aparato_del_valor(barra)
    dentro = _cookie(f"{COOKIE_PERSONAL}={token}", galleta(barra))
    assert (await cliente.get(f"{OP}/mesas", headers=dentro)).status_code == 200
    await _baja(cliente, restaurante, lupe, barra)
    nueva = await _autorizar_por_codigo(
        cliente, restaurante, lupe, "Tablet de la barra", galleta(barra)
    )
    assert aparato_del_valor(nueva) != aparato_del_valor(barra)
    await _pide_pin(cliente, restaurante, luis, token, nueva)
    # La cookie vieja con el aparato viejo tampoco: el aparato de baja no vuelve.
    assert (await cliente.get(f"{OP}/mesas", headers=dentro)).status_code == 403


@pytest.mark.ac("AC-41.13")
async def test_tras_tres_dias_sin_uso_y_nueva_autorizacion_pide_el_pin(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """El vencimiento con la hora de la base, como en T-3.27: `ultimo_uso_en` hacia atrás."""
    lupe = await _dueno(sesion, restaurante)
    luis = await fabrica_personal(restaurante, nombre="Luis")
    barra = await _autorizar_por_codigo(cliente, restaurante, lupe, "Tablet de la barra")
    token = await _entrar(cliente, restaurante, luis, barra)
    await sesion.execute(
        text(
            "UPDATE aparato_personal SET ultimo_uso_en = now() - interval '3 days 1 second' "
            "WHERE id = :a"
        ),
        {"a": aparato_del_valor(barra)},
    )
    await sesion.commit()
    vencido = await cliente.get(
        f"{OP}/mesas", headers=_cookie(f"{COOKIE_PERSONAL}={token}", galleta(barra))
    )
    assert vencido.status_code == 403
    nueva = await _autorizar_por_codigo(
        cliente, restaurante, lupe, "Tablet de la barra", galleta(barra)
    )
    await _pide_pin(cliente, restaurante, luis, token, nueva)


@pytest.mark.ac("AC-41.13")
async def test_autorizarlo_en_otro_restaurante_y_volver_pide_el_pin(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    ceiba = restaurante
    otro = await fabrica_restaurante()
    lupe = await _dueno(sesion, ceiba)
    dueno_otro = await _dueno(sesion, otro)
    luis = await fabrica_personal(ceiba, nombre="Luis")
    telefono = await _autorizar_por_codigo(cliente, ceiba, lupe, "Teléfono de Luis")
    token = await _entrar(cliente, ceiba, luis, telefono)
    en_otro = await _autorizar_por_codigo(cliente, otro, dueno_otro, "Luis", galleta(telefono))
    de_vuelta = await _autorizar_por_codigo(
        cliente, ceiba, lupe, "Teléfono de Luis", galleta(en_otro)
    )
    await _pide_pin(cliente, ceiba, luis, token, de_vuelta)


@pytest.mark.ac("AC-41.13")
async def test_con_la_misma_autorizacion_sigue_dentro(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    mesa: Mesa,
    platillo: Platillo,
) -> None:
    """Con la misma autorización nada cambia: lee, actúa, renueva el uso del aparato (sin cambiar
    su id) y sigue dentro; otra persona en la misma tablet también (AC-41.4)."""
    lupe = await _dueno(sesion, restaurante)
    luis = await fabrica_personal(restaurante, nombre="Luis")
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    barra = await _autorizar_por_codigo(cliente, restaurante, lupe, "Tablet de la barra")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    token = await _entrar(cliente, restaurante, luis, barra)
    cabecera = _cookie(f"{COOKIE_PERSONAL}={token}", galleta(barra))
    await sesion.execute(
        text("UPDATE aparato_personal SET ultimo_uso_en = now() - interval '2 days' WHERE id = :a"),
        {"a": aparato_del_valor(barra)},
    )
    await sesion.commit()
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    atendida = await cliente.post(f"{OP}/comandas/{comanda_id}/atender", headers=cabecera)
    assert atendida.status_code == 200, atendida.text
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    otra = await _entrar(cliente, restaurante, marisol, barra)
    assert (
        await cliente.get(
            f"{OP}/mesas", headers=_cookie(f"{COOKIE_PERSONAL}={otra}", galleta(barra))
        )
    ).status_code == 200


@pytest.mark.ac("AC-41.13")
async def test_la_cookie_del_aparato_de_baja_no_agota_el_cubo_del_aparato_nuevo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revisión de la maestra, B1: quien se lleva el teléfono dado de baja (AC-41.5) conserva una
    cookie con firma válida 12 h. Si el cubo del límite fuera sólo de la persona, la gastaría
    desde cualquier IP y sin aparato (403 cada vez) y dejaría a Luis con 429 en su aparato
    nuevo. El cubo es de la persona **y** la autorización (`apa`)."""
    lupe = await _dueno(sesion, restaurante)
    luis = await fabrica_personal(restaurante, nombre="Luis")
    robado = await _autorizar_por_codigo(cliente, restaurante, lupe, "Teléfono de Luis")
    viejo = await _entrar(cliente, restaurante, luis, robado)
    await _baja(cliente, restaurante, lupe, robado)
    nuevo = await _autorizar_por_codigo(cliente, restaurante, lupe, "Teléfono nuevo")
    token = await _entrar(cliente, restaurante, luis, nuevo)
    activar_borde(monkeypatch)
    monkeypatch.setattr(limites_op.por_persona, "limite", 5)
    limites_op.vaciar()
    for _ in range(5):
        fuera = await cliente.get(
            f"{OP}/mesas",
            headers={
                **_cookie(f"{COOKIE_PERSONAL}={viejo}"),
                SIN_APARATO: "1",
                **via_borde("198.51.100.7"),
            },
        )
        assert fuera.status_code == 403, fuera.text
    dentro = await cliente.get(
        f"{OP}/mesas",
        headers={
            **_cookie(f"{COOKIE_PERSONAL}={token}", galleta(nuevo)),
            **via_borde("203.0.113.20"),
        },
    )
    assert dentro.status_code == 200, dentro.text


@pytest.mark.ac("AC-41.13")
async def test_una_cookie_de_antes_del_cambio_no_vale(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """Un token emitido antes de T-4.15 no lleva `apa`: no vale (401 y el PIN una vez más). Uno
    con un `apa` que no es un UUID, tampoco."""
    persona = await fabrica_personal(restaurante)
    _, valor = await autorizar(sesion, restaurante.id)
    emitida = await sesion.scalar(select(text("clock_timestamp()")))
    assert emitida is not None
    ahora = datetime.now(UTC)
    base: dict[str, Any] = {
        "iss": "carta",
        "aud": "carta:personal",
        "sub": str(persona.id),
        "rid": str(restaurante.id),
        "emi": int((emitida - datetime(1970, 1, 1, tzinfo=UTC)) / timedelta(microseconds=1)),
        "iat": int(ahora.timestamp()) - 1,
        "exp": int(ahora.timestamp()) + 3600,
    }
    for carga in (base, {**base, "apa": "no-es-un-uuid"}):
        viejo = jwt.encode(carga, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO)
        respuesta = await cliente.get(
            f"{OP}/mesas", headers=_cookie(f"{COOKIE_PERSONAL}={viejo}", galleta(valor))
        )
        assert respuesta.status_code == 401
        assert _sin_id(respuesta)["codigo"] == "TOKEN_INVALIDO"
    bueno = jwt.encode(
        {**base, "apa": str(aparato_del_valor(valor))},
        settings.SECRET_KEY,
        algorithm=settings.JWT_ALGORITMO,
    )
    assert (
        await cliente.get(
            f"{OP}/mesas", headers=_cookie(f"{COOKIE_PERSONAL}={bueno}", galleta(valor))
        )
    ).status_code == 200


@pytest.mark.ac("AC-41.13")
async def test_la_version_no_vale_con_otra_autorizacion(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """`version_para` (la de `GET /op/mesas` y la de la línea en cada aviso o latido) exige que el
    aparato sea el de la cookie, aunque los dos estén autorizados."""
    persona = await fabrica_personal(restaurante)
    uno, _ = await autorizar(sesion, restaurante.id, "Uno")
    otro, _ = await autorizar(sesion, restaurante.id, "Otro")
    foto = await servicio_comanda.leer_foto(sesion, restaurante.id)
    credencial = CredencialPersonal(persona.id, restaurante.id, datetime.now(UTC), uno.id)
    assert servicio_comanda.version_para(foto, credencial, uno.id).startswith('"')
    with pytest.raises(avisos.SinAcceso) as error:
        servicio_comanda.version_para(foto, credencial, otro.id)
    assert error.value.motivo == "sesion_revocada"


# ---------------------------------------------------------------------------
# El dueño en /admin/…/pedidos no tiene aparato: no cambia
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.13")
async def test_el_dueno_en_pedidos_en_vivo_no_cambia(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    mesa: Mesa,
    platillo: Platillo,
) -> None:
    """Con una baja y una nueva autorización de por medio, el dueño sigue leyendo y actuando en
    su panel sin ningún aparato (T-3.7)."""
    lupe = await _dueno(sesion, restaurante)
    luis = await fabrica_personal(restaurante, nombre="Luis")
    barra = await _autorizar_por_codigo(cliente, restaurante, lupe, "Tablet de la barra")
    await _entrar(cliente, restaurante, luis, barra)
    await _baja(cliente, restaurante, lupe, barra)
    await _autorizar_por_codigo(cliente, restaurante, lupe, "Tablet de la barra", galleta(barra))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    base = f"{A}/restaurantes/{restaurante.id}"
    vivo = await cliente.get(f"{base}/mesas-vivo", headers=lupe)
    assert vivo.status_code == 200, vivo.text
    atendida = await cliente.post(f"{base}/pedidos/comandas/{comanda_id}/atender", headers=lupe)
    assert atendida.status_code == 200, atendida.text


# ---------------------------------------------------------------------------
# La línea /op/eventos (datos confirmados y escucha real)
# ---------------------------------------------------------------------------


@dataclass
class Confirmado:
    restaurante_id: UUID
    usuario_id: UUID
    token: str
    aparato_id: UUID
    cookie: str


@pytest.fixture
async def confirmado(esquema_migrado: str) -> AsyncIterator[Confirmado]:
    """Datos **confirmados** (los avisos sólo salen al confirmar); se borran al final."""
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        operador = await fabricas.crear_operador(s, restaurante)
        persona = await fabricas.crear_personal(s, restaurante, nombre="Luis")
        aparato, cookie = await autorizar(s, restaurante.id, nombre="Tablet de la barra")
        token = await token_de(s, persona, aparato_id=aparato.id)
        datos = Confirmado(restaurante.id, operador.usuario_id, token, aparato.id, cookie)
    try:
        yield datos
    finally:
        async with async_session() as s:
            async with borrado_fisico(s):
                await s.execute(
                    text("DELETE FROM restaurante WHERE id = :r"), {"r": datos.restaurante_id}
                )
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": datos.usuario_id})
            await s.commit()


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for escucha in escucha_en_proceso():
        yield escucha


@pytest.mark.ac("AC-41.13")
async def test_la_linea_abierta_recibe_fin_y_no_vuelve_con_la_nueva_autorizacion(
    confirmado: Confirmado, escucha: avisos.Escucha
) -> None:
    """Baja y nueva autorización con la línea abierta: `fin` con `aparato_no_autorizado` (que
    la app ya maneja) y, con la autorización nueva, la línea no abre sin PIN (401)."""
    linea = await LineaCruda(
        confirmado.token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=confirmado.cookie
    ).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        async with async_session() as s:
            await aparatos.dar_de_baja(
                s, confirmado.restaurante_id, confirmado.usuario_id, confirmado.aparato_id
            )
            _, nueva = await autorizar(s, confirmado.restaurante_id, nombre="Tablet de la barra")
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "aparato_no_autorizado")
        await linea.esperar_fin()
    finally:
        await linea.cerrar()
    otra = await LineaCruda(
        confirmado.token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=nueva
    ).abrir()
    try:
        await otra.esperar_fin()
        assert otra.estado == 401
        assert b"SESION_REVOCADA" in otra.cuerpo
    finally:
        await otra.cerrar()
    assert avisos.registro.total == 0


# ---------------------------------------------------------------------------
# Después del candado: baja y nueva autorización mientras la acción espera
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.13")
@pytest.mark.parametrize("accion", ["atender", "todo_bien"])
async def test_baja_y_nueva_autorizacion_mientras_la_accion_espera_su_candado(
    motor_pruebas: Any, accion: str
) -> None:
    """La acción pasó la dependencia con la autorización A; mientras espera el candado de la
    sesión, el dueño da de baja A y autoriza el aparato otra vez (B). Al soltarse, la acción no
    se hace. Lo protege la comprobación de siempre tras el candado (`comanda._aparato_tras_candado`
    y `entrada.autor_activo`, con `aparatos.autorizacion_vigente` sobre el id de la cookie del
    aparato, que ya cubre AC-41.9), no el `apa` del token: como una autorización nueva es otra
    fila y A nunca revive, esa comprobación es la garantía de AC-41.13 después del candado. Esta
    prueba la fija para el caso de la baja seguida de una autorización nueva."""
    from tests.comanda_pruebas import mesa_confirmada

    async with mesa_confirmada(motor_pruebas) as real:
        invitado = await real.comensal()
        await real.agregar(invitado)
        await real.confirmar(invitado)
        async with real.fabrica() as s:
            restaurante = await s.get(Restaurante, real.restaurante_id)
            assert restaurante is not None
            persona = await fabricas.crear_personal(s, restaurante)
            operador = await fabricas.crear_operador(s, restaurante)
            aparato, _ = await autorizar(s, real.restaurante_id)
            comanda_id = await s.scalar(
                select(Comanda.id).where(Comanda.sesion_id == invitado.sesion_id)
            )
        assert comanda_id is not None
        rid, sid = real.restaurante_id, invitado.sesion_id
        try:

            async def hacer() -> object:
                async with real.fabrica() as s:
                    if accion == "atender":
                        return await servicio_comanda.atender(
                            s, rid, comanda_id, persona.id, aparato_id=aparato.id
                        )
                    autor = entrada.AutorPersonal(personal_id=persona.id, aparato_id=aparato.id)
                    return await entrada.todo_bien(s, rid, sid, autor)

            async with real.fabrica() as candado:
                await candado.execute(
                    text("SELECT id FROM sesion_grupal WHERE id = :x FOR UPDATE"), {"x": sid}
                )
                tarea = asyncio.create_task(hacer())
                await alguien_espera_un_candado()
                async with real.fabrica() as s:
                    await aparatos.dar_de_baja(s, rid, operador.usuario_id, aparato.id)
                    await autorizar(s, rid)
                await candado.rollback()
            with pytest.raises(Exception) as error:
                await asyncio.wait_for(tarea, 5)
            assert getattr(error.value, "codigo", None) == "APARATO_NO_AUTORIZADO"
            async with real.fabrica() as s:
                estado = await s.scalar(
                    text("SELECT estado::text FROM comanda WHERE id = :c"), {"c": comanda_id}
                )
                marcas = await s.scalar(
                    text(
                        "SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s "
                        "AND paso = 'todo_bien'"
                    ),
                    {"s": sid},
                )
            assert (estado, marcas) == ("abierta", 0)
        finally:
            async with real.fabrica() as s:
                async with borrado_fisico(s):
                    await s.execute(
                        text("DELETE FROM operador_restaurante WHERE id = :o"), {"o": operador.id}
                    )
                    await s.execute(
                        text("DELETE FROM usuario WHERE id = :u"), {"u": operador.usuario_id}
                    )
                await s.commit()


def test_el_id_de_la_autorizacion_viaja_en_la_cookie() -> None:
    """Ida y vuelta del token con `apa`."""
    apa = uuid4()
    from app.core.seguridad import emitir_token_personal

    token = emitir_token_personal(CredencialPersonal(uuid4(), uuid4(), datetime.now(UTC), apa))
    assert verificar_token_personal(token).aparato_id == apa
