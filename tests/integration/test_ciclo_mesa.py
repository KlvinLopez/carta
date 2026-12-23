"""T-3.8: el ciclo de la mesa (Spec 001 US-29) sobre el servicio y las rutas del comensal.

Abierta → cuenta cerrada → pagada → mesa limpia, con el candado, reabrir antes de «pagada» y la
liberación con cargos. La cocina (T-3.4) se simula con SQL (`ciclo_pruebas.servir_comandas`) y el
personal es una persona de la fábrica; las rutas del personal son de T-3.11.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import ItemOrden, Mesa, OrdenPersonal, Platillo, Restaurante
from app.services import ciclo, orden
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
from tests.comanda_pruebas import comandas_de
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, entrar
from tests.orden_pruebas import comensal
from tests.personal_pruebas import fijar_permiso


async def _codigo(promesa: object) -> str:
    try:
        await promesa  # type: ignore[misc]
    except ErrorCarta as error:
        return f"{error.http} {error.codigo}"
    raise AssertionError("no lanzó")


@pytest.fixture
async def marisol(fabrica_personal: Fabrica, restaurante: Restaurante) -> ciclo.AutorPersonal:
    """Marisol, mesera de La Ceiba, como autora de las acciones del personal."""
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    return de_personal(persona.id)


# ---------------------------------------------------------------------------
# El recorrido completo (AC-35.1 sobre el servicio)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.4", "AC-29.8", "AC-29.9", "AC-35.1")
async def test_la_mesa_7_de_la_ceiba_de_la_apertura_a_mesa_limpia(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    """Ana y Beto cierran su cuenta; Marisol cierra la de Carla (teléfono apagado), valida los
    tres pagos y marca la mesa limpia: cada paso queda con su autor."""
    rid = mesa.restaurante_id
    autor = marisol
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 3)
    ana, beto, carla = m7.comensales
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.cerrar_mi_cuenta(sesion, beto)
    assert (await grupal(sesion, m7.sesion_id)).estado == "lista_para_enviar"
    await ciclo.cerrar_cuenta_de_comensal(sesion, rid, m7.sesion_id, carla.miembro_id, autor)
    abierta = await grupal(sesion, m7.sesion_id)
    assert abierta.estado == "cuenta_cerrada" and abierta.cuenta_cerrada_en is not None
    for invitado in (ana, beto):
        await ciclo.validar_pago(sesion, rid, m7.sesion_id, invitado.miembro_id, autor)
        assert (await grupal(sesion, m7.sesion_id)).estado == "cuenta_cerrada"
    await ciclo.validar_pago(sesion, rid, m7.sesion_id, carla.miembro_id, autor)
    assert (await grupal(sesion, m7.sesion_id)).estado == "pagada"
    await ciclo.mesa_limpia(sesion, rid, m7.sesion_id, autor)
    final = await grupal(sesion, m7.sesion_id)
    assert (final.estado, final.cerrada_por_personal_id) == ("cerrada", autor.personal_id)
    pasos = [(m.paso, m.autor, m.miembro_id) for m in await marcas(sesion, m7.sesion_id)]
    assert ("primer_escaneo", "comensal", None) in [(p, a, None) for p, a, _ in pasos]
    assert ("cuenta_cerrada_comensal", "comensal", ana.miembro_id) in pasos
    assert ("cuenta_cerrada_comensal", "personal", carla.miembro_id) in pasos
    assert [p for p, a, _ in pasos if a == "personal"].count("pago_validado") == 3
    for paso in ("comanda", "cuenta_cerrada_mesa", "mesa_pagada", "mesa_limpia"):
        assert [p for p, _, _ in pasos].count(paso) == 1, paso
    assert {a for p, a, _ in pasos if p in ("mesa_pagada", "mesa_limpia")} == {"personal"}
    historial = await ciclo.historial(sesion, m7.sesion_id, restaurante_id=m7.restaurante_id)
    assert [h.paso for h in historial][-3:] == ["pago_validado", "mesa_pagada", "mesa_limpia"]
    assert historial[-1].autor.nombre == "Marisol"


# ---------------------------------------------------------------------------
# Cerrar la cuenta (AC-29.3, AC-29.4)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.3")
async def test_carla_con_un_flan_sin_confirmar_debe_confirmarlo_o_descartarlo(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    pid = platillo.id
    m7 = await mesa_con_ronda(sesion, mesa, pid, 2)
    carla = m7.comensales[1]
    await orden.agregar(sesion, carla, pid)  # el flan, sin confirmar
    assert await _codigo(ciclo.cerrar_mi_cuenta(sesion, carla)) == "409 PENDIENTES_SIN_CONFIRMAR"
    assert (await miembro(sesion, carla.miembro_id)).estado == "activo"
    cuenta = await ciclo.cerrar_mi_cuenta(sesion, carla, pendientes="descartar")
    assert cuenta.estado == "cuenta_cerrada"
    assert cuenta.consumo_centavos == 10000  # sólo lo de la primera ronda
    sin_confirmar = await sesion.scalar(
        select(func.count())
        .select_from(ItemOrden)
        .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
        .where(OrdenPersonal.miembro_id == carla.miembro_id, OrdenPersonal.estado == "cerrada")
    )
    assert sin_confirmar == 0  # descartados: una orden `cerrada` nunca suma a la cuenta
    assert await _codigo(orden.agregar(sesion, carla, pid)) == "409 CUENTA_CERRADA"
    assert await _codigo(orden.confirmar(sesion, carla)) == "409 CUENTA_CERRADA"


@pytest.mark.ac("AC-29.3")
async def test_confirmar_lo_pendiente_al_cerrar_lo_manda_en_la_ronda(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Con «confirmar», el flan entra en la cuenta y, si nadie más pide, sale en su comanda."""
    pid = platillo.id
    m7 = await mesa_con_ronda(sesion, mesa, pid, 2)
    carla = m7.comensales[1]
    await orden.agregar(sesion, carla, pid)
    cuenta = await ciclo.cerrar_mi_cuenta(sesion, carla, pendientes="confirmar")
    assert cuenta.consumo_centavos == 20000
    assert len(await comandas_de(sesion, m7.sesion_id)) == 2


