"""T-3.3: llamar al mesero (`POST /p/llamar-mesero`; US-12, AC-12.3).

AC-12.3: cualquier miembro llama en cualquier momento, como mucho una vez cada 3 minutos por
**sesión** (enmienda A7, T-4.33). El enfriamiento se cuenta en `llamada_mesero` y su 429 lleva su propio código
(`LLAMADA_RECIENTE`), distinto del límite general (`DEMASIADAS_PETICIONES`). El aviso al
restaurante sale del disparador de T-3.0 (prueba con `LISTEN`, con datos confirmados).
"""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db import async_session
from app.db.models import ClaveIdempotencia, LlamadaMesero, Mesa, Restaurante, SesionGrupal
from app.main import app
from app.services import llamadas as servicio
from app.services.sesion import cache_estados
from tests.avisos_pruebas import MesaConfirmada, cliente_confirmado, con_cookie, entrar
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import codigo, comensales
from tests.conftest import Fabrica
from tests.fabricas import crear_llamada
from tests.invitado_pruebas import P, con_token

RUTA = f"{P}/llamar-mesero"


async def llamar(cliente: AsyncClient, token: str, clave: str | None = None):  # type: ignore[no-untyped-def]
    cabeceras = con_token(token)
    if clave is not None:
        cabeceras["Idempotency-Key"] = clave
    return await cliente.post(RUTA, headers=cabeceras)


