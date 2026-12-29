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
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import textos_legales
from app.core.paginas_legales import HOJAS
from app.db.models import CategoriaMenu, FotoPorBorrar, Mesa, Platillo, Restaurante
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
        marca = "la-ceiba" if hueco == "slug" else f"<{hueco}>"
        assert sql.count(marca) == 1
        sql = sql.replace(marca, valor)
    assert not re.search(r"'<[a-zó ]+>'", sql)
    return sql.replace(PUBLICO, URL_FOTOS_PRUEBAS + "/")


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

    async def lista(self, slug: str | None = None) -> list[dict[str, Any]]:
        return await self.pega(_sentencia(2, "WITH buscado", slug=slug or self.restaurante.slug))

    async def quita(self, direccion: str) -> dict[str, list[str]]:
        """El paso 4 de una foto: qué contestó, por renglón."""
        dicho: dict[str, list[str]] = {}
        for fila in await self.pega(_sentencia(4, "WITH pedida", dirección=direccion)):
            dicho.setdefault(fila["que"], []).append(fila["cual"])
        return dicho

    def borra_lo_dicho(self, dicho: dict[str, list[str]]) -> None:
        """El paso 5, con lo que el paso 4 contestó y nada más."""
        for bucket in ("publico", "privado"):
            for clave in dicho.get(f"borra de carta-{bucket}", []):
                self.borra(bucket, clave)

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
    assert flan["grande"] == gemelo["grande"] and flan["original"] != gemelo["original"]

    # Paso 3: `original` dice las carpetas del bucket privado.
    carpetas = flan["original"].split("/")
    assert carpetas[:-1] == ["originales", str(restaurante.id), ids["Flan"]]
    copia = (reclamo.almacen.raiz / "privado" / flan["original"]).read_bytes()

    # Paso 4: se va del menú, también del platillo de baja; el otro sigue igual.
    dicho = await reclamo.quita(flan["grande"])
    assert dicho == {
        "la quité del platillo": ["Flan", "Flan de temporada"],
        "borra de carta-publico": sorted(map(reclamo.clave, (flan["grande"], flan["chica"]))),
        "borra de carta-privado": sorted((flan["original"], gemelo["original"])),
    }
    # ¿Lo interrumpieron? Repetida, contesta otra vez qué borrar, y ya no quita nada.
    borrar = {que: cuales for que, cuales in dicho.items() if que.startswith("borra")}
    assert await reclamo.quita(flan["grande"]) == borrar
    assert await reclamo.quita(flan["chica"]) == borrar
    menu = await _menu(cliente, restaurante)
    assert menu["Flan"]["imagen_tipo"] == "ilustracion_categoria"
    assert menu["Flan"]["foto_thumb_url"] is None and menu["Flan"]["foto_detalle_url"] is None
    assert menu["Arroz con leche"]["imagen_tipo"] == "foto"
    lista = await reclamo.lista()
    despues = {f["nombre"]: f for f in lista if f["que"] == "platillo"}
    assert despues["Flan"]["grande"] is None and despues["Flan"]["original"] is None
    assert despues["Arroz con leche"] == filas["Arroz con leche"]
    # Si lo interrumpen aquí, los archivos siguen en la lista, y Carta los borra sola a los 35 días.
    viejas = [f for f in lista if f["que"] == "ya no se usa"]
    assert {f["grande"] for f in viejas if f["grande"]} == {flan["grande"], flan["chica"]}
    assert {f["original"] for f in viejas if f["original"]} == {
        *(flan["original"], gemelo["original"])
    }

    # Paso 5: lo que contestó son archivos que existen, y al borrarlos no queda nada de esa foto.
    for clave in dicho["borra de carta-publico"]:
        assert clave.split("/")[:-1] == ["platillos", str(restaurante.id)]
    reclamo.borra_lo_dicho(dicho)
    assert reclamo.quedan() == 3  # las del arroz con leche

    # Paso 7: el dueño sube el archivo guardado y el menú la vuelve a enseñar.
    assert (await _subir(cliente, ids["Flan"], copia, cabecera_operador)).status_code == 200
    menu = await _menu(cliente, restaurante)
    assert menu["Flan"]["imagen_tipo"] == "foto"
    # Con el mismo archivo, la misma dirección: así la encuentra quien mire una semana después.
    assert menu["Flan"]["foto_detalle_url"] == flan["grande"]
    assert (reclamo.almacen.raiz / "publico" / reclamo.clave(flan["grande"])).is_file()
    pendientes = await reclamo.sesion.scalars(select(FotoPorBorrar.clave))
    assert reclamo.clave(flan["grande"]) not in set(pendientes)  # y ya no espera a que la borren


