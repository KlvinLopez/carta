"""T-4.31 · el comensal nunca recibe el nombre de la cuenta del dueño (AC-29.17, registro B3).

El dueño (o quien opera desde el panel) entra con la cuenta de Google o de correo: su
`nombre_display` es suyo y no eligió enseñarlo en la mesa. En todo lo que lee el comensal, un autor
de tipo `operador` sale como «El encargado»; la persona del personal, que sí se presenta en la mesa,
sigue saliendo con su nombre. El personal y el panel ven el nombre real.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import text

from app.db.models import OperadorRestaurante, RolOperador
from app.main import app
from tests.integration.test_admin_pedidos_acciones import Dueno, dueno
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import Ceiba, ceiba

__all__ = ["ceiba", "dueno"]

LUPE = "Guadalupe Hernández Ríos"
ENCARGADO = {"tipo": "operador", "nombre": "El encargado"}
REAL = {"tipo": "operador", "nombre": LUPE}


@pytest.fixture
async def lupe(dueno: Dueno) -> Dueno:
    await _se_llama(dueno, LUPE)
    return dueno


async def _se_llama(d: Dueno, nombre: str | None) -> None:
    await d.ceiba.sesion.execute(
        text("UPDATE usuario SET nombre_display = :n WHERE id = :u"),
        {"n": nombre, "u": d.usuario_id},
    )
    await d.ceiba.sesion.commit()


async def _con_dos_platillos(c: Ceiba) -> str:
    beto = await c.comensal()
    for _ in range(2):
        await c.agrega(beto)
    assert (await c.confirma(beto)).status_code == 200
    return beto


async def _cerro(d: Dueno) -> str:
    beto = await _con_dos_platillos(d.ceiba)
    respuesta = await d.en_miembro("cuenta/cerrar", beto)
    assert respuesta.status_code == 200, respuesta.text
    return beto


async def _valido(d: Dueno) -> str:
    beto = await _con_dos_platillos(d.ceiba)
    cerrada = await d.ceiba.cliente.post(f"{P}/cuenta/cerrar", headers=con_token(beto), json={})
    assert cerrada.status_code == 200, cerrada.text
    total = cerrada.json()["total_a_cobrar_centavos"]
    respuesta = await d.en_miembro("pago/validar", beto, total_visto_centavos=total)
    assert respuesta.status_code == 200, respuesta.text
    return beto


async def _cancelo(d: Dueno) -> str:
    beto = await _con_dos_platillos(d.ceiba)
    plato = (await d.ceiba.items_de(beto))[0]
    respuesta = await d.accion(
        f"/items/{plato.id}/cancelar", {"sesion_id": d.ceiba.sesion_id(beto)}
    )
    assert respuesta.status_code == 200, respuesta.text
    return beto


def _por(cuenta: dict[str, Any], que: str) -> dict[str, Any]:
    """El autor de la acción en esa cuenta."""
    if que == "cancelada":
        (cancelada,) = [p["cancelada"] for p in cuenta["partidas"] if p["cancelada"]]
        return dict(cancelada["por"])
    return dict(cuenta[que]["por"])


ACCIONES = {"cerrada": _cerro, "pago_validado": _valido, "cancelada": _cancelo}
accion = pytest.mark.parametrize("que", ACCIONES, ids=list(ACCIONES))


async def _todo_lo_que_lee(c: Ceiba, token: str) -> dict[str, Response]:
    """Todas las lecturas del comensal y las tres escrituras de su cuenta, que la devuelven. Las
    rutas `GET` salen del contrato: una nueva entra sola."""
    respuestas = {}
    for ruta, operaciones in app.openapi()["paths"].items():
        if not ruta.startswith(f"{P}/") or "get" not in operaciones or ruta.endswith("/eventos"):
            continue  # la línea SSE sólo lleva ETag (`test_las_lineas_de_avisos_…`)
        real = ruta.format(slug=c.restaurante.slug, platillo_id=c.platillo_id)
        respuestas[f"GET {ruta}"] = await c.cliente.get(real, headers=con_token(token))
    assert {f"GET {P}/sesion", f"GET {P}/cuenta"} <= set(respuestas)
    for metodo, ruta, cuerpo in (
        ("POST", "/cuenta/cerrar", {}),
        ("PUT", "/cuenta/propina", {"propina_centavos": 5000}),
        ("POST", "/cuenta/ya-pague", None),
    ):
        respuestas[f"{metodo} {P}{ruta}"] = await c.cliente.request(
            metodo, f"{P}{ruta}", headers=con_token(token), json=cuerpo
        )
    return respuestas


@pytest.mark.ac("AC-29.17")
@accion
async def test_ninguna_respuesta_del_comensal_lleva_el_nombre_del_dueno(
    lupe: Dueno, que: str
) -> None:
    beto = await ACCIONES[que](lupe)
    respuestas = await _todo_lo_que_lee(lupe.ceiba, beto)
    cuentas = 0
    for ruta, respuesta in respuestas.items():
        for parte in LUPE.split():
            assert parte not in respuesta.text, ruta
        if "/cuenta" in ruta and respuesta.status_code == 200:
            cuentas += 1
            assert _por(respuesta.json(), que) == ENCARGADO, ruta
    # Con el pago validado, cambiar la propina es 409 y las otras tres devuelven la cuenta.
    assert cuentas == (3 if que == "pago_validado" else 4)


@pytest.mark.ac("AC-29.17")
@accion
@pytest.mark.parametrize("nombre", [LUPE, None], ids=["con nombre", "sin nombre"])
async def test_un_gerente_tampoco_y_sin_nombre_visible_igual_es_el_encargado(
    lupe: Dueno, que: str, nombre: str | None
) -> None:
    """Quien actuó como dueño y hoy es gerente, y una cuenta sin nombre visible: lo mismo."""
    beto = await ACCIONES[que](lupe)
    await _se_llama(lupe, nombre)
    sesion = lupe.ceiba.sesion
    operador = await sesion.get(OperadorRestaurante, await _operador_id(lupe))
    assert operador is not None
    operador.rol = RolOperador.gerente
    await sesion.commit()
    cuenta = (await lupe.ceiba.cliente.get(f"{P}/cuenta", headers=con_token(beto))).json()
    assert _por(cuenta, que) == ENCARGADO


async def _operador_id(d: Dueno) -> UUID:
    fila = await d.ceiba.sesion.scalar(
        text("SELECT id FROM operador_restaurante WHERE usuario_id = :u"), {"u": d.usuario_id}
    )
    assert isinstance(fila, UUID)
    return fila


@pytest.mark.ac("AC-29.17")
@accion
async def test_el_personal_y_el_panel_siguen_viendo_el_nombre_real(lupe: Dueno, que: str) -> None:
    beto = await ACCIONES[que](lupe)
    c = lupe.ceiba
    panel = await c.cliente.get(
        f"/api/v1/admin/restaurantes/{lupe.rid}/mesas-vivo/{c.mesa_id}", headers=lupe.cabecera
    )
    assert panel.status_code == 200, panel.text
    paso = {
        "cerrada": "cuenta_cerrada_comensal",
        "pago_validado": "pago_validado",
        "cancelada": "item_cancelado",
    }[que]
    for detalle in (await c.detalle(), panel.json()):
        (miembro,) = [m for m in detalle["miembros"] if m["id"] == c.miembro(beto)]
        assert _por(miembro["cuenta"], que) == REAL
        assert [m["autor"] for m in detalle["historial"] if m["paso"] == paso] == [REAL]


@pytest.mark.ac("AC-29.17")
async def test_si_lo_hizo_marisol_el_comensal_lee_marisol(lupe: Dueno) -> None:
    c = lupe.ceiba
    beto = await _con_dos_platillos(c)
    plato = (await c.items_de(beto))[0]
    marisol = {"tipo": "personal", "nombre": "Marisol"}
    cuerpo = {"sesion_id": c.sesion_id(beto)}
    assert (await c.accion(f"/items/{plato.id}/cancelar", cuerpo)).status_code == 200
    assert (await c.en_miembro("cuenta/cerrar", beto)).status_code == 200
    assert (await c.en_miembro("pago/validar", beto)).status_code == 200
    cuenta = (await c.cliente.get(f"{P}/cuenta", headers=con_token(beto))).json()
    for que in ACCIONES:
        assert _por(cuenta, que) == marisol, que


@pytest.mark.ac("AC-29.17")
@accion
async def test_los_etag_cambian_con_la_cuenta_y_no_con_el_nombre_del_dueno(
    lupe: Dueno, que: str
) -> None:
    """Que la dueña cambie su nombre visible no despierta a ningún teléfono de la mesa; que actúe
    sobre la cuenta, sí."""
    c = lupe.ceiba

    async def etags(token: str) -> tuple[str, str]:
        cuenta = await c.cliente.get(f"{P}/cuenta", headers=con_token(token))
        return cuenta.headers["etag"], await c.etag_comensal(token)

    beto = await ACCIONES[que](lupe)
    antes = await etags(beto)
    await _se_llama(lupe, "Otro Nombre Cualquiera")
    assert await etags(beto) == antes
    igual = await c.cliente.get(
        f"{P}/cuenta", headers={**con_token(beto), "If-None-Match": antes[0]}
    )
    assert igual.status_code == 304

    siguiente = "pago/validar" if que == "cerrada" else "cuenta/cerrar"
    if que == "pago_validado":
        return  # ya no hay más que hacerle a esa cuenta
    assert (await lupe.en_miembro(siguiente, beto)).status_code == 200
    despues = await etags(beto)
    assert despues[0] != antes[0] and despues[1] != antes[1]
