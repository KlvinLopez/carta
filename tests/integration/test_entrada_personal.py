"""T-4.23 y T-4.27 · Lo que hace la mesa y el personal (Spec 004, US-42; AC-42.4, AC-42.10,
AC-42.15 a AC-42.22 y AC-42.27), con La Ceiba real por HTTP (fixture `ceiba` de
`tests/op_mesa_pruebas.py`).

- «Dar entrada» desde `/op` y desde los pedidos del dueño, con la sesión que se ve y «cerrar
  primero» (AC-42.4, AC-42.10, AC-42.18);
- «No había nadie» marca la mesa y sólo el dueño la regresa (AC-42.20);
- «Entró <alias>», «No lo conozco» y sacar entre dos (AC-42.15 a AC-42.17), sólo sobre quien
  entró después (AC-42.27: la escena de la tarjeta A16);
- los teléfonos en la tarjeta de la comanda, «Confirma en la mesa» y el tope de piezas (AC-42.19,
  AC-42.21, AC-42.22).

Las carreras con dos conexiones reales están en `test_entrada_personal_carreras.py`.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import select, text

from app.db.models import (
    CategoriaMenu,
    DudaMesa,
    LlaveMesa,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    Platillo,
    RolOperador,
    SesionGrupal,
    Usuario,
)
from app.services import orden
from app.services import sesion as servicio_sesion
from tests.auth_pruebas import cabecera_de as cabecera_operador
from tests.comanda_pruebas import agregar, confirmar, no_voy_a_pedir
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, estado, token_de
from tests.llave_pruebas import SIN_LLAVE, llave_del_personal
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo

__all__ = ["ceiba"]

A = "/api/v1/admin"
SIN_CACHE = "private, no-store"


# ---------------------------------------------------------------------------
# Ayudantes
# ---------------------------------------------------------------------------


async def _dueno(
    c: Ceiba, fabrica_operador: Fabrica, rol: RolOperador = RolOperador.propietario
) -> tuple[UUID, dict[str, str]]:
    operador = await fabrica_operador(c.restaurante, rol=rol)
    usuario = await c.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return usuario.id, cabecera_operador(usuario.firebase_uid)


def _pedidos(c: Ceiba, ruta: str) -> str:
    return f"{A}/restaurantes/{c.restaurante.id}/pedidos{ruta}"


async def _dar_entrada(
    c: Ceiba, sesion_id: str | None = None, *, quien: dict[str, str] | None = None, **extra: Any
) -> Response:
    return await c.cliente.post(
        f"{OP}/mesas/{c.mesa_id}/dar-entrada",
        headers=quien or c.marisol,
        json={"sesion_id": sesion_id, **extra},
    )


async def _unirse(c: Ceiba, **cuerpo: Any) -> Response:
    """`entrar` con lo que se le pase (cifras, llave u `orden`): sin la llave del gancho."""
    return await c.cliente.post(
        f"{P}/sesion/entrar",
        json={"codigo_mesa": c.codigo, **cuerpo},
        headers={SIN_LLAVE: "1"},
    )


def _secreto(llave: dict[str, Any]) -> str:
    return str(llave["enlace"]).split("#", 1)[1]


async def _piso(c: Ceiba, quien: dict[str, str] | None = None) -> tuple[dict[str, Any], str]:
    respuesta = await c.cliente.get(f"{OP}/mesas", headers=quien or c.marisol)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo: dict[str, Any] = respuesta.json()
    return cuerpo, respuesta.headers["etag"]


async def _mesa_del_piso(c: Ceiba) -> dict[str, Any]:
    cuerpo, _ = await _piso(c)
    mesa: dict[str, Any] = next(m for m in cuerpo["mesas"] if m["id"] == str(c.mesa_id))
    return mesa


async def _variante_comoda(c: Ceiba) -> None:
    await c.sesion.execute(
        text("UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r"),
        {"r": c.restaurante.id},
    )
    await c.sesion.commit()


async def _llaves_del_personal(c: Ceiba) -> list[LlaveMesa]:
    return list(
        (
            await c.sesion.scalars(
                select(LlaveMesa)
                .where(LlaveMesa.mesa_id == c.mesa_id, LlaveMesa.dada_por != "comensal")
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def _mesa(c: Ceiba) -> Mesa:
    fila = await c.sesion.get(Mesa, c.mesa_id, populate_existing=True)
    assert fila is not None
    return fila


async def _miembro(c: Ceiba, token: str) -> MiembroSesion:
    fila = await c.sesion.get(MiembroSesion, UUID(c.miembro(token)), populate_existing=True)
    assert fila is not None
    return fila


async def _no_lo_conozco(c: Ceiba, por: str, sobre: str) -> Response:
    return await c.cliente.post(
        f"{P}/miembros/{c.miembro(sobre)}/no-lo-conozco", headers=con_token(por)
    )


def _resultado(respuesta: Response) -> str:
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == SIN_CACHE
    valor: str = respuesta.json()["resultado"]
    return valor


async def _otro_platillo(c: Ceiba, fabrica_platillo: Fabrica, nombre: str) -> UUID:
    base = await c.sesion.get(Platillo, c.platillo_id)
    assert base is not None and base.categoria_id is not None
    categoria = await c.sesion.get(CategoriaMenu, base.categoria_id)
    nuevo = await fabrica_platillo(c.restaurante, categoria, nombre=nombre)
    platillo_id: UUID = nuevo.id
    return platillo_id


# ---------------------------------------------------------------------------
# AC-42.4 · AC-42.10 · «Dar entrada»
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.4")
async def test_dar_entrada_desde_op_y_el_piso_cuenta_entraron_n_de_m(ceiba: Ceiba) -> None:
    """Marisol da la entrada a la mesa 7 libre: un QR y seis cifras para los 4 lugares, una sola
    vez y sin caché; el piso enseña «Entraron 0 de 4» sin cifras ni QR, y al unirse alguien con
    las cifras, «Entraron 1 de 4» (con otro `ETag`). Dar otra sustituye a la anterior."""
    respuesta = await _dar_entrada(ceiba)
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.headers["cache-control"] == SIN_CACHE
    llave = respuesta.json()
    assert set(llave) == {"cifras", "enlace", "vence_en", "cupo", "entradas", "mesa_numero"}
    assert len(llave["cifras"]) == 6 and llave["cifras"].isdigit()
    assert (llave["cupo"], llave["entradas"], llave["mesa_numero"]) == (4, 0, 7)
    piso, etag = await _piso(ceiba)
    mesa = next(m for m in piso["mesas"] if m["id"] == str(ceiba.mesa_id))
    en_curso = mesa["llave_en_curso"]
    assert (en_curso["cupo"], en_curso["entradas"], en_curso["dada_por"]) == (4, 0, "personal")
    assert llave["cifras"] not in str(piso) and _secreto(llave) not in str(piso)

    unida = await _unirse(ceiba, cifras=llave["cifras"])
    assert unida.status_code == 200, unida.text
    mesa = await _mesa_del_piso(ceiba)
    assert mesa["llave_en_curso"]["entradas"] == 1
    assert (await _piso(ceiba))[1] != etag

    otra = await _dar_entrada(ceiba, unida.json()["sesion"]["id"])
    assert otra.status_code == 201, otra.text
    vieja = await _unirse(ceiba, llave=_secreto(llave))
    assert codigo(vieja) == (409, "LLAVE_VENCIDA")
    assert (await _mesa_del_piso(ceiba))["llave_en_curso"]["entradas"] == 0


@pytest.mark.ac("AC-42.4", "AC-42.10")
async def test_el_vence_en_del_piso_es_el_de_la_llave_que_se_dio(
    ceiba: Ceiba, fabrica_operador: Fabrica
) -> None:
    """Nota de la maestra (revisión de T-4.25): la pantalla reconoce su llave en el piso por
    `vence_en` (el contrato no trae id), así que `LlaveDada.vence_en` y
    `MesaOp.llave_en_curso.vence_en` salen de la misma columna y se serializan igual, al
    microsegundo y con la misma zona: el texto de la respuesta es idéntico, en `/op` y en el
    panel del dueño, y es la `vence_en` guardada."""
    dada = await _dar_entrada(ceiba)
    assert dada.status_code == 201, dada.text
    piso = await _mesa_del_piso(ceiba)
    assert piso["llave_en_curso"]["vence_en"] == dada.json()["vence_en"]
    # B2 de la ronda 1: el mismo instante, no sólo el mismo texto.
    assert datetime.fromisoformat(piso["llave_en_curso"]["vence_en"]) == datetime.fromisoformat(
        dada.json()["vence_en"]
    )
    [fila] = [ll for ll in await _llaves_del_personal(ceiba) if ll.sustituida_en is None]
    assert datetime.fromisoformat(dada.json()["vence_en"]) == fila.vence_en

    _, cabecera = await _dueno(ceiba, fabrica_operador)
    del_panel = await ceiba.cliente.post(
        _pedidos(ceiba, f"/mesas/{ceiba.mesa_id}/dar-entrada"),
        headers=cabecera,
        json={"sesion_id": None},
    )
    assert del_panel.status_code == 201, del_panel.text
    vivo = await ceiba.cliente.get(
        f"{A}/restaurantes/{ceiba.restaurante.id}/mesas-vivo", headers=cabecera
    )
    mesa = next(m for m in vivo.json()["mesas"] if m["id"] == str(ceiba.mesa_id))
    assert mesa["llave_en_curso"]["vence_en"] == del_panel.json()["vence_en"]
    assert (await _mesa_del_piso(ceiba))["llave_en_curso"]["vence_en"] == del_panel.json()[
        "vence_en"
    ]
    assert del_panel.json()["vence_en"] != dada.json()["vence_en"]  # la nueva sustituyó


@pytest.mark.ac("AC-42.4")
async def test_el_cupo_ajustado_y_la_llave_vencida_no_salen_en_el_piso(ceiba: Ceiba) -> None:
    respuesta = await _dar_entrada(ceiba, cupo=2)
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.json()["cupo"] == 2
    assert (await _mesa_del_piso(ceiba))["llave_en_curso"]["cupo"] == 2
    await ceiba.sesion.execute(
        text(
            "UPDATE llave_mesa SET creada_en = creada_en - interval '1 hour', "
            "vence_en = vence_en - interval '1 hour' WHERE mesa_id = :m"
        ),
        {"m": ceiba.mesa_id},
    )
    await ceiba.sesion.commit()
    assert (await _mesa_del_piso(ceiba))["llave_en_curso"] is None


@pytest.mark.ac("AC-42.10")
async def test_dar_entrada_desde_los_pedidos_del_dueno(
    ceiba: Ceiba, fabrica_operador: Fabrica
) -> None:
    """Doña Lupe da la entrada desde su panel, con las mismas reglas: la llave queda a su nombre
    (`dada_por = operador`) y la mesa entra igual."""
    usuario_id, cabecera = await _dueno(ceiba, fabrica_operador)
    respuesta = await ceiba.cliente.post(
        _pedidos(ceiba, f"/mesas/{ceiba.mesa_id}/dar-entrada"),
        headers=cabecera,
        json={"sesion_id": None},
    )
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.headers["cache-control"] == SIN_CACHE
    [fila] = [ll for ll in await _llaves_del_personal(ceiba) if ll.sustituida_en is None]
    assert (fila.dada_por, fila.usuario_id, fila.personal_id) == ("operador", usuario_id, None)
    unida = await _unirse(ceiba, llave=_secreto(respuesta.json()))
    assert unida.status_code == 200, unida.text
    vivo = await ceiba.cliente.get(
        f"{A}/restaurantes/{ceiba.restaurante.id}/mesas-vivo", headers=cabecera
    )
    mesa = next(m for m in vivo.json()["mesas"] if m["id"] == str(ceiba.mesa_id))
    assert mesa["llave_en_curso"]["dada_por"] == "operador"
    assert mesa["llave_en_curso"]["entradas"] == 1


@pytest.mark.ac("AC-42.4")
async def test_la_sesion_que_se_ve_tiene_que_ser_la_viva(
    ceiba: Ceiba, fabrica_mesa: Fabrica
) -> None:
    """Quien vio la mesa libre no da la llave a la sesión que abrió otro mientras tanto (409
    `SESION_NO_VIGENTE`); la sesión de otra mesa es 404; con la que se ve, 201."""
    ana = await ceiba.comensal()
    libre = await _dar_entrada(ceiba, None)
    assert codigo(libre) == (409, "SESION_NO_VIGENTE")
    otra = await fabrica_mesa(ceiba.restaurante, numero=8)
    de_otra = await ceiba.cliente.post(
        f"{OP}/mesas/{otra.id}/dar-entrada",
        headers=ceiba.marisol,
        json={"sesion_id": ceiba.sesion_id(ana)},
    )
    assert de_otra.status_code == 404, de_otra.text
    assert (await _dar_entrada(ceiba, ceiba.sesion_id(ana))).status_code == 201


@pytest.mark.ac("AC-42.18")
@pytest.mark.parametrize("estado_mesa", ["cuenta_cerrada", "pagada"])
async def test_con_la_cuenta_cerrada_o_pagada_primero_se_cierra(
    ceiba: Ceiba, estado_mesa: str
) -> None:
    """«Dar entrada» a la mesa pagada que nadie marcó limpia (o con la cuenta cerrada): 409
    `CERRAR_PRIMERO` con `detalles.estado` y ninguna llave nueva; también por el servicio, sin la
    sesión que se ve (nota 1 de la ronda de T-4.22)."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    cerrada = await ceiba.en_miembro("cuenta/cerrar", ana)
    assert cerrada.status_code == 200, cerrada.text
    if estado_mesa == "pagada":
        pagada = await ceiba.en_miembro("pago/validar", ana)
        assert pagada.status_code == 200, pagada.text
    antes = len(await _llaves_del_personal(ceiba))
    respuesta = await _dar_entrada(ceiba, ceiba.sesion_id(ana))
    assert codigo(respuesta) == (409, "CERRAR_PRIMERO")
    assert respuesta.json()["error"]["detalles"] == {"estado": estado_mesa}
    with pytest.raises(Exception) as error:
        await llave_del_personal(ceiba.sesion, await _mesa(ceiba))
    assert getattr(error.value, "codigo", None) == "CERRAR_PRIMERO"
    assert len(await _llaves_del_personal(ceiba)) == antes


