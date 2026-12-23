"""T-4.39 · Cada dirección sirve sólo lo suyo, sobre la aplicación entera (Spec 005, ADR-023)."""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from app.core.config import settings
from app.db.models import Restaurante

A = "/api/v1/admin"


@pytest.mark.ac("AC-43.9")
async def test_el_enlace_del_personal_lleva_la_direccion_de_la_carta(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    """Lo da el servidor en las cuatro respuestas que el panel usa: con el origen de la página
    saldría la dirección del panel, donde `/staff` no existe."""
    cliente.headers.update(cabecera_operador)
    ruta = f"{A}/restaurantes/{restaurante.id}"
    esperado = f"https://{settings.DOMINIO}/staff/{restaurante.slug}"

    assert (await cliente.get(ruta)).json()["enlace_personal"] == esperado
    lista = (await cliente.get(f"{A}/restaurantes")).json()
    assert [r["enlace_personal"] for r in lista] == [esperado]
    cambiado = await cliente.patch(ruta, json={"slug": "la-ceiba-centro"})
    assert cambiado.json()["enlace_personal"] == f"https://{settings.DOMINIO}/staff/la-ceiba-centro"
    creado = await cliente.post(f"{A}/restaurantes", json={"nombre": "El Mango"})
    assert creado.status_code == 201, creado.text
    assert creado.json()["enlace_personal"] == (
        f"https://{settings.DOMINIO}/staff/{creado.json()['slug']}"
    )
    # Es de sólo lectura: mandarlo es un campo desconocido.
    assert (await cliente.patch(ruta, json={"enlace_personal": "https://x.mx"})).status_code == 422
