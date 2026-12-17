"""T-4.18 · la solicitud de una sesión que se cierra (Spec 001 AC-33.11).

Marisol cierra la sesión de la mesa 7 («Liberar» o «Mesa limpia») con dos solicitudes
pendientes para esa sesión, y la mesa 8 tiene otra: las dos de la mesa 7 terminan en la misma
transacción (`vencida` con `cierre = 'mesa_liberada'`), la de la mesa 8 no cambia, el piso deja
de contarlas (y su versión cambia) y quien pidió lee «la mesa ya está libre» en
`GET /p/solicitud` y entra a una sesión nueva con un escaneo normal. Aprobar una ya terminada
responde lo de antes de T-4.18 (409 `SOLICITUD_VENCIDA`). La acción gemela del dueño
(`/admin/restaurantes/{rid}/pedidos`) llama al mismo servicio.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import select

from app.core.seguridad import COOKIE_SOLICITUD
from app.db.models import PersonalRestaurante, SesionGrupal, SolicitudEntrada, Usuario
from app.services import entrada
from app.services.entrada import AutorPersonal
from tests.auth_pruebas import cabecera_de as cabecera_del_operador
from tests.conftest import Fabrica
from tests.entrada_pruebas import cookies, escanear, valor_de
from tests.invitado_pruebas import P, con_token, entrar
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo

__all__ = ["ceiba"]


@dataclass
class Pedido:
    alias: str
    cookie: str
    id: UUID


@dataclass
class Mesa8:
    id: UUID
    codigo: str
    token: str


async def _pide(ceiba: Ceiba, codigo_mesa: str, alias: str) -> Pedido:
    """Escanea con la entrada cerrada y deja una solicitud con su cookie."""
    respuesta = await escanear(ceiba.cliente, codigo_mesa, alias=alias)
    assert respuesta.status_code == 202, respuesta.text
    cookie = valor_de(respuesta, COOKIE_SOLICITUD)
    assert cookie
    fila = await ceiba.sesion.scalar(
        select(SolicitudEntrada)
        .where(
            SolicitudEntrada.restaurante_id == ceiba.restaurante.id,
            SolicitudEntrada.alias == alias,
        )
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return Pedido(alias, cookie, fila.id)


async def _fila(ceiba: Ceiba, pedido: Pedido) -> SolicitudEntrada:
    fila = await ceiba.sesion.get(SolicitudEntrada, pedido.id, populate_existing=True)
    assert fila is not None
    return fila


async def _espera(ceiba: Ceiba, pedido: Pedido) -> dict[str, Any]:
    respuesta = await ceiba.cliente.get(f"{P}/solicitud", headers=cookies(solicitud=pedido.cookie))
    assert respuesta.status_code == 200, respuesta.text
    cuerpo: dict[str, Any] = respuesta.json()
    return cuerpo


async def _piso(ceiba: Ceiba) -> tuple[str, dict[str, int]]:
    """La versión de `GET /op/mesas` y las solicitudes pendientes que cuenta por mesa."""
    respuesta = await ceiba.cliente.get(f"{OP}/mesas", headers=ceiba.marisol)
    assert respuesta.status_code == 200, respuesta.text
    pendientes = {m["id"]: m["solicitudes_pendientes"] for m in respuesta.json()["mesas"]}
    return respuesta.headers["etag"], pendientes


async def _mesa_7_con_dos_solicitudes(ceiba: Ceiba) -> tuple[str, Pedido, Pedido]:
    ana = await ceiba.comensal()
    cerrada = await ceiba.en_mesa("entrada", ana, quien=ceiba.ernesto, cerrada=True)
    assert cerrada.status_code == 200, cerrada.text
    return ana, await _pide(ceiba, ceiba.codigo, "Luis"), await _pide(ceiba, ceiba.codigo, "Pepe")


async def _mesa_8_con_una_solicitud(ceiba: Ceiba, fabrica_mesa: Fabrica) -> tuple[Mesa8, Pedido]:
    mesa = await fabrica_mesa(ceiba.restaurante, numero=8)
    respuesta, token = await entrar(ceiba.cliente, mesa.codigo_publico)
    assert respuesta.status_code == 200 and token, respuesta.text
    cerrada = await ceiba.accion(
        f"/mesas/{mesa.id}/entrada",
        {"sesion_id": ceiba.sesion_id(token), "cerrada": True},
        quien=ceiba.ernesto,
    )
    assert cerrada.status_code == 200, cerrada.text
    return Mesa8(mesa.id, mesa.codigo_publico, token), await _pide(
        ceiba, mesa.codigo_publico, "Rosa"
    )


async def _comprueba_que_terminaron(
    ceiba: Ceiba,
    sesion_vieja: str,
    terminadas: tuple[Pedido, Pedido],
    rosa: Pedido,
    mesa_8: Mesa8,
    antes: tuple[str, dict[str, int]],
    *,
    personal_id: UUID | None = None,
    usuario_id: UUID | None = None,
) -> None:
    for pedido in terminadas:
        fila = await _fila(ceiba, pedido)
        assert (fila.estado, fila.cierre) == ("vencida", "mesa_liberada"), pedido.alias
        assert fila.resuelta_en is not None
        assert (fila.resuelta_por_personal_id, fila.resuelta_por_usuario_id) == (
            personal_id,
            usuario_id,
        )
        assert str(fila.sesion_id) == sesion_vieja
        espera = await _espera(ceiba, pedido)
        assert (espera["estado"], espera["cierre"]) == ("vencida", "mesa_liberada")
    # La de otra mesa (otra sesión) no cambia.
    fila = await _fila(ceiba, rosa)
    assert (fila.estado, fila.cierre, fila.resuelta_en) == ("pendiente", None, None)
    assert (await _espera(ceiba, rosa))["cierre"] is None
    # El personal deja de verlas: el piso no las cuenta y su versión cambió.
    etag_antes, pendientes_antes = antes
    etag, pendientes = await _piso(ceiba)
    assert pendientes_antes[str(ceiba.mesa_id)] == 2
    assert pendientes[str(ceiba.mesa_id)] == 0
    assert pendientes[str(mesa_8.id)] == pendientes_antes[str(mesa_8.id)] == 1
    assert etag != etag_antes
    detalle_8 = await ceiba.cliente.get(f"{OP}/mesas/{mesa_8.id}", headers=ceiba.marisol)
    assert [s["alias"] for s in detalle_8.json()["solicitudes"]] == ["Rosa"]
    assert (await ceiba.detalle())["solicitudes"] == []


async def _luis_entra_con_un_escaneo_normal(ceiba: Ceiba, luis: Pedido, sesion_vieja: str) -> None:
    """«Entrar» es `entrar` con el código que ya tiene: la mesa está libre y entra directo a una
    sesión nueva, sin esperar a nadie."""
    respuesta = await escanear(ceiba.cliente, ceiba.codigo, solicitud=luis.cookie)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["sesion"]["id"] != sesion_vieja


@pytest.mark.ac("AC-33.11")
async def test_liberar_termina_las_dos_solicitudes_de_la_sesion_y_no_la_de_otra_mesa(
    ceiba: Ceiba, fabrica_mesa: Fabrica
) -> None:
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    mesa_8, rosa = await _mesa_8_con_una_solicitud(ceiba, fabrica_mesa)
    sesion_vieja = ceiba.sesion_id(ana)
    antes = await _piso(ceiba)
    respuesta = await ceiba.en_mesa("liberar", ana)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["solicitudes"] == []
    marisol = await _personal_id(ceiba, "Marisol")
    await _comprueba_que_terminaron(
        ceiba, sesion_vieja, (luis, pepe), rosa, mesa_8, antes, personal_id=marisol
    )
    await _luis_entra_con_un_escaneo_normal(ceiba, luis, sesion_vieja)


@pytest.mark.ac("AC-33.11")
async def test_mesa_limpia_termina_las_dos_solicitudes_de_la_sesion_y_no_la_de_otra_mesa(
    ceiba: Ceiba, fabrica_mesa: Fabrica
) -> None:
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    mesa_8, rosa = await _mesa_8_con_una_solicitud(ceiba, fabrica_mesa)
    await ceiba.ronda([ana], cocina="servida")
    assert (await ceiba.en_miembro("cuenta/cerrar", ana)).status_code == 200
    validada = await ceiba.en_miembro("pago/validar", ana)
    assert validada.json()["mesa"]["estado"] == "pagada", validada.text
    sesion_vieja = ceiba.sesion_id(ana)
    antes = await _piso(ceiba)
    respuesta = await ceiba.en_mesa("limpia", ana)
    assert respuesta.status_code == 200, respuesta.text
    marisol = await _personal_id(ceiba, "Marisol")
    await _comprueba_que_terminaron(
        ceiba, sesion_vieja, (luis, pepe), rosa, mesa_8, antes, personal_id=marisol
    )
    await _luis_entra_con_un_escaneo_normal(ceiba, luis, sesion_vieja)


@pytest.mark.ac("AC-33.11")
async def test_aprobar_o_rechazar_una_ya_terminada_responde_solicitud_vencida(
    ceiba: Ceiba,
) -> None:
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    assert (await ceiba.en_mesa("liberar", ana)).status_code == 200
    # La tarjeta que el mesero tenía abierta: lo mismo que respondía antes de T-4.18 (rama A4).
    aprobar = await ceiba.accion(f"/solicitudes/{luis.id}/aprobar")
    assert codigo(aprobar) == (409, "SOLICITUD_VENCIDA")
    rechazar = await ceiba.accion(f"/solicitudes/{pepe.id}/rechazar")
    assert codigo(rechazar) == (409, "SOLICITUD_VENCIDA")
    # Nada cambió: siguen terminadas por el cierre y la mesa sigue libre.
    for pedido in (luis, pepe):
        fila = await _fila(ceiba, pedido)
        assert (fila.estado, fila.cierre) == ("vencida", "mesa_liberada")
    assert (await ceiba.detalle())["mesa"]["estado"] == "libre"


@pytest.mark.ac("AC-33.11")
async def test_una_pendiente_que_ya_paso_su_plazo_no_se_marca_como_mesa_liberada(
    ceiba: Ceiba,
) -> None:
    """Quien ya leyó «venció» no cambia de pantalla: la marca `purgar_solicitudes`."""
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    fila = await _fila(ceiba, luis)
    fila.vence_en = fila.creada_en + (fila.vence_en - fila.creada_en) / 10**6
    await ceiba.sesion.commit()
    assert (await ceiba.en_mesa("liberar", ana)).status_code == 200
    vieja = await _fila(ceiba, luis)
    assert (vieja.estado, vieja.cierre) == ("pendiente", None)
    assert (await _espera(ceiba, luis))["estado"] == "vencida"
    assert (await _fila(ceiba, pepe)).cierre == "mesa_liberada"


@pytest.mark.ac("AC-33.11")
async def test_el_dueno_libera_desde_su_panel_y_las_solicitudes_terminan_a_su_nombre(
    ceiba: Ceiba, fabrica_mesa: Fabrica, fabrica_operador: Fabrica
) -> None:
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    mesa_8, rosa = await _mesa_8_con_una_solicitud(ceiba, fabrica_mesa)
    operador = await fabrica_operador(ceiba.restaurante)
    usuario = await ceiba.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    sesion_vieja = ceiba.sesion_id(ana)
    antes = await _piso(ceiba)
    respuesta: Response = await ceiba.cliente.post(
        f"/api/v1/admin/restaurantes/{ceiba.restaurante.id}/pedidos/mesas/{ceiba.mesa_id}/liberar",
        headers=cabecera_del_operador(usuario.firebase_uid),
        json={"sesion_id": sesion_vieja},
    )
    assert respuesta.status_code == 200, respuesta.text
    await _comprueba_que_terminaron(
        ceiba, sesion_vieja, (luis, pepe), rosa, mesa_8, antes, usuario_id=usuario.id
    )
    # Ana sigue con su pase de la sesión vieja: ya no está en ninguna mesa viva.
    estado = await ceiba.cliente.get(f"{P}/sesion", headers=con_token(ana))
    assert estado.status_code != 200


async def _personal_id(ceiba: Ceiba, nombre: str) -> UUID:
    persona = await ceiba.sesion.scalar(
        select(PersonalRestaurante.id).where(
            PersonalRestaurante.restaurante_id == ceiba.restaurante.id,
            PersonalRestaurante.nombre == nombre,
        )
    )
    assert persona is not None
    return persona


@pytest.mark.ac("AC-33.11")
async def test_liberar_no_toca_las_solicitudes_ya_resueltas_de_la_sesion(ceiba: Ceiba) -> None:
    """Ronda de revisión, A2: sólo terminan las `pendiente`; una aprobada y una rechazada de la
    misma sesión se quedan como estaban."""
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    assert (await ceiba.accion(f"/solicitudes/{luis.id}/aprobar")).status_code == 200
    assert (await ceiba.accion(f"/solicitudes/{pepe.id}/rechazar")).status_code == 200
    antes = {p.alias: await _fila(ceiba, p) for p in (luis, pepe)}
    huella = {
        alias: (f.estado, f.cierre, f.resuelta_en, f.resuelta_por_personal_id)
        for alias, f in antes.items()
    }
    respuesta = await ceiba.en_mesa("liberar", ana)
    assert respuesta.status_code == 200, respuesta.text
    for pedido in (luis, pepe):
        fila = await _fila(ceiba, pedido)
        actual = (fila.estado, fila.cierre, fila.resuelta_en, fila.resuelta_por_personal_id)
        assert actual == huella[pedido.alias], pedido.alias
    assert huella["Luis"][:2] == ("aprobada", None)
    assert huella["Pepe"][:2] == ("rechazada", None)


@pytest.mark.ac("AC-33.11")
async def test_terminar_las_solicitudes_cambia_por_si_solo_la_version_del_piso(
    ceiba: Ceiba,
) -> None:
    """Ronda de revisión, A3 (lección 120): sin cerrar la sesión, para que la versión no cambie
    por la mesa libre. El servicio solo hace que el piso deje de contarlas y cambie su versión;
    además `resuelta_en` nunca queda antes de `creada_en` aunque la hora del cierre se tomara
    antes (A4)."""
    ana, luis, pepe = await _mesa_7_con_dos_solicitudes(ceiba)
    etag_antes, pendientes_antes = await _piso(ceiba)
    assert pendientes_antes[str(ceiba.mesa_id)] == 2
    grupal = await ceiba.sesion.get(SesionGrupal, UUID(ceiba.sesion_id(ana)))
    assert grupal is not None
    creadas = [(await _fila(ceiba, p)).creada_en for p in (luis, pepe)]
    momento = min(creadas) - timedelta(seconds=30)  # tomada antes de que llegaran
    autor = AutorPersonal(personal_id=await _personal_id(ceiba, "Marisol"))
    assert (
        await entrada.terminar_solicitudes_de_la_sesion(ceiba.sesion, grupal, momento, autor) == 2
    )
    await ceiba.sesion.commit()
    etag, pendientes = await _piso(ceiba)
    assert etag != etag_antes  # primero la versión: es lo que lee la pantalla del personal
    assert pendientes[str(ceiba.mesa_id)] == 0
    for pedido in (luis, pepe):
        fila = await _fila(ceiba, pedido)
        assert (fila.estado, fila.cierre) == ("vencida", "mesa_liberada")
        assert fila.resuelta_en is not None and fila.resuelta_en >= fila.creada_en