@pytest.mark.ac("AC-42.18")
async def test_cerrar_primero_min_es_su_columna_y_la_mesa_que_lo_paso_recibe_llave(
    ceiba: Ceiba,
) -> None:
    """El piso publica `cerrar_primero_min` tal como está guardado, contado desde la última acción
    (T-4.55): mover el rojo o el ajuste que antes se le sumaba no lo cambia. Una sesión abierta que
    ya lo pasó sí recibe la llave: cerrar primero lo ofrece el teléfono, y dar la entrada es
    secundaria."""
    piso, _ = await _piso(ceiba)
    assert piso["ajustes"]["cerrar_primero_min"] == 120
    for cambio, esperado in (
        ("estatus_rojo_min = 30, rojo_aprobacion_min = 60", 120),
        ("cerrar_primero_min = 90", 90),
    ):
        await ceiba.sesion.execute(
            text(f"UPDATE ajuste_restaurante SET {cambio} WHERE restaurante_id = :r"),
            {"r": ceiba.restaurante.id},
        )
        await ceiba.sesion.commit()
        piso, _ = await _piso(ceiba)
        assert piso["ajustes"]["cerrar_primero_min"] == esperado, cambio
    ana = await ceiba.comensal()
    await ceiba.sesion.execute(
        text(
            "UPDATE sesion_grupal SET ultima_accion_en = now() - interval '3 hours', "
            "inicio = now() - interval '3 hours' WHERE id = :s"
        ),
        {"s": ceiba.sesion_id(ana)},
    )
    await ceiba.sesion.commit()
    assert (await _dar_entrada(ceiba, ceiba.sesion_id(ana))).status_code == 201


