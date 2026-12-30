"""La carta importada y su archivo se borran solos (03 §7): 90 días después de confirmarla (T-4.72) y,
si nadie la confirmó, 30 días después de subirla (T-4.80, secciones 8 y 9).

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
from collections.abc import AsyncIterator, Awaitable, Callable, Coroutine, Iterator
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

from app.core.config import settings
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
from app.services.importaciones import MENSAJE_YA_NO_ESTA
from app.services.procesador import PLAZO_RECUPERACION, Procesador
from app.services.purga_importaciones import (
    MAX_POR_VUELTA,
    PLAZO,
    PLAZO_SIN_CONFIRMAR_DIAS,
    Vuelta,
    Vueltas,
    purgar,
)
from app.services.sesion import TrabajoPeriodico
from tests.bd_pruebas import RAIZ
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import corre, detenida, espera_a, sin_confirmar, terminan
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
Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]
SIN_CONFIRMAR = [e for e in EstadoImportacion if e is not EstadoImportacion.confirmado]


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

    @property
    def motor(self) -> AsyncEngine:
        motor: AsyncEngine = self.fabrica.kw["bind"]
        return motor

    async def importar(
        self,
        *,
        dias: float = 91,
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
            estado=EstadoImportacion.confirmado,
            resultado=BORRADOR,
            creado_en=antes - SUBIDA,
            confirmado_en=antes,
        )
        if con_archivo:
            await (almacen or self.almacen).guardar_privado(propia, CARTA, "application/pdf")
        async with self.fabrica() as s:
            s.add(fila)
            await s.commit()
        return fila

    async def subir(
        self,
        *,
        dias: float = 31,
        estado: EstadoImportacion = EstadoImportacion.listo,
        clave: Callable[[UUID], str] | None = None,
        **otros: Any,
    ) -> ImportacionMenu:
        """Una que nadie confirmó, subida hace `dias`. Sus demás horas son de hace un rato: el plazo no
        cuenta desde ellas. Una `procesando` es de un proceso que murió."""
        suyo, hoy = uuid4(), datetime.now(UTC)
        propia = importaciones.clave_del_archivo(self.rid, suyo, "pdf")
        valores: dict[str, Any] = {
            "resultado": BORRADOR,
            "intentos": 1,
            "iniciado_en": hoy - PLAZO_RECUPERACION - timedelta(minutes=1),
            "finalizado_en": hoy,
        }
        fila = ImportacionMenu(
            id=suyo,
            restaurante_id=self.rid,
            solicitado_por=self.dueno,
            archivo_url=clave(suyo) if clave else propia,
            archivo_tipo="application/pdf",
            estado=estado,
            creado_en=hoy - timedelta(days=dias),
            **valores | otros,
        )
        await self.almacen.guardar_privado(propia, CARTA, "application/pdf")
        async with self.fabrica() as s:
            s.add(fila)
            await s.commit()
        return fila

    async def leer(self, fila: ImportacionMenu) -> ImportacionMenu:
        async with self.fabrica() as s:
            return await importaciones.obtener(s, self.rid, fila.id)

    def confirmando(self, fila: ImportacionMenu) -> Que:
        revisado = ResultadoImportacion.model_validate(BORRADOR)
        return lambda s: importaciones.confirmar(s, self.rid, fila.id, revisado)

    async def en_el_menu(self) -> int:
        async with self.fabrica() as s:
            return int(
                await s.scalar(
                    text("SELECT count(*) FROM platillo WHERE restaurante_id = :r"), {"r": self.rid}
                )
                or 0
            )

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
        """La de las confirmadas. En estas pruebas no hay otras que borrar."""
        vueltas = await purgar(self.fabrica, almacen or self.almacen, ahora=datetime.now(UTC) + en)
        assert vueltas.sin_confirmar == Vuelta()
        return vueltas.confirmadas

    async def vuelta_30(
        self, almacen: AlmacenLocal | None = None, *, en: timedelta = timedelta()
    ) -> Vuelta:
        """La de las que nadie confirmó."""
        vueltas = await purgar(self.fabrica, almacen or self.almacen, ahora=datetime.now(UTC) + en)
        assert vueltas.confirmadas == Vuelta()
        return vueltas.sin_confirmar

    def purgando(self, almacen: AlmacenLocal | None = None) -> Que:
        """Una vuelta en la conexión que le den, para cruzarla con otra."""
        return lambda s: purgar(
            async_sessionmaker(s.bind, expire_on_commit=False),
            almacen or self.almacen,
            ahora=datetime.now(UTC),
        )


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
    assert (await purgar(local.fabrica, local.almacen, ahora=vence)).confirmadas.borradas == 1
    assert await local.filas() == set() and local.hay(fila) == [False]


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
    # El plazo del archivo vale también para los buenos, así que se acorta con holgura: con 0.2 s, un
    # borrado lento en la CI se contaba como colgado (T-4.137).
    if error == "cuelga":
        monkeypatch.setattr(purga_importaciones, "PLAZO_ARCHIVO_S", 2.0)
    mala = await local.importar()
    buenas = [await escena.importar() for escena in (local, otro, otro, otro)]

    async def falla(clave: str) -> None:
        if clave == mala.archivo_url:
            if isinstance(error, Exception):
                raise error
            await asyncio.Event().wait()  # no vuelve: sólo lo suelta el plazo

    async with asyncio.timeout(ESPERA):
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


@pytest.mark.parametrize("cual", ["confirmada", "sin confirmar"])
async def test_mientras_se_borra_el_archivo_la_fila_sigue_y_no_hay_conexion_tomada(
    local: Local, cual: str
) -> None:
    """Un pool de una sola conexión: si la vuelta la tuviera mientras espera a R2, nadie más podría
    usar la base. Y si el proceso muere ahí, la fila es lo único que sabe del archivo."""
    fila = await (local.importar() if cual == "confirmada" else local.subir())
    motor = create_async_engine(
        local.fabrica.kw["bind"].url, poolclass=AsyncAdaptedQueuePool, pool_size=1, max_overflow=0
    )
    vistas: list[tuple[int, set[UUID]]] = []

    async def mira(_: str) -> None:
        vistas.append((motor.pool.checkedout(), await local.filas()))  # type: ignore[attr-defined]

    try:
        vueltas = await purgar(
            async_sessionmaker(motor), _Almacen(local.almacen, mira), ahora=datetime.now(UTC)
        )
    finally:
        await motor.dispose()
    assert vistas == [(0, {fila.id})] and sum(v.borradas for v in vueltas) == 1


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
        "importaciones de hace más de 90 días: 1 borradas, no se sabe cuántas para otra vuelta",
        "importaciones de hace más de 90 días: no terminó la vuelta: OperationalError",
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


async def test_apagar_con_r2_colgado_corta_la_vuelta_y_deja_la_fila(
    local: Local, caplog: pytest.LogCaptureFixture
) -> None:
    """Un despliegue no espera a R2, y la que estaba a medias se queda entera para la próxima. Tampoco
    lanza otra consulta: lo que queda no se cuenta al apagar."""
    caplog.set_level(logging.INFO)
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
    assert "que quedan" not in caplog.text and trabajo._importaciones_contadas_el is None


async def test_el_trabajo_usa_el_almacen_de_la_aplicacion_y_su_reloj(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`app.main` lo arma sin almacén: toma el de `Settings`."""
    fila, sin_confirmar = await local.importar(dias=0), await local.subir(dias=0)
    monkeypatch.setattr(assets, "_almacen", local.almacen)
    await TrabajoPeriodico(local.fabrica).ciclo()
    assert await local.filas() == {fila.id, sin_confirmar.id}
    for dias, quedan in ((31, {fila.id}), (91, set())):
        mas_tarde = datetime.now(UTC) + timedelta(days=dias)
        await TrabajoPeriodico(local.fabrica, reloj=lambda hora=mas_tarde: hora).ciclo()  # type: ignore[misc]
        assert await local.filas() == quedan
    assert local.hay(fila, sin_confirmar) == [False, False]


