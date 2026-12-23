"""T-4.49 · el candado del restaurante, con dos conexiones reales (skill /pruebas §3).

Cuatro sitios toman la fila del restaurante para contar sin carreras: alta y edición del personal
(`personal._bloquear_restaurante`), alta de mesas (`mesas.crear_mesas`), subir o reintentar una
importación (`importaciones.bloquear_cuota`) y confirmarla (`importaciones.confirmar`). Con
`FOR UPDATE` chocaban con el `FOR KEY SHARE` que toma toda llave foránea hacia `restaurante`, y
editar a una persona mientras daba entrada a una mesa acababa en un abrazo mortal. Aquí se fija que:

1. con el restaurante tomado por cualquiera de los cuatro, quien entra a una mesa o da entrada no
   espera, y las parejas que se abrazaban terminan las dos;
2. los cuatro siguen esperándose entre sí, y con dos peticiones a la vez en el límite entra una;
3. confirmar una importación convive con el menú que se edita a mano, que antes la esperaba, y la
   base decide siempre si dos nombres son la misma categoría;
4. las filas de la persona y de la mesa, que esos servicios sí toman `FOR UPDATE`, no forman otro
   abrazo: quien las tiene ya no pide nada más;
5. reordenar el menú, que toma varias filas por id, no se abraza con quien las referencia en otro
   orden: la carta que se confirma y lo que un comensal armó antes de unirse;
6. (T-4.44) renombrar una categoría toma sus platillos por id, como reordenar, y confirmar una carta
   toma así las categorías que ya estaban; una que se está dando de baja detiene a la carta que iba a
   usarla.

**Nada de esperas fijas.** El cruce se ordena de tres formas: deteniendo al servicio en un punto
(`_detenida`), con un testigo que tiene justo lo que va después (`_testigo`), y preguntando a
PostgreSQL quién bloquea a quién (`_espera_a`) antes de dar el siguiente paso.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Coroutine
from contextlib import asynccontextmanager
from dataclasses import dataclass
from decimal import Decimal
from itertools import combinations_with_replacement, pairwise
from types import ModuleType
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import (
    CategoriaMenu,
    ImportacionMenu,
    ItemOrden,
    LlaveMesa,
    Mesa,
    OperadorRestaurante,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    RolPersonal,
    SesionGrupal,
    Usuario,
)
from app.schemas.importacion import ResultadoImportacion
from app.schemas.mesa import MAX_MESAS_ACTIVAS
from app.schemas.personal import MAX_PERSONAL_ACTIVO
from app.services import (
    ciclo,
    correcciones,
    entrada,
    importaciones,
    llaves,
    menu,
    mesas,
    orden,
    personal,
)
from app.services.entrada import AutorPersonal
from app.services.ilustraciones import clave_para_categoria
from tests.aparato_pruebas import autorizar
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import codigo_de_mesa, hash_de_pin_de_prueba

PIN = "1234"
PLAZO = 15.0  # para que un servicio termine: sólo se agota si algo se colgó
ESPERA = 4.0  # para que alguien llegue a un candado; menos que el `lock_timeout` de las pruebas


# ---------------------------------------------------------------------------
# El restaurante confirmado y las conexiones
# ---------------------------------------------------------------------------


@dataclass
class Local:
    """Un restaurante confirmado con su equipo, dos mesas y cuatro importaciones."""

    motor: AsyncEngine
    mesa: MesaReal
    otra_mesa: Mesa
    marisol: AutorPersonal  # da entrada desde su aparato
    luis: UUID
    listas: list[UUID]  # importaciones por confirmar
    fallidas: list[UUID]  # importaciones por reintentar

    @property
    def rid(self) -> UUID:
        return self.mesa.restaurante_id

    @property
    def persona(self) -> UUID:
        assert self.marisol.personal_id is not None
        return self.marisol.personal_id

    @property
    def aparato(self) -> UUID:
        assert self.marisol.aparato_id is not None
        return self.marisol.aparato_id

    async def contar(self, modelo: Any, *condiciones: Any) -> int:
        async with self.mesa.fabrica() as s:
            total = await s.scalar(
                select(func.count())
                .select_from(modelo)
                .where(modelo.restaurante_id == self.rid, *condiciones)
            )
            return int(total or 0)


def _revisado(*categorias: str) -> ResultadoImportacion:
    """Un borrador con un platillo por categoría."""
    return ResultadoImportacion.model_validate(
        {
            "categorias": [
                {
                    "nombre": nombre,
                    "orden": n,
                    "platillos": [
                        {
                            "nombre": f"Uno de {nombre}",
                            "precio": 20 + n,
                            "precio_confianza": "alta",
                        }
                    ],
                }
                for n, nombre in enumerate(categorias, start=1)
            ]
        }
    )


@pytest.fixture
async def local(motor_pruebas: AsyncEngine) -> AsyncIterator[Local]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        rid = mesa.restaurante_id
        async with mesa.fabrica() as s:
            usuario = Usuario(firebase_uid=f"uid-candado-{uuid4().hex[:12]}", provider="google")
            gente = [
                PersonalRestaurante(
                    restaurante_id=rid, nombre=nombre, pin_hash=hash_de_pin_de_prueba()
                )
                for nombre in ("Marisol", "Luis")
            ]
            otra = Mesa(restaurante_id=rid, numero=2, codigo_publico=codigo_de_mesa())
            s.add_all([usuario, *gente, otra])
            await s.flush()
            s.add(OperadorRestaurante(usuario_id=usuario.id, restaurante_id=rid))
            filas = [
                ImportacionMenu(
                    restaurante_id=rid,
                    solicitado_por=usuario.id,
                    archivo_url=f"importaciones/{rid}/{n}.pdf",
                    archivo_tipo="application/pdf",
                    estado=estado,
                    intentos=1,
                    resultado={} if estado == "listo" else None,
                )
                for n, estado in enumerate(("listo", "listo", "fallido", "fallido"))
            ]
            s.add_all(filas)
            await s.commit()
            aparato, _ = await autorizar(s, rid)
            escena = Local(
                motor=motor_pruebas,
                mesa=mesa,
                otra_mesa=otra,
                marisol=AutorPersonal(personal_id=gente[0].id, aparato_id=aparato.id),
                luis=gente[1].id,
                listas=[f.id for f in filas[:2]],
                fallidas=[f.id for f in filas[2:]],
            )
        try:
            yield escena
        finally:
            async with mesa.fabrica() as s:
                # Antes que el restaurante: la importación retiene a su usuario (`RESTRICT`).
                async with borrado_fisico(s):
                    for sentencia in (
                        "DELETE FROM importacion_menu WHERE restaurante_id = :r",
                        "DELETE FROM usuario WHERE id = :u",
                    ):
                        parametros = {"r": rid} if ":r" in sentencia else {"u": usuario.id}
                        await s.execute(text(sentencia), parametros)
                await s.commit()


@dataclass
class Conexion:
    """Una sesión sobre **una** conexión: su `pid` no cambia aunque el servicio confirme a medio
    camino (con el `NullPool` de las pruebas, cada transacción estrenaría conexión)."""

    s: AsyncSession
    pid: int


@asynccontextmanager
async def _conexion(local: Local) -> AsyncIterator[Conexion]:
    async with local.motor.connect() as c:
        pid = int((await c.execute(text("SELECT pg_backend_pid()"))).scalar_one())
        await c.rollback()
        async with AsyncSession(bind=c, expire_on_commit=False) as s:
            yield Conexion(s, pid)


async def _espera_a(local: Local, quien: Conexion, *a: Conexion) -> None:
    """Hasta que PostgreSQL diga que `quien` espera un candado, y que sólo lo detiene alguien de
    `a` (en una cola, al segundo lo detienen el que tiene el candado o el primero)."""
    limite = asyncio.get_running_loop().time() + ESPERA
    async with local.motor.connect() as c:
        while asyncio.get_running_loop().time() < limite:
            bloquean = set(
                (
                    await c.execute(text("SELECT pg_blocking_pids(:p)"), {"p": quien.pid})
                ).scalar_one()
            )
            if bloquean:
                assert bloquean <= {uno.pid for uno in a}, f"lo detiene {bloquean}"
                return
            await asyncio.sleep(0.005)
    raise AssertionError("la otra conexión nunca esperó el candado")


@asynccontextmanager
async def _testigo(local: Local, sentencia: str, **parametros: Any) -> AsyncIterator[Conexion]:
    """Una conexión que ya tiene un candado; `await t.s.rollback()` lo suelta."""
    async with _conexion(local) as t:
        await t.s.execute(text(sentencia), parametros)
        yield t


# Un `INSERT` espera; las lecturas y los candados de fila de los demás, no.
DETIENE_LOS_INSERT = "LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE"
APARATO = "SELECT 1 FROM aparato_personal WHERE id = :a FOR UPDATE"


@dataclass
class EnCurso:
    """Un servicio corriendo en su conexión."""

    c: Conexion
    tarea: asyncio.Task[Any]
    seguir: asyncio.Event


@asynccontextmanager
async def _corre(local: Local, que: Callable[[AsyncSession], Coroutine[Any, Any, Any]]) -> Any:
    """`que` corriendo en su propia conexión. Al salir, pase lo que pase, ya terminó."""
    async with _conexion(local) as c:
        tarea = asyncio.create_task(que(c.s))
        try:
            yield EnCurso(c, tarea, asyncio.Event())
        finally:
            await asyncio.wait({tarea}, timeout=PLAZO)
            tarea.cancel()
            await asyncio.gather(tarea, return_exceptions=True)


@asynccontextmanager
async def _detenida(
    local: Local,
    monkeypatch: pytest.MonkeyPatch,
    modulo: ModuleType,
    punto: str,
    que: Callable[[AsyncSession], Coroutine[Any, Any, Any]],
    *,
    antes: Callable[..., Awaitable[Any]] | None = None,
) -> AsyncIterator[EnCurso]:
    """`que` detenida al llegar a `modulo.punto`, con los candados que ya tomó. Sigue con
    `seguir.set()`. Sólo se detiene ella: la función queda como estaba en cuanto llega. `antes`
    corre justo antes de detenerse, con los argumentos del punto; lo que devuelva sin ser `None`
    es la respuesta del punto (una lectura que envejece mientras espera)."""
    original = getattr(modulo, punto)
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        previo = await antes(*a, **k) if antes is not None else None
        dentro.set()
        await seguir.wait()
        return previo if previo is not None else await original(*a, **k)

    async with _conexion(local) as c:
        with monkeypatch.context() as parche:
            parche.setattr(modulo, punto, lento)
            tarea = asyncio.create_task(que(c.s))
            llego = asyncio.create_task(dentro.wait())
            await asyncio.wait({tarea, llego}, timeout=PLAZO, return_when="FIRST_COMPLETED")
            llego.cancel()
        try:
            if tarea.done():
                raise AssertionError(f"terminó sin pasar por {punto}: {tarea}")
            assert dentro.is_set(), f"nunca llegó a {punto}"
            yield EnCurso(c, tarea, seguir)
        finally:
            seguir.set()
            await asyncio.wait({tarea}, timeout=PLAZO)
            tarea.cancel()
            await asyncio.gather(tarea, return_exceptions=True)


async def _termina_o_espera_a(local: Local, uno: EnCurso, *a: Conexion) -> None:
    """Hasta que `uno` termine o lo detenga alguien de `a`. Para un cruce que ya no se cierra: con
    el candado de antes espera (y el abrazo mortal sale en `_terminan`); hoy pasa de largo."""
    espera = asyncio.create_task(_espera_a(local, uno.c, *a))
    try:
        await asyncio.wait({uno.tarea, espera}, return_when="FIRST_COMPLETED")
        if not uno.tarea.done():
            await espera
    finally:
        espera.cancel()
        await asyncio.gather(espera, return_exceptions=True)


async def _terminan(*en_curso: EnCurso) -> list[Any]:
    """Las respuestas, en orden. Un abrazo mortal, o cualquier otro fallo de la base, sale aquí."""
    resultados = await asyncio.wait_for(
        asyncio.gather(*(e.tarea for e in en_curso), return_exceptions=True), PLAZO
    )
    for r in resultados:
        if isinstance(r, BaseException) and not isinstance(r, ErrorCarta):
            raise r
    return resultados


# ---------------------------------------------------------------------------
# Los cuatro sitios
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Sitio:
    """Quien toma el restaurante, y un punto por el que pasa con él en la mano."""

    modulo: ModuleType
    punto: str
    llamar: Callable[[Local, AsyncSession], Coroutine[Any, Any, Any]]


async def _alta(local: Local, s: AsyncSession) -> Any:
    return await personal.crear_personal(s, local.rid, uuid4().hex, RolPersonal.mesero, PIN)


async def _editar_a_luis(local: Local, s: AsyncSession) -> Any:
    return await personal.cambiar_personal(s, local.luis, local.rid, rol=RolPersonal.capitan)


async def _crear_mesas(local: Local, s: AsyncSession) -> Any:
    return await mesas.crear_mesas(s, local.rid, 2, 4)


async def _reintentar(local: Local, s: AsyncSession) -> Any:
    return await importaciones.reintentar(s, local.rid, local.fallidas.pop())


async def _confirmar(local: Local, s: AsyncSession) -> Any:
    return await importaciones.confirmar(
        s, local.rid, local.listas.pop(), _revisado("Tacos", "Postres")
    )


SITIOS = {
    "alta-de-personal": Sitio(personal, "_confirmar", _alta),
    "edicion-de-personal": Sitio(personal, "_confirmar", _editar_a_luis),
    "alta-de-mesas": Sitio(mesas, "_codigos_libres", _crear_mesas),
    "cuota-de-importaciones": Sitio(importaciones, "exigir_cuota_del_dia", _reintentar),
    "confirmar-importacion": Sitio(importaciones, "_categorias_activas", _confirmar),
}


@pytest.mark.parametrize("nombre", SITIOS)
async def test_con_el_restaurante_tomado_nadie_espera_para_entrar_ni_para_dar_entrada(
    local: Local, monkeypatch: pytest.MonkeyPatch, nombre: str
) -> None:
    """Con `FOR UPDATE`, el `INSERT` de la llave o de la sesión se quedaba esperando a que el
    dueño terminara: aquí el sitio sigue detenido cuando los dos ya acabaron."""
    sitio = SITIOS[nombre]
    async with _detenida(
        local, monkeypatch, sitio.modulo, sitio.punto, lambda s: sitio.llamar(local, s)
    ) as a:
        async with local.mesa.fabrica() as s:
            dada = await llaves.dar_del_personal(s, local.rid, local.mesa.mesa.id, local.marisol)
        async with local.mesa.fabrica() as s:
            entro = await entrada.entrar(s, None, llave=dada.token)
        assert entro.miembro.sesion_id == entro.sesion.id
        assert not a.tarea.done()
        a.seguir.set()
        await _terminan(a)


@pytest.mark.parametrize(
    ("primero", "segundo"),
    [
        pytest.param(*pareja, id="+".join(pareja))
        for pareja in combinations_with_replacement(SITIOS, 2)
    ],
)
async def test_quien_cuenta_con_el_restaurante_tomado_se_espera_entre_si(
    local: Local, monkeypatch: pytest.MonkeyPatch, primero: str, segundo: str
) -> None:
    """Lo que cuidan los topes: dos que cuentan nunca lo hacen a la vez, sean del mismo sitio o
    de dos distintos."""
    uno, dos = SITIOS[primero], SITIOS[segundo]
    async with _detenida(
        local, monkeypatch, uno.modulo, uno.punto, lambda s: uno.llamar(local, s)
    ) as a:
        async with _corre(local, lambda s: dos.llamar(local, s)) as b:
            await _espera_a(local, b.c, a.c)
            a.seguir.set()
            resultados = await _terminan(a, b)
    assert not [r for r in resultados if isinstance(r, ErrorCarta)], resultados


# ---------------------------------------------------------------------------
# Las parejas que se abrazaban
# ---------------------------------------------------------------------------


async def _renombrar(local: Local, s: AsyncSession) -> Any:
    return await personal.cambiar_personal(s, local.persona, local.rid, nombre="Marisol R.")


async def _dar_de_baja(local: Local, s: AsyncSession) -> Any:
    return await personal.cambiar_personal(s, local.persona, local.rid, activo=False)


async def _otro_pin(local: Local, s: AsyncSession) -> Any:
    return await personal.reasignar_pin(s, local.persona, local.rid, "5678")


EDICIONES = {"nombre": _renombrar, "baja": _dar_de_baja, "pin": _otro_pin}


async def _dar_entrada(local: Local, s: AsyncSession) -> Any:
    return await llaves.dar_del_personal(s, local.rid, local.mesa.mesa.id, local.marisol)


# El `INSERT` revisa sus llaves foráneas en el orden en que se crearon. `pg_restore` las crea por
# nombre, y en una base restaurada (la de `scripts/probar_restauracion.sh`) el aparato iría antes
# que la persona: el escenario no se armaría.
ORDEN_DE_LA_LLAVE = [
    "fk_llave_mesa_personal_id",
    "fk_llave_mesa_aparato_id",
    "fk_llave_mesa_restaurante_id",
]
ORDEN_ACTUAL = """
    SELECT c.conname FROM pg_trigger t JOIN pg_constraint c ON c.oid = t.tgconstraint
    WHERE t.tgrelid = 'llave_mesa'::regclass AND c.conname = ANY(:nombres)
      AND t.tgfoid = '"RI_FKey_check_ins"'::regproc
    ORDER BY t.tgname