# ---------------------------------------------------------------------------
# AC-42.20 · «No había nadie» y regresar la mesa
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.20")
async def test_no_habia_nadie_marca_la_mesa_en_el_piso_y_en_el_panel(
    ceiba: Ceiba, fabrica_operador: Fabrica
) -> None:
    """Marisol libera la mesa 7 con «No había nadie»: queda marcada a su nombre en el piso y en
    los pedidos en vivo del dueño. Liberar sin el motivo no marca."""
    _, cabecera = await _dueno(ceiba, fabrica_operador)
    ana = await ceiba.comensal()
    sin_motivo = await ceiba.en_mesa("liberar", ana)
    assert sin_motivo.status_code == 200, sin_motivo.text
    assert (await _mesa(ceiba)).marcada_en is None
    beto = await ceiba.comensal()
    _, etag = await _piso(ceiba)
    liberada = await ceiba.en_mesa("liberar", beto, motivo="no_habia_nadie")
    assert liberada.status_code == 200, liberada.text
    marca = liberada.json()["mesa"]["marcada"]
    assert (marca["por"], marca["por_nombre"]) == ("personal", "Marisol")
    assert liberada.json()["mesa"]["estado"] == "libre"
    assert (await _piso(ceiba))[1] != etag
    assert (await _mesa_del_piso(ceiba))["marcada"]["por_nombre"] == "Marisol"
    vivo = await ceiba.cliente.get(
        f"{A}/restaurantes/{ceiba.restaurante.id}/mesas-vivo", headers=cabecera
    )
    mesa = next(m for m in vivo.json()["mesas"] if m["id"] == str(ceiba.mesa_id))
    assert mesa["marcada"]["por"] == "personal"


@pytest.mark.ac("AC-42.20", "AC-42.13")
async def test_la_mesa_marcada_pide_la_llave_en_la_variante_comoda_hasta_que_el_dueno_la_regresa(
    ceiba: Ceiba, fabrica_operador: Fabrica
) -> None:
    usuario_id, cabecera = await _dueno(ceiba, fabrica_operador)
    await _variante_comoda(ceiba)
    alguien = await _unirse(ceiba)
    assert alguien.status_code == 200, alguien.text  # la ventana de la mesa nueva
    token = token_de(alguien)
    liberada = await ceiba.en_mesa("liberar", token, motivo="no_habia_nadie")
    assert liberada.status_code == 200, liberada.text
    marcada = await _unirse(ceiba)
    assert codigo(marcada) == (409, "LLAVE_NECESARIA")
    # Con la llave del personal sí se entra (la marca sólo apaga la ventana).
    llave = (await _dar_entrada(ceiba)).json()
    assert (await _unirse(ceiba, cifras=llave["cifras"])).status_code == 200
    con_llave = await ceiba.cliente.post(
        _pedidos(ceiba, f"/mesas/{ceiba.mesa_id}/regresar"), headers=cabecera
    )
    assert con_llave.status_code == 200, con_llave.text
    assert con_llave.headers["cache-control"] == SIN_CACHE
    assert con_llave.json()["mesa"]["marcada"] is None
    fila = await _mesa(ceiba)
    assert (fila.marcada_en, fila.marcada_por_personal_id, fila.marcada_por_usuario_id) == (
        None,
        None,
        None,
    )
    otra = await _unirse(ceiba)
    assert otra.status_code == 200, otra.text  # vuelve la ventana
    del usuario_id


