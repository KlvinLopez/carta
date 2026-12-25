"""T-4.80: la baja dice lo mismo en sus tres sitios, y el único plazo que promete es el que se cumple.

La hoja de confirmar, la pantalla de después y el correo al dueño están en dos lenguajes: aquí se atan,
y a los plazos de la purga. También lo que las pantallas y el servidor simulado del panel saben de una
carta que ya no está o que ya no se puede leer otra vez.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest

from app.services import aviso_de_baja
from app.services.bajas import DatosDelAviso
from app.services.importaciones import (
    MAX_CORRIDAS,
    MENSAJE_SIN_CORRIDAS,
    MENSAJE_YA_NO_ESTA,
    MOTIVO_YA_NO_ESTA,
)
from app.services.purga_importaciones import PLAZO_DIAS, PLAZO_SIN_CONFIRMAR_DIAS

FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "src"
FRASE = (
    "Tus datos quedan guardados, sin usarse. El PDF de tu carta se borra solo, a los 90 días como "
    "mucho; de lo demás te avisaremos antes de borrarlo."
)


def _seguido(texto: str) -> str:
    return " ".join(texto.split())


@pytest.mark.ac("AC-44.6")
def test_la_baja_dice_lo_mismo_en_sus_tres_sitios() -> None:
    correo = aviso_de_baja.redactar_al_dueno(
        DatosDelAviso(uuid4(), "La Ceiba", datetime.now(UTC), con_comandas=True, correo=None)
    )
    hoja, cerrado = (
        (FRONTEND / ruta).read_text(encoding="utf-8")
        for ruta in ("admin/ajustes/HojaBaja.tsx", "admin/armazon/RestauranteCerrado.tsx")
    )
    assert [_seguido(texto).count(FRASE) for texto in (correo, hoja, cerrado)] == [1, 1, 1]
    # Y ni una palabra más sobre los datos: el párrafo entero, y ningún otro que hable de ellos. En las
    # pantallas lo mira `admin-baja.test.tsx`, ya pintadas.
    sobre_los_datos = [
        _seguido(parrafo)
        for parrafo in correo.split("\n\n")
        if any(palabra in parrafo for palabra in ("datos", "borr", "elimin"))
    ]
    assert sobre_los_datos == [
        "Desde ahora no se ve su menú, sus códigos QR no abren ninguna mesa y su personal no puede "
        f"entrar. {FRASE}"
    ]


@pytest.mark.ac("AC-44.6")
def test_noventa_dias_como_mucho_vale_para_la_confirmada_y_para_la_que_no() -> None:
    assert f"a los {max(PLAZO_DIAS, PLAZO_SIN_CONFIRMAR_DIAS)} días como mucho" in FRASE


def test_el_panel_simulado_dice_lo_que_dice_el_servidor() -> None:
    simulado = (FRONTEND / "mocks/servicioSimulado.ts").read_text(encoding="utf-8")
    pantallas = {
        paso: (FRONTEND / f"admin/alta/{paso}.tsx").read_text(encoding="utf-8")
        for paso in ("PasoConfirmar", "PasoCarta")
    }
    assert f"'{MENSAJE_YA_NO_ESTA}'" in simulado and f"'{MENSAJE_SIN_CORRIDAS}'" in simulado
    assert f"{{ motivo: '{MOTIVO_YA_NO_ESTA}' }}" in simulado
    assert f"e.detalles.motivo === '{MOTIVO_YA_NO_ESTA}'" in pantallas["PasoConfirmar"]
    for quien in (simulado, pantallas["PasoCarta"]):
        assert f"const MAX_CORRIDAS = {MAX_CORRIDAS};" in quien
