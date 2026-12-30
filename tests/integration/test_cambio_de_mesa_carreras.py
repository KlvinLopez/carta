"""T-4.45: «Cambiarme a esta mesa» con conexiones de verdad (AC-34.6; skill /pruebas §3).

Un cambio toma **dos** mesas en una transacción. Aquí se cruza con otro cambio, con el mismo pase y
con todo lo que el personal hace sobre cualquiera de las dos, muchas vueltas cada cosa y con mesas
nuevas en cada vuelta (sus ids son al azar: el orden de los candados sale en los dos sentidos).
Después de cada vuelta: ningún error de la base (un abrazo mortal, `40P01`, sale como 500), cada
quien en **una** mesa y nadie en dos ni en ninguna.

- «Con pausa» obliga el cruce en vez de esperarlo: quien toma la primera mesa se detiene antes de
  pedir la segunda. Sin el orden de los candados, esas pruebas se interbloquean siempre.
- Lo que un rechazo deja (o no) está en `test_cambio_de_mesa.py`.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core import idempotencia
from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado, emitir_token_invitado
from app.db.models import (
    ClaveIdempotencia,
    Comanda,
    LlaveMesa,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    PersonalRestaurante,
    SesionGrupal,
)
from app.services import ciclo, comanda, correcciones, entrada, llaves
from app.services.entrada import AutorPersonal
from app.services.sesion import Entrada
from tests.avisos_pruebas import cliente_confirmado
from tests.cambio_de_mesa_pruebas import foto_de_las_mesas
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import codigo_de_mesa, hash_de_pin_de_prueba
from tests.integration.test_disparador_avisos import Oyente, oyente
from tests.invitado_pruebas import P, con_token
from tests.llave_pruebas import SIN_LLAVE
from tests.personal_pruebas import fijar_permiso

__all__ = ["oyente"]

# En la CI, pocas: las pruebas «con pausa» fuerzan el cruce y no dependen de la suerte. Para
# buscar cruces raros: `VUELTAS_CAMBIO=60 uv run pytest tests/integration/test_cambio_de_mesa_carreras.py`.
VUELTAS = int(os.environ.get("VUELTAS_CAMBIO", "8"))
SIN_LUGAR = ("retirado", "flotante")


@dataclass
class Salon:
    """Un restaurante con las mesas que cada vuelta pida."""

    real: MesaReal
    autor: AutorPersonal
    capitan: AutorPersonal  # con el permiso de liberar con consumo sin cobrar (AC-36.8)
    claves: list[str] = field(default_factory=list)
    numero: int = 1

    async def mesa(self) -> Mesa:
        self.numero += 1
        async with self.real.fabrica() as s:
            nueva = Mesa(
                restaurante_id=self.real.restaurante_id,
                numero=self.numero,
                codigo_publico=codigo_de_mesa(),
            )
            s.add(nueva)
            await s.commit()
            return nueva

    async def dos_mesas(self, *, anterior_primero: bool) -> tuple[Mesa, Mesa]:
        """(la que se deja, la nueva), con el orden de sus ids escogido."""
        una, otra = sorted([await self.mesa(), await self.mesa()], key=lambda m: m.id)
        return (una, otra) if anterior_primero else (otra, una)

    async def llave(self, mesa: Mesa, **valores: Any) -> llaves.LlaveDada:
        async with self.real.fabrica() as s:
            return await llaves.dar_del_personal(
                s, self.real.restaurante_id, mesa.id, self.autor, **valores
            )

    async def sentar(self, mesa: Mesa, cuantos: int = 1) -> list[Invitado]:
        dada = await self.llave(mesa, cupo=cuantos)
        return [(await self.entrar(None, dada)).invitado for _ in range(cuantos)]

    async def entrar(self, pase: Invitado | None, dada: llaves.LlaveDada, **k: Any) -> Entrada:
        async with self.real.fabrica() as s:
            return await entrada.entrar(s, None, pase, llave=dada.token, **k)

    async def cambiar(
        self, pase: Invitado, dada: llaves.LlaveDada, clave: str | None = None, **k: Any
    ) -> Entrada:
        if clave is not None:
            self.claves.append(clave)
        return await self.entrar(pase, dada, cambiarme=True, clave=clave, **k)

    async def en_lugar(self, *mesas: Mesa) -> dict[UUID, UUID]:
        """miembro → mesa de quienes están en lugar en una sesión viva."""
        async with self.real.fabrica() as s:
            filas = await s.execute(
                select(MiembroSesion.id, SesionGrupal.mesa_id)
                .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
                .where(
                    SesionGrupal.mesa_id.in_([m.id for m in mesas]),
                    SesionGrupal.estado != "cerrada",
                    MiembroSesion.estado.not_in(SIN_LUGAR),
                )
            )
            return {f[0]: f[1] for f in filas.all()}

    def clave(self) -> str:
        """Una `Idempotency-Key` que la fixture limpia al terminar."""
        self.claves.append(str(uuid4()))
        return self.claves[-1]

    async def variante_comoda(self) -> None:
        async with self.real.fabrica() as s:
            await s.execute(
                text("UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r"),
                {"r": self.real.restaurante_id},
            )
            await s.commit()

    async def estado(self, pase: Invitado) -> str:
        async with self.real.fabrica() as s:
            return str(
                await s.scalar(
                    select(MiembroSesion.estado).where(MiembroSesion.id == pase.miembro_id)
                )
            )

    async def gastados(self, dada: llaves.LlaveDada) -> int:
        async with self.real.fabrica() as s:
            fila = await s.get(LlaveMesa, dada.id)
            assert fila is not None
            return fila.entradas_qr + fila.entradas_cifras

    async def contar(self, modelo: Any, *condiciones: Any) -> int:
        async with self.real.fabrica() as s:
            return int(
                await s.scalar(select(func.count()).select_from(modelo).where(*condiciones)) or 0
            )


@pytest.fixture
async def salon(motor_pruebas: AsyncEngine) -> AsyncIterator[Salon]:
    async with mesa_confirmada(motor_pruebas) as real:
        async with real.fabrica() as s:
            marisol = PersonalRestaurante(
                restaurante_id=real.restaurante_id,
                nombre="Marisol",
                pin_hash=hash_de_pin_de_prueba(),
            )
            ernesto = PersonalRestaurante(
                restaurante_id=real.restaurante_id,
                nombre="Ernesto",
                rol="capitan",
                pin_hash=hash_de_pin_de_prueba(),
            )
            s.add_all([marisol, ernesto])
            await s.commit()
            await fijar_permiso(s, real.restaurante_id, "capitan", "liberar_con_cargos", True)
        salon = Salon(
            real, AutorPersonal(personal_id=marisol.id), AutorPersonal(personal_id=ernesto.id)
        )
        try:
            yield salon
        finally:
            async with real.fabrica() as s:
                await s.execute(
                    text("DELETE FROM clave_idempotencia WHERE clave = ANY(:c)"),
                    {"c": [idempotencia.huella(c) for c in salon.claves]},
                )
                await s.commit()


async def a_la_vez(*acciones: Awaitable[Any]) -> list[Any]:
    """Todas a la vez; lo que no sea un error del dominio (un `40P01`, por ejemplo) se lanza."""
    resultados = await asyncio.wait_for(asyncio.gather(*acciones, return_exceptions=True), 30)
    for r in resultados:
        if isinstance(r, BaseException) and not isinstance(r, ErrorCarta):
            raise r
    return resultados


def codigo(r: Any) -> str | None:
    return r.codigo if isinstance(r, ErrorCarta) else None


@pytest.fixture
def pausa_entre_las_dos_mesas(monkeypatch: pytest.MonkeyPatch) -> None:
    """Quien bloquea una mesa se queda un momento con ella antes de seguir."""
    original = entrada._bloquear_viva

    async def con_pausa(sesion: AsyncSession, sesion_id: UUID, **k: Any) -> SesionGrupal | None:
        grupal = await original(sesion, sesion_id, **k)
        await asyncio.sleep(0.15)
        return grupal

    monkeypatch.setattr(entrada, "_bloquear_viva", con_pausa)


# ---------------------------------------------------------------------------
# El cruce
# ---------------------------------------------------------------------------


async def _cruzarse(salon: Salon) -> None:
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,), (beto,) = await salon.sentar(tres), await salon.sentar(ocho)
    for quien in (ana, beto):  # con algo que devolver a `armando` en cada mesa
        await salon.real.agregar(quien)
    a_la_ocho, a_la_tres = await salon.llave(ocho), await salon.llave(tres)
    de_ana, de_beto = await a_la_vez(salon.cambiar(ana, a_la_ocho), salon.cambiar(beto, a_la_tres))
    assert isinstance(de_ana, Entrada) and isinstance(de_beto, Entrada), (de_ana, de_beto)
    assert await salon.en_lugar(tres, ocho) == {
        de_ana.miembro.id: ocho.id,
        de_beto.miembro.id: tres.id,
    }


@pytest.mark.ac("AC-34.6")
async def test_ana_va_de_la_tres_a_la_ocho_mientras_beto_va_de_la_ocho_a_la_tres(
    salon: Salon,
) -> None:
    for _ in range(VUELTAS):
        await _cruzarse(salon)


@pytest.mark.ac("AC-34.6")
async def test_el_cruce_con_pausa_tampoco_se_interbloquea(
    salon: Salon, pausa_entre_las_dos_mesas: None
) -> None:
    await _cruzarse(salon)


async def _las_dos_a_la_misma_mesa_libre(salon: Salon, *, anterior_primero: bool) -> None:
    tres, ocho = await salon.dos_mesas(anterior_primero=anterior_primero)
    ana, beto = await salon.sentar(tres, 2)
    # Beto ya confirmó: al irse Ana sólo faltaba ella y sale una comanda si Beto sigue ahí.
    for quien in (ana, beto):
        await salon.real.agregar(quien)
    dada = await salon.llave(ocho, cupo=2)
    de_ana, de_beto = await a_la_vez(salon.cambiar(ana, dada), salon.cambiar(beto, dada))
    assert isinstance(de_ana, Entrada) and isinstance(de_beto, Entrada), (de_ana, de_beto)
    assert de_ana.sesion.id == de_beto.sesion.id  # una sola sesión en la 8 (INV-1)
    assert sorted([de_ana.miembro.rol, de_beto.miembro.rol]) == ["host", "miembro"]
    assert await salon.en_lugar(tres, ocho) == {
        de_ana.miembro.id: ocho.id,
        de_beto.miembro.id: ocho.id,
    }
    assert await salon.gastados(dada) == 2
    assert await salon.contar(SesionGrupal, SesionGrupal.mesa_id == ocho.id) == 1


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("anterior_primero", [True, False])
async def test_dos_dejan_la_misma_mesa_hacia_la_misma_mesa_libre(
    salon: Salon, anterior_primero: bool
) -> None:
    for _ in range(VUELTAS):
        await _las_dos_a_la_misma_mesa_libre(salon, anterior_primero=anterior_primero)


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("anterior_primero", [True, False])
async def test_a_la_misma_mesa_libre_con_pausa(
    salon: Salon, anterior_primero: bool, pausa_entre_las_dos_mesas: None
) -> None:
    await _las_dos_a_la_misma_mesa_libre(salon, anterior_primero=anterior_primero)


@pytest.mark.ac("AC-34.6")
async def test_cuatro_dan_la_vuelta_entre_tres_mesas(salon: Salon) -> None:
    """3 → 8, 8 → 9, 9 → 3 y otro 3 → 9 a la vez: un ciclo más largo que el de dos."""
    for _ in range(VUELTAS):
        tres, ocho, nueve = [await salon.mesa() for _ in range(3)]
        ana, dora = await salon.sentar(tres, 2)
        (beto,), (carla,) = await salon.sentar(ocho), await salon.sentar(nueve)
        a = {m.id: await salon.llave(m, cupo=4) for m in (tres, ocho, nueve)}
        resultados = await a_la_vez(
            salon.cambiar(ana, a[ocho.id]),
            salon.cambiar(beto, a[nueve.id]),
            salon.cambiar(carla, a[tres.id]),
            salon.cambiar(dora, a[nueve.id]),
        )
        assert all(isinstance(r, Entrada) for r in resultados), resultados
        assert sorted((await salon.en_lugar(tres, ocho, nueve)).values()) == sorted(
            [ocho.id, nueve.id, tres.id, nueve.id]
        )


# ---------------------------------------------------------------------------
# El mismo pase dos veces a la vez
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.6", "AC-42.6")
@pytest.mark.parametrize("misma_clave", [True, False])
async def test_el_mismo_cambio_dos_veces_a_la_vez_es_uno(salon: Salon, misma_clave: bool) -> None:
    """El teléfono repite antes de que llegue la primera respuesta, con una llave de un lugar."""
    for _ in range(VUELTAS):
        tres, ocho = await salon.mesa(), await salon.mesa()
        (ana,) = await salon.sentar(tres)
        dada = await salon.llave(ocho, cupo=1)
        una = str(uuid4())
        resultados = await a_la_vez(
            salon.cambiar(ana, dada, una),
            salon.cambiar(ana, dada, una if misma_clave else str(uuid4())),
        )
        assert all(isinstance(r, Entrada) for r in resultados), resultados
        assert len({r.miembro.id for r in resultados}) == 1
        assert sorted(r.repetida for r in resultados) == [False, True]
        assert await salon.en_lugar(tres, ocho) == {resultados[0].miembro.id: ocho.id}
        assert await salon.gastados(dada) == 1
        salidas = await salon.contar(
            MarcaCiclo,
            MarcaCiclo.sesion_id == ana.sesion_id,
            MarcaCiclo.paso == "comensal_retirado",
        )
        assert salidas == 1  # no se la saca dos veces


def _veia(pase: Invitado) -> Callable[[Invitado], bool]:
    """Lo que la ruta le pasa a `entrar` con `X-Carta-Sesion`: la pantalla decía la mesa de `pase`."""
    return lambda suya: suya.sesion_id == pase.sesion_id


@pytest.mark.ac("AC-34.6", "AC-34.7")
@pytest.mark.parametrize("misma_clave", [True, False])
@pytest.mark.parametrize("anterior_primero", [True, False])
async def test_el_mismo_cambio_dos_veces_a_la_vez_diciendo_la_mesa_que_se_veia(
    salon: Salon, misma_clave: bool, anterior_primero: bool
) -> None:
    """La segunda ya no la encuentra en la mesa que veía porque la primera la cambió: es la misma
    entrada, no un «ya estás en otra mesa»."""
    for _ in range(VUELTAS):
        tres, ocho = await salon.dos_mesas(anterior_primero=anterior_primero)
        (ana,) = await salon.sentar(tres)
        dada = await salon.llave(ocho, cupo=1)
        una = str(uuid4())
        resultados = await a_la_vez(
            salon.cambiar(ana, dada, una, es_la_vista=_veia(ana)),
            salon.cambiar(ana, dada, una if misma_clave else str(uuid4()), es_la_vista=_veia(ana)),
        )
        assert all(isinstance(r, Entrada) for r in resultados), resultados
        assert len({r.miembro.id for r in resultados}) == 1
        assert sorted(r.repetida for r in resultados) == [False, True]
        assert await salon.en_lugar(tres, ocho) == {resultados[0].miembro.id: ocho.id}
        assert await salon.gastados(dada) == 1


@pytest.mark.ac("AC-34.6", "AC-34.7")
async def test_dos_pestanas_a_mesas_distintas_y_solo_se_hace_la_que_veia_la_suya(
    salon: Salon,
) -> None:
    """Las dos decían «Ya estás en la mesa 3» y se tocan a la vez hacia mesas distintas: la que llega
    segunda ya la encuentra en otra mesa y no la saca de ahí."""
    for _ in range(VUELTAS):
        tres, ocho, nueve = await salon.mesa(), await salon.mesa(), await salon.mesa()
        (ana,) = await salon.sentar(tres)
        a_la_ocho, a_la_nueve = await salon.llave(ocho), await salon.llave(nueve)
        resultados = await a_la_vez(
            salon.cambiar(ana, a_la_ocho, salon.clave(), es_la_vista=_veia(ana)),
            salon.cambiar(ana, a_la_nueve, salon.clave(), es_la_vista=_veia(ana)),
        )
        (hecha,) = [r for r in resultados if isinstance(r, Entrada)]
        (rechazada,) = [r for r in resultados if isinstance(r, ErrorCarta)]
        assert rechazada.codigo == "YA_EN_OTRA_MESA"
        assert rechazada.detalles["sesion_id"] == str(hecha.sesion.id)
        assert await salon.en_lugar(tres, ocho, nueve) == {hecha.miembro.id: hecha.mesa.id}
        assert await salon.gastados(a_la_ocho) + await salon.gastados(a_la_nueve) == 1


def _en_medio(
    monkeypatch: pytest.MonkeyPatch,
    donde: Any,
    nombre: str,
    hacer: Callable[[], Awaitable[Any]],
    *,
    despues: bool = False,
) -> None:
    """La primera vez que se llama `donde.nombre`, `hacer` corre entero justo antes (o justo
    después): el cruce, sin suerte. Lo que `hacer` llame ya usa la función de siempre."""
    original = getattr(donde, nombre)

    async def cruce(*args: Any, **k: Any) -> Any:
        monkeypatch.setattr(donde, nombre, original)
        if despues:
            valor = await original(*args, **k)
            await hacer()
            return valor
        await hacer()
        return await original(*args, **k)

    monkeypatch.setattr(donde, nombre, cruce)


def _justo_antes_de_mirar_la_llave(
    monkeypatch: pytest.MonkeyPatch, via: str, antes: Callable[[], Awaitable[Any]]
) -> None:
    _en_medio(monkeypatch, llaves, "por_token" if via == "qr" else "por_cifras", antes)


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("via", ["qr", "cifras"])
async def test_el_segundo_de_dos_iguales_no_recibe_un_rechazo_que_ya_no_es_verdad(
    salon: Salon, monkeypatch: pytest.MonkeyPatch, via: str
) -> None:
    """El primero gasta el único lugar de la llave justo antes de que el segundo la mire: decirle
    «ese código no es» lo dejaría creyendo que sigue en su mesa. Recibe la misma entrada."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho, cupo=1)
    con = {"llave": dada.token} if via == "qr" else {"cifras": dada.cifras}
    entradas: list[Entrada] = []

    async def cambio() -> None:
        async with salon.real.fabrica() as s:
            entradas.append(
                await entrada.entrar(s, ocho.codigo_publico, ana, cambiarme=True, **con)
            )

    _justo_antes_de_mirar_la_llave(monkeypatch, via, cambio)
    await cambio()
    primera, segunda = entradas
    assert segunda.miembro.id == primera.miembro.id
    assert await salon.en_lugar(tres, ocho) == {primera.miembro.id: ocho.id}
    assert await salon.gastados(dada) == 1


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("via", ["qr", "cifras"])
async def test_dos_iguales_y_la_mesa_de_antes_se_libera_entre_medias_sigue_siendo_una(
    salon: Salon, monkeypatch: pytest.MonkeyPatch, via: str
) -> None:
    """El primero se cambia y el personal libera la mesa de antes; el segundo, que ya la había
    visto abierta, la encuentra cerrada. No es alguien libre: es quien ya se cambió."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho, cupo=3)
    con = {"llave": dada.token} if via == "qr" else {"cifras": dada.cifras}
    primera: list[Entrada] = []

    async def se_cambia_y_liberan_la_tres() -> None:
        primera.append(await salon.cambiar(ana, dada))
        async with salon.real.fabrica() as s:
            await _liberar(salon, s, ana)

    _justo_antes_de_mirar_la_llave(monkeypatch, via, se_cambia_y_liberan_la_tres)
    async with salon.real.fabrica() as s:
        segunda = await entrada.entrar(s, ocho.codigo_publico, ana, cambiarme=True, **con)
    assert segunda.miembro.id == primera[0].miembro.id
    assert await salon.en_lugar(ocho) == {segunda.miembro.id: ocho.id}
    assert await salon.gastados(dada) == 1


@pytest.mark.ac("AC-34.6")
async def test_unas_cifras_malas_cuentan_un_intento_aunque_el_pase_se_vaya_a_otra_mesa(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    tres, ocho, nueve = await salon.mesa(), await salon.mesa(), await salon.mesa()
    (ana,) = await salon.sentar(tres)
    de_la_ocho, de_la_nueve = await salon.llave(ocho), await salon.llave(nueve)
    malas = f"{(int(de_la_ocho.cifras) + 1) % 1_000_000:06d}"

    async def a_la_nueve() -> None:
        await salon.cambiar(ana, de_la_nueve)

    _justo_antes_de_mirar_la_llave(monkeypatch, "cifras", a_la_nueve)
    async with salon.real.fabrica() as s:
        with pytest.raises(ErrorCarta) as error:
            await entrada.entrar(s, ocho.codigo_publico, ana, cifras=malas, cambiarme=True)
    assert error.value.codigo == "CODIGO_INCORRECTO"
    async with salon.real.fabrica() as s:
        assert await s.scalar(select(LlaveMesa.intentos).where(LlaveMesa.id == de_la_ocho.id)) == 1
    assert list((await salon.en_lugar(tres, ocho, nueve)).values()) == [nueve.id]


@pytest.mark.ac("AC-34.6")
async def test_se_cambia_justo_antes_de_que_la_segunda_mire_en_que_mesa_esta(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Las dos primeras lecturas son dos sentencias: el primer cambio puede confirmar entre las
    dos. Con la llave de tres lugares, tomarla por alguien libre la sentaría dos veces."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho, cupo=3)
    primera: list[Entrada] = []

    async def se_cambia() -> None:
        primera.append(await salon.cambiar(ana, dada))

    _en_medio(monkeypatch, entrada, "_en_otra_mesa", se_cambia)
    segunda = await salon.cambiar(ana, dada)
    assert segunda.miembro.id == primera[0].miembro.id
    assert await salon.en_lugar(tres, ocho) == {segunda.miembro.id: ocho.id}
    assert await salon.gastados(dada) == 1


@pytest.mark.ac("AC-34.6", "AC-01.4")
@pytest.mark.parametrize("con", ["qr", "cifras", "nada", "nada_y_liberan"])
async def test_volver_a_la_mesa_que_acaba_de_dejar_no_la_sienta_dos_veces(
    salon: Salon, monkeypatch: pytest.MonkeyPatch, con: str
) -> None:
    """Una petición a «su mesa» (la 3) pasa las comprobaciones, el cambio a la 8 confirma y ella
    toma la 3 después: ya no es alguien que vuelve ni alguien libre, es quien se cambió."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    ana, _ = await salon.sentar(tres, 2)
    de_la_tres, de_la_ocho = await salon.llave(tres), await salon.llave(ocho)
    datos: dict[str, Any] = {
        "qr": {"llave": de_la_tres.token},
        "cifras": {"cifras": de_la_tres.cifras},
    }
    if con.startswith("nada"):
        await salon.variante_comoda()
    entradas: list[Entrada] = []

    async def se_cambia() -> None:
        entradas.append(await salon.cambiar(ana, de_la_ocho))
        if con == "nada_y_liberan":
            async with salon.real.fabrica() as s:
                await _liberar(salon, s, ana)

    _en_medio(monkeypatch, entrada, "_de_esta_mesa", se_cambia, despues=con != "nada_y_liberan")
    async with salon.real.fabrica() as s:
        with pytest.raises(ErrorCarta) as error:
            await entrada.entrar(s, tres.codigo_publico, ana, **datos.get(con, {}))
    assert error.value.codigo == "YA_EN_OTRA_MESA"
    assert error.value.detalles["mesa_numero"] == ocho.numero
    en_lugar = await salon.en_lugar(tres, ocho)
    assert [m for m, mesa_id in en_lugar.items() if mesa_id == ocho.id] == [entradas[0].miembro.id]
    assert list(en_lugar.values()).count(tres.id) == (0 if con == "nada_y_liberan" else 1)
    assert await salon.gastados(de_la_tres) == 0


