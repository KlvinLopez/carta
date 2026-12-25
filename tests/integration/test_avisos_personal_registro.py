"""T-4.70 · la dirección de un aparato del personal y sus llaves no salen en ningún sitio: ni en el registro
completo, ni en Sentry, ni en una respuesta, enteras o por pedazos. Tampoco un acuse."""

from __future__ import annotations

import logging

import pytest
import sentry_sdk

from app.core import observabilidad, webpush
from app.core.registro import FormateadorJson
from tests.integration.test_avisos_dueno_registro import FALLOS, _pedazos
from tests.integration.test_avisos_dueno_registro import sentry as sentry  # el mismo Sentry falso
from tests.integration.test_avisos_personal import AVISOS, Aparato, Escena
from tests.integration.test_avisos_personal import escena as escena  # la misma escena
from tests.push_pruebas import Navegador


@pytest.mark.ac("AC-45.27")
async def test_la_direccion_y_las_llaves_de_un_aparato_no_salen_en_ningun_sitio(
    escena: Escena,
    sentry: None,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    respuestas: list[str] = []
    todos: list[Navegador] = []
    with caplog.at_level(logging.DEBUG):
        for respuesta in (None, *FALLOS.values()):
            a = await escena.con_avisos(escena.marisol)
            todos.append(a.navegador)
            if respuesta is not None:
                escena.push.contesta[a.navegador.destino] = respuesta
            respuestas.append((await a.pide("/avisos/este", **{"destino": todos[-1].destino})).text)
            respuestas.append((await a.pide("/avisos/prueba")).text)
        await escena.comandas()
        n = todos[0]
        acuses = [escena.push.a(n)[-1]["data"]["acuse"]]
        assert (await escena.acusa(Aparato(escena, a.id, a.rid, a.slug, a.valor, n))).is_success
        for malo_ in ([acuses[0]], acuses[0] * 9):
            r = await escena.cliente.post(f"{AVISOS}/acuse", json={"acuse": malo_})
            assert r.status_code == 422
            respuestas.append(r.text)
        malo = {**n.datos, "p256dh": [n.datos["p256dh"]], "auth": n.datos["auth"] * 20}
        for ruta in ("activar", "este"):
            r = await a.pide(f"/avisos/{ruta}", **malo, otro=n.destino)
            assert r.status_code == 422
            respuestas.append(r.text)
        r = await escena.cliente.post(f"{AVISOS}/acuse", json={"acuse": [n.destino]})
        assert r.status_code == 422
        respuestas.append(r.text)
        respuestas.append((await a.activa(Navegador(f"{n.destino}?x=%zz", n.privada, n.auth))).text)

        # Un error que nadie previó, con la dirección en el mensaje.
        async def truena(_: object, suscripcion: webpush.Suscripcion, *__: object) -> None:
            raise RuntimeError(f"nadie previó {suscripcion.destino} ni {suscripcion}")

        monkeypatch.setattr(webpush.Mensajero, "enviar", truena)
        r = await a.pide("/avisos/prueba")
        assert r.status_code == 500
        respuestas.append(r.text)
    sentry_sdk.flush()
    eventos = list(sentry_sdk.get_client().transport.eventos)  # type: ignore[union-attr]
    assert "nadie previó <aviso> ni" in repr(eventos)

    registros = [r for r in caplog.records if r.name != "asyncio"]
    formato = FormateadorJson()
    registro = "\n".join(formato.format(r) for r in registros)
    crudos = "\n".join(f"{r.getMessage()} {vars(r)}" for r in registros if r.exc_info is None)
    assert "el envío a un teléfono no salió bien" in registro
    todo = "\n".join([registro, crudos, repr(eventos), *respuestas, "".join(capsys.readouterr())])
    for n in todos:
        for secreto in (n.destino.rsplit("/", 1)[1], n.datos["p256dh"], n.datos["auth"]):
            for pedazo in _pedazos(secreto):
                assert pedazo not in todo
    for parte in acuses[0].split(".")[1:]:  # lo que dice y su firma
        for pedazo in _pedazos(parte):
            assert pedazo not in todo
    for nombre in ("fcm.googleapis", "fcm/send"):
        assert nombre not in todo, nombre


async def test_el_acuse_lleva_la_etiqueta_de_su_restaurante(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No trae ni aparato ni persona de donde sacarla: sale de la suscripción que firmó Carta."""
    a = await escena.con_avisos(escena.marisol)
    await escena.comandas()
    etiquetas: list[object] = []
    monkeypatch.setattr(observabilidad, "etiquetar_restaurante", etiquetas.append)
    await escena.cliente.post(f"{AVISOS}/acuse", json={"acuse": "x"})
    assert etiquetas == []
    assert (await escena.acusa(a)).status_code == 204
    assert etiquetas == [escena.rid]
