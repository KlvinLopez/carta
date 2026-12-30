"""T-4.141 · dos peticiones del mismo intento a la vez, con **conexiones de verdad**: un platillo, una categoría o
una carta.

Las dos pasan la búsqueda de antes del candado, porque ninguna ve lo que la otra no ha confirmado: la segunda tiene
que volver a buscar con la fila del restaurante tomada. En la carta hay un tramo más: las dos suben y guardan su
archivo antes de llegar ahí, y sólo puede quedar el de la fila. Sin esperas fijas: `tests/carreras_pruebas.py`.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.db.models import (
    CategoriaMenu,
    ClaveIdempotencia,
    ImportacionMenu,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import importaciones, menu
from app.services.assets import AlmacenLocal, ErrorAlmacen
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import PLAZO, corre, espera_a, sin_confirmar, terminan
from tests.unit.test_importacion import MENUS

Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]
UNA, OTRA = "intento-uno", "intento-dos"
CARTA = (MENUS / "la-ceiba.pdf").read_bytes()
COSAS = ("platillo", "categoria", "carta")
MODELOS: dict[str, Any] = {
    "platillo": Platillo,
    "categoria": CategoriaMenu,
    "carta": ImportacionMenu,
}


@dataclass
class Escena:
    motor: AsyncEngine
    fabrica: async_sessionmaker[AsyncSession]
    rid: UUID
    lupe: UUID
    almacen: AlmacenLocal

    def pide(self, que: str, clave: str | None, **datos: Any) -> Que:
        if que == "platillo":
            cuerpo = {"nombre": "Gringa", "precio": 60, **datos}
            return lambda s: menu.dar_de_alta_platillo(s, self.rid, cuerpo, clave=clave)
        if que == "categoria":
            nombre = datos.get("nombre", "Postres")
            return lambda s: menu.dar_de_alta_categoria(s, self.rid, nombre, clave=clave)
        return lambda s: importaciones.dar_de_alta(
            s, self.lupe, self.rid, CARTA, self.almacen, clave=clave
        )

    async def ids(self, que: str) -> list[UUID]:
        modelo = MODELOS[que]
        async with self.fabrica() as s:
            return list(await s.scalars(select(modelo.id).where(modelo.restaurante_id == self.rid)))

    async def archivos(self) -> tuple[list[str], list[str]]:
        """Los que hay en el almacén, y los que nombra alguna fila."""
        raiz = self.almacen.raiz / "privado"
        hay = [str(a.relative_to(raiz)) for a in raiz.rglob("*") if a.is_file()]
        async with self.fabrica() as s:
            nombrados = await s.scalars(
                select(ImportacionMenu.archivo_url).where(
                    ImportacionMenu.restaurante_id == self.rid
                )
            )
            return sorted(hay), sorted(nombrados)


def _id(alta: Any) -> UUID:
    creado: UUID = (alta.importacion if isinstance(alta, importaciones.Alta) else alta.creado).id
    return creado


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine, tmp_path: Path) -> AsyncIterator[Escena]:
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    marca = uuid4().hex[:12]
    async with fabrica() as s:
        r = Restaurante(nombre="La Ceiba", slug=f"una-vez-menu-{marca}")
        lupe = Usuario(firebase_uid=f"una-vez-menu-{marca}", provider="google")
        s.add_all([r, lupe])
        await s.flush()
        s.add(
            OperadorRestaurante(
                usuario_id=lupe.id, restaurante_id=r.id, rol=RolOperador.propietario
            )
        )
        await s.commit()
    e = Escena(motor_pruebas, fabrica, r.id, lupe.id, AlmacenLocal(tmp_path / "subidas"))
    try:
        yield e
    finally:
        async with fabrica() as s:
            async with borrado_fisico(s):
                for tabla in ("platillo", "importacion_menu", "categoria_menu"):
                    await s.execute(
                        text(f"DELETE FROM {tabla} WHERE restaurante_id = :r"), {"r": e.rid}
                    )
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": e.rid})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": e.lupe})
            await s.execute(
                delete(ClaveIdempotencia).where(ClaveIdempotencia.ambito.like(f"%:{e.rid}"))
            )
            await s.commit()


async def _a_la_vez(e: Escena, parche: pytest.MonkeyPatch, primera: Que, segunda: Que) -> list[Any]:
    """`primera`, con todo escrito y sin confirmar, y `segunda` esperando su fila."""
    async with sin_confirmar(e, parche, primera) as una:
        async with corre(e, segunda) as otra:
            await espera_a(e, otra.c, una.c)
            una.seguir.set()
            return await terminan(una, otra)


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_dos_a_la_vez_con_la_misma_clave_son_una(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    pide = escena.pide(que, UNA)
    una, otra = await _a_la_vez(escena, monkeypatch, pide, pide)
    assert not isinstance(otra, ErrorCarta), otra
    assert (una.repetida, otra.repetida) == (False, True)
    assert await escena.ids(que) == [_id(una)] == [_id(otra)]
    hay, nombrados = await escena.archivos()
    assert hay == nombrados and len(hay) == (1 if que == "carta" else 0)


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", ["platillo", "carta"])
async def test_con_claves_distintas_son_dos(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    """El control de la prueba de arriba: lo que evita el doble es la clave, no el candado."""
    una, otra = await _a_la_vez(escena, monkeypatch, escena.pide(que, UNA), escena.pide(que, OTRA))
    assert (una.repetida, otra.repetida) == (False, False)
    assert sorted(await escena.ids(que)) == sorted([_id(una), _id(otra)])
    hay, nombrados = await escena.archivos()
    assert hay == nombrados and len(hay) == (2 if que == "carta" else 0)


@pytest.mark.ac("AC-16.1")
async def test_la_categoria_de_otro_intento_si_es_un_409(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.exc import IntegrityError

    async def rechazada(s: AsyncSession) -> str:
        try:
            await escena.pide("categoria", OTRA)(s)
        except IntegrityError:  # la ruta lo contesta 409 (`manejar_integridad`)
            await s.rollback()
            return "409"
        return "la creó"

    una, otra = await _a_la_vez(escena, monkeypatch, escena.pide("categoria", UNA), rechazada)
    assert (una.repetida, otra) == (False, "409")
    assert await escena.ids("categoria") == [_id(una)]


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_si_la_primera_no_llego_a_confirmar_la_segunda_crea(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    pide = escena.pide(que, UNA)
    async with sin_confirmar(escena, monkeypatch, pide) as una:
        async with corre(escena, pide) as otra:
            await espera_a(escena, otra.c, una.c)
            una.tarea.cancel()  # el worker se fue: la base deshace lo suyo al cerrar la conexión
            await una.c.s.rollback()
            [alta] = await terminan(otra)
    assert not alta.repetida
    assert await escena.ids(que) == [_id(alta)]


@pytest.mark.ac("AC-16.1")
async def test_un_rechazo_espera_a_saber_si_ya_se_creo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La segunda lleva una categoría que no existe. Dicho antes de tiempo, ese 404 sería «no se hizo» de un platillo
    que un instante después está en la carta."""
    una, otra = await _a_la_vez(
        escena,
        monkeypatch,
        escena.pide("platillo", UNA),
        escena.pide("platillo", UNA, categoria_id=uuid4()),
    )
    assert not isinstance(otra, ErrorCarta), otra
    assert (otra.repetida, _id(otra)) == (True, _id(una))


