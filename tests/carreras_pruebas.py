"""Dos conexiones de verdad que se cruzan donde la prueba dice (skill /pruebas §3).

**Nada de esperas fijas.** El cruce se ordena de tres formas: deteniendo a un servicio en un punto
(`detenida`), con un testigo que tiene justo lo que va después (`testigo`), y preguntando a PostgreSQL
quién bloquea a quién (`espera_a`) antes de dar el siguiente paso. Los datos tienen que estar
confirmados (`comanda_pruebas.mesa_confirmada`).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Coroutine
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Protocol

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta

PLAZO = 15.0  # para que un servicio termine: sólo se agota si algo se colgó
ESPERA = 4.0  # para que alguien llegue a un candado; menos que el `lock_timeout` de las pruebas


class EnBase(Protocol):
    """La escena de la prueba: lo que haga falta, y el motor con sus datos confirmados."""

    @property
    def motor(self) -> AsyncEngine: ...


@dataclass
class Conexion:
    """Una sesión sobre **una** conexión: su `pid` no cambia aunque el servicio confirme a medio
    camino (con el `NullPool` de las pruebas, cada transacción estrenaría conexión)."""

    s: AsyncSession
    pid: int


@asynccontextmanager
async def conexion(en: EnBase) -> AsyncIterator[Conexion]:
    async with en.motor.connect() as c:
        pid = int((await c.execute(text("SELECT pg_backend_pid()"))).scalar_one())
        await c.rollback()
        async with AsyncSession(bind=c, expire_on_commit=False) as s:
            yield Conexion(s, pid)


# Quien confirma con avisos (`NOTIFY`) toma un candado que es uno solo para todo el servidor, así que
# puede hacer fila detrás de otro grupo de la suite, que corre en otra base: ésos no son de la prueba.
_LO_DETIENEN = text(
    "SELECT ARRAY(SELECT otro.pid FROM unnest(pg_blocking_pids(:p)) AS b (pid) "
    "JOIN pg_stat_activity AS otro ON otro.pid = b.pid WHERE otro.datname = current_database())"
)


async def espera_a(en: EnBase, quien: Conexion, *a: Conexion) -> None:
    """Hasta que PostgreSQL diga que `quien` espera un candado, y que en esta base sólo lo detiene
    alguien de `a` (en una cola, al segundo lo detienen el que tiene el candado o el primero)."""
    limite = asyncio.get_running_loop().time() + ESPERA
    async with en.motor.connect() as c:
        while asyncio.get_running_loop().time() < limite:
            bloquean = set((await c.execute(_LO_DETIENEN, {"p": quien.pid})).scalar_one())
            if bloquean:
                assert bloquean <= {uno.pid for uno in a}, f"lo detiene {bloquean}"
                return
            await asyncio.sleep(0.005)
    raise AssertionError("la otra conexión nunca esperó el candado")


@asynccontextmanager
async def testigo(en: EnBase, sentencia: str, **parametros: Any) -> AsyncIterator[Conexion]:
    """Una conexión que ya tiene un candado; `await t.s.rollback()` lo suelta."""
    async with conexion(en) as t:
        await t.s.execute(text(sentencia), parametros)
        yield t


# Un `INSERT` espera; las lecturas y los candados de fila de los demás, no.
DETIENE_LOS_INSERT = "LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE"


@dataclass
class EnCurso:
    """Un servicio corriendo en su conexión."""

    c: Conexion
    tarea: asyncio.Task[Any]
    seguir: asyncio.Event


@asynccontextmanager
async def corre(en: EnBase, que: Callable[[AsyncSession], Coroutine[Any, Any, Any]]) -> Any:
    """`que` corriendo en su propia conexión. Al salir, pase lo que pase, ya terminó."""
    async with conexion(en) as c:
        tarea = asyncio.create_task(que(c.s))
        try:
            yield EnCurso(c, tarea, asyncio.Event())
        finally:
            await asyncio.wait({tarea}, timeout=PLAZO)
            tarea.cancel()
            await asyncio.gather(tarea, return_exceptions=True)


@asynccontextmanager
async def detenida(
    en: EnBase,
    monkeypatch: pytest.MonkeyPatch,
    modulo: Any,
    punto: str,
    que: Callable[[AsyncSession], Coroutine[Any, Any, Any]],
    *,
    antes: Callable[..., Awaitable[Any]] | None = None,
    si: Callable[..., Awaitable[bool]] | None = None,
) -> AsyncIterator[EnCurso]:
    """`que` detenida al llegar a `modulo.punto`, con los candados que ya tomó. Sigue con
    `seguir.set()`. Sólo se detiene ella: la función queda como estaba en cuanto llega. `antes`
    corre justo antes de detenerse, con los argumentos del punto; lo que devuelva sin ser `None`
    es la respuesta del punto (una lectura que envejece mientras espera). Con `si`, sólo se detiene en
    la primera llamada que lo cumpla."""
    original = getattr(modulo, punto)
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        if si is not None and not await si(*a, **k):
            return await original(*a, **k)
        previo = await antes(*a, **k) if antes is not None else None
        dentro.set()
        await seguir.wait()
        return previo if previo is not None else await original(*a, **k)

    async with conexion(en) as c:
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


async def _ya_escribio(s: AsyncSession) -> bool:
    """¿Esta transacción escribió, o tomó una fila? Hasta entonces no tiene número. Hay servicios que
    confirman antes de escribir, para soltar la conexión (`personal.crear_personal`)."""
    await s.flush()
    return (await s.scalar(text("SELECT pg_current_xact_id_if_assigned()::text"))) is not None


def sin_confirmar(
    en: EnBase, parche: pytest.MonkeyPatch, que: Callable[[AsyncSession], Coroutine[Any, Any, Any]]
) -> Any:
    """`que` con todo escrito y a punto de confirmarlo: tiene sus candados, y los demás todavía no ven
    nada."""
    return detenida(en, parche, AsyncSession, "commit", que, si=_ya_escribio)


async def termina_o_espera_a(en: EnBase, uno: EnCurso, *a: Conexion) -> None:
    """Hasta que `uno` termine o lo detenga alguien de `a`. Para un cruce que ya no se cierra: con
    el candado de antes espera (y el abrazo mortal sale en `terminan`); hoy pasa de largo."""
    espera = asyncio.create_task(espera_a(en, uno.c, *a))
    try:
        await asyncio.wait({uno.tarea, espera}, return_when="FIRST_COMPLETED")
        if not uno.tarea.done():
            await espera
    finally:
        espera.cancel()
        await asyncio.gather(espera, return_exceptions=True)


async def terminan(*en_curso: EnCurso) -> list[Any]:
    """Las respuestas, en orden. Un abrazo mortal, o cualquier otro fallo de la base, sale aquí."""
    resultados = await asyncio.wait_for(
        asyncio.gather(*(e.tarea for e in en_curso), return_exceptions=True), PLAZO
    )
    for r in resultados:
        if isinstance(r, BaseException) and not isinstance(r, ErrorCarta):
            raise r
    return resultados
