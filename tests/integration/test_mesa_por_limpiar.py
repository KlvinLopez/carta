"""La mesa pagada que nadie marcó limpia (T-3.25; desde T-4.22 y T-4.26, Spec 004 y tarjeta A14).

Desde T-4.22 escanear una mesa pagada ya no avisa a nadie ni abre una espera (AC-29.13 a AC-29.15,
ELIMINADOS en el PRD), y T-4.26 retiró lo que quedaba: la cookie `carta_espera`, los 409
`MESA_POR_LIMPIAR` y `ESPERA_VENCIDA` y el aviso `mesa_por_limpiar` del piso. Lo que queda aquí:

- quien no es miembro y llega a una mesa con la cuenta cerrada o pagada no entra ni deja aviso
  (AC-29.5, AC-42.12) y los miembros siguen viendo su cuenta;
- los avisos que se guardaron antes (filas escritas con la fábrica; se quedan, regla dura 9) ya
  no los ve nadie: ni el piso, ni el detalle, ni `GET /op/comandas`, ni el resumen del turno, y
  no se pueden atender;
- `entrada.autor_activo`, la comprobación única de quien actúa después del candado.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import LlamadaMesero, MiembroSesion, SesionGrupal
from app.services import entrada
from app.services import sesion as servicio_sesion
from tests.conftest import Fabrica
from tests.entrada_pruebas import valor_de
from tests.fabricas import crear_llamada
from tests.invitado_pruebas import P, con_token
from tests.llave_pruebas import SIN_LLAVE
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo

__all__ = ["ceiba"]


async def _pagada(ceiba: Ceiba) -> str:
    """Ana pide, le sirven, cierra y paga: la mesa 7 queda `pagada` sin «mesa limpia»."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    assert (await ceiba.en_mesa("cuentas/cerrar", ana)).status_code == 200
    respuesta = await ceiba.en_miembro("pago/validar", ana)
    assert respuesta.json()["mesa"]["estado"] == "pagada", respuesta.text
    return ana


# La cookie de la espera que retiró T-4.26: ninguna respuesta la vuelve a poner.
COOKIE_ESPERA_RETIRADA = "carta_espera"


async def _escanea(ceiba: Ceiba) -> Response:
    """Unirse sin cookies (con la llave del personal de `tests/llave_pruebas.py`)."""
    return await ceiba.cliente.post(f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo})


async def _mesa_7(ceiba: Ceiba) -> tuple[dict[str, Any], str]:
    respuesta = await ceiba.cliente.get(f"{OP}/mesas", headers=ceiba.marisol)
    assert respuesta.status_code == 200, respuesta.text
    [mesa] = [m for m in respuesta.json()["mesas"] if m["id"] == str(ceiba.mesa_id)]
    return mesa, respuesta.headers["etag"]


async def _avisos(ceiba: Ceiba) -> list[LlamadaMesero]:
    return list(
        (
            await ceiba.sesion.scalars(
                select(LlamadaMesero)
                .where(
                    LlamadaMesero.mesa_id == ceiba.mesa_id,
                    LlamadaMesero.motivo == "mesa_por_limpiar",
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def _cuantos(ceiba: Ceiba, modelo: Any, columna: Any) -> int:
    return int(
        await ceiba.sesion.scalar(
            select(func.count()).select_from(modelo).where(columna == ceiba.mesa_id)
        )
        or 0
    )


async def _cuantos_miembros(ceiba: Ceiba) -> int:
    return int(
        await ceiba.sesion.scalar(
            select(func.count())
            .select_from(MiembroSesion)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .where(SesionGrupal.mesa_id == ceiba.mesa_id)
        )
        or 0
    )


# ---------------------------------------------------------------------------
# AC-29.5 y AC-42.12 · nadie de fuera entra ni avisa
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.12")
async def test_escanear_la_mesa_pagada_no_avisa_ni_abre_espera(ceiba: Ceiba) -> None:
    """Lectura 12 de la Spec 004: Dani escanea la mesa 7 pagada que nadie marcó limpia: sólo ve
    el menú; sin llave, `LLAVE_NECESARIA`, sin aviso, sin cookie de espera y sin miembro."""
    await _pagada(ceiba)
    miembros = await _cuantos_miembros(ceiba)
    vista = await ceiba.cliente.post(f"{P}/mesa/ver", json={"codigo_mesa": ceiba.codigo})
    assert vista.status_code == 200
    dani = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo}, headers={SIN_LLAVE: "1"}
    )
    assert codigo(dani) == (409, "LLAVE_NECESARIA")
    assert valor_de(dani, COOKIE_ESPERA_RETIRADA) is None
    assert await _avisos(ceiba) == []
    assert await _cuantos_miembros(ceiba) == miembros


@pytest.mark.ac("AC-29.5")
async def test_con_la_cuenta_cerrada_sigue_el_409_sin_aviso(ceiba: Ceiba) -> None:
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    assert (await ceiba.en_mesa("cuentas/cerrar", ana)).status_code == 200
    _, version = await _mesa_7(ceiba)
    dani = await _escanea(ceiba)  # con la llave del personal (`tests/llave_pruebas.py`)
    assert codigo(dani) == (409, "MESA_CERRANDO_CUENTA")
    assert valor_de(dani, COOKIE_ESPERA_RETIRADA) is None
    assert await _avisos(ceiba) == []
    _, version_despues = await _mesa_7(ceiba)
    assert version_despues == version


@pytest.mark.ac("AC-29.5")
async def test_un_miembro_de_la_mesa_pagada_sigue_viendo_su_cuenta(ceiba: Ceiba) -> None:
    ana = await _pagada(ceiba)
    vuelve = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo}, headers=con_token(ana)
    )
    assert vuelve.status_code == 200, vuelve.text
    assert vuelve.json()["miembro"]["id"] == ceiba.miembro(ana)
    cuenta = await ceiba.cliente.get(f"{P}/cuenta", headers=con_token(ana))
    assert cuenta.status_code == 200 and cuenta.json()["estado"] == "pagada"
    assert await _avisos(ceiba) == []


