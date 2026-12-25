"""T-4.2, ronda 1: el cableado de `create_app` y del *lifespan*.

Sin estas pruebas se puede borrar `observabilidad.iniciar` de `create_app` o el vigilante de G1
del *lifespan* y toda la suite sigue verde mientras Sentry y G1 quedan apagados en producción."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import sentry_sdk
from pydantic import SecretStr

from app import main
from app.core import observabilidad
from app.core.config import Settings, settings
from app.services import alertas

DSN = "https://llavepublica@o4500000.ingest.us.sentry.io/4500001"


@pytest.fixture(autouse=True)
def sentry_apagado() -> Iterator[None]:
    yield
    sentry_sdk.init()  # ninguna prueba deja Sentry encendido a las demás


def test_create_app_con_dsn_enciende_sentry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "SENTRY_DSN", DSN)
    main.create_app()
    cliente = sentry_sdk.get_client()
    assert sentry_sdk.is_initialized()
    assert cliente.dsn == DSN
    assert cliente.options["environment"] == settings.ENTORNO
    assert cliente.options["before_send"] is observabilidad.antes_de_enviar


def test_create_app_sin_dsn_no_enciende_sentry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "SENTRY_DSN", None)
    main.create_app()
    assert sentry_sdk.get_client().dsn is None


class _Tarea:
    """Procesador, escucha y trabajo periódico falsos: el *lifespan* sin tocar la base."""

    instancias: list[_Tarea] = []

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self.args, self.kwargs = args, kwargs
        self.iniciada = self.detenida = False
        _Tarea.instancias.append(self)

    def iniciar(self) -> None:
        self.iniciada = True

    async def detener(self) -> None:
        self.detenida = True


def test_las_pantallas_prometen_los_minutos_del_umbral() -> None:
    """«Aquí te avisamos si una comanda lleva más de N minutos…» (Ajustes y el alta, T-4.29) es
    texto fijo del panel: si cambia el umbral de fábrica, cambia también ahí."""
    servicio = Path(__file__).parents[2] / "frontend/src/admin/ajustes/servicio.ts"
    minutos = Settings.model_fields["G1_UMBRAL_MINUTOS"].default
    assert f"si una comanda lleva más de {minutos} minutos sin atender." in servicio.read_text(
        "utf-8"
    )


async def test_el_lifespan_instala_el_vigilante_de_g1_en_el_trabajo_periodico(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _Tarea.instancias = []

    class TrabajoFalso(_Tarea):
        pass

    async def sin_cerrar_la_base() -> None:
        return None

    monkeypatch.setattr(main.procesador, "Procesador", _Tarea)
    monkeypatch.setattr(main.avisos, "Escucha", _Tarea)
    monkeypatch.setattr(main.sesion, "TrabajoPeriodico", TrabajoFalso)
    monkeypatch.setattr(main, "close_db", sin_cerrar_la_base)
    monkeypatch.setattr(settings, "G1_UMBRAL_MINUTOS", 7)
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr("re_" + "x" * 30))
    monkeypatch.setattr(settings, "ALERTAS_CORREO_DE", "alertas@carta.example")
    monkeypatch.setattr(settings, "ALERTAS_CORREO_PARA", "operacion@carta.example")
    aplicacion = main.create_app()
    async with main.lifespan(aplicacion):
        [trabajo] = [t for t in _Tarea.instancias if isinstance(t, TrabajoFalso)]
        vigilante = trabajo.kwargs["vigilante"]
        assert isinstance(vigilante, alertas.Vigilante)
        assert vigilante.umbral_minutos == 7
        assert isinstance(vigilante.enviador, alertas.EnviadorResend)
        assert vigilante.enviador.de == "alertas@carta.example"
        assert vigilante.correo_de_carta == "operacion@carta.example"  # sólo el resumen (T-4.29)
        assert trabajo.iniciada
    assert trabajo.detenida


def test_roto_a_proposito_en_la_parte_1() -> None:
    raise AssertionError("T-4.74: roto a proposito en la parte 1")
