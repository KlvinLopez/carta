"""T-3.23: el personal manda la ronda (`ciclo.mandar_ronda`, AC-12.6; respaldo de AC-11.5).

Sólo el servicio: la ruta del personal la monta T-3.11, que cierra AC-12.6 por HTTP. Bajo el
`FOR UPDATE` de la sesión crea la comanda con las órdenes confirmadas con ítems; las que se
arman se quedan para la ronda siguiente; sin ninguna confirmada con ítems, 409 sin comanda
vacía. Como las demás acciones del personal: 404 si la sesión es ajena, 409
`SESION_NO_VIGENTE` si ya no es la viva, y la marca de la comanda con su autor.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import (
    Comanda,
    ComandaOrden,
    Mesa,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    SesionGrupal,
)
from app.services import ciclo, orden
from app.services import sesion as servicio_sesion
from tests.ciclo_pruebas import de_personal, marcas
from tests.comanda_pruebas import MesaReal, comandas_de, mesa_confirmada
from tests.conftest import Fabrica
from tests.fabricas import hash_de_pin_de_prueba
from tests.orden_pruebas import comensal, poner_miembro


async def _codigo(promesa: Awaitable[object]) -> str:
    try:
        await promesa
    except ErrorCarta as error:
        return f"{error.http} {error.codigo}"
    raise AssertionError("no lanzó")


@pytest.fixture
async def marisol(fabrica_personal: Fabrica, restaurante: Restaurante) -> ciclo.AutorPersonal:
    persona: PersonalRestaurante = await fabrica_personal(restaurante, nombre="Marisol")
    return de_personal(persona.id)


async def _orden_viva(sesion: AsyncSession, miembro_id: UUID) -> OrdenPersonal | None:
    return await sesion.scalar(
        select(OrdenPersonal)
        .where(
            OrdenPersonal.miembro_id == miembro_id,
            OrdenPersonal.estado.in_(("armando", "confirmada")),
        )
        .execution_options(populate_existing=True)
    )


async def _de_la_comanda(sesion: AsyncSession, comanda_id: UUID) -> set[UUID]:
    return set(
        (
            await sesion.scalars(
                select(OrdenPersonal.miembro_id)
                .join(ComandaOrden, ComandaOrden.orden_id == OrdenPersonal.id)
                .where(ComandaOrden.comanda_id == comanda_id)
            )
        ).all()
    )


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_con_beto_armando_deja_su_orden_para_la_ronda_2(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    pid, restaurante_id = platillo.id, mesa.restaurante_id
    ana, beto, carla = [await comensal(sesion, mesa) for _ in range(3)]
    for invitado in (ana, beto, carla):
        await orden.agregar(sesion, invitado, pid)
    await orden.confirmar(sesion, ana)
    await orden.confirmar(sesion, carla)
    assert await comandas_de(sesion, ana.sesion_id) == []  # Beto detiene la ronda 1

    comanda_id = await ciclo.mandar_ronda(sesion, restaurante_id, ana.sesion_id, marisol)
    (comanda,) = await comandas_de(sesion, ana.sesion_id)
    assert (comanda.id, comanda.secuencia, comanda.num_comensales) == (comanda_id, 1, 2)
    assert await _de_la_comanda(sesion, comanda_id) == {ana.miembro_id, carla.miembro_id}
    de_beto = await _orden_viva(sesion, beto.miembro_id)
    assert de_beto is not None and (de_beto.estado, de_beto.bloqueada) == ("armando", False)

    # La marca de la comanda lleva a Marisol como autora (AC-35.1).
    (marca,) = [m for m in await marcas(sesion, ana.sesion_id) if m.paso == "comanda"]
    assert (marca.comanda_id, marca.autor, marca.autor_personal_id) == (
        comanda_id,
        "personal",
        marisol.personal_id,
    )

    # Ronda 2: Beto confirma y su orden sale sola, con la secuencia siguiente.
    confirmacion = await orden.confirmar(sesion, beto)
    assert confirmacion.comanda_id is not None
    primera, segunda = await comandas_de(sesion, ana.sesion_id)
    assert (segunda.secuencia, segunda.num_comensales) == (2, 1)
    assert await _de_la_comanda(sesion, segunda.id) == {beto.miembro_id}


@pytest.mark.ac("AC-12.6", "AC-11.5")
async def test_la_orden_vacia_de_no_voy_a_pedir_no_entra_y_termina_su_ronda(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    pid, restaurante_id = platillo.id, mesa.restaurante_id
    ana, beto, carla = [await comensal(sesion, mesa) for _ in range(3)]
    await orden.agregar(sesion, ana, pid)
    await orden.confirmar(sesion, ana)
    await orden.no_voy_a_pedir(sesion, carla)
    await orden.agregar(sesion, beto, pid)
    comanda_id = await ciclo.mandar_ronda(sesion, restaurante_id, ana.sesion_id, marisol)
    assert await _de_la_comanda(sesion, comanda_id) == {ana.miembro_id}
    assert await _orden_viva(sesion, carla.miembro_id) is None  # la vacía pasó a `enviada`
    assert (await orden.agregar_y_leer(sesion, carla, pid)).orden.estado == "armando"  # ronda 2


@pytest.mark.ac("AC-12.6")
async def test_sin_ninguna_confirmada_con_items_es_409_sin_comanda_vacia(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    pid, restaurante_id = platillo.id, mesa.restaurante_id
    ana, beto = [await comensal(sesion, mesa) for _ in range(2)]
    sesion_id = ana.sesion_id
    # Nadie ha hecho nada.
    assert await _codigo(ciclo.mandar_ronda(sesion, restaurante_id, sesion_id, marisol)) == (
        "409 SIN_ORDENES_CONFIRMADAS"
    )
    # Ana arma y Beto dice que no va a pedir: tampoco.
    await orden.agregar(sesion, ana, pid)
    await orden.no_voy_a_pedir(sesion, beto)
    assert await _codigo(ciclo.mandar_ronda(sesion, restaurante_id, sesion_id, marisol)) == (
        "409 SIN_ORDENES_CONFIRMADAS"
    )
    assert await comandas_de(sesion, sesion_id) == []
    de_beto = await _orden_viva(sesion, beto.miembro_id)
    assert de_beto is not None and de_beto.estado == "confirmada"  # nada cambió


@pytest.mark.ac("AC-12.6")
async def test_sesion_ajena_es_404_y_la_que_ya_no_es_viva_409(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
    fabrica_restaurante: Fabrica,
) -> None:
    pid, restaurante_id = platillo.id, mesa.restaurante_id
    ana = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, pid)
    await orden.confirmar(sesion, ana, ahora=None)
    ajeno: Restaurante = await fabrica_restaurante()
    assert await _codigo(ciclo.mandar_ronda(sesion, ajeno.id, ana.sesion_id, marisol)) == (
        "404 SESION_NO_ENCONTRADA"
    )
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": ana.sesion_id},
    )
    await sesion.commit()
    assert await _codigo(ciclo.mandar_ronda(sesion, restaurante_id, ana.sesion_id, marisol)) == (
        "409 SESION_NO_VIGENTE"
    )


# ---------------------------------------------------------------------------
# Dos conexiones reales
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_y_la_ultima_confirmacion_a_la_vez_no_repiten_secuencia(
    mesa_real: MesaReal,
) -> None:
    """Ana confirmó; Beto confirma mientras el personal manda la ronda. Gane quien gane el
    candado, cada orden sale en una sola comanda y no se repite `secuencia`."""
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.confirmar(ana)
    await mesa_real.agregar(beto)
    async with mesa_real.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa_real.restaurante_id,
            nombre="Marisol",
            pin_hash=hash_de_pin_de_prueba(),
        )
        s.add(persona)
        await s.commit()
        autor = de_personal(persona.id)

    async def mandar() -> object:
        async with mesa_real.fabrica() as s:
            try:
                return await ciclo.mandar_ronda(s, mesa_real.restaurante_id, ana.sesion_id, autor)
            except ErrorCarta as error:
                return error.codigo

    resultados = await asyncio.gather(mesa_real.confirmar(beto), mandar(), return_exceptions=True)
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    async with mesa_real.fabrica() as s:
        filas = (
            await s.execute(
                select(Comanda.secuencia, ComandaOrden.orden_id)
                .join(ComandaOrden, ComandaOrden.comanda_id == Comanda.id)
                .where(Comanda.sesion_id == ana.sesion_id)
            )
        ).all()
    secuencias = sorted({int(f[0]) for f in filas})
    assert secuencias in ([1], [1, 2])
    assert len(filas) == len({f[1] for f in filas}) == 2  # cada orden en una sola comanda
    if secuencias == [1]:  # la confirmación ganó: la ronda salió completa y mandar no halló nada
        assert resultados[1] == "SIN_ORDENES_CONFIRMADAS"


# ---------------------------------------------------------------------------
# Ronda de revisión de la maestra (A1, C1, C2)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-11.5")
async def test_una_orden_confirmada_con_todos_sus_items_cancelados_no_entra_en_la_comanda(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana, carla = [await comensal(sesion, mesa) for _ in range(2)]
    await orden.agregar(sesion, ana, platillo.id)
    await orden.agregar(sesion, carla, platillo.id)
    await orden.confirmar(sesion, ana)
    await sesion.execute(
        text(
            "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
            "cancelado_por_personal_id = :p WHERE orden_id IN "
            "(SELECT id FROM orden_personal WHERE miembro_id = :m)"
        ),
        {"p": marisol.personal_id, "m": ana.miembro_id},
    )
    await sesion.commit()
    cid = (await orden.confirmar(sesion, carla)).comanda_id
    assert cid is not None
    assert await _de_la_comanda(sesion, cid) == {carla.miembro_id}


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_cuenta_como_actividad_de_la_mesa(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, platillo.id)
    await orden.confirmar(sesion, ana)
    beto = await comensal(sesion, mesa)
    carla = await comensal(sesion, mesa)
    await orden.agregar(sesion, beto, platillo.id)
    await orden.agregar(sesion, carla, platillo.id)
    await orden.confirmar(sesion, carla)
    futuro = datetime.now(UTC) + timedelta(hours=1)
    await ciclo.mandar_ronda(sesion, mesa.restaurante_id, ana.sesion_id, marisol, ahora=futuro)
    g = await sesion.scalar(
        select(SesionGrupal)
        .where(SesionGrupal.id == ana.sesion_id)
        .execution_options(populate_existing=True)
    )
    assert g is not None and g.ultima_actividad_en == futuro


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_no_incluye_a_un_retirado(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana, beto, carla = [await comensal(sesion, mesa) for _ in range(3)]
    for invitado in (ana, beto, carla):
        await orden.agregar(sesion, invitado, platillo.id)
    await orden.confirmar(sesion, ana)
    await orden.confirmar(sesion, beto)
    await poner_miembro(sesion, beto.miembro_id, "retirado")
    cid = await ciclo.mandar_ronda(sesion, mesa.restaurante_id, ana.sesion_id, marisol)
    assert await _de_la_comanda(sesion, cid) == {ana.miembro_id}


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_invalida_la_foto_del_sondeo(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana, beto = [await comensal(sesion, mesa) for _ in range(2)]
    for invitado in (ana, beto):
        await orden.agregar(sesion, invitado, platillo.id)
    await orden.confirmar(sesion, ana)
    antes = servicio_sesion.cache_estados.generacion(ana.sesion_id)
    await ciclo.mandar_ronda(sesion, mesa.restaurante_id, ana.sesion_id, marisol)
    assert servicio_sesion.cache_estados.generacion(ana.sesion_id) > antes


@pytest.mark.ac("AC-12.6")
async def test_la_sesion_viva_de_otro_restaurante_es_404(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_platillo: Fabrica,
    fabrica_categoria: Fabrica,
) -> None:
    """Marisol, de A, con el `restaurante_id` de A y una sesión viva y válida de B: 404."""
    restaurante_a = mesa.restaurante_id
    otro: Restaurante = await fabrica_restaurante()
    mesa_b: Mesa = await fabrica_mesa(otro)
    platillo_b: Platillo = await fabrica_platillo(otro, await fabrica_categoria(otro))
    pid_b = platillo_b.id
    luis = await comensal(sesion, mesa_b)
    await comensal(sesion, mesa_b)  # todavía arma: la ronda de B no ha salido
    await orden.agregar(sesion, luis, pid_b)
    await orden.confirmar(sesion, luis)
    assert await _codigo(ciclo.mandar_ronda(sesion, restaurante_a, luis.sesion_id, marisol)) == (
        "404 SESION_NO_ENCONTRADA"
    )
    assert await comandas_de(sesion, luis.sesion_id) == []


@pytest.mark.ac("AC-12.6")
async def test_mandar_la_ronda_dos_veces_a_la_vez_crea_una_sola_comanda(
    mesa_real: MesaReal,
) -> None:
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.confirmar(ana)
    await mesa_real.agregar(beto)
    async with mesa_real.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa_real.restaurante_id,
            nombre="Marisol",
            pin_hash=hash_de_pin_de_prueba(),
        )
        s.add(persona)
        await s.commit()
        autor = de_personal(persona.id)

    async def mandar() -> object:
        async with mesa_real.fabrica() as s:
            try:
                return await ciclo.mandar_ronda(s, mesa_real.restaurante_id, ana.sesion_id, autor)
            except ErrorCarta as error:
                return error.codigo

    resultados = await asyncio.gather(mandar(), mandar(), return_exceptions=True)
    assert "SIN_ORDENES_CONFIRMADAS" in resultados, resultados
    assert sum(isinstance(r, UUID) for r in resultados) == 1, resultados
    async with mesa_real.fabrica() as s:
        secuencias = (
            await s.scalars(select(Comanda.secuencia).where(Comanda.sesion_id == ana.sesion_id))
        ).all()
    assert list(secuencias) == [1]