@pytest.mark.ac("AC-34.6", "AC-34.3")
async def test_si_validan_su_pago_justo_antes_no_se_la_saca_de_ningun_lado(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ana estaba sin pagar al mirar y pagada al bloquear la 3: ya está libre. Su cuenta en la 3
    se queda `pagada` (no `retirado`) y no hay ningún cambio que seguir."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    ana, _ = await salon.sentar(tres, 2)
    async with salon.real.fabrica() as s:
        await ciclo.cerrar_mi_cuenta(s, ana, pendientes="descartar")
    dada = await salon.llave(ocho)

    async def validan() -> None:
        async with salon.real.fabrica() as s:
            await _validar(salon, s, ana)

    _justo_antes_de_mirar_la_llave(monkeypatch, "qr", validan)
    entra = await salon.cambiar(ana, dada)
    assert await salon.estado(ana) == "pagada"
    assert await salon.estado(entra.invitado) == "activo"
    ambito = idempotencia.ambito("cambio", ana.miembro_id)
    assert await salon.contar(ClaveIdempotencia, ClaveIdempotencia.ambito == ambito) == 0


# ---------------------------------------------------------------------------
# El mismo intento dos veces a la vez, sin venir de ninguna mesa
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.6", "AC-42.9")
@pytest.mark.parametrize("cambiarme", [True, False])
@pytest.mark.parametrize(("via", "cupo"), [("qr", 1), ("qr", 3), ("cifras", 1), ("cifras", 3)])
async def test_el_mismo_intento_dos_veces_a_la_vez_es_una_sola_entrada(
    salon: Salon, monkeypatch: pytest.MonkeyPatch, via: str, cupo: int, cambiarme: bool
) -> None:
    """La misma `Idempotency-Key`: el primero entra justo cuando el segundo ya buscó la repetición.
    Con lugares de sobra no se gasta otro; sin ellos, el rechazo ya no es verdad."""
    ocho = await salon.mesa()
    dada = await salon.llave(ocho, cupo=cupo)
    con = {"llave": dada.token} if via == "qr" else {"cifras": dada.cifras}
    clave = salon.clave()
    entradas: list[Entrada] = []

    async def entra() -> None:
        async with salon.real.fabrica() as s:
            entradas.append(
                await entrada.entrar(
                    s, ocho.codigo_publico, None, clave=clave, cambiarme=cambiarme, **con
                )
            )

    _justo_antes_de_mirar_la_llave(monkeypatch, via, entra)
    await entra()
    primera, segunda = entradas
    assert segunda.miembro.id == primera.miembro.id and segunda.repetida
    assert await salon.en_lugar(ocho) == {primera.miembro.id: ocho.id}
    assert await salon.gastados(dada) == 1


@pytest.mark.ac("AC-42.6", "AC-42.13")
@pytest.mark.parametrize("como", ["qr", "ventana"])
async def test_el_mismo_intento_a_la_vez_y_sin_forzar_nada(salon: Salon, como: str) -> None:
    if como == "ventana":
        await salon.variante_comoda()
    for _ in range(VUELTAS):
        ocho = await salon.mesa()
        dada = await salon.llave(ocho, cupo=3)
        clave = salon.clave()

        async def entra(
            ocho: Mesa = ocho, dada: llaves.LlaveDada = dada, clave: str = clave
        ) -> Entrada:
            async with salon.real.fabrica() as s:
                con = {"llave": dada.token} if como == "qr" else {}
                return await entrada.entrar(s, ocho.codigo_publico, None, clave=clave, **con)

        resultados = await a_la_vez(entra(), entra(), entra())
        assert all(isinstance(r, Entrada) for r in resultados), resultados
        assert len({r.miembro.id for r in resultados}) == 1
        assert len(await salon.en_lugar(ocho)) == 1


@pytest.mark.ac("AC-42.6")
async def test_un_rechazo_de_verdad_con_la_clave_de_antes_sigue_siendo_un_rechazo(
    salon: Salon,
) -> None:
    """Quien entró con esa clave ya salió: la repetición no la devuelve y la llave no tiene más
    lugares. Es un rechazo, no una vuelta que nunca acaba."""
    ocho = await salon.mesa()
    dada = await salon.llave(ocho, cupo=1)
    clave = salon.clave()
    primera = await salon.entrar(None, dada, clave=clave)
    async with salon.real.fabrica() as s:
        await entrada.salir(s, primera.invitado)
    with pytest.raises(ErrorCarta) as error:
        await salon.entrar(None, dada, clave=clave)
    assert error.value.codigo == "LLAVE_VENCIDA"


@pytest.mark.ac("AC-34.1", "AC-34.6")
async def test_el_mismo_pase_a_dos_mesas_a_la_vez_acaba_en_una(salon: Salon) -> None:
    for _ in range(VUELTAS):
        tres, ocho, nueve = [await salon.mesa() for _ in range(3)]
        (ana,) = await salon.sentar(tres)
        a_la_ocho, a_la_nueve = await salon.llave(ocho), await salon.llave(nueve)
        resultados = await a_la_vez(salon.cambiar(ana, a_la_ocho), salon.cambiar(ana, a_la_nueve))
        assert all(isinstance(r, Entrada) for r in resultados), resultados
        en_lugar = await salon.en_lugar(tres, ocho, nueve)
        assert len(en_lugar) == 1, en_lugar
        # Y es el lugar de uno de los dos pases que recibió, no el de un tercero.
        assert set(en_lugar) <= {r.miembro.id for r in resultados}


# ---------------------------------------------------------------------------
# El pase nuevo se usa mientras otra petición con el de antes espera (segunda vuelta de la maestra)
# ---------------------------------------------------------------------------


async def _se_cambia_y_lee(salon: Salon, pase: Invitado, dada: llaves.LlaveDada) -> Entrada:
    """El cambio y la primera lectura de la mesa nueva: el pase de antes ya no vale por el nuevo."""
    hecha = await salon.cambiar(pase, dada)
    async with salon.real.fabrica() as s:
        await entrada.olvidar_el_cambio(s, pase.miembro_id, hecha.miembro.id)
    return hecha


async def _alguien_espera_un_candado(salon: Salon) -> None:
    async with salon.real.fabrica() as s:
        for _ in range(400):
            esperan = await s.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            await s.rollback()
            if esperan:
                return
            await asyncio.sleep(0.005)
    raise AssertionError("nadie llegó a esperar el candado")


@pytest.mark.ac("AC-34.1", "AC-34.6")
async def test_un_cambio_que_espera_su_candado_no_la_sienta_en_otra_mesa_mas(salon: Salon) -> None:
    """Sin parchear nada: Ana pide 3 → 9 y espera por la 9; con el mismo pase se cambia a la 8 y lee
    su mesa. Cuando la 9 se suelta ya no está en la 3 ni queda a dónde seguirla: no es alguien
    libre."""
    nueve, tres = sorted([await salon.mesa(), await salon.mesa()], key=lambda m: m.id)
    ocho = await salon.mesa()
    (ana,), (carla,) = await salon.sentar(tres), await salon.sentar(nueve)
    a_la_nueve, a_la_ocho = await salon.llave(nueve), await salon.llave(ocho)
    async with salon.real.fabrica() as quien_retiene:
        await quien_retiene.execute(
            select(SesionGrupal.id).where(SesionGrupal.id == carla.sesion_id).with_for_update()
        )
        espera = asyncio.create_task(salon.cambiar(ana, a_la_nueve))
        await _alguien_espera_un_candado(salon)
        en_la_ocho = await _se_cambia_y_lee(salon, ana, a_la_ocho)
        await quien_retiene.rollback()
    with pytest.raises(ErrorCarta) as error:
        await espera
    assert (error.value.http, error.value.codigo) == (503, "SERVICIO_OCUPADO")
    assert await salon.en_lugar(tres, ocho, nueve) == {
        en_la_ocho.miembro.id: ocho.id,
        carla.miembro_id: nueve.id,
    }
    assert await salon.gastados(a_la_nueve) == 0
    # Con el pase que ya tiene su teléfono, el mismo toque sí la lleva a la 9.
    ahora = await salon.cambiar(en_la_ocho.invitado, a_la_nueve)
    assert (await salon.en_lugar(tres, ocho, nueve))[ahora.miembro.id] == nueve.id


@pytest.mark.ac("AC-34.1", "AC-34.6")
@pytest.mark.parametrize("anterior_primero", [True, False])
@pytest.mark.parametrize("cambios", [1, 2])
async def test_un_pase_de_antes_que_espera_no_saca_de_su_mesa_a_quien_ya_usa_el_nuevo(
    salon: Salon, anterior_primero: bool, cambios: int
) -> None:
    """Sin parchear nada: Ana pasó de la 7 a la 8 y todavía no leyó su mesa, así que su pase de la 7
    vale por el nuevo. Con él pide la 9 y espera su candado; mientras, el teléfono lee la 8. Al
    soltarse la 9 ese pase ya no es de nadie: no la mueve. Da igual cuál de las dos mesas se bloquea
    primero y cuántas respuestas seguidas se perdieron."""
    ocho, nueve = await salon.dos_mesas(anterior_primero=anterior_primero)
    (ana,), (carla,) = await salon.sentar(await salon.mesa()), await salon.sentar(nueve)
    hecha = None
    for mesa in [*[await salon.mesa() for _ in range(cambios - 1)], ocho]:
        hecha = await salon.cambiar(hecha.invitado if hecha else ana, await salon.llave(mesa))
    assert hecha is not None
    a_la_nueve = await salon.llave(nueve)
    async with salon.real.fabrica() as quien_retiene:
        await quien_retiene.execute(
            select(SesionGrupal.id).where(SesionGrupal.id == carla.sesion_id).with_for_update()
        )
        espera = asyncio.create_task(salon.cambiar(ana, a_la_nueve))
        await _alguien_espera_un_candado(salon)
        async with salon.real.fabrica() as s:
            await entrada.olvidar_el_cambio(s, ana.miembro_id, hecha.miembro.id)
        await quien_retiene.rollback()
    with pytest.raises(ErrorCarta) as error:
        await espera
    assert (error.value.http, error.value.codigo) == (503, "SERVICIO_OCUPADO")
    assert await salon.en_lugar(ocho, nueve) == {
        hecha.miembro.id: ocho.id,
        carla.miembro_id: nueve.id,
    }
    assert await salon.gastados(a_la_nueve) == 0
    # Con el pase que sí es suyo, el mismo toque la lleva.
    ahora = await salon.cambiar(hecha.invitado, a_la_nueve)
    assert (await salon.en_lugar(ocho, nueve))[ahora.miembro.id] == nueve.id


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("anterior_primero", [True, False])
async def test_un_pase_de_antes_que_espera_y_sigue_valiendo_si_la_cambia(
    salon: Salon, anterior_primero: bool
) -> None:
    """La misma espera sin que nadie lea la 8: la respuesta de ese cambio se perdió, el pase de la 7
    es el único que tiene el teléfono y sigue llevando a Ana."""
    ocho, nueve = await salon.dos_mesas(anterior_primero=anterior_primero)
    (ana,), (carla,) = await salon.sentar(await salon.mesa()), await salon.sentar(nueve)
    await salon.cambiar(ana, await salon.llave(ocho))
    a_la_nueve = await salon.llave(nueve)
    async with salon.real.fabrica() as quien_retiene:
        await quien_retiene.execute(
            select(SesionGrupal.id).where(SesionGrupal.id == carla.sesion_id).with_for_update()
        )
        espera = asyncio.create_task(salon.cambiar(ana, a_la_nueve))
        await _alguien_espera_un_candado(salon)
        await quien_retiene.rollback()
    ahora = await espera
    assert await salon.en_lugar(ocho, nueve) == {
        ahora.miembro.id: nueve.id,
        carla.miembro_id: nueve.id,
    }


@pytest.mark.ac("AC-34.1", "AC-34.6")
@pytest.mark.parametrize("con_clave", [False, True])
async def test_el_mismo_cambio_repetido_cuando_ya_leyo_su_mesa_no_la_sienta_dos_veces(
    salon: Salon, monkeypatch: pytest.MonkeyPatch, con_clave: bool
) -> None:
    """Con otra clave o sin ninguna no hay repetición que buscar: sólo la guarda lo impide."""
    tres, ocho = await salon.dos_mesas(anterior_primero=True)
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho, cupo=3)
    entradas: list[Entrada] = []

    async def se_cambia() -> None:
        entradas.append(await _se_cambia_y_lee(salon, ana, dada))

    _en_medio(monkeypatch, entrada, "_bloquear_al_que_se_cambia", se_cambia)
    with pytest.raises(ErrorCarta) as error:
        await salon.cambiar(ana, dada, salon.clave() if con_clave else None)
    assert (error.value.http, error.value.codigo) == (503, "SERVICIO_OCUPADO")
    assert await salon.en_lugar(tres, ocho) == {entradas[0].miembro.id: ocho.id}
    assert await salon.gastados(dada) == 1


