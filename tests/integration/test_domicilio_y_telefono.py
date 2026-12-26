"""T-4.110 · el domicilio y el teléfono del restaurante (Spec 010, AC-48.10 a AC-48.12).

Salen en el menú público, opcionales; cambiarlos invalida el menú como cualquier dato del
restaurante (caché del worker, `ETag` y purga del borde); un teléfono que no se puede marcar no se
guarda, y uno guardado antes de la regla no rompe ninguna lectura.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models import Platillo, Restaurante
from app.schemas.menu_publico import MenuPublico
from app.services.cache_menu import PurgadorCloudflare, cache_menu
from tests.auth_pruebas import cabecera_de
from tests.conftest import Fabrica
from tests.menu_pruebas import Reloj, reloj_falso

P = "/api/v1/p"
A = "/api/v1/admin"
DOMICILIO = "Av. de la Reforma 1234, Col. Centro, 06000 Ciudad de México"
TELEFONO = "(55) 1234-5678"


@pytest.fixture(autouse=True)
def reloj() -> Iterator[Reloj]:
    yield from reloj_falso()


@pytest.fixture(autouse=True)
def purgas() -> Iterator[list[str]]:
    """Las direcciones que se le piden purgar a Cloudflare. Cada prueba empieza sin caché."""
    urls: list[str] = []

    def borde(peticion: httpx.Request) -> httpx.Response:
        urls.extend(json.loads(peticion.content)["files"])
        return httpx.Response(200, json={"success": True})

    cliente = httpx.AsyncClient(transport=httpx.MockTransport(borde))
    anterior, ventana = cache_menu.purgador, cache_menu.ventana
    cache_menu.purgador = PurgadorCloudflare("zona-pruebas", "token-pruebas", cliente=cliente)
    cache_menu.ventana = 0.01
    cache_menu.vaciar()
    try:
        yield urls
    finally:
        cache_menu.cancelar_purgas()
        cache_menu.purgador, cache_menu.ventana = anterior, ventana
        cache_menu.vaciar()


async def _menu(cliente: AsyncClient, restaurante: Restaurante, **cabeceras: str) -> Response:
    return await cliente.get(f"{P}/menu/{restaurante.slug}", headers=cabeceras)


async def _guardar(sesion: AsyncSession, restaurante: Restaurante, **valores: Any) -> None:
    """Directo en la base: lo que guardó una versión de antes, sin la regla de hoy."""
    await sesion.execute(
        update(Restaurante).where(Restaurante.id == restaurante.id).values(**valores)
    )
    await sesion.commit()


@pytest.mark.ac("AC-48.10")
async def test_el_menu_publico_lleva_el_domicilio_y_el_telefono(
    cliente: AsyncClient, fabrica_restaurante: Fabrica
) -> None:
    ceiba = await fabrica_restaurante(direccion=DOMICILIO, telefono=TELEFONO)
    respuesta = await _menu(cliente, ceiba)  # sin cookie: lo ve cualquiera que escanee
    assert respuesta.status_code == 200, respuesta.text
    datos = respuesta.json()["restaurante"]
    assert (datos["direccion"], datos["telefono"]) == (DOMICILIO, TELEFONO)
    MenuPublico.model_validate(respuesta.json())


@pytest.mark.ac("AC-48.10")
@pytest.mark.parametrize("vacio", [None, "", "  "], ids=["sin", "vacío", "espacios"])
async def test_el_que_falta_sale_nulo_y_el_otro_sale(
    cliente: AsyncClient, fabrica_restaurante: Fabrica, vacio: str | None
) -> None:
    sin_domicilio = await fabrica_restaurante(direccion=vacio, telefono=TELEFONO)
    sin_telefono = await fabrica_restaurante(direccion=DOMICILIO, telefono=vacio)
    uno = (await _menu(cliente, sin_domicilio)).json()["restaurante"]
    otro = (await _menu(cliente, sin_telefono)).json()["restaurante"]
    assert (uno["direccion"], uno["telefono"]) == (None, TELEFONO)
    assert (otro["direccion"], otro["telefono"]) == (DOMICILIO, None)


def test_los_dos_campos_son_opcionales_en_el_contrato() -> None:
    """Una pestaña con el JS de antes o una copia guardada del menú no los trae."""
    esquema = MenuPublico.model_json_schema()["$defs"]["RestaurantePublico"]
    assert {"direccion", "telefono"} <= set(esquema["properties"])
    assert {"direccion", "telefono"}.isdisjoint(esquema["required"])


@pytest.mark.ac("AC-48.10", "AC-48.11")
@pytest.mark.parametrize(
    ("campo", "nuevo"), [("direccion", "Calle Nueva 7"), ("telefono", "+52 55 8765 4321")]
)
async def test_al_cambiarlo_el_menu_y_el_borde_lo_ven_en_seguida(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    purgas: list[str],
    campo: str,
    nuevo: str,
) -> None:
    await _guardar(sesion, restaurante, direccion=DOMICILIO, telefono=TELEFONO)
    antes = await _menu(cliente, restaurante)

    cambio = await cliente.patch(
        f"{A}/restaurantes/{restaurante.id}", json={campo: nuevo}, headers=cabecera_operador
    )
    assert cambio.status_code == 200, cambio.text

    despues = await _menu(cliente, restaurante, **{"If-None-Match": antes.headers["etag"]})
    assert despues.status_code == 200, "el ETag de antes ya no vale"
    assert despues.headers["etag"] != antes.headers["etag"]
    assert despues.json()["restaurante"][campo] == nuevo
    await cache_menu.esperar_purgas()
    assert f"https://{settings.DOMINIO}/api/v1/p/menu/{restaurante.slug}" in purgas


@pytest.mark.ac("AC-48.10")
async def test_otro_worker_lo_ve_a_lo_mucho_a_los_30_segundos(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    reloj: Reloj,
) -> None:
    """Con N workers el `PATCH` sólo invalida la memoria de uno: los demás sirven su copia, con
    los tiempos descontados, hasta que caduca."""
    ceiba = await fabrica_restaurante(direccion=DOMICILIO)
    antes = await _menu(cliente, ceiba)
    await _guardar(sesion, ceiba, telefono=TELEFONO)  # lo escribió otro worker
    reloj.avanzar(29)
    viejo = await _menu(cliente, ceiba)
    assert viejo.json()["restaurante"]["telefono"] is None
    assert viejo.headers["cache-control"] == "public, max-age=1, s-maxage=1"
    reloj.avanzar(2)
    nuevo = await _menu(cliente, ceiba)
    assert nuevo.json()["restaurante"]["telefono"] == TELEFONO
    assert nuevo.headers["etag"] != antes.headers["etag"]


@pytest.mark.ac("AC-48.11")
async def test_al_crear_el_restaurante_se_guardan_los_dos(cliente: AsyncClient) -> None:
    cabecera = cabecera_de("uid-nuevo")
    creado = await cliente.post(
        f"{A}/restaurantes",
        json={"nombre": "La Nueva", "direccion": DOMICILIO, "telefono": TELEFONO},
        headers=cabecera,
    )
    assert creado.status_code == 201, creado.text
    assert (creado.json()["direccion"], creado.json()["telefono"]) == (DOMICILIO, TELEFONO)


@pytest.mark.ac("AC-48.11")
@pytest.mark.parametrize("malo", ["12345", "55 1234 5678 ext 9", "javascript:alert(1)"])
async def test_un_telefono_que_no_se_puede_marcar_no_se_guarda(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    malo: str,
) -> None:
    antes = (restaurante.nombre, restaurante.telefono)
    cambio = await cliente.patch(
        f"{A}/restaurantes/{restaurante.id}",
        json={"nombre": "Otro", "telefono": malo},
        headers=cabecera_operador,
    )
    assert cambio.status_code == 422, cambio.text
    assert "body.telefono" in [e["campo"] for e in cambio.json()["error"]["detalles"]["errores"]]
    nombre, telefono = (
        await sesion.execute(
            select(Restaurante.nombre, Restaurante.telefono).where(Restaurante.id == restaurante.id)
        )
    ).one()
    assert (nombre, telefono) == antes, "no cambia nada"
    alta = await cliente.post(
        f"{A}/restaurantes",
        json={"nombre": "La Nueva", "telefono": malo},
        headers=cabecera_operador,
    )
    assert alta.status_code == 422, alta.text


@pytest.mark.ac("AC-48.12")
async def test_un_telefono_guardado_antes_de_la_regla_se_lee_en_todos_lados(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    cabecera_operador: dict[str, str],
) -> None:
    await _guardar(sesion, restaurante, telefono="pregunta por Ana")
    lista = await cliente.get(f"{A}/restaurantes", headers=cabecera_operador)
    uno = await cliente.get(f"{A}/restaurantes/{restaurante.id}", headers=cabecera_operador)
    menu = await _menu(cliente, restaurante)
    otra_cosa = await cliente.patch(
        f"{A}/restaurantes/{restaurante.id}",
        json={"direccion": DOMICILIO},
        headers=cabecera_operador,
    )
    assert [r.status_code for r in (lista, uno, menu, otra_cosa)] == [200, 200, 200, 200]
    assert uno.json()["telefono"] == "pregunta por Ana"
    assert menu.json()["restaurante"]["telefono"] == "pregunta por Ana"
    assert otra_cosa.json()["telefono"] == "pregunta por Ana"
