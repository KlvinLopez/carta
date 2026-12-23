"""T-3.10: entrada de la mesa (Spec 001: US-29, US-33; desde T-4.22, con la llave de la Spec 004).
Por HTTP con la transacción de la prueba y, para las carreras (INV-11 extendida: la entrada y el
tope de comensales se deciden con la sesión bloqueada), con conexiones reales y datos confirmados
(skill /pruebas §3).

Cerrar o abrir la entrada se llama **por el servicio**: su ruta es de T-3.11. Las solicitudes de
entrada las dejó de crear T-4.22 y T-4.26 retiró lo que las mostraba, aprobaba y rechazaba; de
ellas sólo queda la purga de las filas guardadas (03 §7), que se prueba aquí con la fábrica.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.core.seguridad import verificar_token_invitado
from app.db.models import (
    AjusteRestaurante,
    CategoriaMenu,
    Comanda,
    ComandaOrden,
    EstadoComanda,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
)
from app.services import entrada, llaves, mesas, orden
from app.services import sesion as servicio_sesion
from tests.borrado_pruebas import borrado_fisico
from tests.entrada_pruebas import (
    autor_personal,
    cookies,
    escanear,
    miembros_en_lugar,
    poner_estado_miembro,
    poner_estado_sesion,
    solicitudes_de,
    valor_de,
)
from tests.fabricas import codigo_de_mesa, crear_solicitud
from tests.invitado_pruebas import P, con_token
from tests.invitado_pruebas import estado as leer_estado
from tests.llave_pruebas import SIN_LLAVE, entrar_con_llave


@dataclass
class Mesa7:
    """La mesa 7 de La Ceiba con sus comensales (tokens) y una persona del personal."""

    restaurante_id: UUID
    mesa_id: UUID
    codigo: str
    sesion_id: UUID
    tokens: list[str]
    personal_id: UUID
    platillo_id: UUID


@pytest.fixture
async def ceiba(
    sesion: AsyncSession,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_personal: Any,
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> Any:
    restaurante = await fabrica_restaurante(nombre="La Ceiba")
    personal = await fabrica_personal(restaurante)
    categoria = await fabrica_categoria(restaurante)
    platillo = await fabrica_platillo(restaurante, categoria)
    ids = (restaurante.id, personal.id, platillo.id)

    async def con_comensales(cliente: AsyncClient, n: int, **valores: Any) -> Mesa7:
        mesa = await fabrica_mesa(restaurante, **valores)
        tokens = []
        for _ in range(n):
            respuesta = await escanear(cliente, mesa.codigo_publico)
            assert respuesta.status_code == 200, respuesta.json()
            token = valor_de(respuesta, "carta_invitado")
            assert token
            tokens.append(token)
        sesion_id = verificar_token_invitado(tokens[0]).sesion_id if tokens else uuid4()
        return Mesa7(ids[0], mesa.id, mesa.codigo_publico, sesion_id, tokens, ids[1], ids[2])

    return con_comensales


async def _pedir(sesion: AsyncSession, mesa: Mesa7, alias: str, **valores: Any) -> SolicitudEntrada:
    """Una solicitud pendiente de la sesión de la mesa, con la fábrica: desde T-4.22 `entrar` ya
    no las crea (A14) y desde T-4.26 nadie las resuelve; sólo la purga las toca (03 §7)."""
    return await crear_solicitud(
        sesion, mesa.mesa_id, mesa.restaurante_id, sesion_id=mesa.sesion_id, alias=alias, **valores
    )


async def _cerrar_entrada(sesion: AsyncSession, mesa: Mesa7, cerrada: bool = True) -> None:
    await entrada.cambiar_entrada(
        sesion, mesa.restaurante_id, mesa.sesion_id, cerrada, autor_personal(mesa.personal_id)
    )


# ---------------------------------------------------------------------------
# AC-29.1 · la mesa se abre con el primer escaneo y guarda su hora
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.1")
async def test_el_primer_escaneo_abre_la_mesa_y_guarda_su_hora(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    antes = datetime.now(UTC)
    mesa = await ceiba(cliente, 2)
    grupal = await sesion.get(SesionGrupal, mesa.sesion_id, populate_existing=True)
    assert grupal is not None and grupal.estado == "activa"
    assert antes <= grupal.inicio <= datetime.now(UTC)
    marcas = (
        await sesion.scalars(select(MarcaCiclo).where(MarcaCiclo.sesion_id == mesa.sesion_id))
    ).all()
    # Una sola marca: el segundo escaneo no abre nada.
    assert [(m.paso, m.autor) for m in marcas] == [("primer_escaneo", "comensal")]
    assert marcas[0].miembro_id == verificar_token_invitado(mesa.tokens[0]).miembro_id
    # La hora de la marca la fija la base al insertar (`tr_marca_ciclo_inmutable`).
    assert abs(marcas[0].ocurrido_en - grupal.inicio) < timedelta(seconds=5)


# ---------------------------------------------------------------------------
# AC-29.5 · candado: con la cuenta cerrada, un no miembro habla con el mesero
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.5")
async def test_con_la_cuenta_cerrada_un_no_miembro_no_entra_ni_deja_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    """Desde T-4.22 se entra con una llave (el `cliente` pone la del dueño de pruebas): con la
    cuenta de la mesa cerrada, ni una llave válida mete a nadie (AC-42.7)."""
    mesa = await ceiba(cliente, 3)
    await poner_estado_sesion(sesion, mesa.sesion_id, "cuenta_cerrada")

    for _ in range(2):
        dani = await escanear(cliente, mesa.codigo)
        assert dani.status_code == 409
        error = dani.json()["error"]
        assert error["codigo"] == "MESA_CERRANDO_CUENTA"
        assert "habla con tu mesero" in error["mensaje"]
        assert error["detalles"]["restaurante"]["nombre"] == "La Ceiba"
        assert valor_de(dani, "carta_invitado") is None
        assert valor_de(dani, "carta_solicitud") is None  # la cookie que retiró T-4.26
    assert await solicitudes_de(sesion, mesa.mesa_id) == []
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 3
    # Los miembros conservan su acceso para ver su cuenta.
    ana = await escanear(cliente, mesa.codigo, invitado=mesa.tokens[0])
    assert ana.status_code == 200
    assert ana.json()["miembro"]["id"] == str(verificar_token_invitado(mesa.tokens[0]).miembro_id)


@pytest.mark.ac("AC-29.5")
async def test_el_candado_gana_a_la_entrada_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 2)
    await _cerrar_entrada(sesion, mesa)
    await poner_estado_sesion(sesion, mesa.sesion_id, "cuenta_cerrada")
    dani = await escanear(cliente, mesa.codigo)  # con la llave del personal
    assert dani.json()["error"]["codigo"] == "MESA_CERRANDO_CUENTA"
    assert await solicitudes_de(sesion, mesa.mesa_id) == []


# ---------------------------------------------------------------------------
# AC-33.1 · entrada cerrada: los miembros siguen y sólo la llave del personal mete a alguien
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.1")
async def test_con_la_entrada_cerrada_los_seis_siguen_y_solo_la_llave_del_personal_mete_a_alguien(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    """AC-33.1 con la lectura 8 de la Spec 004 (T-4.22): con la entrada cerrada los miembros
    siguen pidiendo; sin llave no entra nadie ni queda solicitud (A14), la llave de un comensal
    deja de valer y la del personal sí mete a alguien."""
    mesa = await ceiba(cliente, 6)
    agregar = await cliente.post(f"{P}/mesa/agregar", headers=con_token(mesa.tokens[0]))
    assert agregar.status_code == 201
    await _cerrar_entrada(sesion, mesa)

    for token in mesa.tokens:
        vuelve = await escanear(cliente, mesa.codigo, invitado=token)
        assert vuelve.status_code == 200
        invitado = verificar_token_invitado(token)
        item = await orden.agregar(sesion, invitado, mesa.platillo_id)
        assert item.precio_unitario == Decimal("100.00")
    foto = await leer_estado(cliente, mesa.tokens[0])
    assert foto.json()["entrada_cerrada"] is True

    sin_llave = await cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": mesa.codigo}, headers={SIN_LLAVE: "1"}
    )
    assert sin_llave.json()["error"]["codigo"] == "LLAVE_NECESARIA"
    de_ana = await cliente.post(
        f"{P}/sesion/entrar",
        json={"llave": agregar.json()["enlace"].split("#", 1)[1]},
        headers={SIN_LLAVE: "1"},
    )
    assert de_ana.json()["error"]["codigo"] == "LLAVE_VENCIDA"
    assert await solicitudes_de(sesion, mesa.mesa_id) == []
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 6
    luis = await escanear(cliente, mesa.codigo)  # con la llave del personal
    assert luis.status_code == 200, luis.text
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 7


# ---------------------------------------------------------------------------
# La purga de las solicitudes que quedaron de antes de T-4.22 (03 §7)
# ---------------------------------------------------------------------------


async def test_la_purga_marca_vencida_una_pendiente_justo_en_su_plazo(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    """La frontera de `vence_en` (antes la probaban `aprobar` y `estado_de_solicitud`, que retiró
    T-4.26): un microsegundo antes sigue pendiente; en `vence_en` exacto la purga la marca
    `vencida` con `resuelta_en = vence_en`, y la de después no cambia."""
    mesa = await ceiba(cliente, 1)
    t0 = datetime.now(UTC)
    for n in range(2):
        hora = t0 + timedelta(minutes=n)
        await _pedir(sesion, mesa, f"V{n}", creada_en=hora, vence_en=hora + timedelta(minutes=10))
    primera, segunda = await solicitudes_de(sesion, mesa.mesa_id)
    vence = primera.vence_en
    assert await entrada.purgar_solicitudes(sesion, ahora=vence - timedelta(microseconds=1)) == (
        0,
        0,
    )
    assert await entrada.purgar_solicitudes(sesion, ahora=vence) == (1, 0)
    primera, segunda = await solicitudes_de(sesion, mesa.mesa_id)
    assert primera.estado == "vencida" and primera.resuelta_en == primera.vence_en
    assert segunda.estado == "pendiente" and segunda.resuelta_en is None


async def test_la_purga_borra_las_solicitudes_un_dia_despues_de_vencer(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    ahora = datetime.now(UTC)
    for alias, hora in (("Vieja", ahora), ("Nueva", ahora + timedelta(hours=1))):
        await _pedir(sesion, mesa, alias, creada_en=hora, vence_en=hora + timedelta(minutes=10))
    despues = ahora + timedelta(minutes=10) + timedelta(hours=24, seconds=1)
    assert await entrada.purgar_solicitudes(sesion, ahora=despues) == (2, 1)
    assert [s.alias for s in await solicitudes_de(sesion, mesa.mesa_id)] == ["Nueva"]


# ---------------------------------------------------------------------------
# AC-33.1 · reabrir la entrada (AC-33.5, eliminado por T-4.22, decía «con un escaneo»)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.1")
async def test_al_reabrir_la_entrada_vuelve_a_valer_agregar_a_alguien(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    """AC-33.1 con la lectura 8 de la Spec 004 (AC-33.5 lo retiró T-4.22: escanear no admite a
    nadie): con la entrada cerrada «Agregar a alguien» no vale; al reabrirla, vuelve."""
    mesa = await ceiba(cliente, 2)
    await _cerrar_entrada(sesion, mesa)
    await _cerrar_entrada(sesion, mesa)  # repetirlo no deja otra marca
    cerrada = await cliente.post(f"{P}/mesa/agregar", headers=con_token(mesa.tokens[0]))
    assert cerrada.json()["error"]["codigo"] == "ENTRADA_CERRADA"
    await _cerrar_entrada(sesion, mesa, cerrada=False)
    agregar = await cliente.post(f"{P}/mesa/agregar", headers=con_token(mesa.tokens[0]))
    assert agregar.status_code == 201
    respuesta = await cliente.post(
        f"{P}/sesion/entrar",
        json={"llave": agregar.json()["enlace"].split("#", 1)[1]},
        headers={SIN_LLAVE: "1"},
    )
    assert respuesta.status_code == 200
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 3
    pasos = (
        await sesion.scalars(
            select(MarcaCiclo.paso)
            .where(MarcaCiclo.sesion_id == mesa.sesion_id, MarcaCiclo.autor == "personal")
            .order_by(MarcaCiclo.ocurrido_en)
        )
    ).all()
    assert list(pasos) == ["entrada_cerrada", "entrada_abierta"]


@pytest.mark.ac("AC-33.1")
async def test_cerrar_la_entrada_de_otro_restaurante_es_404_y_de_una_mesa_ya_cerrada_409(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: Any,
    fabrica_restaurante: Any,
    fabrica_personal: Any,
) -> None:
    mesa = await ceiba(cliente, 1)
    otro = await fabrica_restaurante()
    ajeno = await fabrica_personal(otro)
    otro_id, ajeno_id = otro.id, ajeno.id
    with pytest.raises(ErrorCarta) as ajena:
        await entrada.cambiar_entrada(
            sesion, otro_id, mesa.sesion_id, True, autor_personal(ajeno_id)
        )
    assert ajena.value.http == 404
    await sesion.execute(
        update(SesionGrupal).where(SesionGrupal.id == mesa.sesion_id).values(estado="cerrada")
    )
    await sesion.commit()
    with pytest.raises(ErrorCarta) as vieja:
        await _cerrar_entrada(sesion, mesa)
    assert (vieja.value.http, vieja.value.codigo) == (409, "SESION_NO_VIGENTE")


# ---------------------------------------------------------------------------
# AC-33.6 · regenerar el código conserva la sesión y la entrada cerrada
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.6")
async def test_regenerar_con_la_entrada_cerrada_la_deja_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 6)
    await _cerrar_entrada(sesion, mesa)
    regenerada = await mesas.regenerar_codigo(sesion, mesa.mesa_id, mesa.restaurante_id)
    nuevo = regenerada.codigo_publico
    assert nuevo != mesa.codigo

    viejo = await escanear(cliente, mesa.codigo)
    assert viejo.status_code == 404
    for token in mesa.tokens:
        assert (await escanear(cliente, nuevo, invitado=token)).status_code == 200
    grupal = await sesion.get(SesionGrupal, mesa.sesion_id, populate_existing=True)
    assert grupal is not None and grupal.estado == "activa" and grupal.entrada_cerrada
    desconocido = await cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": nuevo}, headers={SIN_LLAVE: "1"}
    )
    assert desconocido.json()["error"]["codigo"] == "LLAVE_NECESARIA"
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 6


# ---------------------------------------------------------------------------
# AC-33.7 · mesa llena (12, ajuste por restaurante) sin solicitud
# ---------------------------------------------------------------------------


@pytest.mark.usefixtures("sin_tope_de_entradas")
@pytest.mark.ac("AC-33.7")
@pytest.mark.parametrize("entrada_cerrada", [False, True])
async def test_el_decimotercero_ve_mesa_llena_sin_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any, entrada_cerrada: bool
) -> None:
    mesa = await ceiba(cliente, 12)
    if entrada_cerrada:
        await _cerrar_entrada(sesion, mesa)
    trece = await escanear(cliente, mesa.codigo)  # con la llave del personal
    assert trece.status_code == 409
    assert trece.json()["error"]["codigo"] == "SESION_LLENA"
    assert "llena" in trece.json()["error"]["mensaje"]
    assert await solicitudes_de(sesion, mesa.mesa_id) == []
    # Un miembro vuelve aunque la mesa esté llena (AC-01.4).
    assert (await escanear(cliente, mesa.codigo, invitado=mesa.tokens[5])).status_code == 200


@pytest.mark.ac("AC-33.7")
async def test_el_maximo_es_un_ajuste_del_restaurante_y_los_retirados_no_cuentan(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 3)
    await sesion.execute(
        update(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id == mesa.restaurante_id)
        .values(max_comensales=3)
    )
    await sesion.commit()
    assert (await escanear(cliente, mesa.codigo)).json()["error"]["codigo"] == "SESION_LLENA"
    retirado = verificar_token_invitado(mesa.tokens[1]).miembro_id
    await poner_estado_miembro(sesion, retirado, "retirado")
    cuarto = await escanear(cliente, mesa.codigo)
    assert cuarto.status_code == 200
    assert cuarto.json()["miembro"]["alias"] == "Comensal 4"


@pytest.mark.ac("AC-33.7")
@pytest.mark.parametrize("estado_miembro", ["retirado", "flotante"])
async def test_un_retirado_o_flotante_que_vuelve_entra_como_persona_nueva(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any, estado_miembro: str
) -> None:
    """Nota de T-3.1: `entrar` ya no reanuda a quien perdió su lugar ni le firma el pase."""
    mesa = await ceiba(cliente, 2)
    beto = verificar_token_invitado(mesa.tokens[1]).miembro_id
    await poner_estado_miembro(sesion, beto, estado_miembro)
    vuelve = await escanear(cliente, mesa.codigo, invitado=mesa.tokens[1])
    assert vuelve.status_code == 200
    assert vuelve.json()["miembro"]["id"] != str(beto)
    assert vuelve.json()["miembro"]["alias"] == "Comensal 3"
    # Con la entrada cerrada, ya no pasa sin la llave del personal: como cualquiera.
    await _cerrar_entrada(sesion, mesa)
    de_nuevo = await cliente.post(
        f"{P}/sesion/entrar",
        json={"codigo_mesa": mesa.codigo},
        headers={SIN_LLAVE: "1", **cookies(mesa.tokens[1])},
    )
    assert de_nuevo.json()["error"]["codigo"] == "LLAVE_NECESARIA"


# ---------------------------------------------------------------------------
# Carreras con conexiones reales (INV-11 extendida)
# ---------------------------------------------------------------------------


@dataclass
class MesaReal:
    fabrica: async_sessionmaker[AsyncSession]
    restaurante_id: UUID
    mesas: list[Mesa]
    personal_id: UUID

    async def entrar(self, mesa: Mesa, **valores: Any) -> Any:
        async with self.fabrica() as s:
            try:
                if "llave" in valores:
                    return await entrada.entrar(s, mesa.codigo_publico, **valores)
                return await entrar_con_llave(s, mesa.codigo_publico, **valores)
            except ErrorCarta as error:
                return error

    async def llave(self, mesa: Mesa) -> str:
        """Una llave nueva del personal para la mesa, antes de una carrera: las peticiones a la
        vez no se quitan la llave una a la otra."""
        async with self.fabrica() as s:
            dada = await llaves.dar_del_personal(
                s, self.restaurante_id, mesa.id, autor_personal(self.personal_id)
            )
            return dada.token


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    """Restaurante con cinco mesas, una persona y un platillo, confirmados; al final se borra
    el restaurante (arrastra sesiones, miembros y marcas)."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante = Restaurante(nombre="Carrera entrada", slug=f"carrera-ent-{uuid4().hex[:8]}")
        s.add(restaurante)
        await s.flush()
        lista = [
            Mesa(restaurante_id=restaurante.id, numero=n, codigo_publico=codigo_de_mesa())
            for n in range(1, 6)
        ]
        categoria = CategoriaMenu(restaurante_id=restaurante.id, nombre="Bebidas", orden=1)
        persona = PersonalRestaurante(
            restaurante_id=restaurante.id, nombre="Marisol", pin_hash="$argon2id$x"
        )
        s.add_all([*lista, categoria, persona])
        await s.flush()
        s.add(
            Platillo(
                restaurante_id=restaurante.id,
                categoria_id=categoria.id,
                nombre="Café",
                precio=Decimal("30"),
            )
        )
        await s.commit()
    try:
        yield MesaReal(fabrica, restaurante.id, lista, persona.id)
    finally:
        servicio_sesion.cache_estados.vaciar()
        async with fabrica() as s:
            await _borrar_restaurante(s, restaurante.id)


