"""T-3.11 · adenda de la ronda: todas las acciones de `app/api/operacion/mesa.py` con La Ceiba
real (mesa, sesión, comensales, ítem y solicitud de verdad).

- B3: una persona de otro restaurante recibe 404 en todas, y la base no cambia.
- B4 (nota de T-3.13 del brief): sin la fila del permiso, el mismo 404 que una ruta que no
  existe y la base intacta; con la fila en `true`, la petición llega al servicio (200 o su 409).
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion import mesa
from app.api.operacion.contrato import PERMISO_DE_ACCION
from tests.conftest import Fabrica
from tests.entrada_pruebas import solicitudes_de
from tests.fabricas import crear_solicitud
from tests.integration.test_auth_admin import rutas_api
from tests.integration.test_permisos_personal import _fijar, _ruta_inexistente, _sin_id
from tests.op_mesa_pruebas import OP, Ceiba, ceiba
from tests.personal_pruebas import cabecera_de

__all__ = ["ceiba"]

RUTAS_MESA = sorted(r.path for r in mesa.router.routes)  # type: ignore[attr-defined]
CON_PERMISO = [
    r for r in RUTAS_MESA if PERMISO_DE_ACCION.get(r) and r != "/mesas/{mesa_id}/liberar"
]


async def _mesa_7(ceiba: Ceiba, sesion: AsyncSession) -> dict[str, str]:
    """Ana y Beto con su ronda en la cocina (abierta), la entrada cerrada y Luis esperando."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto])
    cerrada = await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    assert cerrada.status_code == 200, cerrada.text
    await crear_solicitud(
        sesion, ceiba.mesa_id, ceiba.restaurante.id, sesion_id=ceiba.sesion_id(ana)
    )
    [solicitud] = await solicitudes_de(sesion, ceiba.mesa_id)
    [item] = await ceiba.items_de(ana)
    return {
        "mesa_id": str(ceiba.mesa_id),
        "miembro_id": ceiba.miembro(ana),
        "item_id": str(item.id),
        "solicitud_id": str(solicitud.id),
        "sesion_id": ceiba.sesion_id(ana),
        "beto": ceiba.miembro(beto),
    }


def _pedido(ruta: str, ids: dict[str, str]) -> tuple[str, dict[str, Any] | None]:
    url = OP + ruta.format(**ids)
    if ruta.startswith("/solicitudes/"):
        return url, None
    cuerpo: dict[str, Any] = {"sesion_id": ids["sesion_id"]}
    if ruta.endswith("/entrada"):
        cuerpo["cerrada"] = False
    if ruta.endswith("/pasar-cuenta"):
        cuerpo["destino_miembro_id"] = ids["beto"]
    return url, cuerpo


async def _foto(sesion: AsyncSession, ids: dict[str, str]) -> tuple[Any, ...]:
    """Lo que una acción sobre la mesa podría cambiar."""
    consultas = (
        "SELECT estado, entrada_cerrada, ultima_actividad_en FROM sesion_grupal WHERE id = :s",
        "SELECT array_agg(estado ORDER BY id) FROM miembro_sesion WHERE sesion_id = :s",
        "SELECT array_agg(i.estado ORDER BY i.id) FROM item_orden i "
        "JOIN orden_personal o ON o.id = i.orden_id WHERE o.sesion_id = :s",
        "SELECT array_agg(estado::text ORDER BY id) FROM comanda WHERE sesion_id = :s",
        "SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s",
        "SELECT count(*) FROM movimiento_cargo WHERE sesion_id = :s",
        "SELECT estado FROM solicitud_entrada WHERE id = :sol",
    )
    filas = []
    for consulta in consultas:
        resultado = await sesion.execute(
            text(consulta), {"s": ids["sesion_id"], "sol": ids["solicitud_id"]}
        )
        filas.append(tuple(resultado.one()))
    return tuple(filas)


def test_las_rutas_de_mesa_py_son_las_16_acciones() -> None:
    publicadas = {r for r, _, _ in rutas_api() if r.startswith(OP)}
    assert len(RUTAS_MESA) == 16  # las 15 del contrato de T-3.0 y mandar la ronda
    assert {OP + r for r in RUTAS_MESA} <= publicadas
    assert set(RUTAS_MESA) == set(PERMISO_DE_ACCION)


# ---------------------------------------------------------------------------
# B3 · otro restaurante: 404 en todas y la base intacta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.10")
@pytest.mark.parametrize("ruta", RUTAS_MESA)
async def test_toda_accion_de_mesa_sobre_otro_restaurante_es_404(
    ceiba: Ceiba,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
    ruta: str,
) -> None:
    ids = await _mesa_7(ceiba, sesion)
    otro = await fabrica_restaurante()
    # Capitán: tiene todos los permisos que da la tabla, así que llega hasta la ruta.
    intrusa = await cabecera_de(sesion, await fabrica_personal(otro, rol="capitan"))
    antes = await _foto(sesion, ids)
    url, cuerpo = _pedido(ruta, ids)
    respuesta = await ceiba.cliente.post(url, headers=intrusa, json=cuerpo)
    assert respuesta.status_code == 404, respuesta.text
    assert "detalles" not in respuesta.json()["error"] or not respuesta.json()["error"]["detalles"]
    assert await _foto(sesion, ids) == antes


# ---------------------------------------------------------------------------
# B4 · el permiso con mesa y sesión reales
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.3")
@pytest.mark.parametrize("ruta", CON_PERMISO)
async def test_cada_accion_con_permiso_llega_al_servicio_con_sesion_real(
    ceiba: Ceiba, sesion: AsyncSession, ruta: str
) -> None:
    ids = await _mesa_7(ceiba, sesion)
    permiso = PERMISO_DE_ACCION[ruta]
    assert permiso is not None
    inexistente = await _ruta_inexistente(ceiba.cliente, ceiba.marisol)
    url, cuerpo = _pedido(ruta, ids)
    await _fijar(sesion, ceiba.restaurante.id, "mesero", permiso, False)
    antes = await _foto(sesion, ids)
    respuesta = await ceiba.cliente.post(url, headers=ceiba.marisol, json=cuerpo)
    assert respuesta.status_code == 404, respuesta.text
    assert _sin_id(respuesta.json()) == inexistente
    assert await _foto(sesion, ids) == antes
    await _fijar(sesion, ceiba.restaurante.id, "mesero", permiso, True)
    respuesta = await ceiba.cliente.post(url, headers=ceiba.marisol, json=cuerpo)
    assert respuesta.status_code in (200, 409), respuesta.text
    if respuesta.status_code == 200:
        assert respuesta.json()["mesa"]["id"] == ids["mesa_id"]
    else:
        assert respuesta.json()["error"]["codigo"] != "RECURSO_NO_ENCONTRADO"
