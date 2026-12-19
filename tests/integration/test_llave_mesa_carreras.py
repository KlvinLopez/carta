"""T-4.22 · ronda 1 de revisión: la llave con dos conexiones reales (skill /pruebas §3).

La transacción por prueba de `tests/conftest.py` esconde lo que sólo pasa al confirmar (un
`commit()` dentro de un savepoint no suelta candados) y no deja correr dos conexiones a la vez.
Aquí todo va sobre `mesa_confirmada` (datos confirmados que se borran al final):

- I4: una llave rechazada con la mesa libre no deja sesión ni comensal;
- I6: «Dar entrada» y unirse a la vez no se interbloquean, en los dos órdenes;
- I7: el último lugar de una llave, dos «Dar entrada» y dos «Agregar a alguien» a la vez;
- I8: «Mesa limpia» contra unirse, en los dos órdenes; la llave de una sesión cerrada;
- AC-42.8: los intentos sobreviven al 409 que los cuenta;
- I5: lo armado no multiplica los avisos de la entrada.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import asyncpg
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.db.models import (
    CategoriaMenu,
    LlaveMesa,
    Mesa,
    MiembroSesion,
    PersonalRestaurante,
    Platillo,
    SesionGrupal,
)
from app.services import ciclo, entrada, llaves, orden
from app.services.entrada import AutorPersonal
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import codigo_de_mesa, hash_de_pin_de_prueba


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _marisol(mesa: MesaReal) -> AutorPersonal:
    async with mesa.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=mesa.restaurante_id, nombre="Marisol", pin_hash=hash_de_pin_de_prueba()
        )
        s.add(persona)
        await s.commit()
        return AutorPersonal(personal_id=persona.id)


async def _otra_mesa(mesa: MesaReal, numero: int = 8) -> Mesa:
    async with mesa.fabrica() as s:
        nueva = Mesa(
            restaurante_id=mesa.restaurante_id, numero=numero, codigo_publico=codigo_de_mesa()
        )
        s.add(nueva)
        await s.commit()
        return nueva


async def _dar(mesa: MesaReal, autor: AutorPersonal, de: Mesa | None = None, **k: Any) -> Any:
    async with mesa.fabrica() as s:
        return await llaves.dar_del_personal(
            s, mesa.restaurante_id, (de or mesa.mesa).id, autor, **k
        )


async def _unirse(mesa: MesaReal, de: Mesa | None = None, **k: Any) -> Any:
    async with mesa.fabrica() as s:
        return await entrada.entrar(s, (de or mesa.mesa).codigo_publico, **k)


async def _llave(mesa: MesaReal, llave_id: UUID) -> LlaveMesa:
    async with mesa.fabrica() as s:
        fila = await s.get(LlaveMesa, llave_id)
        assert fila is not None
        return fila


async def _contar(mesa: MesaReal, de: Mesa | None = None) -> tuple[int, int, int]:
    """(sesiones, vivas, miembros) de la mesa."""
    mesa_id = (de or mesa.mesa).id
    async with mesa.fabrica() as s:
        sesiones = await s.scalar(
            select(func.count()).select_from(SesionGrupal).where(SesionGrupal.mesa_id == mesa_id)
        )
        vivas = await s.scalar(
            select(func.count())
            .select_from(SesionGrupal)
            .where(SesionGrupal.mesa_id == mesa_id, SesionGrupal.estado != "cerrada")
        )
        miembros = await s.scalar(
            select(func.count())
            .select_from(MiembroSesion)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .where(SesionGrupal.mesa_id == mesa_id)
        )
        return int(sesiones or 0), int(vivas or 0), int(miembros or 0)


async def _pid(s: AsyncSession) -> int:
    return int(await s.scalar(text("SELECT pg_backend_pid()")) or 0)


async def _esperar_bloqueo(fabrica: async_sessionmaker[AsyncSession], pid: int) -> None:
    async with fabrica() as s:
        for _ in range(500):
            esperando = await s.scalar(
                text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                {"pid": pid},
            )
            if esperando:
                return
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("la otra conexión nunca esperó el candado")


def _codigo(resultado: Any) -> str | None:
    return resultado.codigo if isinstance(resultado, ErrorCarta) else None


# ---------------------------------------------------------------------------
# I4: una llave rechazada con la mesa libre no deja sesión
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.7", "AC-42.9")
@pytest.mark.parametrize("motivo", ["dador_de_baja", "mesa_llena", "cifras_malas"])
async def test_una_llave_rechazada_con_la_mesa_libre_no_deja_sesion(
    mesa_real: MesaReal, motivo: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """I4: con la mesa 8 libre, una llave cuyo dador ya no está, una mesa sin lugar o unas
    cifras que no son: el `rollback()` deshace la sesión que se abría; 0 sesiones y 0
    comensales en la 8."""
    autor = await _marisol(mesa_real)
    ocho = await _otra_mesa(mesa_real)
    dada = await _dar(mesa_real, autor, ocho)
    cuerpo: dict[str, Any] = {"llave": dada.token}
    if motivo == "dador_de_baja":
        async with mesa_real.fabrica() as s:
            await s.execute(
                text(
                    "UPDATE personal_restaurante SET activo = false, sesiones_desde = now() "
                    "WHERE id = :p"
                ),
                {"p": autor.personal_id},
            )
            await s.commit()
    elif motivo == "mesa_llena":

        async def llena(*a: Any, **k: Any) -> bool:
            return True

        monkeypatch.setattr(entrada, "_sin_lugar_para_otro", llena)
    else:
        cuerpo = {"cifras": "000000" if dada.cifras != "000000" else "111111"}
    with pytest.raises(ErrorCarta):
        await _unirse(mesa_real, ocho, **cuerpo)
    assert await _contar(mesa_real, ocho) == (0, 0, 0)


# ---------------------------------------------------------------------------
# I7: carreras por la llave
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.9")
async def test_dos_por_el_ultimo_lugar_de_la_llave_entra_uno(mesa_real: MesaReal) -> None:
    """I7: una llave con un lugar y dos personas a la vez, una con el QR y otra con las cifras:
    entra una y la otra ve que ya no vale."""
    autor = await _marisol(mesa_real)
    dada = await _dar(mesa_real, autor, cupo=1)
    resultados = await asyncio.wait_for(
        asyncio.gather(
            _unirse(mesa_real, llave=dada.token),
            _unirse(mesa_real, cifras=dada.cifras),
            return_exceptions=True,
        ),
        20,
    )
    exitos = [r for r in resultados if not isinstance(r, BaseException)]
    errores = [_codigo(r) for r in resultados if isinstance(r, BaseException)]
    assert len(exitos) == 1, resultados
    assert errores in (["LLAVE_VENCIDA"], ["CODIGO_INCORRECTO"]), resultados
    fila = await _llave(mesa_real, dada.id)
    assert fila.entradas_qr + fila.entradas_cifras == 1
    assert await _contar(mesa_real) == (1, 1, 1)


@pytest.mark.ac("AC-42.4", "AC-42.10")
async def test_dos_dar_entrada_a_la_vez_dejan_una_sola_vigente(mesa_real: MesaReal) -> None:
    """I7: dos «Dar entrada» a la vez en la misma mesa: una vigente y ningún error de la base."""
    autor = await _marisol(mesa_real)
    await mesa_real.comensal()  # con sesión viva: las dos toman la sesión primero (I6)
    resultados = await asyncio.wait_for(
        asyncio.gather(_dar(mesa_real, autor), _dar(mesa_real, autor), return_exceptions=True),
        20,
    )
    assert not any(isinstance(r, BaseException) for r in resultados), resultados
    async with mesa_real.fabrica() as s:
        vigentes = await s.scalar(
            select(func.count())
            .select_from(LlaveMesa)
            .where(
                LlaveMesa.mesa_id == mesa_real.mesa.id,
                LlaveMesa.sustituida_en.is_(None),
                LlaveMesa.dada_por != "comensal",
                LlaveMesa.usuario_id.is_(None),  # sin la del dueño de pruebas
            )
        )
    assert vigentes == 1


@pytest.mark.ac("AC-42.5")
async def test_dos_agregar_a_alguien_del_mismo_comensal_dejan_una(mesa_real: MesaReal) -> None:
    """I7: el mismo comensal toca «Agregar a alguien» dos veces a la vez: una vigente."""
    ana = await mesa_real.comensal()

    async def agregar() -> Any:
        async with mesa_real.fabrica() as s:
            return await llaves.dar_del_comensal(s, ana)

    resultados = await asyncio.wait_for(
        asyncio.gather(agregar(), agregar(), return_exceptions=True), 20
    )
    assert not any(isinstance(r, BaseException) for r in resultados), resultados
    async with mesa_real.fabrica() as s:
        vigentes = await s.scalar(
            select(func.count())
            .select_from(LlaveMesa)
            .where(LlaveMesa.miembro_id == ana.miembro_id, LlaveMesa.sustituida_en.is_(None))
        )
    assert vigentes == 1


# ---------------------------------------------------------------------------
# I6: «Dar entrada» y unirse a la vez, sin interbloqueo
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.4", "AC-42.6")
async def test_unirse_con_la_llave_que_se_sustituye_no_se_interbloquea(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """I6: Beto se une con un pase caducado de la mesa (la sesión `FOR UPDATE`) con la llave
    que Marisol sustituye en ese momento. Antes, «Dar entrada» bloqueaba la mesa y la llave y
    después pedía la sesión: interbloqueo. Ahora toma la sesión primero y espera."""
    autor = await _marisol(mesa_real)
    beto = await mesa_real.comensal()
    dada = await _dar(mesa_real, autor)
    original = llaves.bloquear_vigente
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(llaves, "bloquear_vigente", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        unirse = asyncio.create_task(
            entrada.entrar(a, mesa_real.mesa.codigo_publico, llave=dada.token, caducado=beto)
        )
        await asyncio.wait_for(dentro.wait(), 5)
        dar = asyncio.create_task(
            llaves.dar_del_personal(b, mesa_real.restaurante_id, mesa_real.mesa.id, autor)
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(asyncio.gather(unirse, dar, return_exceptions=True), 20)
    assert not any(isinstance(r, BaseException) for r in resultados), resultados


@pytest.mark.ac("AC-42.4", "AC-42.9")
async def test_dar_entrada_primero_y_unirse_despues_da_llave_vencida(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """I6, el otro orden: «Dar entrada» ya tiene la sesión cuando llega quien se une con la
    llave vieja: espera, la nueva sustituye a la vieja y quien se une ve «ya no vale»."""
    autor = await _marisol(mesa_real)
    beto = await mesa_real.comensal()
    dada = await _dar(mesa_real, autor)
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
            llaves.dar_del_personal(a, mesa_real.restaurante_id, mesa_real.mesa.id, autor)
        )
        await asyncio.wait_for(dentro.wait(), 5)
        unirse = asyncio.create_task(
            entrada.entrar(b, mesa_real.mesa.codigo_publico, llave=dada.token, caducado=beto)
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(asyncio.gather(dar, unirse, return_exceptions=True), 20)
    assert not isinstance(resultados[0], BaseException), resultados
    assert _codigo(resultados[1]) == "LLAVE_VENCIDA", resultados


# ---------------------------------------------------------------------------
# I8: «Mesa limpia» contra unirse
# ---------------------------------------------------------------------------


async def _pagada(mesa: MesaReal, sesion_id: UUID) -> None:
    async with mesa.fabrica() as s:
        await s.execute(
            text(
                "UPDATE miembro_sesion SET estado = 'pagada', cuenta_cerrada_en = now(), "
                "pago_validado_en = now() WHERE sesion_id = :s"
            ),
            {"s": sesion_id},
        )
        await s.execute(
            text(
                "UPDATE sesion_grupal SET estado = 'pagada', cuenta_cerrada_en = now(), "
                "pagada_en = now() WHERE id = :s"
            ),
            {"s": sesion_id},
        )
        await s.commit()


async def _con_llave_sin_sesion(mesa: MesaReal, autor: AutorPersonal) -> tuple[Any, UUID]:
    """Una llave del personal dada con la mesa libre que nadie usó, y la mesa abierta después
    por la ventana de la variante cómoda y ya pagada: la llave no está atada a esa sesión."""
    async with mesa.fabrica() as s:
        await s.execute(
            text("UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r"),
            {"r": mesa.restaurante_id},
        )
        await s.commit()
    dada = await _dar(mesa, autor)
    ana = await _unirse(mesa)
    sesion_id = ana.sesion.id
    await _pagada(mesa, sesion_id)
    return dada, sesion_id


@pytest.mark.ac("AC-29.1", "AC-42.7")
async def test_mesa_limpia_primero_y_unirse_despues_abre_una_sesion_nueva(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """I8: «Mesa limpia» tiene la sesión pagada cuando llega quien se une con una llave sin
    sesión: espera y abre una sesión nueva; nunca dos vivas (INV-1)."""
    autor = await _marisol(mesa_real)
    dada, sesion_id = await _con_llave_sin_sesion(mesa_real, autor)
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
        limpia = asyncio.create_task(
            ciclo.mesa_limpia(a, mesa_real.restaurante_id, sesion_id, autor)
        )
        await asyncio.wait_for(dentro.wait(), 5)
        unirse = asyncio.create_task(
            entrada.entrar(b, mesa_real.mesa.codigo_publico, llave=dada.token)
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(limpia, unirse, return_exceptions=True), 20
        )
    assert not any(isinstance(r, BaseException) for r in resultados), resultados
    assert resultados[1].sesion.id != sesion_id
    sesiones, vivas, _ = await _contar(mesa_real)
    assert (sesiones, vivas) == (2, 1)


@pytest.mark.ac("AC-29.5", "AC-42.7")
async def test_unirse_primero_y_mesa_limpia_despues_da_candado(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """I8, el otro orden: quien se une ya tiene la sesión pagada cuando llega «Mesa limpia»:
    `MESA_CERRANDO_CUENTA`, y «Mesa limpia» termina después; una sola sesión."""
    autor = await _marisol(mesa_real)
    dada, sesion_id = await _con_llave_sin_sesion(mesa_real, autor)
    original = llaves.bloquear_vigente
    dentro, seguir = asyncio.Event(), asyncio.Event()

    async def lento(*a: Any, **k: Any) -> Any:
        dentro.set()
        await seguir.wait()
        return await original(*a, **k)

    monkeypatch.setattr(llaves, "bloquear_vigente", lento)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        pid_b = await _pid(b)
        unirse = asyncio.create_task(
            entrada.entrar(a, mesa_real.mesa.codigo_publico, llave=dada.token)
        )
        await asyncio.wait_for(dentro.wait(), 5)
        limpia = asyncio.create_task(
            ciclo.mesa_limpia(b, mesa_real.restaurante_id, sesion_id, autor)
        )
        await _esperar_bloqueo(mesa_real.fabrica, pid_b)
        seguir.set()
        resultados = await asyncio.wait_for(
            asyncio.gather(unirse, limpia, return_exceptions=True), 20
        )
    assert _codigo(resultados[0]) == "MESA_CERRANDO_CUENTA", resultados
    assert not isinstance(resultados[1], BaseException), resultados
    assert await _contar(mesa_real) == (1, 0, 1)


@pytest.mark.ac("AC-42.9")
async def test_la_llave_de_una_sesion_cerrada_no_entra_a_la_sesion_nueva(
    mesa_real: MesaReal,
) -> None:
    """I8: la llave que se dio para la sesión de Ana no mete a nadie a la sesión que se abre
    después de «Mesa limpia»: «ya no vale», y no deja una sesión nueva."""
    autor = await _marisol(mesa_real)
    ana = await mesa_real.comensal()
    dada = await _dar(mesa_real, autor)
    await _pagada(mesa_real, ana.sesion_id)
    async with mesa_real.fabrica() as s:
        await ciclo.mesa_limpia(s, mesa_real.restaurante_id, ana.sesion_id, autor)
    with pytest.raises(ErrorCarta) as error:
        await _unirse(mesa_real, llave=dada.token)
    assert error.value.codigo == "LLAVE_VENCIDA"
    _, vivas, _ = await _contar(mesa_real)
    assert vivas == 0


@pytest.mark.ac("AC-29.5", "AC-42.7")
async def test_unirse_con_llave_a_una_mesa_pagada_da_candado(mesa_real: MesaReal) -> None:
    """I8: la mesa pagada sin limpiar: la llave de su sesión da `MESA_CERRANDO_CUENTA` y no
    gasta su lugar."""
    autor = await _marisol(mesa_real)
    ana = await mesa_real.comensal()
    dada = await _dar(mesa_real, autor)
    await _pagada(mesa_real, ana.sesion_id)
    with pytest.raises(ErrorCarta) as error:
        await _unirse(mesa_real, llave=dada.token)
    assert error.value.codigo == "MESA_CERRANDO_CUENTA"
    fila = await _llave(mesa_real, dada.id)
    assert fila.entradas_qr + fila.entradas_cifras == 0


# ---------------------------------------------------------------------------
# AC-42.8: los intentos sobreviven al 409
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.8")
async def test_los_intentos_se_confirman_aunque_la_respuesta_sea_409(mesa_real: MesaReal) -> None:
    """I11 (AC-42.8): cada código equivocado se confirma en su propia conexión antes del 409;
    al quinto, las cifras quedan apagadas en la base y el QR sigue valiendo."""
    autor = await _marisol(mesa_real)
    dada = await _dar(mesa_real, autor)
    malas = [c for c in (f"{n:06d}" for n in range(10)) if c != dada.cifras]
    for n, mala in enumerate(malas[: llaves.INTENTOS_CIFRAS], start=1):
        with pytest.raises(ErrorCarta) as error:
            await _unirse(mesa_real, cifras=mala)
        assert error.value.codigo == "CODIGO_INCORRECTO"
        assert (await _llave(mesa_real, dada.id)).intentos == n
    assert (await _llave(mesa_real, dada.id)).cifras_apagadas_en is not None
    with pytest.raises(ErrorCarta):
        await _unirse(mesa_real, cifras=dada.cifras)
    assert not (await _unirse(mesa_real, llave=dada.token)).reanudada


# ---------------------------------------------------------------------------
# I5: lo armado no multiplica los avisos
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.6")
async def test_lo_armado_no_multiplica_los_avisos_de_la_entrada(
    mesa_real: MesaReal, motor_pruebas: AsyncEngine
) -> None:
    """I5: unirse con diez platillos armados manda como mucho un aviso más a `carta_mesa` que
    unirse sin nada (antes, una transacción y una ráfaga de avisos por platillo)."""
    autor = await _marisol(mesa_real)
    async with mesa_real.fabrica() as s:
        categoria = await s.scalar(
            select(CategoriaMenu).where(CategoriaMenu.restaurante_id == mesa_real.restaurante_id)
        )
        assert categoria is not None
        platillos = [
            Platillo(
                restaurante_id=mesa_real.restaurante_id,
                categoria_id=categoria.id,
                nombre=f"Platillo {n}",
                precio=10,
            )
            for n in range(10)
        ]
        s.add_all(platillos)
        await s.commit()
        armados = [orden.Armado(p.id) for p in platillos]
    url = motor_pruebas.url.set(drivername="postgresql").render_as_string(hide_password=False)
    escucha = await asyncpg.connect(url)
    avisos: list[str] = []
    try:
        await escucha.add_listener("carta_mesa", lambda *a: avisos.append(a[3]))
        dada = await _dar(mesa_real, autor)
        await asyncio.sleep(0.3)
        avisos.clear()
        await _unirse(mesa_real, llave=dada.token)
        await asyncio.sleep(0.5)
        sin_nada = len(avisos)
        avisos.clear()
        await _unirse(mesa_real, llave=dada.token, armados=armados)
        await asyncio.sleep(0.5)
        con_diez = len(avisos)
    finally:
        await escucha.close()
    assert sin_nada >= 1
    assert con_diez <= sin_nada + 1, (sin_nada, con_diez)