async def _borrar_restaurante(s: AsyncSession, restaurante_id: UUID) -> None:
    """Desbloquea y borra las órdenes (INV-3 no deja borrar ítems de una orden enviada y el
    platillo es `RESTRICT`) y después el restaurante, que arrastra lo demás."""
    filtro = "FROM sesion_grupal g WHERE g.id = o.sesion_id AND g.restaurante_id = :r"
    await s.execute(
        text(
            "UPDATE orden_personal o SET estado = 'armando', bloqueada = false, "
            f"confirmada_en = NULL {filtro}"
        ),
        {"r": restaurante_id},
    )
    async with borrado_fisico(s):
        await s.execute(
            text(
                "DELETE FROM orden_personal o USING sesion_grupal g "
                "WHERE g.id = o.sesion_id AND g.restaurante_id = :r"
            ),
            {"r": restaurante_id},
        )
        await s.execute(delete(Restaurante).where(Restaurante.id == restaurante_id))
    await s.commit()


async def _esperar_bloqueo(fabrica: async_sessionmaker[AsyncSession], pid: int) -> None:
    async with fabrica() as s:
        for _ in range(500):
            esperando = await s.scalar(
                text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                {"pid": pid},
            )
            if esperando:
                return
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("la otra conexión nunca esperó el candado")


