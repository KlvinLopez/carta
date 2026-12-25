"""T-4.1: frenos contra el abuso del operador y guarda de origen del comensal.

- Límite de `/admin/**` (04_API_Spec §1.5): 600 por minuto por IP para todo, 60 escrituras por
  minuto por operador con un token **verificado**, contado antes de leer el cuerpo.
- Altas de personal y cambios de PIN: 10 por minuto por operador [supuesto] (nota de T-1.6).
- Cuota diaria de importaciones por restaurante (`CUOTA_IMPORTACIONES_DIA`, nota de T-1.9).
- Tope de restaurantes por cuenta (`MAX_RESTAURANTES_POR_CUENTA`, nota de T-1.2).
- Guarda de origen de las escrituras del comensal (decisión de Calvin del 16 de diciembre).

Los límites se acortan con `monkeypatch` sobre las ventanas del módulo; los valores de
producción se fijan con literales en `test_los_valores_del_plan`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.api.admin import limites as limites_admin
from app.api.admin import subidas
from app.api.publico.limites import VentanaMovil
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db.models import (
    ImportacionMenu,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.main import app
from app.services import importaciones, operadores
from app.services.assets import AlmacenLocal
from tests import borde, fabricas
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de
from tests.borrado_pruebas import borrado_fisico
from tests.integration.test_cuerpo_comensal import _crudo
from tests.integration.test_fotos import Cuerpo
from tests.integration.test_importaciones import PDF_LA_CEIBA
from tests.invitado_pruebas import con_token, entrar
from tests.unit.test_importacion import LLAVE_DE_PRUEBA

A = "/api/v1/admin"
P = "/api/v1/p"


def test_los_valores_del_plan() -> None:
    assert limites_admin.LIMITE_POR_IP == 600  # 04_API_Spec §1.5
    assert limites_admin.LIMITE_ESCRITURAS_POR_OPERADOR == 60  # 04_API_Spec §1.5
    assert limites_admin.LIMITE_PIN_POR_OPERADOR == 10  # [supuesto] nota de T-1.6
    assert limites_admin.LIMITE_CARTA_POR_OPERADOR == 10  # [supuesto] revisión de T-4.47
    assert limites_admin.LIMITE_PASES_POR_OPERADOR == 10  # [supuesto] T-4.64
    assert settings.CUOTA_IMPORTACIONES_DIA == 10  # [supuesto] nota de T-1.9
    assert settings.MAX_RESTAURANTES_POR_CUENTA == 3  # [supuesto] T-4.1
    assert settings.CUOTA_IMPORTACIONES_CUENTA_DIA == 10  # [supuesto] revisión E1
    assert settings.UMBRAL_CORRIDAS_DIA == 200  # [supuesto] revisión E1, sólo avisa
    # Las ventanas de verdad nacen con esos límites (revisión A6): cablear otro número falla.
    assert limites_admin.por_ip.limite == 600
    assert limites_admin.escrituras_por_operador.limite == 60
    assert limites_admin.pin_por_operador.limite == 10
    assert limites_admin.carta_por_operador.limite == 10
    assert limites_admin.pases_por_operador.limite == 10
    for ventana in (
        limites_admin.por_ip,
        limites_admin.escrituras_por_operador,
        limites_admin.pin_por_operador,
        limites_admin.carta_por_operador,
        limites_admin.pases_por_operador,
    ):
        assert ventana.ventana == 60.0


# ---------------------------------------------------------------------------
# Límite de /admin
# ---------------------------------------------------------------------------


async def test_escrituras_por_operador_antes_de_leer_el_cuerpo(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(limites_admin, "escrituras_por_operador", VentanaMovil(2))
    ruta = f"{A}/restaurantes/{restaurante.id}"
    for _ in range(2):
        assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 200
    # Las lecturas no cuentan en el cubo del operador.
    assert (await cliente.get(ruta, headers=cabecera_operador)).status_code == 200

    leido = False

    async def cuerpo() -> AsyncIterator[bytes]:
        nonlocal leido
        leido = True
        yield b"{}"

    limitada = await cliente.patch(ruta, content=cuerpo(), headers=cabecera_operador)
    assert limitada.status_code == 429
    assert limitada.json()["error"]["codigo"] == "DEMASIADAS_PETICIONES"
    assert 1 <= int(limitada.headers["retry-after"]) <= 60
    assert not leido  # 429 sin leer un byte del cuerpo


async def test_el_cubo_es_del_operador_verificado(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Un token falso con el `uid` de otro no gasta su cubo; otro operador tiene el suyo."""
    monkeypatch.setattr(limites_admin, "escrituras_por_operador", VentanaMovil(1))
    ruta = f"{A}/restaurantes/{restaurante.id}"
    uid = cabecera_operador["Authorization"].removeprefix("Bearer prueba:").split(":")[0]
    for _ in range(3):
        falso = await cliente.patch(ruta, json={}, headers={"Authorization": f"Bearer {uid}"})
        assert falso.status_code == 401
    assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 200
    assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 429

    b = await fabricas.crear_restaurante(sesion)
    dueno_b = await fabricas.crear_operador(sesion, b)
    usuario_b = await sesion.get(Usuario, dueno_b.usuario_id)
    assert usuario_b is not None
    cabecera_b = cabecera_de(usuario_b.firebase_uid)
    respuesta = await cliente.patch(f"{A}/restaurantes/{b.id}", json={}, headers=cabecera_b)
    assert respuesta.status_code == 200