@pytest.mark.ac("AC-42.20")
async def test_solo_el_dueno_regresa_la_mesa(ceiba: Ceiba, fabrica_operador: Fabrica) -> None:
    """El personal no tiene ruta para regresarla (`/op` responde el 404 de una ruta que no
    existe); un gerente, el 404 de siempre en el panel; el dueño sí, y la marca del dueño (al
    liberar desde su panel) sale «por el dueño». Regresar una mesa sin marca no hace nada."""
    _, propietario = await _dueno(ceiba, fabrica_operador)
    _, gerente = await _dueno(ceiba, fabrica_operador, RolOperador.gerente)
    ana = await ceiba.comensal()
    liberada = await ceiba.cliente.post(
        _pedidos(ceiba, f"/mesas/{ceiba.mesa_id}/liberar"),
        headers=propietario,
        json={"sesion_id": ceiba.sesion_id(ana), "motivo": "no_habia_nadie"},
    )
    assert liberada.status_code == 200, liberada.text
    assert liberada.json()["mesa"]["marcada"]["por"] == "dueno"
    del_personal = await ceiba.accion(f"/mesas/{ceiba.mesa_id}/regresar", {})
    assert del_personal.status_code == 404
    del_gerente = await ceiba.cliente.post(
        _pedidos(ceiba, f"/mesas/{ceiba.mesa_id}/regresar"), headers=gerente
    )
    assert del_gerente.status_code == 404
    assert (await _mesa(ceiba)).marcada_en is not None
    for _ in range(2):  # la segunda, sin marca: no hace nada
        regresada = await ceiba.cliente.post(
            _pedidos(ceiba, f"/mesas/{ceiba.mesa_id}/regresar"), headers=propietario
        )
        assert regresada.status_code == 200, regresada.text
    assert (await _mesa(ceiba)).marcada_en is None


# ---------------------------------------------------------------------------
# AC-42.15 · «Entró <alias>»
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.15")
async def test_los_demas_comensales_ven_cuando_entro_cada_quien(ceiba: Ceiba) -> None:
    """`GET /p/sesion` trae `unido_en` de cada comensal: Ana ve que Beto entró después que ella
    (el teléfono avisa «Entró Beto» con «No lo conozco»), y su `ETag` cambia al entrar Beto."""
    ana = await ceiba.comensal()
    etag = await ceiba.etag_comensal(ana)
    beto = await ceiba.comensal()
    assert await ceiba.etag_comensal(ana) != etag
    servicio_sesion.cache_estados.vaciar()
    miembros = {m["id"]: m for m in (await estado(ceiba.cliente, ana)).json()["miembros"]}
    llegada_ana = miembros[ceiba.miembro(ana)]["unido_en"]
    llegada_beto = miembros[ceiba.miembro(beto)]["unido_en"]
    assert llegada_ana is not None and llegada_beto is not None
    assert llegada_beto > llegada_ana


# ---------------------------------------------------------------------------
# AC-42.16 · «No lo conozco» avisa y pregunta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.16")
async def test_no_lo_conozco_avisa_al_personal_y_pregunta_a_los_demas(ceiba: Ceiba) -> None:
    """Ana no reconoce a «Comensal 3»: Marisol ve la duda en la mesa 7 (piso y detalle, con otro
    `ETag`), Beto ve «Ana no conoce a Comensal 3», y «Comensal 3» sigue en la mesa. Ana otra vez:
    `ya_avisado`, nada cambia."""
    ana, beto, tercero = await ceiba.comensales(3)
    _, etag_piso = await _piso(ceiba)
    etag_beto = await ceiba.etag_comensal(beto)
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    _, etag_despues = await _piso(ceiba)
    assert etag_despues != etag_piso
    assert await ceiba.etag_comensal(beto) != etag_beto
    assert (await _mesa_del_piso(ceiba))["dudas"] == 1
    detalle = await ceiba.detalle()
    no_lo_conocen = {m["id"]: m["no_lo_conocen"] for m in detalle["miembros"]}
    assert no_lo_conocen == {
        ceiba.miembro(ana): 0,
        ceiba.miembro(beto): 0,
        ceiba.miembro(tercero): 1,
    }
    servicio_sesion.cache_estados.vaciar()
    [duda] = (await estado(ceiba.cliente, beto)).json()["dudas"]
    assert (duda["sobre_miembro_id"], duda["por_miembro_id"]) == (
        ceiba.miembro(tercero),
        ceiba.miembro(ana),
    )
    assert (await _miembro(ceiba, tercero)).estado == "activo"
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "ya_avisado"
    assert (await _piso(ceiba))[1] == etag_despues


@pytest.mark.ac("AC-42.16")
async def test_la_duda_no_le_llega_a_quien_es_objeto_de_ella(ceiba: Ceiba) -> None:
    """B1 de la ronda 1 de T-4.23: la pregunta es «a los demás». Con la cadena Ana → Beto y
    Beto → «Comensal 3» (cada uno duda de quien entró después que él, AC-42.27): «Comensal 3» no
    recibe la de Beto ni el id de quien la dijo en `GET /p/sesion`, y Ana y Beto sí. Y cuando Ana
    duda de Beto, Beto no ve esa, pero sigue viendo la suya sobre «Comensal 3» (B2 de la ronda 1
    de T-4.27); «Comensal 3» ve la de Ana sobre Beto."""
    ana, beto, tercero = await ceiba.comensales(3)
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "avisado"
    servicio_sesion.cache_estados.vaciar()
    assert (await estado(ceiba.cliente, tercero)).json()["dudas"] == []
    del_tercero = (await estado(ceiba.cliente, tercero)).text
    assert ceiba.miembro(beto) in del_tercero  # Beto sale en `miembros`...
    assert '"por_miembro_id"' not in del_tercero  # ...pero nada dice que dudó de él
    for quien in (ana, beto):
        [duda] = (await estado(ceiba.cliente, quien)).json()["dudas"]
        assert duda["sobre_miembro_id"] == ceiba.miembro(tercero)
    assert _resultado(await _no_lo_conozco(ceiba, ana, beto)) == "avisado"
    servicio_sesion.cache_estados.vaciar()
    vistas_de_beto = (await estado(ceiba.cliente, beto)).json()["dudas"]
    assert [(d["sobre_miembro_id"], d["por_miembro_id"]) for d in vistas_de_beto] == [
        (ceiba.miembro(tercero), ceiba.miembro(beto))
    ]
    vistas_de_tercero = (await estado(ceiba.cliente, tercero)).json()["dudas"]
    assert [(d["sobre_miembro_id"], d["por_miembro_id"]) for d in vistas_de_tercero] == [
        (ceiba.miembro(beto), ceiba.miembro(ana))
    ]


async def _sin_la_duda_de_ana(c: Ceiba, beto: str) -> None:
    """El piso, el detalle y el comensal ya no enseñan la duda de quien se fue."""
    assert (await _mesa_del_piso(c))["dudas"] == 0
    assert all(m["no_lo_conocen"] == 0 for m in (await c.detalle())["miembros"])
    servicio_sesion.cache_estados.vaciar()
    assert (await estado(c.cliente, beto)).json()["dudas"] == []


