"""T-4.18 · el cierre de una solicitud que escribe la base es el que publica el contrato: uno que
se escribiera sin estar en el `Literal` sería un 500 en `GET /p/solicitud`."""

from __future__ import annotations

from typing import get_args

import pytest

from app.db.models import CIERRES_SOLICITUD
from app.schemas.ciclo import CierreSolicitud, SolicitudEstado


@pytest.mark.ac("AC-33.11")
def test_los_cierres_de_la_base_son_los_del_contrato() -> None:
    assert set(get_args(CierreSolicitud)) == set(CIERRES_SOLICITUD)
    assert SolicitudEstado.model_fields["cierre"].default is None