async def test_techo_por_ip_para_todo_admin(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Escrituras y lecturas sin token válido, también una ruta que no existe, cuentan en la IP
    (`ip_de_peticion`); las lecturas con token válido no (revisión F3)."""
    monkeypatch.setattr(limites_admin, "por_ip", VentanaMovil(3))
    for _ in range(5):  # lecturas con token: no gastan la IP
        respuesta = await cliente.get(f"{A}/restaurantes", headers=cabecera_operador)
        assert respuesta.status_code == 200
    assert (await cliente.get(f"{A}/restaurantes")).status_code == 401
    assert (await cliente.get(f"{A}/no-existe")).status_code == 404
    ruta = f"{A}/restaurantes/{restaurante.id}"
    assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 200
    limitada = await cliente.get(f"{A}/restaurantes")
    assert limitada.status_code == 429
    # El comensal y el personal no comparten este cubo.
    assert (await cliente.get(f"{P}/menu/no-existe")).status_code == 404


async def test_cambios_de_pin_por_operador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(limites_admin, "pin_por_operador", VentanaMovil(2))
    persona = await fabricas.crear_personal(sesion, restaurante)
    ruta = f"{A}/personal/{persona.id}/pin"
    assert (
        await cliente.post(ruta, json={"pin": "4321"}, headers=cabecera_operador)
    ).status_code == 204
    alta = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/personal",
        json={"nombre": "Nueva", "pin": "5678"},
        headers=cabecera_operador,
    )
    assert alta.status_code == 201, alta.text
    limitada = await cliente.post(ruta, json={"pin": "1111"}, headers=cabecera_operador)
    assert limitada.status_code == 429
    assert "retry-after" in limitada.headers
    # Editar a la persona (sin hash) no cuenta en este cubo.
    editar = await cliente.patch(
        f"{A}/personal/{persona.id}", json={"nombre": "Otra"}, headers=cabecera_operador
    )
    assert editar.status_code == 200


@pytest.mark.parametrize("metodo", ["POST", "PUT", "PATCH", "DELETE", "GET"])
async def test_cada_metodo_que_escribe_cuenta_en_el_operador(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
    metodo: str,
) -> None:
    """Revisión A6: cualquier `POST`, `PUT`, `PATCH` o `DELETE` sobre una ruta de `/admin` (sea
    cual sea su respuesta, también un 405) gasta el cubo del operador; un `GET` no."""
    monkeypatch.setattr(limites_admin, "escrituras_por_operador", VentanaMovil(1))
    ruta = f"{A}/restaurantes/{restaurante.id}"
    await cliente.request(
        metodo, ruta, headers=cabecera_operador, json={} if metodo != "GET" else None
    )
    siguiente = await cliente.patch(ruta, json={}, headers=cabecera_operador)
    assert siguiente.status_code == (200 if metodo == "GET" else 429), siguiente.text


async def test_el_cubo_por_ip_sale_de_ip_de_peticion(
    cliente: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Revisión A6: con la cabecera del borde, dos `CF-Connecting-IP` distintas tienen cubos
    distintos; sin ella todo cae en el cubo `DIRECTO` (nunca `request.client.host`)."""
    borde.activar(monkeypatch)
    monkeypatch.setattr(limites_admin, "por_ip", VentanaMovil(1))
    ruta = f"{A}/restaurantes"
    assert (await cliente.get(ruta, headers=borde.via_borde("203.0.113.1"))).status_code == 401
    assert (await cliente.get(ruta, headers=borde.via_borde("203.0.113.2"))).status_code == 401
    assert (await cliente.get(ruta, headers=borde.via_borde("203.0.113.1"))).status_code == 429
    directa = {"CF-Connecting-IP": "203.0.113.9"}  # sin la cabecera del borde no cuenta
    assert (await cliente.get(ruta, headers=directa)).status_code == 401
    assert (await cliente.get(ruta, headers={"CF-Connecting-IP": "203.0.113.8"})).status_code == 429


async def test_un_429_del_operador_no_gasta_la_ip(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revisión B1: los dos cubos se comprueban antes de anotar en ninguno."""
    monkeypatch.setattr(limites_admin, "escrituras_por_operador", VentanaMovil(1))
    monkeypatch.setattr(limites_admin, "por_ip", VentanaMovil(3))
    ruta = f"{A}/restaurantes/{restaurante.id}"
    assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 200
    for _ in range(3):
        assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 429
    # La IP sólo gastó 1 de 3: dos lecturas más sin token caben (401, no 429).
    for _ in range(2):
        assert (await cliente.get(ruta)).status_code == 401
    assert (await cliente.get(ruta)).status_code == 429


async def test_el_token_se_verifica_una_sola_vez(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revisión B5: el middleware guarda la identidad verificada y la dependencia la reusa."""
    llamadas = 0
    verificar = VERIFICADOR_DE_PRUEBA.verificar

    async def contando(token: str) -> Any:
        nonlocal llamadas
        llamadas += 1
        return await verificar(token)

    monkeypatch.setattr(VERIFICADOR_DE_PRUEBA, "verificar", contando)
    ruta = f"{A}/restaurantes/{restaurante.id}"
    assert (await cliente.patch(ruta, json={}, headers=cabecera_operador)).status_code == 200
    assert llamadas == 1
    assert (await cliente.get(ruta, headers=cabecera_operador)).status_code == 200
    assert llamadas == 2  # una lectura no pasa por el cubo del operador: la verifica la ruta


async def test_los_enlaces_de_usar_este_telefono_se_cuentan_por_operador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-4.64: pasado el límite no se crea otro enlace, y el que ya tenía sigue valiendo."""
    monkeypatch.setattr(limites_admin, "pases_por_operador", VentanaMovil(1))
    ruta = f"{A}/restaurantes/{restaurante.id}/aparatos/pase"
    assert (await cliente.post(ruta, headers=cabecera_operador)).status_code == 201
    tope = await cliente.post(ruta, headers=cabecera_operador)
    assert (tope.status_code, tope.json()["error"]["codigo"]) == (429, "DEMASIADAS_PETICIONES")
    assert int(tope.headers["retry-after"]) >= 1
    vivos = "SELECT count(*) FROM pase_aparato WHERE restaurante_id = :r AND vence_en > now()"
    assert await sesion.scalar(text(vivos), {"r": restaurante.id}) == 1
    b = await fabricas.crear_restaurante(sesion)
    dueno_b = await fabricas.crear_operador(sesion, b)
    usuario_b = await sesion.get(Usuario, dueno_b.usuario_id)
    assert usuario_b is not None
    otro = await cliente.post(
        f"{A}/restaurantes/{b.id}/aparatos/pase", headers=cabecera_de(usuario_b.firebase_uid)
    )
    assert otro.status_code == 201


async def test_el_limite_de_pin_es_por_operador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(limites_admin, "pin_por_operador", VentanaMovil(1))
    persona = await fabricas.crear_personal(sesion, restaurante)
    ruta = f"{A}/personal/{persona.id}/pin"
    assert (
        await cliente.post(ruta, json={"pin": "4321"}, headers=cabecera_operador)
    ).status_code == 204
    assert (
        await cliente.post(ruta, json={"pin": "4321"}, headers=cabecera_operador)
    ).status_code == 429
    b = await fabricas.crear_restaurante(sesion)
    dueno_b = await fabricas.crear_operador(sesion, b)
    usuario_b = await sesion.get(Usuario, dueno_b.usuario_id)
    assert usuario_b is not None
    persona_b = await fabricas.crear_personal(sesion, b)
    otro = await cliente.post(
        f"{A}/personal/{persona_b.id}/pin",
        json={"pin": "4321"},
        headers=cabecera_de(usuario_b.firebase_uid),
    )
    assert otro.status_code == 204


# ---------------------------------------------------------------------------
# Cuota diaria de importaciones
# ---------------------------------------------------------------------------


@pytest.fixture
def con_llave(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", SecretStr(LLAVE_DE_PRUEBA))


async def _importaciones(
    sesion: AsyncSession,
    restaurante: Restaurante,
    usuario: Usuario,
    cuantas: int,
    hace: str,
    *,
    estado: str = "fallido",
    intentos: int = 1,
) -> list[ImportacionMenu]:
    """`cuantas` importaciones creadas hace `hace`, con `intentos` corridas que llegaron a la
    API (0: falló antes de llamarla, `api_no_disponible`)."""
    hechas = []
    for _ in range(cuantas):
        importacion = await fabricas.crear_importacion(
            sesion,
            restaurante,
            usuario,
            estado=estado,
            intentos=intentos,
            error_mensaje="no" if estado == "fallido" else None,
        )
        await sesion.execute(
            text(
                f"UPDATE importacion_menu SET creado_en = now() - interval '{hace}' WHERE id = :i"
            ),
            {"i": importacion.id},
        )
        hechas.append(importacion)
    await sesion.commit()
    return hechas


async def _usuario(sesion: AsyncSession, operador: OperadorRestaurante) -> Usuario:
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return usuario


async def test_cuota_diaria_de_importaciones(
    cliente: AsyncClient,
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    con_llave: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 3)
    usuario = await _usuario(sesion, operador)
    # Las de hace más de 24 h no cuentan; las corridas de la ventana sí, en cualquier estado.
    await _importaciones(sesion, restaurante, usuario, 5, "25 hours")
    await _importaciones(sesion, restaurante, usuario, 3, "2 hours")

    leido = False

    async def cuerpo() -> AsyncIterator[bytes]:
        nonlocal leido
        leido = True
        yield b"--limite--\r\n"

    respuesta = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        content=cuerpo(),
        headers={**cabecera_operador, "Content-Type": "multipart/form-data; boundary=limite"},
    )
    assert respuesta.status_code == 429, respuesta.text
    error = respuesta.json()["error"]
    assert error["codigo"] == "CUOTA_DE_IMPORTACIONES"
    assert error["detalles"] == {"cuota_diaria": 3}
    # Hasta que vence la más vieja de la ventana: ≈ 22 h.
    espera = int(respuesta.headers["retry-after"])
    assert timedelta(hours=21) < timedelta(seconds=espera) <= timedelta(hours=22, seconds=5)
    assert not leido  # antes de leer el cuerpo


async def test_cuentan_corridas_no_filas(
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revisión A7: una corrida que falló sin llegar a la API (`intentos` devuelto) no cuenta;
    una importación con 2 corridas cuenta 2; una `pendiente` cuenta la que va a correr."""
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 3)
    usuario = await _usuario(sesion, operador)
    await _importaciones(sesion, restaurante, usuario, 5, "1 hour", intentos=0)
    await importaciones.exigir_cupo(sesion, restaurante.id)  # 0 corridas: pasa
    await _importaciones(sesion, restaurante, usuario, 1, "1 hour", intentos=2)
    await importaciones.exigir_cupo(sesion, restaurante.id)  # 2 + 1 nueva = 3: pasa
    await _importaciones(sesion, restaurante, usuario, 1, "1 hour", estado="pendiente", intentos=0)
    with pytest.raises(ErrorCarta) as error:  # 2 + 1 pendiente + 1 nueva = 4
        await importaciones.exigir_cupo(sesion, restaurante.id)
    assert (error.value.codigo, error.value.http) == ("CUOTA_DE_IMPORTACIONES", 429)


async def test_otro_restaurante_no_cuenta_en_la_cuota(
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 1)
    otro = await fabricas.crear_restaurante(sesion)
    await _importaciones(sesion, otro, await _usuario(sesion, operador), 3, "1 hour")
    await importaciones.exigir_cupo(sesion, restaurante.id)


async def test_el_umbral_del_servidor_avisa_y_no_corta(
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Revisión E1: pasado el umbral del servidor sale un `log.error` con un código fijo y la
    subida sigue (un corte global dejaba a todos sin alta por 24 h)."""
    usuario = await _usuario(sesion, operador)
    ya = await sesion.scalar(
        select(importaciones._corridas_en_la_ventana()).where(importaciones._en_la_ventana())
    )
    monkeypatch.setattr(settings, "UMBRAL_CORRIDAS_DIA", int(ya or 0) + 2)
    for _ in range(2):
        otro = await fabricas.crear_restaurante(sesion)
        await _importaciones(sesion, otro, usuario, 1, "1 hour")
    with caplog.at_level(logging.ERROR, logger="carta.importaciones"):
        await importaciones.exigir_cupo(sesion, restaurante.id)  # no corta
    assert any("CORRIDAS_DEL_SERVIDOR_ALTAS" in r.getMessage() for r in caplog.records)


async def _cuenta_con_restaurantes(sesion: AsyncSession, cuantos: int) -> list[Restaurante]:
    dueno = await fabricas.crear_usuario(sesion)
    restaurantes = []
    for _ in range(cuantos):
        r = await fabricas.crear_restaurante(sesion)
        await fabricas.crear_operador(sesion, r, usuario=dueno)
        restaurantes.append(r)
    return restaurantes


async def test_una_cuenta_con_tres_restaurantes_no_pasa_de_su_cuota(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Revisión E1: la cuota de la cuenta suma sus restaurantes (crear tres no la triplica)."""
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 10)
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_CUENTA_DIA", 10)
    a, b, c = await _cuenta_con_restaurantes(sesion, 3)
    solicitante = await fabricas.crear_usuario(sesion)
    await _importaciones(sesion, a, solicitante, 4, "1 hour")
    await _importaciones(sesion, b, solicitante, 4, "1 hour")
    await importaciones.exigir_cupo(sesion, c.id)  # 8 + 1 = 9: pasa
    await _importaciones(sesion, c, solicitante, 1, "1 hour")
    await importaciones.exigir_cupo(sesion, c.id)  # 9 + 1 = 10: pasa
    await _importaciones(sesion, c, solicitante, 1, "1 hour")
    for r in (a, b, c):  # 10 + 1 = 11: ninguno de sus restaurantes, aunque c lleve sólo 2
        with pytest.raises(ErrorCarta) as error:
            await importaciones.exigir_cupo(sesion, r.id)
        assert (error.value.codigo, error.value.http) == ("CUOTA_DE_IMPORTACIONES", 429)
        assert error.value.detalles == {"cuota_diaria": 10}


async def test_cuentas_al_limite_no_frenan_a_una_cuenta_limpia(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_CUENTA_DIA", 3)
    solicitante = await fabricas.crear_usuario(sesion)
    for _ in range(4):
        (r,) = await _cuenta_con_restaurantes(sesion, 1)
        await _importaciones(sesion, r, solicitante, 3, "1 hour")
        with pytest.raises(ErrorCarta):
            await importaciones.exigir_cupo(sesion, r.id)
    (limpio,) = await _cuenta_con_restaurantes(sesion, 1)
    await importaciones.exigir_cupo(sesion, limpio.id)


async def test_reintentar_cuenta_en_la_cuota(
    cliente: AsyncClient,
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    con_llave: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 2)
    usuario = await _usuario(sesion, operador)
    fallida, _ = await _importaciones(sesion, restaurante, usuario, 2, "1 hour")
    ruta = f"{A}/restaurantes/{restaurante.id}/importaciones/{fallida.id}/reintentar"
    limitada = await cliente.post(ruta, headers=cabecera_operador)
    assert limitada.status_code == 429, limitada.text
    assert limitada.json()["error"]["codigo"] == "CUOTA_DE_IMPORTACIONES"
    await sesion.refresh(fallida)
    assert fallida.estado.value == "fallido"  # nada cambió
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 3)
    assert (await cliente.post(ruta, headers=cabecera_operador)).status_code == 202


async def test_crear_importacion_recuenta_bajo_el_candado_y_borra_el_archivo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    almacen: AlmacenLocal,
    con_llave: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con la cuota en 1, otra subida se crea mientras ésta lee su cuerpo: el recuento bajo el
    candado da 429 y el archivo que ya se guardó se borra (revisión B4)."""
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 1)
    usuario = await _usuario(sesion, operador)
    leer = subidas.leer_archivo

    async def leer_mientras_otra_entra(*args: Any) -> bytes:
        await _importaciones(sesion, restaurante, usuario, 1, "1 second", estado="pendiente")
        return await leer(*args)

    monkeypatch.setattr(subidas, "leer_archivo", leer_mientras_otra_entra)
    respuesta = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        files={"archivo": ("carta.pdf", PDF_LA_CEIBA, "application/pdf")},
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 429, respuesta.text
    privado = almacen.raiz / "privado"
    assert not privado.exists() or not any(p.is_file() for p in privado.rglob("*"))


# ---------------------------------------------------------------------------
# Tope de restaurantes por cuenta
# ---------------------------------------------------------------------------


async def test_tope_de_restaurantes_por_cuenta(
    cliente: AsyncClient, sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "MAX_RESTAURANTES_POR_CUENTA", 2)
    cabecera = cabecera_de("uid-tope")
    for n in range(2):
        alta = await cliente.post(
            f"{A}/restaurantes", json={"nombre": f"Uno {n}"}, headers=cabecera
        )
        assert alta.status_code == 201, alta.text
    # Dar uno de baja no abre cupo: cuentan todos los que creó.
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": alta.json()["id"]}
    )
    await sesion.commit()
    tercera = await cliente.post(f"{A}/restaurantes", json={"nombre": "Tres"}, headers=cabecera)
    assert tercera.status_code == 409
    assert tercera.json()["error"]["codigo"] == "TOPE_DE_RESTAURANTES"
    assert tercera.json()["error"]["detalles"] == {"maximo": 2}
    usuario_id = await sesion.scalar(select(Usuario.id).where(Usuario.firebase_uid == "uid-tope"))
    creados = await sesion.scalar(
        select(func.count())
        .select_from(OperadorRestaurante)
        .where(OperadorRestaurante.usuario_id == usuario_id)
    )
    assert creados == 2
    # Otra cuenta tiene su propio cupo.
    otra = await cliente.post(
        f"{A}/restaurantes", json={"nombre": "De otra"}, headers=cabecera_de("uid-otra")
    )
    assert otra.status_code == 201


async def test_un_gerente_de_restaurantes_ajenos_aun_crea_el_suyo(
    cliente: AsyncClient, sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El tope cuenta los restaurantes que la cuenta **creó** (`propietario`), no aquellos en
    los que otro dueño la hizo gerente."""
    monkeypatch.setattr(settings, "MAX_RESTAURANTES_POR_CUENTA", 1)
    usuario = await fabricas.crear_usuario(sesion, firebase_uid="uid-gerente")
    for _ in range(3):
        ajeno = await fabricas.crear_restaurante(sesion)
        await fabricas.crear_operador(sesion, ajeno, usuario=usuario, rol=RolOperador.gerente)
    alta = await cliente.post(
        f"{A}/restaurantes", json={"nombre": "El mío"}, headers=cabecera_de("uid-gerente")
    )
    assert alta.status_code == 201, alta.text


async def _esperando_candado(fabrica: async_sessionmaker[AsyncSession], cuantos: int) -> None:
    async with fabrica() as s:
        for _ in range(500):
            esperando = await s.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            if esperando >= cuantos:
                return
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("las altas nunca esperaron el candado del usuario")


async def test_dos_altas_simultaneas_con_el_tope_en_uno(
    motor_pruebas: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dos conexiones reales: una tercera retiene la fila del `usuario`, las dos altas esperan
    su candado y, al soltarlo, una crea y la otra recibe 409. Sin el `FOR UPDATE` del usuario
    ninguna esperaría y las dos contarían cero."""
    monkeypatch.setattr(settings, "MAX_RESTAURANTES_POR_CUENTA", 1)
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    uid = f"carrera-tope-{uuid4().hex[:8]}"
    async with fabrica() as s:
        usuario = Usuario(firebase_uid=uid, provider="google")
        s.add(usuario)
        await s.commit()
        usuario_id = usuario.id
    creados: list[UUID] = []
    try:
        async with fabrica() as retiene:
            await retiene.execute(
                select(Usuario.id).where(Usuario.id == usuario_id).with_for_update()
            )

            async def alta(nombre: str) -> Any:
                async with fabrica() as s:
                    propio = await s.get(Usuario, usuario_id)
                    assert propio is not None
                    return await operadores.crear_restaurante(s, propio, {"nombre": nombre})

            tareas = [asyncio.create_task(alta(n)) for n in ("Uno", "Dos")]
            await _esperando_candado(fabrica, 2)
            await retiene.rollback()
            resultados = await asyncio.gather(*tareas, return_exceptions=True)
        exitos = [r for r in resultados if isinstance(r, Restaurante)]
        errores = [r for r in resultados if isinstance(r, ErrorCarta)]
        creados = [r.id for r in exitos]
        assert len(exitos) == 1 and len(errores) == 1, resultados
        assert errores[0].codigo == "TOPE_DE_RESTAURANTES"
        async with fabrica() as s:
            propietarios = await s.scalar(
                select(func.count())
                .select_from(OperadorRestaurante)
                .where(OperadorRestaurante.usuario_id == usuario_id)
            )
        assert propietarios == 1
    finally:
        async with fabrica() as s:
            async with borrado_fisico(s):
                for rid in creados:
                    await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": usuario_id})
            await s.commit()


# ---------------------------------------------------------------------------
# Guarda de origen del comensal
# ---------------------------------------------------------------------------

ESCRITURAS_SIN_CUERPO = [
    "/llamar-mesero",
    "/orden/confirmar",
    "/orden/no-voy-a-pedir",
    "/orden/deshacer",
    "/mesa/salir",
    "/cuenta/ya-pague",
]


@pytest.mark.parametrize("ruta", ESCRITURAS_SIN_CUERPO)
@pytest.mark.parametrize(
    "cabeceras",
    [
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},  # otro subdominio: `SameSite=Lax` no lo frena
        {"Origin": "https://otro.ejemplo"},
        {"Origin": "null"},
    ],
    ids=["cross-site", "same-site", "otro-origen", "origen-nulo"],
)
async def test_escritura_de_otro_origen_es_403(
    cliente: AsyncClient,
    sesion: AsyncSession,
    mesa: Any,
    ruta: str,
    cabeceras: dict[str, str],
) -> None:
    _, token = await entrar(cliente, mesa.codigo_publico)
    assert token is not None
    respuesta = await cliente.post(f"{P}{ruta}", headers={**con_token(token), **cabeceras})
    assert respuesta.status_code == 403, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "ORIGEN_NO_PERMITIDO"
    # Nada cambió: ninguna llamada al mesero, la orden sigue sin confirmar.
    llamadas = await sesion.scalar(text("SELECT count(*) FROM llamada_mesero"))
    assert llamadas == 0


async def test_el_telefono_del_propio_origen_pasa(cliente: AsyncClient, mesa: Any) -> None:
    """Lo que manda el navegador desde la PWA (`fetch` del propio origen) pasa; también sin
    esas cabeceras (clientes viejos). Las lecturas no se miran."""
    _, token = await entrar(cliente, mesa.codigo_publico)
    assert token is not None
    propio = {
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Origin": f"http://{settings.DOMINIO}",
    }
    llamada = await cliente.post(f"{P}/llamar-mesero", headers={**con_token(token), **propio})
    assert llamada.status_code in (200, 201), llamada.text
    sin_nada = await cliente.post(f"{P}/orden/deshacer", headers=con_token(token))
    assert sin_nada.status_code != 403, sin_nada.text
    lectura = await cliente.get(
        f"{P}/sesion", headers={**con_token(token), "Sec-Fetch-Site": "cross-site"}
    )
    assert lectura.status_code == 200


async def test_entrar_tambien_mira_el_origen(cliente: AsyncClient, mesa: Any) -> None:
    respuesta = await cliente.post(
        f"{P}/sesion/entrar",
        json={"codigo_mesa": mesa.codigo_publico},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert respuesta.status_code == 403
    assert respuesta.json()["error"]["codigo"] == "ORIGEN_NO_PERMITIDO"


ESCRITURAS_P = [
    (metodo.upper(), ruta)
    for ruta, operaciones in app.openapi()["paths"].items()
    if ruta.startswith(P + "/")
    for metodo in operaciones
    if metodo in ("post", "put", "patch", "delete")
]


def test_las_escrituras_del_comensal_estan_todas() -> None:
    """Revisión A6: si una escritura sale del contrato (o cambia de método) esto lo dice."""
    # T-4.22 suma `mesa/ver` y `mesa/agregar`; T-4.23, «No lo conozco»; T-4.52, `tomar-cuenta`.
    assert len(ESCRITURAS_P) == 18, ESCRITURAS_P
    assert {m for m, _ in ESCRITURAS_P} == {"POST", "PUT", "PATCH", "DELETE"}


@pytest.mark.parametrize(
    ("metodo", "ruta"), ESCRITURAS_P, ids=[f"{m} {r}" for m, r in ESCRITURAS_P]
)
async def test_toda_escritura_del_comensal_mira_el_origen(
    cliente: AsyncClient, metodo: str, ruta: str
) -> None:
    """Toda escritura de `/p` del contrato, con `Sec-Fetch-Site: cross-site`: 403 antes de
    autenticar y de leer el cuerpo."""
    url = re.sub(r"\{[^}]+\}", str(uuid4()), ruta)
    respuesta = await cliente.request(
        metodo, url, json={}, headers={"Sec-Fetch-Site": "cross-site"}
    )
    assert respuesta.status_code == 403, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "ORIGEN_NO_PERMITIDO"


# ---------------------------------------------------------------------------
# Segunda vuelta (E3, E4, E6)
# ---------------------------------------------------------------------------


async def test_con_la_ip_llena_no_se_verifica_ningun_token(
    cliente: AsyncClient,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revisión E3: la IP se mira antes de verificar la firma."""
    monkeypatch.setattr(limites_admin, "por_ip", VentanaMovil(1))
    ruta = f"{A}/restaurantes/{restaurante.id}"
    assert (await cliente.get(ruta)).status_code == 401  # llena la IP
    llamadas = 0
    verificar = VERIFICADOR_DE_PRUEBA.verificar

    async def contando(token: str) -> Any:
        nonlocal llamadas
        llamadas += 1
        return await verificar(token)

    monkeypatch.setattr(VERIFICADOR_DE_PRUEBA, "verificar", contando)
    for _ in range(3):
        limitada = await cliente.patch(ruta, json={}, headers=cabecera_operador)
        assert limitada.status_code == 429
    assert llamadas == 0


async def test_confirmar_sin_token_es_401_sin_leer_el_cuerpo(
    cliente: AsyncClient, restaurante: Restaurante
) -> None:
    """Revisión E4: confirmar lee hasta 2 MB antes de las dependencias; sin token, el 401 va
    antes de leer un solo trozo (también con un token que no vale)."""
    ruta = f"{A}/restaurantes/{restaurante.id}/importaciones/{uuid4()}/confirmar"
    for cabeceras in (
        {},
        {"authorization": "Bearer no-vale"},
    ):
        cuerpo = Cuerpo([b"x" * (512 * 1024)] * 4)
        estado, respuesta = await _crudo(
            "POST",
            ruta,
            {
                "content-type": "application/json",
                "content-length": str(2 * 1024 * 1024),
                **cabeceras,
            },
            cuerpo,
        )
        assert estado == 401, respuesta
        assert respuesta["error"]["codigo"] == "SIN_CREDENCIAL"
        assert cuerpo.pedidos == 0


async def test_la_dependencia_vuelve_a_verificar_si_el_token_es_otro() -> None:
    """Revisión E6: la identidad guardada por el límite sólo se reusa con el **mismo** token."""
    from fastapi.security import HTTPAuthorizationCredentials
    from starlette.requests import Request

    from app.api.admin.dependencias import identidad_firebase
    from tests.auth_pruebas import token_de

    request = Request({"type": "http", "headers": [], "state": {}})
    guardada = await VERIFICADOR_DE_PRUEBA.verificar(token_de("uid-guardado"))
    request.state.identidad_firebase = (token_de("uid-guardado"), guardada)
    credenciales = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token_de("uid-otro"))
    identidad = await identidad_firebase(request, credenciales, VERIFICADOR_DE_PRUEBA)
    assert identidad.uid == "uid-otro"
    mismo = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token_de("uid-guardado"))
    assert await identidad_firebase(request, mismo, VERIFICADOR_DE_PRUEBA) is guardada


