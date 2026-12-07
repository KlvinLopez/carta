"""T-3.4: cambiar de persona en una tablet compartida (AC-39.4, Spec 001).

Cambiar de persona es un toque y el PIN: `POST /op/entrar` con la otra persona sustituye la
cookie del aparato, y la siguiente acción queda a nombre de quien entró. Las acciones del ciclo
(validar un pago y anotar su propina) llegan con T-3.11 sobre la misma cookie.
"""

from __future__ import annotations

from http.cookies import SimpleCookie

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_PERSONAL, verificar_token_personal
from app.db.models import Comanda, LlamadaMesero, Mesa, Platillo, Restaurante
from tests import fabricas
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import Fabrica
from tests.personal_pruebas import con_cookie_personal

OP = "/api/v1/op"


class Tablet:
    """Un aparato con su cookie, como el navegador: la última `Set-Cookie` sustituye a la
    anterior."""

    def __init__(self, cliente: AsyncClient) -> None:
        self.cliente = cliente
        self.token: str | None = None

    async def entrar(self, restaurante: Restaurante, persona_id: object) -> Response:
        respuesta = await self.cliente.post(
            f"{OP}/entrar",
            json={"slug": restaurante.slug, "personal_id": str(persona_id), "pin": "1234"},
            headers=self._cabecera(),
        )
        assert respuesta.status_code == 200, respuesta.text
        galleta: SimpleCookie = SimpleCookie()
        for valor in respuesta.headers.get_list("set-cookie"):
            galleta.load(valor)
        self.token = galleta[COOKIE_PERSONAL].value
        return respuesta

    def _cabecera(self) -> dict[str, str]:
        return con_cookie_personal(self.token) if self.token else {}

    async def post(self, ruta: str, **extra: object) -> Response:
        return await self.cliente.post(f"{OP}{ruta}", headers=self._cabecera(), **extra)  # type: ignore[arg-type]


@pytest.mark.ac("AC-39.4")
async def test_tras_cambiar_de_persona_la_siguiente_accion_es_de_la_nueva(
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
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    llamada = await fabricas.crear_llamada(sesion, ronda.sesion_id)
    tablet = Tablet(cliente)

    hola = await tablet.entrar(restaurante, marisol.id)
    assert hola.json()["persona"]["nombre"] == "Marisol"
    atendida = await tablet.post(f"/comandas/{comanda_id}/atender")
    assert atendida.json()["atendida_por"] == "Marisol"

    # Un toque y el PIN de Ernesto en la misma tablet.
    cambio = await tablet.entrar(restaurante, ernesto.id)
    assert cambio.json()["persona"]["nombre"] == "Ernesto"
    assert tablet.token is not None
    assert verificar_token_personal(tablet.token).personal_id == ernesto.id
    yo = await cliente.get(f"{OP}/mesas", headers=con_cookie_personal(tablet.token))
    assert yo.json()["yo"]["persona"]["nombre"] == "Ernesto"

    atendida_llamada = await tablet.post(f"/llamadas/{llamada.id}/atender")
    assert atendida_llamada.status_code == 200
    fila = await sesion.get(LlamadaMesero, llamada.id, populate_existing=True)
    assert fila is not None and fila.atendida_por_personal_id == ernesto.id

    agotado = await tablet.post(f"/platillos/{platillo.id}/disponible", json={"disponible": False})
    assert agotado.json()["no_disponible_por"] == "Ernesto"

    # La comanda que atendió Marisol sigue a su nombre.
    servida = await tablet.post(f"/comandas/{comanda_id}/servir")
    assert servida.json()["atendida_por"] == "Marisol"
    comanda = await sesion.get(Comanda, comanda_id, populate_existing=True)
    assert comanda is not None and comanda.atendida_por_personal_id == marisol.id


@pytest.mark.ac("AC-39.4")
async def test_cambiar_con_un_pin_equivocado_no_cambia_nada(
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
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    tablet = Tablet(cliente)
    await tablet.entrar(restaurante, marisol.id)
    fallido = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(ernesto.id), "pin": "9999"},
        headers=con_cookie_personal(tablet.token or ""),
    )
    assert fallido.status_code == 401
    assert "set-cookie" not in fallido.headers
    atendida = await tablet.post(f"/comandas/{comanda_id}/atender")
    assert atendida.json()["atendida_por"] == "Marisol"