@pytest.mark.ac("AC-29.3")
async def test_cerrar_otra_vez_devuelve_la_cuenta_sin_cambios(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    ana = m7.comensales[0]
    primera = await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=1500)
    otra = await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=9999)
    assert otra == primera
    cerradas = [
        m for m in await marcas(sesion, m7.sesion_id) if m.paso == "cuenta_cerrada_comensal"
    ]
    assert len(cerradas) == 1


@pytest.mark.ac("AC-29.3")
async def test_cerrar_mi_cuenta_completa_la_ronda_que_esperaba_por_mi(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Ana confirmó y espera a Beto, que no pidió nada: al cerrar Beto, sale la comanda."""
    pid = platillo.id
    ana = await comensal(sesion, mesa)
    beto = await comensal(sesion, mesa)
    await orden.agregar(sesion, ana, pid)
    await orden.confirmar(sesion, ana)
    assert await comandas_de(sesion, ana.sesion_id) == []
    await ciclo.cerrar_mi_cuenta(sesion, beto)
    assert len(await comandas_de(sesion, ana.sesion_id)) == 1


@pytest.mark.ac("AC-29.4")
async def test_el_atajo_del_personal_cierra_todas_las_cuentas(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    pid = platillo.id
    m7 = await mesa_con_ronda(sesion, mesa, pid, 3)
    await orden.agregar(sesion, m7.comensales[2], pid)  # algo sin confirmar: se descarta
    autor = marisol
    cerradas = await ciclo.cerrar_cuentas_de_la_mesa(sesion, m7.restaurante_id, m7.sesion_id, autor)
    assert cerradas == 3
    assert (await grupal(sesion, m7.sesion_id)).estado == "cuenta_cerrada"
    for invitado in m7.comensales:
        fila = await miembro(sesion, invitado.miembro_id)
        assert (fila.estado, fila.cuenta_cerrada_por_personal_id) == (
            "cuenta_cerrada",
            autor.personal_id,
        )


@pytest.mark.ac("AC-29.4", "AC-31.8")
async def test_con_un_flotante_la_mesa_no_pasa_a_cuenta_cerrada(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'flotante' WHERE id = :m"),
        {"m": m7.comensales[1].miembro_id},
    )
    await sesion.commit()
    autor = marisol
    # Desde T-3.11 (su «Verificar»: con una cuenta flotante, «cuenta cerrada» → 409): el atajo no
    # cierra nada y dice por qué.
    cerrar = ciclo.cerrar_cuentas_de_la_mesa(sesion, m7.restaurante_id, m7.sesion_id, autor)
    assert await _codigo(cerrar) == "409 MESA_CON_PENDIENTES"
    assert (await grupal(sesion, m7.sesion_id)).estado == "lista_para_enviar"
    assert (await miembro(sesion, m7.comensales[0].miembro_id)).estado == "activo"


# ---------------------------------------------------------------------------
# El candado y la lectura de los miembros (AC-29.5, AC-29.6, AC-29.7)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.5", "AC-29.6")
async def test_con_la_cuenta_cerrada_los_miembros_ven_su_cuenta_y_nadie_nuevo_entra(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    codigo, pid = mesa.codigo_publico, platillo.id
    respuesta, beto = await entrar(cliente, codigo)
    assert beto is not None
    await cliente.post(
        f"{P}/orden/items", json={"platillo_id": str(pid), "cantidad": 2}, headers=con_token(beto)
    )
    assert (await cliente.post(f"{P}/orden/confirmar", headers=con_token(beto))).status_code == 200
    cerrar = await cliente.post(
        f"{P}/cuenta/cerrar", json={"propina_centavos": 3000}, headers=con_token(beto)
    )
    assert cerrar.status_code == 200, cerrar.text
    assert cerrar.headers["cache-control"] == "private, no-store"
    cuenta = cerrar.json()
    assert (cuenta["estado"], cuenta["consumo_centavos"], cuenta["propina_centavos"]) == (
        "cuenta_cerrada",
        20000,
        3000,
    )
    assert cuenta["total_a_cobrar_centavos"] == 23000
    assert [p["cantidad"] for p in cuenta["partidas"]] == [2]
    assert cuenta["cerrada"]["por"] == {"tipo": "comensal", "nombre": None}
    # La mesa pasó a «cuenta cerrada» (Beto era el único): sigue viendo la mesa y su cuenta.
    mesa_vista = await cliente.get(f"{P}/sesion", headers=con_token(beto))
    assert mesa_vista.status_code == 200
    assert mesa_vista.json()["estado"] == "cuenta_cerrada"
    assert mesa_vista.json()["miembros"][0]["estado"] == "cuenta_cerrada"
    leida = await cliente.get(f"{P}/cuenta", headers=con_token(beto))
    assert leida.status_code == 200 and leida.json() == cuenta
    igual = await cliente.get(
        f"{P}/cuenta", headers={**con_token(beto), "If-None-Match": leida.headers["etag"]}
    )
    assert igual.status_code == 304
    # Dani escanea: sin solicitud y sin lugar.
    dani, _ = await entrar(cliente, codigo)
    assert dani.status_code == 409 and dani.json()["error"]["codigo"] == "MESA_CERRANDO_CUENTA"


@pytest.mark.ac("AC-29.7")
async def test_ya_pague_es_solo_un_aviso(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    beto = m7.comensales[1]
    await ciclo.cerrar_mi_cuenta(sesion, beto)
    cuenta = await ciclo.avisar_pago(sesion, beto)
    assert cuenta.estado == "cuenta_cerrada" and cuenta.aviso_pagado_en is not None
    assert cuenta.pago_validado is None
    otra = await ciclo.avisar_pago(sesion, beto)
    assert otra.aviso_pagado_en == cuenta.aviso_pagado_en
    avisos = [m for m in await marcas(sesion, m7.sesion_id) if m.paso == "pago_avisado"]
    assert len(avisos) == 1 and avisos[0].autor == "comensal"


@pytest.mark.ac("AC-29.7")
async def test_ya_pague_con_la_cuenta_abierta_es_409(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    _, token = await entrar(cliente, mesa.codigo_publico)
    respuesta = await cliente.post(f"{P}/cuenta/ya-pague", headers=con_token(token))
    assert respuesta.status_code == 409
    assert respuesta.json()["error"]["codigo"] == "CUENTA_ABIERTA"


@pytest.mark.ac("AC-29.8")
async def test_el_personal_valida_sin_aviso_y_no_dos_veces(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    ana, beto = m7.comensales
    autor = marisol
    validar = ciclo.validar_pago
    assert (
        await _codigo(validar(sesion, m7.restaurante_id, m7.sesion_id, ana.miembro_id, autor))
        == "409 CUENTA_ABIERTA"
    )
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await validar(sesion, m7.restaurante_id, m7.sesion_id, ana.miembro_id, autor)
    fila = await miembro(sesion, ana.miembro_id)
    assert (fila.estado, fila.pago_validado_por_personal_id) == ("pagada", autor.personal_id)
    assert (
        await _codigo(validar(sesion, m7.restaurante_id, m7.sesion_id, ana.miembro_id, autor))
        == "409 PAGO_YA_VALIDADO"
    )
    # Pagada una, la mesa sigue abierta: Beto no ha cerrado.
    assert (await grupal(sesion, m7.sesion_id)).estado == "lista_para_enviar"
    del beto


# ---------------------------------------------------------------------------
# Mesa limpia (AC-28.2, AC-29.9, AC-29.10)
# ---------------------------------------------------------------------------


async def _pagar_todo(sesion: AsyncSession, m7: object, autor: ciclo.AutorPersonal) -> None:
    for invitado in m7.comensales:  # type: ignore[attr-defined]
        await ciclo.cerrar_mi_cuenta(sesion, invitado)
        await ciclo.validar_pago(
            sesion,
            m7.restaurante_id,  # type: ignore[attr-defined]
            m7.sesion_id,  # type: ignore[attr-defined]
            invitado.miembro_id,
            autor,
        )


@pytest.mark.ac("AC-29.10")
async def test_una_comanda_sin_servir_impide_mesa_limpia_y_dice_cual(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2, servir=False)
    autor = marisol
    await _pagar_todo(sesion, m7, autor)
    assert (await grupal(sesion, m7.sesion_id)).estado == "pagada"
    try:
        await ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, autor)
    except ErrorCarta as error:
        assert (error.http, error.codigo) == (409, "MESA_CON_PENDIENTES")
        assert [c["secuencia"] for c in error.detalles["comandas"]] == [1]
        assert "ronda 1" in error.mensaje
    else:
        raise AssertionError("limpió con una comanda sin servir")
    assert (await grupal(sesion, m7.sesion_id)).estado == "pagada"
    await servir_comandas(sesion, m7.sesion_id, "atendida")  # atendida tampoco es terminal
    assert await _codigo(ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, autor)) == (
        "409 MESA_CON_PENDIENTES"
    )


@pytest.mark.ac("AC-29.10")
async def test_cuentas_sin_pagar_o_flotantes_impiden_mesa_limpia(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    autor = marisol
    ana, beto = m7.comensales
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'flotante' WHERE id = :m"), {"m": beto.miembro_id}
    )
    await sesion.commit()
    try:
        await ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, autor)
    except ErrorCarta as error:
        assert error.detalles["cuentas_sin_pagar"] == [str(ana.miembro_id)]
        assert error.detalles["flotantes"] == [str(beto.miembro_id)]
    else:
        raise AssertionError("limpió con cuentas sin pagar")


@pytest.mark.ac("AC-28.2", "AC-29.9")
async def test_mesa_limpia_libera_a_todos_y_el_siguiente_grupo_no_ve_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
    fabrica_mesa: Fabrica,
    restaurante: Restaurante,
) -> None:
    codigo, otra = mesa.codigo_publico, await fabrica_mesa(restaurante, numero=9)
    respuesta, ana_token = await entrar(cliente, codigo)
    assert ana_token is not None
    yo = respuesta.json()
    sesion_id = yo["sesion"]["id"]
    m7_rid = mesa.restaurante_id
    autor = marisol
    await cliente.post(
        f"{P}/orden/items",
        json={"platillo_id": str(platillo.id), "cantidad": 1},
        headers=con_token(ana_token),
    )
    await cliente.post(f"{P}/orden/confirmar", headers=con_token(ana_token))
    await servir_comandas(sesion, sesion_id)
    assert (
        await cliente.post(f"{P}/cuenta/cerrar", json={}, headers=con_token(ana_token))
    ).status_code == 200
    from uuid import UUID

    await ciclo.validar_pago(sesion, m7_rid, UUID(sesion_id), UUID(yo["miembro"]["id"]), autor)
    await ciclo.mesa_limpia(sesion, m7_rid, UUID(sesion_id), autor)
    # Ana ve «la mesa se cerró» (410) y queda libre para otra mesa.
    for ruta in ("/sesion", "/cuenta"):
        cerrada = await cliente.get(f"{P}{ruta}", headers=con_token(ana_token))
        assert (cerrada.status_code, cerrada.json()["error"]["codigo"]) == (410, "SESION_CERRADA")
    en_otra, _ = await entrar(cliente, otra.codigo_publico, ana_token)
    assert en_otra.status_code == 200, en_otra.text
    # El grupo siguiente abre una sesión nueva, vacía.
    nuevo, token = await entrar(cliente, codigo)
    assert nuevo.status_code == 200
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(token))).json()
    assert estado["id"] != sesion_id
    assert (estado["comandas"], len(estado["miembros"])) == ([], 1)


@pytest.mark.ac("AC-29.9")
async def test_mesa_limpia_sobre_una_sesion_que_ya_no_es_la_viva_es_409(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
    fabrica_restaurante: Fabrica,
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    autor = marisol
    await _pagar_todo(sesion, m7, autor)
    await ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, autor)
    # Con la pantalla vieja: la sesión que ve ya terminó.
    assert await _codigo(ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, autor)) == (
        "409 SESION_NO_VIGENTE"
    )
    ajeno = await fabrica_restaurante()
    assert await _codigo(ciclo.mesa_limpia(sesion, ajeno.id, m7.sesion_id, autor)) == (
        "404 SESION_NO_ENCONTRADA"
    )


# ---------------------------------------------------------------------------
# Reabrir (AC-29.11) y liberar (AC-29.12)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.11")
async def test_reabrir_la_cuenta_de_carla_devuelve_la_mesa_a_abierta(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    pid = platillo.id
    m7 = await mesa_con_ronda(sesion, mesa, pid, 2)
    autor = marisol
    ana, carla = m7.comensales
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.cerrar_mi_cuenta(sesion, carla)
    assert (await grupal(sesion, m7.sesion_id)).estado == "cuenta_cerrada"
    await ciclo.reabrir_cuenta(sesion, m7.restaurante_id, m7.sesion_id, carla.miembro_id, autor)
    abierta = await grupal(sesion, m7.sesion_id)
    assert (abierta.estado, abierta.cuenta_cerrada_en) == ("lista_para_enviar", None)
    await orden.agregar(sesion, carla, pid)  # otro café
    assert (await miembro(sesion, ana.miembro_id)).estado == "cuenta_cerrada"
    pasos = [m.paso for m in await marcas(sesion, m7.sesion_id)]
    assert pasos.count("cuenta_cerrada_mesa") == 1 and "mesa_reabierta" in pasos


@pytest.mark.ac("AC-29.11")
async def test_reabrir_la_mesa_levanta_el_candado(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    autor = marisol
    await ciclo.cerrar_mi_cuenta(sesion, m7.comensales[0])
    await ciclo.reabrir_mesa(sesion, m7.restaurante_id, m7.sesion_id, autor)
    assert (await grupal(sesion, m7.sesion_id)).estado == "lista_para_enviar"
    dani, _ = await entrar(cliente, mesa.codigo_publico)
    assert dani.status_code == 200, dani.text


@pytest.mark.ac("AC-29.11")
async def test_con_la_mesa_pagada_reabrir_es_409(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo, marisol: ciclo.AutorPersonal
) -> None:
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    autor = marisol
    await _pagar_todo(sesion, m7, autor)
    assert await _codigo(ciclo.reabrir_mesa(sesion, m7.restaurante_id, m7.sesion_id, autor)) == (
        "409 MESA_PAGADA"
    )
    assert (
        await _codigo(
            ciclo.reabrir_cuenta(
                sesion, m7.restaurante_id, m7.sesion_id, m7.comensales[0].miembro_id, autor
            )
        )
        == "409 MESA_PAGADA"
    )
    assert (await grupal(sesion, m7.sesion_id)).estado == "pagada"


@pytest.mark.ac("AC-29.12")
async def test_una_mesa_sin_cargos_la_libera_cualquiera(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    ana = await comensal(sesion, mesa)
    autor = marisol
    await ciclo.liberar(sesion, mesa.restaurante_id, ana.sesion_id, autor)
    fila = await grupal(sesion, ana.sesion_id)
    assert (fila.estado, fila.liberada_sin_pago) == ("cerrada", False)
    assert "liberada_sin_cargos" in [m.paso for m in await marcas(sesion, ana.sesion_id)]


@pytest.mark.ac("AC-29.12", "AC-35.4")
async def test_beto_se_fue_sin_pagar_y_liberar_exige_el_permiso(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    marisol: ciclo.AutorPersonal,
    restaurante: Restaurante,
    fabrica_operador: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    """El servicio también lo comprueba, con la mesa ya tomada (T-4.46): a Marisol, 404 y nada
    cambia, aunque los capitanes sí puedan; la dueña siempre puede."""
    await fabrica_personal(restaurante, nombre="Ernesto", rol="capitan")
    await fijar_permiso(sesion, restaurante.id, "capitan", "liberar_con_cargos", True)
    lupe = de_operador((await fabrica_operador(restaurante)).usuario_id)
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    autor = marisol
    try:
        await ciclo.liberar(sesion, m7.restaurante_id, m7.sesion_id, autor)
    except ErrorCarta as error:
        assert (error.http, error.codigo) == (409, "CARGOS_SIN_PAGAR")
        assert error.detalles == {"sin_pagar_centavos": 10000}
    else:
        raise AssertionError("liberó con cargos sin decirlo")
    forzada = ciclo.liberar(sesion, m7.restaurante_id, m7.sesion_id, autor, con_cargos=True)
    assert await _codigo(forzada) == "404 RECURSO_NO_ENCONTRADO"
    intacta = await grupal(sesion, m7.sesion_id)
    assert (intacta.estado, intacta.liberada_sin_pago) == ("lista_para_enviar", False)
    await ciclo.liberar(sesion, m7.restaurante_id, m7.sesion_id, lupe, con_cargos=True)
    fila = await grupal(sesion, m7.sesion_id)
    assert (fila.estado, fila.liberada_sin_pago) == ("cerrada", True)
    assert "liberada_con_cargos" in [m.paso for m in await marcas(sesion, m7.sesion_id)]
    # Regla dura 8: la comanda sigue donde estaba.
    assert [c.estado.value for c in await comandas_de(sesion, m7.sesion_id)] == ["servida"]


# Notas del brief: estados vivos, retirados y sesiones huérfanas
# ---------------------------------------------------------------------------
# Notas del brief: estados vivos, retirados, inactividad
# ---------------------------------------------------------------------------


async def test_entrar_reanuda_una_sesion_con_la_cuenta_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Nota (b) de T-3.0: `uq_sesion_viva_por_mesa` y `entrar` con los estados vivos nuevos."""
    respuesta, token = await entrar(cliente, mesa.codigo_publico)
    assert (
        await cliente.post(f"{P}/cuenta/cerrar", json={}, headers=con_token(token))
    ).status_code == 200
    otra, _ = await entrar(cliente, mesa.codigo_publico, token)
    assert otra.status_code == 200, otra.text
    assert otra.json()["sesion"]["id"] == respuesta.json()["sesion"]["id"]
    assert otra.json()["sesion"]["estado"] == "cuenta_cerrada"


@pytest.mark.ac("AC-31.1")
async def test_un_retirado_ya_no_lee_la_mesa_ni_su_cuenta(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    _, ana = await entrar(cliente, mesa.codigo_publico)
    _, beto = await entrar(cliente, mesa.codigo_publico)
    assert (await cliente.get(f"{P}/sesion", headers=con_token(beto))).status_code == 200
    assert (await cliente.post(f"{P}/mesa/salir", headers=con_token(beto))).status_code in (
        200,
        204,
    )
    for ruta in ("/sesion", "/cuenta"):
        fuera = await cliente.get(f"{P}{ruta}", headers=con_token(beto))
        assert (fuera.status_code, fuera.json()["error"]["codigo"]) == (403, "FUERA_DE_LA_MESA")
    assert (await cliente.get(f"{P}/sesion", headers=con_token(ana))).status_code == 200


async def test_la_limpieza_no_cierra_una_mesa_viva_y_cierra_las_ordenes_de_una_huerfana(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """Sin reloj (T-3.18): una mesa con la cuenta cerrada sigue viva; una mesa dada de baja se
    cierra y sus órdenes que se arman quedan `cerradas` sin ítems."""
    pid = platillo.id
    ana = await comensal(sesion, mesa)
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    assert ana.sesion_id not in await servicio_sesion.cerrar_huerfanas(sesion)
    assert (await grupal(sesion, ana.sesion_id)).estado == "cuenta_cerrada"
    # Una mesa abierta con una orden a medias: se cierra y la orden queda `cerrada` sin ítems.
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": ana.sesion_id},
    )
    await sesion.commit()
    beto = await comensal(sesion, mesa)
    await orden.agregar(sesion, beto, pid)
    await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": mesa.id})
    await sesion.commit()
    assert beto.sesion_id in await servicio_sesion.cerrar_huerfanas(sesion)
    fila = await sesion.scalar(
        select(OrdenPersonal)
        .where(OrdenPersonal.miembro_id == beto.miembro_id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None and (fila.estado, fila.bloqueada) == ("cerrada", True)
    items = await sesion.scalar(
        select(func.count()).select_from(ItemOrden).where(ItemOrden.orden_id == fila.id)
    )
    assert items == 0
