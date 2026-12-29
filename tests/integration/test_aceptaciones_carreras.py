"""T-4.116 · aceptar los términos a la vez que pasa otra cosa, con **conexiones de verdad**.

`aceptar` toma el restaurante y después vuelve a mirar que siga abierto y que la persona siga siendo su
dueña. Darlo de baja y quitar los datos de un dueño toman la misma fila, así que siempre se esperan; cada
cruce va en los dos órdenes y sin esperas fijas (`tests/carreras_pruebas.py`). Un abrazo mortal sale en
`terminan`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.db.models import (
    AceptacionTerminos,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import aceptaciones, bajas, derechos, operadores
from app.services.aceptaciones import Aceptacion, Terminos
from app.services.derechos import Clase, Numero, Rechazo
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import conexion, corre, espera_a, sin_confirmar, terminan

Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]
TERMINOS = Terminos(version=1, huella="a" * 64, pedida=1)


@dataclass
class Escena:
    motor: AsyncEngine
    fabrica: async_sessionmaker[AsyncSession]
    rid: UUID
    lupe: UUID
    beto: UUID

    def acepta(self, quien: UUID) -> Que:
        return lambda s: aceptaciones.aceptar(
            s, usuario_id=quien, restaurante_id=self.rid, terminos=TERMINOS
        )

    def crea(self) -> Que:
        async def que(s: AsyncSession) -> UUID:
            usuario = await s.get(Usuario, self.lupe)
            assert usuario is not None
            datos = {"nombre": f"Fogón {self.rid.hex[:12]}"}
            return (await operadores.crear_restaurante(s, usuario, datos, acepta=TERMINOS)).id

        return que

    async def filas(self) -> list[tuple[UUID, UUID, datetime]]:
        a = AceptacionTerminos
        async with self.fabrica() as s:
            filas = await s.execute(
                select(a.restaurante_id, a.usuario_id, a.aceptada_en)
                .where(a.usuario_id.in_((self.lupe, self.beto)))
                .order_by(a.aceptada_en)
            )
            return [(f[0], f[1], f[2]) for f in filas]

    async def suyos(self) -> set[UUID]:
        async with self.fabrica() as s:
            return set(
                await s.scalars(
                    select(OperadorRestaurante.restaurante_id).where(
                        OperadorRestaurante.usuario_id == self.lupe
                    )
                )
            )


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    marca = uuid4().hex[:12]
    async with fabrica() as s:
        r = Restaurante(nombre="La Ceiba", slug=f"aceptaciones-{marca}")
        lupe, beto = (
            Usuario(firebase_uid=f"aceptaciones-{marca}-{n}", provider="google") for n in "ab"
        )
        s.add_all([r, lupe, beto])
        await s.flush()
        s.add_all(
            OperadorRestaurante(usuario_id=u.id, restaurante_id=r.id, rol=RolOperador.propietario)
            for u in (lupe, beto)
        )
        await s.commit()
    e = Escena(motor_pruebas, fabrica, r.id, lupe.id, beto.id)
    try:
        yield e
    finally:
        restaurantes = list(await e.suyos() | {e.rid})
        async with fabrica() as s:
            async with borrado_fisico(s):
                for sql in (
                    "DELETE FROM aceptacion_terminos WHERE restaurante_id = ANY(:r)",
                    "DELETE FROM baja_restaurante WHERE restaurante_id = ANY(:r)",
                    "DELETE FROM restaurante WHERE id = ANY(:r)",
                ):
                    await s.execute(text(sql), {"r": restaurantes})
                await s.execute(
                    text("DELETE FROM usuario WHERE id = ANY(:u)"), {"u": [e.lupe, e.beto]}
                )
            await s.commit()


@pytest.mark.ac("AC-49.21")
async def test_dos_toques_a_la_vez_dejan_una_y_los_dos_reciben_la_misma(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with sin_confirmar(escena, monkeypatch, escena.acepta(escena.lupe)) as uno:
        async with corre(escena, escena.acepta(escena.lupe)) as otro:
            await espera_a(escena, otro.c, uno.c)
            uno.seguir.set()
            primera, segunda = await terminan(uno, otro)
    assert isinstance(primera, Aceptacion) and primera == segunda
    assert await escena.filas() == [(escena.rid, escena.lupe, primera.aceptada_en)]


@pytest.mark.ac("AC-49.19", "AC-49.21")
async def test_dos_duenos_a_la_vez_dejan_cada_uno_la_suya(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with sin_confirmar(escena, monkeypatch, escena.acepta(escena.lupe)) as uno:
        async with corre(escena, escena.acepta(escena.beto)) as otro:
            await espera_a(escena, otro.c, uno.c)
            uno.seguir.set()
            await terminan(uno, otro)
    assert [quien for _, quien, _ in await escena.filas()] == [escena.lupe, escena.beto]


@pytest.mark.ac("AC-49.17")
async def test_dos_toques_a_la_vez_al_crear_y_cada_restaurante_con_la_suya(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with sin_confirmar(escena, monkeypatch, escena.crea()) as uno:
        async with corre(escena, escena.crea()) as otro:
            await espera_a(escena, otro.c, uno.c)
            uno.seguir.set()
            creados = await terminan(uno, otro)
    assert len(set(creados)) == 2
    assert {rid for rid, _, _ in await escena.filas()} == set(creados)


@pytest.mark.ac("AC-49.17")
async def test_si_la_base_se_cae_antes_de_confirmar_no_queda_ni_uno_ni_otra(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Las tres filas ya están escritas y nadie las ve; se corta esa conexión. Después, otra vez."""
    async with sin_confirmar(escena, monkeypatch, escena.crea()) as uno:
        assert (await escena.suyos(), await escena.filas()) == ({escena.rid}, [])
        async with escena.motor.connect() as c:
            await c.execute(text("SELECT pg_terminate_backend(:p)"), {"p": uno.c.pid})
        uno.seguir.set()
        with pytest.raises(DBAPIError):
            await uno.tarea
    assert (await escena.suyos(), await escena.filas()) == ({escena.rid}, [])
    async with conexion(escena) as c:
        nuevo = await escena.crea()(c.s)
    assert await escena.suyos() == {escena.rid, nuevo}
    assert [rid for rid, _, _ in await escena.filas()] == [nuevo]


