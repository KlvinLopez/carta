"""T-3.10: la espera de una solicitud de entrada (`GET /p/solicitud`, F3-4, ADR-018 punto 10).

Luis pidió entrar a la mesa 7 con la entrada cerrada. Su teléfono tiene la cookie
`carta_solicitud` (sólo ids, sin alias) y pregunta con `ETag`; aprobada por el personal (aquí,
por el servicio), la siguiente lectura le entrega la cookie de invitado y ya es miembro, sin
volver a escanear.

**Desde T-4.22** (Spec 004, tarjeta A14) `entrar` ya no crea solicitudes ni lee esa cookie: la
solicitud la escribe la fábrica y la cookie se firma aquí, como la dejaba un escaneo. Se fueron
las pruebas de volver a escanear con la cookie (recuperar la misma, resucitarla, la de otra
mesa, la regla de una mesa a la vez con el pase de una aprobada): ese camino ya no existe. Lo
que queda (la espera, aprobar y rechazar) lo retira T-4.26.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import jwt
import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico import limites
from app.core.config import settings
from app.core.seguridad import (
    COOKIE_INVITADO,
    PaseSolicitud,
    emitir_token_solicitud,
    verificar_token_invitado,
)
from app.db.models import Mesa, MiembroSesion, Restaurante
from app.services import entrada
from tests.entrada_pruebas import (
    autor_personal,
    cookies,
    escanear,
    valor_de,
)
from tests.fabricas import crear_solicitud
from tests.invitado_pruebas import P
from tests.invitado_pruebas import estado as leer_estado


@pytest.fixture
async def luis(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_personal: Any,
) -> dict[str, Any]:
    """Ana abrió la mesa 7, la entrada está cerrada y Luis pidió entrar."""
    restaurante = await fabrica_restaurante(nombre="La Ceiba")
    mesa = await fabrica_mesa(restaurante, numero=7)
    otra = await fabrica_mesa(restaurante, numero=8)
    persona = await fabrica_personal(restaurante)
    ana = await escanear(cliente, mesa.codigo_publico)
    token_ana = valor_de(ana, COOKIE_INVITADO)
    assert token_ana
    sesion_id = verificar_token_invitado(token_ana).sesion_id
    datos = {
        "restaurante_id": restaurante.id,
        "slug": restaurante.slug,
        "mesa_id": mesa.id,
        "codigo": mesa.codigo_publico,
        "otra_mesa_id": otra.id,
        "otra": otra.codigo_publico,
        "personal_id": persona.id,
        "sesion_id": sesion_id,
        "ana": token_ana,
    }
    await entrada.cambiar_entrada(
        sesion, restaurante.id, sesion_id, True, autor_personal(datos["personal_id"])
    )
    solicitud = await crear_solicitud(sesion, mesa.id, restaurante.id, sesion_id=sesion_id)
    datos["cookie"] = emitir_token_solicitud(
        PaseSolicitud(solicitud.id, mesa.id), solicitud.vence_en
    )
    datos["solicitud_id"] = solicitud.id
    return datos


async def _leer(cliente: AsyncClient, cookie: str | None, **cabeceras: str) -> Any:
    return await cliente.get(f"{P}/solicitud", headers={**cookies(solicitud=cookie), **cabeceras})


async def test_la_cookie_de_la_solicitud_solo_lleva_ids(luis: dict[str, Any]) -> None:
    carga = jwt.decode(
        luis["cookie"], settings.SECRET_KEY, algorithms=["HS256"], audience="carta:solicitud"
    )
    assert set(carga) == {"iss", "aud", "sub", "mid", "iat", "exp"}
    assert carga["sub"] == str(luis["solicitud_id"]) and carga["mid"] == str(luis["mesa_id"])
    assert "Luis" not in luis["cookie"]


@pytest.mark.ac("AC-33.3")
async def test_pendiente_responde_con_etag_y_304(
    cliente: AsyncClient, luis: dict[str, Any]
) -> None:
    respuesta = await _leer(cliente, luis["cookie"])
    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["estado"] == "pendiente"
    assert (cuerpo["alias"], cuerpo["mesa_numero"]) == ("Luis", 7)
    assert cuerpo["restaurante_nombre"] == "La Ceiba"
    assert cuerpo["restaurante_slug"] == luis["slug"]
    assert respuesta.headers["cache-control"] == "private, no-store"
    assert valor_de(respuesta, COOKIE_INVITADO) is None
    etag = respuesta.headers["etag"]
    igual = await _leer(cliente, luis["cookie"], **{"If-None-Match": etag})
    assert igual.status_code == 304
    assert igual.headers["etag"] == etag


@pytest.mark.ac("AC-33.3")
async def test_aprobada_la_siguiente_lectura_entrega_la_cookie_y_es_miembro(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    antes = (await _leer(cliente, luis["cookie"])).headers["etag"]
    await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    respuesta = await _leer(cliente, luis["cookie"], **{"If-None-Match": antes})
    assert respuesta.status_code == 200
    assert respuesta.json()["estado"] == "aprobada"
    token = valor_de(respuesta, COOKIE_INVITADO)
    assert token
    invitado = verificar_token_invitado(token)
    assert invitado.sesion_id == luis["sesion_id"]
    miembro = await sesion.get(MiembroSesion, invitado.miembro_id)
    assert miembro is not None and miembro.alias == "Luis"
    foto = await leer_estado(cliente, token)
    assert foto.status_code == 200
    assert foto.json()["yo"] == str(invitado.miembro_id)
    assert foto.json()["total_miembros"] == 2
    # Con el mismo ETag (304) también vuelve la cookie: pudo perderse con el 200.
    repetida = await _leer(cliente, luis["cookie"], **{"If-None-Match": respuesta.headers["etag"]})
    assert repetida.status_code == 304
    assert valor_de(repetida, COOKIE_INVITADO)


@pytest.mark.ac("AC-33.3")
async def test_rechazada_ve_el_mensaje_neutro_sin_cookie(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    await entrada.rechazar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    respuesta = await _leer(cliente, luis["cookie"])
    assert respuesta.json()["estado"] == "rechazada"
    assert valor_de(respuesta, COOKIE_INVITADO) is None


@pytest.mark.ac("AC-33.3")
async def test_a_los_diez_minutos_se_ve_vencida(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    hace_once = datetime.now(UTC) - timedelta(minutes=11)
    vieja = await crear_solicitud(
        sesion,
        luis["mesa_id"],
        luis["restaurante_id"],
        sesion_id=luis["sesion_id"],
        alias="Memo",
        creada_en=hace_once,
        vence_en=hace_once + timedelta(minutes=10),
    )
    cookie = emitir_token_solicitud(PaseSolicitud(vieja.id, luis["mesa_id"]), vieja.vence_en)
    respuesta = await _leer(cliente, cookie)
    assert respuesta.status_code == 200
    assert respuesta.json()["estado"] == "vencida"


@pytest.mark.ac("AC-33.3")
async def test_sin_cookie_o_con_la_de_otra_solicitud_es_404(
    cliente: AsyncClient, luis: dict[str, Any]
) -> None:
    sin = await _leer(cliente, None)
    assert sin.status_code == 404
    assert sin.json()["error"]["codigo"] == "SOLICITUD_NO_ENCONTRADA"
    vence = datetime.now(UTC) + timedelta(minutes=10)
    ajena = emitir_token_solicitud(PaseSolicitud(luis["solicitud_id"], luis["otra_mesa_id"]), vence)
    otra = await _leer(cliente, ajena)
    assert otra.status_code == 404
    inventada = emitir_token_solicitud(PaseSolicitud(UUID(int=7), luis["mesa_id"]), vence)
    assert (await _leer(cliente, inventada)).status_code == 404
    # El pase de invitado de Ana no es un pase de solicitud.
    assert (await _leer(cliente, luis["ana"])).status_code == 404
    assert (await _leer(cliente, luis["cookie"] + "x")).status_code == 404


async def test_preguntar_cuenta_en_el_limite_de_tasa_del_comensal(
    cliente: AsyncClient, luis: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(limites, "por_ip", limites.VentanaMovil(2))
    assert (await _leer(cliente, luis["cookie"])).status_code == 200
    assert (await _leer(cliente, luis["cookie"])).status_code == 200
    tercera = await _leer(cliente, luis["cookie"])
    assert tercera.status_code == 429
    assert "retry-after" in tercera.headers


# ---------------------------------------------------------------------------
# Ronda de revisión (C2, C7, C10)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.2")
@pytest.mark.parametrize("que", ["mesa", "restaurante"])
async def test_con_la_mesa_o_el_restaurante_dados_de_baja_la_solicitud_es_404(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any], que: str
) -> None:
    if que == "mesa":
        await sesion.execute(update(Mesa).where(Mesa.id == luis["mesa_id"]).values(activa=False))
    else:
        await sesion.execute(
            update(Restaurante).where(Restaurante.id == luis["restaurante_id"]).values(activo=False)
        )
    await sesion.commit()
    r = await cliente.get(f"{P}/solicitud", headers=cookies(solicitud=luis["cookie"]))
    assert r.status_code == 404
