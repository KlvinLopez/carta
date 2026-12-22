"""La analítica del piloto (T-2.3, US-24) en dos tablas (T-4.28, ADR-022): `POST /p/eventos`.

- AC-24.1: cada lote suma a la visita de su miembro en el día del restaurante (menú, platillo,
  búsqueda, filtro y la familia del navegador) y a las vistas de cada platillo ese día; un lote
  repetido (mismo `lote_id` en 24 h) cuenta una vez.
- AC-24.2: ninguna tabla de la analítica guarda una IP ni una huella de IP (`hash_ip` ya no se
  llama), ni el *user agent* completo, y ninguna línea de log lleva la IP.
- Un fallo de analítica nunca tumba `eventos` ni `entrar` (04_API_Spec §2.6).
- La retención: la visita y el conteo a 24 meses en la zona del restaurante, los lotes a 24 h.

Las carreras con dos conexiones están en `test_analitica_concurrencia.py` y las preguntas que la
visita y el conteo responden, en `test_analitica_preguntas.py`.
"""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import event, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.publico import limites
from app.db.models import (
    ConteoPlatilloDia,
    LoteAnalitica,
    Mesa,
    Platillo,
    Restaurante,
    VisitaAnalitica,
)
from app.services import analitica
from app.services.analitica import EventoCliente
from app.services.sesion import TrabajoPeriodico
from tests.borde import SECRETO, activar, via_borde
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, entrar, token_de
from tests.llave_pruebas import entrar_con_llave

IP = "198.51.101.77"
IP_CF = "173.245.48.10"
UA_IPHONE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
)
UA_ANDROID = (
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/130.0.0.0 Mobile Safari/537.36"
)
# HMAC-SHA256 de IP con la sal de cada día y SECRET_KEY = "llave-de-prueba-" + "k" * 32,
# calculados aparte con hmac/hashlib (vector fijo). `hash_ip` la siguen usando `aparatos` y
# `entrada` (fuera del ADR-022): su resultado no cambia con T-4.28.
HASH_1_ENERO = "cc54c76815ed69030d5820903507aa6a354d6d40ef1c5572234b7069154cc0c6"
HASH_2_ENERO = "eb1265f43f3a5479c1c7560234baf3480816f524fe3ea14c524a9586f833feeb"
POR_CLOUDFLARE = {
    "X-Forwarded-For": f"10.9.9.9, {IP}, {IP_CF}",
    **via_borde(IP),
    "User-Agent": UA_IPHONE,
}
ZONA_CDMX = "America/Mexico_City"  # UTC-6 todo el año (sin horario de verano desde 2022)


@pytest.fixture(autouse=True)
def _con_secreto_del_borde(monkeypatch: pytest.MonkeyPatch) -> None:
    """Como en staging y producción: sólo lo que trae la cabecera del borde tiene IP (T-2.8)."""
    activar(monkeypatch)


Veces = tuple[int, int, int, int]  # menú, platillo, búsqueda, filtro


async def _veces(sesion: AsyncSession, miembro: UUID | str) -> Veces:
    """Lo que suma la visita del miembro en todos sus días."""
    fila = (
        await sesion.execute(
            select(
                func.coalesce(func.sum(VisitaAnalitica.veces_menu), 0),
                func.coalesce(func.sum(VisitaAnalitica.veces_platillo), 0),
                func.coalesce(func.sum(VisitaAnalitica.veces_busqueda), 0),
                func.coalesce(func.sum(VisitaAnalitica.veces_filtro), 0),
            ).where(VisitaAnalitica.miembro_id == UUID(str(miembro)))
        )
    ).one()
    return (int(fila[0]), int(fila[1]), int(fila[2]), int(fila[3]))


async def _visitas_por_dia(sesion: AsyncSession, miembro: UUID) -> dict[date, Veces]:
    filas = await sesion.execute(
        select(
            VisitaAnalitica.dia,
            VisitaAnalitica.veces_menu,
            VisitaAnalitica.veces_platillo,
            VisitaAnalitica.veces_busqueda,
            VisitaAnalitica.veces_filtro,
        ).where(VisitaAnalitica.miembro_id == miembro)
    )
    return {dia: (m, p, b, f) for dia, m, p, b, f in filas}


async def _familias(sesion: AsyncSession, miembro: UUID | str) -> set[str | None]:
    filas = await sesion.scalars(
        select(VisitaAnalitica.familia_navegador).where(
            VisitaAnalitica.miembro_id == UUID(str(miembro))
        )
    )
    return set(filas)


async def _vistas(sesion: AsyncSession, restaurante_id: UUID) -> dict[UUID, int]:
    """Las vistas de cada platillo del restaurante, sumadas en todos los días."""
    filas = await sesion.execute(
        select(ConteoPlatilloDia.platillo_id, func.sum(ConteoPlatilloDia.vistas))
        .where(ConteoPlatilloDia.restaurante_id == restaurante_id)
        .group_by(ConteoPlatilloDia.platillo_id)
    )
    return {platillo: int(n) for platillo, n in filas}


async def _conteos_por_dia(
    sesion: AsyncSession, restaurante_id: UUID
) -> dict[tuple[UUID, date], int]:
    filas = await sesion.execute(
        select(
            ConteoPlatilloDia.platillo_id, ConteoPlatilloDia.dia, ConteoPlatilloDia.vistas
        ).where(ConteoPlatilloDia.restaurante_id == restaurante_id)
    )
    return {(platillo, dia): vistas for platillo, dia, vistas in filas}


async def _eventos_viejos(sesion: AsyncSession, restaurante_id: UUID) -> int:
    """`evento_analitica` ya no se escribe (ADR-022)."""
    total = await sesion.scalar(
        text("SELECT count(*) FROM evento_analitica WHERE restaurante_id = :r"),
        {"r": restaurante_id},
    )
    return int(total or 0)


async def _entrar(cliente: AsyncClient, mesa: Mesa, **cabeceras: str) -> tuple[Any, str]:
    respuesta = await cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": mesa.codigo_publico}, headers=cabeceras
    )
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.json(), token_de(respuesta)


async def _lote(
    cliente: AsyncClient,
    token: str,
    eventos: list[dict[str, Any]],
    lote_id: UUID | None = None,
    **cab: str,
) -> int:
    cuerpo: dict[str, Any] = {"eventos": eventos}
    if lote_id is not None:
        cuerpo["lote_id"] = str(lote_id)
    respuesta = await cliente.post(f"{P}/eventos", json=cuerpo, headers={**con_token(token), **cab})
    assert respuesta.status_code == 202, respuesta.text
    assert respuesta.content == b""
    return respuesta.status_code


async def _sesion_y_miembro(sesion: AsyncSession, mesa: Mesa) -> tuple[UUID, UUID]:
    entrada = await entrar_con_llave(sesion, mesa.codigo_publico, None)
    return entrada.sesion.id, entrada.miembro.id


class Reloj:
    def __init__(self) -> None:
        self.ahora = 9000.0

    def __call__(self) -> float:
        return self.ahora


@pytest.fixture
def reloj(monkeypatch: pytest.MonkeyPatch) -> Reloj:
    r = Reloj()
    for limitador in (limites.eventos_por_token, limites.por_token):
        monkeypatch.setattr(limitador, "reloj", r)
    return r