async def test_repetir_el_paso_4_no_toca_la_foto_nueva(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    cabecera_operador: dict[str, str],
) -> None:
    assert (
        await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    ).status_code == 200
    (reclamada,) = [f for f in await reclamo.lista() if f["que"] == "platillo"]
    primera = await reclamo.quita(reclamada["grande"])
    assert primera.pop("la quité del platillo") == [platillo.nombre]
    otra = img.jpeg(800, 600, calidad=60)
    assert (await _subir(cliente, platillo.id, otra, cabecera_operador)).status_code == 200
    (nueva,) = [f for f in await reclamo.lista() if f["que"] == "platillo"]
    assert nueva["grande"] not in (None, reclamada["grande"])

    assert await reclamo.quita(reclamada["grande"]) == primera  # sólo los archivos de la reclamada
    assert [f for f in await reclamo.lista() if f["que"] == "platillo"] == [nueva]
    en_espera = set(await reclamo.sesion.scalars(select(FotoPorBorrar.clave)))
    assert not en_espera & {reclamo.clave(nueva["grande"]), reclamo.clave(nueva["chica"])}

    # Y si volvió a subir la reclamada, que tiene la misma dirección, la quita otra vez.
    misma = img.jpeg(800, 600)
    assert (await _subir(cliente, platillo.id, misma, cabecera_operador)).status_code == 200
    de_nuevo = await reclamo.quita(reclamada["grande"])
    assert de_nuevo == {"la quité del platillo": [platillo.nombre], **primera}


@pytest.mark.parametrize("cual", ["grande", "chica"])
async def test_la_foto_se_va_tambien_del_logo_de_cualquier_restaurante(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
    cabecera_operador: dict[str, str],
    cual: str,
) -> None:
    """Una dirección se copia y se pega: borrado el archivo, a los demás se les rompería el logo."""
    assert (
        await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    ).status_code == 200
    (foto,) = [f for f in await reclamo.lista() if f["que"] == "platillo"]
    ajeno: Restaurante = await fabrica_restaurante(nombre="El Ajeno", logo_url=foto[cual] + "?v=2")
    aparte: Restaurante = await fabrica_restaurante(
        nombre="El Aparte", logo_url="https://ejemplo.mx/logo.png"
    )
    restaurante.logo_url = foto[cual]
    await reclamo.sesion.commit()

    # El paso 2 los nombra a los dos, buscando a cualquiera de ellos, y a nadie más.
    for slug in (restaurante.slug, ajeno.slug):
        filas = await reclamo.lista(slug)
        logos = {f["restaurante"]: f["grande"] for f in filas if f["que"] == "logo"}
        assert logos == {restaurante.nombre: foto[cual], "El Ajeno": foto[cual] + "?v=2"}
        assert [f["grande"] for f in filas if f["que"] == "platillo"] == [foto["grande"]]

    # Reclamado el logo, su dirección basta: la quita también del platillo.
    dicho = await reclamo.quita(foto[cual])
    assert dicho["la quité del platillo"] == [platillo.nombre]
    assert sorted(dicho["la quité del logo de"]) == sorted(["El Ajeno", restaurante.nombre])
    for fila in (ajeno, aparte, restaurante):
        await reclamo.sesion.refresh(fila)
    assert (restaurante.logo_url, ajeno.logo_url) == (None, None)
    assert aparte.logo_url == "https://ejemplo.mx/logo.png"
    reclamo.borra_lo_dicho(dicho)
    assert reclamo.quedan() == 0


