"""T-4.79 · cambiar el logo y la dirección a la vez que otro restaurante, con **conexiones de verdad**.

El logo de un restaurante puede ser una foto de otro (su dirección, pegada a mano). Al dejarlo, el
archivo se anota a nombre del otro, y esa llave foránea necesita su fila; cambiar la dirección deja la
propia cerrada para las llaves foráneas. Dos que tenían el logo del otro se quedaban esperándose y uno
recibía un 500. `operadores.actualizar_restaurante` toma ahora las dos filas, por id, antes de escribir.

Cada cruce se fija con un testigo que tiene justo lo que las dos quieren, o deteniendo a una con lo que
ya tomó, y `espera_a` le pregunta a PostgreSQL si de verdad se esperaban (`tests/carreras_pruebas.py`).
Un abrazo mortal sale en `terminan`.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.core.firebase import obtener_verificador
from app.db.models import OperadorRestaurante, Platillo, Restaurante, RolOperador, Usuario
from app.main import app
from app.services import assets, bajas, fotos_sin_uso, operadores
from app.services.assets import AlmacenLocal
from app.services.cache_menu import cache_menu
from app.services.correo_comprobado import obtener_mandador
from app.services.fotos_sin_uso import Archivo, Vuelta
from tests import carreras_pruebas
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de
from tests.avisos_pruebas import cliente_confirmado
from tests.carreras_pruebas import corre, detenida, espera_a, sin_confirmar, terminan
from tests.correo_pruebas import Resend
from tests.integration.test_fotos_sin_uso import UNA, Local, _restaurante

Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]
AFUERA = "https://img.pruebas/logo.png"


@dataclass
class Escena:
    """Tres restaurantes con id de menor a mayor, creados (y puestos en la tabla) al revés: así se ve
    si alguien los toma como salgan y no por id."""

    motor: AsyncEngine
    almacen: AlmacenLocal
    r: list[Local]
    fotos: dict[UUID, Archivo]

    def foto(self, de: Local) -> str:
        return self.almacen.url_publica(self.fotos[de.rid].clave)

    def cambia(self, quien: Local, **cambios: Any) -> Que:
        """El `PATCH` del panel, sin la ruta."""

        async def que(s: AsyncSession) -> None:
            suyo = await s.get(Restaurante, quien.rid)
            assert suyo is not None
            await operadores.actualizar_restaurante(s, suyo, cambios)

        return que

    async def logos(self, *de_quien: tuple[Local, str | None]) -> None:
        """El último queda al final de la tabla."""
        async with self.r[0].fabrica() as s:
            for quien, logo in sorted(de_quien, key=lambda par: par[0].rid, reverse=True):
                await s.execute(
                    update(Restaurante).where(Restaurante.id == quien.rid).values(logo_url=logo)
                )
            await s.commit()

    async def guardado(self, quien: Local) -> tuple[str | None, str]:
        async with quien.fabrica() as s:
            fila = await s.execute(
                select(Restaurante.logo_url, Restaurante.slug).where(Restaurante.id == quien.rid)
            )
            logo, slug = fila.one()
            return logo, slug

    async def anotadas(self) -> set[Archivo]:
        return {archivo for local in self.r for archivo in await local.pendientes()}

    async def libre(self, quien: Local) -> bool:
        """¿Puede alguien editar ahora mismo ese restaurante?"""
        async with self.motor.connect() as c:
            try:
                await c.execute(
                    text("SELECT 1 FROM restaurante WHERE id = :r FOR NO KEY UPDATE NOWAIT"),
                    {"r": quien.rid},
                )
            except DBAPIError as error:
                assert getattr(error.orig, "sqlstate", None) == "55P03", error
                return False
            finally:
                await c.rollback()
            return True

    def con_las_fotos(self, *de: Local) -> Any:
        """Un testigo que anota esas fotos sin confirmar: quien las deje espera ahí, con lo que ya
        tomó. Es el momento que fijaba el guion con que se encontró (`c4_logo.py`)."""
        filas = ", ".join(
            f"('publico', '{a.clave}', '{a.restaurante_id}', clock_timestamp())"
            for a in sorted(self.fotos[x.rid] for x in de)
        )
        return carreras_pruebas.testigo(
            self,
            f"INSERT INTO foto_por_borrar (bucket, clave, restaurante_id, desde) VALUES {filas}",
        )

    def con_la_fila(self, de: Local) -> Any:
        """Un testigo que edita ese restaurante: las llaves foráneas hacia él sí pasan."""
        return carreras_pruebas.testigo(
            self, "SELECT 1 FROM restaurante WHERE id = :r FOR NO KEY UPDATE", r=de.rid
        )


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine, almacen: AlmacenLocal) -> AsyncIterator[Escena]:
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with AsyncExitStack() as pila:
        ids = sorted(uuid4() for _ in range(3))
        r = [
            await pila.enter_async_context(_restaurante(fabrica, almacen, rid))
            for rid in reversed(ids)
        ][::-1]
        fotos = {
            x.rid: Archivo("publico", f"platillos/{x.rid}/{uuid4().hex}-400x300.webp") for x in r
        }
        for foto in fotos.values():
            await almacen.guardar_publico(foto.clave, b"x", "image/webp", "")
        yield Escena(motor_pruebas, almacen, r, fotos)


def nueva() -> str:
    return f"nueva-{uuid4().hex[:12]}"


def codigo(respuesta: Any) -> str | None:
    return respuesta.codigo if isinstance(respuesta, ErrorCarta) else None


# ---------------------------------------------------------------------------------------------
# Cada uno con el logo de otro
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("direccion", [True, False], ids=["con direccion", "sin direccion"])
@pytest.mark.parametrize("primero", [0, 1])
async def test_dos_que_tenian_el_logo_del_otro(
    escena: Escena, primero: int, direccion: bool
) -> None:
    """El caso de la revisión: los dos quitan el logo y cambian su dirección en el mismo instante."""
    e, (uno, dos, _) = escena, escena.r
    await e.logos((uno, e.foto(dos)), (dos, e.foto(uno)))
    pide = {
        x.rid: {"logo_url": None, **({"slug": nueva()} if direccion else {})} for x in (uno, dos)
    }
    antes, despues = (uno, dos) if primero == 0 else (dos, uno)
    async with (
        e.con_las_fotos(uno, dos) as t,
        corre(e, e.cambia(antes, **pide[antes.rid])) as a,
    ):
        await espera_a(e, a.c, t)
        async with corre(e, e.cambia(despues, **pide[despues.rid])) as b:
            await espera_a(e, b.c, t, a.c)
            await t.s.rollback()
            assert await terminan(a, b) == [None, None]
    for x in (uno, dos):
        logo, slug = await e.guardado(x)
        assert logo is None and slug == pide[x.rid].get("slug", slug)
        assert set(await x.pendientes()) == {e.fotos[x.rid]}


@pytest.mark.parametrize("primero", [0, 1, 2])
async def test_tres_en_circulo(escena: Escena, primero: int) -> None:
    """Cada uno con el logo del siguiente: ninguno espera a quien lo espera."""
    e = escena
    await e.logos(*((x, e.foto(e.r[(i + 1) % 3])) for i, x in enumerate(e.r)))
    orden = e.r[primero:] + e.r[:primero]
    slugs = {x.rid: nueva() for x in orden}
    async with e.con_las_fotos(*e.r) as t, AsyncExitStack() as pila:
        van: list[Any] = []
        for x in orden:
            uno = await pila.enter_async_context(
                corre(e, e.cambia(x, logo_url=None, slug=slugs[x.rid]))
            )
            await espera_a(e, uno.c, t, *(otro.c for otro in van))
            van.append(uno)
        await t.s.rollback()
        assert await terminan(*van) == [None, None, None]
    for x in e.r:
        assert await e.guardado(x) == (None, slugs[x.rid])
        assert set(await x.pendientes()) == {e.fotos[x.rid]}


@pytest.mark.parametrize("quien", [0, 1], ids=["el de menor id", "el de mayor id"])
async def test_las_dos_filas_se_toman_por_id(escena: Escena, quien: int) -> None:
    """Quien cambia, sea cual sea su id, espera la fila menor sin tener la mayor."""
    e, (menor, mayor, _) = escena, escena.r
    cambia, dueno = (menor, mayor) if quien == 0 else (mayor, menor)
    await e.logos((menor, None), (mayor, None), (cambia, e.foto(dueno)))
    async with (
        e.con_la_fila(menor) as t,
        corre(e, e.cambia(cambia, logo_url=None, slug=nueva())) as a,
    ):
        await espera_a(e, a.c, t)
        assert await e.libre(mayor)
        await t.s.rollback()
        assert await terminan(a) == [None]
    # Y si espera la mayor, ya tiene la menor.
    await e.logos((cambia, e.foto(dueno)))
    async with (
        e.con_la_fila(mayor) as t,
        corre(e, e.cambia(cambia, logo_url=None, slug=nueva())) as a,
    ):
        await espera_a(e, a.c, t)
        assert not await e.libre(menor)
        await t.s.rollback()
        assert await terminan(a) == [None]


async def test_con_los_tiempos_el_orden_sigue_siendo_el_mismo(escena: Escena) -> None:
    """Las dos filas de `restaurante`, después `ajuste_restaurante` y al final la foto."""
    e, (dueno, quien, _) = escena, escena.r
    await e.logos((quien, e.foto(dueno)))
    cambios = {"logo_url": None, "slug": nueva(), "mesas_sin_movimiento": {"rojo_min": 45}}
    ajuste = "SELECT 1 FROM ajuste_restaurante WHERE restaurante_id = :r FOR NO KEY UPDATE"
    async with (
        carreras_pruebas.testigo(e, ajuste, r=quien.rid) as los_tiempos,
        e.con_las_fotos(dueno) as la_foto,
        corre(e, e.cambia(quien, **cambios)) as a,
    ):
        await espera_a(e, a.c, los_tiempos)
        assert [await e.libre(x) for x in (dueno, quien)] == [False, False]
        await los_tiempos.s.rollback()
        await espera_a(e, a.c, la_foto)
        await la_foto.s.rollback()
        assert await terminan(a) == [None]
    assert await e.guardado(quien) == (None, cambios["slug"])
    assert await e.anotadas() == {e.fotos[dueno.rid]}


@pytest.mark.parametrize(
    ("logo", "cambios"),
    [
        ("de otro", {"logo_url": None}),
        ("de otro", {"slug": "nueva"}),
        ("de otro", {"logo_url": "el mismo", "slug": "nueva"}),
        ("propio", {"logo_url": None, "slug": "nueva"}),
        ("de fuera", {"logo_url": None, "slug": "nueva"}),
        ("ninguno", {"logo_url": AFUERA, "slug": "nueva"}),
    ],
)
async def test_lo_demas_no_toca_la_fila_de_nadie(
    escena: Escena, logo: str, cambios: dict[str, Any]
) -> None:
    """Sin cambiar las dos cosas, o con un logo que no es de otro, nada cambió: termina aunque alguien
    esté editando los otros dos restaurantes."""
    e, (otro, quien, tercero) = escena, escena.r
    tenia = {
        "de otro": e.foto(otro),
        "propio": e.foto(quien),
        "de fuera": AFUERA,
        "ninguno": None,
    }[logo]
    await e.logos((quien, tenia))
    _, slug = await e.guardado(quien)
    pide = dict(cambios)
    if "slug" in pide:
        slug = pide["slug"] = nueva()
    if pide.get("logo_url") == "el mismo":
        pide["logo_url"] = tenia
    async with (
        e.con_la_fila(otro),
        e.con_la_fila(tercero),
        corre(e, e.cambia(quien, **pide)) as a,
    ):
        assert await terminan(a) == [None]
    assert await e.guardado(quien) == (pide.get("logo_url", tenia), slug)
    deja = {"de otro": otro, "propio": quien}.get(logo) if "logo_url" in cambios else None
    if pide.get("logo_url") == tenia:
        deja = None
    assert await e.anotadas() == ({e.fotos[deja.rid]} if deja else set())


# ---------------------------------------------------------------------------------------------
# La misma foto, o la misma dirección
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("cual", [0, 1])
async def test_quien_deja_su_propia_foto_y_otro_que_tambien_la_tenia(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, cual: int
) -> None:
    """El dueño ya cambió su dirección y va a anotar la foto; el otro la quita sin tocar la suya. Quien
    anota toma primero la fila del dueño: anotar y después esperarla dejaba la foto en la mano."""
    e = escena
    dueno, otro = e.r[cual], e.r[1 - cual]
    await e.logos((dueno, e.foto(dueno)), (otro, e.foto(dueno)))
    slug = nueva()
    async with (
        detenida(
            e, monkeypatch, fotos_sin_uso, "_anotar", e.cambia(dueno, logo_url=None, slug=slug)
        ) as a,
        corre(e, e.cambia(otro, logo_url=None)) as b,
    ):
        await espera_a(e, b.c, a.c)
        a.seguir.set()
        assert await terminan(a, b) == [None, None]
    assert await e.guardado(dueno) == (None, slug) and (await e.guardado(otro))[0] is None
    assert await e.anotadas() == {e.fotos[dueno.rid]}


@pytest.mark.parametrize("cual", [0, 1])
async def test_los_dos_piden_la_misma_direccion_y_llega_antes_quien_deja_el_logo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, cual: int
) -> None:
    """El que la pide sin más esperaba esa dirección con su propia fila en la mano, la que el primero
    necesitaba para anotar la foto."""
    e = escena
    dueno, quien = e.r[cual], e.r[1 - cual]
    await e.logos((quien, e.foto(dueno)))
    la_de_antes = await e.guardado(dueno)
    slug = nueva()
    async with (
        detenida(
            e, monkeypatch, fotos_sin_uso, "_anotar", e.cambia(quien, logo_url=None, slug=slug)
        ) as a,
        corre(e, e.cambia(dueno, slug=slug)) as b,
    ):
        await espera_a(e, b.c, a.c)
        a.seguir.set()
        una, otra = await terminan(a, b)
    assert una is None and codigo(otra) == "CONFLICTO" and otra.http == 409
    assert await e.guardado(quien) == (None, slug) and await e.guardado(dueno) == la_de_antes
    assert await e.anotadas() == {e.fotos[dueno.rid]}


@pytest.mark.parametrize("cual", [0, 1])
async def test_la_direccion_la_gana_el_otro_y_el_logo_se_queda(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, cual: int
) -> None:
    """409, y ni el logo ni la lista de fotos cambian: es todo o nada."""
    e = escena
    dueno, quien = e.r[cual], e.r[1 - cual]
    await e.logos((quien, e.foto(dueno)))
    la_de_antes = await e.guardado(quien)
    slug = nueva()
    async with (
        sin_confirmar(e, monkeypatch, e.cambia(dueno, slug=slug)) as a,
        corre(e, e.cambia(quien, logo_url=None, slug=slug)) as b,
    ):
        await espera_a(e, b.c, a.c)
        a.seguir.set()
        una, otra = await terminan(a, b)
    assert una is None and codigo(otra) == "CONFLICTO" and otra.http == 409
    assert await e.guardado(quien) == la_de_antes and await e.anotadas() == set()


@pytest.mark.parametrize("cual", [0, 1])
async def test_pedir_la_direccion_que_el_otro_esta_dejando(escena: Escena, cual: int) -> None:
    """Cada uno con el logo del otro, y el segundo pide la dirección que el primero deja: el primero
    termina y la dirección queda libre."""
    e = escena
    uno, dos = e.r[cual], e.r[1 - cual]
    await e.logos((uno, e.foto(dos)), (dos, e.foto(uno)))
    _, la_que_deja = await e.guardado(uno)
    slug = nueva()
    async with (
        e.con_las_fotos(uno, dos) as t,
        corre(e, e.cambia(uno, logo_url=None, slug=slug)) as a,
    ):
        await espera_a(e, a.c, t)
        async with corre(e, e.cambia(dos, logo_url=None, slug=la_que_deja)) as b:
            await espera_a(e, b.c, t, a.c)
            await t.s.rollback()
            assert await terminan(a, b) == [None, None]
    assert await e.guardado(uno) == (None, slug) and await e.guardado(dos) == (None, la_que_deja)
    assert await e.anotadas() == {e.fotos[uno.rid], e.fotos[dos.rid]}


# ---------------------------------------------------------------------------------------------
# El logo cambia mientras se esperan los candados
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("quien", [0, 1, 2])
async def test_el_mismo_restaurante_guarda_dos_veces_a_la_vez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, quien: int
) -> None:
    """El segundo leyó el logo de antes. Cuando el primero confirma, el logo ya es la foto de un
    tercero: el segundo suelta lo que tomó, espera la fila del tercero y anota la foto que él deja."""
    e = escena
    suyo = e.r[quien]
    viejo, tercero = (x for x in e.r if x is not suyo)
    await e.logos((suyo, e.foto(viejo)))
    slug = nueva()
    async with (
        e.con_la_fila(tercero) as t,
        sin_confirmar(
            e, monkeypatch, e.cambia(suyo, logo_url=e.foto(tercero), slug=nueva())
        ) as primero,
        corre(e, e.cambia(suyo, logo_url=None, slug=slug)) as segundo,
    ):
        await espera_a(e, segundo.c, primero.c)
        primero.seguir.set()
        await primero.tarea
        await espera_a(e, segundo.c, t)
        assert await e.libre(viejo)
        await t.s.rollback()
        assert await terminan(primero, segundo) == [None, None]
    assert await e.guardado(suyo) == (None, slug)
    assert await e.anotadas() == {e.fotos[viejo.rid], e.fotos[tercero.rid]}


@pytest.mark.parametrize("con_logo", [False, True], ids=["solo direccion", "con logo"])
async def test_dos_que_piden_la_direccion_del_otro(escena: Escena, con_logo: bool) -> None:
    """Cada uno marcó su fila y espera, en el índice único, la dirección que el otro está soltando. Ningún
    orden de candados lo evita: quien pierde recibe un 409, no un 500, y no cambia nada.

    El testigo hace de segundo: soltó la suya y pide la del primero cuando éste ya espera. Es el primero
    quien descubre el abrazo, porque el testigo tarda más en buscarlo."""
    e, (uno, dos, _) = escena, escena.r
    await e.logos((uno, e.foto(uno)))
    suyo, (_, la_del_otro) = await e.guardado(uno), await e.guardado(dos)
    cambios = {"slug": la_del_otro, **({"logo_url": None} if con_logo else {})}
    pide = text("UPDATE restaurante SET slug = :s WHERE id = :r")
    async with carreras_pruebas.testigo(e, "SET LOCAL deadlock_timeout = '10s'") as t:
        await t.s.execute(pide, {"s": nueva(), "r": dos.rid})
        async with corre(e, e.cambia(uno, **cambios)) as a:
            await espera_a(e, a.c, t)
            with pytest.raises(IntegrityError):  # al deshacerse, el primero se queda con la suya
                await t.s.execute(pide, {"s": suyo[1], "r": dos.rid})
            (respuesta,) = await terminan(a)
        await t.s.rollback()
    assert codigo(respuesta) == "CONFLICTO" and respuesta.http == 409
    assert await e.guardado(uno) == suyo
    assert await e.anotadas() == set()


async def test_subir_una_foto_mientras_se_deja_de_logo_y_cambia_la_direccion(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El original de esa foto ya estaba en la lista (la llave foránea no se pide) y la pública no: la
    subida tomaba el archivo y después pedía la fila del restaurante, que tenía quien esperaba el archivo."""
    e, x = escena, escena.r[0]
    uno, dos = x.platillos[:2]
    await x.subir(uno)
    await x.quitar(uno)
    await x.subir(dos)
    assert {a.bucket for a in await x.pendientes()} == {"privado"}
    async with x.fabrica() as s:
        logo = await s.scalar(select(Platillo.foto_url).where(Platillo.id == dos))
    await e.logos((x, logo))
    slug = nueva()

    async def sube(s: AsyncSession) -> None:
        await assets.poner_foto(s, x.dueno, uno, x.rid, UNA, x.almacen)

    deja = e.cambia(x, logo_url=None, slug=slug)
    async with (
        detenida(e, monkeypatch, fotos_sin_uso, "_anotar", deja) as a,
        corre(e, sube) as b,
    ):
        await espera_a(e, b.c, a.c)
        a.seguir.set()
        assert await terminan(a, b) == [None, None]
    assert await e.guardado(x) == (None, slug)