@pytest.mark.ac("AC-42.16")
async def test_la_duda_de_quien_el_personal_quito_no_cuenta_como_primer_voto(
    ceiba: Ceiba,
) -> None:
    """A1 de la ronda 1, caso (a): Ana dudó de «Comensal 3» y el personal la quitó. La duda de
    Ana ya no sale y no cuenta: Beto, solo, sólo avisa; «Comensal 3» sigue en la mesa."""
    ana, beto, tercero = await ceiba.comensales(3)
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    quitada = await ceiba.en_miembro("quitar", ana)
    assert quitada.status_code == 200, quitada.text
    await _sin_la_duda_de_ana(ceiba, beto)
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "avisado"
    assert (await _miembro(ceiba, tercero)).estado == "activo"


@pytest.mark.ac("AC-42.16")
async def test_la_duda_de_quien_salio_de_la_mesa_no_cuenta_como_primer_voto(
    ceiba: Ceiba,
) -> None:
    """A1, caso (b): lo mismo si Ana sale por su cuenta (`POST /p/mesa/salir`)."""
    ana, beto, tercero = await ceiba.comensales(3)
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    salida = await ceiba.cliente.post(f"{P}/mesa/salir", headers=con_token(ana))
    assert salida.status_code == 204, salida.text
    await _sin_la_duda_de_ana(ceiba, beto)
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "avisado"
    assert (await _miembro(ceiba, tercero)).estado == "activo"


@pytest.mark.ac("AC-42.16")
async def test_la_duda_de_quien_perdio_su_lugar_no_cuenta_como_primer_voto(
    ceiba: Ceiba,
) -> None:
    """A1, flotante: Ana dudó de «Comensal 3» y después perdió su lugar. Beto sólo avisa (si la
    de Ana contara, «Comensal 3», con su ronda en la cocina, quedaría con el personal)."""
    ana, beto, tercero = await ceiba.comensales(3)
    await ceiba.ronda([ana, beto, tercero], cocina="servida")
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    flotante = await ceiba.en_miembro("flotante", ana)
    assert flotante.status_code == 200, flotante.text
    await _sin_la_duda_de_ana(ceiba, beto)
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "avisado"


@pytest.mark.ac("AC-42.16")
async def test_no_lo_conozco_sobre_si_mismo_sobre_quien_ya_no_esta_o_de_otra_mesa(
    ceiba: Ceiba, fabrica_mesa: Fabrica
) -> None:
    """Sobre sí mismo, 409 `SOBRE_TI_MISMO`; sobre alguien que el personal quitó, de otra mesa o
    que no existe, el mismo 404; quien ya no está en la mesa no puede decirlo (403)."""
    ana, beto, carla = await ceiba.comensales(3)
    assert codigo(await _no_lo_conozco(ceiba, ana, ana)) == (409, "SOBRE_TI_MISMO")
    quitada = await ceiba.en_miembro("quitar", carla)
    assert quitada.status_code == 200, quitada.text
    sobre_quitada = await _no_lo_conozco(ceiba, ana, carla)
    otra = await fabrica_mesa(ceiba.restaurante, numero=8)
    de_otra = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": otra.codigo_publico}
    )
    assert de_otra.status_code == 200, de_otra.text
    sobre_otra = await _no_lo_conozco(ceiba, ana, token_de(de_otra))
    inexistente = await ceiba.cliente.post(
        f"{P}/miembros/{UUID(int=7)}/no-lo-conozco", headers=con_token(ana)
    )
    for respuesta in (sobre_quitada, sobre_otra, inexistente):
        assert codigo(respuesta) == (404, "MIEMBRO_NO_ENCONTRADO"), respuesta.text
    assert codigo(await _no_lo_conozco(ceiba, carla, beto)) == (403, "FUERA_DE_LA_MESA")
    sin_cookie = await ceiba.cliente.post(f"{P}/miembros/{ceiba.miembro(beto)}/no-lo-conozco")
    assert sin_cookie.status_code == 401
    assert await ceiba.sesion.scalar(select(DudaMesa.id)) is None


# ---------------------------------------------------------------------------
# AC-42.17 · el segundo que confirma lo saca
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.17")
async def test_el_segundo_que_confirma_lo_saca_como_quitar(ceiba: Ceiba) -> None:
    """Beto confirma la duda de Ana: «Comensal 3» queda fuera de la mesa (su lectura da 403 y su
    línea recibe el `fin` `retirado` de siempre), la marca es de los comensales y la duda deja
    de salir."""
    ana, beto, tercero = await ceiba.comensales(3)
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "retirado"
    fila = await _miembro(ceiba, tercero)
    assert fila.estado == "retirado" and fila.retirado_en is not None
    servicio_sesion.cache_estados.vaciar()
    assert codigo(await estado(ceiba.cliente, tercero)) == (403, "FUERA_DE_LA_MESA")
    assert (await estado(ceiba.cliente, ana)).json()["dudas"] == []
    assert (await _mesa_del_piso(ceiba))["dudas"] == 0
    marcas = (
        await ceiba.sesion.execute(
            select(MarcaCiclo.autor, MarcaCiclo.miembro_id).where(
                MarcaCiclo.sesion_id == UUID(ceiba.sesion_id(ana)),
                MarcaCiclo.paso == "comensal_retirado",
            )
        )
    ).all()
    assert [tuple(m) for m in marcas] == [("comensal", UUID(ceiba.miembro(tercero)))]


@pytest.mark.ac("AC-42.17")
async def test_si_responde_por_algo_de_una_comanda_lo_decide_el_personal(ceiba: Ceiba) -> None:
    """«Comensal 3» ya pidió una cerveza que está en una comanda: Beto confirma y no sale
    (`con_el_personal`); Marisol ve que dos no lo conocen y lo decide (aquí, «perdió su
    lugar»), y la duda deja de salir."""
    ana, beto, tercero = await ceiba.comensales(3)
    await ceiba.ronda([ana, beto, tercero])
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "con_el_personal"
    assert (await _miembro(ceiba, tercero)).estado == "activo"
    detalle = await ceiba.detalle()
    assert {m["id"]: m["no_lo_conocen"] for m in detalle["miembros"]}[ceiba.miembro(tercero)] == 2
    await ceiba.cocina("servida")
    flotante = await ceiba.en_miembro("flotante", tercero)
    assert flotante.status_code == 200, flotante.text
    assert (await _mesa_del_piso(ceiba))["dudas"] == 0


@pytest.mark.ac("AC-42.17")
async def test_con_la_cuenta_cerrada_tampoco_sale_entre_dos(ceiba: Ceiba) -> None:
    ana, beto, tercero = await ceiba.comensales(3)
    cerrada = await ceiba.en_miembro("cuenta/cerrar", tercero)
    assert cerrada.status_code == 200, cerrada.text
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "con_el_personal"
    assert (await _miembro(ceiba, tercero)).estado == "cuenta_cerrada"


