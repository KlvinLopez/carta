"""T-3.4: `GET /op/mesas` y `GET /op/mesas/{mesa_id}` (US-28, AC-28.1), y el aislamiento de
todo `/op` entre restaurantes (regla dura 6: un recurso ajeno es 404).
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, Platillo, Restaurante
from app.services import ciclo, entrada, orden
from tests import fabricas
from tests.aparato_pruebas import cabecera_aparato
from tests.ciclo_pruebas import de_personal, mesa_con_ronda
from tests.conftest import Fabrica
from tests.fabricas import crear_solicitud
from tests.orden_pruebas import comensal
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"


async def _mesas(cliente: AsyncClient, cabecera: dict[str, str]) -> dict[str, dict]:  # type: ignore[type-arg]
    respuesta = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    return {m["id"]: m for m in respuesta.json()["mesas"]}


@pytest.mark.ac("AC-28.1")
async def test_las_mesas_con_su_estado_del_ciclo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    libre = await fabrica_mesa(restaurante, numero=1)
    abierta = await fabrica_mesa(restaurante, numero=2)
    cerrando = await fabrica_mesa(restaurante, numero=3)
    pagada = await fabrica_mesa(restaurante, numero=4)
    await fabrica_mesa(restaurante, numero=5, activa=False)  # de baja: no se lista
    otra = await fabricas.crear_mesa(sesion, await fabricas.crear_restaurante(sesion))

    # Mesa 2: dos comensales, uno listo y una llamada.
    ana = await comensal(sesion, abierta)
    beto = await comensal(sesion, abierta)
    await orden.agregar(sesion, ana, platillo.id)
    await orden.agregar(sesion, beto, platillo.id)
    await orden.confirmar(sesion, ana)
    await fabricas.crear_llamada(sesion, ana.sesion_id)
    await entrada.cambiar_entrada(
        sesion, restaurante.id, ana.sesion_id, True, de_personal(persona.id)
    )
    # Mesa 3: la primera ronda servida y las cuentas cerradas; uno avisa «ya pagué».
    tres = await mesa_con_ronda(sesion, cerrando, platillo.id)
    await ciclo.cerrar_cuentas_de_la_mesa(
        sesion, restaurante.id, tres.sesion_id, de_personal(persona.id)
    )
    await ciclo.avisar_pago(sesion, tres.comensales[0])
    # Mesa 4: pagada.
    cuatro = await mesa_con_ronda(sesion, pagada, platillo.id, cuantos=1)
    await ciclo.cerrar_cuentas_de_la_mesa(
        sesion, restaurante.id, cuatro.sesion_id, de_personal(persona.id)
    )
    await ciclo.validar_pago(
        sesion,
        restaurante.id,
        cuatro.sesion_id,
        cuatro.comensales[0].miembro_id,
        de_personal(persona.id),
    )

    respuesta = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    cuerpo = respuesta.json()
    assert cuerpo["yo"]["persona"]["id"] == str(persona.id)
    assert cuerpo["ajustes"] == {
        "amarillo_min": 20,
        "rojo_min": 40,
        "recordatorio_min": 30,
        "cerrar_primero_min": 120,  # desde la última acción, no rojo más 2 h (T-4.55)
        "revisar_min": 80,
        "sonidos": {
            "amarillo": False,
            "rojo": False,
            "revisar": True,
            "cerrar_primero": False,
        },
    }
    mesas = {m["numero"]: m for m in cuerpo["mesas"]}
    assert sorted(mesas) == [1, 2, 3, 4]
    assert str(otra.id) not in respuesta.text

    assert mesas[1]["estado"] == "libre" and mesas[1]["sesion_id"] is None
    assert mesas[1]["id"] == str(libre.id)
    dos = mesas[2]
    assert dos["estado"] == "abierta"
    assert dos["sesion_id"] == str(ana.sesion_id)
    assert (dos["comensales"], dos["listos"]) == (2, 1)
    assert dos["entrada_cerrada"] is True
    assert dos["llamadas_pendientes"] == 1
    assert dos["abierta_en"] is not None and dos["ultima_accion_en"] is not None
    assert dos["ultima_comanda"] is None
    assert mesas[3]["estado"] == "cuenta_cerrada"
    assert mesas[3]["avisos_pagado"] == 1
    assert mesas[3]["ultima_comanda"]["estado"] == "servida"
    assert mesas[3]["ultima_comanda"]["secuencia"] == 1
    assert mesas[4]["estado"] == "pagada"
    assert mesas[4]["avisos_pagado"] == 0


@pytest.mark.ac("AC-28.1")
async def test_la_entrada_cerrada_y_la_comanda_abierta_sin_solicitudes(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante)
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await entrada.cambiar_entrada(
        sesion, restaurante.id, ronda.sesion_id, True, de_personal(persona.id)
    )
    # Una solicitud que quedó en la base (ya nadie las crea, T-4.22) no sale en el piso ni en el
    # detalle desde T-4.26.
    await crear_solicitud(sesion, mesa.id, mesa.restaurante_id, alias="Luis")
    mesas = await _mesas(cliente, await cabecera_de(sesion, persona))
    vista = mesas[str(mesa.id)]
    assert vista["entrada_cerrada"] is True
    assert "solicitudes_pendientes" not in vista
    assert vista["ultima_comanda"]["estado"] == "abierta"
    detalle = await cliente.get(f"{OP}/mesas/{mesa.id}", headers=await cabecera_de(sesion, persona))
    assert detalle.status_code == 200, detalle.text
    assert detalle.json()["solicitudes"] == []  # obsoleto, vacío una versión más (ronda 1, A1)


@pytest.mark.ac("AC-28.1")
async def test_el_etag_de_las_mesas_y_el_304(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    ernesto = await fabrica_personal(restaurante, nombre="Ernesto")
    cabecera = await cabecera_de(sesion, marisol)
    primera = await cliente.get(f"{OP}/mesas", headers=cabecera)
    etag = primera.headers["etag"]
    igual = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": etag})
    assert igual.status_code == 304 and igual.headers["etag"] == etag
    assert igual.content == b""
    # Cada persona tiene su versión (lleva su `yo`).
    otra = await cliente.get(f"{OP}/mesas", headers=await cabecera_de(sesion, ernesto))
    assert otra.headers["etag"] != etag
    # Un comensal que entra cambia la versión.
    await comensal(sesion, mesa)
    nueva = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": etag})
    assert nueva.status_code == 200 and nueva.headers["etag"] != etag


@pytest.mark.ac("AC-28.1")
async def test_el_detalle_de_la_mesa(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    cabecera = await cabecera_de(sesion, persona)
    vacia = await cliente.get(f"{OP}/mesas/{mesa.id}", headers=cabecera)
    assert vacia.status_code == 200, vacia.text
    assert vacia.json()["mesa"]["estado"] == "libre"
    assert vacia.json()["miembros"] == [] and vacia.json()["historial"] == []

    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    for invitado in ronda.comensales:  # dos «Ana»: se distinguen por número (AC-31.9)
        await sesion.execute(
            text("UPDATE miembro_sesion SET alias = 'Ana' WHERE id = :m"),
            {"m": invitado.miembro_id},
        )
    await sesion.commit()
    await fabricas.crear_llamada(sesion, ronda.sesion_id)
    respuesta = await cliente.get(f"{OP}/mesas/{mesa.id}", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    assert cuerpo["mesa"]["estado"] == "abierta"
    assert [(m["alias"], m["numero_alias"]) for m in cuerpo["miembros"]] == [
        ("Ana", 1),
        ("Ana", 2),
    ]
    assert all(m["cuenta"]["estado"] == "pidiendo" for m in cuerpo["miembros"])
    assert len(cuerpo["comandas"]) == 1
    assert len(cuerpo["comandas"][0]["por_comensal"]) == 2
    assert len(cuerpo["llamadas"]) == 1
    assert [p["paso"] for p in cuerpo["historial"]][:1] == ["primer_escaneo"]


# ---------------------------------------------------------------------------
# Aislamiento: un recurso de otro restaurante es 404 en todo `/op`
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.3")
async def test_un_recurso_de_otro_restaurante_es_404_en_todo_op(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
) -> None:
    """La cookie de un restaurante con los ids de otro (mesa, comanda, llamada, platillo):
    404 idéntico a uno inexistente; nada cambia en el otro. Las listas (`/op/mesas`,
    `/op/comandas`, `/op/platillos`) sólo traen lo propio, y la línea (`/op/eventos`) sólo los
    avisos propios (`test_linea_personal.py`)."""
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ajeno = await fabricas.crear_restaurante(sesion)
    mesa = await fabricas.crear_mesa(sesion, ajeno)
    categoria = await fabricas.crear_categoria(sesion, ajeno)
    platillo = await fabricas.crear_platillo(sesion, ajeno, categoria)
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await sesion.scalar(
        text("SELECT id FROM comanda WHERE sesion_id = :s"), {"s": ronda.sesion_id}
    )
    llamada = await fabricas.crear_llamada(sesion, ronda.sesion_id)
    pedidos = [
        ("get", f"{OP}/mesas/{{}}", mesa.id, None),
        ("post", f"{OP}/comandas/{{}}/atender", comanda, None),
        ("post", f"{OP}/comandas/{{}}/servir", comanda, None),
        ("post", f"{OP}/llamadas/{{}}/atender", llamada.id, None),
        ("post", f"{OP}/platillos/{{}}/disponible", platillo.id, {"disponible": False}),
    ]
    for metodo, plantilla, ajeno_id, cuerpo in pedidos:
        ajena = await cliente.request(
            metodo, plantilla.format(ajeno_id), json=cuerpo, headers=cabecera
        )
        inexistente = await cliente.request(
            metodo, plantilla.format(uuid4()), json=cuerpo, headers=cabecera
        )
        assert ajena.status_code == inexistente.status_code == 404, (plantilla, ajena.text)
        assert ajena.json()["error"]["codigo"] == "RECURSO_NO_ENCONTRADO"
        assert ajena.json()["error"]["mensaje"] == inexistente.json()["error"]["mensaje"]
    estado = await sesion.scalar(
        text("SELECT estado::text FROM comanda WHERE id = :c"), {"c": comanda}
    )
    assert estado == "abierta"
    assert (await sesion.get(Platillo, platillo.id, populate_existing=True)).disponible is True  # type: ignore[union-attr]
    for ruta in ("/mesas", "/comandas", "/platillos"):
        respuesta = await cliente.get(f"{OP}{ruta}", headers=cabecera)
        assert respuesta.status_code == 200
        for ajeno_id in (mesa.id, comanda, llamada.id, platillo.id):
            assert str(ajeno_id) not in respuesta.text, ruta


@pytest.mark.ac("AC-28.1")
async def test_sin_cookie_las_mesas_son_401(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """Desde un aparato autorizado (T-3.27) y sin la cookie de la persona."""
    aparato = await cabecera_aparato(sesion, restaurante.id)
    for ruta in ("/mesas", f"/mesas/{uuid4()}", "/comandas", "/platillos", "/resumen", "/eventos"):
        respuesta = await cliente.get(f"{OP}{ruta}", headers=aparato)
        assert respuesta.status_code == 401, ruta
        assert respuesta.json()["error"]["codigo"] == "SIN_CREDENCIAL"
