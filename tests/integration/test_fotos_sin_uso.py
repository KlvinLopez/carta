"""T-4.44: los archivos de fotos que ya nadie usa se borran 35 días después (03 §2.8 y §7, C6).

Lo que un dueño notaría es que desaparezca una foto que se ve, y no se deshace: casi todo lo de
abajo es una forma de llegar a eso. Con datos **confirmados** y conexiones de verdad, porque el
trabajo corre en otro worker; el almacén es el local, y sus dobles se detienen o fallan donde cada
prueba lo pide, sin esperas fijas.

Los archivos «viejos» se envejecen por fuera (`_envejecer`): la fila y la fecha del archivo.
"""

from __future__ import annotations

import ast
import asyncio
import contextlib
import os
import re
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import boto3
import pytest
from moto.server import ThreadedMotoServer
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import AsyncAdaptedQueuePool, NullPool

from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db.models import (
    FotoPorBorrar,
    ImportacionMenu,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    TipoImagen,
    Usuario,
)
from app.schemas.importacion import ResultadoImportacion
from app.schemas.menu import PlatilloCambios, PlatilloCrear
from app.services import assets, fotos_sin_uso, importaciones, menu
from app.services import sesion as servicio_sesion
from app.services.assets import AlmacenLocal, AlmacenS3, ErrorAlmacen
from app.services.cache_menu import PurgadorCloudflare, cache_menu
from app.services.fotos_sin_uso import APARTADO, PLAZO, Archivo, Vuelta
from scripts import seed
from tests import imagenes_pruebas as img
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import borrar_restaurante
from tests.conftest import URL_FOTOS_PRUEBAS

ESPERA = 10.0  # sólo se agota si algo se colgó
UNA = img.jpeg(800, 600)
OTRA = img.jpeg(800, 600, calidad=60)
TERCERA = img.jpeg(800, 600, calidad=40)


@pytest.fixture(autouse=True)
def cache_limpia() -> Iterator[None]:
    anterior, cache_menu.purgador = cache_menu.purgador, None
    try:
        yield
    finally:
        cache_menu.cancelar_purgas()
        cache_menu.purgador = anterior
        cache_menu.vaciar()


# ---------------------------------------------------------------------------
# Un restaurante confirmado, su dueño y su almacén
# ---------------------------------------------------------------------------


@dataclass
class Local:
    fabrica: async_sessionmaker[AsyncSession]
    almacen: AlmacenLocal
    rid: UUID
    dueno: UUID
    platillos: list[UUID]

    async def subir(
        self, platillo: UUID, datos: bytes = UNA, almacen: AlmacenLocal | None = None
    ) -> set[Archivo]:
        """Los archivos que quedó nombrando el platillo."""
        async with self.fabrica() as s:
            await assets.poner_foto(
                s, self.dueno, platillo, self.rid, datos, almacen or self.almacen
            )
        return await self.archivos(platillo)

    async def quitar(self, platillo: UUID) -> None:
        async with self.fabrica() as s:
            fila = await s.get(Platillo, platillo)
            assert fila is not None
            await assets.quitar_foto(s, fila)

    async def archivos(self, platillo: UUID) -> set[Archivo]:
        async with self.fabrica() as s:
            fila = await s.get(Platillo, platillo)
            assert fila is not None
            return fotos_sin_uso.archivos_de(fila)

    async def pendientes(self) -> dict[Archivo, FotoPorBorrar]:
        async with self.fabrica() as s:
            filas = await s.scalars(
                select(FotoPorBorrar).where(FotoPorBorrar.restaurante_id == self.rid)
            )
            return {Archivo(f.bucket, f.clave): f for f in filas}  # type: ignore[arg-type]

    def hay(self, archivo: Archivo) -> bool:
        return self.almacen.ruta(*archivo).is_file()

    async def envejecer(self, *, dias: float = 36, archivos: set[Archivo] | None = None) -> None:
        """Como si lo pendiente (y su archivo) fuera de hace `dias`."""
        antes = datetime.now(UTC) - timedelta(days=dias)
        async with self.fabrica() as s:
            await s.execute(
                update(FotoPorBorrar)
                .where(FotoPorBorrar.restaurante_id == self.rid)
                .values(desde=antes)
            )
            await s.commit()
        for archivo in archivos if archivos is not None else await self.pendientes():
            if self.hay(archivo):
                os.utime(self.almacen.ruta(*archivo), (antes.timestamp(),) * 2)

    async def vuelta(
        self, almacen: AlmacenLocal | None = None, *, en: timedelta = timedelta(), **extra: Any
    ) -> Vuelta:
        """Una vuelta del trabajo, `en` más tarde de ahora."""
        return await fotos_sin_uso.borrar_pendientes(
            self.fabrica, almacen or self.almacen, ahora=datetime.now(UTC) + en, **extra
        )


@asynccontextmanager
async def _restaurante(
    fabrica: async_sessionmaker[AsyncSession], almacen: AlmacenLocal
) -> AsyncIterator[Local]:
    async with fabrica() as s:
        restaurante = Restaurante(nombre="Fotos", slug=f"fotos-{uuid4().hex[:12]}")
        dueno = Usuario(firebase_uid=f"uid-fotos-{uuid4().hex[:12]}", provider="google")
        s.add_all([restaurante, dueno])
        await s.flush()
        platillos = [
            Platillo(restaurante_id=restaurante.id, nombre=nombre, precio=50, orden=n)
            for n, nombre in enumerate(("Pastor", "Suadero", "Tripa"), start=1)
        ]
        s.add_all(
            [OperadorRestaurante(usuario_id=dueno.id, restaurante_id=restaurante.id), *platillos]
        )
        await s.commit()
    try:
        yield Local(fabrica, almacen, restaurante.id, dueno.id, [p.id for p in platillos])
    finally:
        async with fabrica() as s, borrado_fisico(s):
            await s.execute(
                text("DELETE FROM importacion_menu WHERE restaurante_id = :r"),
                {"r": restaurante.id},
            )
            await s.commit()
        await borrar_restaurante(fabrica, restaurante.id)
        async with fabrica() as s, borrado_fisico(s):
            await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": dueno.id})
            await s.commit()