async def test_si_el_logo_no_deja_de_cambiar_es_un_409_y_suelta_todo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Un reintento con candados lleva tope: al agotarlo no cambió nada ni retiene a nadie."""
    e, (uno, suyo, tres) = escena, escena.r
    await e.logos((suyo, e.foto(uno)))
    _, slug = await e.guardado(suyo)
    tomar, veces = operadores._tomar_por_id, 0

    async def le_ganan(s: AsyncSession, ids: Any) -> None:
        nonlocal veces
        veces += 1
        await e.logos((suyo, e.foto((uno, tres)[veces % 2])))
        await tomar(s, ids)

    monkeypatch.setattr(operadores, "_tomar_por_id", le_ganan)
    async with e.r[0].fabrica() as s:
        with pytest.raises(ErrorCarta) as error:
            await e.cambia(suyo, logo_url=None, slug=nueva())(s)
        assert [await e.libre(x) for x in e.r] == [True, True, True]
    assert (error.value.codigo, error.value.http) == ("CONFLICTO", 409)
    assert veces == operadores.INTENTOS_LOGO
    assert await e.guardado(suyo) == (e.foto((uno, tres)[veces % 2]), slug)
    assert await e.anotadas() == set()


# ---------------------------------------------------------------------------------------------
# Con la baja del otro y con el trabajo que borra las fotos
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("antes", ["la baja", "el logo"])
@pytest.mark.parametrize("cual", [0, 1])
async def test_el_otro_restaurante_se_da_de_baja_mientras_tanto(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, antes: str, cual: int
) -> None:
    """La foto que se deja se anota igual: el archivo sigue ahí, aunque su restaurante esté cerrado."""
    e = escena
    dueno, quien = e.r[cual], e.r[1 - cual]
    await e.logos((quien, e.foto(dueno)))
    async with dueno.fabrica() as s:
        await s.execute(
            update(OperadorRestaurante)
            .where(OperadorRestaurante.restaurante_id == dueno.rid)
            .values(rol=RolOperador.propietario)
        )
        await s.commit()

    async def baja(s: AsyncSession) -> None:
        await bajas.dar_de_baja(
            s, dueno.dueno, dueno.rid, nombre="Fotos", entro_en=datetime.now(UTC)
        )

    slug = nueva()
    van = [baja, e.cambia(quien, logo_url=None, slug=slug)]
    if antes == "el logo":
        van.reverse()
    async with sin_confirmar(e, monkeypatch, van[0]) as a, corre(e, van[1]) as b:
        await espera_a(e, b.c, a.c)
        a.seguir.set()
        assert await terminan(a, b) == [None, None]
    assert await e.guardado(quien) == (None, slug)
    assert await e.anotadas() == {e.fotos[dueno.rid]}
    async with dueno.fabrica() as s:
        activo = select(Restaurante.activo).where(Restaurante.id == dueno.rid)
        assert await s.scalar(activo) is False


async def _vencida(e: Escena, de: Local) -> Archivo:
    """Su foto ya estaba en la lista desde hace 36 días (la dejó un platillo), y es un logo."""
    foto = e.fotos[de.rid]
    async with de.fabrica() as s:
        await fotos_sin_uso._anotar(s, de.rid, [foto])
        await s.commit()
    await de.envejecer(archivos={foto})
    return foto


async def test_el_trabajo_ya_miraba_la_foto_cuando_alguien_la_deja(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Para el trabajo todavía es un logo, así que quita su fila. Quien la deja espera a que termine y
    la vuelve a anotar: no queda un archivo que nadie revise."""
    e, (dueno, quien, _) = escena, escena.r
    await e.logos((quien, e.foto(dueno)))
    foto = await _vencida(e, dueno)

    async def ronda(s: AsyncSession) -> Vuelta:
        una_sola = async_sessionmaker(s.bind, expire_on_commit=False)
        return await fotos_sin_uso.borrar_pendientes(una_sola, e.almacen, ahora=datetime.now(UTC))

    async with (
        detenida(e, monkeypatch, fotos_sin_uso, "leer_uso", ronda) as a,
        corre(e, e.cambia(quien, logo_url=None, slug=nueva())) as b,
    ):
        await espera_a(e, b.c, a.c)
        a.seguir.set()
        vuelta, dejo = await terminan(a, b)
    assert dejo is None and (vuelta.borrados, vuelta.en_uso) == ([], 1)
    pendientes = await dueno.pendientes()
    assert set(pendientes) == {foto} and dueno.hay(foto)
    assert datetime.now(UTC) - pendientes[foto].desde < timedelta(minutes=1)