@pytest.mark.ac("AC-42.17", "AC-12.1")
async def test_sacar_al_que_no_pedia_completa_la_ronda_de_los_demas(ceiba: Ceiba) -> None:
    """Ana y Beto confirmaron la ronda 1 y esperan a «Comensal 3», que nunca pide: sacarlo entre
    dos saca la comanda de los demás en la misma transacción, como «quitar»."""
    ana, beto, tercero = await ceiba.comensales(3)
    for token in (ana, beto):
        await ceiba.agrega(token)
        assert (await ceiba.confirma(token)).status_code == 200
    sesion_id = UUID(ceiba.sesion_id(ana))
    assert (
        await ceiba.sesion.scalar(
            text("SELECT count(*) FROM comanda WHERE sesion_id = :s"), {"s": sesion_id}
        )
        == 0
    )
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "retirado"
    assert (
        await ceiba.sesion.scalar(
            text("SELECT count(*) FROM comanda WHERE sesion_id = :s"), {"s": sesion_id}
        )
        == 1
    )


@pytest.mark.ac("AC-42.16", "AC-42.17", "AC-30.7")
async def test_todo_bien_resuelve_las_dudas_y_cada_quien_avisa_una_vez(ceiba: Ceiba) -> None:
    """Marisol fue a la mesa y tocó «Todo bien»: la duda de Ana deja de salir (lectura de la
    maestra). Ana no puede volver a levantarla (`ya_avisado`: un aviso por persona); si después
    Beto duda, es un aviso nuevo, y Ana sí puede confirmarlo."""
    ana, beto, tercero = await ceiba.comensales(3)
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "avisado"
    _, etag = await _piso(ceiba)
    bien = await ceiba.en_mesa("todo-bien", ana)
    assert bien.status_code == 200, bien.text
    assert bien.json()["mesa"]["dudas"] == 0
    assert (await _piso(ceiba))[1] != etag
    servicio_sesion.cache_estados.vaciar()
    assert (await estado(ceiba.cliente, beto)).json()["dudas"] == []
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "ya_avisado"
    assert (await _mesa_del_piso(ceiba))["dudas"] == 0
    assert _resultado(await _no_lo_conozco(ceiba, beto, tercero)) == "avisado"
    assert _resultado(await _no_lo_conozco(ceiba, ana, tercero)) == "retirado"


# ---------------------------------------------------------------------------
# AC-42.27 · sólo se duda de quien entró después (A16)
# ---------------------------------------------------------------------------


def _token(respuesta: Response) -> str:
    assert respuesta.status_code == 200, respuesta.text
    return token_de(respuesta)


async def _escena_a16(c: Ceiba, sesion_id: str | None = None) -> tuple[str, str, str]:
    """La escena de la tarjeta A16, por las rutas reales: Ana entra con la llave que le da
    Marisol (`sesion_id`, la que ve Marisol: nula con la mesa libre); Beto se cuela después con
    las mismas cifras y mete su segundo teléfono con «Agregar a alguien» (su propia llave)."""
    dada = await _dar_entrada(c, sesion_id)
    assert dada.status_code == 201, dada.text
    llave = dada.json()
    ana = _token(await _unirse(c, cifras=llave["cifras"]))
    beto = _token(await _unirse(c, cifras=llave["cifras"]))
    agregar_a_alguien = await c.cliente.post(f"{P}/mesa/agregar", headers=con_token(beto))
    assert agregar_a_alguien.status_code == 201, agregar_a_alguien.text
    beto_2 = _token(await _unirse(c, llave=_secreto(agregar_a_alguien.json())))
    return ana, beto, beto_2


async def _dudas_guardadas(c: Ceiba) -> list[tuple[str, str]]:
    filas = (
        await c.sesion.execute(
            select(DudaMesa.por_miembro_id, DudaMesa.sobre_miembro_id).execution_options(
                populate_existing=True
            )
        )
    ).all()
    return sorted((str(por), str(sobre)) for por, sobre in filas)


def _entro_antes(respuesta: Response) -> None:
    assert codigo(respuesta) == (409, "ENTRO_ANTES_QUE_TU"), respuesta.text
    assert respuesta.headers["cache-control"] == "no-store"  # toda envoltura de error


@pytest.mark.ac("AC-42.27")
async def test_ninguno_de_los_telefonos_de_beto_duda_de_ana_y_ana_si_de_beto(
    ceiba: Ceiba,
) -> None:
    """La tarjeta A16: desde cualquiera de sus dos teléfonos, Beto no puede decir «No lo conozco»
    de Ana, que llegó antes: 409 `ENTRO_ANTES_QUE_TU` y nada se guarda; Marisol no recibe aviso
    (ni el piso ni su versión cambian), la mesa de Ana sigue igual y Ana sigue en la mesa. Ana sí
    puede decirlo de Beto."""
    ana, beto, beto_2 = await _escena_a16(ceiba)
    _, etag_piso = await _piso(ceiba)
    etag_ana = await ceiba.etag_comensal(ana)
    for telefono in (beto, beto_2):
        _entro_antes(await _no_lo_conozco(ceiba, telefono, ana))
    assert await _dudas_guardadas(ceiba) == []
    assert (await _piso(ceiba))[1] == etag_piso
    assert (await _mesa_del_piso(ceiba))["dudas"] == 0
    assert await ceiba.etag_comensal(ana) == etag_ana
    assert (await _miembro(ceiba, ana)).estado == "activo"
    assert _resultado(await _no_lo_conozco(ceiba, ana, beto)) == "avisado"
    assert await _dudas_guardadas(ceiba) == [(ceiba.miembro(ana), ceiba.miembro(beto))]
    assert (await _mesa_del_piso(ceiba))["dudas"] == 1


@pytest.mark.ac("AC-42.27")
async def test_los_telefonos_de_beto_tampoco_confirman_la_duda_sobre_ana(ceiba: Ceiba) -> None:
    """El segundo voto tampoco: Zoe, que llegó antes que Ana, duda de ella; ninguno de los
    teléfonos de Beto puede confirmarlo (409, nada se guarda) y Ana sigue en la mesa con una sola
    duda en el detalle de Marisol."""
    zoe = await ceiba.comensal()
    ana, beto, beto_2 = await _escena_a16(ceiba, ceiba.sesion_id(zoe))
    assert _resultado(await _no_lo_conozco(ceiba, zoe, ana)) == "avisado"
    _, etag_piso = await _piso(ceiba)
    for telefono in (beto, beto_2):
        _entro_antes(await _no_lo_conozco(ceiba, telefono, ana))
    assert (await _miembro(ceiba, ana)).estado == "activo"
    assert await _dudas_guardadas(ceiba) == [(ceiba.miembro(zoe), ceiba.miembro(ana))]
    assert (await _piso(ceiba))[1] == etag_piso
    detalle = await ceiba.detalle()
    assert {m["id"]: m["no_lo_conocen"] for m in detalle["miembros"]}[ceiba.miembro(ana)] == 1