async def _llamadas(sesion: AsyncSession) -> list[LlamadaMesero]:
    return list(
        (
            await sesion.scalars(
                select(LlamadaMesero)
                .order_by(LlamadaMesero.creada_en)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


@pytest.mark.ac("AC-12.3")
async def test_llamar_crea_la_llamada_de_la_mesa(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    yo = UUID((await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["yo"])
    respuesta = await llamar(cliente, ana)
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    cuerpo = respuesta.json()
    (fila,) = await _llamadas(sesion)
    assert cuerpo["id"] == str(fila.id)
    assert (fila.mesa_id, fila.miembro_id, fila.motivo) == (mesa.id, yo, "atencion")
    assert fila.restaurante_id == mesa.restaurante_id
    assert fila.atendida_en is None


@pytest.mark.ac("AC-12.3")
async def test_la_segunda_llamada_en_menos_de_3_minutos_es_429_con_su_propio_codigo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await llamar(cliente, ana)).status_code == 201
    for token in (ana, beto):  # el límite es de la sesión, no del miembro
        respuesta = await llamar(cliente, token)
        assert codigo(respuesta) == (429, "LLAMADA_RECIENTE")
        # Recién creada: falta casi todo (los 3 minutos, no uno).
        assert 170 <= int(respuesta.headers["retry-after"]) <= 180
        assert respuesta.json()["error"]["detalles"]["espera_s"] == int(
            respuesta.headers["retry-after"]
        )
    assert len(await _llamadas(sesion)) == 1


@pytest.mark.ac("AC-12.3")
async def test_pasados_los_3_minutos_se_puede_volver_a_llamar(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await llamar(cliente, ana)).status_code == 201
    await sesion.execute(
        text("UPDATE llamada_mesero SET creada_en = now() - interval '181 seconds'")
    )
    await sesion.commit()
    assert (await llamar(cliente, ana)).status_code == 201
    assert len(await _llamadas(sesion)) == 2


@pytest.mark.ac("AC-12.3")
async def test_una_llamada_atendida_sigue_contando_para_los_3_minutos(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await llamar(cliente, ana)).status_code == 201
    await sesion.execute(text("UPDATE llamada_mesero SET atendida_en = now()"))
    await sesion.commit()
    assert codigo(await llamar(cliente, ana)) == (429, "LLAMADA_RECIENTE")


@pytest.mark.ac("AC-12.3")
async def test_se_llama_en_cualquier_momento_tambien_con_la_cuenta_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    yo_ana = UUID((await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()["yo"])
    await sesion.execute(
        text(
            "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
            "WHERE id = :m"
        ),
        {"m": yo_ana},
    )
    await sesion.commit()
    assert (await llamar(cliente, ana)).status_code == 201
    await sesion.execute(text("UPDATE llamada_mesero SET creada_en = now() - interval '4 minutes'"))
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now()")
    )
    await sesion.commit()
    assert (await llamar(cliente, beto)).status_code == 201


@pytest.mark.ac("AC-12.3")
async def test_quien_ya_no_esta_en_la_mesa_recibe_403_y_no_crea_llamada(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    for token, estado in ((ana, "retirado"), (beto, "flotante")):
        yo = UUID((await cliente.get(f"{P}/sesion", headers=con_token(token))).json()["yo"])
        extra = ", retirado_en = now()" if estado == "retirado" else ""
        await sesion.execute(
            text(f"UPDATE miembro_sesion SET estado = '{estado}'{extra} WHERE id = :m"), {"m": yo}
        )
    await sesion.commit()
    assert codigo(await llamar(cliente, ana)) == (403, "FUERA_DE_LA_MESA")
    assert codigo(await llamar(cliente, beto)) == (403, "FUERA_DE_LA_MESA")
    assert await _llamadas(sesion) == []


@pytest.mark.ac("AC-12.3")
async def test_sin_cookie_401_y_con_la_sesion_cerrada_410(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    assert (await cliente.post(RUTA)).status_code == 401
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await sesion.execute(text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now()"))
    await sesion.commit()
    assert codigo(await llamar(cliente, ana)) == (410, "SESION_CERRADA")
    assert await _llamadas(sesion) == []


@pytest.mark.ac("AC-12.3")
async def test_el_limite_general_no_se_confunde_con_el_enfriamiento() -> None:
    from app.core.errores import codigo_por_http
    from app.services import llamadas

    assert codigo_por_http(429) == "DEMASIADAS_PETICIONES"
    assert llamadas.CODIGO_ENFRIAMIENTO != codigo_por_http(429)


@pytest.mark.ac("AC-12.3")
async def test_la_misma_clave_devuelve_la_llamada_original_sin_crear_otra(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    inv = await _invitado(cliente, sesion, ana, mesa)
    primera = await llamar(cliente, ana, "clave-1")
    assert primera.status_code == 201
    assert "idempotent-replay" not in primera.headers
    # Dentro de los 3 minutos: la repetición no choca con el enfriamiento (no es un 429 contra uno mismo).
    otra = await llamar(cliente, ana, "clave-1")
    assert otra.status_code == 201
    assert otra.headers["idempotent-replay"] == "true"
    assert otra.json() == primera.json()
    assert len(await _llamadas(sesion)) == 1
    # Una clave nueva dentro de la espera sí es una llamada nueva: 429.
    assert codigo(await llamar(cliente, ana, "clave-2")) == (429, "LLAMADA_RECIENTE")
    # Un 429 no deja clave guardada.
    guardadas = await sesion.scalar(
        select(func.count())
        .select_from(ClaveIdempotencia)
        .where(ClaveIdempotencia.ambito == f"llamar_mesero:{inv.miembro_id}")
    )
    assert guardadas == 1


@pytest.mark.ac("AC-12.3")
async def test_la_clave_larga_es_422_y_las_claves_de_otro_miembro_no_se_ven(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await llamar(cliente, ana, "x" * 201)).status_code == 422
    assert (await llamar(cliente, ana, "misma")).status_code == 201
    # La clave de Ana no es de Beto: a él le toca el enfriamiento de la sesión, no su respuesta.
    assert codigo(await llamar(cliente, beto, "misma")) == (429, "LLAMADA_RECIENTE")


# --- Con datos confirmados: el aviso y la carrera -----------------------------------------


@pytest.fixture
async def confirmada(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
    datos = await MesaConfirmada.crear(cuantas=1)
    try:
        yield datos
    finally:
        await datos.borrar()
        # Las claves de idempotencia no cuelgan del restaurante: sin esto se acumulan en la base.
        async with async_session() as limpia:
            await limpia.execute(
                text("DELETE FROM clave_idempotencia WHERE ambito LIKE 'llamar_mesero:%'")
            )
            await limpia.commit()


@pytest.mark.ac("AC-12.3")
async def test_la_llamada_avisa_a_su_restaurante_y_a_su_mesa_y_a_nadie_mas(
    esquema_migrado: str, confirmada: MesaConfirmada
) -> None:
    otro = await MesaConfirmada.crear(cuantas=1)
    conexion = await asyncpg.connect(
        esquema_migrado.replace("postgresql+asyncpg://", "postgresql://", 1)
    )
    recibidos: list[tuple[str, str]] = []
    marcas: set[str] = set()

    def al_recibir(_c: object, _pid: int, canal: str, carga: str) -> None:
        if canal == "carta_prueba_centinela":
            marcas.add(carga)
        else:
            recibidos.append((canal, carga))

    try:
        for canal in ("carta_mesa", "carta_restaurante", "carta_prueba_centinela"):
            await conexion.add_listener(canal, al_recibir)
        async with await cliente_confirmado() as http:
            token = await entrar(http, confirmada.codigo)
            await entrar(http, otro.codigo)  # la otra mesa también tiene su sesión viva
            await asyncio.sleep(0.2)
            recibidos.clear()
            respuesta = await http.post(RUTA, headers=con_cookie(token))
            assert respuesta.status_code == 201, respuesta.text
            marca = uuid.uuid4().hex
            await conexion.execute(f"NOTIFY carta_prueba_centinela, '{marca}'")
            limite = time.monotonic() + 5
            while marca not in marcas:
                assert time.monotonic() < limite, "no llegó el centinela"
                await conexion.execute("SELECT 1")
                await asyncio.sleep(0.01)
        sesion_id = await conexion.fetchval(
            "SELECT id FROM sesion_grupal WHERE restaurante_id = $1", confirmada.restaurante
        )
        # Un aviso por canal (03 §2.4): la mesa por su sesión y el restaurante por su id; el otro
        # restaurante y su sesión no reciben nada.
        assert sorted(recibidos) == sorted(
            [("carta_mesa", str(sesion_id)), ("carta_restaurante", str(confirmada.restaurante))]
        )
        assert str(otro.restaurante) not in {carga for _, carga in recibidos}
    finally:
        await conexion.close()
        await otro.borrar()


@pytest.mark.ac("AC-12.3")
async def test_dos_miembros_que_llaman_a_la_vez_crean_una_sola_llamada(
    esquema_migrado: str, confirmada: MesaConfirmada
) -> None:
    async with await cliente_confirmado() as http:
        tokens = []
        for _ in range(2):
            tokens.append(await entrar(http, confirmada.codigo))
        respuestas = await asyncio.gather(
            *(http.post(RUTA, headers=con_cookie(t)) for t in tokens * 3)
        )
    estados = sorted(r.status_code for r in respuestas)
    assert estados == [201, 429, 429, 429, 429, 429]


# --- Revisión de la maestra (A1–A3, B1–B3) -----------------------------------------------


async def _invitado(cliente: AsyncClient, sesion: AsyncSession, token: str, mesa: Mesa) -> Invitado:
    yo = UUID((await cliente.get(f"{P}/sesion", headers=con_token(token))).json()["yo"])
    sid = await sesion.scalar(select(SesionGrupal.id).where(SesionGrupal.mesa_id == mesa.id))
    assert sid is not None
    return Invitado(miembro_id=yo, sesion_id=sid, restaurante_id=mesa.restaurante_id)


@pytest.mark.ac("AC-12.3")
async def test_una_llamada_fechada_en_el_futuro_no_bloquea_la_mesa(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """A1: un worker con el reloj adelantado dejaba a la mesa sin poder llamar horas o años."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    inv = await _invitado(cliente, sesion, ana, mesa)
    for adelanto in ("1 hour", "1 day", "10 years"):
        async with borrado_fisico(sesion):
            await sesion.execute(text("DELETE FROM llamada_mesero"))
        await sesion.execute(
            text(
                "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, creada_en) "
                f"VALUES (:r, :m, :s, now() + interval '{adelanto}')"
            ),
            {"r": inv.restaurante_id, "m": mesa.id, "s": inv.sesion_id},
        )
        await sesion.commit()
        assert (await llamar(cliente, ana)).status_code == 201, adelanto
        segunda = await llamar(cliente, ana)
        assert codigo(segunda) == (429, "LLAMADA_RECIENTE"), adelanto
        assert 1 <= segunda.json()["error"]["detalles"]["espera_s"] <= 180, adelanto
        assert int(segunda.headers["retry-after"]) <= 180, adelanto


@pytest.mark.ac("AC-12.3")
async def test_con_un_reloj_atrasado_la_espera_nunca_pasa_de_180_segundos(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """A1, en el servicio: primero `t0` y después `t0 - 1 h` (reloj que retrocede)."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    inv = await _invitado(cliente, sesion, ana, mesa)
    t0 = datetime.now(UTC)
    await servicio.llamar(sesion, inv, ahora=t0)
    atras = t0 - timedelta(hours=1)
    # La llamada de `t0` está en el futuro de `atras`: no cuenta, se crea otra.
    assert (await servicio.llamar(sesion, inv, ahora=atras)).repetida is False
    with pytest.raises(ErrorCarta) as e:
        await servicio.llamar(sesion, inv, ahora=atras + timedelta(seconds=1))
    assert (e.value.http, e.value.codigo) == (429, "LLAMADA_RECIENTE")
    assert e.value.detalles["espera_s"] <= 180


@pytest.mark.ac("AC-12.3")
async def test_el_limite_es_exactamente_180_segundos(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    inv = await _invitado(cliente, sesion, ana, mesa)
    t0 = datetime.now(UTC)
    await servicio.llamar(sesion, inv, ahora=t0)
    with pytest.raises(ErrorCarta) as pronto:  # los segundos que faltan, hacia arriba: 179.5 → 180
        await servicio.llamar(sesion, inv, ahora=t0 + timedelta(milliseconds=500))
    assert pronto.value.cabeceras == {"Retry-After": "180"}
    for pasado in (timedelta(seconds=179), timedelta(seconds=179, milliseconds=999)):
        with pytest.raises(ErrorCarta) as e:
            await servicio.llamar(sesion, inv, ahora=t0 + pasado)
        assert (e.value.http, e.value.codigo) == (429, "LLAMADA_RECIENTE"), pasado
        assert e.value.cabeceras == {"Retry-After": "1"}, pasado
    assert (await servicio.llamar(sesion, inv, ahora=t0 + timedelta(seconds=180))).repetida is False


def _la_base_dice(monkeypatch: pytest.MonkeyPatch, momento: datetime) -> None:
    async def hora(_sesion: AsyncSession) -> datetime:
        return momento

    monkeypatch.setattr(servicio, "_hora_de_la_base", hora)


@pytest.mark.ac("AC-12.3")
async def test_por_la_ruta_con_la_hora_de_la_base_el_borde_es_2_59_y_3_00_aunque_ya_este_atendida(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """La primera llamada toma la hora real de la base; luego la «hora de la base» es la de la
    fila más lo que se quiera probar. Atenderla a los 100 s no reinicia la espera (a los 180 s
    ya se puede) ni la acorta (a los 179 s todavía no)."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await llamar(cliente, ana)).status_code == 201
    (fila,) = await _llamadas(sesion)
    creada = fila.creada_en
    await sesion.execute(
        text("UPDATE llamada_mesero SET atendida_en = :t"),
        {"t": creada + timedelta(seconds=100)},
    )
    await sesion.commit()

    _la_base_dice(monkeypatch, creada + timedelta(seconds=179))
    antes = await llamar(cliente, ana)
    assert codigo(antes) == (429, "LLAMADA_RECIENTE")
    assert antes.headers["retry-after"] == "1"
    assert antes.json()["error"]["detalles"]["espera_s"] == 1

    _la_base_dice(monkeypatch, creada + timedelta(seconds=180))
    assert (await llamar(cliente, ana)).status_code == 201
    assert len(await _llamadas(sesion)) == 2


@pytest.mark.ac("AC-12.3")
async def test_la_pestana_de_antes_a_los_60_s_recibe_429_con_lo_que_falta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Una pestaña con el JS de antes vuelve a ofrecer el botón a los 60 s: el servidor le da lo
    que ella sabe leer (429, `LLAMADA_RECIENTE` y `Retry-After`) con los 120 s que faltan."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await llamar(cliente, ana, "vieja-1")).status_code == 201
    (fila,) = await _llamadas(sesion)
    _la_base_dice(monkeypatch, fila.creada_en + timedelta(seconds=60))
    respuesta = await llamar(cliente, ana, "vieja-2")
    assert codigo(respuesta) == (429, "LLAMADA_RECIENTE")
    assert respuesta.headers["retry-after"] == "120"
    assert respuesta.json()["error"]["detalles"] == {"espera_s": 120}
    assert len(await _llamadas(sesion)) == 1
    # Y repetir la clave de la llamada que sí se hizo sigue devolviéndola, dentro de la espera.
    repetida = await llamar(cliente, ana, "vieja-1")
    assert (repetida.status_code, repetida.headers.get("idempotent-replay")) == (201, "true")
    assert repetida.json()["id"] == str(fila.id)


@pytest.mark.ac("AC-12.3")
def test_el_contrato_publica_los_3_minutos() -> None:
    """De aquí lee el teléfono su cuenta atrás (`frontend/src/comensal/orden/espera.test.ts`)."""
    ruta = app.openapi()["paths"][RUTA]["post"]
    demasiado_pronto = ruta["responses"]["429"]
    assert demasiado_pronto["headers"]["Retry-After"]["schema"] == {
        "type": "integer",
        "minimum": 1,
        "maximum": 180,
    }
    assert "3 minutos" in demasiado_pronto["description"]
    assert "3 minutos" in ruta["summary"]
    assert "3 minutos" in ruta["description"]


@pytest.mark.ac("AC-12.3")
async def test_la_llamada_espera_el_candado_de_la_sesion(
    esquema_migrado: str, confirmada: MesaConfirmada
) -> None:
    dsn = esquema_migrado.replace("postgresql+asyncpg://", "postgresql://", 1)
    ajena = await asyncpg.connect(dsn)
    try:
        async with await cliente_confirmado() as http:
            token = await entrar(http, confirmada.codigo)
            tx = ajena.transaction()
            await tx.start()
            await ajena.execute(
                "SELECT 1 FROM sesion_grupal WHERE restaurante_id = $1 FOR NO KEY UPDATE",
                confirmada.restaurante,
            )
            tarea = asyncio.create_task(http.post(RUTA, headers=con_cookie(token)))
            await asyncio.sleep(0.5)
            assert not tarea.done(), "la llamada no esperó el candado de la sesión"
            await tx.rollback()
            assert (await asyncio.wait_for(tarea, 5)).status_code == 201
    finally:
        await ajena.close()


@pytest.mark.ac("AC-12.3")
async def test_dos_miembros_con_la_mesa_retenida(
    esquema_migrado: str, confirmada: MesaConfirmada
) -> None:
    """La del `gather` de arriba pasa sin candado si las dos no se cruzan; aquí se cruzan a la
    fuerza: con la sesión retenida por otra conexión ninguna avanza, y la hora de la llamada es la
    de después de conseguir el candado."""
    dsn = esquema_migrado.replace("postgresql+asyncpg://", "postgresql://", 1)
    ajena = await asyncpg.connect(dsn)
    try:
        async with await cliente_confirmado() as http:
            tokens = [await entrar(http, confirmada.codigo) for _ in range(2)]
            tx = ajena.transaction()
            await tx.start()
            await ajena.execute(
                "SELECT 1 FROM sesion_grupal WHERE restaurante_id = $1 FOR NO KEY UPDATE",
                confirmada.restaurante,
            )
            tareas = [asyncio.create_task(http.post(RUTA, headers=con_cookie(t))) for t in tokens]
            await asyncio.sleep(0.5)
            assert not any(t.done() for t in tareas), "una llamada no esperó el candado"
            al_soltar: datetime = await ajena.fetchval("SELECT clock_timestamp()")
            await tx.rollback()
            respuestas = await asyncio.wait_for(asyncio.gather(*tareas), 5)
    finally:
        await ajena.close()
    assert sorted(r.status_code for r in respuestas) == [201, 429]
    (creada,) = [r.json() for r in respuestas if r.status_code == 201]
    assert datetime.fromisoformat(creada["creada_en"]) > al_soltar


@pytest.mark.ac("AC-12.3")
async def test_dos_peticiones_simultaneas_con_la_misma_clave_son_una_llamada_y_repeticiones(
    esquema_migrado: str, confirmada: MesaConfirmada
) -> None:
    async with await cliente_confirmado() as http:
        token = await entrar(http, confirmada.codigo)
        cab = {**con_cookie(token), "Idempotency-Key": "carrera"}
        r = await asyncio.gather(*(http.post(RUTA, headers=cab) for _ in range(4)))
    assert [x.status_code for x in r] == [201] * 4
    assert sorted(x.headers.get("idempotent-replay", "no") for x in r) == [
        "no",
        "true",
        "true",
        "true",
    ]
    assert len({x.json()["id"] for x in r}) == 1


@pytest.mark.ac("AC-12.3")
@pytest.mark.parametrize("tabla", ["mesa", "restaurante"])
async def test_mesa_o_restaurante_dado_de_baja_es_410(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, tabla: str
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    if tabla == "mesa":
        await sesion.execute(text("UPDATE mesa SET activa = false WHERE id = :i"), {"i": mesa.id})
    else:
        await sesion.execute(
            text("UPDATE restaurante SET activo = false WHERE id = :i"),
            {"i": mesa.restaurante_id},
        )
    await sesion.commit()
    assert codigo(await llamar(cliente, ana)) == (410, "SESION_CERRADA")
    assert await _llamadas(sesion) == []


@pytest.mark.ac("AC-12.3")
async def test_credencial_de_otro_restaurante_o_miembro_inexistente_es_401(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, fabrica_restaurante: Fabrica
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    inv = await _invitado(cliente, sesion, ana, mesa)
    otro = await fabrica_restaurante()
    for falso in (
        Invitado(inv.miembro_id, inv.sesion_id, otro.id),
        Invitado(uuid4(), inv.sesion_id, inv.restaurante_id),
    ):
        with pytest.raises(ErrorCarta) as e:
            await servicio.llamar(sesion, falso)
        assert (e.value.http, e.value.codigo) == (401, "TOKEN_INVALIDO")
    assert await _llamadas(sesion) == []


@pytest.mark.ac("AC-12.3")
async def test_repetir_la_clave_tras_cerrarse_la_mesa_devuelve_lo_guardado(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    primera = await llamar(cliente, ana, "k")
    await sesion.execute(text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now()"))
    await sesion.commit()
    otra = await llamar(cliente, ana, "k")
    assert (otra.status_code, otra.headers.get("idempotent-replay")) == (201, "true")
    assert otra.json() == primera.json()


@pytest.mark.ac("AC-12.3")
async def test_la_hora_de_la_llamada_sale_de_la_base_no_del_reloj_del_worker(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A1: `creada_en` y el enfriamiento comparten una sola hora, la de `_hora_de_la_base`."""
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    fija = datetime(2031, 1, 2, 3, 4, 5, tzinfo=UTC)

    async def hora(_sesion: AsyncSession) -> datetime:
        return fija

    monkeypatch.setattr(servicio, "_hora_de_la_base", hora)
    assert (await llamar(cliente, ana)).status_code == 201
    (fila,) = await _llamadas(sesion)
    assert fila.creada_en == fija


@pytest.mark.ac("AC-12.3")
async def test_llamar_mueve_la_actividad_e_invalida_la_foto(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Micro-ronda A1 y B1: la última llamada mueve `ultima_actividad_en` y la foto se invalida."""
    from app.services import sesion as servicio_sesion

    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    await sesion.execute(
        text("UPDATE sesion_grupal SET ultima_actividad_en = now() - interval '2 hours'")
    )
    await sesion.commit()
    invalidadas: list[UUID] = []
    original = servicio_sesion.cache_estados.invalidar
    monkeypatch.setattr(
        servicio_sesion.cache_estados,
        "invalidar",
        lambda sid: (invalidadas.append(sid), original(sid))[1],
    )
    assert (await llamar(cliente, ana)).status_code == 201
    (sid,) = (await sesion.scalars(select(SesionGrupal.id))).all()
    assert invalidadas == [sid]
    reciente = await sesion.scalar(
        select(SesionGrupal.ultima_actividad_en).execution_options(populate_existing=True)
    )
    assert reciente is not None
    assert datetime.now(UTC) - reciente < timedelta(minutes=1)


# ---------------------------------------------------------------------------
# `llamada_en`: toda la mesa sabe cuándo se llamó (AC-50.15, T-4.151)
# ---------------------------------------------------------------------------


async def _vista(cliente: AsyncClient, token: str) -> tuple[str, dict[str, Any]]:
    respuesta = await cliente.get(f"{P}/sesion", headers=con_token(token))
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.headers["etag"], respuesta.json()


@pytest.mark.ac("AC-50.15")
async def test_toda_la_mesa_ve_cuando_se_llamo_y_no_quien(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    _, antes = await _vista(cliente, ana)
    assert antes["llamada_en"] is None
    assert (await llamar(cliente, beto)).status_code == 201
    # El ETag no se compara: llamar es actividad y ya lo cambia por `ultima_accion_en`.
    _, despues = await _vista(cliente, ana)
    (fila,) = await _llamadas(sesion)
    assert datetime.fromisoformat(despues["llamada_en"]) == fila.creada_en
    assert (await _vista(cliente, beto))[1]["llamada_en"] == despues["llamada_en"]
    # Sólo la hora: de la llamada no viaja nada más.
    assert str(fila.id) not in json.dumps(despues)


@pytest.mark.ac("AC-50.15")
async def test_llamada_en_es_la_mas_reciente_y_atenderla_no_la_cambia(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await llamar(cliente, ana)).status_code == 201
    await sesion.execute(
        text("UPDATE llamada_mesero SET creada_en = now() - interval '181 seconds'")
    )
    await sesion.commit()
    assert (await llamar(cliente, ana)).status_code == 201
    primera, segunda = await _llamadas(sesion)
    assert primera.creada_en < segunda.creada_en
    assert datetime.fromisoformat((await _vista(cliente, ana))[1]["llamada_en"]) == (
        segunda.creada_en
    )
    await sesion.execute(text("UPDATE llamada_mesero SET atendida_en = now()"))
    await sesion.commit()
    cache_estados.vaciar()
    assert datetime.fromisoformat((await _vista(cliente, ana))[1]["llamada_en"]) == (
        segunda.creada_en
    )


@pytest.mark.ac("AC-50.15")
async def test_llamada_en_no_cuenta_otros_avisos_ni_otra_mesa(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
) -> None:
    otra: Mesa = await fabrica_mesa(restaurante)
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    (carla,) = await comensales(cliente, otra.codigo_publico, 1)
    assert (await llamar(cliente, carla)).status_code == 201
    sesion_de_ana = UUID((await _vista(cliente, ana))[1]["id"])
    await crear_llamada(sesion, sesion_de_ana, motivo="mesa_por_limpiar")
    cache_estados.vaciar()
    assert (await _vista(cliente, ana))[1]["llamada_en"] is None
    assert (await _vista(cliente, carla))[1]["llamada_en"] is not None
