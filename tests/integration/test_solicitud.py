"""T-3.10: la espera de una solicitud de entrada (`GET /p/solicitud`, F3-4, ADR-018 punto 10).

Luis pidió entrar a la mesa 7 con la entrada cerrada. Su teléfono tiene la cookie
`carta_solicitud` (sólo ids, sin alias) y pregunta con `ETag`; aprobada por el personal (aquí,
por el servicio), la siguiente lectura le entrega la cookie de invitado y ya es miembro, sin
volver a escanear. Si vuelve a escanear dentro de los 10 min, recupera la misma solicitud.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import jwt
import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico import limites
from app.core.config import settings
from app.core.seguridad import (
    COOKIE_INVITADO,
    COOKIE_SOLICITUD,
    PaseSolicitud,
    emitir_token_solicitud,
    verificar_token_invitado,
)
from app.db.models import Mesa, MiembroSesion, Restaurante, SesionGrupal, SolicitudEntrada
from app.services import entrada
from tests.entrada_pruebas import (
    autor_personal,
    cookies,
    escanear,
    galleta,
    poner_estado_miembro,
    poner_estado_sesion,
    solicitudes_de,
    valor_de,
)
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
    respuesta = await escanear(cliente, datos["codigo"], alias="Luis")
    assert respuesta.status_code == 202
    datos["cookie"] = valor_de(respuesta, COOKIE_SOLICITUD)
    datos["respuesta"] = respuesta
    [solicitud] = await solicitudes_de(sesion, datos["mesa_id"])
    datos["solicitud_id"] = solicitud.id
    return datos


async def _leer(cliente: AsyncClient, cookie: str | None, **cabeceras: str) -> Any:
    return await cliente.get(f"{P}/solicitud", headers={**cookies(solicitud=cookie), **cabeceras})


@pytest.mark.ac("AC-33.2")
async def test_la_cookie_de_la_solicitud_solo_lleva_ids(luis: dict[str, Any]) -> None:
    g = galleta(luis["respuesta"], COOKIE_SOLICITUD)
    assert g is not None
    atributos = g[COOKIE_SOLICITUD]
    assert atributos["httponly"] and atributos["secure"]
    assert atributos["samesite"].lower() == "lax"
    assert atributos["path"] == "/api/v1/p"
    # 10 min de la solicitud más el margen para recoger una aprobación tardía.
    assert 1100 <= int(atributos["max-age"]) <= 1200
    carga = jwt.decode(
        luis["cookie"], settings.SECRET_KEY, algorithms=["HS256"], audience="carta:solicitud"
    )
    assert set(carga) == {"iss", "aud", "sub", "mid", "iat", "exp"}
    assert carga["sub"] == str(luis["solicitud_id"]) and carga["mid"] == str(luis["mesa_id"])
    assert "Luis" not in luis["cookie"]


@pytest.mark.ac("AC-33.2", "AC-33.4")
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
    # Volver a escanear tras el rechazo pide otra vez (otra solicitud, con el tope de 5).
    otra = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert otra.json()["error"]["codigo"] == "SOLICITUD_NECESARIA"


@pytest.mark.ac("AC-33.4")
async def test_a_los_diez_minutos_se_ve_vencida(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    hace_once = datetime.now(UTC) - timedelta(minutes=11)
    vieja = await entrada.entrar(sesion, luis["codigo"], alias="Memo", ahora=hace_once)
    assert isinstance(vieja, entrada.Pendiente)
    cookie = emitir_token_solicitud(vieja.pase, vieja.solicitud.vence_en)
    respuesta = await _leer(cliente, cookie)
    assert respuesta.status_code == 200
    assert respuesta.json()["estado"] == "vencida"


@pytest.mark.ac("AC-33.2")
async def test_volver_a_escanear_dentro_de_los_diez_minutos_recupera_la_misma(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    otra_vez = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert otra_vez.status_code == 202
    assert otra_vez.json()["alias"] == "Luis"
    assert len(await solicitudes_de(sesion, luis["mesa_id"])) == 1
    # Tras aprobarla, volver a escanear con su cookie lo deja entrar como ese miembro.
    aprobada = await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    miembro_id = aprobada.miembro_id
    entra = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert entra.status_code == 200
    assert entra.json()["miembro"]["id"] == str(miembro_id)
    assert entra.json()["miembro"]["alias"] == "Luis"


@pytest.mark.ac("AC-33.2")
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
    # La cookie de la solicitud tampoco abre la mesa 8.
    ocho = await escanear(cliente, luis["otra"], solicitud=luis["cookie"])
    assert ocho.status_code == 200
    assert ocho.json()["miembro"]["rol"] == "host"


@pytest.mark.ac("AC-33.4")
async def test_preguntar_cuenta_en_el_limite_de_tasa_del_comensal(
    cliente: AsyncClient, luis: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(limites, "por_ip", limites.VentanaMovil(2))
    assert (await _leer(cliente, luis["cookie"])).status_code == 200
    assert (await _leer(cliente, luis["cookie"])).status_code == 200
    tercera = await _leer(cliente, luis["cookie"])
    assert tercera.status_code == 429
    assert "retry-after" in tercera.headers


@pytest.mark.ac("AC-34.1")
async def test_una_solicitud_aprobada_no_salta_la_regla_de_una_mesa_a_la_vez(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """Luis pidió la mesa 7 y, mientras esperaba, entró a la 8: con la aprobación no pasa a la 7
    sin dejar la 8."""
    en_ocho = valor_de(await escanear(cliente, luis["otra"]), COOKIE_INVITADO)
    await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    respuesta = await escanear(cliente, luis["codigo"], invitado=en_ocho, solicitud=luis["cookie"])
    assert respuesta.status_code == 409
    assert respuesta.json()["error"]["codigo"] == "YA_EN_OTRA_MESA"
    assert respuesta.json()["error"]["detalles"]["mesa_numero"] == 8


@pytest.mark.ac("AC-34.1")
async def test_con_el_pase_de_una_solicitud_aprobada_el_409_trae_el_codigo_pero_no_ofrece_acciones(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """T-4.16, G5: Luis tiene aprobada la 7 sin canjear (no tiene `carta_invitado`) y escanea la
    8. «Seguir en la mesa 7» canjea el pase al cargar; `salir` y llamar darían 401."""
    await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    respuesta = await escanear(cliente, luis["otra"], solicitud=luis["cookie"])
    assert respuesta.status_code == 409
    detalles = respuesta.json()["error"]["detalles"]
    assert detalles["mesa_numero"] == 7
    assert detalles["codigo_mesa"] == luis["codigo"]
    assert detalles["puede_cambiarse"] is False
    assert detalles["puede_llamar"] is False


@pytest.mark.ac("AC-34.1")
async def test_si_el_miembro_de_la_aprobada_ya_salio_no_hay_409_ni_codigo(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    await entrada.aprobar(
        sesion, luis["restaurante_id"], luis["solicitud_id"], autor_personal(luis["personal_id"])
    )
    miembro_id = await sesion.scalar(
        select(SolicitudEntrada.miembro_id).where(SolicitudEntrada.id == luis["solicitud_id"])
    )
    assert miembro_id is not None
    await poner_estado_miembro(sesion, miembro_id, "retirado")
    respuesta = await escanear(cliente, luis["otra"], solicitud=luis["cookie"])
    assert respuesta.status_code == 200
    assert luis["codigo"] not in respuesta.text


# ---------------------------------------------------------------------------
# Ronda de revisión (C2, C7, C10)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.2", "AC-34.1")
async def test_la_cookie_de_una_solicitud_de_otra_mesa_no_se_recupera_al_escanear(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """Luis pidió la mesa 7; con esa cookie escanea la 8 (libre, sin entrada cerrada): entra a
    la 8 como persona nueva, no se crea nada en la 8 y la de la 7 queda vencida (A5)."""
    otra = await escanear(cliente, luis["otra"], solicitud=luis["cookie"])
    assert otra.status_code == 200
    [de_la_siete] = await solicitudes_de(sesion, luis["mesa_id"])
    assert de_la_siete.vence_en <= datetime.now(UTC)
    assert await solicitudes_de(sesion, luis["otra_mesa_id"]) == []


@pytest.mark.ac("AC-33.2", "AC-33.4")
async def test_escanear_con_la_cookie_de_una_solicitud_vencida_no_la_resucita(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    await sesion.execute(
        update(SolicitudEntrada)
        .where(SolicitudEntrada.id == luis["solicitud_id"])
        .values(
            creada_en=datetime.now(UTC) - timedelta(minutes=11),
            vence_en=datetime.now(UTC) - timedelta(minutes=1),
        )
    )
    await sesion.commit()
    otra = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    # Sin alias no se crea otra: pide el nombre; la vencida no vuelve a ser la de Luis.
    assert otra.status_code == 409
    assert otra.json()["error"]["codigo"] == "SOLICITUD_NECESARIA"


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


# ---------------------------------------------------------------------------
# Micro-ronda del code-review (A3, AC-33.5): la solicitud sólo se recupera si hace falta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.5")
async def test_con_la_entrada_reabierta_volver_a_escanear_entra_directo(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    await entrada.cambiar_entrada(
        sesion,
        luis["restaurante_id"],
        luis["sesion_id"],
        False,
        autor_personal(luis["personal_id"]),
    )
    otra_vez = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert otra_vez.status_code == 200, otra_vez.json()
    token = valor_de(otra_vez, COOKIE_INVITADO)
    assert token and verificar_token_invitado(token).sesion_id == luis["sesion_id"]
    [solicitud] = await solicitudes_de(sesion, luis["mesa_id"])
    assert solicitud.estado == "pendiente" and solicitud.vence_en <= datetime.now(UTC)
    assert (await entrada.pendientes(sesion, luis["restaurante_id"])) == []


@pytest.mark.ac("AC-33.5")
async def test_si_su_sesion_se_cerro_y_otra_abrio_con_la_entrada_abierta_entra_a_la_nueva(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    await sesion.execute(
        update(SesionGrupal)
        .where(SesionGrupal.id == luis["sesion_id"])
        .values(estado="cerrada", fin=datetime.now(UTC))
    )
    await sesion.commit()
    otro_grupo = await escanear(cliente, luis["codigo"])
    nueva = verificar_token_invitado(valor_de(otro_grupo, COOKIE_INVITADO) or "").sesion_id
    otra_vez = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert otra_vez.status_code == 200, otra_vez.json()
    token = valor_de(otra_vez, COOKIE_INVITADO)
    assert token and verificar_token_invitado(token).sesion_id == nueva


@pytest.mark.ac("AC-33.2")
async def test_con_la_entrada_todavia_cerrada_recupera_la_misma_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    otra_vez = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert otra_vez.status_code == 202
    [solicitud] = await solicitudes_de(sesion, luis["mesa_id"])
    assert solicitud.id == luis["solicitud_id"] and solicitud.vence_en > datetime.now(UTC)


# ---------------------------------------------------------------------------
# Nano-ronda (B1, B2): la rama de «ya no hace falta» de A3
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.2", "AC-33.5")
async def test_si_su_sesion_se_cerro_y_la_nueva_tiene_la_entrada_cerrada_pide_de_nuevo(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """B1: S1 se cierra con la solicitud de Luis pendiente; abre S2 y cierra la entrada. Luis
    vuelve a escanear: una solicitud **nueva** para S2; la de S1 ya no está pendiente."""
    await sesion.execute(
        update(SesionGrupal)
        .where(SesionGrupal.id == luis["sesion_id"])
        .values(estado="cerrada", fin=datetime.now(UTC))
    )
    await sesion.commit()
    otro_grupo = await escanear(cliente, luis["codigo"])
    s2 = verificar_token_invitado(valor_de(otro_grupo, COOKIE_INVITADO) or "").sesion_id
    await entrada.cambiar_entrada(
        sesion, luis["restaurante_id"], s2, True, autor_personal(luis["personal_id"])
    )
    otra_vez = await escanear(cliente, luis["codigo"], alias="Luis", solicitud=luis["cookie"])
    assert otra_vez.status_code == 202, otra_vez.json()
    solicitudes = {s.id: s for s in await solicitudes_de(sesion, luis["mesa_id"])}
    vieja = solicitudes.pop(luis["solicitud_id"])
    [nueva] = solicitudes.values()
    assert nueva.sesion_id == s2 and nueva.estado == "pendiente"
    assert vieja.vence_en <= datetime.now(UTC)


@pytest.mark.ac("AC-29.5", "AC-33.5")
async def test_con_la_cuenta_cerrada_su_solicitud_pendiente_deja_de_valer(
    cliente: AsyncClient, sesion: AsyncSession, luis: dict[str, Any]
) -> None:
    """B2: con la solicitud pendiente y la entrada cerrada, la mesa pasa a «cuenta cerrada».
    Luis vuelve a escanear: el mismo rechazo que un recién llegado y su solicitud ya no está
    pendiente."""
    await poner_estado_sesion(sesion, luis["sesion_id"], "cuenta_cerrada")
    otra_vez = await escanear(cliente, luis["codigo"], solicitud=luis["cookie"])
    assert otra_vez.status_code == 409
    assert otra_vez.json()["error"]["codigo"] == "MESA_CERRANDO_CUENTA"
    [solicitud] = await solicitudes_de(sesion, luis["mesa_id"])
    assert solicitud.vence_en <= datetime.now(UTC)
    g = await cliente.get(f"{P}/solicitud", headers=cookies(solicitud=luis["cookie"]))
    assert g.json()["estado"] == "vencida"