@pytest.mark.ac("AC-42.27")
async def test_quienes_entraron_a_la_vez_no_dudan_uno_del_otro(ceiba: Ceiba) -> None:
    """Lectura de la maestra: «a la vez» (el mismo `unido_en`) tampoco vale; para eso queda el
    mesero. Ni Ana de Beto ni Beto de Ana, y nada se guarda."""
    ana, beto = await ceiba.comensales(2)
    llegada = (await _miembro(ceiba, ana)).unido_en
    await ceiba.sesion.execute(
        text("UPDATE miembro_sesion SET unido_en = :t WHERE id = :m"),
        {"t": llegada, "m": UUID(ceiba.miembro(beto))},
    )
    await ceiba.sesion.commit()
    servicio_sesion.cache_estados.vaciar()
    _entro_antes(await _no_lo_conozco(ceiba, ana, beto))
    _entro_antes(await _no_lo_conozco(ceiba, beto, ana))
    assert await _dudas_guardadas(ceiba) == []


@pytest.mark.ac("AC-42.27")
async def test_la_duda_de_quien_entro_despues_no_cuenta_como_primer_voto(ceiba: Ceiba) -> None:
    """Una duda guardada antes de T-4.27 por quien entró después de la persona (la de Beto sobre
    Ana) ya no es una duda de la mesa (B1 de la ronda 1, una sola definición:
    `sesion.dudas_pendientes`): no avisa al personal (piso y detalle), no le pregunta a nadie ni
    le dice «Avisaste…» a Beto, y no completa el par: Zoe, que sí llegó antes, sólo avisa, y Ana
    sigue en la mesa."""
    zoe, ana, beto = await ceiba.comensales(3)
    ceiba.sesion.add(
        DudaMesa(
            sesion_id=UUID(ceiba.sesion_id(ana)),
            sobre_miembro_id=UUID(ceiba.miembro(ana)),
            por_miembro_id=UUID(ceiba.miembro(beto)),
        )
    )
    await ceiba.sesion.commit()
    servicio_sesion.cache_estados.vaciar()
    assert (await _mesa_del_piso(ceiba))["dudas"] == 0
    assert all(m["no_lo_conocen"] == 0 for m in (await ceiba.detalle())["miembros"])
    for quien in (zoe, beto):
        assert (await estado(ceiba.cliente, quien)).json()["dudas"] == []
    assert _resultado(await _no_lo_conozco(ceiba, zoe, ana)) == "avisado"
    assert (await _miembro(ceiba, ana)).estado == "activo"
    assert (await _mesa_del_piso(ceiba))["dudas"] == 1


@pytest.mark.ac("AC-42.27")
async def test_quien_entra_con_el_reloj_atrasado_queda_despues_de_quien_ya_estaba(
    ceiba: Ceiba,
) -> None:
    """A1 de la ronda 1: `unido_en` se fija con la sesión bloqueada y nunca queda antes del más
    alto de la mesa (otro worker con el reloj atrasado): si el reloj no pasa del de Ana, Beto
    queda 1 µs después. Así Ana puede dudar de Beto y Beto no de Ana."""
    ana = await ceiba.comensal()
    adelantada = servicio_sesion.hora_actual() + timedelta(hours=1)
    await ceiba.sesion.execute(
        text("UPDATE miembro_sesion SET unido_en = :t WHERE id = :m"),
        {"t": adelantada, "m": UUID(ceiba.miembro(ana))},
    )
    await ceiba.sesion.commit()
    beto = await ceiba.comensal()
    assert (await _miembro(ceiba, beto)).unido_en == adelantada + timedelta(microseconds=1)
    _entro_antes(await _no_lo_conozco(ceiba, beto, ana))
    assert _resultado(await _no_lo_conozco(ceiba, ana, beto)) == "avisado"


# ---------------------------------------------------------------------------
# AC-42.19 · cuántos teléfonos hay en la mesa
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.19")
async def test_la_tarjeta_de_la_comanda_dice_cuantos_telefonos_hay_en_la_mesa(
    ceiba: Ceiba,
) -> None:
    """La mesa 7 es de 4 lugares y tiene 5 teléfonos: la comanda dice 5; si el personal quita a
    uno, al leer dice 4 (cuenta al leer, sin retirados ni flotantes)."""
    tokens = await ceiba.comensales(5)
    # El quinto no va a pedir: la ronda sale con cuatro y él no responde por nada (se le quita).
    assert (await no_voy_a_pedir(ceiba.cliente, tokens[4])).status_code == 200
    await ceiba.ronda(tokens[:4])
    respuesta = await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)
    [comanda] = respuesta.json()["comandas"]
    assert comanda["telefonos_en_la_mesa"] == 5
    quitado = await ceiba.en_miembro("quitar", tokens[4])
    assert quitado.status_code == 200, quitado.text
    [comanda] = (await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)).json()[
        "comandas"
    ]
    assert comanda["telefonos_en_la_mesa"] == 4
    detalle = await ceiba.detalle()
    assert detalle["comandas"][0]["telefonos_en_la_mesa"] == 4


# ---------------------------------------------------------------------------
# AC-42.21 · «Confirma en la mesa»
# ---------------------------------------------------------------------------


async def _ronda_de(c: Ceiba, token: str, cantidad: int) -> dict[str, Any]:
    agregado = await agregar(c.cliente, token, c.platillo_id, cantidad)
    assert agregado.status_code == 201, agregado.text
    assert (await confirmar(c.cliente, token)).status_code == 200
    comandas = (await c.cliente.get(f"{OP}/comandas", headers=c.marisol)).json()["comandas"]
    ultima: dict[str, Any] = max(comandas, key=lambda x: x["secuencia"])
    return ultima


@pytest.mark.ac("AC-42.21")
async def test_confirma_en_la_mesa_despues_de_la_primera_ronda_de_una_persona_con_mas_de_12(
    ceiba: Ceiba,
) -> None:
    """Después de la primera ronda, una comanda de una sola persona con 14 hamburguesas sale con
    «Confirma en la mesa»; 12 o una cerveza más no lo dicen, ni la primera ronda. Es una
    etiqueta: atenderla funciona igual."""
    beto = await ceiba.comensal()
    primera = await _ronda_de(ceiba, beto, 14)
    assert (primera["secuencia"], primera["confirma_en_la_mesa"]) == (1, False)
    catorce = await _ronda_de(ceiba, beto, 14)
    assert (catorce["secuencia"], catorce["confirma_en_la_mesa"]) == (2, True)
    atendida = await ceiba.accion(f"/comandas/{catorce['id']}/atender")
    assert atendida.status_code == 200, atendida.text
    assert atendida.json()["confirma_en_la_mesa"] is True
    doce = await _ronda_de(ceiba, beto, 12)
    assert doce["confirma_en_la_mesa"] is False
    una = await _ronda_de(ceiba, beto, 1)
    assert una["confirma_en_la_mesa"] is False


