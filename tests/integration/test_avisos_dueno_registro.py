"""T-4.59 · lo que nunca sale en ningún sitio (AC-45.27): ni la dirección de un teléfono, ni sus llaves, ni el
código, ni la llave de Carta. Se busca entero y por pedazos en el registro completo, en Sentry, en `/metrics`
y en cada respuesta."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import pytest
import sentry_sdk
from pydantic import SecretStr

from app.core import observabilidad, webpush
from app.core.config import Settings, settings
from app.core.registro import FormateadorJson
from app.services import telefonos_dueno
from tests.integration.test_avisos_dueno import AVISOS, Escena
from tests.integration.test_avisos_dueno import escena as escena  # la misma escena
from tests.push_pruebas import Navegador, con_estado, sin_respuesta
from tests.unit.test_observabilidad import TransporteEnMemoria


@pytest.fixture
def sentry() -> Iterator[None]:
    observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=TransporteEnMemoria
    )
    try:
        yield
    finally:
        sentry_sdk.init()


def _pedazos(secreto: str, largo: int = 12) -> list[str]:
    return [secreto[i : i + largo] for i in range(0, max(1, len(secreto) - largo + 1), largo)]


FALLOS: dict[str, Any] = {
    "302": con_estado(302, Location="https://otro.example/x"),
    "403": con_estado(403),
    "404": con_estado(404),
    "410": con_estado(410),
    "429": con_estado(429, **{"Retry-After": "60"}),
    "500": con_estado(500),
    "nada": sin_respuesta,
}


@pytest.mark.ac("AC-45.27")
async def test_ni_la_direccion_ni_las_llaves_ni_el_codigo_salen_en_ningun_sitio(
    escena: Escena,
    sentry: None,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "METRICAS_TOKEN", SecretStr("m" * 40))
    lupe, push = escena.lupe, escena.push
    todos: list[Navegador] = []
    respuestas: list[str] = []
    codigos: list[str] = []
    with caplog.at_level(logging.DEBUG):
        for clase in ("android", "iphone"):  # uno que sale bien, de punta a punta
            n, telefono = await getattr(lupe, clase)()
            todos.append(n)
            respuestas.append((await lupe.probar(telefono)).text)
            respuestas.append((await lupe.pide("POST", "/este", destino=n.destino)).text)
        for respuesta in FALLOS.values():
            n = Navegador.nuevo("android")
            push.contesta[n.destino] = respuesta
            todos.append(n)
            respuestas.append((await lupe.activar(n)).text)
        n = Navegador.nuevo("iphone")
        todos.append(n)
        codigos.append(await escena.codigo(n))
        push.contesta[n.destino] = con_estado(404)
        respuestas.append((await lupe.escribir_codigo(codigos[0])).text)
        await escena.comandas(lupe)

        # Lo que no tiene la forma que se espera tampoco se repite.
        malo = {**n.datos, "p256dh": [n.datos["p256dh"]], "auth": n.datos["auth"] * 20}
        for ruta in ("codigo", "sigo", "acuse"):
            r = await escena.cliente.post(f"{AVISOS}/{ruta}", json=malo)
            assert r.status_code == 422
            respuestas.append(r.text)
        fea = Navegador(f"{todos[0].destino}?x=%zz", n.privada, n.auth)
        respuestas.append((await lupe.activar(fea)).text)
        respuestas.append((await lupe.pide("GET", "")).text)

        # Un error que nadie previó, con la dirección en el mensaje.
        async def truena(_: Any, suscripcion: webpush.Suscripcion, *__: Any) -> None:
            raise RuntimeError(f"nadie previó {suscripcion.destino} ni {suscripcion}")

        monkeypatch.setattr(webpush.Mensajero, "enviar", truena)
        respuestas.append((await lupe.probar(telefono)).text)
        await telefonos_dueno.en_segundo_plano("probar", lambda: escena.comandas(lupe))  # type: ignore[arg-type, return-value]
        metricas = await escena.cliente.get(
            "/metrics", headers={"Authorization": f"Bearer {'m' * 40}"}
        )
        assert metricas.status_code == 200
    sentry_sdk.flush()
    eventos = list(sentry_sdk.get_client().transport.eventos)  # type: ignore[union-attr]
    assert len(eventos) == 2 and "nadie previó <aviso> ni" in repr(eventos)
    # Qué aviso fue: como argumento no llegaba (T-4.102).
    assert eventos[-1]["logentry"]["message"] == "avisos: falló probar"

    registros = [r for r in caplog.records if r.name != "asyncio"]
    formato = FormateadorJson()
    # Como sale de producción, y lo que trae cada registro que no es el del error inventado.
    registro = "\n".join(formato.format(r) for r in registros)
    crudos = "\n".join(f"{r.getMessage()} {vars(r)}" for r in registros if r.exc_info is None)
    assert "el envío a un teléfono no salió bien" in registro and "nadie previó" in registro
    for tipo in ("302", "403", "410", "429", "500", "ReadTimeout"):
        assert tipo in registro, tipo
    todo = "\n".join(
        [registro, crudos, repr(eventos), metricas.text, *respuestas, "".join(capsys.readouterr())]
    )
    for n in todos:
        for secreto in (n.destino.rsplit("/", 1)[1], n.datos["p256dh"], n.datos["auth"]):
            for pedazo in _pedazos(secreto):
                assert pedazo not in todo, n.destino
    for nombre in ("fcm.googleapis", "push.apple", "fcm/send"):
        assert nombre not in todo, nombre
    sin_guion = [c.replace("-", "") for c in codigos]
    for secreto in codigos + sin_guion:
        assert secreto not in todo
