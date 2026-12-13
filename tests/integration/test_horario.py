"""T-3.19: el dueño configura horario, zona y ajuste «fuera de horario» (US-38; AC-38.7).

La evaluación al escanear es de T-3.10 (`test_horario_entrada.py`); aquí se prueba que lo que
guarda `PATCH /admin/restaurantes/{rid}` es lo que `entrar` lee en el siguiente escaneo.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import COOKIE_SOLICITUD
from app.db.models import Restaurante
from app.services import entrada
from tests.conftest import Fabrica
from tests.entrada_pruebas import escanear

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
    cliente: AsyncClient,
    fabrica_restaurante: Fabrica,
    restaurante: Restaurante,
    sesion: AsyncSession,
) -> None:
    ajeno = await fabrica_restaurante()
    antes = (dict(ajeno.horarios), ajeno.zona_horaria, ajeno.fuera_de_horario)
    respuesta = await _patch(
        cliente,
        ajeno,
        {
            "horario": {
                "horario": NOCHE,
                "zona_horaria": "Europe/Madrid",
                "fuera_de_horario": "rechazar",
            }
        },
    )
    assert respuesta.status_code == 404
    assert (await cliente.get(f"{A}/restaurantes/{ajeno.id}")).status_code == 404
    await sesion.refresh(ajeno)
    assert (dict(ajeno.horarios), ajeno.zona_horaria, ajeno.fuera_de_horario) == antes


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


# ---------------------------------------------------------------------------
# Ronda de revisión (A1, B1, B3)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-38.4")
@pytest.mark.parametrize(
    "dias",
    [{}, {"lun": []}, {"lun": [], "mar": []}],
)
async def test_un_horario_activo_sin_ningun_dia_con_tramo_es_422(
    cliente: AsyncClient, restaurante: Restaurante, sesion: AsyncSession, dias: dict[str, Any]
) -> None:
    """A1: «con horario» sin día abierto dejaría el QR cerrado para siempre."""
    antes = dict(restaurante.horarios)
    respuesta = await _patch(cliente, restaurante, {"horario": {"horario": {"dias": dias}}})
    assert respuesta.status_code == 422, respuesta.text
    assert any("horario" in e["campo"] for e in respuesta.json()["error"]["detalles"]["errores"])
    await sesion.refresh(restaurante)
    assert dict(restaurante.horarios) == antes


@pytest.mark.parametrize("zona", ["localtime", "Factory", "posixrules", ""])
async def test_una_zona_que_no_es_un_lugar_es_422(
    cliente: AsyncClient, restaurante: Restaurante, zona: str
) -> None:
    """B1: `localtime` es la zona del contenedor, no la del restaurante."""
    respuesta = await _patch(cliente, restaurante, {"horario": {"zona_horaria": zona}})
    assert respuesta.status_code == 422, respuesta.text


@pytest.mark.parametrize("zona", ["UTC", "Etc/GMT+5", "America/Cancun"])
async def test_utc_y_las_zonas_con_offset_siguen_valiendo(
    cliente: AsyncClient, restaurante: Restaurante, zona: str
) -> None:
    respuesta = await _patch(cliente, restaurante, {"horario": {"zona_horaria": zona}})
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["horario"]["zona_horaria"] == zona


async def test_lo_guardado_lleva_version_y_solo_dias_abiertos(
    cliente: AsyncClient, restaurante: Restaurante, sesion: AsyncSession
) -> None:
    await _patch(
        cliente,
        restaurante,
        {
            "horario": {
                "horario": {"dias": {"lun": [{"abre": "13:00", "cierra": "23:00"}], "mar": []}}
            }
        },
    )
    await sesion.refresh(restaurante)
    assert restaurante.horarios == {
        "version": 1,
        "dias": {"lun": [{"abre": "13:00", "cierra": "23:00"}]},
    }


async def test_horarios_ilegibles_en_la_base_se_muestran_sin_horario(
    cliente: AsyncClient, restaurante: Restaurante, sesion: AsyncSession
) -> None:
    restaurante.horarios = {"basura": 1}
    await sesion.flush()
    respuesta = await cliente.get(f"{A}/restaurantes/{restaurante.id}")
    assert respuesta.status_code == 200
    assert respuesta.json()["horario"]["horario"] is None


def _cerrado_ahora() -> dict[str, Any]:
    """Un horario que abre dentro de 2 h y cierra dentro de 3 h en CDMX, todos los días."""
    local = datetime.now(CDMX)
    abre, cierra = local + timedelta(hours=2), local + timedelta(hours=3)
    tramo = [{"abre": abre.strftime("%H:%M"), "cierra": cierra.strftime("%H:%M")}]
    return {"dias": {d: tramo for d in ("lun", "mar", "mie", "jue", "vie", "sab", "dom")}}


@pytest.mark.ac("AC-38.7")
async def test_guardar_con_el_patch_y_entrar_por_la_ruta_sin_refrescar(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_mesa: Fabrica
) -> None:
    """AC-38.7 de punta a punta: sin `refresh` ni llamada directa al servicio, nada esconde
    una memoria intermedia entre lo que guarda el dueño y lo que lee el escaneo."""
    codigo = (await fabrica_mesa(restaurante, numero=3)).codigo_publico
    sin_horario = await escanear(cliente, codigo, alias="Ana")
    assert sin_horario.status_code == 200, sin_horario.text  # sin horario admite siempre

    # Otra mesa libre: con el horario cerrado y «pedir aprobación», una solicitud (202).
    otra = (await fabrica_mesa(restaurante, numero=4)).codigo_publico
    await _patch(cliente, restaurante, {"horario": {"horario": _cerrado_ahora()}})
    pide = await escanear(cliente, otra, alias="Luis")
    assert pide.status_code == 202, pide.text
    assert pide.json()["motivo"] == "fuera_de_horario"

    # Con «rechazar», el siguiente escaneo (otra mesa libre) ya no deja solicitud: 403.
    libre = (await fabrica_mesa(restaurante, numero=5)).codigo_publico
    await _patch(cliente, restaurante, {"horario": {"fuera_de_horario": "rechazar"}})
    rechaza = await escanear(cliente, libre, alias="Eva")
    assert rechaza.status_code == 403, rechaza.text
    assert rechaza.json()["error"]["codigo"] == "RESTAURANTE_CERRADO"
    assert COOKIE_SOLICITUD not in rechaza.headers.get("set-cookie", "")

    # Y quitar el horario lo abre de inmediato.
    await _patch(cliente, restaurante, {"horario": {"horario": None}})
    abierto = await escanear(cliente, libre, alias="Eva")
    assert abierto.status_code == 200, abierto.text


@pytest.mark.parametrize(
    "horario",
    [
        {"dias": {"vie": [{"abre": "18:00", "cierra": "23:00", "cierre": "02:00"}]}},
        {"dias": {"vie": [{"abre": "18:00", "cierra": "23:00"}]}, "fechas_especiales": []},
    ],
)
async def test_un_campo_de_mas_dentro_del_horario_es_422(
    cliente: AsyncClient, restaurante: Restaurante, sesion: AsyncSession, horario: dict[str, Any]
) -> None:
    """M2: `Horario` y `Tramo` anidados también rechazan lo desconocido al escribir."""
    antes = dict(restaurante.horarios)
    respuesta = await _patch(cliente, restaurante, {"horario": {"horario": horario}})
    assert respuesta.status_code == 422, respuesta.text
    await sesion.refresh(restaurante)
    assert dict(restaurante.horarios) == antes


async def test_la_lectura_tolera_campos_de_una_version_posterior(
    cliente: AsyncClient, restaurante: Restaurante, sesion: AsyncSession
) -> None:
    """M2: tras un rollback, lo que guardó una versión posterior sigue leyéndose."""
    restaurante.horarios = {
        "version": 1,
        "dias": {"vie": [{"abre": "18:00", "cierra": "02:00", "nota": "x"}]},
        "fechas_especiales": [],
    }
    await sesion.flush()
    respuesta = await cliente.get(f"{A}/restaurantes/{restaurante.id}")
    assert respuesta.status_code == 200
    assert respuesta.json()["horario"]["horario"]["dias"] == {"vie": [NOCHE["dias"]["vie"][0]]}
    assert entrada.en_horario(
        restaurante.horarios, "America/Mexico_City", datetime(2026, 12, 5, 7, 30, tzinfo=UTC)
    )


@pytest.mark.parametrize(
    "zona",
    ["America/Chihuahua", "America/Ciudad_Juarez", "America/Ojinaga", "America/Matamoros"],
)
async def test_las_zonas_de_la_frontera_norte_valen(
    cliente: AsyncClient, restaurante: Restaurante, zona: str
) -> None:
    """M1: la frontera norte sigue el horario de verano de EE. UU."""
    respuesta = await _patch(cliente, restaurante, {"horario": {"zona_horaria": zona}})
    assert respuesta.status_code == 200, respuesta.text
