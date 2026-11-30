"""T-3.1: servicio de orden (US-10). Agregar con el precio de la base, modificar, quitar,
recalcular, orden bloqueada, INV-11 extendida (cuenta cerrada → 409) y el precio que cambió
antes de confirmar. Todo dentro de la transacción de la prueba (skill /pruebas)."""

from __future__ import annotations

import inspect
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import (
    CategoriaMenu,
    ItemOrden,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Platillo,
    RepartoCargo,
    Restaurante,
    SesionGrupal,
)
from app.schemas.orden import ItemCambios, ItemCrear
from app.services import orden
from app.services import sesion as servicio_sesion
from tests.fabricas import crear_mesa, crear_platillo, crear_restaurante
from tests.orden_pruebas import cerrar_cuenta, comensal, poner_miembro, poner_orden


@pytest.fixture(autouse=True)
def _cache_limpia() -> None:
    servicio_sesion.cache_estados.vaciar()


@pytest.fixture
def pid(platillo: Platillo) -> UUID:
    """El id del platillo, leído antes de que un `rollback()` del servicio expire la fila."""
    return platillo.id


async def _codigo(sesion: AsyncSession, llamada: object) -> tuple[str, int]:
    try:
        await llamada  # type: ignore[misc]
    except ErrorCarta as error:
        return error.codigo, error.http
    raise AssertionError("no lanzó ErrorCarta")


async def _orden_de(sesion: AsyncSession, invitado: Invitado) -> OrdenPersonal:
    resultado = await sesion.scalar(
        select(OrdenPersonal)
        .where(OrdenPersonal.miembro_id == invitado.miembro_id)
        .order_by(OrdenPersonal.creada_en.desc())
        .execution_options(populate_existing=True)
    )
    assert resultado is not None
    return resultado


