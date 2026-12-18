"""T-4.19 · quién atendió y quién sirvió cada comanda (AC-13.3, AC-13.6; tarjeta B4).

`comanda` guarda el autor de cada acción, persona del personal o dueño desde sus pedidos en vivo
(`0011_autores_de_la_comanda`), y `ComandaOp` lo devuelve por nombre en `atendida_por` y
`servida_por`. Repetir una acción ya hecha no cambia el autor. La base rechaza dos autores en
una misma acción y un autor de otro restaurante (INV-10).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Comanda, Mesa, OperadorRestaurante, Platillo, Restaurante, Usuario
from app.services import comanda as servicio
from tests import auth_pruebas
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import Fabrica
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"
A = "/api/v1/admin"


async def _comanda(sesion: AsyncSession, sesion_id: UUID) -> Comanda:
    fila = await sesion.scalar(
        select(Comanda)
        .where(Comanda.sesion_id == sesion_id)
        .order_by(Comanda.secuencia.desc())
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


async def _dueno(
    sesion: AsyncSession, fabrica_operador: Fabrica, restaurante: Restaurante, nombre: str
) -> tuple[UUID, dict[str, str]]:
    operador: OperadorRestaurante = await fabrica_operador(restaurante)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    usuario.nombre_display = nombre
    await sesion.commit()
    return usuario.id, auth_pruebas.cabecera_de(usuario.firebase_uid)


async def _panel(
    cliente: AsyncClient, cabecera: dict[str, str], restaurante: Restaurante, ruta: str
) -> Response:
    return await cliente.post(f"{A}/restaurantes/{restaurante.id}/pedidos{ruta}", headers=cabecera)


def _autores(fila: Comanda) -> tuple[Any, ...]:
    return (
        fila.atendida_por_personal_id,
        fila.atendida_por_usuario_id,
        fila.servida_por_personal_id,
        fila.servida_por_usuario_id,
    )


@pytest.mark.ac("AC-13.6")
@pytest.mark.ac("AC-13.3")
async def test_una_persona_atiende_y_otra_sirve_se_guardan_las_dos(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    ernesto = await fabrica_personal(restaurante, nombre="Ernesto")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)

    atendida = await cliente.post(
        f"{OP}/comandas/{comanda.id}/atender", headers=await cabecera_de(sesion, marisol)
    )
    assert atendida.status_code == 200, atendida.text
    assert (atendida.json()["atendida_por"], atendida.json()["servida_por"]) == ("Marisol", None)
    servida = await cliente.post(
        f"{OP}/comandas/{comanda.id}/servir", headers=await cabecera_de(sesion, ernesto)
    )
    assert servida.status_code == 200, servida.text
    cuerpo = servida.json()
    assert (cuerpo["atendida_por"], cuerpo["servida_por"]) == ("Marisol", "Ernesto")
    assert cuerpo["atendida_en"] is not None and cuerpo["servida_en"] is not None

    fila = await _comanda(sesion, ronda.sesion_id)
    assert _autores(fila) == (marisol.id, None, ernesto.id, None)
    # La lista del personal lo dice igual.
    lista = await cliente.get(
        f"{OP}/comandas?estado=servida", headers=await cabecera_de(sesion, marisol)
    )
    (en_lista,) = lista.json()["comandas"]
    assert (en_lista["atendida_por"], en_lista["servida_por"]) == ("Marisol", "Ernesto")


@pytest.mark.ac("AC-13.6")
async def test_el_dueno_atiende_y_sirve_desde_sus_pedidos_y_queda_su_usuario(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_operador: Fabrica,
) -> None:
    usuario_id, cabecera = await _dueno(sesion, fabrica_operador, restaurante, "Doña Lupe")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)

    atendida = await _panel(cliente, cabecera, restaurante, f"/comandas/{comanda.id}/atender")
    assert atendida.status_code == 200, atendida.text
    assert atendida.json()["atendida_por"] == "Doña Lupe"  # antes salía vacío
    servida = await _panel(cliente, cabecera, restaurante, f"/comandas/{comanda.id}/servir")
    assert servida.status_code == 200, servida.text
    assert (servida.json()["atendida_por"], servida.json()["servida_por"]) == (
        "Doña Lupe",
        "Doña Lupe",
    )
    fila = await _comanda(sesion, ronda.sesion_id)
    assert _autores(fila) == (None, usuario_id, None, usuario_id)


@pytest.mark.ac("AC-13.6")
async def test_servir_una_abierta_deja_el_mismo_autor_en_las_dos(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_operador: Fabrica,
) -> None:
    # Una persona del personal.
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    servida = await cliente.post(
        f"{OP}/comandas/{comanda.id}/servir", headers=await cabecera_de(sesion, marisol)
    )
    assert servida.status_code == 200, servida.text
    cuerpo = servida.json()
    assert (cuerpo["atendida_por"], cuerpo["servida_por"]) == ("Marisol", "Marisol")
    assert cuerpo["atendida_en"] == cuerpo["servida_en"]
    assert _autores(await _comanda(sesion, ronda.sesion_id)) == (marisol.id, None, marisol.id, None)

    # El dueño, desde sus pedidos en vivo.
    usuario_id, cabecera = await _dueno(sesion, fabrica_operador, restaurante, "Doña Lupe")
    otra_mesa = await fabrica_mesa(restaurante, numero=9)
    otra = await mesa_con_ronda(sesion, otra_mesa, platillo.id, servir=False)
    suya = await _comanda(sesion, otra.sesion_id)
    respuesta = await _panel(cliente, cabecera, restaurante, f"/comandas/{suya.id}/servir")
    assert respuesta.status_code == 200, respuesta.text
    assert (respuesta.json()["atendida_por"], respuesta.json()["servida_por"]) == (
        "Doña Lupe",
        "Doña Lupe",
    )
    assert _autores(await _comanda(sesion, otra.sesion_id)) == (
        None,
        usuario_id,
        None,
        usuario_id,
    )


@pytest.mark.ac("AC-13.6")
async def test_repetir_atender_o_servir_no_cambia_el_autor(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    ernesto = await fabrica_personal(restaurante, nombre="Ernesto")
    usuario_id, cabecera = await _dueno(sesion, fabrica_operador, restaurante, "Doña Lupe")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    ruta = f"{OP}/comandas/{comanda.id}"

    await cliente.post(f"{ruta}/atender", headers=await cabecera_de(sesion, marisol))
    # Otra persona y el dueño repiten «atender»: nada cambia.
    otra = await cliente.post(f"{ruta}/atender", headers=await cabecera_de(sesion, ernesto))
    assert otra.status_code == 200 and otra.json()["atendida_por"] == "Marisol"
    del_dueno = await _panel(cliente, cabecera, restaurante, f"/comandas/{comanda.id}/atender")
    assert del_dueno.status_code == 200 and del_dueno.json()["atendida_por"] == "Marisol"
    assert _autores(await _comanda(sesion, ronda.sesion_id)) == (marisol.id, None, None, None)

    servida = await cliente.post(f"{ruta}/servir", headers=await cabecera_de(sesion, ernesto))
    assert servida.status_code == 200
    # Repetir «servir» (otra persona o el dueño) y «atender» sobre una servida: nada cambia.
    for hecha in (
        await cliente.post(f"{ruta}/servir", headers=await cabecera_de(sesion, marisol)),
        await _panel(cliente, cabecera, restaurante, f"/comandas/{comanda.id}/servir"),
        await cliente.post(f"{ruta}/atender", headers=await cabecera_de(sesion, marisol)),
    ):
        assert hecha.status_code == 200, hecha.text
        assert hecha.json() == servida.json()
    assert _autores(await _comanda(sesion, ronda.sesion_id)) == (
        marisol.id,
        None,
        ernesto.id,
        None,
    )
    assert usuario_id not in _autores(await _comanda(sesion, ronda.sesion_id))


@pytest.mark.ac("AC-13.6")
async def test_un_dueno_sin_nombre_visible_sale_sin_nombre(
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_operador: Fabrica,
) -> None:
    """Como en el historial del detalle de la mesa: el nombre es el `nombre_display`, que puede
    faltar; el autor queda guardado igual."""
    operador: OperadorRestaurante = await fabrica_operador(restaurante)
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = await _comanda(sesion, ronda.sesion_id)
    hecha = await servicio.atender(
        sesion, restaurante.id, comanda.id, None, usuario_id=operador.usuario_id
    )
    assert hecha.atendida_por is None and hecha.servida_por is None
    fila = await _comanda(sesion, ronda.sesion_id)
    assert fila.atendida_por_usuario_id == operador.usuario_id


# ---------------------------------------------------------------------------
# La base: un autor por acción y del restaurante de la comanda (0011)
# ---------------------------------------------------------------------------


async def _uno(sesion: AsyncSession, sql: str, **p: object) -> Any:
    return (await sesion.execute(text(sql), p)).scalar_one()


async def _rechaza(sesion: AsyncSession, restriccion: str, sql: str, **p: object) -> None:
    with pytest.raises((IntegrityError, DBAPIError)) as error:
        async with sesion.begin_nested():
            await sesion.execute(text(sql), p)
    assert restriccion in str(error.value)


async def _operador(sesion: AsyncSession, restaurante_id: UUID) -> UUID:
    usuario = await _uno(
        sesion,
        "INSERT INTO usuario (firebase_uid, provider) VALUES (:f, 'google') RETURNING id",
        f=f"t419-{uuid4().hex}",
    )
    await sesion.execute(
        text(
            "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
            "VALUES (:u, :r, 'propietario')"
        ),
        {"u": usuario, "r": restaurante_id},
    )
    return UUID(str(usuario))


@pytest.mark.ac("AC-13.6")
async def test_la_base_rechaza_dos_autores_y_un_autor_de_otro_restaurante(
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    fabrica_restaurante: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda = (await _comanda(sesion, ronda.sesion_id)).id
    dueno = await _operador(sesion, restaurante.id)
    ajeno = await fabrica_restaurante(nombre="Otro")
    dueno_ajeno = await _operador(sesion, ajeno.id)
    persona_ajena = await fabrica_personal(ajeno, nombre="Ajena")

    for accion in ("atendida", "servida"):
        await _rechaza(
            sesion,
            f"ck_comanda_{accion}_un_autor",
            f"UPDATE comanda SET {accion}_por_personal_id = :p, {accion}_por_usuario_id = :u "
            "WHERE id = :c",
            p=persona.id,
            u=dueno,
            c=comanda,
        )
        await _rechaza(
            sesion,
            "no es operador de este restaurante",
            f"UPDATE comanda SET {accion}_por_usuario_id = :u WHERE id = :c",
            u=dueno_ajeno,
            c=comanda,
        )
        await _rechaza(
            sesion,
            f"fk_comanda_{accion}_por_personal_id",
            f"UPDATE comanda SET {accion}_por_personal_id = :p WHERE id = :c",
            p=persona_ajena.id,
            c=comanda,
        )
        # Lo legítimo pasa: el dueño del restaurante, o la persona del restaurante.
        async with sesion.begin_nested():
            await sesion.execute(
                text(f"UPDATE comanda SET {accion}_por_usuario_id = :u WHERE id = :c"),
                {"u": dueno, "c": comanda},
            )
        async with sesion.begin_nested():
            await sesion.execute(
                text(
                    f"UPDATE comanda SET {accion}_por_usuario_id = NULL, "
                    f"{accion}_por_personal_id = :p WHERE id = :c"
                ),
                {"p": persona.id, "c": comanda},
            )
