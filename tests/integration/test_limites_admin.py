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

from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import limites as limites_admin
from app.api.publico.limites import VentanaMovil
from app.core.config import settings
from app.db.models import OperadorRestaurante, Restaurante, Usuario
from app.services import importaciones
from tests import fabricas
from tests.auth_pruebas import cabecera_de
from tests.invitado_pruebas import con_token, entrar
from tests.unit.test_importacion import LLAVE_DE_PRUEBA

A = "/api/v1/admin"
P = "/api/v1/p"


def test_los_valores_del_plan() -> None:
    assert limites_admin.LIMITE_POR_IP == 600  # 04_API_Spec §1.5
    assert limites_admin.LIMITE_ESCRITURAS_POR_OPERADOR == 60  # 04_API_Spec §1.5
    assert limites_admin.LIMITE_PIN_POR_OPERADOR == 10  # [supuesto] nota de T-1.6
    assert settings.CUOTA_IMPORTACIONES_DIA == 10  # [supuesto] nota de T-1.9
    assert settings.MAX_RESTAURANTES_POR_CUENTA == 3  # [supuesto] T-4.1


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
    cliente: AsyncClient, cabecera_operador: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con o sin token, lectura o escritura, también una ruta que no existe: todo cuenta en la
    IP (`ip_de_peticion`)."""
    monkeypatch.setattr(limites_admin, "por_ip", VentanaMovil(3))
    assert (await cliente.get(f"{A}/restaurantes")).status_code == 401
    assert (await cliente.get(f"{A}/no-existe", headers=cabecera_operador)).status_code == 404
    assert (await cliente.get(f"{A}/restaurantes", headers=cabecera_operador)).status_code == 200
    limitada = await cliente.get(f"{A}/restaurantes", headers=cabecera_operador)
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


# ---------------------------------------------------------------------------
# Cuota diaria de importaciones
# ---------------------------------------------------------------------------


@pytest.fixture
def con_llave(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", SecretStr(LLAVE_DE_PRUEBA))


async def _importaciones(
    sesion: AsyncSession, restaurante: Restaurante, usuario: Usuario, cuantas: int, hace: str
) -> None:
    for _ in range(cuantas):
        importacion = await fabricas.crear_importacion(
            sesion, restaurante, usuario, estado="fallido", error_mensaje="no"
        )
        await sesion.execute(
            text(
                f"UPDATE importacion_menu SET creado_en = now() - interval '{hace}' WHERE id = :i"
            ),
            {"i": importacion.id},
        )
    await sesion.commit()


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
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    # Las de hace más de 24 h no cuentan; las de la ventana sí, en cualquier estado.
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


async def test_la_cuota_se_vuelve_a_contar_bajo_el_candado(
    sesion: AsyncSession,
    operador: OperadorRestaurante,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`exigir_cupo` (la que repite `crear_importacion` con el restaurante bloqueado) cuenta la
    cuota: una subida que llegó a leer su cuerpo mientras otra se creaba no se cuela."""
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 2)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    await importaciones.exigir_cupo(sesion, restaurante.id)
    await _importaciones(sesion, restaurante, usuario, 2, "1 minute")
    with pytest.raises(importaciones.ErrorCarta) as error:
        await importaciones.exigir_cupo(sesion, restaurante.id)
    assert error.value.codigo == "CUOTA_DE_IMPORTACIONES"
    assert error.value.http == 429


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