# ---------------------------------------------------------------------------
# AC-10.1: agregar, precio de la base, cantidad y nota
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-10.1")
async def test_el_precio_sale_de_la_base_y_el_del_cliente_no_entra(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    # El cuerpo de la ruta rechaza un precio (422), y el servicio ni siquiera lo recibe.
    with pytest.raises(ValidationError):
        ItemCrear.model_validate({"platillo_id": str(platillo.id), "precio": 1})
    with pytest.raises(ValidationError):
        ItemCambios.model_validate({"cantidad": 2, "precio_unitario": 1})
    for funcion in (orden.agregar, orden.insertar_item, orden.modificar):
        nombres = set(inspect.signature(funcion).parameters)
        assert not any("precio" in n or "subtotal" in n or "total" in n for n in nombres)

    invitado = await comensal(sesion, mesa)
    item = await orden.agregar(sesion, invitado, platillo.id, 3)

    assert item.precio_unitario == Decimal("100.00") == platillo.precio
    assert item.subtotal == Decimal("300.00")
    assert (await _orden_de(sesion, invitado)).total == Decimal("300.00")


@pytest.mark.ac("AC-10.1")
async def test_un_item_nace_vigente_con_quien_lo_pidio_y_reparto_al_100(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    item = await orden.agregar(sesion, invitado, pid, 1, "  sin cebolla  ")

    assert item.estado == "vigente"
    assert item.origen == "comensal"
    assert item.pedido_por_miembro_id == invitado.miembro_id
    assert item.notas == "sin cebolla"
    reparto = (
        await sesion.scalars(select(RepartoCargo).where(RepartoCargo.item_id == item.id))
    ).all()
    assert [(r.miembro_id, r.sesion_id, r.parte_pb, r.posicion) for r in reparto] == [
        (invitado.miembro_id, invitado.sesion_id, 10000, 1)
    ]
    nueva = await _orden_de(sesion, invitado)
    assert (nueva.estado, nueva.bloqueada, nueva.sesion_id) == (
        "armando",
        False,
        invitado.sesion_id,
    )


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("cantidad", [0, -1, 100, True])
async def test_cantidad_fuera_de_rango_es_422(
    sesion: AsyncSession, mesa: Mesa, pid: UUID, cantidad: int
) -> None:
    invitado = await comensal(sesion, mesa)
    assert await _codigo(sesion, orden.agregar(sesion, invitado, pid, cantidad)) == (
        "PAYLOAD_INVALIDO",
        422,
    )
    assert await sesion.scalar(select(func.count()).select_from(ItemOrden)) == 0


@pytest.mark.ac("AC-10.1")
async def test_nota_de_140_entra_y_de_141_es_422(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    item = await orden.agregar(sesion, invitado, pid, 1, "n" * 140)
    assert item.notas == "n" * 140
    item_id = item.id
    assert await _codigo(sesion, orden.agregar(sesion, invitado, pid, 1, "n" * 141)) == (
        "NOTAS_MUY_LARGAS",
        422,
    )
    assert await _codigo(sesion, orden.modificar(sesion, invitado, item_id, notas="x" * 141)) == (
        "NOTAS_MUY_LARGAS",
        422,
    )
    blanco = await orden.agregar(sesion, invitado, pid, 1, "   ")
    assert blanco.notas is None


@pytest.mark.ac("AC-10.1")
async def test_platillo_ajeno_de_baja_o_inexistente_es_404_y_agotado_409(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    categoria: CategoriaMenu,
) -> None:
    otro = await crear_restaurante(sesion)
    ajeno = await crear_platillo(sesion, otro)
    de_baja = await crear_platillo(sesion, restaurante, categoria, activo=False)
    agotado = await crear_platillo(sesion, restaurante, categoria, disponible=False)
    invitado = await comensal(sesion, mesa)

    agotado_id = agotado.id
    for platillo_id in (ajeno.id, de_baja.id, uuid4()):
        assert await _codigo(sesion, orden.agregar(sesion, invitado, platillo_id)) == (
            "RECURSO_NO_ENCONTRADO",
            404,
        )
    assert await _codigo(sesion, orden.agregar(sesion, invitado, agotado_id)) == (
        "PLATILLO_NO_DISPONIBLE",
        409,
    )
    assert await sesion.scalar(select(func.count()).select_from(OrdenPersonal)) == 0


@pytest.mark.ac("AC-10.1")
async def test_un_total_que_no_cabe_en_numeric_es_422_y_no_500(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    carisimo = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("60000000.00"))
    invitado = await comensal(sesion, mesa)
    carisimo_id = carisimo.id
    assert await _codigo(sesion, orden.agregar(sesion, invitado, carisimo_id, 2)) == (
        "PAYLOAD_INVALIDO",
        422,
    )
    item = await orden.agregar(sesion, invitado, carisimo_id, 1)
    subtotal = item.subtotal
    assert await _codigo(sesion, orden.agregar(sesion, invitado, carisimo_id, 1)) == (
        "PAYLOAD_INVALIDO",
        422,
    )
    assert (await _orden_de(sesion, invitado)).total == subtotal


# ---------------------------------------------------------------------------
# AC-10.2: modificar, quitar y recalcular
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-10.2")
async def test_agregar_modificar_y_quitar_recalculan_el_total(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    tacos = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("45.50"))
    flan = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("62.00"))
    invitado = await comensal(sesion, mesa)

    a = await orden.agregar(sesion, invitado, tacos.id, 2)
    assert (await _orden_de(sesion, invitado)).total == Decimal("91.00")
    b = await orden.agregar(sesion, invitado, flan.id, 1)
    assert (await _orden_de(sesion, invitado)).total == Decimal("153.00")

    cambiado = await orden.modificar(sesion, invitado, a.id, cantidad=3)
    assert cambiado.subtotal == Decimal("136.50")
    assert (await _orden_de(sesion, invitado)).total == Decimal("198.50")

    con_nota = await orden.modificar(sesion, invitado, b.id, notas="tibio")
    assert (con_nota.notas, con_nota.cantidad) == ("tibio", 1)
    sin_nota = await orden.modificar(sesion, invitado, b.id, notas=None)
    assert sin_nota.notas is None
    intacta = await orden.modificar(sesion, invitado, b.id, cantidad=2)
    assert intacta.notas is None

    restante = await orden.quitar(sesion, invitado, a.id)
    assert restante.total == Decimal("124.00")
    assert (await _orden_de(sesion, invitado)).total == Decimal("124.00")
    # Se quitó de verdad (no se cancela en una orden que se arma) y su reparto cayó con él.
    assert await sesion.get(ItemOrden, a.id, populate_existing=True) is None
    assert (
        await sesion.scalar(
            select(func.count()).select_from(RepartoCargo).where(RepartoCargo.item_id == a.id)
        )
        == 0
    )
    vista = await orden.mi_orden(sesion, invitado)
    assert vista is not None
    assert vista.subtotal == Decimal("124.00")
    assert [(x.nombre, x.cantidad, x.subtotal) for x in vista.items] == [
        (flan.nombre, 2, Decimal("124.00"))
    ]

    await orden.quitar(sesion, invitado, b.id)
    vacia = await orden.mi_orden(sesion, invitado)
    assert vacia is not None
    assert (vacia.items, vacia.subtotal) == ([], Decimal("0"))


@pytest.mark.ac("AC-10.2")
async def test_cada_escritura_mueve_la_actividad_e_invalida_la_foto(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    generacion = servicio_sesion.cache_estados.generacion(invitado.sesion_id)

    momento = datetime(2030, 1, 1, tzinfo=UTC)
    item = await orden.agregar(sesion, invitado, pid, ahora=momento)
    grupal = await sesion.get(SesionGrupal, invitado.sesion_id, populate_existing=True)
    assert grupal is not None
    assert grupal.ultima_actividad_en == momento
    await orden.modificar(sesion, invitado, item.id, cantidad=2)
    await orden.quitar(sesion, invitado, item.id)
    assert servicio_sesion.cache_estados.generacion(invitado.sesion_id) == generacion + 3


@pytest.mark.ac("AC-10.2")
async def test_no_se_toca_el_item_de_otro_comensal(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    assert ana.sesion_id == beto.sesion_id
    de_ana = (await orden.agregar(sesion, ana, pid)).id
    await orden.agregar(sesion, beto, pid)

    assert await _codigo(sesion, orden.modificar(sesion, beto, de_ana, cantidad=5)) == (
        "RECURSO_NO_ENCONTRADO",
        404,
    )
    assert await _codigo(sesion, orden.quitar(sesion, beto, de_ana)) == (
        "RECURSO_NO_ENCONTRADO",
        404,
    )
    assert await _codigo(sesion, orden.quitar(sesion, beto, uuid4())) == (
        "RECURSO_NO_ENCONTRADO",
        404,
    )
    # `mi_orden` es por miembro: Beto no ve el ítem de Ana.
    vista_beto = await orden.mi_orden(sesion, beto)
    assert vista_beto is not None
    assert de_ana not in {x.id for x in vista_beto.items}


@pytest.mark.ac("AC-10.2")
async def test_orden_confirmada_no_admite_cambios_403(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    item = await orden.agregar(sesion, invitado, pid)
    confirmada = await _orden_de(sesion, invitado)
    await poner_orden(sesion, confirmada.id, "confirmada")

    for llamada in (
        orden.agregar(sesion, invitado, pid),
        orden.modificar(sesion, invitado, item.id, cantidad=2),
        orden.quitar(sesion, invitado, item.id),
    ):
        assert await _codigo(sesion, llamada) == ("ORDEN_BLOQUEADA", 403)
    assert await sesion.scalar(select(func.count()).select_from(ItemOrden)) == 1


@pytest.mark.ac("AC-10.2")
async def test_tras_una_comanda_agregar_abre_otra_orden(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    """Rondas (AC-29.2, de T-3.2): con la orden anterior enviada, agregar abre una nueva."""
    invitado = await comensal(sesion, mesa)
    await orden.agregar(sesion, invitado, pid)
    primera = await _orden_de(sesion, invitado)
    await poner_orden(sesion, primera.id, "enviada")

    item = await orden.agregar(sesion, invitado, pid, 2)
    assert item.orden_id != primera.id
    segunda = await sesion.get(OrdenPersonal, item.orden_id, populate_existing=True)
    assert segunda is not None
    assert (segunda.estado, segunda.total) == ("armando", Decimal("200.00"))


# ---------------------------------------------------------------------------
# INV-11 extendida: sesión viva y cuenta del comensal abierta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("estado", ["cuenta_cerrada", "pagada"])
async def test_con_la_cuenta_cerrada_agregar_es_409(
    sesion: AsyncSession, mesa: Mesa, pid: UUID, estado: str
) -> None:
    invitado = await comensal(sesion, mesa)
    item = await orden.agregar(sesion, invitado, pid)
    otra = await comensal(sesion, mesa)
    await cerrar_cuenta(sesion, invitado.miembro_id, estado)

    for llamada in (
        orden.agregar(sesion, invitado, pid),
        orden.modificar(sesion, invitado, item.id, cantidad=2),
        orden.quitar(sesion, invitado, item.id),
    ):
        assert await _codigo(sesion, llamada) == ("CUENTA_CERRADA", 409)
    # La de los demás sigue abierta.
    await orden.agregar(sesion, otra, pid)


@pytest.mark.ac("AC-10.1")
async def test_cuenta_cerrada_en_basta_aunque_el_estado_diga_activo(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    await sesion.execute(
        text("UPDATE miembro_sesion SET cuenta_cerrada_en = now() WHERE id = :m"),
        {"m": invitado.miembro_id},
    )
    await sesion.commit()
    assert await _codigo(sesion, orden.agregar(sesion, invitado, pid)) == (
        "CUENTA_CERRADA",
        409,
    )


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("estado", ["cuenta_cerrada", "pagada"])
async def test_con_la_mesa_en_cuenta_cerrada_agregar_es_409(
    sesion: AsyncSession, mesa: Mesa, pid: UUID, estado: str
) -> None:
    invitado = await comensal(sesion, mesa)
    await sesion.execute(
        text(
            "UPDATE sesion_grupal SET estado = :e, cuenta_cerrada_en = now(), "
            "pagada_en = CASE WHEN :pagada THEN now() END WHERE id = :s"
        ),
        {"e": estado, "pagada": estado == "pagada", "s": invitado.sesion_id},
    )
    await sesion.commit()
    assert await _codigo(sesion, orden.agregar(sesion, invitado, pid)) == (
        "CUENTA_CERRADA",
        409,
    )


@pytest.mark.ac("AC-10.1")
@pytest.mark.parametrize("estado", ["retirado", "flotante"])
async def test_sin_lugar_en_la_mesa_es_401(
    sesion: AsyncSession, mesa: Mesa, pid: UUID, estado: str
) -> None:
    invitado = await comensal(sesion, mesa)
    await poner_miembro(sesion, invitado.miembro_id, estado)
    assert await _codigo(sesion, orden.agregar(sesion, invitado, pid)) == (
        "TOKEN_INVALIDO",
        401,
    )


@pytest.mark.ac("AC-10.1")
async def test_desconectado_de_la_fase_1_sigue_pidiendo(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    await poner_miembro(sesion, invitado.miembro_id, "desconectado")
    await orden.agregar(sesion, invitado, pid)


@pytest.mark.ac("AC-10.1")
async def test_sesion_cerrada_mesa_de_baja_o_restaurante_inactivo_es_410(
    sesion: AsyncSession, pid: UUID, restaurante: Restaurante
) -> None:
    casos = []
    restaurante_id = restaurante.id
    for sql in (
        "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s",
        "UPDATE mesa SET activa = false WHERE id = (SELECT mesa_id FROM sesion_grupal "
        "WHERE id = :s)",
    ):
        mesa_caso = await crear_mesa(sesion, restaurante)
        invitado = await comensal(sesion, mesa_caso)
        await sesion.execute(text(sql), {"s": invitado.sesion_id})
        await sesion.commit()
        casos.append(invitado)
    for invitado in casos:
        assert await _codigo(sesion, orden.agregar(sesion, invitado, pid)) == (
            "SESION_CERRADA",
            410,
        )
    restaurante = await sesion.get(Restaurante, restaurante_id, populate_existing=True)
    assert restaurante is not None
    mesa_caso = await crear_mesa(sesion, restaurante)
    invitado = await comensal(sesion, mesa_caso)
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": restaurante_id}
    )
    await sesion.commit()
    assert await _codigo(sesion, orden.agregar(sesion, invitado, pid)) == (
        "SESION_CERRADA",
        410,
    )


@pytest.mark.ac("AC-10.1")
async def test_token_de_otra_sesion_o_restaurante_es_401_o_410(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    otra_mesa = await crear_mesa(sesion, await crear_restaurante(sesion))
    ajeno = await comensal(sesion, otra_mesa)
    # El miembro de otra sesión con la sesión de ésta: 401.
    cruzado = Invitado(ajeno.miembro_id, invitado.sesion_id, invitado.restaurante_id)
    assert await _codigo(sesion, orden.agregar(sesion, cruzado, pid)) == (
        "TOKEN_INVALIDO",
        401,
    )
    # La sesión de otro restaurante: 401 (nunca un ítem en el restaurante ajeno).
    mezclado = Invitado(invitado.miembro_id, invitado.sesion_id, ajeno.restaurante_id)
    assert await _codigo(sesion, orden.agregar(sesion, mezclado, pid)) == (
        "TOKEN_INVALIDO",
        401,
    )
    inexistente = Invitado(uuid4(), uuid4(), invitado.restaurante_id)
    assert await _codigo(sesion, orden.agregar(sesion, inexistente, pid)) == (
        "SESION_CERRADA",
        410,
    )


# ---------------------------------------------------------------------------
# AC-10.4: el precio cambió entre agregar y confirmar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-10.4")
async def test_al_confirmar_se_toma_el_precio_vigente_y_se_advierte(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, categoria: CategoriaMenu
) -> None:
    sube = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("80.00"))
    igual = await crear_platillo(sesion, restaurante, categoria, precio=Decimal("20.00"))
    invitado = await comensal(sesion, mesa)
    a = await orden.agregar(sesion, invitado, sube.id, 2)
    await orden.agregar(sesion, invitado, igual.id, 1)

    sube.precio = Decimal("95.50")
    await sesion.commit()
    # Mientras se arma, el ítem conserva el precio de cuando se agregó.
    a = await orden.modificar(sesion, invitado, a.id, cantidad=2)
    assert a.precio_unitario == Decimal("80.00")

    # Lo que hace T-3.2 al confirmar, dentro de su transacción.
    contexto = await orden.bloquear_para_pedir(sesion, invitado, exclusivo=True)
    viva = await orden.orden_viva(sesion, contexto.miembro.id)
    assert viva is not None
    cambios = await orden.refrescar_precios(sesion, viva)
    await sesion.commit()

    assert [(c.item_id, c.nombre, c.anterior, c.nuevo) for c in cambios] == [
        (a.id, sube.nombre, Decimal("80.00"), Decimal("95.50"))
    ]
    refrescado = await sesion.get(ItemOrden, a.id, populate_existing=True)
    assert refrescado is not None
    assert (refrescado.precio_unitario, refrescado.subtotal) == (
        Decimal("95.50"),
        Decimal("191.00"),
    )
    assert (await _orden_de(sesion, invitado)).total == Decimal("211.00")

    # Sin cambios, nada que advertir.
    viva = await orden.orden_viva(sesion, invitado.miembro_id)
    assert viva is not None
    assert await orden.refrescar_precios(sesion, viva) == []
    await sesion.commit()


@pytest.mark.ac("AC-10.4")
async def test_refrescar_una_orden_confirmada_es_403(
    sesion: AsyncSession, mesa: Mesa, pid: UUID
) -> None:
    invitado = await comensal(sesion, mesa)
    await orden.agregar(sesion, invitado, pid)
    confirmada = await _orden_de(sesion, invitado)
    await poner_orden(sesion, confirmada.id, "confirmada")
    await sesion.refresh(confirmada)
    with pytest.raises(ErrorCarta) as error:
        await orden.refrescar_precios(sesion, confirmada)
    assert error.value.codigo == "ORDEN_BLOQUEADA"


# ---------------------------------------------------------------------------
# Reintento ante interbloqueo (nota de T-1.1)
# ---------------------------------------------------------------------------


class _Interbloqueo(Exception):
    sqlstate = "40P01"


@pytest.mark.ac("AC-10.1")
async def test_un_interbloqueo_se_reintenta_una_vez_y_el_segundo_se_propaga(
    sesion: AsyncSession, mesa: Mesa, pid: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    invitado = await comensal(sesion, mesa)
    original = orden.insertar_item
    llamadas = {"n": 0}

    async def falla(veces: int, *args: object, **kwargs: object) -> ItemOrden:
        llamadas["n"] += 1
        if llamadas["n"] <= veces:
            raise DBAPIError("INSERT", {}, _Interbloqueo())
        return await original(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(orden, "insertar_item", lambda *a, **k: falla(1, *a, **k))
    item = await orden.agregar(sesion, invitado, pid)
    assert llamadas["n"] == 2
    assert item.subtotal == Decimal("100.00")

    llamadas["n"] = 0
    monkeypatch.setattr(orden, "insertar_item", lambda *a, **k: falla(2, *a, **k))
    with pytest.raises(DBAPIError):
        await orden.agregar(sesion, invitado, pid)
    assert llamadas["n"] == 2
    # Otro error de la base no se reintenta.
    llamadas["n"] = 0

    class _Otro(Exception):
        sqlstate = "23505"

    async def otro(*args: object, **kwargs: object) -> ItemOrden:
        llamadas["n"] += 1
        raise DBAPIError("INSERT", {}, _Otro())

    monkeypatch.setattr(orden, "insertar_item", otro)
    with pytest.raises(DBAPIError):
        await orden.agregar(sesion, invitado, pid)
    assert llamadas["n"] == 1
    miembro = await sesion.get(MiembroSesion, invitado.miembro_id)
    assert miembro is not None
    assert await sesion.scalar(select(func.count()).select_from(ItemOrden)) == 1