async def test_la_que_el_restaurante_ya_quito_se_encuentra_y_se_borra_igual(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
    cabecera_operador: dict[str, str],
) -> None:
    subida = await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    assert subida.status_code == 200
    foto = subida.json()
    ruta = f"{A}/platillos/{platillo.id}/foto"
    assert (await cliente.delete(ruta, headers=cabecera_operador)).status_code == 200
    ajeno: Restaurante = await fabrica_restaurante(
        nombre="El Ajeno", logo_url=foto["foto_thumb_url"]
    )
    await reclamo.sesion.commit()
    viejas = [f for f in await reclamo.lista() if f["que"] == "ya no se usa"]
    publicas = [f["grande"] for f in viejas if f["grande"]]
    assert sorted(publicas) == sorted(foto[c] for c in ("foto_detalle_url", "foto_thumb_url"))
    (original,) = [f["original"] for f in viejas if f["original"]]
    # Con la hora, las tres de una foto se reconocen entre las de otras.
    assert all(re.fullmatch(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d", f["nombre"]) for f in viejas)

    # El paso 4, dos veces: una con cada imagen.
    dichos = {direccion: await reclamo.quita(direccion) for direccion in publicas}
    assert dichos == {
        foto["foto_detalle_url"]: {
            "borra de carta-publico": [reclamo.clave(foto["foto_detalle_url"])]
        },
        foto["foto_thumb_url"]: {
            "la quité del logo de": ["El Ajeno"],
            "borra de carta-publico": [reclamo.clave(foto["foto_thumb_url"])],
        },
    }
    await reclamo.sesion.refresh(ajeno)
    assert ajeno.logo_url is None
    for dicho in dichos.values():
        reclamo.borra_lo_dicho(dicho)
    reclamo.borra("privado", original)  # la que se apuntó en el paso 2
    assert reclamo.quedan() == 0


async def test_un_logo_con_una_foto_que_ningun_renglon_nombra(
    reclamo: Reclamo, restaurante: Restaurante
) -> None:
    """Cuando el platillo la dejó hace más de 35 días y sólo el logo la conserva."""
    clave = f"platillos/{restaurante.id}/{'ab' * 16}-960x720.webp"
    restaurante.logo_url = f"{URL_FOTOS_PRUEBAS}/{clave}?v=2"
    await reclamo.sesion.commit()
    assert await reclamo.quita(f"{URL_FOTOS_PRUEBAS}/{clave}") == {
        "la quité del logo de": [restaurante.nombre],
        "borra de carta-publico": [clave],
    }


async def test_un_logo_de_otro_sitio_y_una_descripcion(
    cliente: AsyncClient,
    reclamo: Reclamo,
    fabrica_restaurante: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
    restaurante: Restaurante,
) -> None:
    # Con el mismo logo y nadie lo reclamó: no sale en la lista ni se toca.
    otro: Restaurante = await fabrica_restaurante(logo_url="https://ejemplo.mx/logo.png")
    restaurante.logo_url = "https://ejemplo.mx/logo.png"
    categoria: CategoriaMenu = await fabrica_categoria(restaurante)
    for nombre in ("Mole", "Pozole"):  # con el mismo texto
        await fabrica_platillo(restaurante, categoria, nombre=nombre, descripcion="Receta 'propia'")
    await reclamo.sesion.commit()
    filas = await reclamo.lista()
    (logo,) = [f for f in filas if f["que"] == "logo"]
    assert logo["restaurante"] == restaurante.nombre
    assert logo["grande"] == "https://ejemplo.mx/logo.png"
    (mole,) = [f for f in filas if f["nombre"] == "Mole"]

    quitar_logo = _sentencia(4, "UPDATE restaurante ", código=logo["codigo"])
    assert await reclamo.pega(quitar_logo) == [{"nombre": restaurante.nombre}]
    quitar_texto = _sentencia(4, "UPDATE platillo SET descripcion", código=mole["codigo"])
    assert await reclamo.pega(quitar_texto) == [{"nombre": "Mole"}]
    for fila in (otro, restaurante):
        await reclamo.sesion.refresh(fila)
    assert restaurante.logo_url is None and otro.logo_url == "https://ejemplo.mx/logo.png"
    menu = await _menu(cliente, restaurante)
    assert menu["Mole"]["descripcion"] is None
    assert menu["Pozole"]["descripcion"] == "Receta 'propia'"

    # Repetidas, ya con otro logo y otro texto, no tocan nada.
    restaurante.logo_url = "https://ejemplo.mx/nuevo.png"
    nuevo = await reclamo.sesion.get_one(Platillo, UUID(menu["Mole"]["id"]))
    nuevo.descripcion = "Otra"
    await reclamo.sesion.commit()
    assert await reclamo.pega(quitar_logo) == await reclamo.pega(quitar_texto) == []
    # Y con los de antes, que es lo que trae una copia restaurada, el mismo código vuelve a servir.
    restaurante.logo_url = "https://ejemplo.mx/logo.png"
    nuevo.descripcion = "Receta 'propia'"
    await reclamo.sesion.commit()
    assert await reclamo.pega(quitar_logo) and await reclamo.pega(quitar_texto)


async def test_una_direccion_mal_copiada_no_quita_nada_y_lo_dice(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
    cabecera_operador: dict[str, str],
) -> None:
    """Con «listo» o con la mitad quitada, el paso 5 borraría un archivo que el menú todavía usa."""
    assert (
        await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    ).status_code == 200
    (foto,) = [f for f in await reclamo.lista() if f["que"] == "platillo"]
    ajeno: Restaurante = await fabrica_restaurante(logo_url=foto["grande"])
    antes = await reclamo.lista()
    for mala in (
        foto["grande"][:-1],
        foto["grande"].replace("-800x600", ""),
        foto["grande"].replace(str(platillo.restaurante_id), str(ajeno.id)),
        foto["grande"] + " ",
        foto["original"],
        "https://ejemplo.mx/foto.webp",
        "",
    ):
        assert await reclamo.quita(mala) == {
            "no quité nada": ["esa dirección no está en la lista del paso 2"]
        }, mala
    assert await reclamo.lista() == antes
    assert await reclamo.sesion.scalar(select(func.count()).select_from(FotoPorBorrar)) == 0


@pytest.mark.parametrize(
    ("antes", "despues"),
    [(" ", ""), ("\n", ""), ('"', ""), ("<", ""), ("", "?v=2"), ("", "#x"), ("", "?v=2 ")],
)
async def test_con_algo_de_mas_en_la_direccion_quita_la_foto_entera(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
    cabecera_operador: dict[str, str],
    antes: str,
    despues: str,
) -> None:
    """Si el platillo se busca de una forma y el logo de otra, la quita sólo del logo y manda a borrar
    un archivo que el menú todavía usa."""
    assert (
        await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    ).status_code == 200
    (foto,) = [f for f in await reclamo.lista() if f["que"] == "platillo"]
    await fabrica_restaurante(nombre="El Ajeno", logo_url=foto["grande"])
    await reclamo.sesion.commit()
    dicho = await reclamo.quita(antes + foto["grande"] + despues)
    assert dicho["la quité del platillo"] == [platillo.nombre]
    assert dicho["la quité del logo de"] == ["El Ajeno"]
    assert len(dicho["borra de carta-publico"]) == 2
    sin_esquema = foto["chica"].removeprefix("https://")
    assert (await reclamo.quita(sin_esquema)).keys() == {
        *("borra de carta-publico", "borra de carta-privado")
    }


async def test_con_la_de_otro_platillo_contesta_su_nombre_y_se_puede_regresar(
    cliente: AsyncClient,
    reclamo: Reclamo,
    platillo: Platillo,
    cabecera_operador: dict[str, str],
) -> None:
    """Eso no lo puede notar la sentencia: lo nota quien lee, y el original sigue ahí."""
    assert (
        await _subir(cliente, platillo.id, img.jpeg(800, 600), cabecera_operador)
    ).status_code == 200
    (foto,) = [f for f in await reclamo.lista() if f["que"] == "platillo"]
    dicho = await reclamo.quita(foto["grande"])
    assert dicho["la quité del platillo"] == [platillo.nombre]
    (original,) = dicho["borra de carta-privado"]
    copia = (reclamo.almacen.raiz / "privado" / original).read_bytes()
    assert (await _subir(cliente, platillo.id, copia, cabecera_operador)).status_code == 200
    assert [f for f in await reclamo.lista() if f["que"] == "platillo"] == [foto]


async def test_como_encontrar_el_restaurante_y_abrir_su_menu(
    reclamo: Reclamo, fabrica_restaurante: Fabrica, fabrica_mesa: Fabrica, mesa: Mesa
) -> None:
    await fabrica_mesa(reclamo.restaurante, numero=99, activa=False)
    sin_mesas: Restaurante = await fabrica_restaurante()
    filas = {f["slug"]: f for f in await reclamo.pega(_sentencia(2, "SELECT nombre, slug"))}
    suyo = reclamo.restaurante
    assert filas[suyo.slug] == {
        "nombre": suyo.nombre,
        "slug": suyo.slug,
        "id": str(suyo.id),
        "menu": f"https://carta.cooking/m/{mesa.codigo_publico}",
    }
    assert filas[sin_mesas.slug]["menu"] is None


def test_lo_que_la_guia_cita_existe() -> None:
    guia = _guia()
    assert f"Se borran solas a los {PLAZO_DIAS} días" in guia
    assert f"para que Carta los borre a los {PLAZO_DIAS} días" in guia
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
    assert "entre el día 10 y el 15 hábil" in guia
    # Con cuántos se cierra la cuenta lo dice el Anexo 2, y la guía lo repite tres veces.
    ((meses, cuantos),) = re.findall(
        r"en (\d+) meses recibimos (\w+) reclamos válidos por cosas que subió el mismo restaurante, "
        r"cerramos su cuenta",
        anexo,
    )
    assert f"### Paso 8. {cuantos.capitalize()} en {meses} meses" in guia
    assert f"**Con {cuantos} se cierra su cuenta,**" in _paso(8)
    assert f"de los últimos {meses} meses; con {cuantos} cerramos la cuenta" in _paso(6)
    # Con los textos apagados, lo que el restaurante tiene que contestar se copia de su sitio.
    assert f"«{textos_legales.FRASES['correo_de_respuesta']}»" in _paso(6)
    assert len(re.findall(r"^\d\. ", anexo.split("### Si quitamos")[0], re.M)) == 5
    assert len(re.findall(r"^- ", _paso(1), re.M)) == 5


def test_la_guia_nunca_pide_pegar_en_sql_algo_del_reclamo() -> None:
    """Con un apóstrofo, lo que escribió otra persona cambiaría la sentencia (T-4.108)."""
    assert not re.findall(r"'<[^>]+>'", _paso(2))
    # La dirección de una foto la hizo Carta. Un logo o un texto los escribió alguien: su código.
    assert set(re.findall(r"'<[^>]+>'", _paso(4))) == {"'<dirección>'", "'<código>'"}
    assert "**Nunca pegues ahí algo que venga del correo.**" in _paso(2)
    assert "**no lo del correo**" in _paso(4)