@pytest.mark.ac("AC-42.21")
async def test_confirma_en_la_mesa_no_sale_con_dos_personas(ceiba: Ceiba) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])
    for token, cantidad in ((ana, 7), (beto, 7)):
        agregado = await agregar(ceiba.cliente, token, ceiba.platillo_id, cantidad)
        assert agregado.status_code == 201, agregado.text
    for token in (ana, beto):
        assert (await confirmar(ceiba.cliente, token)).status_code == 200
    comandas = (await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)).json()["comandas"]
    segunda = max(comandas, key=lambda x: x["secuencia"])
    assert (segunda["secuencia"], segunda["confirma_en_la_mesa"]) == (2, False)


# ---------------------------------------------------------------------------
# AC-42.22 · el tope de piezas por orden (los cuatro caminos)
# ---------------------------------------------------------------------------


async def _piezas(c: Ceiba, token: str) -> int:
    return sum(i.cantidad for i in await c.items_de(token) if i.estado == "vigente")


@pytest.mark.ac("AC-42.22")
async def test_agregar_la_pieza_41_da_tope_de_piezas_y_la_orden_sigue_con_40(ceiba: Ceiba) -> None:
    beto = await ceiba.comensal()
    for cantidad in (30, 10):
        assert (await agregar(ceiba.cliente, beto, ceiba.platillo_id, cantidad)).status_code == 201
    respuesta = await agregar(ceiba.cliente, beto, ceiba.platillo_id, 1)
    assert codigo(respuesta) == (409, "TOPE_DE_PIEZAS")
    assert respuesta.json()["error"]["mensaje"] == "Para un pedido así, habla con tu mesero."
    assert await _piezas(ceiba, beto) == orden.TOPE_PIEZAS == 40
    de_golpe = await agregar(ceiba.cliente, await ceiba.comensal(), ceiba.platillo_id, 41)
    assert codigo(de_golpe) == (409, "TOPE_DE_PIEZAS")


@pytest.mark.ac("AC-42.22")
async def test_subir_la_cantidad_tambien_cuenta_y_bajarla_siempre_se_puede(ceiba: Ceiba) -> None:
    beto = await ceiba.comensal()
    assert (await agregar(ceiba.cliente, beto, ceiba.platillo_id, 30)).status_code == 201
    respuesta = await agregar(ceiba.cliente, beto, ceiba.platillo_id, 10)
    [item_id] = [i["id"] for i in respuesta.json()["items"] if i["cantidad"] == 10]
    subir = await ceiba.cliente.patch(
        f"{P}/orden/items/{item_id}", json={"cantidad": 11}, headers=con_token(beto)
    )
    assert codigo(subir) == (409, "TOPE_DE_PIEZAS")
    assert await _piezas(ceiba, beto) == 40
    bajar = await ceiba.cliente.patch(
        f"{P}/orden/items/{item_id}", json={"cantidad": 9}, headers=con_token(beto)
    )
    assert bajar.status_code == 200, bajar.text
    assert await _piezas(ceiba, beto) == 39


@pytest.mark.ac("AC-42.22")
async def test_confirmar_una_orden_que_ya_pasa_del_tope_da_tope_de_piezas(
    ceiba: Ceiba, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Una orden armada antes del tope (aquí, con el tope bajado después) no sale a la cocina:
    confirmar da `TOPE_DE_PIEZAS` y la orden sigue armándose."""
    beto = await ceiba.comensal()
    assert (await agregar(ceiba.cliente, beto, ceiba.platillo_id, 5)).status_code == 201
    monkeypatch.setattr(orden, "TOPE_PIEZAS", 4)
    respuesta = await confirmar(ceiba.cliente, beto)
    assert codigo(respuesta) == (409, "TOPE_DE_PIEZAS")
    sesion_id = UUID(ceiba.sesion_id(beto))
    estados = (
        await ceiba.sesion.scalars(
            text("SELECT estado FROM orden_personal WHERE sesion_id = :s"), {"s": sesion_id}
        )
    ).all()
    assert estados == ["armando"]


@pytest.mark.ac("AC-42.22", "AC-42.6")
async def test_lo_armado_que_cruza_el_tope_no_sube_y_sale_en_no_subieron(
    ceiba: Ceiba, fabrica_platillo: Fabrica
) -> None:
    """Al unirse con 30 + 15 + 5 armados, sube 30, el de 15 cruzaría el tope y va a
    `no_subieron`, y el de 5 sí cabe: la orden queda con 35 y la persona entra igual."""
    llave = (await _dar_entrada(ceiba)).json()
    quince = await _otro_platillo(ceiba, fabrica_platillo, "Tacos")
    cinco = await _otro_platillo(ceiba, fabrica_platillo, "Flan")
    unida = await _unirse(
        ceiba,
        cifras=llave["cifras"],
        orden=[
            {"platillo_id": str(ceiba.platillo_id), "cantidad": 30},
            {"platillo_id": str(quince), "cantidad": 15},
            {"platillo_id": str(cinco), "cantidad": 5},
        ],
    )
    assert unida.status_code == 200, unida.text
    assert unida.json()["no_subieron"] == [str(quince)]
    assert await _piezas(ceiba, token_de(unida)) == 35


# ---------------------------------------------------------------------------
# El servicio de la llave con la sesión vista (sin ruta)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.4")
async def test_el_servicio_compara_la_sesion_vista_bajo_su_candado(ceiba: Ceiba) -> None:
    """`llaves.dar_del_personal(sesion_vista=...)`: con la mesa libre vale `None`; con una sesión
    que ya no es la viva, `SESION_NO_VIGENTE` y ninguna llave."""
    mesa = await _mesa(ceiba)
    libre = await llave_del_personal(ceiba.sesion, mesa, sesion_vista=None)
    assert libre.cupo == 4
    ana = await ceiba.comensal()
    viva = UUID(ceiba.sesion_id(ana))
    liberada = await ceiba.en_mesa("liberar", ana)
    assert liberada.status_code == 200, liberada.text
    antes = len(await _llaves_del_personal(ceiba))
    with pytest.raises(Exception) as error:
        await llave_del_personal(ceiba.sesion, await _mesa(ceiba), sesion_vista=viva)
    assert getattr(error.value, "codigo", None) == "SESION_NO_VIGENTE"
    assert len(await _llaves_del_personal(ceiba)) == antes
    grupal = await ceiba.sesion.get(SesionGrupal, viva)
    assert grupal is not None and grupal.estado == "cerrada"
