"""`X-Carta-Conteo` (T-4.114, AC-49.11, ADR-027 §4): con los textos legales publicados, quien se une
sin que le hayan enseñado el aviso entra igual y no se cuenta en `entrada_por_red`, ni en `unidos` ni
en `desde_el_local`. Con los textos sin publicar la cabecera no se mira y se cuenta como siempre.

Los datos de quien opera Carta son los inventados de `tests/textos_pruebas.py`."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import textos_legales
from app.core.config import settings
from app.db.models import EntradaPorRed, Restaurante
from app.services.analitica import hash_ip
from tests.aparato_pruebas import autorizar
from tests.borde import activar, via_borde
from tests.fabricas import crear_mesa, crear_restaurante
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