"""


async def _ordenar_las_llaves_foraneas(local: Local) -> None:
    async with local.motor.begin() as c:
        actual = await c.execute(text(ORDEN_ACTUAL), {"nombres": ORDEN_DE_LA_LLAVE})
        if list(actual.scalars()) == ORDEN_DE_LA_LLAVE:
            return
        for nombre in ORDEN_DE_LA_LLAVE:
            definicion = await c.execute(
                text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = :n"),
                {"n": nombre},
            )
            regla = definicion.scalar_one()
            await c.execute(text(f"ALTER TABLE llave_mesa DROP CONSTRAINT {nombre}"))
            await c.execute(text(f"ALTER TABLE llave_mesa ADD CONSTRAINT {nombre} {regla}"))


@pytest.mark.parametrize("edicion", EDICIONES)
async def test_editar_a_quien_esta_dando_entrada_a_una_mesa_no_se_abraza(
    local: Local, edicion: str
) -> None:
    """**El 500 de esta tarea.** El `INSERT` de la llave revisa sus llaves foráneas en orden: la
    persona, su aparato y, después, el restaurante. El testigo tiene el aparato, así que «Dar
    entrada» se queda con la persona en la mano; la edición toma el restaurante y espera a la
    persona; al soltar el aparato, «Dar entrada» pide el restaurante. Con `FOR UPDATE` ahí se
    cerraba el círculo y PostgreSQL mataba a una de las dos."""
    await _ordenar_las_llaves_foraneas(local)
    async with (
        _testigo(local, APARATO, a=local.aparato) as testigo,
        _corre(local, lambda s: _dar_entrada(local, s)) as dar,
    ):
        await _espera_a(local, dar.c, testigo)
        async with _corre(local, lambda s: EDICIONES[edicion](local, s)) as editar:
            await _espera_a(local, editar.c, dar.c)
            await testigo.s.rollback()
            dada, editada = await _terminan(dar, editar)
    assert not isinstance(dada, ErrorCarta) and not isinstance(editada, ErrorCarta)
    assert await local.contar(LlaveMesa, LlaveMesa.id == dada.id) == 1
    assert await local.contar(
        PersonalRestaurante, PersonalRestaurante.id == local.persona, PersonalRestaurante.activo
    ) == (0 if edicion == "baja" else 1)


async def _platillo_por_cancelar(local: Local) -> tuple[UUID, UUID]:
    """Una ronda que la cocina no ha empezado: (sesión, ítem)."""
    ana = await local.mesa.comensal()
    await local.mesa.agregar(ana)
    await local.mesa.confirmar(ana)
    async with local.mesa.fabrica() as s:
        item_id = await s.scalar(
            select(ItemOrden.id)
            .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
            .where(OrdenPersonal.sesion_id == ana.sesion_id)
        )
    assert item_id is not None
    return ana.sesion_id, item_id


@pytest.mark.parametrize("edicion", EDICIONES)
async def test_editar_a_quien_esta_cancelando_un_platillo_no_se_abraza(
    local: Local, edicion: str
) -> None:
    """El mismo abrazo con otra acción del personal: cancelar escribe primero el platillo, con
    quién lo canceló (toma a la persona), y después la marca (pide el restaurante). El testigo
    detiene justo el `INSERT` de la marca. (Validar un pago, por ejemplo, no se abrazaba: deja
    antes la marca, que pide el restaurante y luego a la persona, en el orden de la edición.)"""
    sesion_id, item_id = await _platillo_por_cancelar(local)
    async with (
        _testigo(local, DETIENE_LOS_INSERT.format("marca_ciclo")) as testigo,
        _corre(
            local,
            lambda s: correcciones.cancelar_item(s, local.rid, sesion_id, item_id, local.marisol),
        ) as cancelar,
    ):
        await _espera_a(local, cancelar.c, testigo)
        async with _corre(local, lambda s: EDICIONES[edicion](local, s)) as editar:
            await _espera_a(local, editar.c, cancelar.c)
            await testigo.s.rollback()
            resultados = await _terminan(cancelar, editar)
    assert not [r for r in resultados if isinstance(r, ErrorCarta)], resultados
    async with local.mesa.fabrica() as s:
        item = await s.get_one(ItemOrden, item_id)
        assert (item.estado, item.cancelado_por_personal_id) == (
            "cancelado_personal",
            local.persona,
        )


# ---------------------------------------------------------------------------
# Los topes, con dos peticiones a la vez en el límite
# ---------------------------------------------------------------------------


async def _a_la_vez(
    local: Local, *que: Callable[[AsyncSession], Coroutine[Any, Any, Any]]
) -> tuple[list[Any], list[ErrorCarta]]:
    """Las dos esperan ya el restaurante cuando se suelta. Regresa lo que entró y lo que no."""
    async with (
        _testigo(
            local, "SELECT 1 FROM restaurante WHERE id = :r FOR NO KEY UPDATE", r=local.rid
        ) as testigo,
        _corre(local, que[0]) as a,
        _corre(local, que[1]) as b,
    ):
        for c in (a.c, b.c):
            await _espera_a(local, c, testigo, a.c, b.c)
        await testigo.s.rollback()
        resultados = await _terminan(a, b)
    return (
        [r for r in resultados if not isinstance(r, ErrorCarta)],
        [r for r in resultados if isinstance(r, ErrorCarta)],
    )


async def _llenar_personal(local: Local, activas: int) -> UUID:
    """Deja `activas` personas activas y una de baja, que regresa."""
    faltan = activas - await local.contar(PersonalRestaurante, PersonalRestaurante.activo)
    pin_hash = hash_de_pin_de_prueba()
    async with local.mesa.fabrica() as s:
        s.add_all(
            PersonalRestaurante(restaurante_id=local.rid, nombre=f"P{n}", pin_hash=pin_hash)
            for n in range(faltan)
        )
        de_baja = PersonalRestaurante(
            restaurante_id=local.rid, nombre="De baja", pin_hash=pin_hash, activo=False
        )
        s.add(de_baja)
        await s.commit()
        return de_baja.id


@pytest.mark.parametrize("pareja", ["alta-y-alta", "alta-y-reactivar", "reactivar-y-alta"])
async def test_con_un_solo_lugar_en_el_equipo_entra_una_persona(local: Local, pareja: str) -> None:
    de_baja = await _llenar_personal(local, MAX_PERSONAL_ACTIVO - 1)
    acciones: dict[str, Callable[[AsyncSession], Coroutine[Any, Any, Any]]] = {
        "alta": lambda s: _alta(local, s),
        "reactivar": lambda s: personal.cambiar_personal(s, de_baja, local.rid, activo=True),
    }
    una, otra = pareja.split("-y-")
    entraron, rechazadas = await _a_la_vez(local, acciones[una], acciones[otra])
    assert len(entraron) == 1
    assert [e.http for e in rechazadas] == [422]
    activas = await local.contar(PersonalRestaurante, PersonalRestaurante.activo)
    assert activas == MAX_PERSONAL_ACTIVO == 50


async def test_con_lugar_para_una_mesa_entra_una(local: Local) -> None:
    ya = await local.contar(Mesa)
    async with local.mesa.fabrica() as s:
        s.add_all(
            Mesa(restaurante_id=local.rid, numero=n, codigo_publico=codigo_de_mesa())
            for n in range(ya + 1, MAX_MESAS_ACTIVAS)
        )
        await s.commit()
    creadas, rechazadas = await _a_la_vez(
        local,
        lambda s: mesas.crear_mesas(s, local.rid, 1, 4),
        lambda s: mesas.crear_mesas(s, local.rid, 1, 4),
    )
    assert [m.numero for (m,) in creadas] == [MAX_MESAS_ACTIVAS]
    assert [e.http for e in rechazadas] == [422]
    assert await local.contar(Mesa, Mesa.activa) == MAX_MESAS_ACTIVAS == 500


async def test_una_importacion_confirmada_dos_veces_a_la_vez_deja_un_menu(local: Local) -> None:
    platillos = await local.contar(Platillo)
    importacion_id = local.listas[0]

    async def confirmar(s: AsyncSession) -> Any:
        return await importaciones.confirmar(s, local.rid, importacion_id, _revisado("Tacos"))

    confirmadas, rechazadas = await _a_la_vez(local, confirmar, confirmar)
    assert len(confirmadas) == 1
    assert [(e.http, e.codigo) for e in rechazadas] == [(409, "IMPORTACION_YA_CONFIRMADA")]
    assert await local.contar(CategoriaMenu, CategoriaMenu.nombre == "Tacos") == 1
    assert await local.contar(Platillo) == platillos + 1


async def test_alta_de_mesas_a_mano_mientras_se_confirma_una_importacion(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La mezcla de caminos: las mesas esperan a que termine la confirmación y las dos cosas
    quedan completas."""
    ya, platillos = await local.contar(Mesa), await local.contar(Platillo)
    sitio = SITIOS["confirmar-importacion"]
    async with _detenida(
        local, monkeypatch, sitio.modulo, sitio.punto, lambda s: sitio.llamar(local, s)
    ) as confirmar:
        async with _corre(local, lambda s: mesas.crear_mesas(s, local.rid, 3, 4)) as alta:
            await _espera_a(local, alta.c, confirmar.c)
            confirmar.seguir.set()
            confirmada, creadas = await _terminan(confirmar, alta)
    assert confirmada.estado.value == "confirmado"
    assert [m.numero for m in creadas] == [ya + 1, ya + 2, ya + 3]
    assert await local.contar(Platillo) == platillos + 2