async def test_el_panel_en_vivo_no_llena_el_cubo_de_la_ip(
    cliente: AsyncClient, cabecera_operador: dict[str, str], restaurante: Restaurante
) -> None:
    """Revisión F3, con los límites reales: 700 lecturas de Pedidos en vivo en un minuto con un
    token válido desde una IP no dan 429; 700 sin token, sí (a partir de la 601)."""
    ruta = f"{A}/restaurantes/{restaurante.id}/mesas-vivo"
    for _ in range(700):
        respuesta = await cliente.get(ruta, headers=cabecera_operador)
        assert respuesta.status_code == 200, respuesta.text
    estados = [(await cliente.get(ruta)).status_code for _ in range(700)]
    assert estados[:600] == [401] * 600
    assert set(estados[600:]) == {429}


# ---------------------------------------------------------------------------
# Revisión del PR (F1, F2)
# ---------------------------------------------------------------------------


async def _viejas_fallidas(
    sesion: AsyncSession, restaurante: Restaurante, usuario: Usuario, cuantas: int
) -> list[ImportacionMenu]:
    """Fallidas de hace dos días, sin corridas que cuenten: fuera de la ventana."""
    hechas = await _importaciones(sesion, restaurante, usuario, cuantas, "2 days", intentos=0)
    for importacion in hechas:
        await sesion.execute(
            text(
                "UPDATE importacion_menu SET iniciado_en = now() - interval '2 days' WHERE id = :i"
            ),
            {"i": importacion.id},
        )
    await sesion.commit()
    return hechas


