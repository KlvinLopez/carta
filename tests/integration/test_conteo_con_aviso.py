"""`X-Carta-Conteo` (T-4.114, AC-49.11, ADR-027 §4): con los textos legales publicados, a quien no le
hayan enseñado el aviso se le atiende igual y no se le cuenta nada. Lo decide el servidor, también con
una app que no sabe de los textos: ni su llegada (`entrada_por_red`), ni los minutos que miró el menú
(`miembro_sesion.minutos_menu`), ni su uso del menú (`POST /p/eventos`: visita, conteo por platillo y
lote). Con los textos sin publicar la cabecera no se mira y se cuenta como siempre.

Los datos de quien opera Carta son los inventados de `tests/textos_pruebas.py`."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import textos_legales
from app.core.config import settings
from app.db.models import (
    ConteoPlatilloDia,
    EntradaPorRed,
    LoteAnalitica,
    MiembroSesion,
    Restaurante,
    VisitaAnalitica,
)
from app.services.analitica import hash_ip
from tests.aparato_pruebas import autorizar
from tests.borde import activar, via_borde
from tests.fabricas import crear_mesa, crear_platillo, crear_restaurante
from tests.invitado_pruebas import P, con_token, token_de
from tests.llave_pruebas import SIN_LLAVE, llave_del_personal
from tests.textos_pruebas import DATOS

WIFI = "203.0.113.7"  # la red del local, inventada


def _poner(monkeypatch: pytest.MonkeyPatch, interruptor: str | None) -> None:
    monkeypatch.setattr(settings, "LEGAL_PUBLICAR", interruptor)
    for variable, valor in DATOS.items():
        monkeypatch.setattr(settings, variable, SecretStr(valor))
    textos_legales.olvidar()


@pytest.fixture(autouse=True)
def limpio(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Cada prueba empieza apagada y con el borde de Cloudflare delante, como en producción."""
    _poner(monkeypatch, None)
    activar(monkeypatch)
    yield
    textos_legales.olvidar()


@pytest.fixture
async def ceiba(sesion: AsyncSession) -> dict[str, Any]:
    """La Ceiba con la tablet del personal en el Wi-Fi del local."""
    restaurante = await crear_restaurante(sesion, nombre="La Ceiba")
    siete = await crear_mesa(sesion, restaurante, numero=7, capacidad=6)
    ocho = await crear_mesa(sesion, restaurante, numero=8, capacidad=6)
    tablet, _ = await autorizar(sesion, restaurante.id)
    await sesion.execute(
        text("UPDATE aparato_personal SET red_hash = :h WHERE id = :a"),
        {"h": hash_ip(WIFI, dia=datetime.now(UTC).date()), "a": tablet.id},
    )
    await sesion.commit()
    return {"restaurante": restaurante, "siete": siete, "ocho": ocho}


async def _unirse(
    cliente: AsyncClient, conteo: str | None = None, token: str | None = None, **cuerpo: Any
) -> Response:
    cabeceras = {SIN_LLAVE: "1", **via_borde(WIFI), **con_token(token)}
    if conteo is not None:
        cabeceras["X-Carta-Conteo"] = conteo
    respuesta = await cliente.post(f"{P}/sesion/entrar", json=cuerpo, headers=cabeceras)
    assert respuesta.status_code == 200, respuesta.text
    return respuesta


async def _conteo(sesion: AsyncSession, ceiba: dict[str, Any]) -> tuple[int, int]:
    """`(unidos, desde_el_local)` del día; `(0, 0)` si no hay fila."""
    fila = await sesion.scalar(
        select(EntradaPorRed)
        .where(EntradaPorRed.restaurante_id == ceiba["restaurante"].id)
        .execution_options(populate_existing=True)
    )
    return (fila.unidos, fila.desde_el_local) if fila else (0, 0)


@pytest.mark.ac("AC-49.11")
@pytest.mark.parametrize("conteo", [None, "", "aviso/", "aviso/0", "aviso/1.5", "si", "x" * 3000])
async def test_publicados_y_sin_el_aviso_entra_igual_y_no_se_cuenta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    conteo: str | None,
) -> None:
    _poner(monkeypatch, "si")
    llave = await llave_del_personal(sesion, ceiba["siete"])
    respuesta = await _unirse(cliente, conteo, llave=llave.token)
    assert token_de(respuesta)  # está en la mesa, con su pase
    assert await _conteo(sesion, ceiba) == (0, 0)


