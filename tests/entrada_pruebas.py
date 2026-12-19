"""Ayudantes de las pruebas de la entrada de la mesa (T-3.10; desde T-4.22, con la llave).

Como en `tests/invitado_pruebas.py`, las cookies son `Secure` y el cliente va por
`http://pruebas`: cada petición las manda en la cabecera `Cookie` explícita.
"""

from __future__ import annotations

from datetime import UTC, datetime
from http.cookies import SimpleCookie
from typing import Any
from uuid import UUID

from httpx import AsyncClient, Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_INVITADO
from app.db.models import MiembroSesion, SesionGrupal, SolicitudEntrada
from app.services import sesion as servicio_sesion
from app.services.entrada import AutorPersonal
from tests.invitado_pruebas import P
from tests.llave_pruebas import SIN_LLAVE


def cookies(invitado: str | None = None) -> dict[str, str]:
    return {"Cookie": f"{COOKIE_INVITADO}={invitado}"} if invitado else {}


def galleta(respuesta: Response, nombre: str) -> SimpleCookie | None:
    for valor in respuesta.headers.get_list("set-cookie"):
        g: SimpleCookie = SimpleCookie()
        g.load(valor)
        if nombre in g:
            return g
    return None


def valor_de(respuesta: Response, nombre: str) -> str | None:
    g = galleta(respuesta, nombre)
    return g[nombre].value if g else None


async def escanear(
    cliente: AsyncClient,
    codigo: str,
    *,
    invitado: str | None = None,
    sin_llave: bool = False,
) -> Response:
    """`POST /p/sesion/entrar` con el código de la mesa. Desde T-4.22 el `cliente` pone la llave
    del dueño de pruebas (`tests/llave_pruebas.py`): es unirse como antes se entraba al escanear.
    Con `sin_llave`, se une sin llave (sólo reanuda o entra por la ventana de la variante
    cómoda)."""
    cabeceras = cookies(invitado)
    if sin_llave:
        cabeceras[SIN_LLAVE] = "1"
    return await cliente.post(f"{P}/sesion/entrar", json={"codigo_mesa": codigo}, headers=cabeceras)


async def miembros_en_lugar(sesion: AsyncSession, sesion_id: UUID) -> int:
    return int(
        await sesion.scalar(
            select(func.count())
            .select_from(MiembroSesion)
            .where(
                MiembroSesion.sesion_id == sesion_id,
                MiembroSesion.estado.not_in(servicio_sesion.ESTADOS_MIEMBRO_SIN_LUGAR),
            )
        )
        or 0
    )


async def solicitudes_de(sesion: AsyncSession, mesa_id: UUID) -> list[SolicitudEntrada]:
    """Las solicitudes de entrada de la mesa en la base: desde T-4.22 nadie las crea (A14), así
    que sirve para comprobar que no aparece ninguna; las que se ven las escribió la fábrica."""
    return list(
        (
            await sesion.scalars(
                select(SolicitudEntrada)
                .where(SolicitudEntrada.mesa_id == mesa_id)
                .order_by(SolicitudEntrada.creada_en)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def poner_estado_sesion(sesion: AsyncSession, sesion_id: UUID, estado: str) -> None:
    """«Cuenta cerrada» o «pagada» escritas a mano (los escribe T-3.8)."""
    ahora = datetime.now(UTC)
    valores: dict[str, Any] = {"estado": estado, "cuenta_cerrada_en": ahora}
    if estado == "pagada":
        valores["pagada_en"] = ahora
    await sesion.execute(update(SesionGrupal).where(SesionGrupal.id == sesion_id).values(**valores))
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)


async def poner_estado_miembro(sesion: AsyncSession, miembro_id: UUID, estado: str) -> None:
    """Estado de la cuenta de un miembro escrito a mano, con las horas que exige la base."""
    ahora = datetime.now(UTC)
    valores: dict[str, Any] = {"estado": estado}
    if estado in ("cuenta_cerrada", "pagada"):
        valores["cuenta_cerrada_en"] = ahora
    if estado == "pagada":
        valores["pago_validado_en"] = ahora
    if estado == "retirado":
        valores["retirado_en"] = ahora
    await sesion.execute(
        update(MiembroSesion).where(MiembroSesion.id == miembro_id).values(**valores)
    )
    await sesion.commit()


def autor_personal(personal_id: UUID) -> AutorPersonal:
    return AutorPersonal(personal_id=personal_id)
