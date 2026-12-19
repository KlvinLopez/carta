"""T-3.11 · la entrada de la mesa por las rutas del personal (Spec 001 US-33).

Ernesto (capitán) cierra y abre la entrada; Marisol (mesera) no tiene ese permiso y recibe el
404 de una ruta inexistente. Con la entrada cerrada sólo la llave del personal mete a alguien
(lectura 8 de la Spec 004). Las solicitudes de entrada ya no existen: T-4.22 dejó de crearlas y
T-4.26 retiró las rutas que las mostraban, aprobaban y rechazaban (Spec 004, A14).
"""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SolicitudEntrada
from tests.entrada_pruebas import escanear, solicitudes_de
from tests.fabricas import crear_solicitud
from tests.invitado_pruebas import P
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo

__all__ = ["ceiba"]


# ---------------------------------------------------------------------------
# AC-33.1 · cerrar y abrir la entrada, con permiso
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.1", "AC-36.3")
async def test_ernesto_cierra_la_entrada_y_marisol_recibe_404(ceiba: Ceiba) -> None:
    seis = await ceiba.comensales(6)
    respuesta = await ceiba.en_mesa("entrada", seis[0], cerrada=True)
    assert codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    respuesta = await ceiba.en_mesa("entrada", seis[0], quien=ceiba.ernesto, cerrada=True)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["entrada_cerrada"] is True
    # Los seis siguen pidiendo normal.
    for token in seis:
        await ceiba.agrega(token)
    # Un desconocido sin llave necesita la llave: no ocupa lugar ni deja nada (AC-42.12).
    desconocido = await escanear(ceiba.cliente, ceiba.codigo, sin_llave=True)
    assert codigo(desconocido) == (409, "LLAVE_NECESARIA")
    assert (await ceiba.detalle())["mesa"]["comensales"] == 6


@pytest.mark.ac("AC-33.1")
async def test_ernesto_reabre_la_entrada_y_la_llave_vuelve_a_meter_a_cualquiera(
    ceiba: Ceiba,
) -> None:
    ana = await ceiba.comensal()
    await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    respuesta = await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=False)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["mesa"]["entrada_cerrada"] is False
    directo = await escanear(ceiba.cliente, ceiba.codigo)  # con la llave (T-4.22)
    assert directo.status_code == 200, directo.text
    pasos = [h["paso"] for h in respuesta.json()["historial"]]
    assert pasos.count("entrada_cerrada") == 1 and pasos.count("entrada_abierta") == 1


# ---------------------------------------------------------------------------
# T-4.26 · las solicitudes que quedaron no las ve ni las resuelve nadie
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.12")
async def test_una_solicitud_guardada_no_la_ve_ni_la_resuelve_nadie(
    ceiba: Ceiba, sesion: AsyncSession
) -> None:
    """Una solicitud pendiente de antes de T-4.22 (la escribe la fábrica; la fila se queda, regla
    dura 9) ya no sale en el piso ni en el detalle (que sigue mandando `solicitudes` vacío una
    versión más para los teléfonos de antes, ronda 1, A1), aprobarla o rechazarla por `/op` es el
    404 de una ruta que no existe, la espera del comensal (`GET /p/solicitud`) tampoco existe, y
    la fila sigue como estaba hasta su purga de 24 h (03 §7)."""
    ana = await ceiba.comensal()
    _, version = await _piso(ceiba)
    guardada = await crear_solicitud(
        sesion,
        ceiba.mesa_id,
        ceiba.restaurante.id,
        sesion_id=UUID(ceiba.sesion_id(ana)),
        alias="Luis",
    )
    mesa, version_despues = await _piso(ceiba)
    assert "solicitudes_pendientes" not in mesa
    assert version_despues == version
    assert (await ceiba.detalle())["solicitudes"] == []
    # También en la respuesta de una acción sobre la mesa (el mismo `MesaDetalleOp`).
    accion = await ceiba.en_mesa("todo-bien", ana)
    assert accion.status_code == 200, accion.text
    assert accion.json()["solicitudes"] == []
    for accion in ("aprobar", "rechazar"):
        respuesta = await ceiba.accion(f"/solicitudes/{guardada.id}/{accion}", quien=ceiba.ernesto)
        assert respuesta.status_code == 404, respuesta.text
    espera = await ceiba.cliente.get(f"{P}/solicitud")
    assert espera.status_code == 404, espera.text
    [fila] = await solicitudes_de(sesion, ceiba.mesa_id)
    assert isinstance(fila, SolicitudEntrada)
    assert (fila.id, fila.estado, fila.miembro_id) == (guardada.id, "pendiente", None)
    assert (await ceiba.detalle())["mesa"]["comensales"] == 1


async def _piso(ceiba: Ceiba) -> tuple[dict[str, object], str]:
    respuesta = await ceiba.cliente.get(f"{OP}/mesas", headers=ceiba.marisol)
    assert respuesta.status_code == 200, respuesta.text
    [mesa] = [m for m in respuesta.json()["mesas"] if m["id"] == str(ceiba.mesa_id)]
    return mesa, respuesta.headers["etag"]
