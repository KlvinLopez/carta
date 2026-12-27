"""T-4.108: lo que contestan las pantallas después de quitar los datos de una persona. Quien sigue en una
mesa abierta la lee sin apodo, y la fila de quien ya no trabaja ahí no la vuelve a usar nadie.
"""

from __future__ import annotations

from datetime import date
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Restaurante, Usuario
from app.services import derechos
from app.services.derechos import Clase, Constancia, Numero, Rechazo
from tests.auth_pruebas import cabecera_de
from tests.conftest import Fabrica
from tests.invitado_pruebas import con_token
from tests.op_mesa_pruebas import Ceiba, ceiba, codigo  # noqa: F401

P, OP = "/api/v1/p", "/api/v1/op"
HOY = date(2026, 1, 3)


@pytest.mark.ac("AC-48.2", "AC-48.4")
@pytest.mark.parametrize("como", ["quitar", "repetir"])
async def test_quien_sigue_en_la_mesa_recarga_y_todas_la_leen_sin_apodo(
    ceiba: Ceiba,  # noqa: F811
    fabrica_operador: Fabrica,
    como: str,
) -> None:
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="atendida")
    numero = Numero(Clase.comensal, UUID(ceiba.miembro(ana)))
    if como == "quitar":
        await derechos.quitar(ceiba.sesion, numero, hoy=HOY, de_todos_modos=True)
    else:
        await derechos.repetir(ceiba.sesion, Constancia(numero, HOY))

    recarga = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo}, headers=con_token(ana)
    )
    assert recarga.status_code == 200, recarga.text
    assert recarga.json()["miembro"]["alias"] == "Comensal"
    assert recarga.json()["miembro"]["id"] == ceiba.miembro(ana)

    usuario = await ceiba.sesion.get_one(
        Usuario, (await fabrica_operador(ceiba.restaurante)).usuario_id
    )
    dueno = cabecera_de(usuario.firebase_uid)
    panel = f"/api/v1/admin/restaurantes/{ceiba.restaurante.id}"
    for ruta, quien in (
        (f"{P}/sesion", con_token(ana)),
        (f"{P}/sesion", con_token(beto)),
        (f"{P}/cuenta", con_token(ana)),
        (f"{P}/cuenta", con_token(beto)),
        (f"{OP}/mesas", ceiba.marisol),
        (f"{OP}/mesas/{ceiba.mesa_id}", ceiba.marisol),
        (f"{OP}/comandas", ceiba.marisol),
        (f"{panel}/mesas-vivo", dueno),
        (f"{panel}/mesas-vivo/{ceiba.mesa_id}", dueno),
        (f"{panel}/comandas", dueno),
    ):
        leida = await ceiba.cliente.get(ruta, headers=quien)
        assert leida.status_code == 200, (ruta, leida.text)
        assert "Comensal 1" not in leida.text, ruta

    # Y puede volver a ponerse un apodo: su mesa sigue abierta.
    otra: Any = await ceiba.cliente.patch(
        f"{P}/miembro", json={"alias": "Anita"}, headers=con_token(ana)
    )
    assert (otra.status_code, otra.json()["alias"]) == (200, "Anita")


@pytest.mark.ac("AC-48.3")
async def test_tras_atender_la_cocina_conserva_la_nota_aunque_se_insista_y_servida_ya_no(
    ceiba: Ceiba,  # noqa: F811
) -> None:
    """«Atender» es que la cocina empezó: el platillo sigue ahí y la pantalla enseña su nota."""
    ana = await ceiba.comensal()
    agregado = await ceiba.cliente.post(
        f"{P}/orden/items",
        json={"platillo_id": str(ceiba.platillo_id), "cantidad": 1, "notas": "sin nuez, por favor"},
        headers=con_token(ana),
    )
    assert agregado.status_code == 201, agregado.text
    assert (await ceiba.confirma(ana)).status_code == 200
    numero = Numero(Clase.comensal, UUID(ceiba.miembro(ana)))

    async def en_la_cocina() -> str:
        lista = await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)
        assert lista.status_code == 200, lista.text
        return lista.text

    (comanda,) = (await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)).json()[
        "comandas"
    ]
    assert (await ceiba.accion(f"/comandas/{comanda['id']}/atender")).status_code == 200
    with pytest.raises(Rechazo, match="la cocina todavía necesita una nota suya"):
        await derechos.quitar(ceiba.sesion, numero, hoy=HOY, de_todos_modos=True)
    await ceiba.sesion.rollback()
    assert "sin nuez, por favor" in await en_la_cocina()

    assert (await ceiba.accion(f"/comandas/{comanda['id']}/servir")).status_code == 200
    hecho = await derechos.quitar(ceiba.sesion, numero, hoy=HOY, de_todos_modos=True)
    assert dict(hecho.cuentas)["notas para la cocina"] == 1


