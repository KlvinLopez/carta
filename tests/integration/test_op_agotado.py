"""T-3.4: «Agotado» desde el piso (US-27): buscar un platillo, marcarlo no disponible y de
vuelta, con quién y cuándo; el menú del comensal lo refleja con un `ETag` nuevo y ya no se
puede pedir.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CategoriaMenu, Mesa, Platillo, Restaurante
from app.services.cache_menu import cache_menu
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, entrar
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"


@pytest.fixture(autouse=True)
def menu_sin_memoria() -> Iterator[None]:
    cache_menu.vaciar()
    yield
    cache_menu.vaciar()


def _platillo_del_menu(cuerpo: dict, platillo_id: str) -> dict:  # type: ignore[type-arg]
    for categoria in cuerpo["categorias"]:
        for platillo in categoria["platillos"]:
            if platillo["id"] == platillo_id:
                return platillo  # type: ignore[no-any-return]
    raise AssertionError("el platillo no está en el menú")


@pytest.mark.ac("AC-27.1")
@pytest.mark.ac("AC-27.2")
async def test_marcar_agotado_se_ve_en_el_menu_con_etag_nuevo_y_de_vuelta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    cabecera = await cabecera_de(sesion, marisol)
    antes = await cliente.get(f"{P}/menu/{restaurante.slug}")
    assert antes.status_code == 200
    assert _platillo_del_menu(antes.json(), str(platillo.id))["disponible"] is True

    agotado = await cliente.post(
        f"{OP}/platillos/{platillo.id}/disponible", json={"disponible": False}, headers=cabecera
    )
    assert agotado.status_code == 200, agotado.text
    cuerpo = agotado.json()
    assert cuerpo["disponible"] is False
    assert cuerpo["no_disponible_por"] == "Marisol"
    assert cuerpo["no_disponible_desde"] is not None
    fila = await sesion.get(Platillo, platillo.id, populate_existing=True)
    assert fila is not None and fila.no_disponible_por == marisol.id

    despues = await cliente.get(
        f"{P}/menu/{restaurante.slug}", headers={"If-None-Match": antes.headers["etag"]}
    )
    assert despues.status_code == 200
    assert despues.headers["etag"] != antes.headers["etag"]
    assert _platillo_del_menu(despues.json(), str(platillo.id))["disponible"] is False

    # Repetirlo no cambia quién ni cuándo.
    repetido = await cliente.post(
        f"{OP}/platillos/{platillo.id}/disponible", json={"disponible": False}, headers=cabecera
    )
    assert repetido.json() == cuerpo

    # De vuelta desde el mismo lugar (AC-27.2).
    vuelta = await cliente.post(
        f"{OP}/platillos/{platillo.id}/disponible", json={"disponible": True}, headers=cabecera
    )
    assert vuelta.status_code == 200
    assert vuelta.json()["disponible"] is True
    assert vuelta.json()["no_disponible_por"] is None
    assert vuelta.json()["no_disponible_desde"] is None
    menu = await cliente.get(f"{P}/menu/{restaurante.slug}")
    assert _platillo_del_menu(menu.json(), str(platillo.id))["disponible"] is True


@pytest.mark.ac("AC-27.1")
async def test_un_platillo_agotado_no_se_puede_pedir(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    _, token = await entrar(cliente, mesa.codigo_publico)
    await cliente.post(
        f"{OP}/platillos/{platillo.id}/disponible", json={"disponible": False}, headers=cabecera
    )
    respuesta = await cliente.post(
        f"{P}/orden/items",
        json={"platillo_id": str(platillo.id), "cantidad": 1},
        headers=con_token(token),
    )
    assert respuesta.status_code == 409, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "PLATILLO_NO_DISPONIBLE"


@pytest.mark.ac("AC-27.2")
async def test_buscar_sin_acentos_con_los_agotados_primero(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    categoria: CategoriaMenu,
    fabrica_platillo: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    await fabrica_platillo(restaurante, categoria, nombre="Café de olla")
    agotado = await fabrica_platillo(restaurante, categoria, nombre="CAFE americano")
    await fabrica_platillo(restaurante, categoria, nombre="Té de limón")
    await fabrica_platillo(restaurante, categoria, nombre="Café viejo", activo=False)
    await cliente.post(
        f"{OP}/platillos/{agotado.id}/disponible", json={"disponible": False}, headers=cabecera
    )
    respuesta = await cliente.get(f"{OP}/platillos", params={"q": "cafe"}, headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    assert [(p["nombre"], p["disponible"]) for p in respuesta.json()] == [
        ("CAFE americano", False),
        ("Café de olla", True),
    ]
    assert respuesta.json()[1]["categoria"] == categoria.nombre
    todos = await cliente.get(f"{OP}/platillos", headers=cabecera)
    assert len(todos.json()) == 3
    largo = await cliente.get(f"{OP}/platillos", params={"q": "x" * 81}, headers=cabecera)
    assert largo.status_code == 422


@pytest.mark.ac("AC-27.2")
async def test_un_platillo_de_baja_es_404_y_el_cuerpo_es_estricto(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    categoria: CategoriaMenu,
    fabrica_platillo: Fabrica,
    fabrica_personal: Fabrica,
    platillo: Platillo,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    baja = await fabrica_platillo(restaurante, categoria, activo=False)
    respuesta = await cliente.post(
        f"{OP}/platillos/{baja.id}/disponible", json={"disponible": False}, headers=cabecera
    )
    assert respuesta.status_code == 404
    for cuerpo in ({"disponible": "false"}, {"disponible": 0}, {}, {"disponible": False, "x": 1}):
        respuesta = await cliente.post(
            f"{OP}/platillos/{platillo.id}/disponible", json=cuerpo, headers=cabecera
        )
        assert respuesta.status_code == 422, cuerpo


@pytest.mark.ac("AC-47.21")
async def test_un_platillo_con_preguntas_o_que_se_contradice_se_agota_igual(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """Esquites «Vegano» con mayonesa y Huevo marcado, un sábado a las 21:00: Marisol los agota."""
    platillo.nombre, platillo.descripcion = "Esquites", "Con mayonesa y queso"
    platillo.alergenos, platillo.etiquetas = ["huevo"], ["vegano"]
    platillo.no_lo_lleva = [{"alergeno": "lacteos", "trozo": "Con mayonesa y queso"}]
    await sesion.commit()
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante, nombre="Marisol"))
    for disponible in (False, True):
        respuesta = await cliente.post(
            f"{OP}/platillos/{platillo.id}/disponible",
            json={"disponible": disponible},
            headers=cabecera,
        )
        assert respuesta.status_code == 200, respuesta.text
        assert respuesta.json()["disponible"] is disponible
        assert "no_lo_lleva" not in respuesta.text
    await sesion.refresh(platillo)
    assert (platillo.alergenos, platillo.etiquetas) == (["huevo"], ["vegano"])
    assert platillo.no_lo_lleva == [{"alergeno": "lacteos", "trozo": "Con mayonesa y queso"}]


# Todo lo que `/op` dice de un platillo (T-4.83). Un campo más se decide aquí, no se cuela.
CAMPOS_DEL_PLATILLO = {
    "id",
    "nombre",
    "categoria",
    "disponible",
    "no_disponible_desde",
    "no_disponible_por",
    "alergenos",
    "que_lleva",
}


@pytest.mark.ac("AC-47.19")
async def test_la_busqueda_y_el_interruptor_dicen_los_alergenos_y_que_lleva_y_nada_mas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """El mole de Marisol: lo mismo al buscarlo y al marcarlo. Las respuestas del dueño, la
    descripción, las etiquetas y el precio no salen."""
    platillo.nombre, platillo.descripcion = "Mole de la casa", "Pierna de pato confitada"
    platillo.que_lleva = "almendra, cacahuate, ajonjolí, chocolate"
    # Ni el orden de la lista de la carta ni el alfabético: el que guardó el restaurante.
    platillo.alergenos = ["frutos_secos", "cacahuate", "ajonjoli", "hoja_santa"]
    platillo.etiquetas = ["de_temporada"]
    platillo.no_lo_lleva = [{"alergeno": "gluten", "trozo": "pan de ayer"}]
    await sesion.commit()
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante, nombre="Marisol"))

    async def buscado() -> tuple[dict, str]:  # type: ignore[type-arg]
        respuesta = await cliente.get(f"{OP}/platillos", params={"q": "mole"}, headers=cabecera)
        assert respuesta.status_code == 200, respuesta.text
        (unico,) = respuesta.json()
        return unico, respuesta.text

    async def marcado(disponible: bool) -> tuple[dict, str]:  # type: ignore[type-arg]
        respuesta = await cliente.post(
            f"{OP}/platillos/{platillo.id}/disponible",
            json={"disponible": disponible},
            headers=cabecera,
        )
        assert respuesta.status_code == 200, respuesta.text
        return respuesta.json(), respuesta.text

    # Agotarlo, repetirlo (la rama que no escribe) y regresarlo.
    for cuerpo, texto in (
        await buscado(),
        await marcado(False),
        await marcado(False),
        await buscado(),
        await marcado(True),
    ):
        assert set(cuerpo) == CAMPOS_DEL_PLATILLO
        assert cuerpo["alergenos"] == ["frutos_secos", "cacahuate", "ajonjoli", "hoja_santa"]
        assert cuerpo["que_lleva"] == "almendra, cacahuate, ajonjolí, chocolate"
        for callado in ("no_lo_lleva", "gluten", "pan de ayer", "Pierna", "de_temporada", "precio"):
            assert callado not in texto, callado


@pytest.mark.ac("AC-47.19")
async def test_sin_marcar_la_lista_viene_vacia_y_lo_corregido_sale_en_la_siguiente(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    """Vacía y no ausente: «el restaurante no dijo» y «no lo sé» no son lo mismo. No hay ninguna
    memoria en medio, y nada de esto mueve la versión del piso."""
    # Con descripción: no la usa de respaldo, que ahí el dueño no dijo qué lleva.
    platillo.alergenos, platillo.que_lleva, platillo.descripcion = [], None, "Con crema y nuez"
    await sesion.commit()
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    piso = (await cliente.get(f"{OP}/mesas", headers=cabecera)).headers["etag"]
    (antes,) = (await cliente.get(f"{OP}/platillos", headers=cabecera)).json()
    assert (antes["alergenos"], antes["que_lleva"]) == ([], None)

    platillo.alergenos, platillo.que_lleva = ["lacteos"], "crema"
    await sesion.commit()
    (despues,) = (await cliente.get(f"{OP}/platillos", headers=cabecera)).json()
    assert (despues["alergenos"], despues["que_lleva"]) == (["lacteos"], "crema")
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).headers["etag"] == piso