@pytest.fixture
def fabrica(motor_pruebas: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(motor_pruebas, expire_on_commit=False)


@pytest.fixture
async def local(
    fabrica: async_sessionmaker[AsyncSession], almacen: AlmacenLocal
) -> AsyncIterator[Local]:
    async with _restaurante(fabrica, almacen) as escena:
        yield escena


@pytest.fixture
async def otro(
    fabrica: async_sessionmaker[AsyncSession], almacen: AlmacenLocal
) -> AsyncIterator[Local]:
    async with _restaurante(fabrica, almacen) as escena:
        yield escena


@dataclass
class _Almacen(AlmacenLocal):
    """El local, con lo que cada prueba le pone en medio. `pasos` es lo que se le pidió."""

    de: AlmacenLocal
    antes: Callable[[str, Archivo], Any] | None = None  # puede esperar o lanzar
    despues: Callable[[str, Archivo], Any] | None = None
    pasos: list[tuple[str, Archivo]] = field(default_factory=list)

    def __post_init__(self) -> None:
        AlmacenLocal.__init__(self, self.de.raiz, URL_FOTOS_PRUEBAS)

    async def _con(self, paso: str, bucket: Any, clave: str, hacer: Callable[[], Any]) -> Any:
        archivo = Archivo(bucket, clave)
        self.pasos.append((paso, archivo))
        if self.antes is not None:
            await self.antes(paso, archivo)
        resultado = await hacer()
        if self.despues is not None:
            await self.despues(paso, archivo)
        return resultado

    async def _guardar(self, bucket: str, clave: str, datos: bytes) -> None:
        real = super()._guardar
        await self._con("guardar", bucket, clave, lambda: real(bucket, clave, datos))

    async def _borrar(self, bucket: str, clave: str) -> None:
        real = super()._borrar
        await self._con("borrar", bucket, clave, lambda: real(bucket, clave))

    async def modificado_en(self, bucket: Any, clave: str) -> datetime | None:
        real = super().modificado_en
        fecha: datetime | None = await self._con(
            "fecha", bucket, clave, lambda: real(bucket, clave)
        )
        return fecha

    def hizo(self, paso: str) -> list[Archivo]:
        return [archivo for que, archivo in self.pasos if que == paso]


@dataclass
class Compuerta:
    """Detiene al primero que llegue a `paso`, hasta `abrir`."""

    paso: str
    llego: asyncio.Event = field(default_factory=asyncio.Event)
    abierta: asyncio.Event = field(default_factory=asyncio.Event)
    archivo: Archivo | None = None

    async def __call__(self, paso: str, archivo: Archivo) -> None:
        if paso == self.paso and self.archivo is None:
            self.archivo = archivo
            self.llego.set()
            await self.abierta.wait()

    async def esperar(self) -> Archivo:
        await asyncio.wait_for(self.llego.wait(), ESPERA)
        assert self.archivo is not None
        return self.archivo


# ===========================================================================
# 1 · Qué deja pendiente cada cambio
# ===========================================================================


@pytest.mark.ac("AC-17.2")
async def test_subir_no_deja_nada_pendiente_y_cambiar_deja_la_anterior(local: Local) -> None:
    pastor = local.platillos[0]
    primera = await local.subir(pastor)
    assert {a.bucket for a in primera} == {"publico", "privado"} and len(primera) == 3
    assert await local.pendientes() == {}
    segunda = await local.subir(pastor, OTRA)
    assert set(await local.pendientes()) == primera
    assert not primera & segunda and all(local.hay(a) for a in primera | segunda)


@pytest.mark.ac("AC-17.2")
async def test_quitar_la_foto_deja_pendientes_los_tres_archivos(local: Local) -> None:
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    pendientes = await local.pendientes()
    assert set(pendientes) == suya and all(local.hay(a) for a in suya)
    assert all(f.borrando_desde is None for f in pendientes.values())
    await local.quitar(pastor)  # sin foto: nada que anotar
    assert set(await local.pendientes()) == suya


async def test_dar_de_baja_el_platillo_no_deja_nada_pendiente(local: Local) -> None:
    """Sus fotos se quedan: se puede reactivar."""
    pastor = local.platillos[0]
    await local.subir(pastor)
    async with local.fabrica() as s:
        fila = await s.get(Platillo, pastor)
        assert fila is not None
        await menu.desactivar_platillo(s, fila)
    assert await local.pendientes() == {}


@pytest.mark.ac("AC-17.3")
async def test_una_subida_que_falla_a_medias_queda_anotada(local: Local) -> None:
    """R2 guarda dos piezas y rechaza la tercera: ninguna la nombra nadie."""

    async def rechaza(paso: str, archivo: Archivo) -> None:
        if paso == "guardar" and archivo.bucket == "privado":
            raise ErrorAlmacen("ConnectTimeout")

    with pytest.raises(ErrorCarta) as error:
        await local.subir(local.platillos[0], almacen=_Almacen(local.almacen, antes=rechaza))
    assert error.value.codigo == "ALMACEN_NO_DISPONIBLE"
    pendientes = await local.pendientes()
    assert len(pendientes) == 3 and await local.archivos(local.platillos[0]) == set()
    await local.envejecer()
    await local.vuelta()
    assert await local.pendientes() == {} and not any(local.hay(a) for a in pendientes)


async def test_lo_que_se_va_a_guardar_se_anota_antes_de_guardarlo(local: Local) -> None:
    """Si el proceso muere con la subida a medias, el archivo ya está en el libro."""
    faltaban: list[Archivo] = []

    async def mira(paso: str, archivo: Archivo) -> None:
        if archivo not in await local.pendientes():
            faltaban.append(archivo)

    await local.subir(local.platillos[0], almacen=_Almacen(local.almacen, antes=mira))
    assert faltaban == [] and await local.pendientes() == {}


async def test_si_la_transaccion_del_platillo_falla_no_se_anota_lo_que_sigue_usando(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Anotar y cambiar el platillo son una sola cosa: o las dos o ninguna."""
    pastor = local.platillos[0]
    primera = await local.subir(pastor)

    async def se_cae(*_: Any) -> None:
        raise RuntimeError("la base se fue")

    monkeypatch.setattr(menu, "confirmar", se_cae)
    with pytest.raises(RuntimeError):
        await local.quitar(pastor)
    assert await local.pendientes() == {}
    with pytest.raises(RuntimeError):
        await local.subir(pastor, OTRA)
    assert await local.archivos(pastor) == primera
    assert not primera & set(await local.pendientes()) and len(await local.pendientes()) == 3


async def test_dos_cambios_de_foto_a_la_vez_no_pierden_ninguna(local: Local) -> None:
    """Las dos subidas leyeron el platillo sin foto. La que confirma después deja la de la otra."""
    pastor = local.platillos[0]
    compuerta = Compuerta("guardar")
    lenta = asyncio.create_task(
        local.subir(pastor, UNA, _Almacen(local.almacen, despues=compuerta))
    )
    await compuerta.esperar()
    rapida = await local.subir(pastor, OTRA)
    compuerta.abierta.set()
    quedo = await asyncio.wait_for(lenta, ESPERA)
    assert quedo != rapida and set(await local.pendientes()) == rapida


async def test_quien_quita_la_foto_deja_pendiente_la_que_hay_en_ese_momento(local: Local) -> None:
    """Otra persona la está cambiando y aún no confirma. Quien la quita ya había leído la de antes:
    espera, y anota la que quedó."""
    pastor = local.platillos[0]
    vieja = await local.subir(pastor)
    nueva = Archivo("publico", f"platillos/{local.rid}/la-nueva.webp")
    async with local.fabrica() as s:
        fila = await s.get(Platillo, pastor, with_for_update=True)
        assert fila is not None
        await fotos_sin_uso.cambiar_de_archivos(s, local.rid, deja=vieja, usa={nueva})
        fila.foto_url = fila.foto_thumb_url = fila.foto_detalle_url = local.almacen.url_publica(
            nueva.clave
        )
        fila.foto_original_url = None
        await s.flush()
        quitar = asyncio.create_task(local.quitar(pastor))
        await _alguien_espera_un_candado(local.fabrica.kw["bind"], "platillo")
        await s.commit()
    await asyncio.wait_for(quitar, ESPERA)
    assert await local.archivos(pastor) == set()
    assert set(await local.pendientes()) == vieja | {nueva}


# ===========================================================================
# 2 · Cuándo se borra
# ===========================================================================


async def test_dentro_del_plazo_no_se_borra_y_pasado_si(local: Local) -> None:
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    casi = await local.vuelta(en=PLAZO - timedelta(minutes=5))
    assert casi == Vuelta() and all(local.hay(a) for a in suya)
    paso = await local.vuelta(en=PLAZO + timedelta(minutes=5))
    assert set(paso.borrados) == suya and not any(local.hay(a) for a in suya)
    assert await local.pendientes() == {}


def test_el_plazo_es_mas_largo_que_el_respaldo_mas_viejo() -> None:
    """De donde el plazo de los respaldos vive de verdad. Si alguien lo sube, aquí se entera de que
    un respaldo nombraría fotos que ya no están."""
    lugares = {
        "deploy/respaldo/respaldar.sh": r'^RESPALDO_DIAS="\$\{RESPALDO_DIAS:-(\d+)\}"$',
        "deploy/vps/docker-compose.yml": r"^\s+RESPALDO_DIAS: \$\{RESPALDO_DIAS:-(\d+)\}$",
        "deploy/railway/README.md": r"^\s*RESPALDO_DIAS=(\d+)$",
    }
    for archivo, patron in lugares.items():
        dias = re.findall(patron, (RAIZ / archivo).read_text(encoding="utf-8"), re.M)
        assert dias, f"{archivo} ya no dice cuánto duran los respaldos"
        assert fotos_sin_uso.PLAZO_DIAS >= max(map(int, dias)) + 5, archivo
    assert timedelta(days=fotos_sin_uso.PLAZO_DIAS) == PLAZO


async def test_lo_que_dejan_de_usar_otra_vez_empieza_a_contar_de_nuevo(local: Local) -> None:
    """La comparten dos: el primero la dejó hace 36 días y el segundo, hoy."""
    pastor, suadero, _ = local.platillos
    una, otra = await local.subir(pastor), await local.subir(suadero)
    await local.quitar(pastor)
    await local.envejecer(archivos=una | otra)
    await local.quitar(suadero)
    assert set((await local.vuelta()).borrados) == _de(una, "privado")  # sólo el original suyo
    assert all(local.hay(a) for a in otra) and set(await local.pendientes()) == otra


# ===========================================================================
# 3 · Ninguna foto a la vista desaparece: todo camino por el que un platillo nombra una clave
# ===========================================================================


def _de(archivos: set[Archivo], bucket: str) -> set[Archivo]:
    return {a for a in archivos if a.bucket == bucket}


@pytest.mark.ac("AC-17.2")
async def test_volver_a_subir_la_misma_la_saca_del_libro(local: Local) -> None:
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()
    assert await local.subir(pastor) == suya and await local.pendientes() == {}
    assert await local.vuelta(en=PLAZO * 2) == Vuelta() and all(local.hay(a) for a in suya)


async def test_la_que_comparten_dos_platillos_se_queda_mientras_uno_la_use(local: Local) -> None:
    pastor, suadero, _ = local.platillos
    una, otra = await local.subir(pastor), await local.subir(suadero)
    assert _de(una, "publico") == _de(otra, "publico")  # las variantes; el original es de cada uno
    await local.quitar(pastor)
    await local.envejecer(archivos=una | otra)
    vuelta = await local.vuelta()
    assert set(vuelta.borrados) == _de(una, "privado") and vuelta.en_uso == 2
    assert all(local.hay(a) for a in otra) and await local.pendientes() == {}
    # Y cuando el segundo la deja, se anota otra vez y ahora sí se va.
    await local.quitar(suadero)
    await local.envejecer(archivos=otra)
    assert set((await local.vuelta()).borrados) == otra


async def test_la_de_un_platillo_de_baja_se_queda_y_al_reactivarlo_se_ve(local: Local) -> None:
    pastor, suadero, _ = local.platillos
    suya = await local.subir(pastor) | await local.subir(suadero)
    async with local.fabrica() as s:
        fila = await s.get(Platillo, pastor)
        assert fila is not None
        await menu.desactivar_platillo(s, fila)
    await local.quitar(suadero)
    await local.envejecer(archivos=suya)
    await local.vuelta()
    async with local.fabrica() as s:
        fila = await s.get(Platillo, pastor)
        assert fila is not None
        await menu.cambiar_platillo(s, fila, {"activo": True})
    assert all(local.hay(a) for a in await local.archivos(pastor))


COLUMNAS = ("foto_url", "foto_thumb_url", "foto_detalle_url", "foto_original_url")


@pytest.mark.parametrize("columna", COLUMNAS)
async def test_basta_con_que_la_nombre_una_columna(local: Local, columna: str) -> None:
    """También la dirección que guardó otro dominio: se busca la clave, no la dirección entera."""
    pastor, suadero, _ = local.platillos
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    una = min(_de(suya, "privado" if columna == "foto_original_url" else "publico"))
    dentro = una.clave if una.bucket == "privado" else f"https://fotos.de.antes/{una.clave}"
    async with local.fabrica() as s:
        await s.execute(update(Platillo).where(Platillo.id == suadero).values({columna: dentro}))
        await s.commit()
    await local.envejecer()
    vuelta = await local.vuelta()
    assert local.hay(una) and vuelta.en_uso == 1 and set(vuelta.borrados) == suya - {una}


async def test_la_que_el_dueno_puso_de_logo_se_queda(local: Local) -> None:
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    logo = min(_de(suya, "publico"))
    async with local.fabrica() as s:
        await s.execute(
            update(Restaurante)
            .where(Restaurante.id == local.rid)
            .values(logo_url=local.almacen.url_publica(logo.clave))
        )
        await s.commit()
    await local.quitar(pastor)
    await local.envejecer()
    await local.vuelta()
    assert {a for a in suya if local.hay(a)} == {logo}


async def test_confirmar_una_carta_no_toca_las_fotos_ni_el_libro(local: Local) -> None:
    """Los platillos de una carta nacen sin foto: no nombran ninguna clave."""
    pastor, suadero, _ = local.platillos
    suya, pendiente = await local.subir(pastor), await local.subir(suadero, OTRA)
    await local.quitar(suadero)
    async with local.fabrica() as s:
        carta = ImportacionMenu(
            restaurante_id=local.rid,
            solicitado_por=local.dueno,
            archivo_url=f"importaciones/{local.rid}/a.pdf",
            archivo_tipo="application/pdf",
            estado="listo",
            intentos=1,
            resultado={},
        )
        s.add(carta)
        await s.commit()
        uno = {"nombre": "Pastor", "precio": 20, "precio_confianza": "alta"}
        await importaciones.confirmar(
            s,
            local.rid,
            carta.id,
            ResultadoImportacion.model_validate(
                {"categorias": [{"nombre": "Tacos", "orden": 1, "platillos": [uno]}]}
            ),
        )
        nuevos = await s.scalars(
            select(Platillo).where(
                Platillo.restaurante_id == local.rid, Platillo.categoria_id.is_not(None)
            )
        )
        assert [fotos_sin_uso.archivos_de(p) for p in nuevos] == [set()]
    assert set(await local.pendientes()) == pendiente
    await local.envejecer(archivos=suya | pendiente)
    assert set((await local.vuelta()).borrados) == pendiente
    assert all(local.hay(a) for a in suya)


async def test_quien_restaura_un_respaldo_encuentra_las_fotos_de_ese_dia(local: Local) -> None:
    """El respaldo más viejo (30 días) es de cuando el platillo todavía la usaba: se quitó un
    minuto después. Con la base de ese día puesta de vuelta, el archivo sigue ahí."""
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    async with local.fabrica() as s:
        fila = await s.get(Platillo, pastor)
        assert fila is not None
        ese_dia = {c: getattr(fila, c) for c in (*COLUMNAS, "imagen_tipo")}
    await local.quitar(pastor)
    await local.envejecer(dias=30, archivos=suya)
    assert await local.vuelta() == Vuelta()
    async with local.fabrica() as s:
        await s.execute(update(Platillo).where(Platillo.id == pastor).values(ese_dia))
        await s.execute(
            text("DELETE FROM foto_por_borrar WHERE restaurante_id = :r"), {"r": local.rid}
        )
        await s.commit()
    assert await local.archivos(pastor) == suya and all(local.hay(a) for a in suya)
    assert await local.vuelta(en=PLAZO * 2) == Vuelta()


async def test_una_fila_vieja_no_basta_si_el_archivo_se_guardo_hace_poco(local: Local) -> None:
    """La versión de antes no conoce el libro: guarda la foto otra vez, y todavía no la confirma,
    con su fila vencida puesta. Lo mismo al volver a una base restaurada. La fecha del archivo la
    salva, y el plazo cuenta desde ella."""
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()
    ahora = datetime.now(UTC)
    for archivo in suya:
        os.utime(local.almacen.ruta(*archivo), (ahora.timestamp(),) * 2)
    vuelta = await local.vuelta()
    assert (vuelta.borrados, vuelta.recientes) == ([], 3)
    pendientes = await local.pendientes()
    assert all(local.hay(a) for a in suya)
    for fila in pendientes.values():
        assert fila.borrando_desde is None and abs(fila.desde - ahora) < timedelta(seconds=1)


async def test_dos_restaurantes_con_la_misma_foto(local: Local, otro: Local) -> None:
    """El mismo contenido da el mismo nombre en la carpeta de cada quien."""
    suya, ajena = await local.subir(local.platillos[0]), await otro.subir(otro.platillos[0])
    nombres = [{a.clave.rsplit("/", 1)[1] for a in _de(q, "publico")} for q in (suya, ajena)]
    assert nombres[0] == nombres[1] and not suya & ajena
    await local.quitar(local.platillos[0])
    await local.envejecer(archivos=suya | ajena)
    # El otro la nombra, pero en su carpeta: eso no retiene la de éste, ni al revés.
    assert set((await local.vuelta()).borrados) == suya
    assert all(otro.hay(a) for a in ajena) and await otro.archivos(otro.platillos[0]) == ajena


async def test_que_otro_restaurante_la_nombre_no_decide(local: Local, otro: Local) -> None:
    """Sólo cuentan los platillos del restaurante de la clave."""
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    async with otro.fabrica() as s:
        await s.execute(
            update(Platillo)
            .where(Platillo.id == otro.platillos[0])
            .values(foto_url=local.almacen.url_publica(min(_de(suya, "publico")).clave))
        )
        await s.commit()
    await local.envejecer()
    assert set((await local.vuelta()).borrados) == suya


@pytest.mark.parametrize(
    "direccion",
    [
        "https://fotos.pruebas/platillos/{ajeno}/a-400x300.webp",
        "https://fotos.pruebas/respaldos/{rid}/a.webp",
        "https://fotos.pruebas/platillos/{rid}/../../respaldos/a.webp",
        "https://fotos.pruebas/platillos/{rid}/a.webp?x=1",
        "/ilustraciones/tacos.svg",
        "",
    ],
)
def test_una_direccion_que_no_es_una_foto_suya_no_da_ninguna_clave(direccion: str) -> None:
    rid = uuid4()
    url = direccion.format(rid=rid, ajeno=uuid4())
    platillo = Platillo(restaurante_id=rid, foto_url=url, foto_original_url=url)
    assert fotos_sin_uso.archivos_de(platillo) == set()


# ===========================================================================
# 4 · La carrera, en los dos órdenes, con dos workers
# ===========================================================================


@pytest.mark.parametrize("paso", ["fecha", "borrar"])
async def test_el_trabajo_ya_decidio_y_alguien_la_vuelve_a_subir(local: Local, paso: str) -> None:
    """El trabajo apartó la clave y está hablando con R2. Quien sube la misma foto no lo espera: la
    guarda con otro nombre, y el borrado, llegue cuando llegue, no la toca."""
    pastor = local.platillos[0]
    vieja = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()
    compuerta = Compuerta(paso)
    trabajo = asyncio.create_task(local.vuelta(_Almacen(local.almacen, antes=compuerta)))
    apartada = await compuerta.esperar()
    nueva = await asyncio.wait_for(local.subir(pastor), ESPERA)
    assert apartada not in nueva and len(nueva & vieja) == 2  # sólo cambia de nombre la apartada
    compuerta.abierta.set()
    vuelta = await asyncio.wait_for(trabajo, ESPERA)
    assert vuelta.borrados == [apartada] and not local.hay(apartada)
    assert all(local.hay(a) for a in nueva) and await local.archivos(pastor) == nueva
    assert await local.pendientes() == {}
    # Y la siguiente vez ya vuelve a su nombre de siempre; la de nombre prestado queda pendiente.
    assert await local.subir(pastor) == vieja and set(await local.pendientes()) == nueva - vieja


async def test_la_estan_volviendo_a_subir_y_el_trabajo_pasa(local: Local) -> None:
    """El otro orden: anotada otra vez y guardándose en R2. Ya no está vencida."""
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()
    compuerta = Compuerta("guardar")
    subida = asyncio.create_task(local.subir(pastor, UNA, _Almacen(local.almacen, antes=compuerta)))
    await compuerta.esperar()
    assert await asyncio.wait_for(local.vuelta(), ESPERA) == Vuelta()
    compuerta.abierta.set()
    assert await asyncio.wait_for(subida, ESPERA) == suya
    assert all(local.hay(a) for a in suya) and await local.pendientes() == {}


async def test_el_trabajo_no_espera_ni_toca_una_fila_que_alguien_tiene(local: Local) -> None:
    """Con la anotación todavía sin confirmar, la fila se ve vencida: la salta."""
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()
    async with local.fabrica() as s:
        await fotos_sin_uso._anotar(s, local.rid, suya)
        assert await asyncio.wait_for(local.vuelta(), ESPERA) == Vuelta()
        await s.rollback()
    assert set((await local.vuelta()).borrados) == suya


async def test_quien_sube_espera_a_que_el_trabajo_termine_de_decidir(local: Local) -> None:
    """El trabajo tiene la fila y aún no dice qué hará con ella. Quien sube espera ese instante y ve
    lo que decidió."""
    pastor = local.platillos[0]
    vieja = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()
    compuerta = Compuerta("mirar")
    motor = local.fabrica.kw["bind"]

    # `_alguien_lo_nombra` arma la consulta: la compuerta va en la sesión que la corre.
    class Lenta(AsyncSession):
        async def scalar(self, sentencia: Any, *a: Any, **k: Any) -> Any:
            if "strpos" in str(sentencia):
                await compuerta("mirar", min(vieja))
            return await super().scalar(sentencia, *a, **k)

    lenta = async_sessionmaker(motor, class_=Lenta, expire_on_commit=False)
    trabajo = asyncio.create_task(
        fotos_sin_uso.borrar_pendientes(lenta, local.almacen, ahora=datetime.now(UTC))
    )
    await compuerta.esperar()
    subida = asyncio.create_task(local.subir(pastor))
    await _alguien_espera_un_candado(motor)
    assert not subida.done()
    compuerta.abierta.set()
    vuelta, nueva = await asyncio.wait_for(asyncio.gather(trabajo, subida), ESPERA)
    assert not set(vuelta.borrados) & nueva and all(local.hay(a) for a in nueva)


async def _alguien_espera_un_candado(motor: AsyncEngine, tabla: str = "foto_por_borrar") -> None:
    async with asyncio.timeout(ESPERA), motor.connect() as c:
        while not await c.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND wait_event_type = 'Lock' AND query LIKE '%' || :tabla || '%'"
            ),
            {"tabla": tabla},
        ):
            await c.rollback()  # `pg_stat_activity` da la misma foto en toda la transacción
            await asyncio.sleep(0.005)


async def test_dos_workers_no_piden_dos_veces_el_mismo_borrado(local: Local) -> None:
    for n, datos in enumerate((UNA, OTRA, TERCERA)):
        await local.subir(local.platillos[n], datos)
        await local.quitar(local.platillos[n])
    await local.envejecer()
    pendientes = set(await local.pendientes())
    juntos = asyncio.Barrier(2)

    async def a_la_vez(paso: str, _: Archivo) -> None:
        if paso == "fecha":  # cada uno espera a que el otro también tenga el suyo
            with contextlib.suppress(TimeoutError, asyncio.BrokenBarrierError):
                async with asyncio.timeout(1):  # el otro ya acabó con lo suyo: nueve es impar
                    await juntos.wait()

    uno, dos = (_Almacen(local.almacen, antes=a_la_vez) for _ in range(2))
    vueltas = await asyncio.gather(local.vuelta(uno), local.vuelta(dos))
    borrados = uno.hizo("borrar") + dos.hizo("borrar")
    assert len(borrados) == len(set(borrados)) == 9 and set(borrados) == pendientes
    assert all(v.borrados for v in vueltas) and await local.pendientes() == {}


async def test_subir_la_misma_foto_en_dos_platillos_a_la_vez_no_se_abraza(local: Local) -> None:
    """Las mismas filas desde dos transacciones, varias veces: siempre en el mismo orden."""
    for _ in range(3):
        await asyncio.wait_for(
            asyncio.gather(*(local.subir(p) for p in local.platillos)), ESPERA * 2
        )
        await asyncio.wait_for(
            asyncio.gather(*(local.quitar(p) for p in local.platillos)), ESPERA * 2
        )
    assert len(await local.pendientes()) == 5  # dos variantes de los tres y un original cada uno


async def test_lo_recien_guardado_que_ya_estaba_apartado_no_se_confirma(local: Local) -> None:
    """No debería pasar (la reserva es de hace segundos), pero si pasa se pide otra vez en lugar de
    dejar el menú apuntando a un archivo que se va a borrar."""
    pastor = local.platillos[0]

    async def aparta(paso: str, archivo: Archivo) -> None:
        async with local.fabrica() as s:
            await s.execute(update(FotoPorBorrar).values(borrando_desde=func.now()))
            await s.commit()

    with pytest.raises(ErrorCarta) as error:
        await local.subir(pastor, almacen=_Almacen(local.almacen, despues=aparta))
    assert (error.value.codigo, error.value.http) == ("ALMACEN_NO_DISPONIBLE", 503)
    assert await local.archivos(pastor) == set() and len(await local.pendientes()) == 3


# ===========================================================================
# 5 · El proceso muere a la mitad
# ===========================================================================


class _Muere(BaseException):
    """Como un `SIGKILL`: ningún `except Exception` lo ve."""


@pytest.mark.parametrize("cuando", ["antes de borrar en R2", "después de borrar en R2"])
async def test_si_muere_entre_r2_y_la_fila_otra_vuelta_termina(local: Local, cuando: str) -> None:
    pastor = local.platillos[0]
    suya = await local.subir(pastor)
    await local.quitar(pastor)
    await local.envejecer()

    async def muere(paso: str, _: Archivo) -> None:
        if paso == "borrar":
            raise _Muere

    lado = "antes" if cuando.startswith("antes") else "despues"
    with pytest.raises(_Muere):
        await local.vuelta(_Almacen(local.almacen, **{lado: muere}))
    pendientes = await local.pendientes()
    assert set(pendientes) == suya  # ninguna fila se fue
    (apartada,) = (a for a, f in pendientes.items() if f.borrando_desde is not None)
    assert local.hay(apartada) == (lado == "antes")
    # Mientras el apartado vale, nadie la toma y nadie la reusa.
    assert set((await local.vuelta()).borrados) == suya - {apartada}
    assert apartada not in await local.subir(pastor)
    # Vencido, otra vuelta la termina: volver a borrar lo borrado no es error.
    vuelta = await local.vuelta(en=APARTADO + timedelta(seconds=5))
    assert vuelta.borrados == [apartada] and not local.hay(apartada)
    assert await local.pendientes() == {}


async def test_un_proceso_congelado_ya_no_borra_lo_que_aparto(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Entre apartar y borrar pasó más de lo que vale el apartado: otro pudo terminar con ella y
    alguien volver a usarla."""
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()
    reloj = [0.0]
    monkeypatch.setattr(fotos_sin_uso, "_reloj", lambda: reloj[0])

    async def se_congela(paso: str, _: Archivo) -> None:
        if paso == "fecha":
            reloj[0] += APARTADO.total_seconds()

    almacen = _Almacen(local.almacen, antes=se_congela)
    vuelta = await local.vuelta(almacen)
    assert vuelta.fallo and almacen.hizo("borrar") == [] and all(local.hay(a) for a in suya)


def test_el_apartado_dura_mas_que_un_borrado_y_menos_que_la_pausa() -> None:
    """Lo primero, para que un borrado lento no toque una clave que ya se volvió a usar; lo segundo,
    para que lo que falló se retome en la vuelta siguiente. Y toda la vuelta cabe en su mitad."""
    vale = APARTADO.total_seconds()
    assert fotos_sin_uso.PLAZO_ARCHIVO_S > assets.PLAZO_ALMACEN_SEGUNDOS
    assert vale / 2 > fotos_sin_uso.PLAZO_ARCHIVO_S
    assert vale > fotos_sin_uso.PLAZO_VUELTA_S + fotos_sin_uso.PLAZO_ARCHIVO_S
    assert vale < servicio_sesion.INTERVALO_CIERRE_SEGUNDOS


# ===========================================================================
# 6 · R2 caído, lento o que contesta a medias
# ===========================================================================


@pytest.mark.parametrize("paso", ["fecha", "borrar"])
async def test_r2_caido_no_pierde_la_fila_y_se_intenta_una_vez_por_vuelta(
    local: Local, paso: str
) -> None:
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()

    async def caido(que: str, _: Archivo) -> None:
        if que == paso:
            raise ErrorAlmacen("ConnectTimeout")

    almacen = _Almacen(local.almacen, antes=caido)
    vuelta = await local.vuelta(almacen)
    assert vuelta == Vuelta(fallo=True) and len(almacen.hizo(paso)) == 1
    assert set(await local.pendientes()) == suya and all(local.hay(a) for a in suya)
    # Vuelve: en la vuelta siguiente (5 min después) se van todas, también la que falló.
    siguiente = timedelta(seconds=servicio_sesion.INTERVALO_CIERRE_SEGUNDOS)
    assert set((await local.vuelta(en=siguiente)).borrados) == suya


async def test_un_archivo_que_falla_siempre_no_detiene_a_los_demas(local: Local) -> None:
    for n, datos in enumerate((UNA, OTRA)):
        await local.subir(local.platillos[n], datos)
        await local.quitar(local.platillos[n])
    await local.envejecer()
    pendientes = set(await local.pendientes())
    malo = min(pendientes, key=lambda a: a.bucket != "publico")

    async def rechaza(paso: str, archivo: Archivo) -> None:
        if paso == "borrar" and archivo == malo:
            raise ErrorAlmacen("AccessDenied")

    for vuelta in range(3):
        en = timedelta(minutes=5 * vuelta)
        await local.vuelta(_Almacen(local.almacen, antes=rechaza), en=en)
    assert set(await local.pendientes()) == {malo}


async def test_un_error_que_nadie_espera_tampoco_detiene_a_los_demas(local: Local) -> None:
    """Lo que ya se borró en esa vuelta se purga y sale del libro aunque el siguiente reviente."""
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()

    async def revienta(paso: str, archivo: Archivo) -> None:
        if paso == "borrar" and archivo.bucket == "publico" and len(almacen.hizo("borrar")) == 2:
            raise ValueError("clave rara")

    almacen = _Almacen(local.almacen, antes=revienta)
    vuelta = await local.vuelta(almacen)
    assert vuelta.fallo and len(await local.pendientes()) == len(suya) - len(vuelta.borrados)


async def test_un_r2_que_no_contesta_se_corta_y_no_retiene_ninguna_conexion(
    local: Local, url_bd: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Un pool de una sola conexión: si el trabajo la tuviera mientras espera a R2, nadie más
    podría trabajar."""
    await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()
    monkeypatch.setattr(fotos_sin_uso, "PLAZO_ARCHIVO_S", 0.5)
    compuerta = Compuerta("borrar")
    motor = create_async_engine(
        url_bd, poolclass=AsyncAdaptedQueuePool, pool_size=1, max_overflow=0, pool_timeout=2
    )
    try:
        trabajo = asyncio.create_task(
            fotos_sin_uso.borrar_pendientes(
                async_sessionmaker(motor),
                _Almacen(local.almacen, antes=compuerta),
                ahora=datetime.now(UTC),
            )
        )
        await compuerta.esperar()
        assert motor.pool.checkedout() == 0  # type: ignore[attr-defined]
        async with motor.connect() as c:
            assert await c.scalar(text("SELECT 1")) == 1
        vuelta = await asyncio.wait_for(trabajo, ESPERA)
    finally:
        await motor.dispose()
    assert vuelta == Vuelta(fallo=True) and len(await local.pendientes()) == 3


async def test_subir_tampoco_retiene_una_conexion_mientras_guarda(
    local: Local, url_bd: str
) -> None:
    """Anotar antes de guardar no puede costar la conexión que se soltó en la revisión A2."""
    motor = create_async_engine(url_bd, poolclass=AsyncAdaptedQueuePool, pool_size=1)
    compuerta = Compuerta("guardar")
    try:
        async with async_sessionmaker(motor, expire_on_commit=False)() as s:
            subida = asyncio.create_task(
                assets.poner_foto(
                    s,
                    local.dueno,
                    local.platillos[0],
                    local.rid,
                    UNA,
                    _Almacen(local.almacen, antes=compuerta),
                )
            )
            await compuerta.esperar()
            assert motor.pool.checkedout() == 0  # type: ignore[attr-defined]
            compuerta.abierta.set()
            platillo = await asyncio.wait_for(subida, ESPERA)
            assert platillo.imagen_tipo is TipoImagen.foto
    finally:
        await motor.dispose()


async def test_la_vuelta_tiene_tope_de_archivos_y_de_tiempo(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    for n, datos in enumerate((UNA, OTRA)):
        await local.subir(local.platillos[n], datos)
        await local.quitar(local.platillos[n])
    await local.envejecer()
    monkeypatch.setattr(fotos_sin_uso, "MAX_POR_VUELTA", 2)
    assert len((await local.vuelta()).borrados) == 2
    monkeypatch.setattr(fotos_sin_uso, "MAX_POR_VUELTA", 30)
    reloj = [0.0]
    monkeypatch.setattr(fotos_sin_uso, "_reloj", lambda: reloj[0])

    async def tarda(paso: str, _: Archivo) -> None:
        if paso == "borrar":
            reloj[0] += fotos_sin_uso.PLAZO_VUELTA_S / 2 + 1

    assert len((await local.vuelta(_Almacen(local.almacen, despues=tarda))).borrados) == 2
    assert len(await local.pendientes()) == 2


async def test_r2_caido_no_detiene_ni_atrasa_los_demas_pasos(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dentro del trabajo de verdad: el borrado va al final, después de G1; con R2 colgado los demás
    pasos ya corrieron, y la vuelta siguiente empieza a su hora."""
    await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()
    orden: list[str] = []

    class Vigia:
        async def revisar(self) -> None:
            orden.append("g1")

        async def soltar(self) -> None: ...

    async def cuelga(paso: str, _: Archivo) -> None:
        orden.append(paso)
        await asyncio.sleep(3600)

    for paso in ("_cerrar_huerfanas", "_purgar_solicitudes", "_purgar_codigos", "_purgar_lotes"):
        real = getattr(servicio_sesion.TrabajoPeriodico, paso)

        async def anota(self: Any, _real: Any = real, _paso: str = paso) -> Any:
            orden.append(_paso)
            return await _real(self)

        monkeypatch.setattr(servicio_sesion.TrabajoPeriodico, paso, anota)
    monkeypatch.setattr(fotos_sin_uso, "PLAZO_ARCHIVO_S", 0.4)
    trabajo = servicio_sesion.TrabajoPeriodico(
        local.fabrica,
        intervalo=1.0,
        vigilante=Vigia(),  # type: ignore[arg-type]
        almacen=_Almacen(local.almacen, antes=cuelga),
    )
    pausas: list[float] = []
    dormir = asyncio.sleep

    async def espia(segundos: float) -> None:
        if asyncio.current_task() is trabajo._tarea and segundos < 3600:
            pausas.append(segundos)
            segundos = 3600  # con una vuelta basta
        await dormir(segundos)

    monkeypatch.setattr(asyncio, "sleep", espia)
    trabajo.iniciar()
    try:
        async with asyncio.timeout(ESPERA):
            while not pausas:
                await dormir(0.01)
    finally:
        await trabajo.detener()
    assert orden == [
        "_cerrar_huerfanas",
        "_purgar_solicitudes",
        "_purgar_codigos",
        "_purgar_lotes",
        "g1",
        "fecha",
    ]
    assert 0.1 <= pausas[0] <= 0.6  # descontado lo que tardó R2
    assert len(await local.pendientes()) == 3


async def test_si_el_paso_revienta_el_ciclo_sigue(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def revienta(*_: Any, **__: Any) -> None:
        raise RuntimeError("la base se fue")

    monkeypatch.setattr(fotos_sin_uso, "borrar_pendientes", revienta)
    trabajo = servicio_sesion.TrabajoPeriodico(local.fabrica, almacen=local.almacen)
    assert await trabajo.ciclo() >= 0
    assert "falló el borrado de fotos sin uso" in caplog.text


async def test_el_trabajo_usa_el_almacen_de_la_aplicacion(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`app.main` lo arma sin almacén: toma el de `Settings`."""
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()
    monkeypatch.setattr(assets, "_almacen", local.almacen)
    await servicio_sesion.TrabajoPeriodico(local.fabrica).ciclo()
    assert await local.pendientes() == {} and not any(local.hay(a) for a in suya)


# ===========================================================================
# 7 · La purga del borde
# ===========================================================================


class _Purgador(PurgadorCloudflare):
    def __init__(self, sale: bool = True, al_purgar: Callable[[], Any] | None = None) -> None:
        super().__init__("zona", "token")
        self.sale, self.al_purgar, self.pedidas = sale, al_purgar, []  # type: ignore[var-annotated]

    async def purgar(self, urls: Any) -> bool:
        self.pedidas.append(sorted(urls))
        if self.al_purgar is not None:
            await self.al_purgar()
        return self.sale


async def test_las_variantes_borradas_se_purgan_juntas_antes_de_olvidarlas(local: Local) -> None:
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()

    async def ya_no_estan_y_siguen_anotadas() -> None:
        assert not any(local.hay(a) for a in suya) and set(await local.pendientes()) == suya

    cache_menu.purgador = purgador = _Purgador(al_purgar=ya_no_estan_y_siguen_anotadas)
    await local.vuelta()
    # Una sola llamada, sólo las públicas: el original no tiene dirección.
    assert purgador.pedidas == [
        sorted(local.almacen.url_publica(a.clave) for a in _de(suya, "publico"))
    ]
    assert await local.pendientes() == {}


async def test_si_la_purga_falla_se_registra_y_se_sigue(
    local: Local, caplog: pytest.LogCaptureFixture
) -> None:
    suya = await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()
    vuelta = await local.vuelta(purgador=_Purgador(sale=False))
    assert set(vuelta.borrados) == suya and await local.pendientes() == {}
    aviso = next(r.getMessage() for r in caplog.records if "el borde" in r.getMessage())
    assert all(a.clave in aviso for a in _de(suya, "publico")) and "originales" not in aviso


async def test_sin_borrar_nada_no_se_purga_nada(local: Local) -> None:
    await local.subir(local.platillos[0])
    purgador = _Purgador()
    assert await local.vuelta(en=PLAZO * 2, purgador=purgador) == Vuelta()
    assert purgador.pedidas == []


# ===========================================================================
# 8 · R2 por el protocolo S3 (moto en 127.0.0.1)
# ===========================================================================


@pytest.fixture(scope="module")
def s3() -> Iterator[AlmacenS3]:
    servidor = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    servidor.start()
    host, puerto = servidor.get_host_and_port()
    datos = {
        "endpoint_url": f"http://{host}:{puerto}",
        "aws_access_key_id": "prueba",
        "aws_secret_access_key": "prueba",
        "region_name": "us-east-1",
    }
    admin = boto3.client("s3", **datos)
    for bucket in ("t444-publico", "t444-privado"):
        admin.create_bucket(Bucket=bucket)
    try:
        yield AlmacenS3(
            endpoint=datos["endpoint_url"],
            llave_id="prueba",
            llave_secreta="prueba",
            bucket_publico="t444-publico",
            bucket_privado="t444-privado",
            url_publica=URL_FOTOS_PRUEBAS,
        )
    finally:
        servidor.stop()


async def test_la_fecha_de_un_objeto_en_r2(s3: AlmacenS3) -> None:
    clave = f"originales/{uuid4()}/a.jpg"
    assert await s3.modificado_en("privado", clave) is None
    await s3.guardar_privado(clave, b"x", "image/jpeg")
    fecha = await s3.modificado_en("privado", clave)
    assert fecha is not None and fecha.tzinfo is not None
    assert abs(fecha - datetime.now(UTC)) < timedelta(seconds=10)
    assert await s3.modificado_en("publico", clave) is None  # cada bucket, el suyo
    s3_roto = AlmacenS3("http://127.0.0.1:9", "x", "x", "a", "b", "https://f", intentos=1)
    with pytest.raises(ErrorAlmacen):
        await s3_roto.modificado_en("privado", clave)


async def test_de_punta_a_punta_contra_r2(local: Local, s3: AlmacenS3) -> None:
    pastor = local.platillos[0]
    suya = await local.subir(pastor, almacen=s3)  # type: ignore[arg-type]
    await local.quitar(pastor)
    # R2 no deja envejecer un objeto: el reloj es el que avanza.
    assert await local.vuelta(s3, en=PLAZO - timedelta(minutes=5)) == Vuelta()  # type: ignore[arg-type]
    vuelta = await local.vuelta(s3, en=PLAZO + timedelta(minutes=5))  # type: ignore[arg-type]
    assert set(vuelta.borrados) == suya
    assert [await s3.modificado_en(*a) for a in suya] == [None] * 3


async def test_un_bucket_que_no_existe_no_cuenta_como_archivo_borrado(local: Local) -> None:
    """Preguntar por un objeto en un bucket mal puesto también dice 404: si bastara con eso, un
    nombre equivocado vaciaría el libro con los archivos todavía ahí."""
    await local.subir(local.platillos[0])
    await local.quitar(local.platillos[0])
    await local.envejecer()
    servidor = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    servidor.start()
    try:
        host, puerto = servidor.get_host_and_port()
        mal = AlmacenS3(
            f"http://{host}:{puerto}", "prueba", "prueba", "no-esta", "ni-este", URL_FOTOS_PRUEBAS
        )
        assert await local.vuelta(mal) == Vuelta(fallo=True)  # type: ignore[arg-type]
    finally:
        servidor.stop()
    assert len(await local.pendientes()) == 3


# ===========================================================================
# 9 · La migración, con la semilla
# ===========================================================================


@pytest.mark.timeout(180)
async def test_0016_baja_y_sube_sobre_la_semilla(
    url_bd: str, almacen: AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con 18 fotos de verdad y algo pendiente: bajar sólo se lleva el libro, y al volver a subir
    el trabajo no encuentra nada que borrar."""
    monkeypatch.setattr(settings, "ENTORNO", "desarrollo")  # la semilla no corre en otro
    async with base_desechable(url_bd, "fotos_semilla") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)

        async def fotos() -> set[Archivo]:
            async with fabrica() as s:
                filas = await s.scalars(select(Platillo))
                return set().union(*(fotos_sin_uso.archivos_de(p) for p in filas))

        try:
            alembic("upgrade", "head", url=url)
            async with fabrica() as s:
                await seed.sembrar(s, almacen)
                assert await s.scalar(select(func.count()).select_from(FotoPorBorrar)) == 0
                con_foto = await s.scalar(select(Platillo).where(Platillo.foto_url.is_not(None)))
                assert con_foto is not None
                await assets.quitar_foto(s, con_foto)
                assert await s.scalar(select(func.count()).select_from(FotoPorBorrar)) == 3
            antes = await fotos()
            assert len(antes) > 17
            alembic("downgrade", "0015_sin_borrado_fisico", url=url)
            assert await fotos() == antes
            alembic("upgrade", "head", url=url)
            vuelta = await fotos_sin_uso.borrar_pendientes(
                fabrica, almacen, ahora=datetime.now(UTC) + PLAZO * 2
            )
            assert vuelta == Vuelta() and await fotos() == antes
            assert all(almacen.ruta(*a).is_file() for a in antes)
        finally:
            await motor.dispose()


def test_ninguna_ruta_ni_servicio_borra_archivos_por_su_cuenta() -> None:
    """Un archivo público o un original sólo sale de R2 por el trabajo (y la semilla, en
    desarrollo). Una llamada nueva a `borrar_…` entra aquí con su motivo."""
    llaman = {
        str(ruta.relative_to(RAIZ))
        for carpeta in ("app", "scripts")
        for ruta in (RAIZ / carpeta).rglob("*.py")
        if re.search(r"\.borrar_(publico|privado)\(", ruta.read_text(encoding="utf-8"))
    }
    assert llaman - {"app/services/fotos_sin_uso.py", "scripts/seed.py"} == LLAMAN_DE_OTROS


# El PDF de una importación que no se llegó a encolar (T-1.9), no una foto.
LLAMAN_DE_OTROS = {"app/services/importaciones.py"}


COLUMNAS_DE_FOTO = {"foto_url", "foto_thumb_url", "foto_detalle_url", "foto_original_url"}


def test_solo_el_servicio_de_fotos_dice_que_foto_nombra_un_platillo() -> None:
    """Quien escriba una de las cuatro columnas sin pasar por `assets` se salta el libro. Un camino
    nuevo pasa por `cambiar_de_archivos` y entra aquí. No ve un `setattr` ni un SQL a mano."""
    escriben = set()
    for carpeta in ("app", "scripts"):
        for ruta in (RAIZ / carpeta).rglob("*.py"):
            for nodo in ast.walk(ast.parse(ruta.read_text(encoding="utf-8"))):
                destinos = nodo.targets if isinstance(nodo, ast.Assign) else []
                asigna = {d.attr for d in destinos if isinstance(d, ast.Attribute)}
                # `Platillo(foto_url=…)`, `.values(foto_url=…)`
                nombra = {c.arg for c in nodo.keywords} if isinstance(nodo, ast.Call) else set()
                if (asigna | nombra) & COLUMNAS_DE_FOTO:
                    escriben.add(str(ruta.relative_to(RAIZ)))
    # `menu_publico` arma la respuesta del menú, no un platillo.
    assert escriben == {"app/services/assets.py", "app/services/menu_publico.py"}
    # `menu.cambiar_platillo` escribe lo que mande el dueño: ninguno de esos campos es una foto.
    for esquema in (PlatilloCrear, PlatilloCambios):
        assert not {c for c in esquema.model_fields if c.startswith("foto")}