# ---------------------------------------------------------------------------
# AC-24.1 · la visita y el conteo
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-24.1")
@pytest.mark.usefixtures("vistas_espaciadas")
async def test_un_lote_suma_a_la_visita_y_al_conteo_con_lo_que_dice_el_token(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_platillo: Fabrica,
) -> None:
    otro = await fabrica_platillo(restaurante)
    cuerpo, token = await _entrar(cliente, mesa)
    miembro = cuerpo["miembro"]["id"]
    await _lote(
        cliente,
        token,
        [
            {"tipo": "menu_view"},
            {"tipo": "dish_view", "platillo_id": str(platillo.id)},
            {"tipo": "menu_view"},
            {"tipo": "dish_view", "platillo_id": str(platillo.id)},
            {"tipo": "dish_view", "platillo_id": str(otro.id)},
            {"tipo": "search"},
            {"tipo": "filter"},
            {"tipo": "filter"},
            {"tipo": "filter"},
        ],
        **{"User-Agent": UA_ANDROID},
    )
    assert await _veces(sesion, miembro) == (2, 3, 1, 3)
    assert await _familias(sesion, miembro) == {"android-chrome"}
    assert await _vistas(sesion, restaurante.id) == {platillo.id: 2, otro.id: 1}
    # Un segundo lote suma a la misma fila del día.
    await _lote(cliente, token, [{"tipo": "menu_view"}, {"tipo": "search"}])
    assert await _veces(sesion, miembro) == (3, 3, 2, 3)
    assert await _eventos_viejos(sesion, restaurante.id) == 0


async def test_entrar_ya_no_escribe_scan(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante
) -> None:
    """ADR-022 punto 3: la entrada a la mesa ya está en `miembro_sesion`."""
    cuerpo, token = await _entrar(cliente, mesa, **POR_CLOUDFLARE)
    respuesta, _ = await entrar(cliente, mesa.codigo_publico, token)
    assert respuesta.status_code == 200
    assert await _eventos_viejos(sesion, restaurante.id) == 0
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (0, 0, 0, 0)


@pytest.mark.ac("AC-24.1")
async def test_dish_view_de_otro_restaurante_o_inexistente_se_descarta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
    fabrica_platillo: Fabrica,
) -> None:
    """Ninguna fila cruza de un restaurante a otro: el platillo ajeno no cuenta ni en la visita
    ni en el conteo de nadie."""
    ajeno = await fabrica_platillo(await fabrica_restaurante())
    cuerpo, token = await _entrar(cliente, mesa)
    await _lote(
        cliente,
        token,
        [
            {"tipo": "dish_view", "platillo_id": str(ajeno.id)},
            {"tipo": "dish_view", "platillo_id": str(uuid4())},
            {"tipo": "dish_view"},
            {"tipo": "menu_view", "platillo_id": str(ajeno.id)},  # cuenta, sin platillo
            {"tipo": "dish_view", "platillo_id": str(platillo.id)},
        ],
    )
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (1, 1, 0, 0)
    assert await _vistas(sesion, restaurante.id) == {platillo.id: 1}
    assert await _vistas(sesion, ajeno.restaurante_id) == {}


@pytest.mark.ac("AC-24.1")
@pytest.mark.usefixtures("vistas_espaciadas")
async def test_el_dia_es_el_del_restaurante_y_no_el_utc(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_platillo: Fabrica,
) -> None:
    """La medianoche de la Ciudad de México es a las 06:00 UTC: lo de las 05:59 UTC es del día
    anterior y lo de las 06:01, del siguiente. Los mismos instantes en Tokio (UTC+9) son todos
    del 12. En UTC los cuatro serían del 12."""
    tokio = await fabrica_restaurante(zona_horaria="Asia/Tokyo")
    mesa_tokio = await fabrica_mesa(tokio)
    platillo_tokio = await fabrica_platillo(tokio)
    ids = {
        "cdmx": (restaurante.id, platillo.id, *await _sesion_y_miembro(sesion, mesa)),
        "tokio": (tokio.id, platillo_tokio.id, *await _sesion_y_miembro(sesion, mesa_tokio)),
    }
    ahora = datetime(2026, 11, 12, 7, 0, tzinfo=UTC)
    antes, despues = (
        datetime(2026, 11, 12, 5, 59, tzinfo=UTC),
        datetime(2026, 11, 12, 6, 1, tzinfo=UTC),
    )
    for rid, pid, sid, mid in ids.values():
        contados = await analitica.registrar_lote(
            sesion,
            restaurante_id=rid,
            sesion_id=sid,
            miembro_id=mid,
            eventos=[
                EventoCliente("menu_view", ocurrido_en=antes),
                EventoCliente("dish_view", pid, antes),
                EventoCliente("dish_view", pid, despues),
                EventoCliente("search", ocurrido_en=despues),
            ],
            user_agent=UA_IPHONE,
            ahora=ahora,
        )
        assert contados == 4
    once, doce = date(2026, 11, 11), date(2026, 11, 12)
    rid, pid, _, mid = ids["cdmx"]
    assert await _visitas_por_dia(sesion, mid) == {once: (1, 1, 0, 0), doce: (0, 1, 1, 0)}
    assert await _conteos_por_dia(sesion, rid) == {(pid, once): 1, (pid, doce): 1}
    rid, pid, _, mid = ids["tokio"]
    assert await _visitas_por_dia(sesion, mid) == {doce: (1, 2, 1, 0)}
    assert await _conteos_por_dia(sesion, rid) == {(pid, doce): 2}


@pytest.mark.ac("AC-24.1")
async def test_la_hora_del_telefono_se_acota_a_la_del_servidor(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante
) -> None:
    """El futuro cuenta en el día de «ahora» y lo de hace más de 6 h, en el de hace 6 h: a las
    08:00 UTC del 12 (las 02:00 del 12 en la Ciudad de México), hace 6 h era el 11."""
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    ahora = datetime(2026, 11, 12, 8, 0, tzinfo=UTC)
    contados = await analitica.registrar_lote(
        sesion,
        restaurante_id=restaurante.id,
        sesion_id=sid,
        miembro_id=mid,
        eventos=[
            EventoCliente("menu_view", ocurrido_en=ahora + timedelta(days=3)),
            EventoCliente("search", ocurrido_en=datetime(2020, 1, 1, tzinfo=UTC)),
            EventoCliente("filter", ocurrido_en=datetime(2026, 1, 1)),  # sin zona: UTC
            EventoCliente("filter"),  # sin hora: la del servidor
        ],
        user_agent=None,
        ahora=ahora,
    )
    assert contados == 4
    assert await _visitas_por_dia(sesion, mid) == {
        date(2026, 11, 12): (1, 0, 0, 1),
        date(2026, 11, 11): (0, 0, 1, 1),
    }
    assert await _familias(sesion, mid) == {None}