@pytest.mark.ac("AC-33.7")
async def test_dos_a_la_vez_por_el_ultimo_lugar_entra_uno(mesa_real: MesaReal) -> None:
    mesa = mesa_real.mesas[1]
    for _ in range(11):
        await mesa_real.entrar(mesa)
    llave = await mesa_real.llave(mesa)  # con lugares: lo que se disputan es la mesa
    resultados = await asyncio.gather(
        mesa_real.entrar(mesa, llave=llave), mesa_real.entrar(mesa, llave=llave)
    )
    assert sorted(type(r).__name__ for r in resultados) == ["Entrada", "ErrorCarta"]
    assert [r.codigo for r in resultados if isinstance(r, ErrorCarta)] == ["SESION_LLENA"]


@pytest.mark.ac("AC-33.1")
async def test_quien_entra_con_la_llave_de_un_comensal_mientras_se_cierra_la_entrada_no_entra(
    mesa_real: MesaReal,
) -> None:
    """A cierra la entrada sin confirmar todavía; B se une con la llave de un comensal y espera el
    candado de la sesión. Al confirmar A, B lo ve cerrado: esa llave ya no vale (lectura 8 de la
    Spec 004, INV-11 extendida)."""
    mesa = mesa_real.mesas[2]
    host = await mesa_real.entrar(mesa)
    async with mesa_real.fabrica() as s:
        de_ana = await llaves.dar_del_comensal(s, host.invitado)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        grupal = await a.scalar(
            select(SesionGrupal).where(SesionGrupal.id == host.sesion.id).with_for_update()
        )
        assert grupal is not None
        grupal.entrada_cerrada = True
        await a.flush()
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.entrar(b, None, llave=de_ana.token))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        with pytest.raises(ErrorCarta) as no_vale:
            await asyncio.wait_for(tarea, timeout=10)
    assert no_vale.value.codigo == "LLAVE_VENCIDA"
    async with mesa_real.fabrica() as s:
        assert await miembros_en_lugar(s, host.sesion.id) == 1