@pytest.mark.ac("AC-49.11")
@pytest.mark.parametrize("conteo", ["aviso/1", "aviso/27"])
async def test_publicados_y_con_el_aviso_se_cuenta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    conteo: str,
) -> None:
    """También con una versión que ya no es la vigente: la persona la vio."""
    _poner(monkeypatch, "si")
    llave = await llave_del_personal(sesion, ceiba["siete"])
    await _unirse(cliente, conteo, llave=llave.token)
    assert await _conteo(sesion, ceiba) == (1, 1)


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("interruptor", [None, "no"])
async def test_sin_publicar_se_cuenta_como_siempre_y_no_se_mira_la_cabecera(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    interruptor: str | None,
) -> None:
    _poner(monkeypatch, interruptor)
    llave = await llave_del_personal(sesion, ceiba["siete"])
    for conteo in (None, "aviso/1", "cualquier cosa"):
        await _unirse(cliente, conteo, llave=llave.token)
    assert await _conteo(sesion, ceiba) == (3, 3)


@pytest.mark.ac("AC-49.11")
async def test_por_la_ventana_sin_codigo_vale_lo_mismo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """La variante cómoda (AC-42.4): se une sólo con el código de la mesa, sin llave."""
    _poner(monkeypatch, "si")
    restaurante = await sesion.get(Restaurante, ceiba["restaurante"].id)
    assert restaurante is not None
    restaurante.variante_entrada = "comoda"
    await sesion.commit()
    codigo = ceiba["siete"].codigo_publico
    await _unirse(cliente, codigo_mesa=codigo)
    assert await _conteo(sesion, ceiba) == (0, 0)
    respuesta = await _unirse(cliente, "aviso/1", codigo_mesa=codigo)
    assert token_de(respuesta)
    assert await _conteo(sesion, ceiba) == (1, 1)


@pytest.mark.ac("AC-49.11")
async def test_al_cambiarse_de_mesa_vale_lo_mismo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """«Cambiarme a esta mesa»: la llegada a la mesa nueva cuenta sólo si se enseñó el aviso."""
    _poner(monkeypatch, "si")
    siete = await llave_del_personal(sesion, ceiba["siete"])
    ocho = await llave_del_personal(sesion, ceiba["ocho"])
    ana = token_de(await _unirse(cliente, llave=siete.token))
    await _unirse(cliente, token=ana, llave=ocho.token, cambiarme=True)
    assert await _conteo(sesion, ceiba) == (0, 0)
    beto = token_de(await _unirse(cliente, "aviso/1", llave=siete.token))
    await _unirse(cliente, "aviso/1", token=beto, llave=ocho.token, cambiarme=True)
    assert await _conteo(sesion, ceiba) == (2, 2)