@pytest.mark.ac("AC-25.1")
async def test_si_la_primera_carta_llena_el_cupo_la_segunda_no_recibe_un_no(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(importaciones, "MAX_EN_CURSO", 1)
    pide = escena.pide("carta", UNA)
    una, otra = await _a_la_vez(escena, monkeypatch, pide, pide)
    assert not isinstance(otra, ErrorCarta), otra
    assert (una.repetida, otra.repetida) == (False, True)
    async with escena.fabrica() as s:
        with pytest.raises(ErrorCarta) as lleno:  # el cupo sí estaba lleno
            await escena.pide("carta", OTRA)(s)
    assert lleno.value.codigo == "IMPORTACION_EN_CURSO"
    hay, nombrados = await escena.archivos()
    assert hay == nombrados and len(hay) == 1


@pytest.mark.ac("AC-25.1")
async def test_si_la_primera_sigue_guardando_el_archivo_crea_la_segunda(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La que llegó primero va lenta: la segunda la rebasa y crea la importación. Cuando la primera termina de subir,
    encuentra la de la otra, borra sólo su archivo y contesta lo mismo."""
    guardar = escena.almacen.guardar_privado
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lenta(clave: str, datos: bytes, tipo_mime: str) -> None:
        monkeypatch.setattr(escena.almacen, "guardar_privado", guardar)
        dentro.set()
        await seguir.wait()
        await guardar(clave, datos, tipo_mime)

    monkeypatch.setattr(escena.almacen, "guardar_privado", lenta)
    pide = escena.pide("carta", UNA)
    async with corre(escena, pide) as primera:
        try:
            await asyncio.wait_for(dentro.wait(), PLAZO)
            async with corre(escena, pide) as segunda:
                [creada] = await terminan(segunda)
        finally:
            seguir.set()
        [tarde] = await terminan(primera)
    assert (creada.repetida, tarde.repetida) == (False, True)
    assert await escena.ids("carta") == [_id(creada)] == [_id(tarde)]
    hay, nombrados = await escena.archivos()
    assert hay == nombrados and len(hay) == 1


@pytest.mark.ac("AC-25.1")
async def test_si_el_almacen_no_deja_borrar_el_repetido_el_registro_dice_cual_es(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Límite aceptado: ese archivo se queda y ninguna fila lo nombra. La repetición contesta igual, y la línea del
    registro lleva su clave, que es lo único que dice que existe."""

    async def no_deja(_: str) -> None:
        raise ErrorAlmacen("caído")

    pide = escena.pide("carta", UNA)
    async with escena.fabrica() as s:
        una = await pide(s)
    monkeypatch.setattr(escena.almacen, "borrar_privado", no_deja)
    async with escena.fabrica() as s:
        otra = await pide(s)
    assert (otra.repetida, _id(otra)) == (True, _id(una))
    hay, nombrados = await escena.archivos()
    [sobra] = set(hay) - set(nombrados)
    [linea] = [r.getMessage() for r in caplog.records if "huérfano" in r.getMessage()]
    assert sobra in linea and "ErrorAlmacen" in linea


@pytest.mark.ac("AC-16.1")
@pytest.mark.parametrize("que", ["platillo", "categoria"])
async def test_si_el_restaurante_se_da_de_baja_mientras_espera_no_crea(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    async def cierra(s: AsyncSession) -> None:
        await s.execute(
            update(Restaurante).where(Restaurante.id == escena.rid).values(activo=False)
        )
        await s.commit()

    _, otra = await _a_la_vez(escena, monkeypatch, cierra, escena.pide(que, UNA))
    assert isinstance(otra, ErrorCarta) and (otra.http, otra.codigo) == (
        404,
        "RECURSO_NO_ENCONTRADO",
    )
    assert await escena.ids(que) == []
