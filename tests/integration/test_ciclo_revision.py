"""T-3.8, ronda de revisión de la maestra: los huecos que encontraron las tres lentes.

A1: el tope de una cuenta se juzga por comensal y nunca da 500; la orden no deja pasarlo. A2: salir
de la mesa la hace avanzar. B1: una sesión de una mesa dada de baja no queda viva para siempre.
B2/B4/B11: aislamiento entre restaurantes de las lecturas y de las siete acciones del personal.
B3: propina estricta. B5–B9: bordes del servicio que las mutaciones dejaban sin prueba.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import (
    CategoriaMenu,
    ItemOrden,
    Mesa,
    OperadorRestaurante,
    OrdenPersonal,
    Platillo,
    Restaurante,
)
from app.services import ciclo, entrada, orden
from app.services import sesion as servicio_sesion
from tests.ciclo_pruebas import (
    de_operador,
    de_personal,
    grupal,
    marcas,
    mesa_con_ronda,
    miembro,
    servir_comandas,
)
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, entrar
from tests.orden_pruebas import comensal, poner_orden


async def _codigo(promesa: Awaitable[Any]) -> str:
    try:
        await promesa
    except ErrorCarta as error:
        return f"{error.http} {error.codigo}"
    raise AssertionError("no lanzó")


@pytest.fixture
async def marisol(fabrica_personal: Fabrica, restaurante: Restaurante) -> ciclo.AutorPersonal:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    return de_personal(persona.id)


async def _items_sin_confirmar(sesion: AsyncSession, miembro_id: UUID) -> int:
    return int(
        await sesion.scalar(
            select(func.count())
            .select_from(ItemOrden)
            .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
            .where(OrdenPersonal.miembro_id == miembro_id)
            .where(OrdenPersonal.estado.in_(("armando", "cerrada")))
        )
        or 0
    )


# ---------------------------------------------------------------------------
# A1 · Tope de la cuenta por comensal
# ---------------------------------------------------------------------------

CARO = "250000.00"  # × 99 = 2 475 000 000 centavos: más que el tope de 2 000 000 000


@pytest.fixture
async def caro(
    fabrica_platillo: Fabrica, restaurante: Restaurante, categoria: CategoriaMenu
) -> UUID:
    platillo = await fabrica_platillo(restaurante, categoria, precio=CARO)
    return UUID(str(platillo.id))


@pytest.mark.ac("AC-37.6")
async def test_agregar_o_subir_la_cantidad_por_encima_del_tope_es_422(
    cliente: AsyncClient, mesa: Mesa, caro: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    # El tope de piezas por orden (AC-42.22, 40 [supuesto], T-4.23) es otro control y saltaría
    # antes: aquí se aísla el tope de la cuenta.
    monkeypatch.setattr(orden, "TOPE_PIEZAS", 10_000)
    _, beto = await entrar(cliente, mesa.codigo_publico)
    demasiado = await cliente.post(
        f"{P}/orden/items", json={"platillo_id": str(caro), "cantidad": 99}, headers=con_token(beto)
    )
    assert (demasiado.status_code, demasiado.json()["error"]["codigo"]) == (
        422,
        "TOTAL_FUERA_DE_RANGO",
    )
    uno = await cliente.post(
        f"{P}/orden/items", json={"platillo_id": str(caro), "cantidad": 1}, headers=con_token(beto)
    )
    assert uno.status_code == 201, uno.text
    item_id = uno.json()["items"][0]["id"]
    subir = await cliente.patch(
        f"{P}/orden/items/{item_id}", json={"cantidad": 99}, headers=con_token(beto)
    )
    assert (subir.status_code, subir.json()["error"]["codigo"]) == (422, "TOTAL_FUERA_DE_RANGO")
    assert (await cliente.post(f"{P}/orden/confirmar", headers=con_token(beto))).status_code == 200


@pytest.mark.ac("AC-37.6")
async def test_confirmar_con_un_precio_que_subio_por_encima_del_tope_es_422(
    sesion: AsyncSession, mesa: Mesa, caro: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    # El tope de piezas por orden (AC-42.22, 40 [supuesto], T-4.23) es otro control y saltaría
    # antes: aquí se aísla el tope de la cuenta.
    monkeypatch.setattr(orden, "TOPE_PIEZAS", 10_000)
    beto = await comensal(sesion, mesa)
    await orden.agregar(sesion, beto, caro, 79)  # 1 975 000 000: cabe
    await sesion.execute(text("UPDATE platillo SET precio = 260000 WHERE id = :p"), {"p": caro})
    await sesion.commit()
    assert await _codigo(orden.confirmar(sesion, beto)) == "422 TOTAL_FUERA_DE_RANGO"


async def _beto_fuera_del_tope(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, caro: UUID
) -> tuple[str, str, UUID, UUID]:
    """Ana con su ronda y Beto con 99 platillos caros confirmados: un estado al que la app ya no
    llega (se escribe con SQL, como lo dejaría el código de antes del tope)."""
    respuesta, ana = await entrar(cliente, mesa.codigo_publico)
    _, beto = await entrar(cliente, mesa.codigo_publico, None)
    assert ana and beto
    uno = await cliente.post(
        f"{P}/orden/items", json={"platillo_id": str(caro), "cantidad": 1}, headers=con_token(beto)
    )
    item_id, orden_id = UUID(uno.json()["items"][0]["id"]), UUID(uno.json()["id"])
    await sesion.execute(
        text("UPDATE item_orden SET cantidad = 99, subtotal = 24750000 WHERE id = :i"),
        {"i": item_id},
    )
    await sesion.commit()
    await poner_orden(sesion, orden_id, "confirmada")
    servicio_sesion.cache_estados.vaciar()
    return ana, beto, UUID(respuesta.json()["sesion"]["id"]), item_id


@pytest.mark.ac("AC-37.6")
async def test_una_cuenta_fuera_del_tope_no_tumba_la_de_los_demas_ni_da_500(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, caro: UUID
) -> None:
    rid = mesa.restaurante_id
    ana, beto, sid, _ = await _beto_fuera_del_tope(cliente, sesion, mesa, caro)
    de_beto = await cliente.get(f"{P}/cuenta", headers=con_token(beto))
    assert (de_beto.status_code, de_beto.json()["error"]["codigo"]) == (422, "TOTAL_FUERA_DE_RANGO")
    de_ana = await cliente.get(f"{P}/cuenta", headers=con_token(ana))
    assert de_ana.status_code == 200
    cuentas = await ciclo.cuentas_de_la_sesion(sesion, sid, restaurante_id=rid)
    assert [c.miembro_id for c in cuentas.values()] == [UUID(de_ana.json()["miembro_id"])]


@pytest.mark.ac("AC-31.5")
async def test_un_cargo_caro_cancelado_por_el_personal_se_muestra(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    caro: UUID,
    fabrica_personal: Fabrica,
    restaurante: Restaurante,
) -> None:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    _, beto, _, item_id = await _beto_fuera_del_tope(cliente, sesion, mesa, caro)
    await sesion.execute(
        text(
            "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
            "cancelado_por_personal_id = :p WHERE id = :i"
        ),
        {"p": persona.id, "i": item_id},
    )
    await sesion.commit()
    cuenta = await cliente.get(f"{P}/cuenta", headers=con_token(beto))
    assert cuenta.status_code == 200, cuenta.text
    (partida,) = cuenta.json()["partidas"]
    assert (partida["subtotal_centavos"], partida["estado"]) == (
        2_475_000_000,
        "cancelado_personal",
    )
    assert partida["cancelada"]["por"] == {"tipo": "personal", "nombre": "Marisol"}
    assert cuenta.json()["consumo_centavos"] == 0


# ---------------------------------------------------------------------------
# A2 · Salir de la mesa la hace avanzar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.4")
async def test_si_el_ultimo_que_pide_sale_la_mesa_pasa_a_cuenta_cerrada(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    (ana,) = m7.comensales
    beto = await comensal(sesion, mesa)  # llegó después y no pidió nada
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    assert (await grupal(sesion, m7.sesion_id)).estado == "lista_para_enviar"
    await entrada.salir(sesion, beto)
    assert (await grupal(sesion, m7.sesion_id)).estado == "cuenta_cerrada"


@pytest.mark.ac("AC-29.8")
async def test_si_sale_el_unico_sin_pagar_la_mesa_queda_pagada_y_se_limpia(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    (ana,) = m7.comensales
    beto = await comensal(sesion, mesa)
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.cerrar_mi_cuenta(sesion, beto)
    await ciclo.validar_pago(sesion, m7.restaurante_id, m7.sesion_id, ana.miembro_id, marisol)
    assert (await grupal(sesion, m7.sesion_id)).estado == "cuenta_cerrada"
    await entrada.salir(sesion, beto)
    assert (await grupal(sesion, m7.sesion_id)).estado == "pagada"
    await ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, marisol)


async def test_con_todos_retirados_la_mesa_no_pasa_a_cuenta_cerrada(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await comensal(sesion, mesa)
    await entrada.salir(sesion, ana)
    assert (await grupal(sesion, ana.sesion_id)).estado == "activa"


# ---------------------------------------------------------------------------
# B1 · Sesión de una mesa dada de baja
# ---------------------------------------------------------------------------


async def test_una_mesa_de_baja_con_la_cuenta_cerrada_deja_de_estar_viva(
    sesion: AsyncSession, mesa: Mesa, fabrica_mesa: Fabrica, restaurante: Restaurante
) -> None:
    otra = await fabrica_mesa(restaurante, numero=99)
    ana, beto = await comensal(sesion, mesa), await comensal(sesion, otra)
    for invitado in (ana, beto):
        await ciclo.cerrar_mi_cuenta(sesion, invitado)
    await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": mesa.id})
    await sesion.commit()
    cerradas = await servicio_sesion.cerrar_huerfanas(sesion)
    assert ana.sesion_id in cerradas and beto.sesion_id not in cerradas
    assert (await grupal(sesion, ana.sesion_id)).estado == "cerrada"
    assert (await grupal(sesion, beto.sesion_id)).estado == "cuenta_cerrada"


# ---------------------------------------------------------------------------
# B2, B4, B11 · Aislamiento entre restaurantes
# ---------------------------------------------------------------------------


async def test_las_lecturas_del_personal_con_un_restaurante_ajeno_son_404(
    sesion: AsyncSession, mesa: Mesa, fabrica_restaurante: Fabrica
) -> None:
    ana = await comensal(sesion, mesa)
    ajeno = (await fabrica_restaurante()).id
    for lectura in (ciclo.cuentas_de_la_sesion, ciclo.historial, ciclo.tiempos_de_la_mesa):
        resultado = await _codigo(lectura(sesion, ana.sesion_id, restaurante_id=ajeno))
        assert resultado == "404 SESION_NO_ENCONTRADA", lectura.__name__


Accion = Callable[[AsyncSession, UUID, UUID, UUID, ciclo.AutorPersonal], Awaitable[Any]]
ACCIONES: dict[str, Accion] = {
    "cerrar_cuenta_de_comensal": lambda s, r, sid, m, a: ciclo.cerrar_cuenta_de_comensal(
        s, r, sid, m, a
    ),
    "validar_pago": lambda s, r, sid, m, a: ciclo.validar_pago(s, r, sid, m, a),
    "reabrir_cuenta": lambda s, r, sid, m, a: ciclo.reabrir_cuenta(s, r, sid, m, a),
    "cerrar_cuentas_de_la_mesa": lambda s, r, sid, m, a: ciclo.cerrar_cuentas_de_la_mesa(
        s, r, sid, a
    ),
    "reabrir_mesa": lambda s, r, sid, m, a: ciclo.reabrir_mesa(s, r, sid, a),
    "mesa_limpia": lambda s, r, sid, m, a: ciclo.mesa_limpia(s, r, sid, a),
    "liberar": lambda s, r, sid, m, a: ciclo.liberar(s, r, sid, a, con_cargos=True),
}
DE_UN_MIEMBRO = ("cerrar_cuenta_de_comensal", "validar_pago", "reabrir_cuenta")


@pytest.mark.ac("AC-31.10")
@pytest.mark.parametrize("nombre", list(ACCIONES))
async def test_cada_accion_del_personal_sobre_otro_restaurante_es_404(
    sesion: AsyncSession,
    mesa: Mesa,
    fabrica_mesa: Fabrica,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
    marisol: ciclo.AutorPersonal,
    nombre: str,
) -> None:
    accion = ACCIONES[nombre]
    rid = restaurante.id
    otro = await fabrica_restaurante()
    otro_id = otro.id
    de_fuera = de_personal((await fabrica_personal(otro, nombre="Ajena")).id)
    ana = await comensal(sesion, mesa)
    luis = await comensal(sesion, await fabrica_mesa(restaurante, numero=8))
    sid, mid = ana.sesion_id, ana.miembro_id
    # La sesión de otro restaurante (vista desde el otro restaurante).
    assert await _codigo(accion(sesion, otro_id, sid, mid, marisol)) == "404 SESION_NO_ENCONTRADA"
    # Quien actúa es de otro restaurante.
    assert await _codigo(accion(sesion, rid, sid, mid, de_fuera)) == "404 SESION_NO_ENCONTRADA"
    if nombre in DE_UN_MIEMBRO:  # un comensal de otra mesa del mismo restaurante
        resultado = await _codigo(accion(sesion, rid, sid, luis.miembro_id, marisol))
        assert resultado == "404 MIEMBRO_NO_ENCONTRADO"
    assert (await grupal(sesion, sid)).estado == "activa"


async def test_un_operador_de_otro_restaurante_tampoco_actua(
    sesion: AsyncSession, mesa: Mesa, fabrica_restaurante: Fabrica, fabrica_operador: Fabrica
) -> None:
    ana = await comensal(sesion, mesa)
    ajeno: OperadorRestaurante = await fabrica_operador(await fabrica_restaurante())
    autor = de_operador(ajeno.usuario_id)
    resultado = await _codigo(ciclo.liberar(sesion, mesa.restaurante_id, ana.sesion_id, autor))
    assert resultado == "404 SESION_NO_ENCONTRADA"


async def test_un_token_con_otro_restaurante_es_credencial_ajena(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await comensal(sesion, mesa)
    falso = Invitado(miembro_id=ana.miembro_id, sesion_id=ana.sesion_id, restaurante_id=uuid4())
    assert await _codigo(ciclo.cerrar_mi_cuenta(sesion, falso)) == "401 TOKEN_INVALIDO"
    assert await _codigo(ciclo.mi_cuenta(sesion, falso)) == "401 TOKEN_INVALIDO"
    assert (await miembro(sesion, ana.miembro_id)).estado == "activo"


# ---------------------------------------------------------------------------
# B3 · Propina estricta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-37.6")
@pytest.mark.parametrize("valor", [True, "100", 100.0, "1_000", 1e2])
@pytest.mark.parametrize("metodo,ruta", [("post", "/cuenta/cerrar"), ("put", "/cuenta/propina")])
async def test_la_propina_es_un_entero_estricto(
    cliente: AsyncClient, mesa: Mesa, valor: Any, metodo: str, ruta: str
) -> None:
    _, token = await entrar(cliente, mesa.codigo_publico)
    respuesta = await cliente.request(
        metodo, f"{P}{ruta}", json={"propina_centavos": valor}, headers=con_token(token)
    )
    assert respuesta.status_code == 422


# ---------------------------------------------------------------------------
# B5 · Dinero sin responsable · B6 · liberar con una orden que se arma · B7 · retirados
# ---------------------------------------------------------------------------


async def test_cargo_sin_responsable_impide_pagada_y_limpia(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
    restaurante: Restaurante,
    fabrica_operador: Fabrica,
) -> None:
    lupe = de_operador((await fabrica_operador(restaurante)).usuario_id)
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    ana, beto = m7.comensales
    rid, sid = m7.restaurante_id, m7.sesion_id
    # Beto quedó fuera de la mesa con su cargo servido: nadie responde por él.
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() WHERE id = :m"),
        {"m": beto.miembro_id},
    )
    await sesion.commit()
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.validar_pago(sesion, rid, sid, ana.miembro_id, marisol)
    assert (await grupal(sesion, sid)).estado == "cuenta_cerrada"
    with pytest.raises(ErrorCarta) as error:
        await ciclo.mesa_limpia(sesion, rid, sid, marisol)
    assert error.value.codigo == "MESA_CON_PENDIENTES"
    assert error.value.detalles["sin_responsable_centavos"] == 10000
    assert await _codigo(ciclo.liberar(sesion, rid, sid, marisol)) == "409 CARGOS_SIN_PAGAR"
    await ciclo.liberar(sesion, rid, sid, lupe, con_cargos=True)
    assert (await grupal(sesion, sid)).liberada_sin_pago is True


@pytest.mark.ac("AC-29.12")
async def test_liberar_sin_permiso_no_cierra_una_mesa_con_una_ronda_sin_servir(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    """Code-review del PR 69: Ana ya pagó su ronda, que sigue en la cocina, y Beto no pidió nada
    (la mesa no llega a «pagada» y no se debe nada). Liberar sin el permiso no deja la ronda sin
    mesa: 409 con la comanda; ya servida, la mesa se libera «sin cargos»."""
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1, servir=False)
    (ana,) = m7.comensales
    rid, sid = m7.restaurante_id, m7.sesion_id
    await comensal(sesion, mesa)  # Beto, sin consumo
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.validar_pago(sesion, rid, sid, ana.miembro_id, marisol)
    antes = (await grupal(sesion, sid)).estado
    assert antes in ("activa", "lista_para_enviar")
    with pytest.raises(ErrorCarta) as error:
        await ciclo.liberar(sesion, rid, sid, marisol)
    assert (error.value.http, error.value.codigo) == (409, "MESA_CON_PENDIENTES")
    assert [(c["secuencia"], c["estado"]) for c in error.value.detalles["comandas"]] == [
        (1, "abierta")
    ]
    assert (await grupal(sesion, sid)).estado == antes
    await servir_comandas(sesion, sid)
    await ciclo.liberar(sesion, rid, sid, marisol)
    fila = await grupal(sesion, sid)
    assert (fila.estado, fila.liberada_sin_pago) == ("cerrada", False)
    assert "liberada_sin_cargos" in [m.paso for m in await marcas(sesion, sid)]


async def test_liberar_con_una_orden_que_se_arma_la_cierra_sin_sus_items(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, platillo.id)
    await ciclo.liberar(sesion, mesa.restaurante_id, ana.sesion_id, marisol)
    fila = await sesion.scalar(
        select(OrdenPersonal)
        .where(OrdenPersonal.miembro_id == ana.miembro_id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None and (fila.estado, fila.bloqueada) == ("cerrada", True)
    assert await _items_sin_confirmar(sesion, ana.miembro_id) == 0
    consumo = await orden.consumo_por_miembro(sesion, ana.sesion_id)
    assert (consumo.por_miembro[ana.miembro_id], consumo.total_centavos) == (0, 0)


@pytest.mark.ac("AC-31.1")
async def test_un_retirado_no_cierra_su_cuenta_ni_se_le_valida(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    rid = mesa.restaurante_id  # el 403 hace `rollback()`: las filas de la prueba caducan
    ana, beto = await comensal(sesion, mesa), await comensal(sesion, mesa)
    await entrada.salir(sesion, beto)
    assert await _codigo(ciclo.cerrar_mi_cuenta(sesion, beto)) == "403 FUERA_DE_LA_MESA"
    resultado = await _codigo(
        ciclo.validar_pago(sesion, rid, ana.sesion_id, beto.miembro_id, marisol)
    )
    assert resultado == "409 COMENSAL_FUERA_DE_LA_MESA"


# ---------------------------------------------------------------------------
# B8 · La lectura de la mesa cambia en seguida
# ---------------------------------------------------------------------------


async def test_cerrar_la_cuenta_cambia_la_mesa_en_la_siguiente_lectura(
    cliente: AsyncClient, mesa: Mesa
) -> None:
    _, ana = await entrar(cliente, mesa.codigo_publico)
    antes = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    assert (
        await cliente.post(f"{P}/cuenta/cerrar", json={}, headers=con_token(ana))
    ).status_code == 200
    despues = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    assert despues.json()["estado"] == "cuenta_cerrada"
    assert despues.headers["etag"] != antes.headers["etag"]


# ---------------------------------------------------------------------------
# B9 · Bordes del servicio
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.11", "AC-37.8")
async def test_tras_reabrir_la_propina_no_se_ve_y_al_cerrar_el_personal_vuelve(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    rid, sid, mid = mesa.restaurante_id, ana.sesion_id, ana.miembro_id
    await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=500)
    await ciclo.avisar_pago(sesion, ana)
    await ciclo.reabrir_cuenta(sesion, rid, sid, mid, marisol)
    reabierta = (await ciclo.mi_cuenta(sesion, ana)).cuenta
    assert (reabierta.estado, reabierta.propina_centavos, reabierta.aviso_pagado_en) == (
        "pidiendo",
        None,
        None,
    )
    assert (await miembro(sesion, mid)).aviso_pagado_en is None
    await ciclo.cerrar_cuenta_de_comensal(sesion, rid, sid, mid, marisol)
    assert (await ciclo.mi_cuenta(sesion, ana)).cuenta.propina_centavos == 500


@pytest.mark.ac("AC-31.3")
async def test_el_personal_cierra_sin_decir_nada_y_lo_pendiente_se_descarta(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, platillo.id)
    await ciclo.cerrar_cuenta_de_comensal(
        sesion, mesa.restaurante_id, ana.sesion_id, ana.miembro_id, marisol
    )
    assert (await miembro(sesion, ana.miembro_id)).estado == "cuenta_cerrada"
    assert await _items_sin_confirmar(sesion, ana.miembro_id) == 0


async def test_confirmar_y_validar_son_actividad(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, platillo.id)
    al_confirmar = datetime.now(UTC) + timedelta(hours=1)
    await orden.confirmar(sesion, ana, ahora=al_confirmar)
    assert (await grupal(sesion, ana.sesion_id)).ultima_actividad_en == al_confirmar
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    al_validar = datetime.now(UTC) + timedelta(hours=2)
    await ciclo.validar_pago(
        sesion, mesa.restaurante_id, ana.sesion_id, ana.miembro_id, marisol, ahora=al_validar
    )
    assert (await grupal(sesion, ana.sesion_id)).ultima_actividad_en == al_validar


@pytest.mark.ac("AC-29.9")
async def test_mesa_limpia_escribe_el_fin(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    rid, sid = mesa.restaurante_id, ana.sesion_id
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.validar_pago(sesion, rid, sid, ana.miembro_id, marisol)
    al_limpiar = datetime.now(UTC) + timedelta(hours=1)
    await ciclo.mesa_limpia(sesion, rid, sid, marisol, ahora=al_limpiar)
    assert (await grupal(sesion, sid)).fin == al_limpiar


@pytest.mark.ac("AC-29.11")
async def test_reabrir_una_cuenta_con_la_mesa_abierta_no_reabre_la_mesa(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    ana, _ = await comensal(sesion, mesa), await comensal(sesion, mesa)
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.reabrir_cuenta(sesion, mesa.restaurante_id, ana.sesion_id, ana.miembro_id, marisol)
    pasos = [m.paso for m in await marcas(sesion, ana.sesion_id)]
    assert "cuenta_reabierta_comensal" in pasos and "mesa_reabierta" not in pasos


@pytest.mark.ac("AC-29.12")
async def test_una_mesa_pagada_no_se_libera(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    rid, sid = mesa.restaurante_id, ana.sesion_id
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.validar_pago(sesion, rid, sid, ana.miembro_id, marisol)
    assert await _codigo(ciclo.liberar(sesion, rid, sid, marisol)) == "409 MESA_PAGADA"


async def test_un_miembro_inexistente_es_404(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    resultado = await _codigo(
        ciclo.validar_pago(sesion, mesa.restaurante_id, ana.sesion_id, uuid4(), marisol)
    )
    assert resultado == "404 MIEMBRO_NO_ENCONTRADO"


# ---------------------------------------------------------------------------
# Adenda de la ronda (lente de mutaciones sobre `62b87d7`)
# ---------------------------------------------------------------------------


async def test_un_restaurante_inactivo_con_la_cuenta_cerrada_deja_de_estar_viva(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante
) -> None:
    """B1b: como la mesa de baja, pero con el restaurante desactivado."""
    rid = restaurante.id
    ana = await comensal(sesion, mesa)
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await sesion.execute(text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": rid})
    await sesion.commit()
    assert ana.sesion_id in await servicio_sesion.cerrar_huerfanas(sesion)
    assert (await grupal(sesion, ana.sesion_id)).estado == "cerrada"


@pytest.mark.ac("AC-31.10")
@pytest.mark.parametrize("quien", ["personal", "operador"])
@pytest.mark.parametrize("nombre", list(ACCIONES))
async def test_quien_fue_dado_de_baja_ya_no_actua_sobre_la_mesa(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
    nombre: str,
    quien: str,
) -> None:
    """B4b y B4c: una persona del personal o un operador desactivado da 404 (no lo decide el
    disparador de INV-10) y la mesa queda sin cambios."""
    rid = restaurante.id
    if quien == "personal":
        persona = await fabrica_personal(restaurante, nombre="De baja")
        autor = de_personal(persona.id)
        await sesion.execute(
            text("UPDATE personal_restaurante SET activo = false WHERE id = :p"), {"p": persona.id}
        )
    else:
        dueno: OperadorRestaurante = await fabrica_operador(restaurante)
        autor = de_operador(dueno.usuario_id)
        await sesion.execute(
            text("UPDATE operador_restaurante SET activo = false WHERE id = :o"), {"o": dueno.id}
        )
    await sesion.commit()
    ana = await comensal(sesion, mesa)
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    sid, mid = ana.sesion_id, ana.miembro_id
    antes = len(await marcas(sesion, sid))
    resultado = await _codigo(ACCIONES[nombre](sesion, rid, sid, mid, autor))
    assert resultado == "404 SESION_NO_ENCONTRADA"
    assert (await grupal(sesion, sid)).estado == "cuenta_cerrada"
    assert (await miembro(sesion, mid)).estado == "cuenta_cerrada"
    assert len(await marcas(sesion, sid)) == antes


@pytest.mark.ac("AC-29.10")
async def test_mesa_pagada_con_cargo_sin_responsable_no_se_limpia(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    """B5(i): aunque la mesa diga `pagada`, un cargo sin responsable impide limpiarla."""
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    ana, beto = m7.comensales
    rid, sid = m7.restaurante_id, m7.sesion_id
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() WHERE id = :m"),
        {"m": beto.miembro_id},
    )
    await sesion.commit()
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.validar_pago(sesion, rid, sid, ana.miembro_id, marisol)
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'pagada', pagada_en = now() WHERE id = :s"),
        {"s": sid},
    )
    await sesion.commit()
    with pytest.raises(ErrorCarta) as error:
        await ciclo.mesa_limpia(sesion, rid, sid, marisol)
    assert (error.value.http, error.value.codigo) == (409, "MESA_CON_PENDIENTES")
    assert error.value.detalles["sin_responsable_centavos"] == 10000
    assert error.value.detalles["estado"] == "pagada"
    assert (await grupal(sesion, sid)).estado == "pagada"
