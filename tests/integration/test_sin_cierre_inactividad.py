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


async def _llegar_a(
    sesion: AsyncSession, fabrica_personal: Any, mesa: Mesa, tres: Any, estado: str
) -> None:
    """Llega a `cuenta_cerrada` o `pagada` por el servicio real del ciclo."""
    persona = await fabrica_personal(await sesion.get(Restaurante, mesa.restaurante_id))
    autor = de_personal(persona.id)
    await ciclo.cerrar_cuentas_de_la_mesa(sesion, mesa.restaurante_id, tres.sesion_id, autor)
    if estado == "pagada":
        for invitado in tres.comensales:
            await ciclo.validar_pago(
                sesion, mesa.restaurante_id, tres.sesion_id, invitado.miembro_id, autor
            )
    assert (await grupal(sesion, tres.sesion_id)).estado == estado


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
@pytest.mark.parametrize("estado", ["activa", "lista_para_enviar", "cuenta_cerrada", "pagada"])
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
    if estado in ("cuenta_cerrada", "pagada"):
        await _llegar_a(sesion, fabrica_personal, mesa, tres, estado)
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
    assert cerradas == 0  # en su transacción no hay huérfanas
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
    cerrada = await grupal(sesion, ana.sesion_id)
    assert cerrada.estado == "cerrada" and cerrada.fin is not None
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
    cerrada = await grupal(sesion, ana.sesion_id)
    assert cerrada.estado == "cerrada" and cerrada.fin is not None