# ===========================================================================
# 5 · Lo que dice el registro
# ===========================================================================


def _lineas(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "carta.importaciones"]


def _niveles(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.levelname for r in caplog.records if r.name == "carta.importaciones"]


def _fallos(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Con qué falló la purga cada vez, según el trabajo: es lo que llega a Sentry."""
    return [
        r.exc_info[0].__name__
        for r in caplog.records
        if r.getMessage() == "trabajo periódico: falló la purga de importaciones"
        and r.exc_info
        and r.exc_info[0]
    ]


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


async def test_una_linea_al_dia_dice_cuantas_quedan_sin_confirmar_y_desde_cuando(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Sale después de purgar, así que una de hace más de 30 días es que la purga no pudo con ella."""
    caplog.set_level(logging.INFO)
    hoy = datetime.now(UTC).replace(hour=12)
    await local.importar(dias=0)  # la confirmada no cuenta
    trabajo = TrabajoPeriodico(local.fabrica, almacen=local.almacen, reloj=lambda: hoy)
    await trabajo.ciclo()
    filas = [
        await local.subir(dias=dias, estado=EstadoImportacion(estado))
        for estado, dias in (("listo", 20), ("listo", 3), ("fallido", 25), ("pendiente", 45))
    ]
    await trabajo.ciclo()  # el mismo día: se purga, y ni una línea más de éstas
    atorada = await local.subir(dias=200, clave=lambda _: "importaciones/otra")
    hoy += timedelta(days=1)
    await trabajo.ciclo()
    await trabajo.ciclo()
    assert await local.filas() >= {f.id for f in (*filas[:3], atorada)}
    dia = "{:%Y-%m-%d}".format
    assert [linea for linea in _lineas(caplog) if "que quedan" in linea] == [
        "importaciones sin confirmar que quedan: ninguna",
        "importaciones sin confirmar que quedan: "
        f"listo 3 (desde {dia(atorada.creado_en)}), fallido 1 (desde {dia(filas[2].creado_en)})",
    ]
    assert "nadie borra" not in caplog.text


async def test_se_cuenta_despues_de_purgar(local: Local, caplog: pytest.LogCaptureFixture) -> None:
    """Al revés, la línea del día diría cada mañana que hay cartas vencidas sin borrar."""
    caplog.set_level(logging.INFO)
    await local.subir()
    await TrabajoPeriodico(local.fabrica, almacen=local.almacen).ciclo()
    assert _lineas(caplog) == [
        "importaciones sin confirmar de hace más de 30 días: 1 borradas, 0 para otra vuelta",
        "importaciones sin confirmar que quedan: ninguna",
    ]


def _lanza(error: Exception) -> Callable[..., Awaitable[None]]:
    async def cae(*_: Any, **__: Any) -> None:
        raise error

    return cae


async def test_si_purgar_falla_la_cuenta_del_dia_sale_igual_y_una_sola_vez(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    fila = await local.subir()
    trabajo = TrabajoPeriodico(local.fabrica, almacen=local.almacen)
    monkeypatch.setattr(purga_importaciones, "purgar", _lanza(RuntimeError("la purga se fue")))
    await trabajo.ciclo()
    await trabajo.ciclo()
    assert _lineas(caplog) == [
        f"importaciones sin confirmar que quedan: listo 1 (desde {fila.creado_en:%Y-%m-%d})"
    ]
    assert _fallos(caplog) == ["RuntimeError"] * 2


async def test_si_fallan_la_purga_y_la_cuenta_constan_las_dos(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """La cuenta no tapa a la purga, que es la que hay que arreglar. Y no se da por contada."""
    caplog.set_level(logging.INFO)
    trabajo = TrabajoPeriodico(local.fabrica, almacen=local.almacen)
    monkeypatch.setattr(purga_importaciones, "purgar", _lanza(RuntimeError("la purga se fue")))
    with monkeypatch.context() as m:
        m.setattr(purga_importaciones, "contar_sin_confirmar", _lanza(LookupError("ni contar")))
        await trabajo.ciclo()
    assert _fallos(caplog) == ["RuntimeError"] and _lineas(caplog) == []
    assert "tampoco se contaron las importaciones: LookupError" in caplog.text
    assert "ni contar" not in caplog.text
    await trabajo.ciclo()
    assert _lineas(caplog) == ["importaciones sin confirmar que quedan: ninguna"]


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
    assert _lineas(caplog) == ["importaciones sin confirmar que quedan: ninguna"]


# ===========================================================================
# 6 · Nada la vuelve a leer (el punto 4 del encargo)
# ===========================================================================


def test_quien_nombra_la_tabla_sabe_que_la_fila_caduca() -> None:
    """Los seis de hoy están revisados: crear, consultar, reintentar y confirmar contestan 404 sin
    ella; la cuota mira 24 h; el procesador y la baja se cruzan con la purga en la sección 9; la semilla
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
    fila = await local.subir(dias=0)
    async with local.fabrica() as s:
        await local.confirmando(fila)(s)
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
    assert await purgar(local.fabrica, local.almacen, ahora=vence) == (Vuelta(borradas=1), Vuelta())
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


# ===========================================================================
# 8 · Las que nadie confirmó: 30 días desde que se subieron (T-4.80)
# ===========================================================================


@pytest.mark.parametrize("estado", SIN_CONFIRMAR, ids=str)
async def test_sin_confirmar_son_30_dias_justos_desde_que_se_subio(
    local: Local, estado: EstadoImportacion
) -> None:
    """Ni un día antes, ni uno después, y no cuenta desde que se leyó ni desde que terminó."""
    fila = await local.subir(
        dias=0,
        estado=estado,
        iniciado_en=datetime.now(UTC) + timedelta(days=28),
        finalizado_en=datetime.now(UTC) + timedelta(days=28),
    )
    un_segundo = timedelta(seconds=1)
    for cuando in (timedelta(days=29), timedelta(days=30) - un_segundo, timedelta(days=30)):
        vueltas = await purgar(local.fabrica, local.almacen, ahora=fila.creado_en + cuando)
        assert vueltas == (Vuelta(), Vuelta()), cuando
        assert (await local.leer(fila)).estado is estado and local.hay(fila) == [True]
    vence = fila.creado_en + timedelta(days=30) + un_segundo
    vueltas = await purgar(local.fabrica, local.almacen, ahora=vence)
    assert vueltas == Vueltas(confirmadas=Vuelta(), sin_confirmar=Vuelta(borradas=1))
    assert await local.filas() == set() and local.hay(fila) == [False]


async def test_una_confirmada_tiene_sus_90_dias_aunque_se_subiera_hace_mas_de_30(
    local: Local,
) -> None:
    fila = await local.importar(dias=80)  # subida hace 110
    assert await local.vuelta_30() == Vuelta()
    assert await local.filas() == {fila.id} and local.hay(fila) == [True]


async def test_una_procesando_sin_hora_tampoco_se_queda_para_siempre(local: Local) -> None:
    """El procesador no la recupera: compara esa hora. Sólo pasa si alguien la cambió a mano."""
    await local.subir(estado=EstadoImportacion.procesando, iniciado_en=None)
    assert await local.vuelta_30() == Vuelta(borradas=1)


async def test_las_sin_confirmar_de_un_restaurante_dado_de_baja_tambien_caducan(
    local: Local,
) -> None:
    filas = [await local.subir(estado=estado) for estado in SIN_CONFIRMAR]
    async with local.fabrica() as s:
        await bajas.dar_de_baja(
            s, local.dueno, local.rid, nombre="Purgas", entro_en=datetime.now(UTC)
        )
    assert await local.vuelta_30() == Vuelta(borradas=4) and not any(local.hay(*filas))


async def test_sin_confirmar_una_clave_ajena_no_se_borra_ni_se_aparta(
    local: Local, otro: Local
) -> None:
    duena = await otro.subir(dias=5)
    confundida = await local.subir(clave=lambda _: duena.archivo_url)
    vuelta = await local.vuelta_30()
    assert (vuelta.borradas, vuelta.quedan, dict(vuelta.fallos)) == (0, 1, {"ClaveAjena": 1})
    assert (await local.leer(confundida)).estado is EstadoImportacion.listo
    assert local.hay(duena) == [True]


async def test_si_r2_falla_la_fila_se_queda_apartada_y_otra_vuelta_termina(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ya venció: nadie la confirma mientras tanto, y su dueño puede subirla otra vez hoy mismo."""
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 3)
    fila = await local.subir()

    async def falla(_: str) -> None:
        raise ErrorAlmacen("ConnectTimeout")

    vuelta = await local.vuelta_30(_Almacen(local.almacen, falla))
    assert (vuelta.borradas, vuelta.quedan, dict(vuelta.fallos)) == (0, 1, {"ErrorAlmacen": 1})
    assert local.hay(fila) == [True]
    apartada = await local.leer(fila)
    assert (apartada.estado.value, apartada.error_mensaje) == ("fallido", MENSAJE_YA_NO_ESTA)
    async with local.fabrica() as s:
        await importaciones.exigir_cupo(s, local.rid)
        with pytest.raises(ErrorCarta) as error:
            await local.confirmando(fila)(s)
    assert (error.value.http, error.value.mensaje) == (409, MENSAJE_YA_NO_ESTA)
    assert await local.vuelta_30() == Vuelta(borradas=1) and local.hay(fila) == [False]


async def test_si_el_proceso_muere_con_una_apartada_otra_vuelta_termina(local: Local) -> None:
    fila = await local.subir()

    async def muere(_: str) -> None:
        raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        await local.vuelta_30(_Almacen(local.almacen, muere))
    assert await local.filas() == {fila.id}
    assert await local.vuelta_30() == Vuelta(borradas=1) and local.hay(fila) == [False]


async def test_si_no_se_puede_apartar_no_se_toca_ningun_archivo(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    filas = [await local.subir() for _ in range(4)]

    async def cae(*_: Any) -> bool:
        raise OperationalError("UPDATE", {}, Exception("connection was closed"))

    monkeypatch.setattr(purga_importaciones, "_apartar", cae)
    vuelta = await local.vuelta_30()
    assert vuelta == Vuelta(quedan=None, fallos=vuelta.fallos)
    assert dict(vuelta.fallos) == {"OperationalError de la base": 2}  # y se deja
    assert all(local.hay(*filas))


async def test_dos_workers_con_las_mismas_sin_confirmar(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Los dos trajeron la lista antes de que ninguno apartara nada. Cuál se adelanta en cada una da
    igual: salen todas, una vez."""
    filas = [await local.subir() for _ in range(6)]
    real, juntos = purga_importaciones._vencidas, asyncio.Barrier(2)

    async def a_la_vez(fabrica: Fabrica, purga: Any, ahora: datetime) -> Any:
        lista = await real(fabrica, purga, ahora)
        if lista:
            await juntos.wait()
        return lista

    monkeypatch.setattr(purga_importaciones, "_vencidas", a_la_vez)
    async with asyncio.timeout(ESPERA):
        vueltas = await asyncio.gather(local.vuelta_30(), local.vuelta_30())
    assert not any(v.fallos for v in vueltas)
    # Si el otro tenía tomada la fila al quitarla, sale en la vuelta siguiente.
    monkeypatch.undo()
    despues = await local.vuelta_30()
    assert sum(v.borradas for v in (*vueltas, despues)) == 6
    assert await local.filas() == set() and not any(local.hay(*filas))


# --- Ninguna de las dos purgas le quita el turno a la otra ---------------------------------


async def test_una_tanda_llena_de_una_no_ocupa_el_lugar_de_la_otra(local: Local) -> None:
    for _ in range(MAX_POR_VUELTA + 2):
        await local.importar()
        await local.subir()
    llena = Vuelta(borradas=MAX_POR_VUELTA, quedan=2)
    assert await purgar(local.fabrica, local.almacen, ahora=datetime.now(UTC)) == (llena, llena)


@pytest.mark.parametrize("cuelgan", ["confirmadas", "sin_confirmar"])
async def test_con_los_archivos_de_una_colgados_la_otra_sale(
    local: Local, monkeypatch: pytest.MonkeyPatch, cuelgan: str
) -> None:
    """Cada una con su plazo: la que se cuelga gasta sólo el suyo. Cuatro archivos colgados son 2 s: con
    un plazo común, a la otra no le quedaría nada."""
    monkeypatch.setattr(purga_importaciones, "PLAZO_ARCHIVO_S", 0.5)
    monkeypatch.setattr(purga_importaciones, "PLAZO_VUELTA_S", 1.5)
    confirmadas = [await local.importar() for _ in range(4)]
    sin_confirmar = [await local.subir() for _ in range(4)]
    colgadas = {f.archivo_url for f in (confirmadas if cuelgan == "confirmadas" else sin_confirmar)}

    async def cuelga(clave: str) -> None:
        if clave in colgadas:
            await _cuelga(clave)

    vueltas = await purgar(local.fabrica, _Almacen(local.almacen, cuelga), ahora=datetime.now(UTC))
    por_nombre = vueltas._asdict()
    assert (por_nombre.pop(cuelgan).borradas, por_nombre.popitem()[1]) == (0, Vuelta(borradas=4))


@pytest.mark.parametrize("cae", ["confirmadas", "sin_confirmar"])
async def test_si_una_revienta_la_otra_corre_y_el_fallo_no_se_calla(
    local: Local, monkeypatch: pytest.MonkeyPatch, cae: str
) -> None:
    confirmada, sin_confirmar = await local.importar(), await local.subir()
    rota = getattr(purga_importaciones, f"_{cae.upper()}")
    real = purga_importaciones._vencidas

    async def lista(fabrica: Fabrica, purga: Any, ahora: datetime) -> Any:
        if purga is rota:
            raise RuntimeError("algo de esta purga")
        return await real(fabrica, purga, ahora)

    monkeypatch.setattr(purga_importaciones, "_vencidas", lista)
    with pytest.raises(RuntimeError, match="algo de esta purga"):  # lo registra el trabajo
        await purgar(local.fabrica, local.almacen, ahora=datetime.now(UTC))
    queda = confirmada if cae == "confirmadas" else sin_confirmar
    assert await local.filas() == {queda.id}


async def test_si_revientan_las_dos_queda_la_clase_de_cada_una(
    local: Local, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Sólo se puede lanzar una: sin esto, la segunda no la sabría nadie."""
    caplog.set_level(logging.INFO)

    async def lista(_: Fabrica, purga: Any, __: datetime) -> Any:
        raise (
            RuntimeError("importaciones/una-clave")
            if purga is purga_importaciones._CONFIRMADAS
            else LookupError("importaciones/otra-clave")
        )

    monkeypatch.setattr(purga_importaciones, "_vencidas", lista)
    with pytest.raises(RuntimeError):
        await purgar(local.fabrica, local.almacen, ahora=datetime.now(UTC))
    assert _lineas(caplog) == [
        "importaciones de hace más de 90 días: no terminó la vuelta: RuntimeError",
        "importaciones sin confirmar de hace más de 30 días: no terminó la vuelta: LookupError",
    ]
    assert _niveles(caplog) == ["WARNING"] * 2


async def test_el_registro_dice_cual_de_las_dos_es(
    local: Local, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    fila = await local.subir()
    await local.importar()
    await purgar(local.fabrica, local.almacen, ahora=datetime.now(UTC))
    assert _lineas(caplog) == [
        "importaciones de hace más de 90 días: 1 borradas, 0 para otra vuelta",
        "importaciones sin confirmar de hace más de 30 días: 1 borradas, 0 para otra vuelta",
    ]
    assert str(fila.id) not in caplog.text and str(local.rid) not in caplog.text


# ===========================================================================
# 9 · Una sin confirmar todavía puede cambiar: cada cruce, con dos conexiones
# ===========================================================================


async def test_quien_ya_la_esta_confirmando_no_pierde_su_carta(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La tiene tomada y sin confirmar: la purga la trae en su lista, no la espera y no toca nada."""
    fila = await local.subir()
    async with sin_confirmar(local, monkeypatch, local.confirmando(fila)) as otra:
        async with asyncio.timeout(ESPERA):
            assert await local.vuelta_30() == Vuelta(quedan=1)
        otra.seguir.set()
        [hecha] = await terminan(otra)
    assert not isinstance(hecha, ErrorCarta), hecha
    assert await local.vuelta_30() == Vuelta()
    assert (await local.leer(fila)).estado is EstadoImportacion.confirmado
    assert local.hay(fila) == [True] and await local.en_el_menu() == 1
    # Y desde ahí, los 90 días de haberla confirmado.
    assert await local.vuelta(en=timedelta(days=89)) == Vuelta()
    assert await local.vuelta(en=timedelta(days=91)) == Vuelta(borradas=1)


async def test_la_que_se_confirma_entre_elegirla_y_apartarla_se_queda(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    fila = await local.subir()
    async with detenida(
        local, monkeypatch, purga_importaciones, "_apartar", local.purgando()
    ) as purga:
        async with corre(local, local.confirmando(fila)) as otra:
            [hecha] = await terminan(otra)
        purga.seguir.set()
        [vueltas] = await terminan(purga)
    assert not isinstance(hecha, ErrorCarta), hecha
    assert vueltas == (Vuelta(), Vuelta())
    assert (await local.leer(fila)).estado is EstadoImportacion.confirmado
    assert local.hay(fila) == [True] and await local.en_el_menu() == 1


async def test_confirmar_mientras_se_aparta_espera_y_dice_que_la_suba_otra_vez(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    fila = await local.subir()
    async with (
        sin_confirmar(local, monkeypatch, local.purgando()) as purga,
        corre(local, local.confirmando(fila)) as otra,
    ):
        await espera_a(local, otra.c, purga.c)
        purga.seguir.set()
        vueltas, hecha = await terminan(purga, otra)
    # Al soltarla se la llevan uno u otro: si es quien confirma, la fila espera otra vuelta.
    assert isinstance(hecha, ErrorCarta) and hecha.http in (404, 409), hecha
    assert hecha.mensaje == MENSAJE_YA_NO_ESTA
    assert not vueltas.sin_confirmar.fallos and local.hay(fila) == [False]
    await local.vuelta_30()
    assert await local.filas() == set() and await local.en_el_menu() == 0


@pytest.mark.parametrize("estado", SIN_CONFIRMAR, ids=str)
async def test_con_su_archivo_borrandose_ya_nadie_la_cambia(
    local: Local, estado: EstadoImportacion
) -> None:
    """Sigue ahí, apartada: ni se confirma, ni se reintenta, ni la toma el procesador. Y cuando la fila
    ya no está, 404 con el mismo mensaje."""
    fila = await local.subir(estado=estado)
    dijeron: list[tuple[int, str]] = []

    async def pide(que: Que) -> None:
        async with local.fabrica() as s:
            with pytest.raises(ErrorCarta) as error:
                await que(s)
        dijeron.append((error.value.http, error.value.mensaje))
        # El motivo con que la pantalla da por perdido lo editado: sólo cuando ya no está.
        assert ("motivo" in error.value.detalles) == (error.value.http == 404)

    def reintentando(s: AsyncSession) -> Any:
        return importaciones.reintentar(s, local.rid, fila.id)

    async def entre_tanto(_: str) -> None:
        await pide(local.confirmando(fila))
        await pide(reintentando)
        assert await Procesador(local.fabrica, local.almacen).tomar() is None
        assert (await local.leer(fila)).error_mensaje == MENSAJE_YA_NO_ESTA

    vuelta = await local.vuelta_30(_Almacen(local.almacen, entre_tanto))
    assert vuelta == Vuelta(borradas=1) and local.hay(fila) == [False]
    assert dijeron == [(409, MENSAJE_YA_NO_ESTA), (409, importaciones.MENSAJE_SIN_CORRIDAS)]
    dijeron.clear()
    await pide(local.confirmando(fila))
    await pide(reintentando)
    assert dijeron == [(404, MENSAJE_YA_NO_ESTA)] * 2 and await local.en_el_menu() == 0


def _tomando(almacen: AlmacenLocal) -> Que:
    return lambda s: Procesador(async_sessionmaker(s.bind, expire_on_commit=False), almacen).tomar()


@pytest.mark.parametrize("cuando", ["la tiene en la mano", "entre elegirla y apartarla"])
async def test_la_que_el_procesador_empieza_a_leer_se_deja_terminar(
    local: Local, monkeypatch: pytest.MonkeyPatch, cuando: str
) -> None:
    """Quitarle el archivo a media lectura sería pagarle a la API por nada. Termina, y la siguiente
    vuelta se la lleva."""
    fila = await local.subir(estado=EstadoImportacion.pendiente)
    if cuando == "la tiene en la mano":
        async with sin_confirmar(local, monkeypatch, _tomando(local.almacen)) as lector:
            async with asyncio.timeout(ESPERA):
                assert await local.vuelta_30() == Vuelta(quedan=1)
            lector.seguir.set()
            [tomada] = await terminan(lector)
    else:
        async with detenida(
            local, monkeypatch, purga_importaciones, "_apartar", local.purgando()
        ) as purga:
            async with corre(local, _tomando(local.almacen)) as lector:
                [tomada] = await terminan(lector)
            purga.seguir.set()
            assert await terminan(purga) == [(Vuelta(), Vuelta())]
    assert tomada.id == fila.id
    # Mientras la lee ni siquiera sale en la lista.
    assert await local.vuelta_30() == Vuelta() and local.hay(fila) == [True]
    assert (await local.leer(fila)).estado is EstadoImportacion.procesando
    assert await Procesador(local.fabrica, local.almacen)._terminar(tomada, fallido="No se pudo")
    assert await local.vuelta_30() == Vuelta(borradas=1) and local.hay(fila) == [False]


async def test_una_lectura_en_curso_se_respeta_lo_que_dura_y_ni_un_segundo_mas(
    local: Local,
) -> None:
    fila = await local.subir(estado=EstadoImportacion.procesando)
    assert fila.iniciado_en is not None
    un_segundo = timedelta(seconds=1)
    vence = fila.iniciado_en + PLAZO_RECUPERACION
    for ahora, borradas in ((vence - un_segundo, 0), (vence + un_segundo, 1)):
        vueltas = await purgar(local.fabrica, local.almacen, ahora=ahora)
        assert vueltas.sin_confirmar.borradas == borradas


async def test_quien_murio_leyendola_no_la_revive_si_aun_escribe(local: Local) -> None:
    """Un proceso colgado más del plazo: la purga ya la apartó, y su resultado llega tarde."""
    fila = await local.subir(estado=EstadoImportacion.pendiente)
    colgado = Procesador(
        local.fabrica,
        local.almacen,
        reloj=lambda: datetime.now(UTC) - PLAZO_RECUPERACION - timedelta(minutes=1),
    )
    tomada = await colgado.tomar()
    assert tomada is not None and tomada.id == fila.id
    escribio: list[bool] = []

    async def llega_tarde(_: str) -> None:
        escribio.append(await colgado._terminar(tomada, fallido="tarde"))

    vuelta = await local.vuelta_30(_Almacen(local.almacen, llega_tarde))
    assert vuelta == Vuelta(borradas=1) and escribio == [False]


async def test_el_procesador_no_toma_la_que_se_esta_apartando(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    await local.subir(estado=EstadoImportacion.pendiente)
    async with sin_confirmar(local, monkeypatch, local.purgando()) as purga:
        async with asyncio.timeout(ESPERA):
            assert await Procesador(local.fabrica, local.almacen).tomar() is None
        purga.seguir.set()
        assert await terminan(purga) == [(Vuelta(), Vuelta(borradas=1))]


async def test_reintentar_entre_elegirla_y_apartarla_no_le_alarga_el_plazo(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    fila = await local.subir(estado=EstadoImportacion.fallido)
    async with detenida(
        local, monkeypatch, purga_importaciones, "_apartar", local.purgando()
    ) as purga:
        async with local.fabrica() as s:
            vuelta_a_la_cola = await importaciones.reintentar(s, local.rid, fila.id)
        assert vuelta_a_la_cola.estado is EstadoImportacion.pendiente
        purga.seguir.set()
        assert await terminan(purga) == [(Vuelta(), Vuelta(borradas=1))]
    assert await Procesador(local.fabrica, local.almacen).tomar() is None


async def test_reintentar_mientras_se_aparta_espera_y_no_la_revive(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    fila = await local.subir(estado=EstadoImportacion.fallido)

    def reintentando(s: AsyncSession) -> Any:
        return importaciones.reintentar(s, local.rid, fila.id)

    async with (
        sin_confirmar(local, monkeypatch, local.purgando()) as purga,
        corre(local, reintentando) as otra,
    ):
        await espera_a(local, otra.c, purga.c)
        purga.seguir.set()
        vueltas, hecha = await terminan(purga, otra)
    # Al soltarla, la purga puede quitar la fila antes de que quien reintenta la lea, o no.
    assert isinstance(hecha, ErrorCarta)
    assert (hecha.http, hecha.mensaje) in {
        (409, importaciones.MENSAJE_SIN_CORRIDAS),
        (404, MENSAJE_YA_NO_ESTA),
    }
    assert not vueltas.sin_confirmar.fallos and local.hay(fila) == [False]
    assert await Procesador(local.fabrica, local.almacen).tomar() is None
    await local.vuelta_30()
    assert await local.filas() == set()


def _dando_de_baja(local: Local) -> Que:
    return lambda s: bajas.dar_de_baja(
        s, local.dueno, local.rid, nombre="Purgas", entro_en=datetime.now(UTC)
    )


@pytest.mark.parametrize("primero", ["la baja", "la purga"])
async def test_la_baja_y_la_purga_a_la_vez_terminan_las_dos(
    local: Local, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    """La baja cierra las que están a medias, así que las dos escriben la misma fila."""
    fila = await local.subir(estado=EstadoImportacion.pendiente)
    if primero == "la baja":
        async with sin_confirmar(local, monkeypatch, _dando_de_baja(local)) as baja:
            async with asyncio.timeout(ESPERA):
                assert await local.vuelta_30() == Vuelta(quedan=1)
            baja.seguir.set()
            [hecha] = await terminan(baja)
        assert (await local.leer(fila)).error_mensaje == bajas.MENSAJE_IMPORTACION
        assert await local.vuelta_30() == Vuelta(borradas=1)
    else:
        async with (
            sin_confirmar(local, monkeypatch, local.purgando()) as purga,
            corre(local, _dando_de_baja(local)) as baja,
        ):
            await espera_a(local, baja.c, purga.c)
            purga.seguir.set()
            vueltas, hecha = await terminan(purga, baja)
        assert not vueltas.sin_confirmar.fallos
        await local.vuelta_30()  # si la baja la tenía tomada al quitarla
    assert not isinstance(hecha, ErrorCarta), hecha
    assert await local.filas() == set() and local.hay(fila) == [False]


def test_el_mensaje_dice_el_plazo_de_la_purga() -> None:
    assert f" {PLAZO_SIN_CONFIRMAR_DIAS} días " in MENSAJE_YA_NO_ESTA