# ---------------------------------------------------------------------------
# Ronda de revisión: topes y fronteras (C1–C4)
# ---------------------------------------------------------------------------


async def test_la_purga_borra_estrictamente_despues_de_veinticuatro_horas(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    t0 = datetime.now(UTC) - timedelta(days=3)
    p = await _pedir(sesion, mesa, "Luis", creada_en=t0, vence_en=t0 + timedelta(minutes=10))
    id_, vence = p.id, p.vence_en
    await entrada.purgar_solicitudes(sesion, ahora=vence + timedelta(hours=24))
    assert await sesion.get(SolicitudEntrada, id_, populate_existing=True) is not None
    await entrada.purgar_solicitudes(sesion, ahora=vence + timedelta(hours=24, seconds=1))
    assert await sesion.get(SolicitudEntrada, id_, populate_existing=True) is None


# ---------------------------------------------------------------------------
# Ronda de revisión: candados con dos conexiones (B1, C6, C9)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.4")
async def test_salir_pide_el_candado_exclusivo_de_la_sesion(mesa_real: MesaReal) -> None:
    """Un `FOR KEY SHARE` (el de una FK que se inserta) sólo choca con `FOR UPDATE`: salir
    lo espera porque `enviar_si_todos_listos` necesita el candado exclusivo."""
    mesa = mesa_real.mesas[1]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            text("SELECT 1 FROM sesion_grupal WHERE id = :i FOR KEY SHARE"),
            {"i": invitado.sesion_id},
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        await asyncio.wait_for(tarea, 10)


async def _platillo_de(mesa_real: MesaReal) -> UUID:
    async with mesa_real.fabrica() as s:
        platillo_id = await s.scalar(
            select(Platillo.id).where(Platillo.restaurante_id == mesa_real.restaurante_id)
        )
    assert platillo_id is not None
    return platillo_id


async def _enviar_en_comanda(
    s: AsyncSession, mesa_real: MesaReal, mesa: Mesa, invitado: Any, *, secuencia: int = 1
) -> UUID:
    """Lo que hace la ronda al salir (`orden.enviar_si_todos_listos`), sin confirmar: bajo el
    `FOR UPDATE` de la sesión, la orden de `invitado` queda `enviada` en una comanda nueva."""
    await s.execute(
        text("SELECT 1 FROM sesion_grupal WHERE id = :i FOR UPDATE"),
        {"i": invitado.sesion_id},
    )
    orden_id = await s.scalar(
        select(OrdenPersonal.id).where(OrdenPersonal.miembro_id == invitado.miembro_id)
    )
    await s.execute(
        update(OrdenPersonal)
        .where(OrdenPersonal.id == orden_id)
        .values(estado="enviada", bloqueada=True)
    )
    comanda = Comanda(
        restaurante_id=mesa_real.restaurante_id,
        mesa_id=mesa.id,
        sesion_id=invitado.sesion_id,
        secuencia=secuencia,
    )
    s.add(comanda)
    await s.flush()
    s.add(ComandaOrden(comanda_id=comanda.id, orden_id=orden_id))
    await s.flush()
    return comanda.id


async def _platillos_de_retirados_en_comandas(
    mesa_real: MesaReal, sesion_id: UUID
) -> list[tuple[Any, ...]]:
    """Ítems vigentes de un comensal `retirado` en alguna comanda no cancelada: lo que T-3.24
    no deja que pase nunca."""
    async with mesa_real.fabrica() as s:
        filas = await s.execute(
            text(
                "SELECT m.id, c.estado FROM miembro_sesion m "
                "JOIN reparto_cargo r ON r.miembro_id = m.id "
                "JOIN item_orden i ON i.id = r.item_id AND i.estado = 'vigente' "
                "JOIN comanda_orden co ON co.orden_id = i.orden_id "
                "JOIN comanda c ON c.id = co.comanda_id AND c.estado <> 'cancelada' "
                "WHERE m.sesion_id = :s AND m.estado = 'retirado'"
            ),
            {"s": sesion_id},
        )
        return [tuple(f) for f in filas]


@pytest.mark.ac("AC-34.4")
async def test_salir_mientras_se_crea_la_comanda_con_sus_platillos_no_la_deja_retirada(
    mesa_real: MesaReal,
) -> None:
    """T-3.24: la ronda de Ana sale (comanda `abierta` con sus tacos) sin confirmar todavía;
    salir espera el `FOR UPDATE` de la sesión, ve la comanda nueva y la detiene con 409. Sin la
    enmienda salía y quedaba retirada con platillos en la comanda."""
    mesa = mesa_real.mesas[2]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    platillo_id = await _platillo_de(mesa_real)
    async with mesa_real.fabrica() as s:
        await orden.agregar(s, invitado, platillo_id)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await _enviar_en_comanda(a, mesa_real, mesa, invitado)
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, 10)
    assert error.value.codigo == "CARGOS_SIN_PAGAR"
    assert error.value.mensaje == "Tienes platillos por servir; habla con Carrera entrada."
    assert await _platillos_de_retirados_en_comandas(mesa_real, invitado.sesion_id) == []