@pytest.mark.ac("AC-30.2")
async def test_una_mesa_viva_no_se_cierra_por_mucho_que_lleve_sin_actividad(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await comensal(sesion, mesa)
    await _dejar_sin_actividad(sesion, ana.sesion_id)
    assert ana.sesion_id not in await servicio_sesion.cerrar_huerfanas(sesion)
    assert (await grupal(sesion, ana.sesion_id)).estado == "activa"


@pytest.mark.ac("AC-30.2")
async def test_una_mesa_de_baja_pagada_se_cierra_y_no_toca_las_comandas(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, fabrica_personal: Any
) -> None:
    """Regla dura 8: las comandas y sus ítems quedan como estaban; la sesión `pagada` de una
    mesa de baja se cierra con `fin`."""
    tres = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await _llegar_a(sesion, fabrica_personal, mesa, tres, "pagada")

    async def comandas_e_items() -> tuple[Any, Any]:
        cs = (
            await sesion.execute(
                text("SELECT id, estado FROM comanda WHERE sesion_id = :s ORDER BY id"),
                {"s": tres.sesion_id},
            )
        ).all()
        its = (
            await sesion.execute(
                text(
                    "SELECT i.id, i.estado FROM item_orden i JOIN orden_personal o "
                    "ON o.id = i.orden_id WHERE o.sesion_id = :s ORDER BY i.id"
                ),
                {"s": tres.sesion_id},
            )
        ).all()
        return [tuple(c) for c in cs], [tuple(i) for i in its]

    antes = await comandas_e_items()
    assert antes[0] and antes[1]
    await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": mesa.id})
    await sesion.commit()
    assert tres.sesion_id in await servicio_sesion.cerrar_huerfanas(sesion)
    cerrada = await grupal(sesion, tres.sesion_id)
    assert cerrada.estado == "cerrada" and cerrada.fin is not None
    assert await comandas_e_items() == antes


@pytest.mark.ac("AC-30.2")
async def test_el_ciclo_corre_cada_paso_sin_parchear_nada(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    restaurante: Restaurante,
) -> None:
    """Una vuelta cierra la huérfana, borra la solicitud vencida hace más de 24 h y el código
    de aparato vencido hace más de un día, y devuelve cuántas huérfanas cerró."""
    ana = await comensal(sesion, mesa)
    await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": mesa.id})
    solicitud = (
        await sesion.execute(
            text(
                "INSERT INTO solicitud_entrada (id, restaurante_id, mesa_id, alias, motivo, estado,"
                " creada_en, vence_en, resuelta_en) VALUES (gen_random_uuid(), :r, :m, 'Luis',"
                " 'entrada_cerrada', 'vencida', now() - interval '3 days',"
                " now() - interval '2 days', now() - interval '2 days') RETURNING id"
            ),
            {"r": restaurante.id, "m": mesa.id},
        )
    ).scalar_one()
    codigo = (
        await sesion.execute(
            text(
                "INSERT INTO codigo_aparato (id, restaurante_id, codigo_hash, secreto_hash,"
                " creado_en, vence_en) VALUES (gen_random_uuid(), :r, repeat('a', 64),"
                " repeat('b', 64), now() - interval '3 days', now() - interval '2 days')"
                " RETURNING id"
            ),
            {"r": restaurante.id},
        )
    ).scalar_one()
    pase = (
        await sesion.execute(
            text(
                "WITH u AS (INSERT INTO usuario (firebase_uid, provider) "
                "VALUES (gen_random_uuid()::text, 'google') RETURNING id) "
                "INSERT INTO pase_aparato (restaurante_id, usuario_id, secreto_hash, creado_en,"
                " vence_en) SELECT :r, u.id, repeat('f', 64), now() - interval '3 days',"
                " now() - interval '2 days' FROM u RETURNING id"
            ),
            {"r": restaurante.id},
        )
    ).scalar_one()
    await sesion.commit()
    cerradas = await servicio_sesion.TrabajoPeriodico(fabrica_sesion).ciclo()
    assert cerradas >= 1  # otras huérfanas de la base de pruebas no se descartan
    assert (await grupal(sesion, ana.sesion_id)).estado == "cerrada"
    for tabla, fila in (
        ("solicitud_entrada", solicitud),
        ("codigo_aparato", codigo),
        ("pase_aparato", pase),
    ):
        quedan = await sesion.scalar(
            text(f"SELECT count(*) FROM {tabla} WHERE id = :i"), {"i": fila}
        )
        assert quedan == 0, tabla


async def _montar_los_cuatro_pasos(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, ana: Any
) -> dict[str, Any]:
    """Una huérfana, una solicitud vencida hace más de 24 h, un aparato aprobado que nadie
    recogió y un código vencido hace más de un día."""
    await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": mesa.id})
    solicitud = (
        await sesion.execute(
            text(
                "INSERT INTO solicitud_entrada (id, restaurante_id, mesa_id, alias, motivo, estado,"
                " creada_en, vence_en, resuelta_en) VALUES (gen_random_uuid(), :r, :m, 'Luis',"
                " 'entrada_cerrada', 'vencida', now() - interval '3 days',"
                " now() - interval '2 days', now() - interval '2 days') RETURNING id"
            ),
            {"r": restaurante.id, "m": mesa.id},
        )
    ).scalar_one()
    codigo = (
        await sesion.execute(
            text(
                "INSERT INTO codigo_aparato (id, restaurante_id, codigo_hash, secreto_hash,"
                " creado_en, vence_en) VALUES (gen_random_uuid(), :r, repeat('a', 64),"
                " repeat('b', 64), now() - interval '3 days', now() - interval '2 days')"
                " RETURNING id"
            ),
            {"r": restaurante.id},
        )
    ).scalar_one()
    aparato = (
        await sesion.execute(
            text(
                "INSERT INTO aparato_personal (id, restaurante_id, nombre, secreto_hash)"
                " VALUES (gen_random_uuid(), :r, 'Barra', repeat('c', 64)) RETURNING id"
            ),
            {"r": restaurante.id},
        )
    ).scalar_one()
    await sesion.execute(
        text(
            "INSERT INTO codigo_aparato (id, restaurante_id, codigo_hash, secreto_hash, creado_en,"
            " vence_en, aprobado_en, aparato_id) VALUES (gen_random_uuid(), :r, repeat('d', 64),"
            " repeat('e', 64), now() - interval '1 hour', now() - interval '50 minutes',"
            " now() - interval '11 minutes', :a)"
        ),
        {"r": restaurante.id, "a": aparato},
    )
    await sesion.commit()
    return {"ana": ana, "solicitud": solicitud, "codigo": codigo, "aparato": aparato}


async def _hizo_su_trabajo(sesion: AsyncSession, paso: str, datos: dict[str, Any]) -> bool:
    if paso == "huerfanas":
        return (await grupal(sesion, datos["ana"].sesion_id)).estado == "cerrada"
    if paso == "solicitudes":
        fila = text("SELECT count(*) FROM solicitud_entrada WHERE id = :i")
        return await sesion.scalar(fila, {"i": datos["solicitud"]}) == 0
    if paso == "aparatos":
        fila = text("SELECT activo FROM aparato_personal WHERE id = :i")
        return await sesion.scalar(fila, {"i": datos["aparato"]}) is False
    fila = text("SELECT count(*) FROM codigo_aparato WHERE id = :i")
    return await sesion.scalar(fila, {"i": datos["codigo"]}) == 0


@pytest.mark.ac("AC-30.2")
@pytest.mark.parametrize("roto", ["huerfanas", "solicitudes", "aparatos", "codigos"])
async def test_un_paso_que_falla_no_detiene_a_los_demas(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    mesa: Mesa,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
    roto: str,
) -> None:
    """Con uno de los cuatro pasos lanzando, `ciclo()` no lanza y los otros tres hacen su
    trabajo (el del paso roto es el único que no se comprueba)."""
    from app.services import aparatos, entrada

    ana = await comensal(sesion, mesa)
    datos = await _montar_los_cuatro_pasos(sesion, mesa, restaurante, ana)

    async def rota(*_: Any, **__: Any) -> Any:
        raise RuntimeError("base caída")

    destino = {
        "huerfanas": (servicio_sesion, "cerrar_huerfanas"),
        "solicitudes": (entrada, "purgar_solicitudes"),
        "aparatos": (aparatos, "dar_de_baja_sin_recoger"),
        "codigos": (aparatos, "purgar_codigos"),
    }[roto]
    monkeypatch.setattr(destino[0], destino[1], rota)
    cerradas = await servicio_sesion.TrabajoPeriodico(fabrica_sesion).ciclo()
    if roto == "huerfanas":
        assert cerradas == 0
    for paso in ("huerfanas", "solicitudes", "aparatos", "codigos"):
        if paso != roto:
            assert await _hizo_su_trabajo(sesion, paso, datos), paso