# ---------------------------------------------------------------------------
# Confirmar una importación con el menú que se edita a mano
# ---------------------------------------------------------------------------
#
# `menu.crear_categoria` no toma el restaurante, pero su llave foránea sí lo pedía: con `FOR
# UPDATE`, una categoría a medio crear detenía la confirmación hasta poder verla y reutilizarla.
# Ya no se esperan, así que la confirmación tiene que encontrarla en el momento de crear la suya.


async def _categorias_y_platillos(local: Local) -> list[tuple[str, int]]:
    """Las categorías activas con su número de platillos."""
    async with local.mesa.fabrica() as s:
        filas = await s.execute(
            select(CategoriaMenu.nombre, func.count(Platillo.id))
            .outerjoin(Platillo, Platillo.categoria_id == CategoriaMenu.id)
            .where(CategoriaMenu.restaurante_id == local.rid, CategoriaMenu.activa)
            .group_by(CategoriaMenu.id)
            .order_by(CategoriaMenu.nombre)
        )
        return [(nombre, cuantos) for nombre, cuantos in filas]


async def _menu_en_orden(local: Local) -> list[tuple[str, int]]:
    """Las categorías activas como las lista el panel, con su `orden`."""
    async with local.mesa.fabrica() as s:
        filas = await menu.listar_categorias(s, local.rid, activa=True)
        return [(c.nombre, c.orden) for c in filas]