def _baja(e: Escena) -> Que:
    return lambda s: bajas.dar_de_baja(
        s, e.beto, e.rid, nombre="La Ceiba", entro_en=datetime.now(UTC)
    )


def _quitar(e: Escena) -> Que:
    return lambda s: derechos.quitar(s, Numero(Clase.dueno, e.lupe), hoy=datetime.now(UTC).date())


OTROS = pytest.mark.parametrize("otro", [_baja, _quitar], ids=["baja", "quitar-sus-datos"])


@OTROS
@pytest.mark.ac("AC-49.21", "AC-49.22")
async def test_si_acepta_primero_queda_aunque_en_seguida_se_cierre_o_se_vaya(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, otro: Callable[[Escena], Que]
) -> None:
    async with sin_confirmar(escena, monkeypatch, escena.acepta(escena.lupe)) as acepta:
        async with corre(escena, otro(escena)) as despues:
            await espera_a(escena, despues.c, acepta.c)
            acepta.seguir.set()
            hecha, _ = await terminan(acepta, despues)
    assert await escena.filas() == [(escena.rid, escena.lupe, hecha.aceptada_en)]


@OTROS
@pytest.mark.ac("AC-49.19")
async def test_si_se_cierra_o_se_va_primero_ya_no_acepta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, otro: Callable[[Escena], Que]
) -> None:
    async with sin_confirmar(escena, monkeypatch, otro(escena)) as primero:
        async with corre(escena, escena.acepta(escena.lupe)) as acepta:
            await espera_a(escena, acepta.c, primero.c)
            primero.seguir.set()
            _, negada = await terminan(primero, acepta)
    assert negada is None and await escena.filas() == []


@pytest.mark.ac("AC-49.17", "AC-49.22")
async def test_quien_crea_mientras_se_quitan_sus_datos_ya_no_tiene_cuenta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El alta espera a que terminen de quitar. Quedaría abierto un restaurante cuya única dueña es una
    cuenta sin nadie detrás, con una aceptación que el comando no anunció."""
    async with sin_confirmar(escena, monkeypatch, _quitar(escena)) as quita:
        async with corre(escena, escena.crea()) as alta:
            await espera_a(escena, alta.c, quita.c)
            quita.seguir.set()
            _, negada = await terminan(quita, alta)
            suelta = not alta.c.s.in_transaction()
    assert isinstance(negada, ErrorCarta)
    assert (negada.http, negada.codigo) == (401, "SIN_CREDENCIAL")
    assert suelta  # no se queda con la fila tomada
    assert (await escena.suyos(), await escena.filas()) == ({escena.rid}, [])


@pytest.mark.ac("AC-49.17", "AC-49.22")
async def test_si_el_restaurante_se_crea_primero_no_se_quita_nada_y_se_dice(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with sin_confirmar(escena, monkeypatch, escena.crea()) as alta:
        async with corre(escena, _quitar(escena)) as quita:
            await espera_a(escena, quita.c, alta.c)
            alta.seguir.set()
            with pytest.raises(Rechazo, match="sus restaurantes cambiaron"):
                await quita.tarea
            nuevo = await alta.tarea
    assert await escena.suyos() == {escena.rid, nuevo}
    assert [(rid, quien) for rid, quien, _ in await escena.filas()] == [(nuevo, escena.lupe)]
    async with escena.fabrica() as s:
        lupe = await s.get(Usuario, escena.lupe)
    assert lupe is not None and lupe.firebase_uid.startswith("aceptaciones-")


async def test_aceptar_no_detiene_a_quien_abre_una_mesa(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El candado del restaurante deja pasar a quien sólo lo referencia (T-4.49)."""
    async with sin_confirmar(escena, monkeypatch, escena.acepta(escena.lupe)):
        async with conexion(escena) as c:
            await c.s.execute(
                select(func.count()).select_from(
                    select(Restaurante.id)
                    .where(Restaurante.id == escena.rid)
                    .with_for_update(read=True, key_share=True, nowait=True)
                    .subquery()
                )
            )
            await c.s.rollback()
