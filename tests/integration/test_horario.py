"""T-3.19: el dueño configura horario, zona y ajuste «fuera de horario» (US-38; AC-38.7).

La evaluación al escanear es de T-3.10 (`test_horario_entrada.py`); aquí se prueba que lo que
guarda `PATCH /admin/restaurantes/{rid}` es lo que `entrar` lee en el siguiente escaneo.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.db.models import Restaurante
from app.services import entrada
from tests.conftest import Fabrica

A = "/api/v1/admin"
CDMX = ZoneInfo("America/Mexico_City")
NOCHE = {"version": 1, "dias": {"vie": [{"abre": "18:00", "cierra": "02:00"}]}}


@pytest.fixture(autouse=True)
def _con_token_del_operador(cliente: AsyncClient, cabecera_operador: dict[str, str]) -> None:
    cliente.headers.update(cabecera_operador)


async def _patch(cliente: AsyncClient, restaurante: Restaurante, cuerpo: dict[str, Any]) -> Any:
    return await cliente.patch(f"{A}/restaurantes/{restaurante.id}", json=cuerpo)


@pytest.mark.ac("AC-38.5", "AC-38.7")
async def test_un_horario_de_18_a_02_en_mexico_se_guarda_y_se_lee_igual(
    cliente: AsyncClient, restaurante: Restaurante
) -> None:
    respuesta = await _patch(
        cliente,
        restaurante,
        {"horario": {"horario": NOCHE, "zona_horaria": "America/Mexico_City"}},
    )
    assert respuesta.status_code == 200, respuesta.text
    esperado = {
        "horario": NOCHE,
        "zona_horaria": "America/Mexico_City",
        "fuera_de_horario": "pedir_aprobacion",
    }
    assert respuesta.json()["horario"] == esperado
    leido = await cliente.get(f"{A}/restaurantes/{restaurante.id}")
    assert leido.json()["horario"] == esperado
    lista = await cliente.get(f"{A}/restaurantes")
    assert lista.json()[0]["horario"] == esperado


@pytest.mark.ac("AC-38.4")
async def test_un_restaurante_nuevo_no_tiene_horario_y_null_lo_borra(
    cliente: AsyncClient, restaurante: Restaurante
) -> None:
    inicial = (await cliente.get(f"{A}/restaurantes/{restaurante.id}")).json()["horario"]
    assert inicial["horario"] is None
    await _patch(cliente, restaurante, {"horario": {"horario": NOCHE}})
    borrado = await _patch(cliente, restaurante, {"horario": {"horario": None}})
    assert borrado.status_code == 200
    assert borrado.json()["horario"]["horario"] is None


@pytest.mark.ac("AC-38.7")
async def test_el_patch_es_parcial_y_un_dia_sin_tramos_queda_cerrado(
    cliente: AsyncClient, restaurante: Restaurante, sesion: AsyncSession
) -> None:
    await _patch(
        cliente,
        restaurante,
        {
            "horario": {
                "horario": {"dias": {"lun": [{"abre": "13:00", "cierra": "23:00"}], "mar": []}},
                "fuera_de_horario": "rechazar",
            }
        },
    )
    sin_tocar = await _patch(cliente, restaurante, {"nombre": "Otro nombre"})
    horario = sin_tocar.json()["horario"]
    assert horario["fuera_de_horario"] == "rechazar"
    assert horario["horario"]["dias"] == {"lun": [{"abre": "13:00", "cierra": "23:00"}]}
    assert horario["horario"]["version"] == 1
    solo_zona = await _patch(cliente, restaurante, {"horario": {"zona_horaria": "Europe/Madrid"}})
    assert solo_zona.json()["horario"]["fuera_de_horario"] == "rechazar"
    assert solo_zona.json()["horario"]["zona_horaria"] == "Europe/Madrid"
    await sesion.refresh(restaurante)
    assert restaurante.horarios["dias"] == {"lun": [{"abre": "13:00", "cierra": "23:00"}]}


@pytest.mark.parametrize(
    "horario",
    [
        {"zona_horaria": "Marte/Olympus"},
        {"zona_horaria": None},
        {"fuera_de_horario": "ignorar"},
        {"fuera_de_horario": None},
        {"horario": {"dias": {"lun": [{"abre": "25:00", "cierra": "02:00"}]}}},
        {"horario": {"dias": {"lun": [{"abre": "10:00", "cierra": "10:00"}]}}},
        {"horario": {"dias": {"hoy": [{"abre": "10:00", "cierra": "11:00"}]}}},
        {"horario": {"dias": {"lun": [{"abre": "10:00", "cierra": "11:00"}] * 5}}},
        {"horario": {"version": 2, "dias": {}}},
        {"extra": 1},
    ],
)
async def test_lo_invalido_es_422_y_no_cambia_nada(
    cliente: AsyncClient, restaurante: Restaurante, horario: dict[str, Any]
) -> None:
    antes = (await cliente.get(f"{A}/restaurantes/{restaurante.id}")).json()
    respuesta = await _patch(cliente, restaurante, {"horario": horario})
    assert respuesta.status_code == 422, respuesta.text
    assert (await cliente.get(f"{A}/restaurantes/{restaurante.id}")).json() == antes
    assert (await _patch(cliente, restaurante, {"horario": None})).status_code == 422


async def test_otro_restaurante_da_404(
    cliente: AsyncClient, fabrica_restaurante: Fabrica, restaurante: Restaurante
) -> None:
    ajeno = await fabrica_restaurante()
    respuesta = await _patch(cliente, ajeno, {"horario": {"zona_horaria": "Europe/Madrid"}})
    assert respuesta.status_code == 404


async def test_el_restaurante_id_no_entra_por_el_cuerpo(
    cliente: AsyncClient, restaurante: Restaurante
) -> None:
    respuesta = await _patch(
        cliente, restaurante, {"horario": {"restaurante_id": str(restaurante.id)}}
    )
    assert respuesta.status_code == 422


@pytest.mark.ac("AC-38.7")
async def test_el_cambio_aplica_en_el_siguiente_escaneo(
    cliente: AsyncClient,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    sesion: AsyncSession,
) -> None:
    codigo = (await fabrica_mesa(restaurante, numero=3)).codigo_publico
    domingo_20 = datetime(2026, 12, 6, 20, 0, tzinfo=CDMX).astimezone(UTC)
    sabado_01_30 = datetime(2026, 12, 5, 1, 30, tzinfo=CDMX).astimezone(UTC)  # tramo del viernes

    # Sin horario se admite siempre (AC-38.4).
    assert isinstance(await entrada.entrar(sesion, codigo, ahora=domingo_20), entrada.Entrada)

    # El dueño guarda el horario; el siguiente escaneo, fuera de él, deja una solicitud.
    await _patch(cliente, restaurante, {"horario": {"horario": NOCHE}})
    await sesion.refresh(restaurante)
    pendiente = await entrada.entrar(sesion, codigo, ahora=domingo_20, alias="Luis")
    assert isinstance(pendiente, entrada.Pendiente)

    # Con «rechazar», el siguiente escaneo ya no deja solicitud: 403 cerrado.
    await _patch(cliente, restaurante, {"horario": {"fuera_de_horario": "rechazar"}})
    await sesion.refresh(restaurante)
    with pytest.raises(ErrorCarta) as error:
        await entrada.entrar(sesion, codigo, ahora=domingo_20, alias="Eva")
    assert error.value.codigo == "RESTAURANTE_CERRADO"

    # Dentro del tramo de madrugada del viernes (AC-38.5) entra normal.
    dentro = await entrada.entrar(sesion, codigo, ahora=sabado_01_30, alias="Eva")
    assert isinstance(dentro, entrada.Entrada)
