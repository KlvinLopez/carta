"""Marcas del ciclo de la mesa (US-35, T-3.8). Sin FastAPI (regla dura 2).

Una marca guarda **qué paso**, **quién** (comensal, personal, operador o sistema) y **cuándo**, sin
sobrescribir (`tr_marca_ciclo_inmutable`) y sin nada del comensal (AC-35.5): ni alias, ni IP, ni
cookie; `miembro_id` es el id opaco de la cuenta. La hora la fija la base al insertar (`now()`, la
de la transacción que escribe), nunca quien la escribe (AC-35.2).

Vive aparte de `app.services.ciclo` para que `app.services.orden` (la marca de cada comanda) la
use sin importar el ciclo, que importa la orden.
"""

from __future__ import annotations

from typing import Literal, Protocol
from uuid import UUID

from app.db.models import MarcaCiclo, SesionGrupal


class Autor(Protocol):
    """Quién del restaurante actúa (`app.services.entrada.AutorPersonal`)."""

    @property
    def personal_id(self) -> UUID | None: ...

    @property
    def usuario_id(self) -> UUID | None: ...

    @property
    def tipo(self) -> Literal["personal", "operador"]: ...


def nueva_marca(
    grupal: SesionGrupal,
    paso: str,
    *,
    autor: Autor | None = None,
    miembro_id: UUID | None = None,
    comanda_id: UUID | None = None,
    sistema: bool = False,
) -> MarcaCiclo:
    """La marca de `paso` en la sesión. Sin `autor` es del comensal (o del sistema)."""
    tipo = autor.tipo if autor is not None else ("sistema" if sistema else "comensal")
    return MarcaCiclo(
        restaurante_id=grupal.restaurante_id,
        sesion_id=grupal.id,
        miembro_id=miembro_id,
        comanda_id=comanda_id,
        paso=paso,
        autor=tipo,
        autor_personal_id=autor.personal_id if autor is not None else None,
        autor_usuario_id=autor.usuario_id if autor is not None else None,
    )