@pytest.mark.ac("AC-49.11")
async def test_reanudar_no_suma_a_quien_no_se_conto(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """El aviso que sale después, ya en la mesa, no cuenta su llegada hacia atrás."""
    _poner(monkeypatch, "si")
    llave = await llave_del_personal(sesion, ceiba["siete"])
    ana = token_de(await _unirse(cliente, llave=llave.token))
    await _unirse(cliente, "aviso/1", token=ana, codigo_mesa=ceiba["siete"].codigo_publico)
    assert await _conteo(sesion, ceiba) == (0, 0)


@pytest.mark.ac("AC-49.32")
async def test_no_contarse_no_cambia_quien_puede_entrar_por_la_red_del_local(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con el interruptor apagado el teléfono se une sin la cabecera (T-4.119). El tope de personas
    nuevas desde una misma red (AC-33.9) la cuenta igual: en las dos mesas entran las mismas y a la
    siguiente se le pide la llave. Sólo cambia la suma del día."""
    _poner(monkeypatch, "si")
    monkeypatch.setattr(settings, "TOPE_ENTRADAS_POR_RED", 2)
    restaurante = await sesion.get(Restaurante, ceiba["restaurante"].id)
    assert restaurante is not None
    restaurante.variante_entrada = "comoda"
    await sesion.commit()
    codigos = {m: ceiba[m].codigo_publico for m in ("ocho", "siete")}

    async def hasta_que_pide_llave(codigo: str, conteo: str | None) -> int:
        cabeceras = {SIN_LLAVE: "1", **via_borde(WIFI)}
        if conteo is not None:
            cabeceras["X-Carta-Conteo"] = conteo
        for entraron in range(8):
            r = await cliente.post(
                f"{P}/sesion/entrar", json={"codigo_mesa": codigo}, headers=cabeceras
            )
            cliente.cookies.clear()  # cada vuelta es otro teléfono
            if r.status_code != 200:
                assert r.json()["error"]["codigo"] == "LLAVE_NECESARIA", r.text
                return entraron
        raise AssertionError("el tope por red no cerró la ventana")

    apagado = await hasta_que_pide_llave(codigos["ocho"], None)
    assert await _conteo(sesion, ceiba) == (0, 0)
    encendido = await hasta_que_pide_llave(codigos["siete"], "aviso/1")
    assert apagado == encendido == 3  # quien abre la mesa no cuenta para el tope
    assert await _conteo(sesion, ceiba) == (3, 3)


async def _minutos(sesion: AsyncSession, respuesta: Response) -> int | None:
    return await sesion.scalar(
        select(MiembroSesion.minutos_menu).where(
            MiembroSesion.id == UUID(respuesta.json()["miembro"]["id"])
        )
    )


@pytest.mark.ac("AC-49.11")
@pytest.mark.parametrize(
    ("interruptor", "conteo", "minutos"),
    [("si", None, None), ("si", "aviso/0", None), ("si", "aviso/1", 6), (None, None, 6)],
)
async def test_los_minutos_que_miro_el_menu_se_guardan_solo_si_vio_el_aviso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    interruptor: str | None,
    conteo: str | None,
    minutos: int | None,
) -> None:
    """La app de la v0.3.0 en una pestaña abierta los manda sin haber enseñado nada."""
    _poner(monkeypatch, interruptor)
    llave = await llave_del_personal(sesion, ceiba["siete"])
    assert (
        await _minutos(sesion, await _unirse(cliente, conteo, llave=llave.token, minutos_menu=6))
        == minutos
    )


async def _guardado(sesion: AsyncSession) -> tuple[int, int, int]:
    """Todo lo que guardó la analítica: veces en las visitas, vistas de platillos y lotes."""
    veces = await sesion.scalar(
        select(
            func.coalesce(
                func.sum(
                    VisitaAnalitica.veces_menu
                    + VisitaAnalitica.veces_platillo
                    + VisitaAnalitica.veces_busqueda
                    + VisitaAnalitica.veces_filtro
                ),
                0,
            )
        )
    )
    vistas = await sesion.scalar(select(func.coalesce(func.sum(ConteoPlatilloDia.vistas), 0)))
    lotes = await sesion.scalar(select(func.count()).select_from(LoteAnalitica))
    return int(veces or 0), int(vistas or 0), int(lotes or 0)


async def _mandar_lote(
    cliente: AsyncClient, token: str, platillo: UUID, conteo: str | None, *, con_id: bool = True
) -> None:
    ahora = datetime.now(UTC).isoformat()
    cuerpo: dict[str, Any] = {
        "eventos": [
            {"tipo": "menu_view", "ocurrido_en": ahora},
            {"tipo": "dish_view", "platillo_id": str(platillo), "ocurrido_en": ahora},
        ]
    }
    if con_id:
        cuerpo["lote_id"] = str(uuid4())
    cabeceras = {**via_borde(WIFI), **con_token(token)}
    if conteo is not None:
        cabeceras["X-Carta-Conteo"] = conteo
    respuesta = await cliente.post(f"{P}/eventos", json=cuerpo, headers=cabeceras)
    assert (respuesta.status_code, respuesta.content) == (202, b""), respuesta.text


@pytest.mark.ac("AC-49.11")
@pytest.mark.parametrize("conteo", [None, "aviso/", "aviso/0", "si", "x" * 3000])
async def test_publicados_y_sin_el_aviso_su_uso_del_menu_no_se_guarda(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    conteo: str | None,
) -> None:
    """202 como siempre, y ni visita, ni platillo, ni lote. En cuanto lo ve, el mismo platillo cuenta:
    aquella vez no gastó su minuto."""
    _poner(monkeypatch, "si")
    platillo = await crear_platillo(sesion, ceiba["restaurante"], nombre="Mole negro")
    llave = await llave_del_personal(sesion, ceiba["siete"])
    respuesta = await _unirse(cliente, conteo, llave=llave.token)
    ana = token_de(respuesta)
    caplog.clear()
    await _mandar_lote(cliente, ana, platillo.id, conteo)
    await _mandar_lote(cliente, ana, platillo.id, conteo, con_id=False)  # el JS de antes de T-4.28
    assert await _guardado(sesion) == (0, 0, 0)
    assert respuesta.json()["miembro"]["id"] not in caplog.text  # ni se anota a quién
    await _mandar_lote(cliente, ana, platillo.id, "aviso/1")
    assert await _guardado(sesion) == (2, 1, 1)


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("conteo", [None, "aviso/1", "cualquier cosa"])
async def test_sin_publicar_el_uso_del_menu_se_guarda_como_siempre(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    conteo: str | None,
) -> None:
    platillo = await crear_platillo(sesion, ceiba["restaurante"], nombre="Mole negro")
    llave = await llave_del_personal(sesion, ceiba["siete"])
    ana = token_de(await _unirse(cliente, llave=llave.token))
    await _mandar_lote(cliente, ana, platillo.id, conteo)
    assert await _guardado(sesion) == (2, 1, 1)