async def test_reintentar_importaciones_viejas_cuenta_en_la_cuota(
    cliente: AsyncClient,
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    con_llave: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Revisión F1: una `pendiente` cuenta sea cual sea su fecha; reintentar importaciones de
    hace días no esquiva la cuota."""
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 3)
    monkeypatch.setattr(importaciones, "MAX_EN_CURSO", 100)
    viejas = await _viejas_fallidas(sesion, restaurante, await _usuario(sesion, operador), 5)
    estados = []
    for vieja in viejas:
        ruta = f"{A}/restaurantes/{restaurante.id}/importaciones/{vieja.id}/reintentar"
        estados.append((await cliente.post(ruta, headers=cabecera_operador)).status_code)
    assert estados == [202, 202, 202, 429, 429]


async def test_reintentar_respeta_el_cupo_de_en_curso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
    con_llave: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 100)
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_CUENTA_DIA", 100)
    viejas = await _viejas_fallidas(sesion, restaurante, await _usuario(sesion, operador), 4)
    respuestas = []
    for vieja in viejas:
        ruta = f"{A}/restaurantes/{restaurante.id}/importaciones/{vieja.id}/reintentar"
        respuestas.append(await cliente.post(ruta, headers=cabecera_operador))
    assert [r.status_code for r in respuestas] == [202, 202, 202, 409]
    assert respuestas[-1].json()["error"]["codigo"] == "IMPORTACION_EN_CURSO"


async def _dos_restaurantes_confirmados(
    fabrica: async_sessionmaker[AsyncSession],
) -> tuple[UUID, UUID, list[UUID]]:
    async with fabrica() as s:
        ids, usuarios = [], []
        for _ in range(2):
            r = await fabricas.crear_restaurante(s)
            o = await fabricas.crear_operador(s, r)
            ids.append(r.id)
            usuarios.append(o.usuario_id)
    return ids[0], ids[1], usuarios


async def _limpiar(
    fabrica: async_sessionmaker[AsyncSession], rids: list[UUID], uids: list[UUID]
) -> None:
    async with fabrica() as s:
        async with borrado_fisico(s):
            for rid in rids:
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
            for uid in uids:
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
        await s.commit()


async def test_un_restaurante_ocupado_no_frena_las_subidas_de_otro(
    motor_pruebas: AsyncEngine,
) -> None:
    """Revisión F2, con conexiones reales: la fila de A tomada por otra transacción (una
    confirmación larga) deja esperando a la subida de A, pero no a la de B (antes la de A
    esperaba con el candado del servidor en la mano)."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    a, b, usuarios = await _dos_restaurantes_confirmados(fabrica)
    espera_a: asyncio.Task[None] | None = None
    try:
        async with fabrica() as retiene, fabrica() as de_a, fabrica() as de_b:
            try:
                await retiene.execute(
                    select(Restaurante.id).where(Restaurante.id == a).with_for_update()
                )
                espera_a = asyncio.create_task(importaciones.bloquear_cuota(de_a, a))
                await _esperando_candado(fabrica, 1)
                await asyncio.wait_for(importaciones.bloquear_cuota(de_b, b), timeout=3)
                await de_b.rollback()
                assert not espera_a.done()
                await retiene.rollback()
                await asyncio.wait_for(espera_a, timeout=5)
            finally:
                # Si algo falla a medias, nada queda esperando ni con candados: si no, la
                # limpieza de abajo no borra y otras pruebas cuentan filas de más.
                await retiene.rollback()
                if espera_a is not None and not espera_a.done():
                    espera_a.cancel()
                    with contextlib.suppress(BaseException):
                        await espera_a
                await de_a.rollback()
                await de_b.rollback()
    finally:
        await _limpiar(fabrica, [a, b], usuarios)


async def test_un_restaurante_retenido_da_503_en_vez_de_esperar_sin_plazo(
    motor_pruebas: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(importaciones, "PLAZO_CANDADO_CUOTA", "200ms")
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    a, b, usuarios = await _dos_restaurantes_confirmados(fabrica)
    try:
        async with fabrica() as retiene, fabrica() as de_a:
            await retiene.execute(
                select(Restaurante.id).where(Restaurante.id == a).with_for_update()
            )
            with pytest.raises(ErrorCarta) as error:
                await importaciones.bloquear_cuota(de_a, a)
            assert (error.value.codigo, error.value.http) == ("SERVICIO_OCUPADO", 503)
            await retiene.rollback()
    finally:
        await _limpiar(fabrica, [a, b], usuarios)
