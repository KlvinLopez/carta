"""T-4.23 · las carreras de la mesa y el personal con dos conexiones reales (skill /pruebas §3).

Nota 4 de la ronda de T-4.22: `mesa.marcada_en` se lee sin candado al empezar a unirse por la
ventana de la variante cómoda. «Liberar» con «No había nadie» marca la mesa en la misma
transacción que cierra la sesión (sesión `FOR UPDATE` → fila de la mesa), así que quien esperaba
esa sesión vuelve a leer la marca después de su candado (`entrada._mesa_marcada`) y pide la llave.
Regresar sólo toma la mesa: con «Liberar» y con «Dar entrada» (sesión → mesa) no hay ciclo.

B3 de la ronda 1: «Dar entrada» con la mesa vista libre toma la mesa `FOR UPDATE` (choca con el
`FOR KEY SHARE` de quien abre una sesión en ella) y relee la sesión viva; se prueba con quien la
abre por la ventana y con una llave, en los dos órdenes.

También: dos comensales que confirman a la vez el mismo «No lo conozco» sacan a la persona una
sola vez (la sesión `FOR UPDATE` los ordena), y el orden de `unido_en`, con el que se decide de
quién se puede dudar (AC-42.27), es el orden en que cada quien entró a la mesa, no el orden en que
empezó su petición (A1 de la ronda 1 de T-4.27).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.models import Mesa, MiembroSesion
from app.services import ciclo, correcciones, dudas, entrada
from app.services import llaves as llaves_servicio
from app.services.entrada import AutorPersonal
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.integration.test_llave_mesa_carreras import (
    _codigo,
    _contar,
    _dar,
    _esperar_bloqueo,
    _marisol,
    _pid,
)
from tests.llave_pruebas import llave_nueva, llaves_confirmadas


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _comoda(mesa: MesaReal) -> None:
    async with mesa.fabrica() as s:
        await s.execute(
            text("UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r"),
            {"r": mesa.restaurante_id},
        )
        await s.commit()


async def _por_la_ventana(mesa: MesaReal) -> Any:
    """Unirse sin llave: sólo entra mientras la mesa es nueva en la variante cómoda."""
    async with mesa.fabrica() as s:
        return await entrada.entrar(s, mesa.mesa.codigo_publico)


async def _marcada(mesa: MesaReal) -> Any:
    async with mesa.fabrica() as s:
        return await s.scalar(select(Mesa.marcada_en).where(Mesa.id == mesa.mesa.id))


async def _dueno(mesa: MesaReal) -> AutorPersonal:
    """Un propietario del restaurante confirmado. Su usuario no se va con el restaurante: lo
    borra `borrar_duenos_creados` al final de la prueba (`tests/llave_pruebas.py`)."""
    async with mesa.fabrica() as s:
        fila = await s.get(Mesa, mesa.mesa.id)
        assert fila is not None
        return await llaves_confirmadas.dueno(s, fila)


@pytest.mark.ac("AC-42.20", "AC-42.13")
async def test_liberar_con_no_habia_nadie_primero_y_la_ventana_despues_pide_la_llave(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """«Liberar» con «No había nadie» tiene la sesión cuando llega quien se une por la ventana:
    espera; al pasar, la sesión ya no está viva y la mesa está marcada. Sin volver a leer la marca
    abriría una sesión nueva por la ventana; con la lectura, `LLAVE_NECESARIA` y ninguna sesión."""
    await _comoda(mesa_real)
    autor = await _marisol(mesa_real)
    ana = await _por_la_ventana(mesa_real)
    # El primer paso de `ciclo._terminar`, ya con la sesión `FOR UPDATE` (antes era el cierre de
    # las solicitudes, que retiró T-4.26).
    original = ciclo.servicio_orden.cerrar_ordenes_armando
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(ciclo.servicio_orden, "cerrar_ordenes_armando", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        liberar = asyncio.create_task(
            ciclo.liberar(a, mesa_real.restaurante_id, ana.sesion.id, autor, no_habia_nadie=True)
        )
        await asyncio.wait_for(dentro.wait(), 5)
        unirse = asyncio.create_task(entrada.entrar(b, mesa_real.mesa.codigo_publico))
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(liberar, unirse, return_exceptions=True), 20
        )
    assert not isinstance(resultados[0], BaseException), resultados
    assert _codigo(resultados[1]) == "LLAVE_NECESARIA", resultados
    assert await _marcada(mesa_real) is not None
    sesiones, vivas, _ = await _contar(mesa_real)
    assert (sesiones, vivas) == (1, 0)


@pytest.mark.ac("AC-42.20", "AC-42.13")
async def test_unirse_por_la_ventana_primero_y_liberar_con_no_habia_nadie_despues(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El otro orden: quien se une ya tiene la sesión cuando llega «Liberar»; entra a esa sesión,
    «Liberar» espera, la cierra con él dentro y marca la mesa. Nadie se interbloquea, y la
    siguiente persona por la ventana ya pide la llave."""
    await _comoda(mesa_real)
    autor = await _marisol(mesa_real)
    ana = await _por_la_ventana(mesa_real)
    original = entrada._ventana_abierta
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> bool:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(entrada, "_ventana_abierta", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        unirse = asyncio.create_task(entrada.entrar(a, mesa_real.mesa.codigo_publico))
        await asyncio.wait_for(dentro.wait(), 5)
        liberar = asyncio.create_task(
            ciclo.liberar(b, mesa_real.restaurante_id, ana.sesion.id, autor, no_habia_nadie=True)
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(unirse, liberar, return_exceptions=True), 20
        )
    assert not any(isinstance(r, BaseException) for r in resultados), resultados
    assert resultados[0].sesion.id == ana.sesion.id
    assert await _marcada(mesa_real) is not None
    monkeypatch.setattr(entrada, "_ventana_abierta", original)
    with pytest.raises(Exception) as error:
        await _por_la_ventana(mesa_real)
    assert _codigo(error.value) == "LLAVE_NECESARIA"


@pytest.mark.ac("AC-42.20")
async def test_regresar_y_liberar_con_no_habia_nadie_a_la_vez_no_se_interbloquean(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Regresar tiene la mesa (sólo la mesa) cuando «Liberar» con «No había nadie» ya tiene la
    sesión y va por la mesa: «Liberar» espera, regresar termina y la mesa queda marcada otra vez
    por la liberación nueva. Las dos terminan."""
    autor = await _marisol(mesa_real)
    dueno = await _dueno(mesa_real)
    primera = await mesa_real.comensal()
    async with mesa_real.fabrica() as s:
        await ciclo.liberar(
            s, mesa_real.restaurante_id, primera.sesion_id, autor, no_habia_nadie=True
        )
    marca_vieja = await _marcada(mesa_real)
    segunda = await mesa_real.comensal()
    original = ciclo.autor_activo
    dentro, seguir = asyncio.Event(), asyncio.Event()
    llamadas = 0

    async def lento(*a: Any, **k: Any) -> bool:
        nonlocal llamadas
        llamadas += 1
        if a[2].usuario_id is not None:  # sólo regresar (el dueño): «Liberar» va de Marisol
            dentro.set()
            await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(ciclo, "autor_activo", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        regresar = asyncio.create_task(
            ciclo.regresar_mesa(a, mesa_real.restaurante_id, mesa_real.mesa.id, dueno)
        )
        await asyncio.wait_for(dentro.wait(), 5)
        liberar = asyncio.create_task(
            ciclo.liberar(
                b, mesa_real.restaurante_id, segunda.sesion_id, autor, no_habia_nadie=True
            )
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(regresar, liberar, return_exceptions=True), 20
        )
    assert not any(isinstance(r, BaseException) for r in resultados), resultados
    nueva = await _marcada(mesa_real)
    assert nueva is not None and nueva > marca_vieja
    assert llamadas >= 2


@pytest.mark.ac("AC-42.17")
async def test_dos_que_confirman_a_la_vez_lo_sacan_una_sola_vez(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ana dudó de Carla; Beto y Dani confirman a la vez. La sesión `FOR UPDATE` los ordena: el
    primero la saca (`retirado`) y el segundo, al pasar, ya no la encuentra en la mesa (404)."""
    ana, beto, dani, carla = [await mesa_real.comensal() for _ in range(4)]
    async with mesa_real.fabrica() as s:
        assert await dudas.no_lo_conozco(s, ana, carla.miembro_id) == "avisado"
    original = correcciones._en_comandas
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(correcciones, "_en_comandas", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        primero = asyncio.create_task(dudas.no_lo_conozco(a, beto, carla.miembro_id))
        await asyncio.wait_for(dentro.wait(), 5)
        segundo = asyncio.create_task(dudas.no_lo_conozco(b, dani, carla.miembro_id))
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(primero, segundo, return_exceptions=True), 20
        )
    assert resultados[0] == "retirado", resultados
    assert _codigo(resultados[1]) == "MIEMBRO_NO_ENCONTRADO", resultados
    async with mesa_real.fabrica() as s:
        estado = await s.scalar(
            select(MiembroSesion.estado).where(MiembroSesion.id == carla.miembro_id)
        )
        retiradas = await s.scalar(
            text(
                "SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s "
                "AND paso = 'comensal_retirado'"
            ),
            {"s": carla.sesion_id},
        )
    assert (estado, retiradas) == ("retirado", 1)


@pytest.mark.ac("AC-42.27")
async def test_unido_en_es_el_orden_en_que_cada_quien_entro_a_la_mesa(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A1 de la ronda 1 de T-4.27: Beto empieza a unirse antes que Carla, pero se detiene entre el
    principio de su petición y el candado de la sesión (en `entrada._ajustes`); Carla entra y
    confirma mientras tanto. Beto entró **después**: su `unido_en` es mayor que el de Carla, así
    que Carla puede dudar de él y él no de ella. Con la hora tomada al empezar la petición, Beto
    quedaba «antes» y podía dudar de quien ya estaba."""
    await mesa_real.comensal()  # Ana abre la mesa
    llave = await llave_nueva(mesa_real.fabrica, mesa_real.mesa)
    codigo_mesa = mesa_real.mesa.codigo_publico
    original = entrada._ajustes
    dentro, seguir = asyncio.Event(), asyncio.Event()
    llamadas = 0

    async def lento(*a: Any, **k: Any) -> Any:
        nonlocal llamadas
        llamadas += 1
        if llamadas == 1:  # la de Beto
            dentro.set()
            await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(entrada, "_ajustes", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        de_beto = asyncio.create_task(entrada.entrar(a, codigo_mesa, llave=llave))
        await asyncio.wait_for(dentro.wait(), 5)
        carla = await asyncio.wait_for(entrada.entrar(b, codigo_mesa, llave=llave), 20)
        seguir.set()
        beto = await asyncio.wait_for(de_beto, 20)
    async with mesa_real.fabrica() as s:
        llegadas = dict(
            (
                await s.execute(
                    select(MiembroSesion.id, MiembroSesion.unido_en).where(
                        MiembroSesion.id.in_([beto.miembro.id, carla.miembro.id])
                    )
                )
            ).all()
        )
    assert llegadas[beto.miembro.id] > llegadas[carla.miembro.id]
    async with mesa_real.fabrica() as s:
        with pytest.raises(Exception) as error:
            await dudas.no_lo_conozco(s, beto.invitado, carla.miembro.id)
    assert _codigo(error.value) == "ENTRO_ANTES_QUE_TU"
    async with mesa_real.fabrica() as s:
        assert await dudas.no_lo_conozco(s, carla.invitado, beto.miembro.id) == "avisado"


# ---------------------------------------------------------------------------
# B3 de la ronda 1: «Dar entrada» con la mesa vista libre y alguien que la abre a la vez
# ---------------------------------------------------------------------------


async def _abrir(mesa: MesaReal, s: Any, por: str, llave: str | None) -> Any:
    if por == "ventana":
        return await entrada.entrar(s, mesa.mesa.codigo_publico)
    return await entrada.entrar(s, mesa.mesa.codigo_publico, llave=llave)


async def _llaves_vigentes_del_personal(mesa: MesaReal) -> int:
    async with mesa.fabrica() as s:
        return int(
            await s.scalar(
                text(
                    "SELECT count(*) FROM llave_mesa WHERE mesa_id = :m "
                    "AND dada_por <> 'comensal' AND sustituida_en IS NULL"
                ),
                {"m": mesa.mesa.id},
            )
            or 0
        )


@pytest.mark.ac("AC-42.4")
@pytest.mark.parametrize("por", ["ventana", "llave"])
async def test_quien_abre_la_mesa_primero_y_dar_entrada_con_la_mesa_vista_libre_da_409(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch, por: str
) -> None:
    """Alguien abre la mesa libre (por la ventana de la variante cómoda, o con una llave dada
    antes) y, con su sesión todavía sin confirmar, Marisol da la entrada a la mesa que vio libre.
    «Dar entrada» espera el `FOR UPDATE` de la mesa (choca con el `FOR KEY SHARE` de la sesión
    nueva), relee y responde `SESION_NO_VIGENTE`: no da una llave que metería gente en la sesión
    del otro. Sin el `FOR UPDATE`, no esperaba (y `_esperar_bloqueo` falla)."""
    await _comoda(mesa_real)
    autor = await _marisol(mesa_real)
    antes = await _dar(mesa_real, autor) if por == "llave" else None
    pausa = (
        (entrada, "_mesa_marcada") if por == "ventana" else (llaves_servicio, "bloquear_vigente")
    )
    original = getattr(*pausa)
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(*pausa, lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        abre = asyncio.create_task(_abrir(mesa_real, a, por, antes.token if antes else None))
        await asyncio.wait_for(dentro.wait(), 5)
        dar = asyncio.create_task(
            llaves_servicio.dar_del_personal(
                b, mesa_real.restaurante_id, mesa_real.mesa.id, autor, sesion_vista=None
            )
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(asyncio.gather(abre, dar, return_exceptions=True), 20)
    assert not isinstance(resultados[0], BaseException), resultados
    assert _codigo(resultados[1]) == "SESION_NO_VIGENTE", resultados
    _, vivas, _ = await _contar(mesa_real)
    assert vivas == 1
    assert await _llaves_vigentes_del_personal(mesa_real) == (1 if por == "llave" else 0)


@pytest.mark.ac("AC-42.4")
@pytest.mark.parametrize("por", ["ventana", "llave"])
async def test_dar_entrada_primero_con_la_mesa_vista_libre_y_quien_la_abre_despues(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch, por: str
) -> None:
    """El otro orden: «Dar entrada» ya tiene la mesa `FOR UPDATE` cuando alguien intenta abrirla;
    quien abre espera (su sesión nueva pide `FOR KEY SHARE` de la mesa) y nadie se interbloquea.
    Por la ventana entra después a la mesa nueva; con la llave de antes, ya sustituida, «ya no
    vale» y no queda sesión."""
    await _comoda(mesa_real)
    autor = await _marisol(mesa_real)
    antes = await _dar(mesa_real, autor) if por == "llave" else None
    original = entrada.autor_activo
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> bool:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(entrada, "autor_activo", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        dar = asyncio.create_task(
            llaves_servicio.dar_del_personal(
                a, mesa_real.restaurante_id, mesa_real.mesa.id, autor, sesion_vista=None
            )
        )
        await asyncio.wait_for(dentro.wait(), 5)
        abre = asyncio.create_task(_abrir(mesa_real, b, por, antes.token if antes else None))
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(asyncio.gather(dar, abre, return_exceptions=True), 20)
    assert not isinstance(resultados[0], BaseException), resultados
    _, vivas, _ = await _contar(mesa_real)
    if por == "ventana":
        assert not isinstance(resultados[1], BaseException), resultados
        assert vivas == 1
    else:
        assert _codigo(resultados[1]) == "LLAVE_VENCIDA", resultados
        assert vivas == 0
    assert await _llaves_vigentes_del_personal(mesa_real) == 1