async def test_b1_el_aviso_no_cuenta_en_las_llamadas_del_resumen_del_turno(ceiba: Ceiba) -> None:
    ana = await _pagada(ceiba)

    async def llamadas() -> int:
        respuesta = await ceiba.cliente.get(f"{OP}/resumen", headers=ceiba.ernesto)
        assert respuesta.status_code == 200, respuesta.text
        return int(respuesta.json()["llamadas"])

    antes = await llamadas()
    await crear_llamada(ceiba.sesion, UUID(ceiba.sesion_id(ana)), motivo="mesa_por_limpiar")
    assert await llamadas() == antes
    assert (
        await ceiba.cliente.post(f"{P}/llamar-mesero", headers=con_token(ana))
    ).status_code == 201
    assert await llamadas() == antes + 1


@pytest.mark.ac("AC-42.12")
async def test_un_aviso_guardado_antes_no_lo_ve_ni_lo_atiende_nadie(ceiba: Ceiba) -> None:
    """T-4.26: el aviso `mesa_por_limpiar` que quedó en la base de antes de T-4.22 (lo escribe la
    fábrica) no sale en el piso, no cuenta en las llamadas pendientes ni cambia la versión, no lo
    lista el detalle ni `GET /op/comandas`, y atenderlo es el 404 de una llamada que no existe;
    la fila se queda como estaba (regla dura 9)."""
    ana = await _pagada(ceiba)
    mesa, version = await _mesa_7(ceiba)
    assert "aviso_por_limpiar" not in mesa and "solicitudes_pendientes" not in mesa
    pendientes = mesa["llamadas_pendientes"]
    aviso = await crear_llamada(ceiba.sesion, UUID(ceiba.sesion_id(ana)), motivo="mesa_por_limpiar")
    mesa, version_despues = await _mesa_7(ceiba)
    assert mesa["llamadas_pendientes"] == pendientes
    assert version_despues == version
    detalle = await ceiba.detalle()
    assert all(ll["id"] != str(aviso.id) for ll in detalle["llamadas"])
    comandas = await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol)
    assert comandas.status_code == 200, comandas.text
    assert all(ll["id"] != str(aviso.id) for ll in comandas.json()["llamadas"])
    atender = await ceiba.accion(f"/llamadas/{aviso.id}/atender")
    assert codigo(atender) == (404, "RECURSO_NO_ENCONTRADO"), atender.text
    [guardado] = await _avisos(ceiba)
    assert guardado.id == aviso.id and guardado.atendida_en is None
    # Una llamada de un comensal sí sale y se atiende, como siempre (AC-12.3).
    assert (
        await ceiba.cliente.post(f"{P}/llamar-mesero", headers=con_token(ana))
    ).status_code == 201
    mesa, _ = await _mesa_7(ceiba)
    assert mesa["llamadas_pendientes"] == pendientes + 1


@pytest.mark.ac("AC-30.6")
async def test_un_aviso_viejo_atendido_no_mueve_la_ultima_accion(ceiba: Ceiba) -> None:
    """Ronda 1 de la maestra en T-4.26 (B1): la última acción de la mesa (el estatus verde,
    amarillo o rojo del personal) cuenta atender una llamada de un comensal; un aviso viejo de la
    mesa por limpiar ya atendido, más reciente que todo lo demás, no la mueve ni cambia la versión
    del piso (`sesion.llamada_de_un_comensal` en `ultimas_acciones`)."""
    ana = await ceiba.comensal()
    sesion_id = UUID(ceiba.sesion_id(ana))
    antes = (await servicio_sesion.ultimas_acciones(ceiba.sesion, [sesion_id]))[sesion_id]
    mesa, version = await _mesa_7(ceiba)
    await crear_llamada(
        ceiba.sesion,
        sesion_id,
        motivo="mesa_por_limpiar",
        creada_en=antes + timedelta(minutes=20),
        atendida_en=antes + timedelta(minutes=30),
    )
    assert (await servicio_sesion.ultimas_acciones(ceiba.sesion, [sesion_id]))[sesion_id] == antes
    mesa_despues, version_despues = await _mesa_7(ceiba)
    assert mesa_despues["ultima_accion_en"] == mesa["ultima_accion_en"]
    assert version_despues == version


@pytest.mark.parametrize(
    "caso, esperado",
    [
        ("personal_activo", True),
        ("operador_activo", True),
        ("operador_de_baja", False),
        ("personal_de_otro_restaurante", False),
        ("operador_de_otro_restaurante", False),
    ],
)
async def test_b5_autor_activo(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
    caso: str,
    esperado: bool,
) -> None:
    propio, otro = await fabrica_restaurante(), await fabrica_restaurante()
    donde = otro if caso.endswith("otro_restaurante") else propio
    if caso.startswith("personal"):
        persona = await fabrica_personal(donde)
        autor = entrada.AutorPersonal(personal_id=persona.id)
    else:
        operador = await fabrica_operador(donde)
        if caso == "operador_de_baja":
            operador.activo = False
            await sesion.commit()
        autor = entrada.AutorPersonal(usuario_id=operador.usuario_id)
    assert await entrada.autor_activo(sesion, propio.id, autor) is esperado
