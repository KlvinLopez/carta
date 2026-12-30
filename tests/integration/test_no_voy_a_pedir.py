"""T-3.23: «No voy a pedir» en la primera ronda (`POST /p/orden/no-voy-a-pedir`; AC-11.5 y la
enmienda de AC-11.2, decisión de Calvin del 6 de diciembre).

Se guarda como una orden **confirmada vacía**: cuenta como lista en «N de M listos» y para la
ronda 1, `deshacer` la revierte como a una confirmación, no entra en la comanda (pasa a
`enviada` sin fila en `comanda_orden`) y, si nadie pidió nada, no sale ninguna comanda. Con dos
conexiones reales, «No voy a pedir» y la última confirmación a la vez dejan una sola comanda.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import (
    ClaveIdempotencia,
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
from app.services import comanda as servicio_comanda
from tests.ciclo_pruebas import de_personal
from tests.comanda_pruebas import (
    MesaReal,
    agregar,
    codigo,
    comandas_de,
    comensales,
    confirmar,
    deshacer,
    mesa_confirmada,
    no_voy_a_pedir,
    pedir_y_confirmar,
)
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token
from tests.orden_pruebas import comensal, poner_miembro


async def _estado(cliente: AsyncClient, token: str) -> dict[str, object]:
    respuesta = await cliente.get(f"{P}/sesion", headers=con_token(token))
    assert respuesta.status_code == 200, respuesta.text
    return dict(respuesta.json())


def _yo(estado: dict[str, object]) -> dict[str, object]:
    miembros = estado["miembros"]
    assert isinstance(miembros, list)
    return dict(next(m for m in miembros if m["id"] == estado["yo"]))


@pytest.mark.ac("AC-11.5")
async def test_ana_y_beto_piden_y_carla_no_la_comanda_sale_con_dos_ordenes(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto, carla = await comensales(cliente, mesa.codigo_publico, 3)
    respuesta = await no_voy_a_pedir(cliente, carla)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    cuerpo = respuesta.json()
    assert (cuerpo["estado"], cuerpo["items"], cuerpo["subtotal"]) == ("confirmada", [], 0.0)

    # Carla cuenta como lista, sin ítems: «1 de 3 listos».
    estado = await _estado(cliente, carla)
    assert (estado["listos"], estado["total_miembros"]) == (1, 3)
    assert (_yo(estado)["estado"], _yo(estado)["items"]) == ("listo", [])
    assert estado["comandas"] == []

    await pedir_y_confirmar(cliente, ana, platillo.id)
    estado = await _estado(cliente, ana)
    assert (estado["listos"], estado["total_miembros"]) == (2, 3)
    ultima = await pedir_y_confirmar(cliente, beto, platillo.id)
    assert ultima.json()["estado"] == "enviada"  # Beto completó la ronda: «3 de 3 listos»

    (comanda,) = await comandas_de(sesion, estado["id"])  # type: ignore[arg-type]
    assert (comanda.secuencia, comanda.num_comensales) == (1, 2)
    en_la_comanda = (
        await sesion.scalars(
            select(OrdenPersonal.miembro_id)
            .join(ComandaOrden, ComandaOrden.orden_id == OrdenPersonal.id)
            .where(ComandaOrden.comanda_id == comanda.id)
        )
    ).all()
    assert len(en_la_comanda) == 2
    # La orden vacía de Carla terminó su ronda sin entrar en la comanda.
    vacia = await sesion.get(OrdenPersonal, UUID(cuerpo["id"]), populate_existing=True)
    assert vacia is not None
    assert (vacia.estado, vacia.bloqueada, vacia.miembro_id) == ("enviada", True, vacia.miembro_id)
    assert vacia.miembro_id not in en_la_comanda
    # Tras la comanda Carla puede pedir en la ronda 2, como cualquiera.
    assert (await agregar(cliente, carla, platillo.id)).status_code == 201


@pytest.mark.ac("AC-11.5")
async def test_cuando_carla_dice_que_no_la_ronda_se_completa_con_ella(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    """La comanda la completa «No voy a pedir» de la última: la respuesta dice `enviada`."""
    ana, beto, carla = await comensales(cliente, mesa.codigo_publico, 3)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    await pedir_y_confirmar(cliente, beto, platillo.id)
    estado = await _estado(cliente, carla)
    assert (estado["listos"], estado["comandas"]) == (2, [])
    respuesta = await no_voy_a_pedir(cliente, carla)
    assert respuesta.status_code == 200, respuesta.text
    assert (respuesta.json()["estado"], respuesta.json()["items"]) == ("enviada", [])
    (comanda,) = await comandas_de(sesion, estado["id"])  # type: ignore[arg-type]
    assert comanda.num_comensales == 2


@pytest.mark.ac("AC-11.3", "AC-11.5")
async def test_carla_deshace_y_agrega_un_platillo_la_ronda_la_espera(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, carla = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await no_voy_a_pedir(cliente, carla)).status_code == 200
    vuelta = await deshacer(cliente, carla)
    assert vuelta.status_code == 200, vuelta.text
    assert (vuelta.json()["estado"], vuelta.json()["items"]) == ("armando", [])
    estado = await _estado(cliente, carla)
    assert (estado["listos"], _yo(estado)["estado"]) == (0, "armando")

    assert (await agregar(cliente, carla, platillo.id)).status_code == 201
    # Ana confirma: Carla tiene un platillo sin confirmar, la ronda la espera.
    assert (await pedir_y_confirmar(cliente, ana, platillo.id)).json()["estado"] == "confirmada"
    assert await comandas_de(sesion, estado["id"]) == []  # type: ignore[arg-type]
    # Con platillos ya no puede decir que no va a pedir.
    assert codigo(await no_voy_a_pedir(cliente, carla)) == (409, "ORDEN_CON_PLATILLOS")
    assert (await confirmar(cliente, carla)).json()["estado"] == "enviada"
    (comanda,) = await comandas_de(sesion, estado["id"])  # type: ignore[arg-type]
    assert comanda.num_comensales == 2


@pytest.mark.ac("AC-11.5")
async def test_con_la_ronda_1_enviada_no_voy_a_pedir_es_409(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    await pedir_y_confirmar(cliente, beto, platillo.id)
    for token in (ana, beto):
        assert codigo(await no_voy_a_pedir(cliente, token)) == (409, "RONDA_YA_ENVIADA")
    # También quien llega tarde, sin orden: la ronda 2 no espera a nadie que no pida.
    (tarde,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert codigo(await no_voy_a_pedir(cliente, tarde)) == (409, "RONDA_YA_ENVIADA")
    estado = await _estado(cliente, ana)
    assert len(await comandas_de(sesion, estado["id"])) == 1  # type: ignore[arg-type]


@pytest.mark.ac("AC-11.5")
async def test_si_los_tres_dicen_que_no_no_hay_comanda(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    tokens = await comensales(cliente, mesa.codigo_publico, 3)
    for token in tokens:
        respuesta = await no_voy_a_pedir(cliente, token)
        assert respuesta.status_code == 200, respuesta.text
        assert respuesta.json()["estado"] == "confirmada"
    estado = await _estado(cliente, tokens[0])
    assert (estado["listos"], estado["total_miembros"], estado["comandas"]) == (3, 3, [])
    assert estado["estado"] == "activa"
    assert (
        await sesion.scalar(
            select(func.count())
            .select_from(Comanda)
            .where(Comanda.sesion_id == UUID(str(estado["id"])))
        )
        == 0
    )
    # Repetirlo no cambia nada.
    otra = await no_voy_a_pedir(cliente, tokens[0])
    assert (otra.status_code, otra.json()["estado"]) == (200, "confirmada")


@pytest.mark.ac("AC-11.2")
async def test_confirmar_una_orden_vacia_sigue_siendo_409(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """La enmienda de AC-11.2: la orden vacía no se confirma; para eso está «No voy a pedir»."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert codigo(await confirmar(cliente, ana)) == (409, "ORDEN_VACIA")
    agregado = await agregar(cliente, ana, platillo.id)
    item_id = agregado.json()["items"][0]["id"]
    await cliente.delete(f"{P}/orden/items/{item_id}", headers=con_token(ana))
    assert codigo(await confirmar(cliente, ana)) == (409, "ORDEN_VACIA")
    # Con la orden vaciada, «No voy a pedir» sí vale.
    assert (await no_voy_a_pedir(cliente, ana)).json()["estado"] == "confirmada"