@pytest.mark.ac("AC-34.4")
async def test_salir_y_la_ronda_a_la_vez_nunca_dejan_platillos_de_un_retirado(
    mesa_real: MesaReal,
) -> None:
    """T-3.24, carrera real: Ana confirmó y Beto confirma (sale la ronda 1) mientras Ana toca
    «salir». Gane quien gane: o Ana sale y su orden vuelve a `armando` fuera de la comanda, o
    la comanda lleva sus platillos y ella sigue en la mesa con 409."""
    platillo_id = await _platillo_de(mesa_real)
    for mesa in mesa_real.mesas[3:5]:
        ana = (await mesa_real.entrar(mesa)).invitado
        beto = (await mesa_real.entrar(mesa)).invitado
        for quien in (ana, beto):
            async with mesa_real.fabrica() as s:
                await orden.agregar(s, quien, platillo_id)
        async with mesa_real.fabrica() as s:
            assert (await orden.confirmar(s, ana)).comanda_id is None  # falta Beto

        async def salir_ana(ana: Any = ana) -> Any:
            async with mesa_real.fabrica() as s:
                try:
                    await entrada.salir(s, ana)
                except ErrorCarta as error:
                    return error.codigo
                return None

        async def confirmar_beto(beto: Any = beto) -> Any:
            async with mesa_real.fabrica() as s:
                return (await orden.confirmar(s, beto)).comanda_id

        resultado, comanda_id = await asyncio.gather(salir_ana(), confirmar_beto())
        assert comanda_id is not None
        assert resultado in (None, "CARGOS_SIN_PAGAR")
        assert await _platillos_de_retirados_en_comandas(mesa_real, ana.sesion_id) == []
        async with mesa_real.fabrica() as s:
            estado_ana = await s.scalar(
                select(MiembroSesion.estado).where(MiembroSesion.id == ana.miembro_id)
            )
        assert estado_ana == ("retirado" if resultado is None else "activo")


