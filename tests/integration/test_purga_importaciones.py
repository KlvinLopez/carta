"""T-4.72: la carta importada y su archivo se borran 90 días después de confirmarla (03 §7).

No se deshace, así que lo de abajo son sobre todo formas de borrar lo que no toca o de dejar un
archivo que ya nadie nombra. Con datos **confirmados** y conexiones de verdad, porque el trabajo corre
en otro worker; el almacén es el local, y su doble se detiene o falla donde cada prueba lo pide.
"""

from __future__ import annotations

import asyncio
import io
import itertools
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import boto3
import pytest
from moto.server import ThreadedMotoServer
from PIL import Image
from sqlalchemy import func, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import AsyncAdaptedQueuePool

from app.core.errores import ErrorCarta
from app.db.models import (
    EstadoImportacion,
    ImportacionMenu,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.schemas.importacion import ResultadoImportacion
from app.services import (
    assets,
    bajas,
    fotos_sin_uso,
    importaciones,
    menu_publico,
    metricas,
    purga_importaciones,
)
from app.services.assets import AlmacenLocal, AlmacenS3, ErrorAlmacen
from app.services.cache_menu import cache_menu
from app.services.procesador import Procesador
from app.services.purga_importaciones import MAX_POR_VUELTA, PLAZO, Vuelta, purgar
from app.services.sesion import TrabajoPeriodico
from tests.bd_pruebas import RAIZ
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import borrar_restaurante
from tests.conftest import URL_FOTOS_PRUEBAS

ESPERA = 10.0  # sólo se agota si algo se colgó
CARTA = b"%PDF-1.4 la carta"
SUBIDA = timedelta(days=30)  # lo que pasó entre subirla y confirmarla: el plazo no cuenta desde ahí
BORRADOR = {
    "moneda": "MXN",
    "categorias": [
        {
            "nombre": "Tacos",
            "orden": 1,
            "platillos": [{"nombre": "Pastor", "precio": 22, "precio_confianza": "alta"}],
        }
    ],
    "avisos": [],
}
Fabrica = async_sessionmaker[AsyncSession]


# ---------------------------------------------------------------------------
# Un restaurante confirmado, su dueño y su almacén
# ---------------------------------------------------------------------------


@dataclass
class Local:
    fabrica: Fabrica
    almacen: AlmacenLocal
    rid: UUID
    slug: str
    dueno: UUID

    async def importar(
        self,
        *,
        dias: float = 91,
        estado: EstadoImportacion = EstadoImportacion.confirmado,
        clave: Callable[[UUID], str] | None = None,
        con_archivo: bool = True,
        almacen: AlmacenLocal | AlmacenS3 | None = None,
    ) -> ImportacionMenu:
        """Una importación confirmada hace `dias` y subida 30 días antes, con su archivo. `clave` arma
        con su id otra que la suya."""
        antes, suyo = datetime.now(UTC) - timedelta(days=dias), uuid4()
        propia = importaciones.clave_del_archivo(self.rid, suyo, "pdf")
        fila = ImportacionMenu(
            id=suyo,
            restaurante_id=self.rid,
            solicitado_por=self.dueno,
            archivo_url=clave(suyo) if clave else propia,
            archivo_tipo="application/pdf",
            estado=estado,
            resultado=BORRADOR,
            creado_en=antes - SUBIDA,
            # También en las que nadie confirmó: el estado manda, no la hora.
            confirmado_en=antes,
        )
        if con_archivo:
            await (almacen or self.almacen).guardar_privado(propia, CARTA, "application/pdf")
        async with self.fabrica() as s:
            s.add(fila)
            await s.commit()
        return fila

    async def filas(self) -> set[UUID]:
        async with self.fabrica() as s:
            return set(
                await s.scalars(
                    select(ImportacionMenu.id).where(ImportacionMenu.restaurante_id == self.rid)
                )
            )

    def hay(self, *filas: ImportacionMenu) -> list[bool]:
        return [self.almacen.ruta("privado", f.archivo_url).is_file() for f in filas]

    async def vuelta(
        self, almacen: AlmacenLocal | AlmacenS3 | None = None, *, en: timedelta = timedelta()
    ) -> Vuelta:
        return await purgar(self.fabrica, almacen or self.almacen, ahora=datetime.now(UTC) + en)


@asynccontextmanager
async def _restaurante(
    fabrica: Fabrica, almacen: AlmacenLocal, nombre: str = "Purgas"
) -> AsyncIterator[Local]:
    async with fabrica() as s:
        restaurante = Restaurante(nombre=nombre, slug=f"purgas-{uuid4().hex[:12]}")
        dueno = Usuario(firebase_uid=f"uid-purgas-{uuid4().hex[:12]}", provider="google")
        s.add_all([restaurante, dueno])
        await s.flush()
        s.add(
            OperadorRestaurante(
                usuario_id=dueno.id, restaurante_id=restaurante.id, rol=RolOperador.propietario
            )
        )
        await s.commit()
    try:
        yield Local(fabrica, almacen, restaurante.id, restaurante.slug, dueno.id)
    finally:
        async with fabrica() as s:
            await s.execute(
                text("DELETE FROM importacion_menu WHERE restaurante_id = :r"),
                {"r": restaurante.id},
            )
            await s.commit()
        await borrar_restaurante(fabrica, restaurante.id)
        async with fabrica() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": dueno.id})
            await s.commit()


@pytest.fixture
async def fabrica(motor_pruebas: AsyncEngine) -> Fabrica:
    """La vuelta mira toda la tabla: si otra prueba dejó algo confirmado, se ve aquí y no en una
    cuenta que no sale."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        assert await s.scalar(select(func.count()).select_from(ImportacionMenu)) == 0
    return fabrica


@pytest.fixture
async def local(fabrica: Fabrica, almacen: AlmacenLocal) -> AsyncIterator[Local]:
    async with _restaurante(fabrica, almacen) as escena:
        yield escena


@pytest.fixture
async def otro(fabrica: Fabrica, almacen: AlmacenLocal) -> AsyncIterator[Local]:
    async with _restaurante(fabrica, almacen) as escena:
        yield escena


@pytest.fixture(autouse=True)
def cache_limpia() -> Iterator[None]:
    cache_menu.vaciar()
    yield
    cache_menu.vaciar()


@dataclass
class _Almacen(AlmacenLocal):
    """El local, con lo que cada prueba le pone antes de borrar: puede esperar o lanzar."""

    de: AlmacenLocal
    antes: Callable[[str], Awaitable[None]]
    pedidas: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        AlmacenLocal.__init__(self, self.de.raiz, URL_FOTOS_PRUEBAS)

    async def borrar_privado(self, clave: str) -> None:
        self.pedidas.append(clave)
        await self.antes(clave)
        await super().borrar_privado(clave)


async def _cuelga(_: str) -> None:
    await asyncio.sleep(ESPERA)


# ===========================================================================
# 1 · Qué se borra y qué no
# ===========================================================================


async def test_a_los_90_dias_se_van_el_archivo_y_la_fila(local: Local) -> None:
    vieja, hoy = await local.importar(), await local.importar(dias=0)
    assert await local.vuelta() == Vuelta(borradas=1)
    assert await local.filas() == {hoy.id} and local.hay(vieja, hoy) == [False, True]
    assert await local.vuelta() == Vuelta()


async def test_el_plazo_son_90_dias_justos(local: Local) -> None:
    """Es lo que dice el aviso de privacidad: ni un día antes, ni uno después."""
    fila = await local.importar(dias=0)
    assert fila.confirmado_en is not None
    un_segundo = timedelta(seconds=1)
    assert timedelta(days=90) == PLAZO
    for cuando in (timedelta(days=89), timedelta(days=90) - un_segundo, timedelta(days=90)):
        await purgar(local.fabrica, local.almacen, ahora=fila.confirmado_en + cuando)
        assert await local.filas() == {fila.id} and local.hay(fila) == [True], cuando
    vence = fila.confirmado_en + timedelta(days=90) + un_segundo
    assert (await purgar(local.fabrica, local.almacen, ahora=vence)).borradas == 1
    assert await local.filas() == set() and local.hay(fila) == [False]


@pytest.mark.parametrize(
    "estado", [e for e in EstadoImportacion if e is not EstadoImportacion.confirmado], ids=str
)
async def test_lo_que_no_esta_confirmado_no_se_toca(
    local: Local, estado: EstadoImportacion
) -> None:
    fila = await local.importar(dias=400, estado=estado)
    assert await local.vuelta() == Vuelta()
    assert await local.filas() == {fila.id} and local.hay(fila) == [True]


async def test_las_de_un_restaurante_dado_de_baja_tambien_caducan(local: Local) -> None:
    fila = await local.importar()
    async with local.fabrica() as s:
        await s.execute(
            text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": local.rid}
        )
        await s.commit()
    assert (await local.vuelta()).borradas == 1 and local.hay(fila) == [False]


@pytest.mark.parametrize("de", ["otro", "el mismo"])
async def test_una_fila_que_nombra_el_archivo_de_otra_no_lo_borra(
    local: Local, otro: Local, de: str, caplog: pytest.LogCaptureFixture
) -> None:
    """Sólo con datos cambiados a mano. No se borra nada, y las demás sí se van."""
    duena = await (otro if de == "otro" else local).importar(dias=5)
    confundida = await local.importar(clave=lambda _: duena.archivo_url)
    buena = await local.importar()
    vuelta = await local.vuelta()
    assert (vuelta.borradas, vuelta.quedan, dict(vuelta.fallos)) == (1, 1, {"ClaveAjena": 1})
    assert {confundida.id, duena.id} <= await local.filas() | await otro.filas()
    assert local.hay(duena, buena) == [True, False]
    assert duena.archivo_url not in caplog.text


@pytest.mark.parametrize("que", ["el restaurante", "la extensión", "un tipo que no se guarda"])
async def test_la_clave_se_compara_entera(local: Local, otro: Local, que: str) -> None:
    """Con el id bueno no basta: el resto de la clave también sale de la fila."""
    rid, extension = (otro.rid if que == "el restaurante" else local.rid), "pdf"
    if que == "la extensión":
        extension = "png"  # y la fila dice que es un PDF
    fila = await local.importar(
        clave=lambda suyo: importaciones.clave_del_archivo(rid, suyo, extension)
    )
    if que == "un tipo que no se guarda":
        async with local.fabrica() as s:
            await s.execute(
                text("UPDATE importacion_menu SET archivo_tipo = 'image/heic' WHERE id = :i"),
                {"i": fila.id},
            )
            await s.commit()
    await local.almacen.guardar_privado(fila.archivo_url, CARTA, "application/pdf")
    vuelta = await local.vuelta()
    assert (vuelta.borradas, vuelta.quedan, dict(vuelta.fallos)) == (0, 1, {"ClaveAjena": 1})
    assert await local.filas() == {fila.id} and local.hay(fila) == [True]


@pytest.mark.parametrize("formato", ["PDF", "JPEG", "PNG"])
async def test_lo_que_guarda_una_subida_lo_borra_la_purga(local: Local, formato: str) -> None:
    """La clave que arma la subida y la que compara la purga son la misma, con cada tipo."""
    datos = io.BytesIO()
    Image.new("RGB", (32, 32), "white").save(datos, formato)
    async with local.fabrica() as s:
        fila = await importaciones.crear_importacion(
            s, local.dueno, local.rid, datos.getvalue(), local.almacen
        )
        await s.execute(
            text(
                "UPDATE importacion_menu SET estado = 'confirmado', resultado = '{}',"
                " confirmado_en = now() - interval '91 days' WHERE id = :i"
            ),
            {"i": fila.id},
        )
        await s.commit()
    assert local.hay(fila) == [True]
    assert await local.vuelta() == Vuelta(borradas=1) and local.hay(fila) == [False]


# ===========================================================================
# 2 · El archivo y la fila, en ese orden
# ===========================================================================


@pytest.mark.parametrize(
    "error", [ErrorAlmacen("ConnectTimeout"), ValueError("clave"), "cuelga"], ids=str
)
async def test_un_archivo_que_no_se_borra_conserva_su_fila_y_no_detiene_a_las_demas(
    local: Local, otro: Local, monkeypatch: pytest.MonkeyPatch, error: Exception | str
) -> None:
    monkeypatch.setattr(purga_importaciones, "PLAZO_ARCHIVO_S", 0.2)
    mala = await local.importar()
    buenas = [await escena.importar() for escena in (local, otro, otro, otro)]

    async def falla(clave: str) -> None:
        if clave == mala.archivo_url:
            if isinstance(error, Exception):
                raise error
            await _cuelga(clave)

    vuelta = await local.vuelta(_Almacen(local.almacen, falla))
    clase = type(error).__name__ if isinstance(error, Exception) else "TimeoutError"
    assert vuelta == Vuelta(borradas=4, quedan=1, fallos=vuelta.fallos)
    assert dict(vuelta.fallos) == {clase: 1}
    assert await local.filas() == {mala.id} and await otro.filas() == set()
    assert local.hay(mala, *buenas) == [True, False, False, False, False]
    # La vuelta siguiente, con el almacén de vuelta.
    assert await local.vuelta() == Vuelta(borradas=1)
    assert await local.filas() == set() and local.hay(mala) == [False]


@pytest.mark.parametrize(
    ("ausentes", "presentes", "nivel"), [(1, 0, "INFO"), (2, 1, "INFO"), (2, 0, "WARNING")]
)
async def test_un_archivo_que_ya_no_esta_cuenta_como_borrado_y_se_dice(
    local: Local,
    caplog: pytest.LogCaptureFixture,
    ausentes: int,
    presentes: int,
    nivel: str,
) -> None:
    """Que falte uno es una vuelta que se cortó. Que falten todos es que se busca donde no es: alguien
    cambió de bucket y las cartas siguen en el de antes."""
    caplog.set_level(logging.INFO)
    for n in range(ausentes + presentes):
        await local.importar(con_archivo=n >= ausentes)
    todas = ausentes + presentes
    assert await local.vuelta() == Vuelta(borradas=todas, ausentes=ausentes)
    assert await local.filas() == set()
    assert _lineas(caplog) == [
        f"importaciones de hace más de 90 días: {todas} borradas, 0 para otra vuelta;"
        f" {ausentes} ya no estaban"
    ]
    assert _niveles(caplog) == [nivel]


async def test_mientras_se_borra_el_archivo_la_fila_sigue_y_no_hay_conexion_tomada(
    local: Local,
) -> None:
    """Un pool de una sola conexión: si la vuelta la tuviera mientras espera a R2, nadie más podría
    usar la base. Y si el proceso muere ahí, la fila es lo único que sabe del archivo."""
    fila = await local.importar()
    motor = create_async_engine(
        local.fabrica.kw["bind"].url, poolclass=AsyncAdaptedQueuePool, pool_size=1, max_overflow=0
    )
    vistas: list[tuple[int, set[UUID]]] = []

    async def mira(_: str) -> None:
        vistas.append((motor.pool.checkedout(), await local.filas()))  # type: ignore[attr-defined]

    try:
        vuelta = await purgar(
            async_sessionmaker(motor), _Almacen(local.almacen, mira), ahora=datetime.now(UTC)
        )
    finally:
        await motor.dispose()
    assert vistas == [(0, {fila.id})] and vuelta == Vuelta(borradas=1)


async def test_si_el_proceso_muere_entre_el_archivo_y_la_fila_otra_vuelta_termina(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    fila = await local.importar()

    async def muere(*_: Any) -> bool:
        raise asyncio.CancelledError

    with monkeypatch.context() as m:
        m.setattr(purga_importaciones, "_quitar_fila", muere)
        with pytest.raises(asyncio.CancelledError):
            await local.vuelta()
    assert local.hay(fila) == [False] and await local.filas() == {fila.id}
    assert await local.vuelta() == Vuelta(borradas=1, ausentes=1) and await local.filas() == set()


def _base_que_falla(monkeypatch: pytest.MonkeyPatch, cuales: set[int]) -> None:
    """Al quitar la fila, en los intentos de `cuales` (el primero es el 1)."""
    real, intento = purga_importaciones._quitar_fila, itertools.count(1)

    async def quita(fabrica: Fabrica, importacion_id: UUID) -> bool:
        if next(intento) in cuales:
            raise OperationalError("DELETE", {}, Exception("connection was closed"))
        return await real(fabrica, importacion_id)

    monkeypatch.setattr(purga_importaciones, "_quitar_fila", quita)


async def test_si_la_base_falla_al_quitar_una_fila_siguen_las_demas_y_se_dice(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Dos fallos sueltos no son la base caída: entre uno y otro contestó."""
    filas = [await local.importar() for _ in range(5)]
    with monkeypatch.context() as m:
        _base_que_falla(m, {1, 3})
        await local.vuelta()
    assert _lineas(caplog) == [
        "importaciones de hace más de 90 días: 3 borradas, 2 para otra vuelta;"
        " OperationalError de la base: 2"
    ]
    assert not any(local.hay(*filas)) and len(await local.filas()) == 2
    assert await local.vuelta() == Vuelta(borradas=2, ausentes=2)


async def test_con_la_base_caida_la_vuelta_se_deja_al_segundo_fallo_seguido(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Seguir sólo borraría archivos cuyas filas nadie puede quitar."""
    filas = [await local.importar() for _ in range(6)]
    _base_que_falla(monkeypatch, set(range(2, 99)))
    vuelta = await local.vuelta()
    assert (vuelta.borradas, vuelta.quedan) == (1, None)
    assert local.hay(*filas).count(False) == 3  # la que sí salió y los dos intentos
    assert _lineas(caplog) == [
        "importaciones de hace más de 90 días: 1 borradas, no se sabe cuántas para otra vuelta;"
        " OperationalError de la base: 2"
    ]


async def test_lo_que_ya_se_borro_se_dice_aunque_la_vuelta_se_corte(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    await local.importar()

    async def cae(*_: Any) -> int:
        raise OperationalError("SELECT", {}, Exception("connection was closed"))

    monkeypatch.setattr(purga_importaciones, "_cuantas_vencidas", cae)
    with pytest.raises(OperationalError):  # la guarda del trabajo la registra
        await local.vuelta()
    assert _lineas(caplog) == [
        "importaciones de hace más de 90 días: 1 borradas, no se sabe cuántas para otra vuelta"
    ]


# ===========================================================================
# 3 · Dos workers, topes y plazos
# ===========================================================================


async def test_dos_workers_con_las_mismas_no_se_estorban_ni_cuentan_doble(local: Local) -> None:
    """Los dos trajeron la lista antes de que ninguno borrara nada."""
    filas = [await local.importar() for _ in range(6)]
    juntos = asyncio.Barrier(2)

    def worker() -> _Almacen:
        primera = True

        async def a_la_vez(_: str) -> None:
            nonlocal primera
            if primera:
                primera = False
                await juntos.wait()

        return _Almacen(local.almacen, a_la_vez)

    uno, otro = worker(), worker()
    async with asyncio.timeout(ESPERA):
        vueltas = await asyncio.gather(local.vuelta(uno), local.vuelta(otro))
    assert len(uno.pedidas) == len(otro.pedidas) == 6
    assert sum(v.borradas for v in vueltas) == 6 and not any(v.fallos for v in vueltas)
    assert await local.filas() == set() and not any(local.hay(*filas))


async def test_una_fila_que_alguien_tiene_tomada_no_se_espera(local: Local) -> None:
    tomada, libre = await local.importar(), await local.importar()
    async with local.fabrica() as s:
        await importaciones.obtener(s, local.rid, tomada.id, bloquear=True)
        async with asyncio.timeout(ESPERA):
            assert await local.vuelta() == Vuelta(borradas=1, quedan=1)
        assert await local.filas() == {tomada.id} and local.hay(libre) == [False]
    assert await local.vuelta() == Vuelta(borradas=1, ausentes=1)


async def test_el_tope_de_una_vuelta(local: Local) -> None:
    for _ in range(MAX_POR_VUELTA + 3):
        await local.importar()
    assert await local.vuelta() == Vuelta(borradas=MAX_POR_VUELTA, quedan=3)
    assert await local.vuelta() == Vuelta(borradas=3)


async def test_las_que_fallan_siempre_no_ocupan_el_lugar_de_las_demas(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cabe una por vuelta y todas fallan: a cada una le llega su turno, no siempre a la misma."""
    monkeypatch.setattr(purga_importaciones, "MAX_POR_VUELTA", 1)
    claves = {(await local.importar(dias=dias)).archivo_url for dias in (300, 200, 100)}

    async def falla(_: str) -> None:
        raise ErrorAlmacen("AccessDenied")

    roto = _Almacen(local.almacen, falla)
    # Que a una de las tres no le toque en 60 vueltas es 1 en 10^10.
    for n in range(60):
        await local.vuelta(roto, en=timedelta(minutes=5 * n))
    assert set(roto.pedidas) == claves and len(roto.pedidas) == 60


async def test_con_r2_colgado_la_vuelta_no_pasa_de_su_plazo(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(purga_importaciones, "PLAZO_ARCHIVO_S", 0.2)
    monkeypatch.setattr(purga_importaciones, "PLAZO_VUELTA_S", 0.5)
    for _ in range(8):
        await local.importar()
    colgado = _Almacen(local.almacen, _cuelga)
    async with asyncio.timeout(1.5):
        vuelta = await local.vuelta(colgado)
    assert vuelta.borradas == 0 and vuelta.quedan == 8
    assert 2 <= len(colgado.pedidas) <= 3  # las demás ni se intentaron


async def test_un_archivo_no_pasa_de_lo_que_queda_de_la_vuelta(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(purga_importaciones, "PLAZO_ARCHIVO_S", ESPERA)
    monkeypatch.setattr(purga_importaciones, "PLAZO_VUELTA_S", 0.3)
    await local.importar()
    async with asyncio.timeout(ESPERA / 4):
        vuelta = await local.vuelta(_Almacen(local.almacen, _cuelga))
    assert dict(vuelta.fallos) == {"TimeoutError": 1} and vuelta.quedan == 1


# ===========================================================================
# 4 · Dentro del trabajo periódico
# ===========================================================================


async def test_va_al_final_y_su_fallo_no_detiene_nada(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Con R2 colgado los demás pasos ya corrieron, y uno que revienta no se lleva el ciclo."""
    await local.importar()
    orden: list[str] = []

    class Vigia:
        async def revisar(self) -> None:
            orden.append("vigia")

        async def soltar(self) -> None: ...

    async def fotos(*_: Any, **__: Any) -> None:
        orden.append("fotos")
        raise RuntimeError("R2 se fue")

    async def cuelga(clave: str) -> None:
        orden.append("importaciones")
        await _cuelga(clave)

    monkeypatch.setattr(fotos_sin_uso, "borrar_pendientes", fotos)
    monkeypatch.setattr(purga_importaciones, "PLAZO_ARCHIVO_S", 0.2)
    trabajo = TrabajoPeriodico(
        local.fabrica,
        vigilante=Vigia(),  # type: ignore[arg-type]
        respaldos=Vigia(),  # type: ignore[arg-type]
        almacen=_Almacen(local.almacen, cuelga),
    )
    assert await trabajo.ciclo() == 0
    assert orden == ["vigia", "vigia", "fotos", "importaciones"]
    assert len(await local.filas()) == 1

    async def revienta(*_: Any, **__: Any) -> None:
        raise RuntimeError("la base se fue")

    monkeypatch.setattr(purga_importaciones, "purgar", revienta)
    assert await trabajo.ciclo() == 0
    assert "falló la purga de importaciones" in caplog.text


async def test_apagar_con_r2_colgado_corta_la_vuelta_y_deja_la_fila(local: Local) -> None:
    """Un despliegue no espera a R2, y la que estaba a medias se queda entera para la próxima."""
    filas = [await local.importar() for _ in range(3)]
    llego = asyncio.Event()

    async def cuelga(clave: str) -> None:
        llego.set()
        await _cuelga(clave)

    colgado = _Almacen(local.almacen, cuelga)
    trabajo = TrabajoPeriodico(local.fabrica, almacen=colgado)
    trabajo.iniciar()
    async with asyncio.timeout(ESPERA):
        await llego.wait()
    antes = asyncio.get_running_loop().time()
    await trabajo.detener()
    assert asyncio.get_running_loop().time() - antes < ESPERA / 4
    assert len(colgado.pedidas) == 1
    assert await local.filas() == {f.id for f in filas} and all(local.hay(*filas))


async def test_el_trabajo_usa_el_almacen_de_la_aplicacion_y_su_reloj(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`app.main` lo arma sin almacén: toma el de `Settings`."""
    fila = await local.importar(dias=0)
    monkeypatch.setattr(assets, "_almacen", local.almacen)
    await TrabajoPeriodico(local.fabrica).ciclo()
    assert await local.filas() == {fila.id}
    mas_tarde = datetime.now(UTC) + timedelta(days=91)
    await TrabajoPeriodico(local.fabrica, reloj=lambda: mas_tarde).ciclo()
    assert await local.filas() == set() and local.hay(fila) == [False]


# ===========================================================================
# 5 · Lo que dice el registro
# ===========================================================================


def _lineas(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "carta.importaciones"]


def _niveles(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.levelname for r in caplog.records if r.name == "carta.importaciones"]


async def test_el_registro_dice_cuantas_y_nunca_de_quien(
    fabrica: Fabrica, almacen: AlmacenLocal, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    async with _restaurante(fabrica, almacen, "Cocina de Lupe") as local:
        filas = [await local.importar() for _ in range(3)]

        async def falla(clave: str) -> None:
            if clave == filas[0].archivo_url:
                raise ValueError(f"clave de almacén inválida: {clave!r}")

        await local.vuelta(_Almacen(almacen, falla))
        await local.vuelta()
        assert _lineas(caplog) == [
            "importaciones de hace más de 90 días: 2 borradas, 1 para otra vuelta; ValueError: 1",
            "importaciones de hace más de 90 días: 1 borradas, 0 para otra vuelta",
        ]
        assert _niveles(caplog) == ["WARNING", "INFO"]
        for dato in (local.rid, local.slug, "Cocina de Lupe", *(f.id for f in filas)):
            assert str(dato) not in caplog.text


async def test_una_linea_al_dia_dice_cuantas_nadie_confirmo_y_desde_cuando(
    local: Local, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    hoy = datetime.now(UTC).replace(hour=12)
    vieja = hoy - timedelta(days=200) - SUBIDA
    await local.importar(dias=0)  # la confirmada no cuenta
    trabajo = TrabajoPeriodico(local.fabrica, almacen=local.almacen, reloj=lambda: hoy)
    await trabajo.ciclo()
    for estado, dias in (("listo", 200), ("listo", 3), ("fallido", 200)):
        await local.importar(dias=dias, estado=EstadoImportacion(estado))
    await trabajo.ciclo()  # el mismo día: ni una línea más
    hoy += timedelta(days=1)
    await trabajo.ciclo()
    await trabajo.ciclo()
    assert _lineas(caplog) == [
        "importaciones sin confirmar, que nadie borra: ninguna",
        "importaciones sin confirmar, que nadie borra: "
        f"listo 2 (desde {vieja:%Y-%m-%d}), fallido 1 (desde {vieja:%Y-%m-%d})",
    ]


async def test_si_contar_falla_la_linea_del_dia_sale_en_la_vuelta_siguiente(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    trabajo = TrabajoPeriodico(local.fabrica, almacen=local.almacen)

    async def cae(*_: Any) -> None:
        raise OperationalError("SELECT", {}, Exception("connection was closed"))

    with monkeypatch.context() as m:
        m.setattr(purga_importaciones, "contar_sin_confirmar", cae)
        await trabajo.ciclo()
    assert _lineas(caplog) == [] and "falló la purga de importaciones" in caplog.text
    await trabajo.ciclo()
    assert _lineas(caplog) == ["importaciones sin confirmar, que nadie borra: ninguna"]


# ===========================================================================
# 6 · Nada la vuelve a leer (el punto 4 del encargo)
# ===========================================================================


def test_quien_nombra_la_tabla_sabe_que_la_fila_caduca() -> None:
    """Los seis de hoy están revisados: crear, consultar, reintentar y confirmar contestan 404 sin
    ella; la cuota mira 24 h; el procesador y la baja, sólo las que no están confirmadas; la semilla
    borra las suyas. Uno nuevo entra aquí cuando aguante que falte."""
    nombran = {
        str(ruta.relative_to(RAIZ))
        for carpeta in ("app", "scripts")
        for ruta in (RAIZ / carpeta).rglob("*.py")
        if re.search(
            r"\bImportacionMenu\b|(?i:from|join|update|into)\s+importacion_menu\b|\w\.importaciones\b",
            re.sub(r"(?m)^\s*(from|import) .*$", "", ruta.read_text("utf-8")),
        )
    }
    assert nombran - {"app/db/models.py", "app/db/__init__.py"} == {
        "app/api/admin/importaciones.py",
        "app/services/bajas.py",
        "app/services/importaciones.py",
        "app/services/procesador.py",
        "app/services/purga_importaciones.py",
        "scripts/seed.py",
    }


async def test_sin_la_fila_todo_lo_demas_sigue_igual(local: Local) -> None:
    """Una carta confirmada por el servicio de verdad. Antes y después de la purga: el menú, el cupo y
    la cuota del día, el resumen del dueño, la baja y volver a abrir."""
    fila = await local.importar(dias=0, estado=EstadoImportacion.listo)
    async with local.fabrica() as s:
        await importaciones.confirmar(
            s, local.rid, fila.id, ResultadoImportacion.model_validate(BORRADOR)
        )
    ahora = datetime.now(UTC)

    async def foto() -> tuple[Any, ...]:
        cache_menu.vaciar()
        async with local.fabrica() as s:
            menu = (await menu_publico.menu(s, local.slug)).cuerpo
            await importaciones.exigir_cupo(s, local.rid)
            return menu, await metricas.resumen(s, local.rid, None, ahora=ahora)

    antes = await foto()
    assert b"Pastor" in antes[0]
    vence = ahora + PLAZO + timedelta(minutes=1)
    assert await purgar(local.fabrica, local.almacen, ahora=vence) == Vuelta(borradas=1)
    assert await foto() == antes
    assert await Procesador(local.fabrica, local.almacen).tomar() is None
    for pedir in (importaciones.obtener, importaciones.reintentar):
        async with local.fabrica() as s:
            with pytest.raises(ErrorCarta) as error:
                await pedir(s, local.rid, fila.id)
        assert (error.value.http, error.value.codigo) == (404, "RECURSO_NO_ENCONTRADO")
    async with local.fabrica() as s:
        baja, _ = await bajas.dar_de_baja(
            s, local.dueno, local.rid, nombre="Purgas", entro_en=datetime.now(UTC)
        )
        assert not (await bajas.reabrir(s, local.dueno, baja.id)).apagado
    assert b"Pastor" in (await foto())[0]


# ===========================================================================
# 7 · Contra S3
# ===========================================================================


@pytest.fixture(scope="module")
def s3() -> Iterator[AlmacenS3]:
    servidor = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    servidor.start()
    host, puerto = servidor.get_host_and_port()
    punto = f"http://{host}:{puerto}"
    boto3.client(
        "s3",
        endpoint_url=punto,
        aws_access_key_id="prueba",
        aws_secret_access_key="prueba",
        region_name="us-east-1",
    ).create_bucket(Bucket="t472-privado")
    try:
        yield AlmacenS3(
            punto, "prueba", "prueba", "t472-publico", "t472-privado", URL_FOTOS_PRUEBAS
        )
    finally:
        servidor.stop()


async def test_de_punta_a_punta_contra_s3(local: Local, s3: AlmacenS3) -> None:
    fila = await local.importar(almacen=s3)
    await local.importar(con_archivo=False)  # nunca llegó, o ya se borró
    assert await s3.modificado_en("privado", fila.archivo_url) is not None
    assert await local.vuelta(s3) == Vuelta(borradas=2, ausentes=1)
    assert await s3.modificado_en("privado", fila.archivo_url) is None


async def test_un_bucket_que_no_existe_no_vacia_la_tabla(local: Local, s3: AlmacenS3) -> None:
    fila = await local.importar(almacen=s3)
    mal = AlmacenS3(
        s3._cliente.meta.endpoint_url, "prueba", "prueba", "no-esta", "ni-este", URL_FOTOS_PRUEBAS
    )
    vuelta = await local.vuelta(mal)
    assert (vuelta.borradas, vuelta.quedan, dict(vuelta.fallos)) == (0, 1, {"ErrorAlmacen": 1})
    assert await local.filas() == {fila.id}