@pytest.mark.ac("AC-11.5")
async def test_con_platillos_confirmados_tampoco_vale(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    assert codigo(await no_voy_a_pedir(cliente, ana)) == (409, "ORDEN_CON_PLATILLOS")


@pytest.mark.ac("AC-11.4", "AC-11.5")
async def test_no_voy_a_pedir_cambia_el_etag_de_los_demas_y_el_piso(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """El «listo» de Carla llega a Ana (cambia su ETag) y al piso del personal: los `listos` de
    `MesaOp` y la versión de la línea `/op/eventos` (la huella de la foto)."""
    restaurante_id, mesa_id = mesa.restaurante_id, mesa.id
    ana, carla = await comensales(cliente, mesa.codigo_publico, 2)
    antes = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    piso_antes = await servicio_comanda.leer_foto(sesion, restaurante_id)
    assert (await no_voy_a_pedir(cliente, carla)).status_code == 200
    despues = await cliente.get(
        f"{P}/sesion", headers={**con_token(ana), "If-None-Match": antes.headers["etag"]}
    )
    assert despues.status_code == 200
    assert despues.json()["listos"] == 1
    piso = await servicio_comanda.leer_foto(sesion, restaurante_id)
    assert piso.huella != piso_antes.huella
    (de_la_mesa,) = [m for m in piso.contenido["mesas"] if m["id"] == str(mesa_id)]
    assert (de_la_mesa["listos"], de_la_mesa["comensales"]) == (1, 2)


@pytest.mark.ac("AC-11.5")
async def test_la_clave_de_idempotencia_recupera_la_respuesta_tras_la_comanda(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """Carla completa la ronda y pierde la respuesta: con la misma clave la recupera (sin la
    clave, ya sería 409 `RONDA_YA_ENVIADA`)."""
    ana, carla = await comensales(cliente, mesa.codigo_publico, 2)
    await pedir_y_confirmar(cliente, ana, platillo.id)
    primera = await no_voy_a_pedir(cliente, carla, clave="intento-1")
    assert primera.json()["estado"] == "enviada"
    otra = await no_voy_a_pedir(cliente, carla, clave="intento-1")
    assert (otra.status_code, otra.headers.get("idempotent-replay")) == (200, "true")
    assert otra.json() == primera.json()
    assert codigo(await no_voy_a_pedir(cliente, carla)) == (409, "RONDA_YA_ENVIADA")


# ---------------------------------------------------------------------------
# Dos conexiones reales
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


@pytest.mark.ac("AC-11.5")
async def test_no_voy_a_pedir_y_la_ultima_confirmacion_a_la_vez_dejan_una_comanda(
    mesa_real: MesaReal,
) -> None:
    """Ana ya confirmó; Beto confirma y Carla dice que no a la vez, cada uno en su conexión. Los
    dos toman el `FOR UPDATE` de la sesión: sale una sola comanda, con `secuencia` 1 y las dos
    órdenes con platillos."""
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    carla = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.confirmar(ana)
    await mesa_real.agregar(beto)
    resultados = await asyncio.gather(
        mesa_real.confirmar(beto), mesa_real.no_voy_a_pedir(carla), return_exceptions=True
    )
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    confirmaciones = [r for r in resultados if isinstance(r, orden.Confirmacion)]
    assert sum(c.comanda_id is not None for c in confirmaciones) == 1
    async with mesa_real.fabrica() as s:
        comandas = (
            await s.execute(
                select(Comanda.secuencia, Comanda.num_comensales).where(
                    Comanda.sesion_id == ana.sesion_id
                )
            )
        ).all()
    assert [tuple(c) for c in comandas] == [(1, 2)]


# ---------------------------------------------------------------------------
# Ronda de revisión de la maestra (A1, B1, C1, C2, C3)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-11.5")
async def test_no_voy_a_pedir_cuenta_como_actividad_de_la_mesa(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana = await comensal(sesion, mesa)
    futuro = datetime.now(UTC) + timedelta(hours=1)
    await orden.no_voy_a_pedir(sesion, ana, ahora=futuro)
    g = await sesion.scalar(
        select(SesionGrupal)
        .where(SesionGrupal.id == ana.sesion_id)
        .execution_options(populate_existing=True)
    )
    assert g is not None and g.ultima_actividad_en == futuro


@pytest.mark.ac("AC-11.5")
async def test_no_voy_a_pedir_espera_a_quien_inserta_hijos_de_la_sesion(
    mesa_real: MesaReal,
) -> None:
    """Dos conexiones: A tiene la sesión `FOR KEY SHARE` (como el INSERT de una orden, por la
    FK); B dice «No voy a pedir», pide `FOR UPDATE` y debe esperar. Con `FOR NO KEY UPDATE` no
    esperaría."""
    ana = await mesa_real.comensal()
    carla = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.confirmar(ana)
    async with mesa_real.fabrica() as a:
        await a.execute(
            text("SELECT 1 FROM sesion_grupal WHERE id = :s FOR KEY SHARE"),
            {"s": ana.sesion_id},
        )
        tarea = asyncio.ensure_future(mesa_real.no_voy_a_pedir(carla))
        hecho, _ = await asyncio.wait({tarea}, timeout=1.5)
        assert not hecho, "no esperó al FOR KEY SHARE: no toma FOR UPDATE"
        await a.rollback()
    await asyncio.wait_for(tarea, 10)


@pytest.mark.ac("AC-11.5")
async def test_dos_no_voy_a_pedir_a_la_vez_del_ultimo_par_dejan_una_comanda(
    mesa_real: MesaReal,
) -> None:
    ana = await mesa_real.comensal()
    beto = await mesa_real.comensal()
    carla = await mesa_real.comensal()
    await mesa_real.agregar(ana)
    await mesa_real.confirmar(ana)
    resultados = await asyncio.gather(
        mesa_real.no_voy_a_pedir(beto), mesa_real.no_voy_a_pedir(carla), return_exceptions=True
    )
    assert not [r for r in resultados if isinstance(r, BaseException)], resultados
    async with mesa_real.fabrica() as s:
        comandas = (
            await s.execute(
                select(Comanda.secuencia, Comanda.num_comensales).where(
                    Comanda.sesion_id == ana.sesion_id
                )
            )
        ).all()
    assert [tuple(c) for c in comandas] == [(1, 1)]


@pytest.fixture
async def marisol(fabrica_personal: Fabrica, restaurante: Restaurante) -> ciclo.AutorPersonal:
    persona: PersonalRestaurante = await fabrica_personal(restaurante, nombre="Marisol")
    return de_personal(persona.id)


async def _ordenes_por_estado(sesion: AsyncSession, sesion_id: UUID) -> list[str]:
    return sorted(
        (
            await sesion.scalars(
                select(OrdenPersonal.estado)
                .where(OrdenPersonal.sesion_id == sesion_id)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


@pytest.mark.ac("AC-11.5")
async def test_si_todos_dijeron_que_no_cerrar_las_cuentas_no_deja_ordenes_vivas(
    sesion: AsyncSession, mesa: Mesa, marisol: ciclo.AutorPersonal
) -> None:
    """Revisión B1: dos «No voy a pedir» y el personal cierra las cuentas: las órdenes vacías
    pasan a `cerrada` (ninguna queda `confirmada`) y, al reabrir una cuenta, ese comensal
    vuelve sin orden viva, no «listo»."""
    restaurante_id = mesa.restaurante_id
    ana, beto = [await comensal(sesion, mesa) for _ in range(2)]
    for invitado in (ana, beto):
        await orden.no_voy_a_pedir(sesion, invitado)
    cerradas = await ciclo.cerrar_cuentas_de_la_mesa(sesion, restaurante_id, ana.sesion_id, marisol)
    assert cerradas == 2
    assert await _ordenes_por_estado(sesion, ana.sesion_id) == ["cerrada", "cerrada"]
    await ciclo.reabrir_cuenta(sesion, restaurante_id, ana.sesion_id, ana.miembro_id, marisol)
    assert (await orden.mi_orden(sesion, ana)) is None


@pytest.mark.ac("AC-11.5")
async def test_cerrar_mi_cuenta_tras_no_voy_a_pedir_cierra_la_orden_vacia(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, _beto = [await comensal(sesion, mesa) for _ in range(2)]
    await orden.no_voy_a_pedir(sesion, ana)
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    assert await _ordenes_por_estado(sesion, ana.sesion_id) == ["cerrada"]


@pytest.mark.ac("AC-11.5")
async def test_retirado_o_flotante_no_dice_no_voy_a_pedir_y_sesion_cerrada_es_410(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto, carla = [await comensal(sesion, mesa) for _ in range(3)]
    await poner_miembro(sesion, ana.miembro_id, "retirado")
    await poner_miembro(sesion, beto.miembro_id, "flotante")
    for invitado in (ana, beto):
        with pytest.raises(ErrorCarta) as error:
            await orden.no_voy_a_pedir(sesion, invitado)
        assert (error.value.http, error.value.codigo) == (403, "FUERA_DE_LA_MESA")
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": carla.sesion_id},
    )
    await sesion.commit()
    with pytest.raises(ErrorCarta) as error:
        await orden.no_voy_a_pedir(sesion, carla)
    assert (error.value.http, error.value.codigo) == (410, "SESION_CERRADA")


@pytest.mark.ac("AC-11.5")
async def test_la_misma_clave_en_dos_comensales_no_se_cruza(
    cliente: AsyncClient, mesa: Mesa
) -> None:
    ana, beto, _carla = await comensales(cliente, mesa.codigo_publico, 3)
    de_ana = await no_voy_a_pedir(cliente, ana, clave="misma")
    de_beto = await no_voy_a_pedir(cliente, beto, clave="misma")
    assert de_beto.status_code == 200, de_beto.text
    assert "idempotent-replay" not in de_beto.headers
    assert de_beto.json()["id"] != de_ana.json()["id"]


@pytest.mark.ac("AC-11.1", "AC-11.5")
async def test_la_misma_clave_en_no_voy_a_pedir_y_en_confirmar_no_se_cruza(
    cliente: AsyncClient, mesa: Mesa, platillo: Platillo
) -> None:
    """Cada acción tiene su ámbito: si no, confirmar los tacos contestaría la orden vacía de antes."""
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await no_voy_a_pedir(cliente, ana, clave="misma")).json()["items"] == []
    assert (await deshacer(cliente, ana)).status_code == 200
    assert (await agregar(cliente, ana, platillo.id)).status_code == 201
    confirmada = await confirmar(cliente, ana, "misma")
    assert "idempotent-replay" not in confirmada.headers
    assert (confirmada.json()["estado"], len(confirmada.json()["items"])) == ("confirmada", 1)


@pytest.mark.ac("AC-11.5")
async def test_repetirlo_con_otra_clave_no_guarda_nada(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """Sólo guarda su respuesta la petición que cambió la orden: la tabla no crece con cada toque."""
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    for n in range(4):
        respuesta = await no_voy_a_pedir(cliente, ana, clave=f"toque-{n}")
        assert (respuesta.status_code, respuesta.json()["estado"]) == (200, "confirmada")
    claves = select(ClaveIdempotencia.clave)
    assert len((await sesion.scalars(claves)).all()) == 1


@pytest.mark.ac("AC-11.2", "AC-11.5")
async def test_confirmar_tras_no_voy_a_pedir_devuelve_la_orden_sin_cambios(
    cliente: AsyncClient, mesa: Mesa
) -> None:
    """Revisión C3: confirmar es «estoy listo» y ya lo está: 200 sin cambios, no 409
    `ORDEN_VACIA` (que es para mandar una orden vacía que se arma)."""
    ana, _beto = await comensales(cliente, mesa.codigo_publico, 2)
    dicho = await no_voy_a_pedir(cliente, ana)
    otra = await confirmar(cliente, ana)
    assert otra.status_code == 200, otra.text
    cuerpo = otra.json()
    assert (cuerpo["id"], cuerpo["estado"], cuerpo["items"]) == (
        dicho.json()["id"],
        "confirmada",
        [],
    )


@pytest.mark.ac("AC-11.5")
async def test_al_terminar_la_sesion_las_ordenes_vacias_confirmadas_se_cierran(
    sesion: AsyncSession, mesa: Mesa
) -> None:
    """Revisión B1, cierre en lote (`_terminar`, las sesiones huérfanas): `cerrar_ordenes_armando`
    también cierra las confirmadas sin ítems vigentes."""
    ana, beto = [await comensal(sesion, mesa) for _ in range(2)]
    for invitado in (ana, beto):
        await orden.no_voy_a_pedir(sesion, invitado)
    assert await orden.cerrar_ordenes_armando(sesion, [ana.sesion_id]) == 0
    await sesion.commit()
    assert await _ordenes_por_estado(sesion, ana.sesion_id) == ["cerrada", "cerrada"]