@pytest.mark.ac("AC-34.1", "AC-34.6")
async def test_el_503_de_quien_ya_se_cambio_dice_cuanto_esperar(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El mismo cruce, visto por quien llama: el 503 de `entrada` trae su `Retry-After`."""
    tres, ocho = await salon.dos_mesas(anterior_primero=True)
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho, cupo=3)

    async def se_cambia() -> None:
        await _se_cambia_y_lee(salon, ana, dada)

    _en_medio(monkeypatch, entrada, "_bloquear_al_que_se_cambia", se_cambia)
    async with await cliente_confirmado() as cliente:
        respuesta = await cliente.post(
            f"{P}/sesion/entrar",
            json={"llave": dada.token, "cambiarme": True},
            headers={**con_token(emitir_token_invitado(ana)), SIN_LLAVE: "1"},
        )
    assert respuesta.status_code == 503, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "2"


@pytest.mark.ac("AC-34.1", "AC-34.6", "AC-01.4")
async def test_volver_a_la_mesa_que_dejo_cuando_ya_leyo_la_nueva_no_la_sienta_dos_veces(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    tres, ocho = await salon.mesa(), await salon.mesa()
    ana, beto = await salon.sentar(tres, 2)
    de_la_tres, de_la_ocho = await salon.llave(tres), await salon.llave(ocho)
    entradas: list[Entrada] = []

    async def se_cambia() -> None:
        entradas.append(await _se_cambia_y_lee(salon, ana, de_la_ocho))

    _en_medio(monkeypatch, entrada, "_de_esta_mesa", se_cambia, despues=True)
    with pytest.raises(ErrorCarta) as error:
        await salon.entrar(ana, de_la_tres)
    assert (error.value.http, error.value.codigo) == (503, "SERVICIO_OCUPADO")
    assert await salon.en_lugar(tres, ocho) == {
        beto.miembro_id: tres.id,
        entradas[0].miembro.id: ocho.id,
    }
    assert await salon.gastados(de_la_tres) == 0


@pytest.mark.ac("AC-34.1", "AC-34.6")
@pytest.mark.parametrize("que", ["vuelve_a_la_que_dejo", "repite_el_cambio"])
async def test_si_lee_su_mesa_entre_dos_vueltas_tampoco(
    salon: Salon, monkeypatch: pytest.MonkeyPatch, que: str
) -> None:
    """La petición descubre el cambio, vuelve a empezar y justo ahí se olvida: que ahora no haya a
    dónde seguirla no la vuelve alguien libre, porque al empezar esta petición no lo era. Al que
    repite el cambio tampoco se le dice que su llave ya no vale: la gastó el primero."""
    # En este orden: así quien repite el cambio todavía no tiene la 8 cuando el primero la toma.
    tres, ocho = sorted([await salon.mesa(), await salon.mesa()], key=lambda m: m.id)
    ana, _ = await salon.sentar(tres, 2)  # la 3 sigue abierta cuando Ana se va
    a_la_ocho, a_la_tres = await salon.llave(ocho, cupo=1), await salon.llave(tres)
    entradas: list[Entrada] = []

    async def lee_su_mesa() -> None:
        async with salon.real.fabrica() as s:
            await entrada.olvidar_el_cambio(s, ana.miembro_id, entradas[0].miembro.id)

    async def se_cambia() -> None:
        entradas.append(await salon.cambiar(ana, a_la_ocho))
        _en_medio(monkeypatch, entrada, "_en_otra_mesa", lee_su_mesa)  # la vuelta siguiente

    if que == "repite_el_cambio":
        _en_medio(monkeypatch, entrada, "_bloquear_al_que_se_cambia", se_cambia)
        otra_vez = salon.cambiar(ana, a_la_ocho)
    else:
        _en_medio(monkeypatch, entrada, "_de_esta_mesa", se_cambia, despues=True)
        otra_vez = salon.entrar(ana, a_la_tres)
    with pytest.raises(ErrorCarta) as error:
        await otra_vez
    assert (error.value.http, error.value.codigo) == (503, "SERVICIO_OCUPADO")
    en_lugar = await salon.en_lugar(tres, ocho)
    assert sorted(en_lugar.values()) == sorted([tres.id, ocho.id])
    assert en_lugar[entradas[0].miembro.id] == ocho.id


@pytest.mark.ac("AC-34.6")
async def test_un_rechazo_que_ya_no_es_verdad_tampoco_se_da_si_ya_leyo_su_mesa(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El primero gastó el último lugar de la llave y ya leyó su mesa: decirle al segundo que esa
    entrada ya no vale sería falso."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho, cupo=1)

    async def se_cambia() -> None:
        await _se_cambia_y_lee(salon, ana, dada)

    _justo_antes_de_mirar_la_llave(monkeypatch, "qr", se_cambia)
    with pytest.raises(ErrorCarta) as error:
        await salon.cambiar(ana, dada)
    assert (error.value.http, error.value.codigo) == (503, "SERVICIO_OCUPADO")


@pytest.mark.ac("AC-34.3", "AC-34.6")
@pytest.mark.parametrize("a_cual", ["la_que_dejo", "otra", "la_de_quien_se_cambio"])
async def test_un_pase_de_antes_ya_usado_entra_normal_a_una_mesa(salon: Salon, a_cual: str) -> None:
    """Al empezar la petición ya estaba olvidado: es alguien libre con una llave, no un 503 durante
    24 horas."""
    tres, ocho, nueve = [await salon.mesa() for _ in range(3)]
    ana, beto = await salon.sentar(tres, 2)
    en_la_ocho = await _se_cambia_y_lee(salon, ana, await salon.llave(ocho))
    destino = {"la_que_dejo": tres, "otra": nueve, "la_de_quien_se_cambio": ocho}[a_cual]
    entro = await salon.cambiar(ana, await salon.llave(destino))
    assert entro.miembro.id not in (ana.miembro_id, en_la_ocho.miembro.id)
    assert await salon.en_lugar(tres, ocho, nueve) == {
        beto.miembro_id: tres.id,
        en_la_ocho.miembro.id: ocho.id,
        entro.miembro.id: destino.id,
    }


# ---------------------------------------------------------------------------
# El cambio mientras el personal hace algo en cualquiera de las dos mesas
# ---------------------------------------------------------------------------

# Lo que el personal puede recibir si el cambio le ganó, o si le ganó él.
RECHAZOS_DEL_PERSONAL = {
    "SESION_NO_VIGENTE",
    "COMENSAL_FUERA_DE_LA_MESA",
    "CUENTA_ABIERTA",
    "CARGOS_SIN_PAGAR",
    "MESA_CON_PENDIENTES",
    "SIN_ORDENES_CONFIRMADAS",
    "MIEMBRO_NO_ENCONTRADO",
    "CARGOS_POR_CANCELAR",
}
RECHAZOS_DEL_CAMBIO = {
    "MESA_CERRANDO_CUENTA",
    "LLAVE_VENCIDA",
    "CARGOS_SIN_PAGAR",
}

Accion = Callable[[Salon, AsyncSession, Invitado], Awaitable[Any]]


async def _cerrar_todas(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await ciclo.cerrar_cuentas_de_la_mesa(
        s, salon.real.restaurante_id, quien.sesion_id, salon.autor
    )


async def _cerrar_la_suya(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await ciclo.cerrar_cuenta_de_comensal(
        s, salon.real.restaurante_id, quien.sesion_id, quien.miembro_id, salon.autor
    )


async def _liberar(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await ciclo.liberar(
        s, salon.real.restaurante_id, quien.sesion_id, salon.capitan, con_cargos=True
    )


async def _liberar_marcando(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await ciclo.liberar(
        s,
        salon.real.restaurante_id,
        quien.sesion_id,
        salon.capitan,
        con_cargos=True,
        no_habia_nadie=True,
    )


async def _validar(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await ciclo.validar_pago(
        s, salon.real.restaurante_id, quien.sesion_id, quien.miembro_id, salon.autor
    )


async def _mandar_la_ronda(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await ciclo.mandar_ronda(s, salon.real.restaurante_id, quien.sesion_id, salon.autor)


async def _quitar(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    return await correcciones.quitar(
        s, salon.real.restaurante_id, quien.sesion_id, quien.miembro_id, salon.autor
    )


async def _dar_entrada(salon: Salon, s: AsyncSession, quien: Invitado) -> Any:
    grupal = await s.get(SesionGrupal, quien.sesion_id)
    assert grupal is not None
    return await llaves.dar_del_personal(s, salon.real.restaurante_id, grupal.mesa_id, salon.autor)


ACCIONES: dict[str, Accion] = {
    "cerrar_todas": _cerrar_todas,
    "cerrar_la_suya": _cerrar_la_suya,
    "liberar": _liberar,
    "liberar_marcando": _liberar_marcando,
    "validar": _validar,
    "mandar_la_ronda": _mandar_la_ronda,
    "quitar": _quitar,
    "dar_entrada": _dar_entrada,
}


@pytest.mark.ac("AC-34.6", "AC-29.4", "AC-29.8")
@pytest.mark.parametrize("en", ["anterior", "nueva"])
@pytest.mark.parametrize("accion", list(ACCIONES))
async def test_el_cambio_mientras_el_personal_mueve_una_de_las_dos_mesas(
    salon: Salon, accion: str, en: str
) -> None:
    """Ana y Beto en la 3, Carla en la 8. En la 3 la acción es sobre Ana, que se está yendo. Una
    vuelta por cada retraso del personal (0, 4, 8 y 12 ms)."""
    for vuelta in range(max(VUELTAS // 2, 1)):
        tres, ocho = await salon.mesa(), await salon.mesa()
        ana, beto = await salon.sentar(tres, 2)
        (carla,) = await salon.sentar(ocho)
        await salon.real.agregar(ana if accion != "mandar_la_ronda" else beto)
        if accion == "mandar_la_ronda":
            await salon.real.agregar(ana)
            await salon.real.confirmar(ana)  # falta Beto; Marisol la manda sin esperarlo
        if accion == "validar":
            for quien in (ana, carla):
                async with salon.real.fabrica() as s:
                    await ciclo.cerrar_mi_cuenta(s, quien, pendientes="descartar")
            async with salon.real.fabrica() as s:  # la 8 sigue abierta: que pueda recibir a Ana
                await ciclo.reabrir_mesa(s, salon.real.restaurante_id, carla.sesion_id, salon.autor)
        dada = await salon.llave(ocho)
        sobre = ana if en == "anterior" else carla

        async def del_personal(sobre: Invitado = sobre, espera: float = vuelta % 4 / 250) -> Any:
            await asyncio.sleep(espera)
            async with salon.real.fabrica() as s:
                return await ACCIONES[accion](salon, s, sobre)

        cambio, personal = await a_la_vez(salon.cambiar(ana, dada), del_personal())

        assert codigo(personal) in {None, *RECHAZOS_DEL_PERSONAL}, personal
        assert codigo(cambio) in {None, *RECHAZOS_DEL_CAMBIO}, cambio
        en_lugar = await salon.en_lugar(tres, ocho)
        antes = await salon.estado(ana)
        if isinstance(cambio, Entrada):
            # Ya no está en la 3: o salió, o su cuenta quedó pagada o su mesa liberada antes.
            assert antes in ("retirado", "pagada") or ana.miembro_id not in en_lugar
            nueva = await salon.estado(cambio.invitado)
            liberada = en == "nueva" and accion.startswith("liberar") and personal is None
            assert (cambio.miembro.id in en_lugar) is not liberada
            assert nueva in ("activo", "cuenta_cerrada")
        else:
            # Se quedó: el cambio no la sacó de la 3 ni la dejó en la 8.
            retirada_por_marisol = en == "anterior" and accion == "quitar" and personal is None
            assert antes != "retirado" or retirada_por_marisol, (cambio, personal)
            assert set(en_lugar) <= {ana.miembro_id, beto.miembro_id, carla.miembro_id}
        assert (
            await salon.contar(
                SesionGrupal,
                SesionGrupal.mesa_id.in_([tres.id, ocho.id]),
                SesionGrupal.estado != "cerrada",
            )
            <= 2
        )


@pytest.mark.ac("AC-34.6", "AC-34.4")
async def test_el_cambio_mientras_la_cocina_atiende_y_se_cancela_un_platillo(salon: Salon) -> None:
    """La ronda de la 3 ya salió con lo de Ana: atender, servir o cancelar a la vez nunca la deja
    irse con un cargo encima."""
    for vuelta in range(VUELTAS):
        tres, ocho = await salon.mesa(), await salon.mesa()
        (ana,) = await salon.sentar(tres)
        await salon.sentar(ocho)
        await salon.real.agregar(ana)
        confirmada = await salon.real.confirmar(ana)
        assert confirmada.comanda_id is not None
        dada = await salon.llave(ocho)

        async def cancelar(ana: Invitado = ana) -> Any:
            async with salon.real.fabrica() as s:
                item = await s.scalar(
                    text(
                        "SELECT i.id FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
                        "WHERE o.miembro_id = :m"
                    ),
                    {"m": ana.miembro_id},
                )
                return await correcciones.cancelar_item(
                    s, salon.real.restaurante_id, ana.sesion_id, item, salon.autor
                )

        async def atender(cual: UUID = confirmada.comanda_id) -> Any:
            async with salon.real.fabrica() as s:
                return await comanda.atender(
                    s, salon.real.restaurante_id, cual, salon.autor.personal_id
                )

        cambio, _ = await a_la_vez(
            salon.cambiar(ana, dada), cancelar() if vuelta % 2 else atender()
        )
        vigentes_suyos = await salon.contar(
            Comanda, Comanda.sesion_id == ana.sesion_id, Comanda.estado != "cancelada"
        )
        if isinstance(cambio, Entrada):
            assert vigentes_suyos == 0
        else:
            assert codigo(cambio) == "CARGOS_SIN_PAGAR"
            assert await salon.estado(ana) == "activo"


# ---------------------------------------------------------------------------
# Las cifras: `por_cifras` confirma un intento equivocado
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.6", "AC-42.8")
@pytest.mark.parametrize("cual", ["anterior", "nueva"])
async def test_unas_cifras_malas_se_miran_antes_de_tomar_ningun_candado(
    salon: Salon, cual: str
) -> None:
    """Con otra conexión reteniendo la mesa, el rechazo por las cifras no la espera: si el cambio
    las mirara con las mesas ya tomadas, `por_cifras` soltaría esos candados al confirmar."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,), (carla,) = await salon.sentar(tres), await salon.sentar(ocho)
    dada = await salon.llave(ocho)
    malas = f"{(int(dada.cifras) + 1) % 10**6:06d}"
    async with salon.real.fabrica() as quien_retiene:
        await quien_retiene.execute(
            select(SesionGrupal.id)
            .where(SesionGrupal.id == (ana if cual == "anterior" else carla).sesion_id)
            .with_for_update()
        )
        async with salon.real.fabrica() as s:
            with pytest.raises(ErrorCarta) as rechazo:
                await asyncio.wait_for(
                    entrada.entrar(s, ocho.codigo_publico, ana, cifras=malas, cambiarme=True), 2
                )
        await quien_retiene.rollback()
    assert rechazo.value.codigo == "CODIGO_INCORRECTO"
    async with salon.real.fabrica() as s:
        fila = await s.get(LlaveMesa, dada.id)
        assert fila is not None and fila.intentos == 1  # quedó contado
    assert await salon.en_lugar(tres, ocho) == {ana.miembro_id: tres.id, carla.miembro_id: ocho.id}


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("anterior_primero", [True, False])
@pytest.mark.parametrize("cual", ["anterior", "nueva"])
async def test_una_mesa_ocupada_responde_503_y_no_cambia_nada(
    salon: Salon, cual: str, anterior_primero: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El plazo de candado del comensal (T-4.4) vale también aquí, con cualquiera de las dos."""
    tres, ocho = await salon.dos_mesas(anterior_primero=anterior_primero)
    (ana,), (carla,) = await salon.sentar(tres), await salon.sentar(ocho)
    await salon.real.agregar(ana)
    await salon.real.confirmar(ana)  # la ronda sale con ella: que no se pierda nada de eso
    dada = await salon.llave(ocho)
    async with salon.real.fabrica() as s:
        foto = await foto_de_las_mesas(s, tres.id, ocho.id)
    cliente = await cliente_confirmado()
    async with cliente, salon.real.fabrica() as quien_retiene:
        await quien_retiene.execute(
            select(SesionGrupal.id)
            .where(SesionGrupal.id == (ana if cual == "anterior" else carla).sesion_id)
            .with_for_update()
        )
        # Sólo para la que espera: con el plazo corto, el `COMMIT` de quien prepara también falla (`/pruebas`).
        monkeypatch.setattr("app.services.orden.PLAZO_CANDADO_COMENSAL_MS", 200)
        respuesta = await cliente.post(
            f"{P}/sesion/entrar",
            json={"llave": dada.token, "cambiarme": True},
            headers={**con_token(emitir_token_invitado(ana)), SIN_LLAVE: "1"},
        )
        await quien_retiene.rollback()
        assert respuesta.status_code == 503, respuesta.text
        assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
        assert "retry-after" in respuesta.headers and "set-cookie" not in respuesta.headers
    async with salon.real.fabrica() as s:
        assert await foto_de_las_mesas(s, tres.id, ocho.id) == foto


@pytest.mark.ac("AC-34.6")
async def test_si_la_base_falla_al_confirmar_no_queda_a_medias(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Un fallo después de haberla sacado de la 3 (aquí, al guardar el registro del cambio)."""
    tres, ocho = await salon.mesa(), await salon.mesa()
    (ana,) = await salon.sentar(tres)
    dada = await salon.llave(ocho)

    async def falla(s: AsyncSession, *a: Any) -> None:
        await s.execute(text("SELECT 1 / 0"))

    monkeypatch.setattr(entrada, "_anotar_el_cambio", falla)
    with pytest.raises(DBAPIError):
        await salon.cambiar(ana, dada)
    assert await salon.en_lugar(tres, ocho) == {ana.miembro_id: tres.id}
    assert await salon.contar(SesionGrupal, SesionGrupal.mesa_id == ocho.id) == 0
    assert await salon.gastados(dada) == 0


# ---------------------------------------------------------------------------
# Las dos mesas se enteran
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.6", "AC-02.3")
async def test_avisa_a_las_dos_mesas_y_al_piso_y_un_rechazo_a_nadie(
    salon: Salon, oyente: Oyente
) -> None:
    tres, ocho = await salon.mesa(), await salon.mesa()
    ana, beto = await salon.sentar(tres, 2)
    (carla,) = await salon.sentar(ocho)
    dada = await salon.llave(ocho)
    await salon.real.agregar(beto)
    await salon.real.confirmar(beto)

    async def nuevos(desde: int) -> set[tuple[str, str]]:
        return set((await oyente.esperar())[desde:])

    await ciclo_cerrar(salon, carla)
    antes = len(await oyente.esperar())
    with pytest.raises(ErrorCarta) as rechazo:
        await salon.cambiar(ana, dada)
    assert rechazo.value.codigo == "MESA_CERRANDO_CUENTA" and await nuevos(antes) == set()

    async with salon.real.fabrica() as s:
        await ciclo.reabrir_mesa(s, salon.real.restaurante_id, carla.sesion_id, salon.autor)
    antes = len(await oyente.esperar())
    await salon.cambiar(ana, dada)
    assert await nuevos(antes) == {
        ("carta_mesa", str(ana.sesion_id)),
        ("carta_mesa", str(carla.sesion_id)),
        ("carta_restaurante", str(salon.real.restaurante_id)),
    }
    # Y la ronda de la 3, que sólo esperaba a Ana, salió con lo de Beto.
    assert await salon.contar(Comanda, Comanda.sesion_id == beto.sesion_id) == 1
    assert (
        await salon.contar(
            OrdenPersonal,
            OrdenPersonal.miembro_id == beto.miembro_id,
            OrdenPersonal.estado == "enviada",
        )
        == 1
    )


async def ciclo_cerrar(salon: Salon, quien: Invitado) -> None:
    async with salon.real.fabrica() as s:
        await ciclo.cerrar_mi_cuenta(s, quien, pendientes="descartar")
