"""T-4.113: «Quitar una foto o un texto que alguien reclama como suyo» (`deploy/README.md`).

La sigue a mano alguien que no programa. Aquí se corren sus sentencias **tal como se pegan**, con fotos
subidas por el panel y el almacén local en el lugar de R2: lo que la guía manda a borrar son los archivos
que hay, no queda ninguno, y la foto vuelve si el restaurante la sube otra vez.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.paginas_legales import HOJAS
from app.db.models import CategoriaMenu, Platillo, Restaurante
from app.services.assets import AlmacenLocal
from app.services.cache_menu import cache_menu
from app.services.fotos_sin_uso import PLAZO_DIAS
from tests import imagenes_pruebas as img
from tests.conftest import URL_FOTOS_PRUEBAS, Fabrica
from tests.integration.test_fotos import A, _archivos, _subir

RAIZ = Path(__file__).resolve().parents[2]
TITULO = "## Quitar una foto o un texto que alguien reclama como suyo"
PUBLICO = "https://img.carta.cooking/"  # lo que la guía dice; en las pruebas, URL_FOTOS_PRUEBAS


def _guia() -> str:
    texto = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
    # Ni en §8 ni después: esos tramos no crecen (T-4.37).
    assert texto.index(TITULO) < texto.index("\n## 8. ")
    return texto[texto.index(TITULO) :].split("\n## ", 1)[0]


def _paso(numero: int) -> str:
    partes = re.split(r"^### Paso (\d+)\. ", _guia(), flags=re.M)
    return dict(zip(partes[1::2], partes[2::2], strict=True))[str(numero)]


def _sentencia(paso: int, empieza: str, **cambios: str) -> str:
    """La sentencia que empieza así en ese paso, en un bloque o dentro de la frase, con sus huecos llenos."""
    bloque = _paso(paso)
    todas = re.findall(r"```sql\n(.*?)```", bloque, re.S)
    todas += re.findall(
        r"`((?:SELECT|UPDATE) [^`]+)`", re.sub(r"```.*?```", "", bloque, flags=re.S)
    )
    (sql,) = [s for s in todas if s.startswith(empieza)]
    assert sql.count(";") == 1 and sql.rstrip().endswith(";")
    for hueco, valor in cambios.items():
        marca = {"slug": "la-ceiba", "platillo": "<id del platillo>"}.get(
            hueco, "<id del restaurante>"
        )
        assert sql.count(marca) == 1
        sql = sql.replace(marca, valor)
    assert "<" not in sql
    return sql


@pytest.fixture(autouse=True)
def cache_limpia() -> Iterator[None]:
    anterior, cache_menu.purgador = cache_menu.purgador, None
    cache_menu.vaciar()
    try:
        yield
    finally:
        cache_menu.cancelar_purgas()
        cache_menu.purgador = anterior
        cache_menu.vaciar()


class Reclamo:
    """Quien opera Carta, con el editor de SQL y los dos buckets."""

    def __init__(self, sesion: AsyncSession, almacen: AlmacenLocal, restaurante: Restaurante):
        self.sesion, self.almacen, self.restaurante = sesion, almacen, restaurante

    async def pega(self, sql: str) -> list[dict[str, Any]]:
        # Al controlador, sin que SQLAlchemy lea nada: el `::text` de la lista no es un parámetro.
        filas = (await (await self.sesion.connection()).exec_driver_sql(sql)).mappings().all()
        await self.sesion.commit()
        cache_menu.vaciar()  # el minuto que la guía manda esperar
        return [dict(fila) for fila in filas]

    async def lista(self) -> list[dict[str, Any]]:
        return await self.pega(_sentencia(2, "WITH elegido", slug=self.restaurante.slug))

    def borra(self, bucket: str, clave: str) -> None:
        (self.almacen.raiz / bucket / clave).unlink()

    def clave(self, direccion: str) -> str:
        assert direccion.startswith(URL_FOTOS_PRUEBAS + "/")
        return direccion.removeprefix(URL_FOTOS_PRUEBAS + "/")

    def quedan(self) -> int:
        return len(_archivos(self.almacen, "publico")) + len(_archivos(self.almacen, "privado"))


@pytest.fixture
def reclamo(sesion: AsyncSession, almacen: AlmacenLocal, restaurante: Restaurante) -> Reclamo:
    return Reclamo(sesion, almacen, restaurante)


async def _menu(cliente: AsyncClient, restaurante: Restaurante) -> dict[str, dict[str, Any]]:
    respuesta = await cliente.get(f"/api/v1/p/menu/{restaurante.slug}")
    assert respuesta.status_code == 200, respuesta.text
    return {p["nombre"]: p for c in respuesta.json()["categorias"] for p in c["platillos"]}


async def test_quitar_una_foto_de_principio_a_fin_y_regresarla(
    cliente: AsyncClient,
    reclamo: Reclamo,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    postres: CategoriaMenu = await fabrica_categoria(restaurante, nombre="Postres")
    ids = {}
    for nombre, foto, activo in (
        ("Flan", img.jpeg(800, 600), True),
        ("Flan de temporada", img.jpeg(800, 600), False),  # de baja, con la misma foto
        ("Arroz con leche", img.jpeg(800, 600, calidad=60), True),
    ):
        platillo: Platillo = await fabrica_platillo(restaurante, postres, nombre=nombre)
        ids[nombre] = str(platillo.id)
        assert (await _subir(cliente, platillo.id, foto, cabecera_operador)).status_code == 200
        if not activo:
            platillo.activo = False
    await reclamo.sesion.commit()
    assert reclamo.quedan() == 4 + 3  # dos fotos distintas, y un original por platillo

    # Paso 2: el renglón del platillo trae las tres direcciones, y el de baja también sale.
    filas = {f["nombre"]: f for f in await reclamo.lista() if f["que"] == "platillo"}
    assert filas.keys() == ids.keys()
    flan, gemelo = filas["Flan"], filas["Flan de temporada"]
    assert flan["id"] == ids["Flan"]
    assert flan["grande"] == gemelo["grande"] and flan["original"] != gemelo["original"]

    # Paso 3: `original` dice las carpetas del bucket privado.
    carpetas = flan["original"].split("/")
    assert carpetas[:-1] == ["originales", str(restaurante.id), ids["Flan"]]
    copia = (reclamo.almacen.raiz / "privado" / flan["original"]).read_bytes()

    # Paso 4: se va del menú, también del platillo de baja; el otro sigue igual.
    quitar = _sentencia(4, "UPDATE platillo p\n", platillo=ids["Flan"])
    assert {f["nombre"] for f in await reclamo.pega(quitar)} == {"Flan", "Flan de temporada"}
    menu = await _menu(cliente, restaurante)
    assert menu["Flan"]["imagen_tipo"] == "ilustracion_categoria"
    assert menu["Flan"]["foto_thumb_url"] is None and menu["Flan"]["foto_detalle_url"] is None
    assert menu["Arroz con leche"]["imagen_tipo"] == "foto"
    assert await reclamo.pega(quitar) == []  # repetirla no hace daño
    despues = {f["nombre"]: f for f in await reclamo.lista()}
    assert despues["Flan"]["grande"] is None and despues["Flan"]["original"] is None
    assert despues["Arroz con leche"] == filas["Arroz con leche"]

    # Paso 5: lo que apuntó son archivos que existen, y al borrarlos no queda nada de esa foto.
    for direccion in (flan["grande"], flan["chica"]):
        clave = reclamo.clave(direccion)
        assert clave.split("/")[:-1] == ["platillos", str(restaurante.id)]
        reclamo.borra("publico", clave)
    reclamo.borra("privado", flan["original"])
    reclamo.borra("privado", gemelo["original"])
    assert reclamo.quedan() == 3  # las del arroz con leche

    # Paso 7: el dueño sube el archivo guardado y el menú la vuelve a enseñar.
    assert (await _subir(cliente, ids["Flan"], copia, cabecera_operador)).status_code == 200
    menu = await _menu(cliente, restaurante)
    assert menu["Flan"]["imagen_tipo"] == "foto"
    clave = reclamo.clave(menu["Flan"]["foto_detalle_url"])
    assert (reclamo.almacen.raiz / "publico" / clave).is_file()


async def test_la_que_el_restaurante_ya_quito_sale_con_su_clave(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    cabecera_operador: dict[str, str],
) -> None:
    subida = await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    assert subida.status_code == 200
    foto = subida.json()
    ruta = f"{A}/platillos/{platillo.id}/foto"
    assert (await cliente.delete(ruta, headers=cabecera_operador)).status_code == 200
    viejas = [f for f in await reclamo.lista() if f["que"] == "ya no se usa"]
    publicas = [f["grande"] for f in viejas if f["grande"]]
    assert sorted(publicas) == sorted(
        reclamo.clave(foto[c]) for c in ("foto_detalle_url", "foto_thumb_url")
    )
    (original,) = [f["original"] for f in viejas if f["original"]]
    assert all(re.fullmatch(r"\d{4}-\d\d-\d\d", f["nombre"]) for f in viejas)
    for clave in publicas:
        reclamo.borra("publico", clave)
    reclamo.borra("privado", original)
    assert reclamo.quedan() == 0


async def test_el_logo_y_la_descripcion(
    cliente: AsyncClient,
    reclamo: Reclamo,
    fabrica_restaurante: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
) -> None:
    otro: Restaurante = await fabrica_restaurante(logo_url="https://ejemplo.mx/otro.png")
    restaurante.logo_url = "https://ejemplo.mx/logo.png"
    categoria: CategoriaMenu = await fabrica_categoria(restaurante)
    for nombre in ("Mole", "Pozole"):
        await fabrica_platillo(restaurante, categoria, nombre=nombre, descripcion=f"El {nombre}")
    await reclamo.sesion.commit()
    filas = await reclamo.lista()
    (logo,) = [f for f in filas if f["que"] == "logo"]
    assert (logo["nombre"], logo["grande"]) == (restaurante.nombre, "https://ejemplo.mx/logo.png")
    (mole,) = [f for f in filas if f["nombre"] == "Mole"]

    quitar_logo = _sentencia(4, "UPDATE restaurante ", restaurante=logo["id"])
    assert len(await reclamo.pega(quitar_logo)) == 1
    quitar_texto = _sentencia(4, "UPDATE platillo SET descripcion", platillo=mole["id"])
    assert await reclamo.pega(quitar_texto) == [{"nombre": "Mole"}]
    for fila in (otro, restaurante):
        await reclamo.sesion.refresh(fila)
    assert restaurante.logo_url is None and otro.logo_url == "https://ejemplo.mx/otro.png"
    menu = await _menu(cliente, restaurante)
    assert menu["Mole"]["descripcion"] is None and menu["Pozole"]["descripcion"] == "El Pozole"


async def test_como_saber_el_nombre_del_restaurante_en_el_enlace(reclamo: Reclamo) -> None:
    filas = await reclamo.pega(_sentencia(2, "SELECT nombre, slug"))
    assert {"nombre": reclamo.restaurante.nombre, "slug": reclamo.restaurante.slug} in filas


def test_lo_que_la_guia_cita_existe() -> None:
    guia = _guia()
    assert f"Se borran solas a los {PLAZO_DIAS} días" in guia
    railway = (RAIZ / "deploy" / "railway" / "README.md").read_text(encoding="utf-8")
    assert f"R2_URL_PUBLICA={PUBLICO.rstrip('/')}\n" in railway
    assert "https://img-staging.carta.cooking" in railway
    for bucket in ("carta-publico", "carta-privado"):
        assert f"`{bucket}-produccion`" in guia and f"{bucket}-produccion" in railway
        assert f"{bucket}-staging" in railway
    # Lo que el monitor busca en la página es su título: con otra palabra avisaría siempre.
    monitor = (
        r"`Carta privacidad`, \*\*Website Link\*\* `[^`]+/privacidad` y \*\*Keyword\*\* `([^`]+)`"
    )
    assert re.findall(monitor, railway) == [HOJAS["/privacidad"].titulo]
    # Los botones del panel que le tocan al dueño, y la página desde la que contesta.
    editor = RAIZ / "frontend/src/admin/menu/EditorPlatillo.tsx"
    assert "'Agregar foto'" in editor.read_text(encoding="utf-8")
    assert "https://carta.cooking/derechos-de-autor" in guia
    # Los datos y los plazos que promete el Anexo 2 (`docs/legal/terminos.md`).
    anexo = (RAIZ / "docs/legal/terminos.md").read_text(encoding="utf-8").split("## Anexo 2.")[1]
    for dicho in ("entre 10 y 15 días hábiles", "en 12 meses recibimos tres reclamos válidos"):
        assert dicho in anexo
    assert "entre el día 10 y el 15 hábil" in guia and "### Paso 8. Tres en 12 meses" in guia
    assert len(re.findall(r"^\d\. ", anexo.split("### Si quitamos")[0], re.M)) == 5
    assert len(re.findall(r"^- ", _paso(1), re.M)) == 5


def test_la_guia_nunca_pide_pegar_en_sql_algo_del_reclamo() -> None:
    """Con un apóstrofo, lo que escribió otra persona cambiaría la sentencia (T-4.108)."""
    for numero in (2, 4):
        huecos = set(re.findall(r"'<[^>]+>'", _paso(numero)))
        assert huecos <= {"'<id del platillo>'", "'<id del restaurante>'"}
    assert "**Nunca pegues ahí algo que venga del correo.**" in _paso(2)
    assert "no uno del correo" in _paso(4)