async def test_el_trabajo_no_toca_la_foto_que_alguien_esta_dejando(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e, (dueno, quien, _) = escena, escena.r
    await e.logos((quien, e.foto(dueno)))
    foto = await _vencida(e, dueno)
    async with sin_confirmar(e, monkeypatch, e.cambia(quien, logo_url=None, slug=nueva())) as a:
        vuelta = await asyncio.wait_for(dueno.vuelta(), carreras_pruebas.PLAZO)
        assert vuelta == Vuelta()
        a.seguir.set()
        assert await terminan(a) == [None]
    assert await dueno.vuelta() == Vuelta() and dueno.hay(foto)
    assert (await dueno.vuelta(en=timedelta(days=36))).recientes == 0
    assert await dueno.pendientes() == {} and not dueno.hay(foto)


async def test_la_foto_que_otro_sigue_usando_no_se_borra(escena: Escena) -> None:
    """Dos la tenían de logo y uno la deja. Está en la lista, que sólo dice «revisa ésta»: quien borra
    mira quién la usa, y ahí se queda."""
    e, (dueno, quien, tercero) = escena, escena.r
    await e.logos((quien, e.foto(dueno)), (tercero, e.foto(dueno)))
    await dueno.poner_logo(None, slug=nueva())
    await quien.poner_logo(None, slug=nueva())
    foto = e.fotos[dueno.rid]
    assert await e.anotadas() == {foto}
    await dueno.envejecer()
    vuelta = await dueno.vuelta()
    assert (vuelta.borrados, vuelta.en_uso) == ([], 1)
    assert dueno.hay(foto) and await dueno.pendientes() == {}


# ---------------------------------------------------------------------------------------------
# Por la ruta
# ---------------------------------------------------------------------------------------------


@dataclass
class Panel:
    e: Escena
    http: AsyncClient
    resend: Resend
    purgas: list[tuple[str, ...]]

    async def guarda(self, quien: Local, **cambios: Any) -> asyncio.Task[Any]:
        async with quien.fabrica() as s:
            uid = await s.scalar(select(Usuario.firebase_uid).where(Usuario.id == quien.dueno))
        assert uid is not None
        return asyncio.create_task(
            self.http.patch(
                f"/api/v1/admin/restaurantes/{quien.rid}",
                headers=cabecera_de(uid, correo="lupe@example.com"),
                json=cambios,
            )
        )

    async def esperan(self, *van: asyncio.Task[Any]) -> None:
        """Hasta que todas esas peticiones esperen un candado de esta base."""
        limite, cuantas = asyncio.get_running_loop().time() + carreras_pruebas.ESPERA, 0
        async with self.e.motor.connect() as c:
            while asyncio.get_running_loop().time() < limite:
                for tarea in van:
                    assert not tarea.done(), tarea.result().text
                sentencia = text(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                    "AND wait_event_type = 'Lock'"
                )
                cuantas = (await c.execute(sentencia)).scalar_one()
                await c.rollback()
                if cuantas == len(van):
                    return
                await asyncio.sleep(0.005)
        raise AssertionError(f"esperan {cuantas} de {len(van)}")


@pytest.fixture
async def panel(escena: Escena, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Panel]:
    async with escena.r[0].fabrica() as s:
        await s.execute(
            update(OperadorRestaurante)
            .where(OperadorRestaurante.restaurante_id.in_([x.rid for x in escena.r]))
            .values(rol=RolOperador.propietario)
        )
        await s.commit()
    resend, purgas, invalidar = Resend(), [], cache_menu.invalidar

    def anota(*slugs: str) -> None:
        purgas.append(tuple(sorted(slugs)))
        invalidar(*slugs)

    monkeypatch.setattr(cache_menu, "invalidar", anota)
    mandador = resend.mandador()
    app.dependency_overrides[obtener_verificador] = lambda: VERIFICADOR_DE_PRUEBA
    app.dependency_overrides[obtener_mandador] = lambda: mandador
    try:
        async with await cliente_confirmado() as http:
            yield Panel(escena, http, resend, purgas)
    finally:
        app.dependency_overrides.pop(obtener_verificador, None)
        app.dependency_overrides.pop(obtener_mandador, None)


async def test_por_la_ruta_guardan_los_dos_y_ninguno_recibe_un_500(panel: Panel) -> None:
    e, (uno, dos, _) = panel.e, panel.e.r
    await e.logos((uno, e.foto(dos)), (dos, e.foto(uno)))
    slugs = [nueva(), nueva()]
    async with e.con_las_fotos(uno, dos) as t:
        van = []
        for i, x in enumerate((uno, dos)):
            van.append(await panel.guarda(x, logo_url=None, slug=slugs[i]))
            await panel.esperan(*van)
        await t.s.rollback()
        respuestas = await asyncio.wait_for(asyncio.gather(*van), carreras_pruebas.PLAZO)
    assert [r.status_code for r in respuestas] == [200, 200], [r.text for r in respuestas]
    assert [(r.json()["logo_url"], r.json()["slug"]) for r in respuestas] == [
        (None, slugs[0]),
        (None, slugs[1]),
    ]


async def test_volver_a_tomar_las_filas_no_repite_ningun_efecto(
    panel: Panel, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El logo cambió mientras se esperaba y las filas se toman otra vez. El correo del botón sale una
    vez, la carta se vacía una vez, y la respuesta es la de siempre."""
    e, (viejo, suyo, tercero) = panel.e, panel.e.r
    await e.logos((suyo, e.foto(viejo)))
    _, de_antes = await e.guardado(suyo)
    tomar, tomas = operadores._tomar_por_id, []

    async def cuenta(s: AsyncSession, ids: Any) -> None:
        tomas.append(set(ids))
        await tomar(s, ids)

    slug, correo = nueva(), "avisos@laceiba.example"
    async with carreras_pruebas.testigo(
        e,
        "UPDATE restaurante SET logo_url = :logo WHERE id = :r",
        logo=e.foto(tercero),
        r=suyo.rid,
    ) as t:
        monkeypatch.setattr(operadores, "_tomar_por_id", cuenta)
        tarea = await panel.guarda(suyo, logo_url=None, slug=slug, email=correo)
        await panel.esperan(tarea)
        await t.s.commit()
        r = await asyncio.wait_for(tarea, carreras_pruebas.PLAZO)
    assert r.status_code == 200, r.text
    assert (r.json()["logo_url"], r.json()["slug"], r.json()["email"]) == (None, slug, correo)
    assert tomas == [{suyo.rid, viejo.rid}, {suyo.rid, tercero.rid}]
    assert panel.resend.a() == [correo]
    assert panel.purgas == [tuple(sorted((de_antes, slug)))]
    assert await e.anotadas() == {e.fotos[tercero.rid]}