@pytest.mark.ac("AC-24.1")
async def test_la_familia_del_navegador_es_la_primera_del_dia(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    cuerpo, token = await _entrar(cliente, mesa)
    await _lote(cliente, token, [{"tipo": "menu_view"}], **{"User-Agent": UA_IPHONE})
    await _lote(cliente, token, [{"tipo": "menu_view"}], **{"User-Agent": UA_ANDROID})
    assert await _familias(sesion, cuerpo["miembro"]["id"]) == {"ios-safari"}


@pytest.mark.ac("AC-24.1")
@pytest.mark.usefixtures("vistas_espaciadas")
async def test_el_mismo_lote_dos_veces_cuenta_una_y_sin_lote_id_cada_vez(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """ADR-022 punto 5: el reintento de un lote (misma `lote_id`) responde el mismo `202` y no
    cuenta; el log deja una línea `LOTE_REPETIDO` por descarte. Sin `lote_id` (la pestaña con el
    JS de antes, ADR-016) cuenta cada vez."""
    cuerpo, token = await _entrar(cliente, mesa)
    miembro = cuerpo["miembro"]["id"]
    lote = [{"tipo": "menu_view"}, {"tipo": "dish_view", "platillo_id": str(platillo.id)}]
    lote_id = uuid4()
    with caplog.at_level(logging.INFO, logger="carta.analitica"):
        await _lote(cliente, token, lote, lote_id)
        await _lote(cliente, token, lote, lote_id)
        await _lote(cliente, token, lote, lote_id)
    assert await _veces(sesion, miembro) == (1, 1, 0, 0)
    assert await _vistas(sesion, restaurante.id) == {platillo.id: 1}
    descartes = [r for r in caplog.records if getattr(r, "codigo", None) == "LOTE_REPETIDO"]
    assert len(descartes) == 2
    await _lote(cliente, token, lote)
    await _lote(cliente, token, lote)
    assert await _veces(sesion, miembro) == (3, 3, 0, 0)
    assert await _vistas(sesion, restaurante.id) == {platillo.id: 3}
    # Otro lote del mismo miembro sí cuenta.
    await _lote(cliente, token, lote, uuid4())
    assert await _veces(sesion, miembro) == (4, 4, 0, 0)


async def test_el_lote_id_es_de_su_miembro(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    """El `lote_id` de otro comensal no le quita nada a nadie (la llave es la pareja)."""
    ana_cuerpo, ana = await _entrar(cliente, mesa)
    beto_cuerpo, beto = await _entrar(cliente, mesa)
    lote_id = uuid4()
    await _lote(cliente, ana, [{"tipo": "search"}], lote_id)
    await _lote(cliente, beto, [{"tipo": "search"}], lote_id)
    assert await _veces(sesion, ana_cuerpo["miembro"]["id"]) == (0, 0, 1, 0)
    assert await _veces(sesion, beto_cuerpo["miembro"]["id"]) == (0, 0, 1, 0)


async def test_un_lote_de_hace_mas_de_24_h_vuelve_a_contar(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante
) -> None:
    """La protección es de 24 h: un lote que la purga todavía no borró vuelve a contar."""
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    rid, lote_id = restaurante.id, uuid4()

    async def mandar() -> int:
        return await analitica.registrar_lote(
            sesion,
            restaurante_id=rid,
            sesion_id=sid,
            miembro_id=mid,
            eventos=[EventoCliente("menu_view")],
            user_agent=None,
            lote_id=lote_id,
        )

    assert await mandar() == 1
    assert await mandar() == 0
    # A las 23 h 59 min todavía es el mismo lote.
    await sesion.execute(
        update(LoteAnalitica)
        .where(LoteAnalitica.lote_id == lote_id)
        .values(recibido_en=func.now() - timedelta(hours=23, minutes=59))
    )
    assert await mandar() == 0
    await sesion.execute(
        update(LoteAnalitica)
        .where(LoteAnalitica.lote_id == lote_id)
        .values(recibido_en=func.now() - timedelta(hours=24, minutes=1))
    )
    assert await mandar() == 1
    assert await mandar() == 0
    assert await _veces(sesion, mid) == (2, 0, 0, 0)


@pytest.mark.parametrize("lote_id", ["no-es-uuid", 7, ""])
async def test_un_lote_id_sin_forma_de_uuid_es_422(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, lote_id: object
) -> None:
    cuerpo, token = await _entrar(cliente, mesa)
    respuesta = await cliente.post(
        f"{P}/eventos",
        json={"lote_id": lote_id, "eventos": [{"tipo": "menu_view"}]},
        headers=con_token(token),
    )
    assert respuesta.status_code == 422
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (0, 0, 0, 0)


@pytest.mark.parametrize("hora", [1700000000, 1700000000.5, True, 0])
async def test_la_hora_del_telefono_es_texto_y_un_numero_es_422(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, hora: object
) -> None:
    """Regresión de T-4.9: Pydantic aceptaba segundos desde 1970 donde el contrato dice texto."""
    cuerpo, token = await _entrar(cliente, mesa)
    respuesta = await cliente.post(
        f"{P}/eventos",
        json={"eventos": [{"tipo": "menu_view", "ocurrido_en": hora}]},
        headers=con_token(token),
    )
    assert respuesta.status_code == 422
    assert respuesta.json()["error"]["codigo"] == "PAYLOAD_INVALIDO"
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (0, 0, 0, 0)


async def test_eventos_sin_cookie_es_401_y_no_guarda(
    cliente: AsyncClient, sesion: AsyncSession
) -> None:
    antes = await sesion.scalar(select(func.count()).select_from(VisitaAnalitica))
    respuesta = await cliente.post(f"{P}/eventos", json={"eventos": [{"tipo": "menu_view"}]})
    assert respuesta.status_code == 401
    assert respuesta.json()["error"]["codigo"] == "SIN_CREDENCIAL"
    assert await sesion.scalar(select(func.count()).select_from(VisitaAnalitica)) == antes


async def test_mas_de_120_eventos_por_minuto_se_descartan_en_silencio(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    cuerpo, token = await _entrar(cliente, mesa)
    lote = [{"tipo": "menu_view"}] * 50
    for _ in range(3):  # 150: el tercer lote no cabe
        await _lote(cliente, token, lote)
    await _lote(cliente, token, [{"tipo": "search"}] * 20)  # 120 justos: sí cabe
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (100, 0, 20, 0)


async def test_el_evento_121_en_un_minuto_se_descarta_y_el_120_cabe(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, reloj: Reloj
) -> None:
    cuerpo, token = await _entrar(cliente, mesa)
    miembro = cuerpo["miembro"]["id"]
    for cuantos in (50, 50, 19):
        await _lote(cliente, token, [{"tipo": "menu_view"}] * cuantos)
    await _lote(cliente, token, [{"tipo": "search"}])  # el 120: cabe
    await _lote(cliente, token, [{"tipo": "filter"}])  # el 121: se descarta
    assert await _veces(sesion, miembro) == (119, 0, 1, 0)
    reloj.ahora += 60
    await _lote(cliente, token, [{"tipo": "filter"}])  # pasado el minuto, otra vez cabe
    assert await _veces(sesion, miembro) == (119, 0, 1, 1)


async def test_el_limite_de_eventos_es_por_miembro(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, reloj: Reloj
) -> None:
    ana_cuerpo, ana = await _entrar(cliente, mesa)
    beto_cuerpo, beto = await _entrar(cliente, mesa)
    for _ in range(3):
        await _lote(cliente, ana, [{"tipo": "menu_view"}] * 40)  # 120: agotado
    await _lote(cliente, beto, [{"tipo": "search"}] * 50)
    assert await _veces(sesion, ana_cuerpo["miembro"]["id"]) == (120, 0, 0, 0)
    assert await _veces(sesion, beto_cuerpo["miembro"]["id"]) == (0, 0, 50, 0)


async def test_lote_de_0_es_422_y_el_de_50_es_202(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa
) -> None:
    cuerpo, token = await _entrar(cliente, mesa)
    vacio = await cliente.post(f"{P}/eventos", json={"eventos": []}, headers=con_token(token))
    assert vacio.status_code == 422
    await _lote(cliente, token, [{"tipo": "menu_view"}] * 50)
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (50, 0, 0, 0)


async def test_registrar_lote_devuelve_cuantos_contaron(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, platillo: Platillo
) -> None:
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    contados = await analitica.registrar_lote(
        sesion,
        restaurante_id=restaurante.id,
        sesion_id=sid,
        miembro_id=mid,
        eventos=[
            EventoCliente("menu_view"),
            EventoCliente("dish_view", platillo.id),
            EventoCliente("dish_view", uuid4()),  # descartado
            EventoCliente("dish_view"),  # descartado
            EventoCliente("search"),
            EventoCliente("scan"),  # el teléfono no lo manda: no cuenta
        ],
        user_agent=None,
    )
    assert contados == 3
    # Un lote en el que nada cuenta no escribe nada (ni su `lote_id`).
    lote_id = uuid4()
    assert (
        await analitica.registrar_lote(
            sesion,
            restaurante_id=restaurante.id,
            sesion_id=sid,
            miembro_id=mid,
            eventos=[EventoCliente("dish_view", uuid4())],
            user_agent=None,
            lote_id=lote_id,
        )
        == 0
    )
    assert await sesion.get(LoteAnalitica, (mid, lote_id)) is None


@pytest.mark.ac("AC-24.1")
@pytest.mark.usefixtures("vistas_espaciadas")
async def test_las_sumas_se_compilan_una_vez_y_van_en_una_sentencia_por_tabla(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_platillo: Fabrica,
) -> None:
    """Ronda 1, I3: las filas viajan como parámetros de una sentencia fija, así que desde el
    segundo lote los dos upserts salen de la caché de SQLAlchemy (con `.values(filas)` no tienen
    llave de caché y se compilan en cada lote, casi el doble de CPU). Un lote de dos días y dos
    platillos sigue siendo **un** `INSERT` por tabla, con las filas en el orden de los candados."""
    otro = await fabrica_platillo(restaurante)
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    rid = restaurante.id
    platillos = sorted([platillo.id, otro.id])
    conexion = await sesion.connection()
    vistas: list[tuple[str, str, Any]] = []

    def ver(_c: Any, _cursor: Any, sentencia: str, parametros: Any, contexto: Any, _m: Any) -> None:
        if sentencia.startswith(
            ("INSERT INTO visita_analitica", "INSERT INTO conteo_platillo_dia")
        ):
            vistas.append((sentencia, contexto._get_cache_stats(), parametros))

    ahora = datetime(2026, 11, 12, 7, 0, tzinfo=UTC)  # 01:00 en la CDMX
    ayer = ahora - timedelta(hours=2)  # 23:00 del 11 en la CDMX
    eventos = [
        EventoCliente("dish_view", platillos[1], ahora),
        EventoCliente("dish_view", platillos[0], ayer),
        EventoCliente("menu_view", ahora),
        EventoCliente("dish_view", platillos[0], ahora),
    ]
    motor = conexion.sync_connection.engine  # type: ignore[union-attr]
    event.listen(motor, "before_cursor_execute", ver)
    try:
        for _ in range(3):
            contados = await analitica.registrar_lote(
                sesion,
                restaurante_id=rid,
                sesion_id=sid,
                miembro_id=mid,
                eventos=eventos,
                user_agent=None,
                lote_id=uuid4(),
                ahora=ahora,
            )
            assert contados == 4
    finally:
        event.remove(motor, "before_cursor_execute", ver)
    assert len(vistas) == 6  # una sentencia por tabla y lote
    for sentencia, cache, _ in vistas[2:]:
        assert cache.startswith("cached"), (sentencia[:40], cache)
    # Las filas, en el orden de los candados (días de la visita; platillo y día del conteo) y
    # todas las columnas (también la familia en nulo).
    dia_hoy = analitica.dia_del_restaurante(ahora, ZONA_CDMX)
    dia_ayer = analitica.dia_del_restaurante(ayer, ZONA_CDMX)
    assert dia_ayer < dia_hoy
    visita, _, filas_visita = vistas[0]
    assert "familia_navegador)" in visita.split("VALUES")[0]
    assert [fila[1] for fila in filas_visita] == [dia_ayer, dia_hoy]
    _, _, filas_conteo = vistas[1]
    assert [(fila[0], fila[1]) for fila in filas_conteo] == [
        (platillos[0], dia_ayer),
        (platillos[0], dia_hoy),
        (platillos[1], dia_hoy),
    ]
    assert await _conteos_por_dia(sesion, rid) == {
        (platillos[0], dia_ayer): 3,
        (platillos[0], dia_hoy): 3,
        (platillos[1], dia_hoy): 3,
    }


def test_los_contadores_saturan_en_vez_de_desbordar() -> None:
    """`smallint` en la visita: la suma va en `integer` y se queda en el tope (32767)."""
    assert analitica.TOPE_VECES == 2**15 - 1
    assert analitica.TOPE_VISTAS == 2**31 - 1


@pytest.mark.usefixtures("vistas_espaciadas")
async def test_una_visita_en_el_tope_se_queda_en_el_tope(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, platillo: Platillo
) -> None:
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    ahora = datetime(2026, 11, 12, 18, 0, tzinfo=UTC)
    dia = analitica.dia_del_restaurante(ahora, ZONA_CDMX)
    sesion.add(
        VisitaAnalitica(
            miembro_id=mid,
            dia=dia,
            veces_menu=analitica.TOPE_VECES,
            veces_platillo=analitica.TOPE_VECES - 1,
            veces_busqueda=0,
            veces_filtro=0,
        )
    )
    sesion.add(
        ConteoPlatilloDia(
            platillo_id=platillo.id,
            dia=dia,
            restaurante_id=restaurante.id,
            vistas=analitica.TOPE_VISTAS,
        )
    )
    await sesion.flush()
    contados = await analitica.registrar_lote(
        sesion,
        restaurante_id=restaurante.id,
        sesion_id=sid,
        miembro_id=mid,
        eventos=[EventoCliente("menu_view")] * 3 + [EventoCliente("dish_view", platillo.id)] * 3,
        user_agent=None,
        ahora=ahora,
    )
    assert contados == 6
    tope = analitica.TOPE_VECES
    assert await _visitas_por_dia(sesion, mid) == {dia: (tope, tope, 0, 0)}
    assert await _conteos_por_dia(sesion, restaurante.id) == {
        (platillo.id, dia): analitica.TOPE_VISTAS
    }


# ---------------------------------------------------------------------------
# Ninguna fila cruza de un restaurante a otro (reglas duras 5 y 6)
# ---------------------------------------------------------------------------


async def test_el_lote_con_una_sesion_de_otro_restaurante_no_guarda(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
) -> None:
    """B6 j de T-2.3: una sesión REAL del restaurante A con `restaurante_id` de B: nada en
    ninguno de los dos."""
    cuerpo, _ = await _entrar(cliente, mesa)
    otro = await fabrica_restaurante()
    # El `rollback()` del servicio expira lo cargado (regla 21 de /pruebas): ids antes.
    otro_id, propio_id, platillo_id = otro.id, restaurante.id, platillo.id
    contados = await analitica.registrar_lote(
        sesion,
        restaurante_id=otro_id,
        sesion_id=UUID(cuerpo["sesion"]["id"]),
        miembro_id=UUID(cuerpo["miembro"]["id"]),
        eventos=[EventoCliente("menu_view"), EventoCliente("dish_view", platillo_id)],
        user_agent=None,
    )
    assert contados == 0
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (0, 0, 0, 0)
    assert await _vistas(sesion, otro_id) == {}
    assert await _vistas(sesion, propio_id) == {}


async def test_el_miembro_de_otra_sesion_no_guarda(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, fabrica_mesa: Fabrica
) -> None:
    """El miembro tiene que ser de la sesión del token (y la sesión, de su restaurante)."""
    otra_mesa = await fabrica_mesa(restaurante)
    sid, _ = await _sesion_y_miembro(sesion, mesa)
    _, ajeno = await _sesion_y_miembro(sesion, otra_mesa)
    contados = await analitica.registrar_lote(
        sesion,
        restaurante_id=restaurante.id,
        sesion_id=sid,
        miembro_id=ajeno,
        eventos=[EventoCliente("menu_view")],
        user_agent=None,
    )
    assert contados == 0
    assert await _veces(sesion, ajeno) == (0, 0, 0, 0)


# ---------------------------------------------------------------------------
# Ronda 1, I4 · un platillo cuenta una vez por minuto y comensal; sólo quien está en la mesa
# ---------------------------------------------------------------------------


class RelojVistas:
    """El reloj de `analitica.vistas_recientes`, a mano."""

    def __init__(self) -> None:
        self.ahora = 1000.0

    def __call__(self) -> float:
        return self.ahora


@pytest.fixture
def reloj_vistas(monkeypatch: pytest.MonkeyPatch) -> RelojVistas:
    r = RelojVistas()
    monkeypatch.setattr(analitica.vistas_recientes, "reloj", r)
    return r


async def _registrar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    sid: UUID,
    mid: UUID,
    eventos: list[EventoCliente],
    lote_id: UUID | None = None,
) -> int:
    return await analitica.registrar_lote(
        sesion,
        restaurante_id=restaurante_id,
        sesion_id=sid,
        miembro_id=mid,
        eventos=eventos,
        user_agent=None,
        lote_id=lote_id,
    )


@pytest.mark.ac("AC-24.1")
async def test_un_platillo_cuenta_una_vez_por_minuto_y_comensal(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_platillo: Fabrica,
    reloj_vistas: RelojVistas,
) -> None:
    """La regla de `cola.ts` también en el servidor: el `dish_view` que sobra se descarta entero
    (ni visita ni conteo), también dentro del mismo lote; otro platillo u otro comensal sí
    cuentan, y a los 60 s el mismo vuelve a contar."""
    otro = await fabrica_platillo(restaurante)
    sid, ana = await _sesion_y_miembro(sesion, mesa)
    _, beto = await _sesion_y_miembro(sesion, mesa)
    rid, pid, oid = restaurante.id, platillo.id, otro.id
    abre = EventoCliente("dish_view", pid)

    assert await _registrar(sesion, rid, sid, ana, [abre, abre, EventoCliente("menu_view")]) == 2
    assert await _veces(sesion, ana) == (1, 1, 0, 0)
    reloj_vistas.ahora += 59.9
    assert await _registrar(sesion, rid, sid, ana, [abre] * 3) == 0
    assert await _registrar(sesion, rid, sid, ana, [abre, EventoCliente("dish_view", oid)]) == 1
    assert await _registrar(sesion, rid, sid, beto, [abre]) == 1
    assert await _veces(sesion, ana) == (1, 2, 0, 0)
    assert await _vistas(sesion, rid) == {pid: 2, oid: 1}
    reloj_vistas.ahora += 0.1  # 60 s después de la primera
    assert await _registrar(sesion, rid, sid, ana, [abre, abre]) == 1
    assert await _vistas(sesion, rid) == {pid: 3, oid: 1}


@pytest.mark.ac("AC-24.1")
async def test_por_http_un_comensal_no_decide_los_mas_vistos(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    reloj: Reloj,
) -> None:
    """La revisión sumó 1,200 vistas del mismo platillo en 10 min por HTTP: ahora, una por
    minuto (10 en 10 min), aunque cada lote traiga 12."""
    cuerpo, token = await _entrar(cliente, mesa)
    for minuto in range(10):
        reloj.ahora += 60  # el límite de 120 eventos por minuto del miembro
        with pytest.MonkeyPatch.context() as m:
            m.setattr(
                analitica.vistas_recientes, "reloj", lambda minuto=minuto: 5000.0 + 60 * minuto
            )
            for _ in range(10):
                await _lote(
                    cliente,
                    token,
                    [{"tipo": "dish_view", "platillo_id": str(platillo.id)}] * 12,
                    uuid4(),
                )
    assert await _vistas(sesion, restaurante.id) == {platillo.id: 10}
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (0, 10, 0, 0)


def test_la_ventana_de_vistas_esta_acotada_y_olvida_lo_vencido() -> None:
    r = RelojVistas()
    ventana = analitica._VistasRecientes(60, maximo=3, reloj=r)
    miembro = uuid4()
    platillos = [uuid4() for _ in range(5)]
    for p in platillos:
        assert ventana.contar(miembro, p)
        r.ahora += 1
    assert len(ventana) == 3
    # Los dos más viejos se olvidaron (vuelven a contar); el más nuevo, no.
    assert ventana.contar(miembro, platillos[0])
    assert not ventana.contar(miembro, platillos[4])
    # Pasada su ventana se olvidan solos, sin llegar al máximo.
    r.ahora += 61
    assert ventana.contar(uuid4(), uuid4())
    assert len(ventana) == 1
    # El tope por omisión y la ventana del teléfono.
    assert analitica.VENTANA_VISTA_S == 60
    assert analitica.vistas_recientes.maximo == analitica.MAX_VISTAS_RECORDADAS == 20_000


async def test_un_lote_repetido_no_gasta_el_minuto_de_sus_platillos(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    reloj_vistas: RelojVistas,
) -> None:
    """La copia de un lote que ya contó (mismo `lote_id`, a los 61 s) se descarta y olvida lo
    que anotó: el platillo que el comensal abre un segundo después sí cuenta."""
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    rid, pid = restaurante.id, platillo.id
    lote_id = uuid4()
    abre = [EventoCliente("dish_view", pid)]
    assert await _registrar(sesion, rid, sid, mid, abre, lote_id) == 1
    reloj_vistas.ahora += 61
    assert await _registrar(sesion, rid, sid, mid, abre, lote_id) == 0  # repetido
    reloj_vistas.ahora += 1
    assert await _registrar(sesion, rid, sid, mid, abre, uuid4()) == 1
    assert await _vistas(sesion, rid) == {pid: 2}


@pytest.mark.ac("AC-24.1")
async def test_no_cuenta_quien_ya_no_esta_en_la_mesa(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, platillo: Platillo
) -> None:
    """Un miembro `retirado`, o de una sesión que ya no está viva, no suma nada (y no gasta el
    minuto de su platillo); un `flotante` sí, porque todavía lee la mesa."""
    sid, retirado = await _sesion_y_miembro(sesion, mesa)
    _, flotante = await _sesion_y_miembro(sesion, mesa)
    rid, pid = restaurante.id, platillo.id
    eventos = [EventoCliente("menu_view"), EventoCliente("dish_view", pid)]
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() WHERE id = :m"),
        {"m": retirado},
    )
    await sesion.execute(
        text("UPDATE miembro_sesion SET estado = 'flotante' WHERE id = :m"), {"m": flotante}
    )
    assert await _registrar(sesion, rid, sid, retirado, eventos) == 0
    assert await _veces(sesion, retirado) == (0, 0, 0, 0)
    assert len(analitica.vistas_recientes) == 0
    assert await _registrar(sesion, rid, sid, flotante, eventos) == 2
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"), {"s": sid}
    )
    analitica.vistas_recientes.vaciar()
    assert await _registrar(sesion, rid, sid, flotante, eventos) == 0
    assert await _vistas(sesion, rid) == {pid: 1}


# ---------------------------------------------------------------------------
# AC-24.2 · sin IP ni huella de IP
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-24.2")
async def test_ninguna_tabla_de_la_analitica_guarda_una_ip_ni_su_huella(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
) -> None:
    """Por el borde, con la IP del comensal: ni la IP, ni su huella (con la sal del día), ni el
    *user agent* llegan a ninguna fila; las tablas nuevas no tienen dónde guardarlas y
    `evento_analitica` no tiene ninguna huella."""
    cuerpo, token = await _entrar(cliente, mesa, **POR_CLOUDFLARE)
    await _lote(
        cliente,
        token,
        [{"tipo": "menu_view"}, {"tipo": "dish_view", "platillo_id": str(platillo.id)}],
        uuid4(),
        **POR_CLOUDFLARE,
    )
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (1, 1, 0, 0)
    texto = await sesion.scalar(
        text(
            "SELECT concat_ws(E'\\n', "
            "(SELECT string_agg(row_to_json(v)::text, E'\\n') FROM visita_analitica v "
            " WHERE v.miembro_id = :m), "
            "(SELECT string_agg(row_to_json(c)::text, E'\\n') FROM conteo_platillo_dia c "
            " WHERE c.restaurante_id = :r), "
            "(SELECT string_agg(row_to_json(l)::text, E'\\n') FROM lote_analitica l "
            " WHERE l.miembro_id = :m))"
        ),
        {"m": UUID(cuerpo["miembro"]["id"]), "r": restaurante.id},
    )
    assert texto and texto.count("veces_menu") == 1 and texto.count("vistas") == 1
    huellas = [
        analitica.hash_ip(ip, dia=datetime.now(UTC).date() + timedelta(days=d))
        for ip in (IP, IP_CF)
        for d in (-1, 0, 1)
    ]
    for prohibido in (IP, IP_CF, "10.9.9.9", "198.51.101", "iPhone", "Mozilla", *huellas):
        assert prohibido not in texto, prohibido
    assert "ios-safari" in texto  # sólo la familia
    columnas = await sesion.scalars(
        text(
            "SELECT column_name FROM information_schema.columns WHERE table_name IN "
            "('visita_analitica', 'conteo_platillo_dia', 'lote_analitica')"
        )
    )
    assert sorted(columnas) == sorted(
        [
            "miembro_id",
            "dia",
            "veces_menu",
            "veces_platillo",
            "veces_busqueda",
            "veces_filtro",
            "familia_navegador",
            "platillo_id",
            "dia",
            "restaurante_id",
            "vistas",
            "miembro_id",
            "lote_id",
            "recibido_en",
        ]
    )
    # Que la migración vacía la huella que ya había lo prueba, con filas y con el código
    # anterior escribiendo, `test_0014_vacia_la_huella_…` de `tests/unit/test_modelos.py`.


@pytest.mark.ac("AC-24.2")
async def test_la_analitica_ya_no_calcula_la_huella_de_la_ip(
    cliente: AsyncClient, sesion: AsyncSession, mesa: Mesa, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ADR-022 punto 4: con `hash_ip` rota, el lote cuenta igual (no se llama)."""
    cuerpo, token = await _entrar(cliente, mesa, **POR_CLOUDFLARE)

    def prohibida(*_: Any, **__: Any) -> Any:
        raise AssertionError("la analítica no calcula huellas de IP")

    monkeypatch.setattr(analitica, "hash_ip", prohibida)
    await _lote(cliente, token, [{"tipo": "menu_view"}], uuid4(), **POR_CLOUDFLARE)
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (1, 0, 0, 0)


@pytest.mark.ac("AC-24.2")
async def test_el_codigo_anterior_tampoco_deja_huella(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """Durante el despliegue o tras un Rollback, el código de antes escribe `ip_hash` en cada
    evento: `tr_evento_analitica_sin_ip` la deja vacía (al insertar y al actualizar)."""
    await sesion.execute(
        text(
            "INSERT INTO evento_analitica (restaurante_id, tipo, ip_hash) "
            "VALUES (:r, 'scan', repeat('a', 64))"
        ),
        {"r": restaurante.id},
    )
    await sesion.execute(
        text("UPDATE evento_analitica SET ip_hash = repeat('b', 64) WHERE restaurante_id = :r"),
        {"r": restaurante.id},
    )
    huellas = await sesion.scalar(
        text("SELECT count(ip_hash) FROM evento_analitica WHERE restaurante_id = :r"),
        {"r": restaurante.id},
    )
    assert huellas == 0


@pytest.mark.parametrize(
    ("ua", "familia"),
    [
        (UA_IPHONE, "ios-safari"),
        (UA_IPHONE.replace("Version/18.1", "CriOS/130.0"), "ios-chrome"),
        ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1) FxiOS/132.0 Mobile/15E148", "ios-firefox"),
        (UA_ANDROID, "android-chrome"),
        (
            UA_ANDROID.replace("Chrome/130.0.0.0 Mobile", "SamsungBrowser/26.0 Chrome/122"),
            "samsung",
        ),
        ("Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0", "android-firefox"),
        (
            "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0",
            "edge",
        ),
        ("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15", "safari"),
        ("Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0", "firefox"),
        ("Googlebot/2.1 (+http://www.google.com/bot.html)", "bot"),
        ("python-httpx/0.28", "bot"),
        ("curl/8.0", "bot"),
        ("Wget/1.21", "bot"),
        ("Mozilla/5.0 (compatible; bingbot/2.0)", "bot"),
        ("Mozilla/5.0 (compatible; AhrefsBot/7.0)", "bot"),
        ("Mozilla/5.0 (compatible; Yahoo! Slurp)", "bot"),
        ("Mozilla/5.0 (X11) AppleWebKit/537.36 HeadlessChrome/130.0 Safari/537.36", "bot"),
        (
            "Mozilla/5.0 (Linux; Android 11) Chrome/130 Mobile Safari/537.36 Chrome-Lighthouse",
            "bot",
        ),
        ("k6/0.50 (https://k6.io/)", "bot"),
        ("GOOGLEBOT", "bot"),
        ("Mozilla/5.0 (compatible; YandexSpider)", "bot"),
        ("Mozilla/5.0 (compatible; MJ12Crawler)", "bot"),
        ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1) AppleWebKit/605.1.15 Mobile/15E148", "ios-otro"),
        (
            UA_ANDROID.replace("Mobile Safari/537.36", "Mobile Safari/537.36 EdgA/130.0"),
            "android-edge",
        ),
        ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Version/4.0", "android-otro"),
        ("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36", "chrome"),
        ("A" * 600 + " Firefox/1", "otro"),
        ("algo raro <script>", "otro"),
        ("x" * 10_000, "otro"),
        ("", None),
        (None, None),
    ],
)
@pytest.mark.ac("AC-24.1")
def test_familia_del_navegador_es_de_una_lista_cerrada(ua: str | None, familia: str | None) -> None:
    """La visita guarda la familia, nunca el *user agent*: un valor de la lista que admite el
    CHECK de la base (`ck_visita_analitica_familia`)."""
    resultado = analitica.familia_user_agent(ua)
    assert resultado == familia
    assert resultado is None or (resultado in analitica.FAMILIAS and len(resultado) <= 20)


@pytest.mark.ac("AC-24.2")
async def test_ninguna_linea_de_log_lleva_la_ip(
    cliente: AsyncClient, mesa: Mesa, caplog: pytest.LogCaptureFixture
) -> None:
    """Ni la IP ni el secreto del borde (T-2.8), tampoco en un 429 ni en un 404."""
    with caplog.at_level(logging.DEBUG):
        _, token = await _entrar(cliente, mesa, **POR_CLOUDFLARE)
        lote_id = uuid4()
        await _lote(cliente, token, [{"tipo": "menu_view"}], lote_id, **POR_CLOUDFLARE)
        await _lote(cliente, token, [{"tipo": "menu_view"}], lote_id, **POR_CLOUDFLARE)
        await cliente.get(f"{P}/sesion", headers={**con_token(token), **POR_CLOUDFLARE})
        await cliente.get(f"{P}/menu/no-existe", headers=POR_CLOUDFLARE)
        malo = {**POR_CLOUDFLARE, "X-Carta-Borde": SECRETO[:-1] + "x"}
        await cliente.get(f"{P}/menu/no-existe", headers=malo)
    assert caplog.records
    for registro in caplog.records:
        linea = registro.getMessage() + repr(registro.__dict__)
        for prohibido in (IP, IP_CF, "10.9.9.9", "iPhone", SECRETO, SECRETO[:-1], str(lote_id)):
            assert prohibido not in linea, (prohibido, registro.name)


def test_hash_ip_no_cambia_su_resultado(monkeypatch: pytest.MonkeyPatch) -> None:
    """La siguen usando `aparatos` y `entrada` (fuera del ADR-022): vector fijo con esta llave,
    un segundo antes y después de la medianoche UTC; la sal cambia cada día y con la llave."""
    monkeypatch.setattr(analitica.settings, "SECRET_KEY", "llave-de-prueba-" + "k" * 32)
    assert analitica.hash_ip(IP, dia=date(2026, 1, 1)) == HASH_1_ENERO
    assert analitica.hash_ip(IP, dia=date(2026, 1, 2)) == HASH_2_ENERO
    hoy = date(2026, 11, 11)
    assert analitica.hash_ip(IP, dia=hoy) != analitica.hash_ip("198.51.101.78", dia=hoy)
    antes = analitica.hash_ip(IP, dia=hoy)
    monkeypatch.setattr(analitica.settings, "SECRET_KEY", "otra-llave-" + "x" * 40)
    assert analitica.hash_ip(IP, dia=hoy) != antes
    assert analitica.hash_ip(None, dia=hoy) is None
    assert analitica.hash_ip("", dia=hoy) is None


# ---------------------------------------------------------------------------
# Un fallo de analítica nunca tumba la petición
# ---------------------------------------------------------------------------


async def test_si_la_analitica_explota_eventos_responde_202_y_entrar_sigue(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Mesa,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cuerpo, token = await _entrar(cliente, mesa)

    def explota(*_: Any, **__: Any) -> Any:
        raise RuntimeError("se cayó")

    monkeypatch.setattr(analitica, "familia_user_agent", explota)
    await _lote(cliente, token, [{"tipo": "menu_view"}], uuid4())
    assert await _veces(sesion, cuerpo["miembro"]["id"]) == (0, 0, 0, 0)
    respuesta, _ = await entrar(cliente, mesa.codigo_publico, token)
    assert respuesta.status_code == 200
    assert analitica.turnos.en_curso == 0


async def test_un_error_de_la_base_deshace_el_lote_entero_y_el_reintento_cuenta(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Un error real de la base (una familia que no cabe en la columna, al sumar la visita):
    0, el cupo vuelve, la sesión sigue sirviendo y nada queda a medias, tampoco el lote, así que
    el reintento con la misma `lote_id` cuenta."""
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    rid, pid = restaurante.id, platillo.id
    lote_id = uuid4()

    async def mandar() -> int:
        return await analitica.registrar_lote(
            sesion,
            restaurante_id=rid,
            sesion_id=sid,
            miembro_id=mid,
            eventos=[EventoCliente("menu_view"), EventoCliente("dish_view", pid)],
            user_agent=UA_IPHONE,
            lote_id=lote_id,
        )

    with monkeypatch.context() as m:
        m.setattr(analitica, "familia_user_agent", lambda ua: "f" * 30)
        with caplog.at_level(logging.WARNING, logger="carta.analitica"):
            assert await mandar() == 0
    avisos = [r for r in caplog.records if r.name == "carta.analitica"]
    assert len(avisos) == 1
    # Sólo la clase del error: ni el mensaje de la base ni valores de la fila.
    assert avisos[0].getMessage() == "analítica: no se registró un lote de eventos (DBAPIError)"
    assert getattr(avisos[0], "codigo", None) == "ANALITICA_FALLIDA"
    assert analitica.turnos.en_curso == 0
    assert (await sesion.execute(text("select 1"))).scalar() == 1
    assert await sesion.get(LoteAnalitica, (mid, lote_id)) is None
    assert await _veces(sesion, mid) == (0, 0, 0, 0)
    assert await mandar() == 2
    assert await _veces(sesion, mid) == (1, 1, 0, 0)
    assert await _vistas(sesion, rid) == {pid: 1}


async def test_con_el_cupo_lleno_el_lote_se_descarta_sin_esperar(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Y deja rastro (ronda 1): una línea `ANALITICA_DESCARTADA`, sin ids del comensal."""
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    monkeypatch.setattr(analitica.turnos, "en_curso", analitica.MAX_ESCRITURAS_SIMULTANEAS)
    with caplog.at_level(logging.INFO, logger="carta.analitica"):
        contados = await analitica.registrar_lote(
            sesion,
            restaurante_id=restaurante.id,
            sesion_id=sid,
            miembro_id=mid,
            eventos=[EventoCliente("menu_view")],
            user_agent=None,
            lote_id=uuid4(),
        )
    assert contados == 0
    (aviso,) = [r for r in caplog.records if r.name == "carta.analitica"]
    assert getattr(aviso, "codigo", None) == "ANALITICA_DESCARTADA"
    linea = aviso.getMessage() + repr(aviso.__dict__)
    for prohibido in (str(sid), str(mid), str(restaurante.id)):
        assert prohibido not in linea
    assert analitica.turnos.en_curso == analitica.MAX_ESCRITURAS_SIMULTANEAS
    monkeypatch.setattr(analitica.turnos, "en_curso", 0)
    assert await _veces(sesion, mid) == (0, 0, 0, 0)


async def test_cada_lote_corre_con_sus_plazos_y_el_cupo_es_de_dos(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Revisión de T-2.3, A1: la escritura corre con `lock_timeout` 1 s y `statement_timeout`
    1.5 s en su transacción, y como mucho dos a la vez por worker."""
    sid, mid = await _sesion_y_miembro(sesion, mesa)
    original = analitica._sumar_visitas
    vistos: dict[str, str | None] = {}

    async def espia(s: AsyncSession, **kwargs: Any) -> None:
        vistos["lock_timeout"] = await s.scalar(text("SELECT current_setting('lock_timeout')"))
        vistos["statement_timeout"] = await s.scalar(
            text("SELECT current_setting('statement_timeout')")
        )
        await original(s, **kwargs)

    monkeypatch.setattr(analitica, "_sumar_visitas", espia)
    assert await _registrar(sesion, restaurante.id, sid, mid, [EventoCliente("menu_view")]) == 1
    assert vistos == {"lock_timeout": "1s", "statement_timeout": "1500ms"}
    assert analitica.MAX_ESCRITURAS_SIMULTANEAS == 2
    assert analitica.turnos.maximo == 2


def test_la_hora_del_telefono_vale_hasta_6_h_atras_y_nunca_en_el_futuro() -> None:
    ahora = datetime(2026, 11, 12, 18, 0, tzinfo=UTC)
    assert analitica.acotar_hora(ahora - timedelta(hours=7), ahora) == ahora - timedelta(hours=6)
    casi = ahora - timedelta(hours=5, minutes=59)
    assert analitica.acotar_hora(casi, ahora) == casi
    assert analitica.acotar_hora(ahora + timedelta(minutes=1), ahora) == ahora
    assert analitica.acotar_hora(None, ahora) == ahora
    # Sin zona se toma como UTC.
    assert analitica.acotar_hora(casi.replace(tzinfo=None), ahora) == casi


@pytest.mark.parametrize(
    ("momento", "dia"),
    [
        # Tijuana: UTC-7 con horario de verano (hasta el 1 de noviembre), UTC-8 sin él.
        (datetime(2026, 10, 15, 7, 30, tzinfo=UTC), date(2026, 10, 15)),
        (datetime(2026, 12, 15, 7, 30, tzinfo=UTC), date(2026, 12, 14)),
    ],
)
def test_el_dia_sigue_el_horario_de_verano_de_la_zona(momento: datetime, dia: date) -> None:
    assert analitica.dia_del_restaurante(momento, "America/Tijuana") == dia


@pytest.mark.parametrize("zona", ["No/Existe", "", None, "../../etc/passwd", "UTC+99"])
def test_una_zona_invalida_cuenta_en_la_de_la_ciudad_de_mexico(zona: str | None) -> None:
    momento = datetime(2026, 11, 12, 3, 0, tzinfo=UTC)  # el 11 en la CDMX, el 12 en UTC
    assert analitica.dia_del_restaurante(momento, zona) == date(2026, 11, 11)
    assert analitica.ZONA_POR_OMISION == ZONA_CDMX


# ---------------------------------------------------------------------------
# Retención: 24 meses en la zona del restaurante; los lotes, 24 h
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("dia", "meses", "esperado"),
    [
        (date(2026, 12, 22), 24, date(2024, 12, 22)),
        (date(2026, 3, 31), 1, date(2026, 2, 28)),
        (date(2028, 2, 29), 24, date(2026, 2, 28)),
        (date(2026, 1, 15), 24, date(2024, 1, 15)),
        (date(2026, 1, 31), 13, date(2024, 12, 31)),
    ],
)
def test_hace_meses(dia: date, meses: int, esperado: date) -> None:
    assert analitica.hace_meses(dia, meses) == esperado


async def _visita(sesion: AsyncSession, miembro: UUID, dia: date) -> None:
    sesion.add(
        VisitaAnalitica(
            miembro_id=miembro,
            dia=dia,
            veces_menu=1,
            veces_platillo=0,
            veces_busqueda=0,
            veces_filtro=0,
        )
    )
    await sesion.flush()


async def test_la_purga_borra_lo_de_mas_de_24_meses_en_la_zona_del_restaurante(
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_platillo: Fabrica,
) -> None:
    """ADR-022 (Verificación): a las 03:00 UTC del 22 de diciembre de 2026 es el 21 en la
    Ciudad de México (corte: 21 de diciembre de 2024) y el 22 en Tokio (corte: el 22). Se borra
    la de hace 24 meses y un día, se conserva la de hace 23 meses, y el día del corte depende de
    la zona."""
    tokio = await fabrica_restaurante(zona_horaria="Asia/Tokyo")
    platillo_tokio = await fabrica_platillo(tokio)
    _, mid = await _sesion_y_miembro(sesion, mesa)
    _, mid_tokio = await _sesion_y_miembro(sesion, await fabrica_mesa(tokio))
    rid, pid, rid_tokio, pid_tokio = restaurante.id, platillo.id, tokio.id, platillo_tokio.id
    ahora = datetime(2026, 12, 22, 3, 0, tzinfo=UTC)
    dias = {
        "24 meses y un día": date(2024, 12, 20),
        "el día del corte en la CDMX": date(2024, 12, 21),
        "23 meses": date(2025, 1, 21),
    }
    for dia in dias.values():
        for miembro in (mid, mid_tokio):
            await _visita(sesion, miembro, dia)
        for p, r in ((pid, rid), (pid_tokio, rid_tokio)):
            sesion.add(ConteoPlatilloDia(platillo_id=p, dia=dia, restaurante_id=r, vistas=1))
    await sesion.flush()

    assert await analitica.purgar_visitas(sesion, lote=500, ahora=ahora) == 3
    assert await analitica.purgar_conteos(sesion, lote=500, ahora=ahora) == 3
    assert set(await _visitas_por_dia(sesion, mid)) == {date(2024, 12, 21), date(2025, 1, 21)}
    assert set(await _visitas_por_dia(sesion, mid_tokio)) == {date(2025, 1, 21)}
    assert {d for _, d in await _conteos_por_dia(sesion, rid)} == {
        date(2024, 12, 21),
        date(2025, 1, 21),
    }
    assert {d for _, d in await _conteos_por_dia(sesion, rid_tokio)} == {date(2025, 1, 21)}
    # Otra vuelta no borra nada más.
    assert await analitica.purgar_visitas(sesion, lote=500, ahora=ahora) == 0
    assert await analitica.purgar_conteos(sesion, lote=500, ahora=ahora) == 0


async def test_la_purga_va_por_lotes(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, fabrica_mesa: Fabrica
) -> None:
    ahora = datetime(2026, 12, 22, 18, 0, tzinfo=UTC)
    miembros = [
        (await _sesion_y_miembro(sesion, await fabrica_mesa(restaurante)))[1] for _ in range(3)
    ]
    for miembro in miembros:
        await _visita(sesion, miembro, date(2023, 1, 1))
    assert await analitica.purgar_visitas(sesion, lote=2, ahora=ahora) == 2
    assert await analitica.purgar_visitas(sesion, lote=2, ahora=ahora) == 1
    assert await analitica.purgar_visitas(sesion, lote=2, ahora=ahora) == 0


async def test_la_purga_de_conteos_y_de_lotes_va_por_lotes(
    sesion: AsyncSession, mesa: Mesa, restaurante: Restaurante, platillo: Platillo
) -> None:
    ahora = datetime(2026, 12, 22, 18, 0, tzinfo=UTC)
    _, mid = await _sesion_y_miembro(sesion, mesa)
    for n in range(3):
        sesion.add(
            ConteoPlatilloDia(
                platillo_id=platillo.id,
                dia=date(2023, 1, 1 + n),
                restaurante_id=restaurante.id,
                vistas=1,
            )
        )
        await _lote_viejo(sesion, mid, horas=25)
    await sesion.flush()
    assert [await analitica.purgar_conteos(sesion, lote=2, ahora=ahora) for _ in range(3)] == [
        2,
        1,
        0,
    ]
    assert [await analitica.purgar_lotes(sesion, lote=2) for _ in range(3)] == [2, 1, 0]


async def _lote_viejo(sesion: AsyncSession, miembro: UUID, *, horas: float) -> UUID:
    lote_id = uuid4()
    sesion.add(LoteAnalitica(miembro_id=miembro, lote_id=lote_id))
    await sesion.flush()
    await sesion.execute(
        update(LoteAnalitica)
        .where(LoteAnalitica.lote_id == lote_id)
        .values(recibido_en=func.now() - timedelta(hours=horas))
    )
    return lote_id


async def test_el_trabajo_periodico_purga_todo_lo_vencido_aunque_pase_del_lote(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
) -> None:
    """Ronda 1, I5: cada purga repite hasta vaciar (5 filas con `lote=2` son tres vueltas) y
    los lotes también son un paso del trabajo."""
    ahora = datetime(2026, 12, 22, 18, 0, tzinfo=UTC)
    rid, pid = restaurante.id, platillo.id
    miembros = [
        (await _sesion_y_miembro(sesion, await fabrica_mesa(restaurante)))[1] for _ in range(5)
    ]
    for n, miembro in enumerate(miembros):
        await _visita(sesion, miembro, date(2023, 1, 1))
        await _lote_viejo(sesion, miembro, horas=25)
        sesion.add(
            ConteoPlatilloDia(
                platillo_id=pid, dia=date(2023, 1, 1 + n), restaurante_id=rid, vistas=1
            )
        )
    await sesion.flush()
    await TrabajoPeriodico(fabrica_sesion, lote=2, reloj=lambda: ahora).ciclo()
    for miembro in miembros:
        assert await _visitas_por_dia(sesion, miembro) == {}
    assert await _conteos_por_dia(sesion, rid) == {}
    quedan = await sesion.scalar(
        select(func.count())
        .select_from(LoteAnalitica)
        .where(LoteAnalitica.miembro_id.in_(miembros))
    )
    assert quedan == 0


async def test_la_purga_de_lotes_borra_los_de_mas_de_24_h(sesion: AsyncSession, mesa: Mesa) -> None:
    _, mid = await _sesion_y_miembro(sesion, mesa)
    viejo, reciente = uuid4(), uuid4()
    for lote_id, horas in ((viejo, 25), (reciente, 23)):
        sesion.add(LoteAnalitica(miembro_id=mid, lote_id=lote_id))
        await sesion.flush()
        await sesion.execute(
            update(LoteAnalitica)
            .where(LoteAnalitica.lote_id == lote_id)
            .values(recibido_en=func.now() - timedelta(hours=horas))
        )
    assert await analitica.purgar_lotes(sesion, lote=500) >= 1
    restantes = set(
        await sesion.scalars(select(LoteAnalitica.lote_id).where(LoteAnalitica.miembro_id == mid))
    )
    assert restantes == {reciente}


async def test_el_trabajo_periodico_purga_y_un_paso_que_falla_no_detiene_a_los_demas(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    sesion: AsyncSession,
    mesa: Mesa,
    restaurante: Restaurante,
    platillo: Platillo,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Las tres purgas son pasos de `sesion.TrabajoPeriodico`, cada uno con su guarda."""
    _, mid = await _sesion_y_miembro(sesion, mesa)
    rid, pid = restaurante.id, platillo.id
    ahora = datetime(2026, 12, 22, 18, 0, tzinfo=UTC)
    await _visita(sesion, mid, date(2023, 1, 1))
    sesion.add(
        ConteoPlatilloDia(platillo_id=pid, dia=date(2023, 1, 1), restaurante_id=rid, vistas=1)
    )
    await sesion.flush()

    async def rota(*_: Any, **__: Any) -> int:
        raise RuntimeError("se cayó")

    monkeypatch.setattr(analitica, "purgar_visitas", rota)
    trabajo = TrabajoPeriodico(fabrica_sesion, reloj=lambda: ahora)
    with caplog.at_level(logging.ERROR, logger="carta.sesion"):
        await trabajo.ciclo()
    assert any(
        "falló la purga de visitas de la analítica" in r.getMessage() for r in caplog.records
    )
    assert await _visitas_por_dia(sesion, mid) == {date(2023, 1, 1): (1, 0, 0, 0)}
    assert await _conteos_por_dia(sesion, rid) == {}
    monkeypatch.undo()
    await trabajo.ciclo()
    assert await _visitas_por_dia(sesion, mid) == {}
