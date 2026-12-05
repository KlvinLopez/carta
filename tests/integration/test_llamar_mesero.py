"""T-3.3: llamar al mesero (`POST /p/llamar-mesero`; US-12, AC-12.3).

AC-12.3: cualquier miembro llama en cualquier momento, como mucho una vez por minuto por
**sesión**. El enfriamiento se cuenta en `llamada_mesero` y su 429 lleva su propio código
(`LLAMADA_RECIENTE`), distinto del límite general (`DEMASIADAS_PETICIONES`). El aviso al
restaurante sale del disparador de T-3.0 (prueba con `LISTEN`, con datos confirmados).
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import AsyncIterator
from uuid import UUID

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ClaveIdempotencia, LlamadaMesero, Mesa
from tests.avisos_pruebas import MesaConfirmada, cliente_confirmado, con_cookie, entrar
from tests.comanda_pruebas import codigo, comensales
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
async def test_la_segunda_llamada_en_menos_de_un_minuto_es_429_con_su_propio_codigo(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    ana, beto = await comensales(cliente, mesa.codigo_publico, 2)
    assert (await llamar(cliente, ana)).status_code == 201
    for token in (ana, beto):  # el límite es de la sesión, no del miembro
        respuesta = await llamar(cliente, token)
        assert codigo(respuesta) == (429, "LLAMADA_RECIENTE")
        assert 1 <= int(respuesta.headers["retry-after"]) <= 60
        assert respuesta.json()["error"]["detalles"]["espera_s"] == int(
            respuesta.headers["retry-after"]
        )
    assert len(await _llamadas(sesion)) == 1


@pytest.mark.ac("AC-12.3")
async def test_pasado_el_minuto_se_puede_volver_a_llamar(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    (ana,) = await comensales(cliente, mesa.codigo_publico, 1)
    assert (await llamar(cliente, ana)).status_code == 201
    await sesion.execute(
        text("UPDATE llamada_mesero SET creada_en = now() - interval '61 seconds'")
    )
    await sesion.commit()
    assert (await llamar(cliente, ana)).status_code == 201
    assert len(await _llamadas(sesion)) == 2


@pytest.mark.ac("AC-12.3")
async def test_una_llamada_atendida_sigue_contando_para_el_minuto(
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
    await sesion.execute(text("UPDATE llamada_mesero SET creada_en = now() - interval '2 minutes'"))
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
    primera = await llamar(cliente, ana, "clave-1")
    assert primera.status_code == 201
    assert "idempotent-replay" not in primera.headers
    # Dentro del minuto: la repetición no choca con el enfriamiento (no es un 429 contra uno mismo).
    otra = await llamar(cliente, ana, "clave-1")
    assert otra.status_code == 201
    assert otra.headers["idempotent-replay"] == "true"
    assert otra.json() == primera.json()
    assert len(await _llamadas(sesion)) == 1
    # Una clave nueva dentro del minuto sí es una llamada nueva: 429.
    assert codigo(await llamar(cliente, ana, "clave-2")) == (429, "LLAMADA_RECIENTE")
    # Un 429 no deja clave guardada.
    guardadas = await sesion.scalar(select(func.count()).select_from(ClaveIdempotencia))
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


@pytest.mark.ac("AC-12.3")
async def test_la_llamada_avisa_al_restaurante(
    esquema_migrado: str, confirmada: MesaConfirmada
) -> None:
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
        # Un aviso por canal (03 §2.4: `llamada_mesero` avisa a la mesa y al restaurante).
        assert sorted(c for c, _ in recibidos) == ["carta_mesa", "carta_restaurante"]
        assert ("carta_restaurante", str(confirmada.restaurante)) in recibidos
    finally:
        await conexion.close()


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