@pytest.mark.ac("AC-34.4")
async def test_salir_espera_al_personal_que_cancela_la_comanda(mesa_real: MesaReal) -> None:
    """B1 con la enmienda de T-3.24: el personal deja la comanda `cancelada` sin confirmar
    todavía; salir lee las comandas con `FOR SHARE`, la espera y decide con el estado final:
    nada la detiene, sale. Sin el `FOR SHARE` leería `abierta` y daría 409."""
    mesa = mesa_real.mesas[1]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    platillo_id = await _platillo_de(mesa_real)
    async with mesa_real.fabrica() as s:
        await orden.agregar(s, invitado, platillo_id)
    async with mesa_real.fabrica() as s:
        comanda_id = await _enviar_en_comanda(s, mesa_real, mesa, invitado)
        await s.commit()
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            update(Comanda)
            .where(Comanda.id == comanda_id)
            .values(estado=EstadoComanda.cancelada, nota_cancelacion="Se fueron")
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        await asyncio.wait_for(tarea, 10)
    async with mesa_real.fabrica() as s:
        estado_ana = await s.scalar(
            select(MiembroSesion.estado).where(MiembroSesion.id == invitado.miembro_id)
        )
    assert estado_ana == "retirado"


@pytest.mark.ac("AC-34.4")
async def test_salir_espera_a_la_cocina_que_marca_la_comanda_atendida(
    mesa_real: MesaReal,
) -> None:
    """B1: la cocina deja la comanda `atendida` sin confirmar todavía; salir lee las comandas
    con `FOR SHARE`, la espera y decide con el estado final: cargo validado, «por pagar»."""
    mesa = mesa_real.mesas[0]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    platillo_id = await _platillo_de(mesa_real)
    async with mesa_real.fabrica() as s:
        await orden.agregar(s, invitado, platillo_id)
    async with mesa_real.fabrica() as s:
        comanda_id = await _enviar_en_comanda(s, mesa_real, mesa, invitado)
        await s.commit()
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            update(Comanda)
            .where(Comanda.id == comanda_id)
            .values(estado=EstadoComanda.atendida, atendida_en=datetime.now(UTC))
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, 10)
    assert error.value.codigo == "CARGOS_SIN_PAGAR"
    assert error.value.mensaje.startswith("Tienes consumo por pagar")
