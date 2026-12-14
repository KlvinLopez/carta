"""T-3.18: ningún reloj cierra una mesa ni cambia su contenido (Spec 001, AC-30.2 y AC-30.8).

El cierre de 3 h (`cerrar_inactivas`, AC-02.4) ya no existe. Queda el trabajo periódico
(`sesion.TrabajoPeriodico`), que no mira ningún reloj sobre la mesa: sólo limpia lo que el
personal ya no puede llevar (sesiones vivas de una mesa o un restaurante dados de baja), purga
solicitudes (T-3.10) y da de baja aparatos sin recoger (T-3.27).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import Comanda, ItemOrden, Mesa, OrdenPersonal, Platillo, Restaurante
from app.services import ciclo
from app.services import sesion as servicio_sesion
from tests.ciclo_pruebas import de_personal, grupal, mesa_con_ronda
from tests.orden_pruebas import comensal

# La mesa 7 sin pedidos desde las 22:30; el reloj simulado dice las 02:00 del día siguiente.
ULTIMA = datetime(2026, 12, 1, 22, 30, tzinfo=UTC)
MADRUGADA = datetime(2026, 12, 2, 2, 0, tzinfo=UTC)


async def _foto(sesion: AsyncSession, sesion_id: Any) -> tuple[Any, ...]:
    g = await grupal(sesion, sesion_id)
    ordenes = (
        await sesion.execute(
            text(
                "SELECT id, estado, bloqueada FROM orden_personal WHERE sesion_id = :s ORDER BY id"
            ),
            {"s": sesion_id},
        )
    ).all()
    items = await sesion.scalar(
        select(func.count())
        .select_from(ItemOrden)
        .join(OrdenPersonal)
        .where(OrdenPersonal.sesion_id == sesion_id)
    )
    comandas = (
        await sesion.execute(
            select(Comanda.id, Comanda.estado)
            .where(Comanda.sesion_id == sesion_id)
            .order_by(Comanda.id)
        )
    ).all()
    miembros = (
        await sesion.execute(
            text("SELECT id, estado FROM miembro_sesion WHERE sesion_id = :s ORDER BY id"),
            {"s": sesion_id},
        )
    ).all()
    return (
        g.estado,
        g.fin,
        [tuple(f) for f in ordenes],
        items,
        [tuple(f) for f in comandas],
        [tuple(f) for f in miembros],
    )


async def _dejar_sin_actividad(sesion: AsyncSession, sesion_id: Any) -> None:
    await sesion.execute(
        text(
            "UPDATE sesion_grupal SET ultima_actividad_en = :t, ultima_accion_en = :t WHERE id = :s"
        ),
        {"t": ULTIMA, "s": sesion_id},
    )
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)


@pytest.mark.ac("AC-30.2", "AC-30.8")
@pytest.mark.parametrize("estado", ["activa", "lista_para_enviar", "cuenta_cerrada"])
async def test_una_mesa_sin_actividad_desde_las_22_30_sigue_abierta_a_las_02_00(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    platillo: Platillo,
    estado: str,
    fabrica_personal: Any,
) -> None:
    """Con el reloj simulado a las 02:00, en cualquiera de los cuatro estados vivos, una vuelta
    del trabajo periódico deja la mesa, sus órdenes, ítems, comandas y miembros como estaban."""
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    if estado == "cuenta_cerrada":
        persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
        await ciclo.cerrar_cuentas_de_la_mesa(
            sesion, mesa.restaurante_id, tres.sesion_id, de_personal(persona.id)
        )
    elif estado != "activa":
        await sesion.execute(
            text("UPDATE sesion_grupal SET estado = :e WHERE id = :s"),
            {"e": estado, "s": tres.sesion_id},
        )
        await sesion.commit()
    await _dejar_sin_actividad(sesion, tres.sesion_id)
    antes = await _foto(sesion, tres.sesion_id)
    cerradas = await servicio_sesion.TrabajoPeriodico(
        fabrica_sesion, reloj=lambda: MADRUGADA
    ).ciclo()
    assert cerradas >= 0
    despues = await _foto(sesion, tres.sesion_id)
    assert despues == antes
    assert despues[0] != "cerrada" and despues[1] is None


@pytest.mark.ac("AC-30.2")
async def test_ya_no_existe_ningun_reloj_de_cierre() -> None:
    """El módulo no conserva la función ni la constante del cierre de 3 h."""
    assert not hasattr(servicio_sesion, "cerrar_inactivas")
    assert not hasattr(servicio_sesion, "CierreInactivas")
    assert not hasattr(servicio_sesion, "INACTIVIDAD_MAXIMA")


@pytest.mark.ac("AC-30.2")
async def test_una_mesa_de_baja_se_cierra_con_sus_ordenes_aunque_tenga_actividad_reciente(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Lo que el personal ya no puede llevar se limpia, sin mirar la hora: la sesión de una mesa
    dada de baja se cierra y su orden que se arma queda cerrada; la de otra mesa no se toca."""
    ana = await comensal(sesion, mesa)
    from app.services import orden

    await orden.agregar(sesion, ana, platillo.id)
    await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": mesa.id})
    await sesion.commit()
    assert ana.sesion_id in await servicio_sesion.cerrar_huerfanas(sesion)
    assert (await grupal(sesion, ana.sesion_id)).estado == "cerrada"
    fila = await sesion.scalar(
        select(OrdenPersonal.estado).where(OrdenPersonal.miembro_id == ana.miembro_id)
    )
    assert fila == "cerrada"


@pytest.mark.ac("AC-30.2")
async def test_un_restaurante_inactivo_cierra_sus_sesiones_vivas(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante
) -> None:
    ana = await comensal(sesion, mesa)
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": restaurante.id}
    )
    await sesion.commit()
    assert ana.sesion_id in await servicio_sesion.cerrar_huerfanas(sesion)
    assert (await grupal(sesion, ana.sesion_id)).estado == "cerrada"


@pytest.mark.ac("AC-30.2")
async def test_una_mesa_viva_no_se_cierra_por_mucho_que_lleve_sin_actividad(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await comensal(sesion, mesa)
    await _dejar_sin_actividad(sesion, ana.sesion_id)
    assert ana.sesion_id not in await servicio_sesion.cerrar_huerfanas(sesion)
    assert (await grupal(sesion, ana.sesion_id)).estado == "activa"