# ---------------------------------------------------------------------------
# La fila de quien ya no tiene nombre (AC-48.5)
# ---------------------------------------------------------------------------

ADMIN = "/api/v1/admin"
AVISO = "Quitamos los datos de esta persona. Da de alta a una persona nueva."


@pytest.fixture
async def marisol(sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica) -> str:
    """Ya no trabaja ahí y se le quitó el nombre."""
    persona = await fabrica_personal(restaurante, nombre="Marisol", activo=False)
    await derechos.quitar(sesion, Numero(Clase.personal, persona.id), hoy=HOY)
    return str(persona.id)


@pytest.mark.ac("AC-48.5")
@pytest.mark.parametrize(
    ("metodo", "ruta", "cuerpo"),
    [
        ("PATCH", "", {"activo": True}),
        ("PATCH", "", {"nombre": "Luis"}),
        ("PATCH", "", {"nombre": "Luis", "activo": True}),
        ("PATCH", "", {"rol": "capitan"}),
        ("POST", "/pin", {"pin": "4829"}),
    ],
)
async def test_nadie_mas_puede_usar_la_fila_de_quien_ya_no_tiene_nombre(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    marisol: str,
    metodo: str,
    ruta: str,
    cuerpo: dict[str, object],
) -> None:
    """Si el dueño la usara para Luis, lo que hizo Marisol saldría firmado por él."""
    fila = text("SELECT to_jsonb(p) FROM personal_restaurante p WHERE id = :p")
    antes = await sesion.scalar(fila, {"p": marisol})
    r = await cliente.request(
        metodo, f"{ADMIN}/personal/{marisol}{ruta}", json=cuerpo, headers=cabecera_operador
    )
    assert codigo(r) == (409, "DATOS_QUITADOS")
    assert r.json()["error"]["mensaje"] == AVISO
    assert await sesion.scalar(fila, {"p": marisol}) == antes


@pytest.mark.ac("AC-48.5")
async def test_el_panel_la_reconoce_por_algo_que_el_dueno_no_puede_escribir(
    cliente: AsyncClient,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    cabecera_operador: dict[str, str],
    marisol: str,
) -> None:
    """El nombre no sirve: el dueño puede llamar así a alguien, y esa persona se edita como todas."""
    tocaya = await fabrica_personal(restaurante, nombre=derechos.NOMBRE_NEUTRO)
    lista = await cliente.get(
        f"{ADMIN}/restaurantes/{restaurante.id}/personal", headers=cabecera_operador
    )
    assert {p["id"]: (p["nombre"], p["datos_quitados"]) for p in lista.json()} == {
        marisol: (derechos.NOMBRE_NEUTRO, True),
        str(tocaya.id): (derechos.NOMBRE_NEUTRO, False),
    }
    r = await cliente.patch(
        f"{ADMIN}/personal/{tocaya.id}", json={"nombre": "Luis"}, headers=cabecera_operador
    )
    assert (r.status_code, r.json()["nombre"]) == (200, "Luis")


@pytest.mark.ac("AC-48.4", "AC-48.5")
async def test_repetir_de_mas_no_toca_a_nadie_mas(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica, marisol: str
) -> None:
    """Con otra Marisol recién contratada en el mismo restaurante."""
    await fabrica_personal(restaurante, nombre="Marisol")
    todo = text("SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM personal_restaurante p")
    antes = await sesion.scalar(todo)
    hecho = await derechos.repetir(sesion, Constancia(Numero(Clase.personal, UUID(marisol)), HOY))
    assert not hecho.habia
    assert await sesion.scalar(todo) == antes