async def test_confirmar_reutiliza_la_categoria_que_el_dueno_esta_creando_a_mano(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La categoría a mano ya está escrita y sin confirmar cuando la importación llega a crear la
    suya: la espera y pone ahí sus platillos. Las demás van después, en el orden de la carta y sin
    empates: con uno, el listado desempata por nombre y «Postres» saldría antes que «tacos»."""

    async def ya_escrita(sesion: AsyncSession, *_: Any) -> None:
        await sesion.flush()

    async with _detenida(
        local,
        monkeypatch,
        menu,
        "confirmar",
        lambda s: menu.crear_categoria(s, local.rid, "tacos "),
        antes=ya_escrita,
    ) as a_mano:
        async with _corre(local, lambda s: _confirmar(local, s)) as confirmar:
            await _espera_a(local, confirmar.c, a_mano.c)
            a_mano.seguir.set()
            await _terminan(a_mano, confirmar)
    assert await _categorias_y_platillos(local) == [
        ("Bebidas", 1),
        ("Postres", 1),
        ("tacos ", 1),
    ]
    assert await _menu_en_orden(local) == [("Bebidas", 1), ("tacos ", 2), ("Postres", 3)]


async def test_confirmar_reutiliza_la_categoria_que_aparecio_mientras_trabajaba(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La importación ya leyó qué categorías hay cuando el dueño crea una con el mismo nombre y le
    pone un platillo. Con `FOR UPDATE` se abrazaban (la nueva esperaba al restaurante, y la
    confirmación, al nombre). Los platillos de la importación van después del que ya estaba, y las
    categorías quedan como si la del dueño hubiera estado desde antes: la suya primero."""

    async def postres_a_mano(s: AsyncSession) -> None:
        categoria = await menu.crear_categoria(s, local.rid, "Postres")
        s.add(
            Platillo(
                restaurante_id=local.rid,
                categoria_id=categoria.id,
                nombre="Flan",
                precio=Decimal(40),
                orden=1,
            )
        )
        await s.commit()

    sitio = SITIOS["confirmar-importacion"]
    async with _detenida(
        local,
        monkeypatch,
        sitio.modulo,
        sitio.punto,
        lambda s: sitio.llamar(local, s),
        antes=importaciones._categorias_activas,
    ) as confirmar:
        async with _corre(local, postres_a_mano) as a_mano:
            await _terminan(a_mano)
            assert not confirmar.tarea.done()
            confirmar.seguir.set()
            await _terminan(confirmar)
    assert await _categorias_y_platillos(local) == [("Bebidas", 1), ("Postres", 2), ("Tacos", 1)]
    assert await _menu_en_orden(local) == [("Bebidas", 1), ("Postres", 2), ("Tacos", 3)]
    async with local.mesa.fabrica() as s:
        filas = await s.execute(
            select(Platillo.nombre, Platillo.orden)
            .join(CategoriaMenu, CategoriaMenu.id == Platillo.categoria_id)
            .where(CategoriaMenu.restaurante_id == local.rid, CategoriaMenu.nombre == "Postres")
            .order_by(Platillo.orden)
        )
        assert [tuple(f) for f in filas] == [("Flan", 1), ("Uno de Postres", 2)]


async def test_la_categoria_que_aparece_con_el_mismo_orden_no_empata_con_las_de_la_carta(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La importación ya contó: a «Tacos» le toca el 2. El dueño crea «Postres» y también le toca el
    2. No basta con seguir contando después de ella: «Tacos» ya está escrita con ese número."""
    async with _detenida(
        local,
        monkeypatch,
        importaciones,
        "_crear_o_reutilizar",
        lambda s: _confirmar(local, s),
    ) as confirmar:
        async with local.mesa.fabrica() as s:
            assert (await menu.crear_categoria(s, local.rid, "Postres")).orden == 2
        confirmar.seguir.set()
        await _terminan(confirmar)
    assert await _menu_en_orden(local) == [("Bebidas", 1), ("Postres", 2), ("Tacos", 3)]


async def test_confirmar_crea_la_categoria_si_la_que_aparecio_ya_se_dio_de_baja(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La del dueño aparece antes de crear la nuestra y se da de baja antes de leerla: no hay cuál
    reutilizar y la importación crea la suya."""
    leer, lecturas = importaciones._categorias_activas, 0

    async def leer_con_el_dueno_en_medio(*a: Any) -> Any:
        nonlocal lecturas
        lecturas += 1
        antes = await leer(*a) if lecturas == 1 else None
        async with local.mesa.fabrica() as s:
            if lecturas == 1:
                await menu.crear_categoria(s, local.rid, "Postres")
            else:
                await s.execute(
                    update(CategoriaMenu)
                    .where(
                        CategoriaMenu.restaurante_id == local.rid, CategoriaMenu.nombre == "Postres"
                    )
                    .values(activa=False)
                )
                await s.commit()
        return antes if antes is not None else await leer(*a)

    monkeypatch.setattr(importaciones, "_categorias_activas", leer_con_el_dueno_en_medio)
    async with local.mesa.fabrica() as s:
        await _confirmar(local, s)
    assert lecturas == 2
    assert await _categorias_y_platillos(local) == [
        ("Bebidas", 1),
        ("Postres", 1),
        ("Tacos", 1),
    ]
    assert await local.contar(CategoriaMenu, CategoriaMenu.nombre == "Postres") == 2


async def _bebidas(local: Local) -> UUID:
    async with local.mesa.fabrica() as s:
        id_ = await s.scalar(
            select(CategoriaMenu.id).where(
                CategoriaMenu.restaurante_id == local.rid, CategoriaMenu.nombre == "Bebidas"
            )
        )
        assert id_ is not None
        return id_


async def _dar_de_baja_bebidas(local: Local, s: AsyncSession) -> None:
    categoria = await s.get(CategoriaMenu, await _bebidas(local))
    assert categoria is not None
    await menu.desactivar_categoria(s, categoria)


async def _donde_quedo(local: Local, platillo: str) -> tuple[str, bool]:
    async with local.mesa.fabrica() as s:
        fila = (
            await s.execute(
                select(CategoriaMenu.nombre, CategoriaMenu.activa)
                .join(Platillo, Platillo.categoria_id == CategoriaMenu.id)
                .where(Platillo.restaurante_id == local.rid, Platillo.nombre == platillo)
            )
        ).one()
        return fila.nombre, fila.activa


async def test_confirmar_espera_la_baja_de_la_categoria_y_no_deja_ahi_sus_platillos(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """T-4.44. La baja de «Bebidas» ya está escrita y sin confirmar cuando la carta lee qué
    categorías hay. Sin esperarla la veía activa y sus platillos caían en una categoría de baja: el
    dueño confirmaba su carta y no los encontraba en el menú."""

    async def ya_escrita(sesion: AsyncSession, *_: Any) -> None:
        await sesion.flush()

    async with _detenida(
        local,
        monkeypatch,
        menu,
        "confirmar",
        lambda s: _dar_de_baja_bebidas(local, s),
        antes=ya_escrita,
    ) as baja:
        async with _corre(
            local,
            lambda s: importaciones.confirmar(
                s, local.rid, local.listas.pop(), _revisado("Bebidas")
            ),
        ) as confirmar:
            await _termina_o_espera_a(local, confirmar, baja.c)
            baja.seguir.set()
            await _terminan(baja, confirmar)
    assert await _donde_quedo(local, "Uno de Bebidas") == ("Bebidas", True)
    assert await _donde_quedo(local, "Café") == ("Bebidas", False)


async def test_dar_de_baja_la_categoria_que_usa_una_carta_espera_a_que_termine(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """T-4.44, el otro orden: la carta ya la leyó. La baja va después y se lleva también lo que la
    carta agregó, como si el dueño la hubiera pulsado un momento más tarde."""
    async with _detenida(
        local,
        monkeypatch,
        importaciones,
        "_siguiente_orden",
        lambda s: importaciones.confirmar(s, local.rid, local.listas.pop(), _revisado("Bebidas")),
    ) as confirmar:
        async with _corre(local, lambda s: _dar_de_baja_bebidas(local, s)) as baja:
            await _termina_o_espera_a(local, baja, confirmar.c)
            assert not baja.tarea.done(), "la baja se adelantó a la carta que ya usaba la categoría"
            confirmar.seguir.set()
            await _terminan(confirmar, baja)
    assert await _donde_quedo(local, "Uno de Bebidas") == ("Bebidas", False)


async def test_la_categoria_que_aparece_mientras_se_reordena_el_menu_no_se_abraza(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """T-4.44. La carta ya tiene «Alta» y le falta «Postres», que el dueño acaba de crear y que
    reordenar tiene en la mano mientras espera «Alta». Si la relectura la esperara, se cerraría el
    círculo: se rinde con el 409 de siempre, sin escribir nada, y reordenar termina."""
    alta, baja = _ids_opuestos()
    async with local.mesa.fabrica() as s:
        s.add(CategoriaMenu(id=alta, restaurante_id=local.rid, nombre="Alta", orden=8))
        await s.commit()
    async with _detenida(
        local,
        monkeypatch,
        importaciones,
        "_crear_o_reutilizar",
        lambda s: importaciones.confirmar(
            s, local.rid, local.listas[-1], _revisado("Alta", "Postres")
        ),
    ) as confirmar:
        async with local.mesa.fabrica() as s:
            s.add(CategoriaMenu(id=baja, restaurante_id=local.rid, nombre="Postres", orden=9))
            await s.commit()
        async with _corre(
            local, lambda s: menu.reordenar_categorias(s, local.rid, [baja, alta])
        ) as mover:
            await _espera_a(local, mover.c, confirmar.c)
            confirmar.seguir.set()
            confirmada, movidas = await _terminan(confirmar, mover)
    assert isinstance(confirmada, ErrorCarta)
    assert (confirmada.http, confirmada.mensaje) == (409, importaciones.MENSAJE_MENU_CAMBIANDO)
    assert [c.nombre for c in movidas] == ["Postres", "Alta", "Bebidas"]
    assert dict(await _categorias_y_platillos(local)) == {"Alta": 0, "Bebidas": 1, "Postres": 0}


ESPACIOS = {
    "duro": "Platos\u00a0fuertes",
    "duro-y-normal": "Platos \u00a0 fuertes",
    "doble": "Platos  fuertes",
    "fino-duro": "Platos\u202ffuertes",
}


@pytest.mark.parametrize("escrito", ESPACIOS.values(), ids=ESPACIOS)
async def test_un_nombre_con_espacios_raros_del_pdf_no_crea_una_categoria_gemela(
    local: Local, escrito: str
) -> None:
    """T-4.44. El modelo copia el espacio duro del PDF: «Platos fuertes» dos veces en el menú, y
    ningún dueño ve por qué."""
    async with local.mesa.fabrica() as s:
        await menu.crear_categoria(s, local.rid, "Platos fuertes")
    await _confirmar_con(local, escrito)
    assert dict(await _categorias_y_platillos(local)) == {"Bebidas": 1, "Platos fuertes": 1}


# Python y PostgreSQL no bajan igual a minúsculas, y PostgreSQL tampoco se parece a sí mismo: depende
# del `LC_CTYPE` de la base (`C` en la nube de las sesiones, `en_US.utf8` en la CI). Las dos primeras
# difieren en todas; las otras dos, sólo en `C`.
NOMBRES = ["İSKENDER", "ΣΑΛΑΤΕΣ", "CAFÉ", "BEBIDAS FRÍAS"]


async def _confirmar_con(local: Local, *categorias: str) -> Any:
    """Con plazo propio: una confirmación que no termina falla aquí y no cuelga la suite."""
    async with local.mesa.fabrica() as s:
        return await asyncio.wait_for(
            importaciones.confirmar(s, local.rid, local.listas.pop(), _revisado(*categorias)),
            PLAZO,
        )


@pytest.mark.parametrize("nombre", NOMBRES)
async def test_confirmar_reutiliza_una_categoria_que_python_bajaria_distinto(
    local: Local, nombre: str
) -> None:
    async with local.mesa.fabrica() as s:
        await menu.crear_categoria(s, local.rid, nombre)
    await _confirmar_con(local, "Tacos", nombre)
    assert await _menu_en_orden(local) == [("Bebidas", 1), (nombre, 2), ("Tacos", 3)]
    assert dict(await _categorias_y_platillos(local)) == {"Bebidas": 1, nombre: 1, "Tacos": 1}


@pytest.mark.parametrize("nombre", NOMBRES)
async def test_confirmar_encuentra_la_que_aparecio_aunque_python_la_baje_distinto(
    local: Local, monkeypatch: pytest.MonkeyPatch, nombre: str
) -> None:
    """Lo mismo en la relectura: la categoría aparece cuando la importación ya leyó las que había.
    Bajándola en Python no la encontraba nunca, y giraba con el restaurante tomado."""
    async with _detenida(
        local,
        monkeypatch,
        importaciones,
        "_categorias_activas",
        lambda s: importaciones.confirmar(s, local.rid, local.listas.pop(), _revisado(nombre)),
        antes=importaciones._categorias_activas,
    ) as confirmar:
        async with local.mesa.fabrica() as s:
            await menu.crear_categoria(s, local.rid, nombre)
        confirmar.seguir.set()
        await _terminan(confirmar)
    assert await _menu_en_orden(local) == [("Bebidas", 1), (nombre, 2)]
    assert dict(await _categorias_y_platillos(local)) == {"Bebidas": 1, nombre: 1}


@pytest.mark.parametrize("nombre", ["Tacos", *NOMBRES])
async def test_la_misma_carta_confirmada_dos_veces_suma_a_sus_categorias(
    local: Local, nombre: str
) -> None:
    await _confirmar_con(local, nombre)
    await _confirmar_con(local, nombre)
    assert dict(await _categorias_y_platillos(local)) == {"Bebidas": 1, nombre: 2}


async def test_dos_nombres_que_solo_la_base_ve_iguales_quedan_en_una_categoria(
    local: Local,
) -> None:
    """«Izmir» e «İzmir» son dos nombres para Python. Con una base en UTF-8 son la misma categoría y
    los platillos se juntan en la primera, cada uno con su lugar; con `LC_CTYPE = C` son dos."""
    async with local.mesa.fabrica() as s:
        iguales = await s.scalar(select(func.lower("Izmir") == func.lower("İzmir")))
    await _confirmar_con(local, "Izmir", "İzmir")
    assert dict(await _categorias_y_platillos(local)) == (
        {"Bebidas": 1, "Izmir": 2} if iguales else {"Bebidas": 1, "Izmir": 1, "İzmir": 1}
    )
    async with local.mesa.fabrica() as s:
        lugares = await s.execute(
            select(Platillo.categoria_id, Platillo.orden).where(
                Platillo.restaurante_id == local.rid
            )
        )
        assert len({tuple(f) for f in lugares}) == 3


async def test_confirmar_se_rinde_si_no_logra_crear_ni_encontrar_la_categoria(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El tope. Hoy sólo se llega si el dueño crea y da de baja la misma categoría una y otra vez;
    aquí la relectura nunca la ve. 409, nada escrito y nada tomado, con la sesión todavía abierta."""
    async with local.mesa.fabrica() as s:
        await menu.crear_categoria(s, local.rid, "Postres")
    antes = await _categorias_y_platillos(local)
    lista = local.listas[-1]

    async def no_ve_nada(*_: Any) -> dict[str, CategoriaMenu]:
        return {}

    monkeypatch.setattr(importaciones, "_categorias_activas", no_ve_nada)
    async with _conexion(local) as c:
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(_confirmar(local, c.s), PLAZO)
        assert (error.value.codigo, error.value.http) == ("CONFLICTO", 409)
        assert error.value.mensaje == importaciones.MENSAJE_MENU_CAMBIANDO
        async with _conexion(local) as otra:
            for tabla, id_ in (("restaurante", local.rid), ("importacion_menu", lista)):
                await otra.s.execute(
                    text(f"SELECT 1 FROM {tabla} WHERE id = :i FOR UPDATE NOWAIT"), {"i": id_}
                )
            await otra.s.rollback()
    assert await _categorias_y_platillos(local) == antes
    assert await local.contar(
        ImportacionMenu, ImportacionMenu.id == lista, ImportacionMenu.estado == "listo"
    )


# ---------------------------------------------------------------------------
# Reordenar el menú, que toma varias filas a la vez
# ---------------------------------------------------------------------------
#
# Reordenar bloquea por id todas las categorías, o todos los platillos de una. Quien inserta algo que
# las referencia va en otro orden: el de la carta, o el de lo que armó el comensal. Con `FOR UPDATE`
# cada quien tenía la fila que el otro quería. El testigo tiene la de id mayor sin estorbar a las
# llaves foráneas, así que reordenar se queda con la de id menor en la mano.


def _ids_opuestos() -> tuple[UUID, UUID]:
    """(la que va primero en la carta y última por id, la que va última y primera por id)."""
    cola = str(uuid4())[8:]
    return UUID(f"ffffffff{cola}"), UUID(f"00000000{cola}")


NO_ESTORBA = "SELECT 1 FROM {} WHERE id = :i FOR NO KEY UPDATE"


async def _ordena_si_se_lo_piden(s: AsyncSession) -> None:
    """Recorriendo la tabla entera, el orden en que PostgreSQL toma las filas es el del disco, que
    cambia con lo que dejaron las pruebas de antes: un `SELECT … FOR UPDATE` sin `ORDER BY` pasa casi
    siempre. Por índice va siempre en el orden del menú, que aquí es el contrario al de los id."""
    await s.execute(text("SET LOCAL enable_seqscan = off"))
    await s.execute(text("SET LOCAL enable_bitmapscan = off"))


async def test_reordenar_categorias_mientras_se_confirma_una_carta_no_se_abraza(
    local: Local,
) -> None:
    alta, baja = _ids_opuestos()
    async with local.mesa.fabrica() as s:
        s.add_all(
            CategoriaMenu(id=i, restaurante_id=local.rid, nombre=nombre, orden=orden)
            for i, nombre, orden in ((alta, "Alta", 8), (baja, "Baja", 9))
        )
        await s.commit()
    carta = _revisado("Alta", "Baja")
    async with (
        _testigo(local, NO_ESTORBA.format("categoria_menu"), i=alta) as testigo,
        _corre(local, lambda s: menu.reordenar_categorias(s, local.rid, [baja, alta])) as mover,
    ):
        await _espera_a(local, mover.c, testigo)
        async with _corre(
            local, lambda s: importaciones.confirmar(s, local.rid, local.listas.pop(), carta)
        ) as confirmar:
            await _termina_o_espera_a(local, confirmar, mover.c)
            await testigo.s.rollback()
            movidas, _ = await _terminan(mover, confirmar)
    assert [c.nombre for c in movidas] == ["Baja", "Alta", "Bebidas"]
    assert await _menu_en_orden(local) == [("Baja", 1), ("Alta", 2), ("Bebidas", 3)]
    assert dict(await _categorias_y_platillos(local)) == {"Bebidas": 1, "Alta": 1, "Baja": 1}


async def test_confirmar_una_carta_toma_las_categorias_por_id_como_reordenarlas(
    local: Local,
) -> None:
    """T-4.44. Confirmar las toma `FOR SHARE` de una vez. El testigo tiene la de id menor y reordenar
    la espera sin nada en la mano; si la carta tomara antes la otra, al soltarlo cada quien tendría la
    que el otro quiere."""
    # Sin `ORDER BY`, la base las toma por nombre, como las pide la carta o como están en el disco,
    # según el plan. Entran de id mayor a menor y por nombre; el disco no siempre respeta ese orden
    # (reusa huecos), así que se escogen dos que sí: de las tres maneras va primero la de id mayor.
    ids = sorted((uuid4() for _ in range(6)), reverse=True)
    nombres = {id_: f"Carta {n}" for n, id_ in enumerate(ids)}
    async with local.mesa.fabrica() as s:
        for orden_, (id_, nombre) in enumerate(nombres.items(), start=8):
            s.add(CategoriaMenu(id=id_, restaurante_id=local.rid, nombre=nombre, orden=orden_))
            await s.flush()
        await s.commit()
        en_disco = await s.scalars(
            select(CategoriaMenu.id).where(CategoriaMenu.id.in_(ids)).order_by(text("ctid"))
        )
        alta, baja = next((una, otra) for una, otra in pairwise(en_disco) if una > otra)

    async def confirmar(s: AsyncSession) -> Any:
        await _ordena_si_se_lo_piden(s)
        return await importaciones.confirmar(
            s, local.rid, local.listas.pop(), _revisado(nombres[alta], nombres[baja])
        )

    async with (
        _testigo(local, NO_ESTORBA.format("categoria_menu"), i=baja) as testigo,
        _corre(local, lambda s: menu.reordenar_categorias(s, local.rid, [baja, alta])) as mover,
    ):
        await _espera_a(local, mover.c, testigo)
        async with _corre(local, confirmar) as carta:
            await _espera_a(local, carta.c, testigo, mover.c)
            await testigo.s.rollback()
            movidas, _ = await _terminan(mover, carta)
    assert [c.id for c in movidas][:2] == [baja, alta]
    llenas = {nombre: n for nombre, n in await _categorias_y_platillos(local) if n}
    assert llenas == {"Bebidas": 1, nombres[alta]: 1, nombres[baja]: 1}


async def test_reordenar_platillos_mientras_alguien_se_une_con_su_orden_armada_no_se_abraza(
    local: Local,
) -> None:
    """Lo que el comensal armó sube en una sola transacción y en su orden (AC-42.6). Con `FOR
    UPDATE` moría reordenar con un 500, o a la persona se le quedaba un platillo sin subir."""
    alto, bajo = _ids_opuestos()
    async with local.mesa.fabrica() as s:
        categoria = await menu.crear_categoria(s, local.rid, "Tacos")
        s.add_all(
            Platillo(
                id=i,
                restaurante_id=local.rid,
                categoria_id=categoria.id,
                nombre=nombre,
                precio=Decimal(30),
                orden=orden,
            )
            for i, nombre, orden in ((alto, "Pastor", 1), (bajo, "Suadero", 2))
        )
        await s.commit()
        dada = await _dar_entrada(local, s)
    armados = [orden.Armado(alto), orden.Armado(bajo)]
    async with (
        _testigo(local, NO_ESTORBA.format("platillo"), i=alto) as testigo,
        _corre(local, lambda s: menu.reordenar_platillos(s, local.rid, [bajo, alto])) as mover,
    ):
        await _espera_a(local, mover.c, testigo)
        async with _corre(
            local, lambda s: entrada.entrar(s, None, llave=dada.token, armados=armados)
        ) as entrar:
            await _termina_o_espera_a(local, entrar, mover.c)
            await testigo.s.rollback()
            movidos, entro = await _terminan(mover, entrar)
    assert [p.nombre for p in movidos] == ["Suadero", "Pastor"]
    async with local.mesa.fabrica() as s:
        subieron = await s.scalars(
            select(ItemOrden.platillo_id)
            .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
            .where(OrdenPersonal.miembro_id == entro.miembro.id)
        )
        assert set(subieron) == {alto, bajo}


async def test_reordenar_platillos_mientras_se_renombra_su_categoria_no_se_abraza(
    local: Local,
) -> None:
    """T-4.44. Renombrar cambia la ilustración de todos sus platillos, y los tomaba como los
    encontraba la base: aquí, el de id mayor primero. El testigo tiene el de id menor y reordenar lo
    espera sin nada en la mano; al soltarlo, cada quien tenía el que el otro quería."""
    alto, bajo = _ids_opuestos()
    async with local.mesa.fabrica() as s:
        categoria = await menu.crear_categoria(s, local.rid, "Tacos")
        for orden_, (id_, nombre) in enumerate(((alto, "Pastor"), (bajo, "Suadero")), start=1):
            s.add(
                Platillo(
                    id=id_,
                    restaurante_id=local.rid,
                    categoria_id=categoria.id,
                    nombre=nombre,
                    precio=Decimal(30),
                    orden=orden_,
                )
            )
            await s.commit()

    async def renombrar(s: AsyncSession) -> Any:
        await _ordena_si_se_lo_piden(s)
        suya = await s.get(CategoriaMenu, categoria.id)
        assert suya is not None
        return await menu.cambiar_categoria(s, suya, {"nombre": "Postres"})

    async with (
        _testigo(local, NO_ESTORBA.format("platillo"), i=bajo) as testigo,
        _corre(local, lambda s: menu.reordenar_platillos(s, local.rid, [bajo, alto])) as mover,
    ):
        await _espera_a(local, mover.c, testigo)
        async with _corre(local, renombrar) as cambio:
            await _espera_a(local, cambio.c, testigo, mover.c)
            await testigo.s.rollback()
            movidos, renombrada = await _terminan(mover, cambio)
    assert [p.nombre for p in movidos] == ["Suadero", "Pastor"]
    assert renombrada.nombre == "Postres"
    async with local.mesa.fabrica() as s:
        filas = await s.execute(
            select(Platillo.nombre, Platillo.orden, Platillo.ilustracion_clave)
            .where(Platillo.categoria_id == categoria.id)
            .order_by(Platillo.orden)
        )
        nueva = clave_para_categoria("Postres")
        assert [tuple(f) for f in filas] == [("Suadero", 1, nueva), ("Pastor", 2, nueva)]


# ---------------------------------------------------------------------------
# La fila de la persona y la de la mesa, que sí van `FOR UPDATE`
# ---------------------------------------------------------------------------
#
# No forman otro abrazo: quien las tiene ya no pide ningún candado más (el restaurante, si hace
# falta, va antes), así que nadie que las espere puede tener algo que él necesite. Los dos órdenes
# de cada cruce terminan. La de la mesa no se puede bajar a `FOR NO KEY UPDATE`: `codigo_publico`
# es único, y el `UPDATE` que lo cambia pide el candado completo de todos modos.


async def _abrir_la_mesa(local: Local) -> UUID:
    return (await local.mesa.comensal()).sesion_id


@pytest.mark.parametrize("accion", ["dar-entrada", "cancelar-platillo"])
@pytest.mark.parametrize("edicion", EDICIONES)
async def test_quien_actua_mientras_editan_a_esa_persona_espera_y_termina(
    local: Local, monkeypatch: pytest.MonkeyPatch, edicion: str, accion: str
) -> None:
    """El otro orden: la edición ya tiene a la persona (y al restaurante, salvo el PIN)."""
    if accion == "cancelar-platillo":
        sesion_id, item_id = await _platillo_por_cancelar(local)

    async def actuar(s: AsyncSession) -> Any:
        if accion == "dar-entrada":
            return await _dar_entrada(local, s)
        return await correcciones.cancelar_item(s, local.rid, sesion_id, item_id, local.marisol)

    async with _detenida(
        local, monkeypatch, personal, "_confirmar", lambda s: EDICIONES[edicion](local, s)
    ) as editar:
        # Escrita y sin confirmar: detenida en `_confirmar`, los cambios aún no salían.
        await editar.c.s.flush()
        async with _corre(local, actuar) as actua:
            await _espera_a(local, actua.c, editar.c)
            editar.seguir.set()
            resultados = await _terminan(editar, actua)
    assert not [r for r in resultados if isinstance(r, ErrorCarta)], resultados


@pytest.mark.parametrize("edicion", ["nombre", "baja"])
async def test_editar_a_quien_dio_la_llave_no_detiene_a_quien_entra_con_ella(
    local: Local, monkeypatch: pytest.MonkeyPatch, edicion: str
) -> None:
    """El comensal sólo lee a quien le dio la entrada: entra con la edición a medias. También con
    una baja escrita y sin confirmar en una mesa libre, que antes lo hacía esperar y lo rechazaba
    (se acepta: con la mesa abierta ya pasaba). En cuanto la baja confirma, la llave no vale."""

    async def ya_escrita(sesion: AsyncSession, *_: Any) -> None:
        await sesion.flush()

    async with local.mesa.fabrica() as s:
        dada = await _dar_entrada(local, s)
    async with _detenida(
        local,
        monkeypatch,
        personal,
        "_confirmar",
        lambda s: EDICIONES[edicion](local, s),
        antes=ya_escrita,
    ) as editar:
        async with local.mesa.fabrica() as s:
            entro = await asyncio.wait_for(entrada.entrar(s, None, llave=dada.token), PLAZO)
        assert entro.miembro.sesion_id == entro.sesion.id
        assert not editar.tarea.done()
        editar.seguir.set()
        await _terminan(editar)
    async with local.mesa.fabrica() as s:
        if edicion == "baja":
            with pytest.raises(ErrorCarta) as error:
                await entrada.entrar(s, None, llave=dada.token)
            assert error.value.codigo == "LLAVE_VENCIDA"
        else:
            await entrada.entrar(s, None, llave=dada.token)


async def _regenerar(local: Local, s: AsyncSession) -> Any:
    return await mesas.regenerar_codigo(s, local.mesa.mesa.id, local.rid)


@pytest.mark.parametrize("mesa", ["libre", "abierta"])
async def test_regenerar_el_codigo_de_la_mesa_a_la_que_se_da_entrada_espera_y_termina(
    local: Local, mesa: str
) -> None:
    """«Dar entrada» ya tiene la mesa (`FOR UPDATE` si la vio libre, `FOR NO KEY UPDATE` si no)."""
    vista = None if mesa == "libre" else await _abrir_la_mesa(local)
    codigo = local.mesa.mesa.codigo_publico

    async def dar(s: AsyncSession) -> Any:
        return await llaves.dar_del_personal(
            s, local.rid, local.mesa.mesa.id, local.marisol, sesion_vista=vista
        )

    async with (
        _testigo(local, APARATO, a=local.aparato) as testigo,
        _corre(local, dar) as dando,
    ):
        await _espera_a(local, dando.c, testigo)
        async with _corre(local, lambda s: _regenerar(local, s)) as regenera:
            await _espera_a(local, regenera.c, dando.c)
            await testigo.s.rollback()
            dada, regenerada = await _terminan(dando, regenera)
    assert regenerada.codigo_publico != codigo
    async with local.mesa.fabrica() as s:  # la llave es de la mesa, no de su código: sigue valiendo
        assert (await entrada.entrar(s, None, llave=dada.token)).mesa.id == local.mesa.mesa.id


async def test_regenerar_el_codigo_mientras_alguien_abre_esa_mesa_espera_y_termina(
    local: Local,
) -> None:
    """Quien entra ya abrió la sesión (su llave foránea tiene la mesa) y le falta su lugar."""
    async with local.mesa.fabrica() as s:
        dada = await _dar_entrada(local, s)
    async with (
        _testigo(local, DETIENE_LOS_INSERT.format("miembro_sesion")) as testigo,
        _corre(local, lambda s: entrada.entrar(s, None, llave=dada.token)) as entra,
    ):
        await _espera_a(local, entra.c, testigo)
        async with _corre(local, lambda s: _regenerar(local, s)) as regenera:
            await _espera_a(local, regenera.c, entra.c)
            await testigo.s.rollback()
            resultados = await _terminan(entra, regenera)
    assert not [r for r in resultados if isinstance(r, ErrorCarta)], resultados
    assert await local.contar(SesionGrupal) == 1


@pytest.mark.parametrize("quien", ["dar-entrada", "dar-entrada-abierta", "comensal", "liberar"])
async def test_con_el_codigo_a_medio_regenerar_quien_necesita_la_mesa_espera_y_termina(
    local: Local, monkeypatch: pytest.MonkeyPatch, quien: str
) -> None:
    """El otro orden: regenerar ya tiene la mesa."""
    abierta = await _abrir_la_mesa(local) if quien in ("dar-entrada-abierta", "liberar") else None
    async with local.mesa.fabrica() as s:
        dada = await _dar_entrada(local, s)

    async def actuar(s: AsyncSession) -> Any:
        if quien == "comensal":
            return await entrada.entrar(s, None, llave=dada.token)
        if quien == "liberar":  # «No había nadie» marca la mesa
            assert abierta is not None
            return await ciclo.liberar(s, local.rid, abierta, local.marisol, no_habia_nadie=True)
        return await llaves.dar_del_personal(
            s, local.rid, local.mesa.mesa.id, local.marisol, sesion_vista=abierta
        )

    async with _detenida(
        local, monkeypatch, mesas, "_codigos_libres", lambda s: _regenerar(local, s)
    ) as regenera:
        async with _corre(local, actuar) as actua:
            await _espera_a(local, actua.c, regenera.c)
            regenera.seguir.set()
            resultados = await _terminan(regenera, actua)
    assert not [r for r in resultados if isinstance(r, ErrorCarta)], resultados
