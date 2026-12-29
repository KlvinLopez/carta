"""T-3.27 · aparatos autorizados del personal (Spec 003, ADR-019, US-41).

- **Toda** ruta de `/op` (la lista sale de la app, como en `test_permisos_personal.py`): sin un
  aparato autorizado para el restaurante, ninguna entrega datos ni acepta un PIN, aunque la
  petición traiga una cookie `carta_personal` válida. Sin cookie, mal formada, inexistente, con
  otro secreto, dado de baja, vencido o de otro restaurante: **la misma** respuesta (cuerpo y
  cabeceras, salvo el id de la petición).
- El aparato pide su código, el dueño lo aprueba con nombre y el aparato pasa solo a la lista de
  nombres; vencido, usado o ajeno: el mismo rechazo (AC-41.1, AC-41.2, AC-41.7).
- Topes, sólo el `propietario`, vencimiento con reloj simulado (la base: `ultimo_uso_en` hacia
  atrás), un aparato un restaurante, baja que corta la línea con la escucha real, carrera de
  dos aprobaciones con dos conexiones reales y datos confirmados.
- Ni el código ni el secreto del aparato quedan en claro en la base ni en los logs.

El `cliente` de `tests/conftest.py` pone a cada petición a `/op` la cookie de un aparato
autorizado; aquí se manda `SIN_APARATO` o una cookie propia para probar lo contrario.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from http.cookies import SimpleCookie
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion import limites as limites_op
from app.api.operacion.dependencias import aparato_autorizado
from app.api.publico.limites import VentanaMovil
from app.core import observabilidad
from app.core.config import settings
from app.core.errores import ErrorCarta, servicio_ocupado
from app.core.seguridad import (
    COOKIE_APARATO,
    COOKIE_CODIGO_APARATO,
    COOKIE_PERSONAL,
    CredencialAparato,
    nuevo_secreto,
)
from app.db import async_session
from app.db.models import (
    AparatoPersonal,
    CodigoAparato,
    Comanda,
    Mesa,
    OperadorRestaurante,
    PaseAparato,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import aparatos, avisos
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from tests import auth_pruebas, fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, galleta
from tests.avisos_pruebas import LineaCruda, escucha_en_proceso
from tests.borde import activar as activar_borde
from tests.borde import via_borde
from tests.borrado_pruebas import borrado_fisico
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import Fabrica
from tests.huella_pruebas import huella
from tests.integration.test_auth_admin import rutas_api
from tests.integration.test_permisos_personal import CLASIFICACION, SIN_APARATO_NI_PERSONA
from tests.personal_pruebas import (
    alguien_espera_un_candado,
    aparato_del_valor,
    cabecera_de,
    token_de,
)

OP = "/api/v1/op"
A = "/api/v1/admin"
PIN = "1234"


def _sin_id(respuesta: Response) -> dict[str, Any]:
    error = dict(respuesta.json()["error"])
    error.pop("request_id", None)
    return error


def _cabeceras(respuesta: Response) -> dict[str, str]:
    """Las cabeceras de la respuesta salvo las que cambian por petición."""
    return {k: v for k, v in respuesta.headers.items() if k not in ("x-request-id", "date")}


def _galletas(respuesta: Response) -> SimpleCookie:
    galleta_: SimpleCookie = SimpleCookie()
    for valor in respuesta.headers.get_list("set-cookie"):
        galleta_.load(valor)
    return galleta_


def _cookie(*partes: str) -> dict[str, str]:
    return {"Cookie": "; ".join(p for p in partes if p)}


async def _dueno(sesion: AsyncSession, restaurante: Restaurante) -> dict[str, str]:
    operador = await fabricas.crear_operador(sesion, restaurante)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return auth_pruebas.cabecera_de(usuario.firebase_uid)


async def _pedir_codigo(
    cliente: AsyncClient, slug: str, *cookies: str, ip: str | None = None
) -> tuple[Response, str | None]:
    """`POST /op/aparatos/codigo`; devuelve la respuesta y la cookie de espera. Con `ip`, «por
    Cloudflare» (la prueba activa antes el borde con `activar_borde`)."""
    cabeceras = {**_cookie(*cookies), **(via_borde(ip) if ip else {})}
    respuesta = await cliente.post(f"{OP}/aparatos/codigo", json={"slug": slug}, headers=cabeceras)
    galletas = _galletas(respuesta)
    espera = galletas[COOKIE_CODIGO_APARATO].value if COOKIE_CODIGO_APARATO in galletas else None
    return respuesta, espera


async def _consultar(cliente: AsyncClient, espera: str | None) -> Response:
    cookies = f"{COOKIE_CODIGO_APARATO}={espera}" if espera else ""
    return await cliente.get(f"{OP}/aparatos/codigo", headers=_cookie(cookies))


async def _aprobar(
    cliente: AsyncClient, restaurante: Restaurante, dueno: dict[str, str], codigo: str, nombre: str
) -> Response:
    return await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/aparatos",
        json={"codigo": codigo, "nombre": nombre},
        headers=dueno,
    )


async def _autorizar_por_codigo(
    cliente: AsyncClient,
    restaurante: Restaurante,
    dueno: dict[str, str],
    nombre: str = "Tablet de la barra",
    *cookies: str,
) -> str:
    """El recorrido completo; devuelve el valor de la cookie `carta_aparato`."""
    pedido, espera = await _pedir_codigo(cliente, restaurante.slug, *cookies)
    assert pedido.status_code == 201, pedido.text
    aprobado = await _aprobar(cliente, restaurante, dueno, pedido.json()["codigo"], nombre)
    assert aprobado.status_code == 201, aprobado.text
    listo = await _consultar(cliente, espera)
    assert listo.status_code == 200 and listo.json()["estado"] == "autorizado", listo.text
    return _galletas(listo)[COOKIE_APARATO].value


async def _token(sesion: AsyncSession, persona: PersonalRestaurante, aparato: str) -> str:
    """La cookie de la persona emitida con la autorización del aparato `aparato` (AC-41.13)."""
    return await token_de(sesion, persona, aparato_id=aparato_del_valor(aparato))


async def _fila_persona(sesion: AsyncSession, persona: PersonalRestaurante) -> PersonalRestaurante:
    fila = await sesion.scalar(
        select(PersonalRestaurante)
        .where(PersonalRestaurante.id == persona.id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


# ---------------------------------------------------------------------------
# AC-41.3 · toda ruta de /op, sin aparato autorizado: nada (la prueba que fija la tarea)
# ---------------------------------------------------------------------------


def _rutas_op() -> list[tuple[str, str]]:
    rutas = []
    for ruta, api, _ in rutas_api():
        if not ruta.startswith(OP + "/"):
            continue
        for metodo in sorted(api.methods):
            if CLASIFICACION.get((metodo, ruta.removeprefix(OP))) not in SIN_APARATO_NI_PERSONA:
                rutas.append((metodo, ruta.removeprefix(OP)))
    return sorted(rutas)


RUTAS_CON_APARATO = _rutas_op()
ESTADOS = (
    "sin_cookie",
    "mal_formada",
    "inexistente",
    "otro_secreto",
    "dado_de_baja",
    "vencido",
    "de_otro_restaurante",
)


def test_la_lista_de_rutas_sale_de_la_app() -> None:
    """La parametrización no es una lista a mano: toda ruta de `/op` de `CLASIFICACION` (que
    `test_toda_ruta_de_op_esta_clasificada` ata a la app) salvo las del código del aparato
    y el acuse de un aviso, y todas dependen de `aparato_autorizado` antes que de nada más."""
    esperadas = {c for c, clase in CLASIFICACION.items() if clase not in SIN_APARATO_NI_PERSONA}
    assert set(RUTAS_CON_APARATO) == esperadas
    assert len(RUTAS_CON_APARATO) >= 28  # T-4.26 retiró aprobar y rechazar una solicitud
    for ruta, api, heredadas in rutas_api():
        if any((metodo, ruta.removeprefix(OP)) in esperadas for metodo in api.methods):
            assert heredadas and heredadas[0].dependency is aparato_autorizado, ruta


@dataclass
class Escenario:
    restaurante: Restaurante
    otro: Restaurante
    persona: PersonalRestaurante
    token: str
    mesa: Mesa
    platillo: Platillo


@pytest.fixture
async def escenario(
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
    mesa: Mesa,
    platillo: Platillo,
) -> Escenario:
    persona = await fabrica_personal(restaurante, nombre="Marisol", rol="capitan")
    return Escenario(
        restaurante=restaurante,
        otro=await fabrica_restaurante(),
        persona=persona,
        token=await token_de(sesion, persona),
        mesa=mesa,
        platillo=platillo,
    )


async def _cookie_de_aparato(sesion: AsyncSession, e: Escenario, estado: str) -> str:
    """El valor de `carta_aparato` en cada estado sin autorización para `e.restaurante`."""
    if estado == "sin_cookie":
        return ""
    if estado == "mal_formada":
        return galleta("no-es-una-credencial")
    if estado == "inexistente":
        return galleta(CredencialAparato(uuid4(), nuevo_secreto()).valor)
    if estado == "de_otro_restaurante":
        _, valor = await autorizar(sesion, e.otro.id)
        return galleta(valor)
    aparato, valor = await autorizar(sesion, e.restaurante.id)
    if estado == "otro_secreto":
        return galleta(CredencialAparato(aparato.id, nuevo_secreto()).valor)
    if estado == "dado_de_baja":
        await sesion.execute(
            text(
                "UPDATE aparato_personal SET activo = false, baja_en = now(), "
                "motivo_baja = 'dueno' WHERE id = :a"
            ),
            {"a": aparato.id},
        )
    else:  # vencido: 3 días sin usarse con el reloj de la base movido hacia atrás
        await sesion.execute(
            text(
                "UPDATE aparato_personal SET ultimo_uso_en = now() - interval '3 days 1 second' "
                "WHERE id = :a"
            ),
            {"a": aparato.id},
        )
    await sesion.commit()
    return galleta(valor)


def _url_y_cuerpo(e: Escenario, metodo: str, ruta: str) -> tuple[str, Any]:
    url = OP + re.sub(r"\{[^}]+\}", str(uuid4()), ruta)
    if ruta.startswith("/personal/{slug}"):
        return OP + ruta.replace("{slug}", e.restaurante.slug), None
    if ruta == "/entrar":
        # El PIN **bueno** de la persona: aun así no entra.
        return url, {"slug": e.restaurante.slug, "personal_id": str(e.persona.id), "pin": PIN}
    if metodo == "GET":
        return url, None
    if ruta.endswith("/disponible"):
        return url, {"disponible": False}
    if ruta.endswith("/entrada"):
        return url, {"sesion_id": str(uuid4()), "cerrada": True}
    if ruta.endswith("/liberar"):
        return url, {"sesion_id": str(uuid4()), "con_cargos": False}
    if ruta.endswith("/pasar-cuenta"):
        return url, {"sesion_id": str(uuid4()), "destino_miembro_id": str(uuid4())}
    if ruta.startswith(("/mesas/", "/miembros/", "/items/")):
        return url, {"sesion_id": str(uuid4())}
    return url, None


@pytest.mark.ac("AC-41.3")
@pytest.mark.ac("AC-41.9")
@pytest.mark.ac("AC-41.11")
@pytest.mark.parametrize(
    ("metodo", "ruta"), RUTAS_CON_APARATO, ids=[f"{m} {r}" for m, r in RUTAS_CON_APARATO]
)
async def test_sin_aparato_autorizado_ninguna_ruta_de_op_entrega_nada(
    cliente: AsyncClient, sesion: AsyncSession, escenario: Escenario, metodo: str, ruta: str
) -> None:
    """Con la cookie `carta_personal` **válida** de una capitana del restaurante y, en
    `entrar`, su PIN bueno: el mismo 403 en los siete estados del aparato, sin cookies nuevas,
    sin tocar a la persona. Con un aparato autorizado la misma petición pasa de esa barrera
    (la prueba no es vacía)."""
    e = escenario
    url, cuerpo = _url_y_cuerpo(e, metodo, ruta)
    personal = f"{COOKIE_PERSONAL}={e.token}"
    referencia: Response | None = None
    for estado in ESTADOS:
        aparato = await _cookie_de_aparato(sesion, e, estado)
        respuesta = await cliente.request(
            metodo,
            url,
            json=cuerpo,
            headers={**_cookie(personal, aparato), SIN_APARATO: "1"},
        )
        assert respuesta.status_code == 403, (estado, respuesta.text)
        assert _sin_id(respuesta)["codigo"] == "APARATO_NO_AUTORIZADO"
        assert "set-cookie" not in respuesta.headers, estado
        if referencia is None:
            referencia = respuesta
        assert _sin_id(respuesta) == _sin_id(referencia), estado
        assert _cabeceras(respuesta) == _cabeceras(referencia), estado
    fila = await _fila_persona(sesion, e.persona)
    assert (fila.intentos_fallidos, fila.bloqueado_hasta, fila.ultimo_acceso_en) == (0, None, None)
    # Control: con un aparato autorizado del restaurante, esa barrera ya no está.
    _, bueno = await autorizar(sesion, e.restaurante.id)
    respuesta = await cliente.request(
        metodo, url, json=cuerpo, headers=_cookie(personal, galleta(bueno))
    )
    if respuesta.headers.get("content-type", "").startswith("application/json"):
        datos = respuesta.json()
        error = datos.get("error", {}) if isinstance(datos, dict) else {}
        assert error.get("codigo") != "APARATO_NO_AUTORIZADO", respuesta.text
    else:
        assert respuesta.status_code < 400, respuesta.text


@pytest.mark.ac("AC-41.3")
async def test_cinco_pin_malos_desde_un_aparato_sin_autorizar_no_bloquean_a_nadie(
    cliente: AsyncClient, sesion: AsyncSession, escenario: Escenario
) -> None:
    """Escenario de AC-41.3: desde fuera, cinco PIN incorrectos de Marisol no la bloquean."""
    e = escenario
    for _ in range(6):
        respuesta = await cliente.post(
            f"{OP}/entrar",
            json={"slug": e.restaurante.slug, "personal_id": str(e.persona.id), "pin": "9999"},
            headers={SIN_APARATO: "1"},
        )
        assert respuesta.status_code == 403
    fila = await _fila_persona(sesion, e.persona)
    assert (fila.intentos_fallidos, fila.bloqueado_hasta) == (0, None)
    # Y desde un aparato del restaurante entra con su PIN como siempre (AC-41.4).
    entra = await cliente.post(
        f"{OP}/entrar",
        json={"slug": e.restaurante.slug, "personal_id": str(e.persona.id), "pin": PIN},
    )
    assert entra.status_code == 200, entra.text


# ---------------------------------------------------------------------------
# AC-41.1, AC-41.2, AC-41.7 · el código y su aprobación
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.1")
@pytest.mark.ac("AC-41.2")
async def test_el_aparato_pide_un_codigo_y_pasa_solo_a_la_lista_de_nombres(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    dueno = await _dueno(sesion, restaurante)
    # Sin autorizar: ni la lista de nombres.
    lista = await cliente.get(f"{OP}/personal/{restaurante.slug}", headers={SIN_APARATO: "1"})
    assert lista.status_code == 403 and "Marisol" not in lista.text
    pedido, espera = await _pedir_codigo(cliente, restaurante.slug)
    assert pedido.status_code == 201, pedido.text
    datos = pedido.json()
    assert set(datos) == {"codigo", "vence_en", "consulta_cada_s"}
    assert re.fullmatch(r"[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}", datos["codigo"])
    assert datos["consulta_cada_s"] == 5
    assert "Marisol" not in pedido.text
    assert pedido.headers["cache-control"] == "private, no-store"
    morsel = _galletas(pedido)[COOKIE_CODIGO_APARATO]
    assert morsel["httponly"] and morsel["secure"]
    assert morsel["samesite"].lower() == "strict" and morsel["path"] == "/api/v1/op"
    fila = await sesion.scalar(
        select(CodigoAparato).where(CodigoAparato.restaurante_id == restaurante.id)
    )
    assert fila is not None
    assert (fila.vence_en - fila.creado_en).total_seconds() == 600  # 10 min [supuesto]
    assert (await _consultar(cliente, espera)).json() == {
        "estado": "pendiente",
        "vence_en": datos["vence_en"],
        "restaurante": None,
    }
    # El dueño lo escribe en minúsculas y sin guion: vale igual.
    escrito = datos["codigo"].replace("-", "").lower()
    aprobado = await _aprobar(cliente, restaurante, dueno, escrito, "Teléfono de Marisol")
    assert aprobado.status_code == 201, aprobado.text
    assert aprobado.json()["nombre"] == "Teléfono de Marisol"
    listo = await _consultar(cliente, espera)
    assert listo.status_code == 200
    assert listo.json() == {
        "estado": "autorizado",
        "vence_en": None,
        "restaurante": {"nombre": restaurante.nombre, "slug": restaurante.slug},
    }
    galletas = _galletas(listo)
    aparato = galletas[COOKIE_APARATO]
    assert aparato["httponly"] and aparato["secure"] and aparato["samesite"].lower() == "strict"
    assert aparato["path"] == "/api/v1/op"
    assert galletas[COOKIE_CODIGO_APARATO].value in ("", '""')  # la de espera se borra
    # Sin escanear nada más: la lista de nombres.
    nombres = await cliente.get(
        f"{OP}/personal/{restaurante.slug}", headers=_cookie(galleta(aparato.value))
    )
    assert nombres.status_code == 200
    assert [p["nombre"] for p in nombres.json()["personas"]] == ["Marisol"]
    # Dentro del margen se puede recoger otra vez (respuesta perdida): la misma credencial.
    otra_vez = await _consultar(cliente, espera)
    assert otra_vez.status_code == 200
    assert _galletas(otra_vez)[COOKIE_APARATO].value == aparato.value
    _ = marisol


@pytest.mark.ac("AC-41.2")
async def test_si_no_se_puede_armar_la_respuesta_el_codigo_queda_sin_aprobar(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Si no, el dueño lee un error con el aparato ya autorizado, y al repetir, que el código no sirve."""

    async def no_se_puede(*_: Any) -> Any:
        raise servicio_ocupado("Ocupado.", 1)

    dueno = await _dueno(sesion, restaurante)
    pedido, espera = await _pedir_codigo(cliente, restaurante.slug)
    codigo = pedido.json()["codigo"]
    with monkeypatch.context() as roto:
        roto.setattr(aparatos, "_vistas", no_se_puede)
        fallida = await _aprobar(cliente, restaurante, dueno, codigo, "Barra")
    assert fallida.status_code == 503, fallida.text
    assert (await _consultar(cliente, espera)).json()["estado"] == "pendiente"
    otra_vez = await _aprobar(cliente, restaurante, dueno, codigo, "Barra")
    assert otra_vez.status_code == 201, otra_vez.text


@pytest.mark.ac("AC-41.7")
async def test_un_codigo_vencido_usado_o_ajeno_da_el_mismo_rechazo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
) -> None:
    dueno = await _dueno(sesion, restaurante)
    otro = await fabrica_restaurante()
    usado, _ = await _pedir_codigo(cliente, restaurante.slug)
    assert (
        await _aprobar(cliente, restaurante, dueno, usado.json()["codigo"], "A")
    ).status_code == 201
    vencido, espera_vencida = await _pedir_codigo(cliente, restaurante.slug)
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = now() - interval '11 minutes', "
            "vence_en = now() - interval '1 minute' WHERE aprobado_en IS NULL "
            "AND restaurante_id = :r"
        ),
        {"r": restaurante.id},
    )
    await sesion.commit()
    ajeno, _ = await _pedir_codigo(cliente, otro.slug)
    rechazos = []
    for codigo in (
        usado.json()["codigo"],
        vencido.json()["codigo"],
        ajeno.json()["codigo"],
        "ZZZZ-ZZZZ",
        "no tiene forma",
    ):
        respuesta = await _aprobar(cliente, restaurante, dueno, codigo, "B")
        assert respuesta.status_code == 409, respuesta.text
        rechazos.append(_sin_id(respuesta))
    assert all(r == rechazos[0] for r in rechazos)
    assert rechazos[0]["codigo"] == "CODIGO_NO_VALIDO"
    assert rechazos[0]["mensaje"] == "Ese código ya no sirve; pide uno nuevo en el aparato."
    # El aparato con el código vencido pide uno nuevo.
    assert (await _consultar(cliente, espera_vencida)).status_code == 410
    nuevo, _ = await _pedir_codigo(cliente, restaurante.slug)
    assert nuevo.status_code == 201
    # Sólo el primero creó un aparato.
    filas = await sesion.scalars(
        select(AparatoPersonal).where(AparatoPersonal.restaurante_id == restaurante.id)
    )
    assert [a.nombre for a in filas.all()] == ["A"]


async def test_pedir_otro_codigo_vence_el_anterior_y_uno_ya_autorizado_no_pide(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    dueno = await _dueno(sesion, restaurante)
    primero, espera = await _pedir_codigo(cliente, restaurante.slug)
    segundo, _ = await _pedir_codigo(cliente, restaurante.slug, f"{COOKIE_CODIGO_APARATO}={espera}")
    assert segundo.status_code == 201
    assert (await _consultar(cliente, espera)).status_code == 410
    respuesta = await _aprobar(cliente, restaurante, dueno, primero.json()["codigo"], "X")
    assert respuesta.status_code == 409
    aparato = await _autorizar_por_codigo(cliente, restaurante, dueno)
    repetido, _ = await _pedir_codigo(cliente, restaurante.slug, galleta(aparato))
    assert repetido.status_code == 409
    assert _sin_id(repetido)["codigo"] == "APARATO_YA_AUTORIZADO"
    inexistente, _ = await _pedir_codigo(cliente, "no-existe")
    assert inexistente.status_code == 404


# ---------------------------------------------------------------------------
# AC-41.8 · topes
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.8")
async def test_topes_de_codigos_pendientes_y_de_aparatos(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    activar_borde(monkeypatch)
    dueno = await _dueno(sesion, restaurante)
    codigos = []
    for i in range(aparatos.MAX_PENDIENTES):  # desde 10 redes distintas: el tope del restaurante
        pedido, _ = await _pedir_codigo(cliente, restaurante.slug, ip=f"203.0.113.{i + 1}")
        assert pedido.status_code == 201
        codigos.append(pedido.json()["codigo"])
    lleno, espera = await _pedir_codigo(cliente, restaurante.slug, ip="198.51.100.1")
    assert lleno.status_code == 409 and espera is None
    assert _sin_id(lleno)["codigo"] == "DEMASIADOS_CODIGOS"
    assert "dueño" in _sin_id(lleno)["mensaje"]
    pendientes = await sesion.scalar(
        text("SELECT count(*) FROM codigo_aparato WHERE restaurante_id = :r"),
        {"r": restaurante.id},
    )
    assert pendientes == aparatos.MAX_PENDIENTES
    # 20 autorizados: el panel pide dar de baja uno antes de autorizar otro.
    for i in range(aparatos.MAX_APARATOS - 1):
        await autorizar(sesion, restaurante.id, nombre=f"Aparato {i}")
    assert (await _aprobar(cliente, restaurante, dueno, codigos[0], "El 20")).status_code == 201
    respuesta = await _aprobar(cliente, restaurante, dueno, codigos[1], "El 21")
    assert respuesta.status_code == 409
    assert _sin_id(respuesta)["codigo"] == "DEMASIADOS_APARATOS"
    assert "Da de baja" in _sin_id(respuesta)["mensaje"]
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert len(lista.json()["aparatos"]) == 20 and lista.json()["maximo"] == 20


# ---------------------------------------------------------------------------
# AC-41.10 · sólo el propietario
# ---------------------------------------------------------------------------

RUTAS_DEL_DUENO = sorted(
    (metodo, ruta)
    for ruta, api, _ in rutas_api()
    if ruta.startswith(A) and "/aparatos" in ruta
    for metodo in api.methods
)


def test_las_rutas_del_dueno_salen_de_la_app() -> None:
    assert len(RUTAS_DEL_DUENO) == 6  # la sexta, «Usar este teléfono» (T-4.64)


@pytest.mark.ac("AC-41.10")
@pytest.mark.parametrize(
    ("metodo", "ruta"), RUTAS_DEL_DUENO, ids=[f"{m} {r}" for m, r in RUTAS_DEL_DUENO]
)
@pytest.mark.parametrize("quien", ["gerente", "carta_ops", "dueno_de_otro", "dueno_inactivo"])
async def test_solo_el_propietario_autoriza_renombra_y_da_de_baja(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    metodo: str,
    ruta: str,
    quien: str,
) -> None:
    """Para cualquiera que no sea el `propietario` activo, el 404 de un restaurante que no
    existe; la base queda igual."""
    aparato, _ = await autorizar(sesion, restaurante.id, nombre="Tablet")
    pedido, _ = await _pedir_codigo(cliente, restaurante.slug)
    if quien == "dueno_de_otro":
        operador = await fabricas.crear_operador(sesion, await fabrica_restaurante())
    elif quien == "dueno_inactivo":
        operador = await fabricas.crear_operador(sesion, restaurante, activo=False)
    else:
        operador = await fabricas.crear_operador(sesion, restaurante, rol=RolOperador(quien))
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    cabecera = auth_pruebas.cabecera_de(usuario.firebase_uid)
    url = ruta.replace("{rid}", str(restaurante.id)).replace("{aparato_id}", str(aparato.id))
    cuerpo = {"codigo": pedido.json()["codigo"], "nombre": "Otra"} if metodo == "POST" else None
    if metodo == "PATCH":
        cuerpo = {"nombre": "Otra"}
    if url.endswith(("/baja", "/pase")):
        cuerpo = None
    respuesta = await cliente.request(metodo, url, json=cuerpo, headers=cabecera)
    ajeno = await cliente.request(
        metodo, url.replace(str(restaurante.id), str(uuid4())), json=cuerpo, headers=cabecera
    )
    assert respuesta.status_code == 404, respuesta.text
    assert _sin_id(respuesta) == _sin_id(ajeno)
    fila = await sesion.scalar(
        select(AparatoPersonal)
        .where(AparatoPersonal.id == aparato.id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None and (fila.nombre, fila.activo) == ("Tablet", True)
    cuantos = await sesion.scalar(
        text("SELECT count(*) FROM aparato_personal WHERE restaurante_id = :r"),
        {"r": restaurante.id},
    )
    assert cuantos == 1


# ---------------------------------------------------------------------------
# AC-41.4, AC-41.6 · la lista del dueño y la tablet compartida
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.4")
@pytest.mark.ac("AC-41.6")
async def test_la_tablet_compartida_y_la_lista_del_dueno(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    mesa: Mesa,
    platillo: Platillo,
) -> None:
    dueno = await _dueno(sesion, restaurante)
    ernesto = await fabrica_personal(restaurante, nombre="Ernesto", rol="capitan")
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    tablet = await _autorizar_por_codigo(cliente, restaurante, dueno, "Tablet de la barra")
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    autores = []
    for persona in (ernesto, marisol):
        entra = await cliente.post(
            f"{OP}/entrar",
            json={"slug": restaurante.slug, "personal_id": str(persona.id), "pin": PIN},
            headers=_cookie(galleta(tablet)),
        )
        assert entra.status_code == 200, entra.text
        cookie = _galletas(entra)[COOKIE_PERSONAL].value
        autores.append(cookie)
    atendida = await cliente.post(
        f"{OP}/comandas/{comanda_id}/atender",
        headers=_cookie(f"{COOKIE_PERSONAL}={autores[1]}", galleta(tablet)),
    )
    assert atendida.status_code == 200
    assert atendida.json()["atendida_por"] == "Marisol"
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert lista.status_code == 200
    (fila,) = lista.json()["aparatos"]
    assert fila["nombre"] == "Tablet de la barra"
    assert fila["ultima_persona"] == {"id": str(marisol.id), "nombre": "Marisol"}
    assert set(fila) == {
        "id",
        "nombre",
        "autorizado_en",
        "ultimo_uso_en",
        "vence_en",
        "ultima_persona",
    }
    renombrado = await cliente.patch(
        f"{A}/restaurantes/{restaurante.id}/aparatos/{fila['id']}",
        json={"nombre": "  Barra  "},
        headers=dueno,
    )
    assert renombrado.status_code == 200 and renombrado.json()["nombre"] == "Barra"


# ---------------------------------------------------------------------------
# AC-41.5 · la baja saca a quien esté dentro y corta la línea
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.5")
async def test_la_baja_saca_en_la_siguiente_peticion_y_conserva_al_autor(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    mesa: Mesa,
    platillo: Platillo,
) -> None:
    dueno = await _dueno(sesion, restaurante)
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    telefono = await _autorizar_por_codigo(cliente, restaurante, dueno, "Teléfono de Marisol")
    cabecera = _cookie(
        f"{COOKIE_PERSONAL}={await _token(sesion, marisol, telefono)}", galleta(telefono)
    )
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    hecho = await cliente.post(f"{OP}/comandas/{comanda_id}/atender", headers=cabecera)
    assert hecho.status_code == 200
    (fila,) = (
        await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    ).json()["aparatos"]
    baja = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/aparatos/{fila['id']}/baja", headers=dueno
    )
    assert baja.status_code == 204
    fuera = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert fuera.status_code == 403
    assert _sin_id(fuera)["codigo"] == "APARATO_NO_AUTORIZADO"
    # Y de nuevo el aviso con código (AC-41.1).
    assert (await _pedir_codigo(cliente, restaurante.slug, galleta(telefono)))[0].status_code == 201
    autor = await sesion.scalar(
        select(Comanda.atendida_por_personal_id).where(Comanda.id == comanda_id)
    )
    assert autor == marisol.id
    registro = await sesion.get(AparatoPersonal, UUID(fila["id"]), populate_existing=True)
    assert registro is not None
    assert (registro.activo, registro.motivo_baja) == (False, "dueno")
    assert registro.baja_en is not None  # regla dura 9: el registro se conserva
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert lista.json()["aparatos"] == []
    otra_baja = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/aparatos/{fila['id']}/baja", headers=dueno
    )
    assert otra_baja.status_code == 404


@dataclass
class LocalConfirmado:
    restaurante_id: UUID
    usuario_id: UUID
    persona: PersonalRestaurante
    token: str
    aparato: AparatoPersonal
    cookie: str


@pytest.fixture
async def confirmado(esquema_migrado: str) -> AsyncIterator[LocalConfirmado]:
    """Datos **confirmados** (los avisos sólo salen al confirmar); se borran al final."""
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        operador = await fabricas.crear_operador(s, restaurante)
        persona = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
        aparato, cookie = await autorizar(s, restaurante.id, nombre="Teléfono de Marisol")
        token = await token_de(s, persona, aparato_id=aparato.id)
        datos = LocalConfirmado(
            restaurante.id, operador.usuario_id, persona, token, aparato, cookie
        )
    try:
        yield datos
    finally:
        async with async_session() as s:
            async with borrado_fisico(s):
                await s.execute(
                    text("DELETE FROM restaurante WHERE id = :r"), {"r": datos.restaurante_id}
                )
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": datos.usuario_id})
            await s.commit()


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for escucha in escucha_en_proceso():
        yield escucha


def _linea(local: LocalConfirmado) -> LineaCruda:
    return LineaCruda(
        local.token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=local.cookie
    )


@pytest.mark.ac("AC-41.5")
async def test_la_baja_corta_la_linea_en_el_siguiente_aviso(
    confirmado: LocalConfirmado, escucha: avisos.Escucha
) -> None:
    """Con la escucha real: la baja avisa (`tr_aviso_aparato_personal`) y la línea recibe
    `fin` con `aparato_no_autorizado`."""
    linea = await _linea(confirmado).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        async with async_session() as s:
            await aparatos.dar_de_baja(
                s, confirmado.restaurante_id, confirmado.usuario_id, confirmado.aparato.id
            )
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "aparato_no_autorizado")
        await linea.esperar_fin()
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-41.11")
async def test_el_vencimiento_corta_la_linea_en_el_siguiente_latido(
    confirmado: LocalConfirmado, escucha: avisos.Escucha, monkeypatch: pytest.MonkeyPatch
) -> None:
    """3 días sin usarse no avisan (es el reloj): lo ve el latido, que relee de la base. La
    prueba adelanta el reloj moviendo `ultimo_uso_en` hacia atrás; el de la memoria del piso
    (T-4.4) se adelanta lo mismo: la foto no vive más allá del primer aparato que vence
    (`FotoRestaurante.caduca_en`), así que el latido vuelve a la base."""
    import time

    from app.core.config import settings

    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 0.5)
    linea = await _linea(confirmado).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        async with async_session() as s:
            await s.execute(
                text(
                    "UPDATE aparato_personal SET ultimo_uso_en = now() - interval '3 days 1 second' "
                    "WHERE id = :a"
                ),
                {"a": confirmado.aparato.id},
            )
            await s.commit()
        adelanto = 3 * 86_400 + 1
        monkeypatch.setattr(avisos.memoria_piso, "reloj", lambda: time.monotonic() + adelanto)
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "aparato_no_autorizado")
    finally:
        await linea.cerrar()


ACCIONES_TRAS_CANDADO = ["atender", "servir", "atender_llamada", "disponible", "todo_bien"]


@pytest.mark.ac("AC-41.5")
@pytest.mark.parametrize("accion", ACCIONES_TRAS_CANDADO)
async def test_una_baja_mientras_la_accion_espera_su_candado_no_deja_nada_hecho(
    motor_pruebas: Any, accion: str
) -> None:
    """Nota 11 de la maestra: la acción espera su candado (la sesión; el platillo en
    «Agotado»); mientras, el dueño da de baja el aparato. Al soltarse, la acción no se hace (el
    403 del aparato). `todo_bien` es una acción de la mesa (`entrada.autor_activo`, la misma
    comprobación de todas las de `mesa.py`)."""
    from app.services import entrada
    from tests.comanda_pruebas import mesa_confirmada

    async with mesa_confirmada(motor_pruebas) as real:
        invitado = await real.comensal()
        await real.agregar(invitado)
        await real.confirmar(invitado)
        async with real.fabrica() as s:
            restaurante = await s.get(Restaurante, real.restaurante_id)
            assert restaurante is not None
            persona = await fabricas.crear_personal(s, restaurante)
            operador = await fabricas.crear_operador(s, restaurante)
            aparato, _ = await autorizar(s, real.restaurante_id)
            llamada = await fabricas.crear_llamada(s, invitado.sesion_id)
            comanda_id = await s.scalar(
                select(Comanda.id).where(Comanda.sesion_id == invitado.sesion_id)
            )
        assert comanda_id is not None
        rid, sid = real.restaurante_id, invitado.sesion_id
        try:

            async def hacer() -> object:
                async with real.fabrica() as s:
                    if accion in ("atender", "servir"):
                        funcion = getattr(servicio_comanda, accion)
                        return await funcion(s, rid, comanda_id, persona.id, aparato_id=aparato.id)
                    if accion == "atender_llamada":
                        return await servicio_comanda.atender_llamada(
                            s, rid, llamada.id, persona.id, aparato_id=aparato.id
                        )
                    if accion == "disponible":
                        return await servicio_comanda.cambiar_disponible(
                            s, rid, real.platillo_id, False, persona.id, aparato_id=aparato.id
                        )
                    autor = entrada.AutorPersonal(personal_id=persona.id, aparato_id=aparato.id)
                    return await entrada.todo_bien(s, rid, sid, autor)

            if accion == "disponible":
                candado_sql, clave = (
                    "SELECT id FROM platillo WHERE id = :x FOR UPDATE",
                    real.platillo_id,
                )
            else:
                candado_sql, clave = "SELECT id FROM sesion_grupal WHERE id = :x FOR UPDATE", sid
            async with real.fabrica() as candado:
                await candado.execute(text(candado_sql), {"x": clave})
                tarea = asyncio.create_task(hacer())
                await alguien_espera_un_candado()
                async with real.fabrica() as s:
                    await aparatos.dar_de_baja(s, rid, operador.usuario_id, aparato.id)
                await candado.rollback()
            with pytest.raises(Exception) as error:
                await asyncio.wait_for(tarea, 5)
            assert getattr(error.value, "codigo", None) == "APARATO_NO_AUTORIZADO"
            async with real.fabrica() as s:
                estado = await s.scalar(
                    text("SELECT estado::text FROM comanda WHERE id = :c"), {"c": comanda_id}
                )
                atendida = await s.scalar(
                    text("SELECT atendida_en FROM llamada_mesero WHERE id = :l"), {"l": llamada.id}
                )
                disponible = await s.scalar(
                    text("SELECT disponible FROM platillo WHERE id = :p"), {"p": real.platillo_id}
                )
                marcas = await s.scalar(
                    text(
                        "SELECT count(*) FROM marca_ciclo WHERE sesion_id = :s "
                        "AND paso = 'todo_bien'"
                    ),
                    {"s": sid},
                )
            assert (estado, atendida, disponible, marcas) == ("abierta", None, True, 0)
        finally:
            # `mesa_confirmada` borra el restaurante (y al operador), no la cuenta del dueño.
            async with real.fabrica() as s:
                async with borrado_fisico(s):
                    await s.execute(
                        text("DELETE FROM operador_restaurante WHERE id = :o"), {"o": operador.id}
                    )
                    await s.execute(
                        text("DELETE FROM usuario WHERE id = :u"), {"u": operador.usuario_id}
                    )
                await s.commit()


# ---------------------------------------------------------------------------
# AC-41.11 · 3 días sin usarse
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.11")
async def test_tres_dias_sin_usarse_lo_dejan_fuera_y_usarlo_lo_renueva(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
) -> None:
    dueno = await _dueno(sesion, restaurante)
    persona = await fabrica_personal(restaurante)
    terraza, cookie = await autorizar(sesion, restaurante.id, nombre="Tablet de la terraza")
    cabecera = _cookie(
        f"{COOKIE_PERSONAL}={await _token(sesion, persona, cookie)}", galleta(cookie)
    )

    async def mover(intervalo: str) -> None:
        await sesion.execute(
            text(
                f"UPDATE aparato_personal SET ultimo_uso_en = now() - interval '{intervalo}' "
                "WHERE id = :a"
            ),
            {"a": terraza.id},
        )
        await sesion.commit()

    # Casi 3 días: todavía entra, y usarlo renueva el último uso.
    await mover("2 days 23 hours")
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    usado = await sesion.scalar(
        text("SELECT now() - ultimo_uso_en FROM aparato_personal WHERE id = :a"),
        {"a": terraza.id},
    )
    assert usado.total_seconds() < 60
    # Uso reciente: no se vuelve a escribir en cada petición (ADR-019 punto 4).
    await mover("1 minute")
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    usado = await sesion.scalar(
        text("SELECT now() - ultimo_uso_en FROM aparato_personal WHERE id = :a"),
        {"a": terraza.id},
    )
    assert usado.total_seconds() >= 60
    # Del domingo 23:00 al jueves 12:00: fuera, y fuera de la lista del dueño.
    await mover("3 days 13 hours")
    fuera = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert fuera.status_code == 403
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert lista.json()["aparatos"] == []
    # Su aviso con código nuevo (AC-41.1).
    assert (await _pedir_codigo(cliente, restaurante.slug, galleta(cookie)))[0].status_code == 201


# ---------------------------------------------------------------------------
# AC-41.12 · un aparato, un restaurante
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.12")
@pytest.mark.ac("AC-41.9")
async def test_autorizarlo_en_otro_restaurante_le_quita_el_primero(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    ceiba = restaurante
    otro = await fabrica_restaurante()
    lupe = await _dueno(sesion, ceiba)
    dueno_otro = await _dueno(sesion, otro)
    luis = await fabrica_personal(ceiba, nombre="Luis")
    telefono = await _autorizar_por_codigo(cliente, ceiba, lupe, "Teléfono de Luis")
    en_ceiba = _cookie(
        f"{COOKIE_PERSONAL}={await _token(sesion, luis, telefono)}", galleta(telefono)
    )
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    # AC-41.9: en la entrada del otro, como no autorizado; pedir el código no le quita La Ceiba.
    ajena = await cliente.get(f"{OP}/personal/{otro.slug}", headers=_cookie(galleta(telefono)))
    assert ajena.status_code == 403
    pedido, espera = await _pedir_codigo(cliente, otro.slug, galleta(telefono))
    assert pedido.status_code == 201
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    aprobado = await _aprobar(cliente, otro, dueno_otro, pedido.json()["codigo"], "Luis")
    assert aprobado.status_code == 201
    # Aprobar no basta (ronda de la maestra, B2): hasta recoger la credencial nueva, sigue
    # valiendo en La Ceiba.
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    listo = await _consultar(cliente, espera)
    assert listo.status_code == 200
    # Al recogerla, ya no entra a La Ceiba desde ese teléfono, y Doña Lupe deja de verlo.
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 403
    lista = await cliente.get(f"{A}/restaurantes/{ceiba.id}/aparatos", headers=lupe)
    assert lista.json()["aparatos"] == []
    viejo = await sesion.scalar(
        select(AparatoPersonal)
        .where(AparatoPersonal.restaurante_id == ceiba.id)
        .execution_options(populate_existing=True)
    )
    assert viejo is not None and (viejo.activo, viejo.motivo_baja) == (False, "otro_restaurante")
    # Con su nueva credencial opera el otro restaurante.
    nuevo = _galletas(listo)[COOKIE_APARATO].value
    assert (
        await cliente.get(f"{OP}/personal/{otro.slug}", headers=_cookie(galleta(nuevo)))
    ).status_code == 200
    assert (
        await cliente.get(f"{OP}/personal/{ceiba.slug}", headers=_cookie(galleta(nuevo)))
    ).status_code == 403


# ---------------------------------------------------------------------------
# Carrera: aprobar el mismo código dos veces a la vez (dos conexiones reales)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.7")
async def test_dos_aprobaciones_del_mismo_codigo_a_la_vez_dejan_un_solo_aparato(
    esquema_migrado: str,
) -> None:
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        operador = await fabricas.crear_operador(s, restaurante)
        nuevo = await aparatos.pedir_codigo(s, restaurante, None, None)
    rid, uid = restaurante.id, operador.usuario_id
    try:
        llegaron = asyncio.Event()
        juntos = 0

        async def aprobar(nombre: str) -> str:
            nonlocal juntos
            async with async_session() as s:
                # Las dos conexiones abiertas y listas antes de empezar.
                await s.execute(text("SELECT 1"))
                juntos += 1
                if juntos == 2:
                    llegaron.set()
                await llegaron.wait()
                try:
                    await aparatos.aprobar(s, rid, uid, nuevo.codigo, nombre)
                    return "ok"
                except Exception as error:  # noqa: BLE001
                    return str(getattr(error, "codigo", error))

        resultados = await asyncio.gather(aprobar("Uno"), aprobar("Dos"))
        assert sorted(resultados) == ["CODIGO_NO_VALIDO", "ok"]
        async with async_session() as s:
            cuantos = await s.scalar(
                text("SELECT count(*) FROM aparato_personal WHERE restaurante_id = :r"),
                {"r": rid},
            )
        assert cuantos == 1
    finally:
        async with async_session() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
            await s.commit()


# ---------------------------------------------------------------------------
# El código y el secreto, nunca en claro
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.1")
async def test_ni_el_codigo_ni_el_secreto_quedan_en_claro(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level("DEBUG")
    dueno = await _dueno(sesion, restaurante)
    pedido, espera = await _pedir_codigo(cliente, restaurante.slug)
    codigo = pedido.json()["codigo"]
    assert espera is not None
    secreto = espera.partition(".")[2]
    aprobado = await _aprobar(cliente, restaurante, dueno, codigo, "Tablet")
    assert aprobado.status_code == 201
    listo = await _consultar(cliente, espera)
    assert listo.status_code == 200
    filas = (
        (
            await sesion.execute(
                text(
                    "SELECT to_jsonb(c)::text FROM codigo_aparato c WHERE restaurante_id = :r "
                    "UNION ALL SELECT to_jsonb(a)::text FROM aparato_personal a "
                    "WHERE restaurante_id = :r"
                ),
                {"r": restaurante.id},
            )
        )
        .scalars()
        .all()
    )
    assert len(filas) == 2
    volcado = "\n".join(filas)
    salida = capsys.readouterr().out
    for en_claro in (codigo, codigo.replace("-", ""), secreto):
        assert en_claro not in volcado
        assert en_claro not in caplog.text
        assert en_claro not in salida


async def test_los_codigos_vencidos_se_purgan_tras_un_dia(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """03 §7: un código vencido hace más de un día se borra; un aparato, nunca."""
    viejo = await aparatos.pedir_codigo(sesion, restaurante, None, None)
    reciente = await aparatos.pedir_codigo(sesion, restaurante, None, None)
    vencido_hace_poco = await aparatos.pedir_codigo(sesion, restaurante, None, None)
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = now() - interval '2 days', "
            "vence_en = now() - interval '1 day 1 minute' WHERE id = :c"
        ),
        {"c": viejo.credencial.id},
    )
    # Vencido hace 1 h: todavía no toca purgarlo (sólo tras un día).
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = now() - interval '2 hours', "
            "vence_en = now() - interval '1 hour' WHERE id = :c"
        ),
        {"c": vencido_hace_poco.credencial.id},
    )
    await sesion.commit()
    aparato, _ = await autorizar(sesion, restaurante.id)
    assert await aparatos.purgar_codigos(sesion, lote=1) == 1
    quedan = await sesion.scalars(
        select(CodigoAparato.id).where(CodigoAparato.restaurante_id == restaurante.id)
    )
    assert set(quedan.all()) == {reciente.credencial.id, vencido_hace_poco.credencial.id}
    assert await sesion.get(AparatoPersonal, aparato.id) is not None


# ---------------------------------------------------------------------------
# Ronda de la maestra: B1 (tope por IP y descartar), B2 (entrega), B3 (inmutable), C1
# ---------------------------------------------------------------------------


async def _pendientes(sesion: AsyncSession, restaurante: Restaurante) -> int:
    return int(
        await sesion.scalar(
            text(
                "SELECT count(*) FROM codigo_aparato WHERE restaurante_id = :r "
                "AND aprobado_en IS NULL AND vence_en > clock_timestamp()"
            ),
            {"r": restaurante.id},
        )
        or 0
    )


@pytest.mark.ac("AC-41.8")
async def test_una_red_no_llena_los_pendientes_del_restaurante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """B1 (a): 3 pendientes por IP; la cuarta petición sin cookie de la misma red, el mismo 409
    sin crear nada. Otras redes siguen hasta el tope de 10, y recargar no acumula."""
    activar_borde(monkeypatch)
    for _ in range(aparatos.MAX_PENDIENTES_POR_IP):
        assert (await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.9"))[
            0
        ].status_code == 201
    cuarta, espera = await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.9")
    assert cuarta.status_code == 409 and espera is None
    assert _sin_id(cuarta)["codigo"] == "DEMASIADOS_CODIGOS"
    assert await _pendientes(sesion, restaurante) == 3
    # Otras dos redes llenan hasta 9; una cuarta red pone el 10.º y el siguiente ya no cabe.
    for ip in ("203.0.113.10", "203.0.113.11"):
        for _ in range(aparatos.MAX_PENDIENTES_POR_IP):
            assert (await _pedir_codigo(cliente, restaurante.slug, ip=ip))[0].status_code == 201
    assert (await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.12"))[0].status_code == 201
    lleno, _ = await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.13")
    assert lleno.status_code == 409
    assert _sin_id(lleno) == _sin_id(cuarta)
    assert await _pendientes(sesion, restaurante) == aparatos.MAX_PENDIENTES


@pytest.mark.ac("AC-41.8")
async def test_el_mismo_navegador_recargando_no_acumula(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    activar_borde(monkeypatch)
    _, espera = await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.20")
    for _ in range(6):
        pedido, espera = await _pedir_codigo(
            cliente, restaurante.slug, f"{COOKIE_CODIGO_APARATO}={espera}", ip="203.0.113.20"
        )
        assert pedido.status_code == 201
    assert await _pendientes(sesion, restaurante) == 1


@pytest.mark.ac("AC-41.8")
async def test_el_dueno_descarta_los_pendientes(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_operador: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """B1 (b): la lista dice cuántos esperan; descartar los vence (204) y el aparato que
    esperaba recibe 410 en su siguiente pregunta. Un gerente recibe 404 y no descarta nada."""
    activar_borde(monkeypatch)
    dueno = await _dueno(sesion, restaurante)
    esperas = []
    for i in range(4):
        _, espera = await _pedir_codigo(cliente, restaurante.slug, ip=f"203.0.113.{30 + i}")
        esperas.append(espera)
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert lista.json()["pendientes"] == 4
    url = f"{A}/restaurantes/{restaurante.id}/aparatos/codigos/descartar"
    gerente = await fabrica_operador(restaurante, rol=RolOperador.gerente)
    usuario = await sesion.get(Usuario, gerente.usuario_id)
    assert usuario is not None
    ajeno = await cliente.post(url, headers=auth_pruebas.cabecera_de(usuario.firebase_uid))
    assert ajeno.status_code == 404
    assert await _pendientes(sesion, restaurante) == 4
    descartado = await cliente.post(url, headers=dueno)
    assert descartado.status_code == 204
    assert await _pendientes(sesion, restaurante) == 0
    for espera in esperas:
        assert (await _consultar(cliente, espera)).status_code == 410
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert lista.json()["pendientes"] == 0
    # Y se puede volver a pedir.
    assert (await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.30"))[0].status_code == 201


@pytest.mark.ac("AC-41.12")
async def test_un_aparato_que_no_recoge_su_credencial_no_queda_fuera_de_los_dos(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    """B2: aprobado en el otro restaurante y nunca recogido: sigue valiendo en el primero; tras
    el margen, el aparato del otro queda de baja (`sin_recoger`), deja de contar y de salir en
    el panel, y preguntar da 410."""
    ceiba, otro = restaurante, await fabrica_restaurante()
    lupe = await _dueno(sesion, ceiba)
    dueno_otro = await _dueno(sesion, otro)
    luis = await fabrica_personal(ceiba, nombre="Luis")
    telefono = await _autorizar_por_codigo(cliente, ceiba, lupe, "Teléfono de Luis")
    en_ceiba = _cookie(
        f"{COOKIE_PERSONAL}={await _token(sesion, luis, telefono)}", galleta(telefono)
    )
    pedido, espera = await _pedir_codigo(cliente, otro.slug, galleta(telefono))
    assert (
        await _aprobar(cliente, otro, dueno_otro, pedido.json()["codigo"], "L")
    ).status_code == 201
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    en_otro = await cliente.get(f"{A}/restaurantes/{otro.id}/aparatos", headers=dueno_otro)
    assert len(en_otro.json()["aparatos"]) == 1  # recién autorizado, todavía sin recoger
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = creado_en - interval '1 hour', "
            "vence_en = vence_en - interval '1 hour', "
            "aprobado_en = clock_timestamp() - interval '11 minutes' "
            "WHERE restaurante_id = :r AND aprobado_en IS NOT NULL"
        ),
        {"r": otro.id},
    )
    await sesion.commit()
    assert (await _consultar(cliente, espera)).status_code == 410
    assert await aparatos.dar_de_baja_sin_recoger(sesion) == 1
    fantasma = await sesion.scalar(
        select(AparatoPersonal)
        .where(AparatoPersonal.restaurante_id == otro.id)
        .execution_options(populate_existing=True)
    )
    assert fantasma is not None
    assert (fantasma.activo, fantasma.motivo_baja) == (False, "sin_recoger")
    en_otro = await cliente.get(f"{A}/restaurantes/{otro.id}/aparatos", headers=dueno_otro)
    assert en_otro.json()["aparatos"] == []
    # El primero sigue valiendo, y otra pasada no toca nada.
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    assert await aparatos.dar_de_baja_sin_recoger(sesion) == 0


@pytest.mark.ac("AC-41.2")
async def test_recoger_la_credencial_se_repite_dentro_del_margen(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    dueno = await _dueno(sesion, restaurante)
    pedido, espera = await _pedir_codigo(cliente, restaurante.slug)
    assert (
        await _aprobar(cliente, restaurante, dueno, pedido.json()["codigo"], "T")
    ).status_code == 201
    primera = _galletas(await _consultar(cliente, espera))[COOKIE_APARATO].value
    segunda = _galletas(await _consultar(cliente, espera))[COOKIE_APARATO].value
    assert primera == segunda

    async def aprobado_hace(minutos: int) -> None:
        await sesion.execute(
            text(
                "UPDATE codigo_aparato SET creado_en = clock_timestamp() - interval '1 hour', "
                "vence_en = clock_timestamp() - interval '50 minutes', "
                "aprobado_en = clock_timestamp() - make_interval(mins => :m) "
                "WHERE restaurante_id = :r"
            ),
            {"r": restaurante.id, "m": minutos},
        )
        await sesion.commit()

    # Borde de `MARGEN_ENTREGA` (10 min): a los 9 todavía se entrega; a los 11, ya no.
    await aprobado_hace(9)
    tarde = await _consultar(cliente, espera)
    assert tarde.status_code == 200
    assert _galletas(tarde)[COOKIE_APARATO].value == primera
    await aprobado_hace(11)
    vencido = await _consultar(cliente, espera)
    assert vencido.status_code == 410
    assert _sin_id(vencido)["codigo"] == "CODIGO_VENCIDO"
    # Ya recogida, no se da de baja por «sin recoger».
    assert await aparatos.dar_de_baja_sin_recoger(sesion) == 0
    assert (
        await cliente.get(f"{OP}/personal/{restaurante.slug}", headers=_cookie(galleta(primera)))
    ).status_code == 200


@pytest.mark.parametrize("tabla", ["aparato_personal", "codigo_aparato", "pase_aparato"])
async def test_ni_un_aparato_ni_su_codigo_cambian_de_restaurante(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_restaurante: Fabrica, tabla: str
) -> None:
    """B3 (INV-10): `restaurante_id` es inmutable en las tres tablas."""
    from sqlalchemy.exc import DBAPIError

    otro = await fabrica_restaurante()
    if tabla == "aparato_personal":
        fila_id = (await autorizar(sesion, restaurante.id))[0].id
    elif tabla == "pase_aparato":
        await _enlace(sesion, restaurante)
        fila_id = await sesion.scalar(select(PaseAparato.id))
    else:
        fila_id = (await aparatos.pedir_codigo(sesion, restaurante, None, None)).credencial.id
    with pytest.raises(DBAPIError, match="no puede cambiar de restaurante"):
        async with sesion.begin_nested():
            await sesion.execute(
                text(f"UPDATE {tabla} SET restaurante_id = :r WHERE id = :i"),  # noqa: S608
                {"r": otro.id, "i": fila_id},
            )


async def test_un_restaurante_inactivo_no_aprueba(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """C1: el código se pidió con el restaurante activo; al aprobarlo ya no lo está. La ruta contesta
    como con uno inexistente (T-4.47), y el servicio también por su cuenta. Si se apaga mientras la
    petición espera: `test_bajas_carreras.py`."""
    dueno, rid = await _dueno(sesion, restaurante), restaurante.id
    uid = await sesion.scalar(
        select(OperadorRestaurante.usuario_id).where(OperadorRestaurante.restaurante_id == rid)
    )
    assert uid is not None
    pedido, _ = await _pedir_codigo(cliente, restaurante.slug)
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": restaurante.id}
    )
    await sesion.commit()
    respuesta = await _aprobar(cliente, restaurante, dueno, pedido.json()["codigo"], "X")
    assert respuesta.status_code == 404
    assert _sin_id(respuesta)["codigo"] == "RECURSO_NO_ENCONTRADO"
    with pytest.raises(ErrorCarta) as tarde:
        await aparatos.aprobar(sesion, rid, uid, pedido.json()["codigo"], "X")
    assert (tarde.value.http, tarde.value.codigo) == (404, "RECURSO_NO_ENCONTRADO")
    cuantos = await sesion.scalar(
        text("SELECT count(*) FROM aparato_personal WHERE restaurante_id = :r"), {"r": rid}
    )
    assert cuantos == 0


def test_los_topes_y_plazos_son_los_de_la_spec() -> None:
    """Anexo B4: las pruebas de topes cuentan con la constante; aquí se fijan las cifras de la
    Spec 003 (AC-41.1, AC-41.8), la decisión de Calvin (AC-41.11) y los supuestos de la ronda."""
    from datetime import timedelta

    assert aparatos.MAX_PENDIENTES == 10
    assert aparatos.MAX_APARATOS == 20
    assert aparatos.MAX_PENDIENTES_POR_IP == 3
    assert aparatos.VIGENCIA_CODIGO == timedelta(minutes=10)
    assert aparatos.SIN_USO == timedelta(days=3)
    assert aparatos.MARGEN_ENTREGA == timedelta(minutes=10)
    assert aparatos.RENOVAR_USO_TRAS == timedelta(minutes=5)
    assert aparatos.PURGA_CODIGOS_TRAS == timedelta(days=1)
    assert aparatos.VIGENCIA_PASE == timedelta(minutes=2)  # T-4.64, AC-41.16
    assert aparatos.PURGA_PASES_TRAS == timedelta(days=1)


@pytest.mark.ac("AC-41.8")
async def test_dos_aprobaciones_de_codigos_distintos_no_pasan_de_veinte(
    esquema_migrado: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Anexo B4: con 19 aparatos vigentes, dos aprobaciones de códigos distintos a la vez,
    cada una en su conexión, dejan 20 y una recibe el 409 del tope (lo sostiene el candado
    consultivo del restaurante, no el `FOR UPDATE` del código)."""
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        operador = await fabricas.crear_operador(s, restaurante)
        for i in range(19):
            await autorizar(s, restaurante.id, nombre=f"Aparato {i}")
        uno = await aparatos.pedir_codigo(s, restaurante, None, None)
        dos = await aparatos.pedir_codigo(s, restaurante, None, None)
    rid, uid = restaurante.id, operador.usuario_id
    # Cada aprobación espera, tras contar los aparatos, a que la otra también haya contado (con
    # un plazo corto): sin el candado las dos cuentan 19 y las dos crean el suyo; con él, la
    # segunda ni siquiera llega a contar hasta que la primera confirma.
    contaron: list[int] = []
    original = AsyncSession.scalar

    async def contar_y_esperar(self: AsyncSession, sentencia: Any, *args: Any, **kw: Any) -> Any:
        resultado = await original(self, sentencia, *args, **kw)
        texto = str(sentencia)
        if "count(" in texto and "aparato_personal" in texto:
            contaron.append(1)
            limite = asyncio.get_running_loop().time() + 1.0
            while len(contaron) < 2 and asyncio.get_running_loop().time() < limite:
                await asyncio.sleep(0.01)
        return resultado

    monkeypatch.setattr(AsyncSession, "scalar", contar_y_esperar)
    try:
        listos = asyncio.Event()
        juntos = 0

        async def aprobar(codigo: str, nombre: str) -> str:
            nonlocal juntos
            async with async_session() as s:
                await s.execute(text("SELECT 1"))
                juntos += 1
                if juntos == 2:
                    listos.set()
                await listos.wait()
                try:
                    await aparatos.aprobar(s, rid, uid, codigo, nombre)
                    return "ok"
                except Exception as error:  # noqa: BLE001
                    return str(getattr(error, "codigo", error))

        resultados = await asyncio.gather(aprobar(uno.codigo, "Uno"), aprobar(dos.codigo, "Dos"))
        assert sorted(resultados) == ["DEMASIADOS_APARATOS", "ok"]
        async with async_session() as s:
            cuantos = await s.scalar(
                text("SELECT count(*) FROM aparato_personal WHERE restaurante_id = :r AND activo"),
                {"r": rid},
            )
        assert cuantos == 20
    finally:
        async with async_session() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
            await s.commit()


@pytest.mark.ac("AC-41.3")
async def test_un_aparato_de_un_restaurante_inactivo_recibe_el_mismo_rechazo(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """Anexo B4 (menor): con un aparato válido de un restaurante dado de baja, la lista de
    nombres da la misma 403 que sin aparato (sin la condición, daría el 404 del `slug`)."""
    _, valor = await autorizar(sesion, restaurante.id)
    sin = await cliente.get(f"{OP}/personal/{restaurante.slug}", headers={SIN_APARATO: "1"})
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": restaurante.id}
    )
    await sesion.commit()
    con = await cliente.get(f"{OP}/personal/{restaurante.slug}", headers=_cookie(galleta(valor)))
    assert con.status_code == 403
    assert _sin_id(con) == _sin_id(sin)


@pytest.mark.ac("AC-41.5")
async def test_las_mesas_dan_403_si_el_aparato_cae_entre_la_dependencia_y_la_lectura(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Anexo B4 (menor): `GET /op/mesas` traduce `SinAcceso("aparato_no_autorizado")` de la
    versión al 403 del aparato (no al 401 de la persona)."""
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)

    def sin_aparato(*_: object, **__: object) -> str:
        raise avisos.SinAcceso("aparato_no_autorizado")

    monkeypatch.setattr(servicio_comanda, "version_para", sin_aparato)
    respuesta = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 403
    assert _sin_id(respuesta)["codigo"] == "APARATO_NO_AUTORIZADO"


# ---------------------------------------------------------------------------
# Verificación de la maestra (mutaciones vivas sobre `0afa290`)
# ---------------------------------------------------------------------------


async def _aprobado_hace(sesion: AsyncSession, restaurante_id: UUID, minutos: int) -> None:
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = clock_timestamp() - interval '1 hour', "
            "vence_en = clock_timestamp() - interval '50 minutes', "
            "aprobado_en = clock_timestamp() - make_interval(mins => :m) "
            "WHERE restaurante_id = :r AND aprobado_en IS NOT NULL"
        ),
        {"r": restaurante_id, "m": minutos},
    )
    await sesion.commit()


@pytest.mark.ac("AC-41.8")
@pytest.mark.ac("AC-41.10")
async def test_descartar_no_toca_los_codigos_de_otro_restaurante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
) -> None:
    """Verificación 1: el dueño de A vence sólo los pendientes de A."""
    a, b = restaurante, await fabrica_restaurante()
    dueno_a = await _dueno(sesion, a)
    dueno_b = await _dueno(sesion, b)
    _, espera_a = await _pedir_codigo(cliente, a.slug)
    _, espera_b = await _pedir_codigo(cliente, b.slug)
    descartado = await cliente.post(
        f"{A}/restaurantes/{a.id}/aparatos/codigos/descartar", headers=dueno_a
    )
    assert descartado.status_code == 204
    assert (await _consultar(cliente, espera_a)).status_code == 410
    sigue = await _consultar(cliente, espera_b)
    assert sigue.status_code == 200 and sigue.json()["estado"] == "pendiente"
    lista_b = await cliente.get(f"{A}/restaurantes/{b.id}/aparatos", headers=dueno_b)
    assert lista_b.json()["pendientes"] == 1


@pytest.mark.ac("AC-41.2")
async def test_la_baja_sin_recoger_espera_el_margen(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """Verificación 2: aprobado hace 9 min y sin recoger no se da de baja; se sigue entregando."""
    dueno = await _dueno(sesion, restaurante)
    pedido, espera = await _pedir_codigo(cliente, restaurante.slug)
    aprobado = await _aprobar(cliente, restaurante, dueno, pedido.json()["codigo"], "Barra")
    assert aprobado.status_code == 201
    await _aprobado_hace(sesion, restaurante.id, 9)
    assert await aparatos.dar_de_baja_sin_recoger(sesion) == 0
    fila = await sesion.get(AparatoPersonal, UUID(aprobado.json()["id"]), populate_existing=True)
    assert fila is not None and fila.activo
    entrega = await _consultar(cliente, espera)
    assert entrega.status_code == 200 and entrega.json()["estado"] == "autorizado"


@pytest.mark.ac("AC-41.8")
async def test_pendientes_cuenta_solo_lo_que_espera_aprobacion(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verificación 3: un pendiente vigente, uno aprobado sin recoger y uno vencido → 1."""
    activar_borde(monkeypatch)
    dueno = await _dueno(sesion, restaurante)
    aprobado, _ = await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.40")
    assert (
        await _aprobar(cliente, restaurante, dueno, aprobado.json()["codigo"], "A")
    ).status_code == 201
    vencido = await aparatos.pedir_codigo(sesion, restaurante, None, None, "203.0.113.41")
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = clock_timestamp() - interval '1 hour', "
            "vence_en = clock_timestamp() - interval '50 minutes' WHERE id = :c"
        ),
        {"c": vencido.credencial.id},
    )
    await sesion.commit()
    assert (await _pedir_codigo(cliente, restaurante.slug, ip="203.0.113.42"))[0].status_code == 201
    lista = await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)
    assert lista.json()["pendientes"] == 1


@pytest.mark.ac("AC-41.2")
async def test_el_ciclo_da_de_baja_lo_que_nadie_recogio(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_sesion: Any,
) -> None:
    """Verificación 4: una vuelta de `TrabajoPeriodico` llama a la baja automática."""
    dueno = await _dueno(sesion, restaurante)
    pedido, _ = await _pedir_codigo(cliente, restaurante.slug)
    aprobado = await _aprobar(cliente, restaurante, dueno, pedido.json()["codigo"], "Barra")
    await _aprobado_hace(sesion, restaurante.id, 11)
    await servicio_sesion.TrabajoPeriodico(fabrica_sesion).ciclo()
    fila = await sesion.get(AparatoPersonal, UUID(aprobado.json()["id"]), populate_existing=True)
    assert fila is not None
    assert (fila.activo, fila.motivo_baja) == (False, "sin_recoger")


@pytest.mark.ac("AC-41.10")
@pytest.mark.parametrize("accion", ["descartar", "aprobar", "renombrar", "dar_de_baja", "enlace"])
@pytest.mark.parametrize("quien", ["gerente", "dueno_de_baja"])
async def test_el_servicio_vuelve_a_comprobar_al_propietario(
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_operador: Fabrica,
    accion: str,
    quien: str,
) -> None:
    """Verificación 5: sin la dependencia de la ruta, el servicio da 404 a quien ya no es el
    `propietario` activo y no cambia nada."""
    if quien == "gerente":
        operador = await fabrica_operador(restaurante, rol=RolOperador.gerente)
    else:
        operador = await fabrica_operador(restaurante, activo=False)
    aparato, _ = await autorizar(sesion, restaurante.id, nombre="Tablet")
    codigo = await aparatos.pedir_codigo(sesion, restaurante, None, None)
    # Los ids antes de llamar: el servicio deshace la transacción y expira lo cargado.
    rid, uid, aid = restaurante.id, operador.usuario_id, aparato.id
    with pytest.raises(ErrorCarta) as error:
        if accion == "descartar":
            await aparatos.descartar_pendientes(sesion, rid, uid)
        elif accion == "aprobar":
            await aparatos.aprobar(sesion, rid, uid, codigo.codigo, "Otra")
        elif accion == "enlace":
            await aparatos.pedir_pase(sesion, rid, uid)
        elif accion == "renombrar":
            await aparatos.renombrar(sesion, rid, uid, aid, "Otra")
        else:
            await aparatos.dar_de_baja(sesion, rid, uid, aid)
    assert error.value.http == 404
    fila = await sesion.get(AparatoPersonal, aid, populate_existing=True)
    assert fila is not None and (fila.nombre, fila.activo) == ("Tablet", True)
    assert await aparatos.pendientes_del_restaurante(sesion, rid) == 1
    cuantos = await sesion.scalar(
        text("SELECT count(*) FROM aparato_personal WHERE restaurante_id = :r"),
        {"r": rid},
    )
    assert cuantos == 1


# ---------------------------------------------------------------------------
# Segunda ronda de la maestra: R1 (el intento del PIN bueno) y R2 (entrega frente a la baja)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-41.5")
async def test_un_pin_bueno_no_cuenta_como_fallo_si_cae_el_aparato_mientras_se_verifica(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """R1: Marisol lleva 4 fallos y teclea su PIN bueno; mientras corre Argon2 el dueño da de
    baja el aparato. Recibe el 403 del aparato, sin cookie, y **no** queda bloqueada."""
    from app.services import personal as servicio_personal

    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    await sesion.execute(
        text("UPDATE personal_restaurante SET intentos_fallidos = 4 WHERE id = :p"),
        {"p": marisol.id},
    )
    aparato, valor = await autorizar(sesion, restaurante.id)
    original = servicio_personal.verificar_pin

    async def baja_durante_el_hash(guardado: str, pin: str) -> bool:
        await sesion.execute(
            text(
                "UPDATE aparato_personal SET activo = false, baja_en = now(), "
                "motivo_baja = 'dueno' WHERE id = :a"
            ),
            {"a": aparato.id},
        )
        await sesion.commit()
        return await original(guardado, pin)

    monkeypatch.setattr(servicio_personal, "verificar_pin", baja_durante_el_hash)
    respuesta = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(marisol.id), "pin": PIN},
        headers=_cookie(galleta(valor)),
    )
    assert respuesta.status_code == 403, respuesta.text
    assert _sin_id(respuesta)["codigo"] == "APARATO_NO_AUTORIZADO"
    assert "set-cookie" not in respuesta.headers
    fila = await _fila_persona(sesion, marisol)
    assert (fila.intentos_fallidos, fila.bloqueado_hasta) == (4, None)


@pytest.mark.ac("AC-41.12")
async def test_la_baja_sin_recoger_salta_una_entrega_en_curso(esquema_migrado: str) -> None:
    """R2, con dos conexiones reales: la entrega tiene tomada la fila del código; la baja
    automática no espera (la salta) y, confirmada la entrega, ya no la da de baja."""
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        operador = await fabricas.crear_operador(s, restaurante)
        nuevo = await aparatos.pedir_codigo(s, restaurante, None, None)
        vista = await aparatos.aprobar(
            s, restaurante.id, operador.usuario_id, nuevo.codigo, "Barra"
        )
        await s.execute(
            text(
                "UPDATE codigo_aparato SET creado_en = clock_timestamp() - interval '1 hour', "
                "vence_en = clock_timestamp() - interval '50 minutes', "
                "aprobado_en = clock_timestamp() - interval '11 minutes' WHERE id = :c"
            ),
            {"c": nuevo.credencial.id},
        )
        await s.commit()
    rid, uid, codigo_id, aparato_id = (
        restaurante.id,
        operador.usuario_id,
        nuevo.credencial.id,
        vista.id,
    )
    try:
        async with async_session() as entrega:
            await entrega.execute(
                text("SELECT id FROM codigo_aparato WHERE id = :c FOR UPDATE"), {"c": codigo_id}
            )
            async with async_session() as ciclo:
                assert await asyncio.wait_for(aparatos.dar_de_baja_sin_recoger(ciclo), 3) == 0
            await entrega.execute(
                text("UPDATE codigo_aparato SET entregado_en = clock_timestamp() WHERE id = :c"),
                {"c": codigo_id},
            )
            await entrega.commit()
        async with async_session() as ciclo:
            assert await aparatos.dar_de_baja_sin_recoger(ciclo) == 0
            activo = await ciclo.scalar(
                text("SELECT activo FROM aparato_personal WHERE id = :a"), {"a": aparato_id}
            )
        assert activo is True
    finally:
        async with async_session() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
            await s.commit()


# ---------------------------------------------------------------------------
# «Usar este teléfono» (T-4.64, AC-41.15 a AC-41.17)
# ---------------------------------------------------------------------------

PASE = f"{OP}/aparatos/pase"


async def _enlace(
    sesion: AsyncSession, restaurante: Restaurante, operador: OperadorRestaurante | None = None
) -> tuple[str, OperadorRestaurante]:
    """El secreto de un enlace recién pedido por el dueño, y su dueño."""
    operador = operador or await fabricas.crear_operador(sesion, restaurante)
    nuevo = await aparatos.pedir_pase(sesion, restaurante.id, operador.usuario_id)
    return nuevo.secreto, operador


async def _presentar(
    cliente: AsyncClient, paso: str, secreto: str, slug: str, *cookies: str
) -> Response:
    return await cliente.post(
        f"{PASE}/{paso}", json={"pase": secreto, "slug": slug}, headers=_cookie(*cookies)
    )


async def _aparatos_de(sesion: AsyncSession, restaurante_id: UUID) -> list[AparatoPersonal]:
    filas = await sesion.scalars(
        select(AparatoPersonal)
        .where(AparatoPersonal.restaurante_id == restaurante_id)
        .order_by(AparatoPersonal.autorizado_en)
        .execution_options(populate_existing=True)
    )
    return list(filas.all())


async def _envejecer(sesion: AsyncSession, segundos: float) -> None:
    """El reloj de la base, `segundos` más tarde para los enlaces."""
    atras = f"interval '{segundos} seconds'"
    await sesion.execute(
        text(
            f"UPDATE pase_aparato SET creado_en = creado_en - {atras}, "  # noqa: S608
            f"vence_en = vence_en - {atras}"
        )
    )
    await sesion.commit()


@pytest.mark.ac("AC-41.15")
async def test_usar_este_telefono_lo_autoriza_sin_codigo_y_sigue_pidiendo_el_pin(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """El recorrido completo por HTTP: el dueño lo pide, el teléfono lo mira y dice que sí, y queda en la
    lista de nombres. Para entrar sigue haciendo falta el PIN."""
    dueno = await _dueno(sesion, restaurante)
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    pedido = await cliente.post(f"{A}/restaurantes/{restaurante.id}/aparatos/pase", headers=dueno)
    assert pedido.status_code == 201, pedido.text
    assert pedido.headers["cache-control"] == "private, no-store"
    antes_del_secreto = f"https://{settings.DOMINIO}/staff/{restaurante.slug}#pase="
    enlace = pedido.json()["enlace"]
    assert enlace.startswith(antes_del_secreto)
    secreto = enlace.removeprefix(antes_del_secreto)
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", secreto)

    visto = await _presentar(cliente, "mirar", secreto, restaurante.slug)
    assert visto.status_code == 200, visto.text
    assert visto.json() == {
        "restaurante": {"nombre": restaurante.nombre, "slug": restaurante.slug},
        "ya_autorizado": False,
        "dejara_de_servir_en": None,
    }
    hecho = await _presentar(cliente, "canjear", secreto, restaurante.slug)
    assert hecho.status_code == 200, hecho.text
    assert hecho.json() == {"restaurante": {"nombre": restaurante.nombre, "slug": restaurante.slug}}
    assert hecho.headers["cache-control"] == "private, no-store"
    galletas = _galletas(hecho)
    cookie = galletas[COOKIE_APARATO]
    assert (cookie["path"], cookie["samesite"], cookie["httponly"], cookie["secure"]) == (
        "/api/v1/op",
        "strict",
        True,
        True,
    )
    assert galletas[COOKIE_CODIGO_APARATO]["max-age"] == "0"  # ya no espera ningún código
    suya = _cookie(galleta(cookie.value))
    nombres = await cliente.get(f"{OP}/personal/{restaurante.slug}", headers=suya)
    assert [p["nombre"] for p in nombres.json()["personas"]] == ["Marisol"]
    sin_pin = await cliente.get(f"{OP}/mesas", headers=suya)
    assert sin_pin.status_code == 401
    con_pin = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(persona.id), "pin": PIN},
        headers=suya,
    )
    assert con_pin.status_code == 200, con_pin.text
    lista = (await cliente.get(f"{A}/restaurantes/{restaurante.id}/aparatos", headers=dueno)).json()
    assert [a["nombre"] for a in lista["aparatos"]] == [aparatos.NOMBRE_DEL_PASE]


@pytest.mark.ac("AC-41.15", "AC-41.17")
async def test_abrir_el_enlace_no_cambia_nada_hasta_que_la_persona_dice_que_si(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
) -> None:
    """Mirarlo tres veces, también como lo haría un programa que abre enlaces, no escribe una sola fila: ni
    el uso del enlace ni el último uso del aparato que ya tenía. Después sigue sirviendo."""
    otro = await fabrica_restaurante(nombre="El Farolito")
    aparato, valor = await autorizar(sesion, otro.id)
    await sesion.execute(  # ya le tocaría renovar el último uso
        text("UPDATE aparato_personal SET ultimo_uso_en = now() - interval '1 day' WHERE id = :a"),
        {"a": aparato.id},
    )
    secreto, _ = await _enlace(sesion, restaurante)
    antes = await huella(sesion)
    for cookies in ((), (galleta(valor),), (galleta(valor),)):
        visto = await _presentar(cliente, "mirar", secreto, restaurante.slug, *cookies)
        assert visto.status_code == 200
        assert "set-cookie" not in visto.headers
    assert visto.json()["dejara_de_servir_en"] == "El Farolito"
    assert await huella(sesion) == antes
    hecho = await _presentar(cliente, "canjear", secreto, restaurante.slug, galleta(valor))
    assert hecho.status_code == 200


NO_SIRVEN = [
    "usado",
    "vencido",
    "sustituido",
    "inventado",
    "mal_formado",
    "vacio",
    "restaurante_apagado",
    "ya_no_es_dueno",
    "dueno_de_baja",
    "slug_de_otro",
    "slug_inventado",
]


@pytest.mark.ac("AC-41.16")
@pytest.mark.parametrize("paso", ["mirar", "canjear"])
async def test_un_enlace_que_no_sirve_contesta_siempre_lo_mismo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    paso: str,
) -> None:
    """Una respuesta para todos: cuerpo y cabeceras, sin una cookie, sin un aparato y sin otra fila
    cambiada. El control de cada caso: justo antes, ese enlace servía."""
    referencia: Response | None = None
    for caso in NO_SIRVEN:
        restaurante, otro = await fabrica_restaurante(), await fabrica_restaurante()
        rid, slug = restaurante.id, restaurante.slug
        secreto, operador = await _enlace(sesion, restaurante)
        uid = operador.usuario_id
        control = await _presentar(cliente, "mirar", secreto, slug)
        assert control.status_code == 200, caso
        if caso == "usado":
            assert (await _presentar(cliente, "canjear", secreto, slug)).status_code == 200
        elif caso == "vencido":
            await _envejecer(sesion, 120)
        elif caso == "sustituido":
            await aparatos.pedir_pase(sesion, rid, uid)
        elif caso == "inventado":
            secreto = nuevo_secreto()
        elif caso == "mal_formado":
            secreto = secreto[:-1] + "\x00 'ñ"
        elif caso == "vacio":
            secreto = ""
        elif caso == "restaurante_apagado":
            await sesion.execute(
                text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": rid}
            )
        elif caso == "ya_no_es_dueno":
            await sesion.execute(
                text("UPDATE operador_restaurante SET rol = 'gerente' WHERE usuario_id = :u"),
                {"u": uid},
            )
        elif caso == "dueno_de_baja":
            await sesion.execute(
                text("UPDATE operador_restaurante SET activo = false WHERE usuario_id = :u"),
                {"u": uid},
            )
        else:
            slug = otro.slug if caso == "slug_de_otro" else "no-existe"
        await sesion.commit()
        antes = await huella(sesion)
        respuesta = await _presentar(cliente, paso, secreto, slug)
        assert (respuesta.status_code, _sin_id(respuesta)["codigo"]) == (410, "ENLACE_NO_VALIDO"), (
            caso,
            respuesta.text,
        )
        referencia = referencia or respuesta
        assert _sin_id(respuesta) == _sin_id(referencia), caso
        assert _cabeceras(respuesta) == _cabeceras(referencia), caso
        assert "set-cookie" not in respuesta.headers
        assert await huella(sesion) == antes, caso


@pytest.mark.ac("AC-41.16")
async def test_el_enlace_vale_dos_minutos_y_ni_un_segundo_mas(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    secreto, _ = await _enlace(sesion, restaurante)
    await _envejecer(sesion, 110)
    assert (await _presentar(cliente, "mirar", secreto, restaurante.slug)).status_code == 200
    await _envejecer(sesion, 10)
    assert (await _presentar(cliente, "canjear", secreto, restaurante.slug)).status_code == 410
    assert await _aparatos_de(sesion, restaurante.id) == []


@pytest.mark.ac("AC-41.16")
async def test_pedir_otro_vence_solo_el_suyo_en_ese_restaurante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
) -> None:
    """Otro dueño del mismo restaurante, y el mismo dueño en otro, conservan el suyo."""
    primero, ana = await _enlace(sesion, restaurante)
    de_luis, _ = await _enlace(sesion, restaurante)
    otro = await fabrica_restaurante()
    usuario = await sesion.get(Usuario, ana.usuario_id)
    alla, _ = await _enlace(sesion, otro, await fabricas.crear_operador(sesion, otro, usuario))
    segundo, _ = await _enlace(sesion, restaurante, ana)
    for secreto, slug, estado in (
        (primero, restaurante.slug, 410),
        (de_luis, restaurante.slug, 200),
        (alla, otro.slug, 200),
        (segundo, restaurante.slug, 200),
    ):
        assert (await _presentar(cliente, "mirar", secreto, slug)).status_code == estado


@pytest.mark.ac("AC-41.16")
async def test_dos_telefonos_a_la_vez_con_el_mismo_enlace_dejan_un_solo_aparato(
    esquema_migrado: str,
) -> None:
    """Cada uno en su conexión y con las dos peticiones dentro antes de seguir: uno queda autorizado y el
    otro recibe el rechazo de siempre."""
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        secreto, operador = await _enlace(s, restaurante)
    rid, uid, slug = restaurante.id, operador.usuario_id, restaurante.slug
    try:
        juntos = asyncio.Barrier(2)

        async def canjear() -> str:
            async with async_session() as s:
                assert await aparatos.restaurante_del_pase(s, secreto) == rid
                await juntos.wait()
                try:
                    await aparatos.canjear_pase(s, secreto, slug, None)
                    return "ok"
                except ErrorCarta as error:
                    return error.codigo

        assert sorted(await asyncio.gather(canjear(), canjear())) == ["ENLACE_NO_VALIDO", "ok"]
        async with async_session() as s:
            assert len(await _aparatos_de(s, rid)) == 1
    finally:
        async with async_session() as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
            await s.commit()


def _esperar_al_segundo(monkeypatch: pytest.MonkeyPatch, nombre: str) -> None:
    """Quien termina de leer `aparatos.<nombre>` espera a que el otro también haya leído, un segundo como
    mucho: sin el candado los dos deciden con lo mismo; con él, el segundo no llega y el primero sigue."""
    original = getattr(aparatos, nombre)
    leyeron: list[int] = []

    async def leer_y_esperar(*args: Any) -> Any:
        resultado = await original(*args)
        leyeron.append(1)
        limite = asyncio.get_running_loop().time() + 1.0
        while len(leyeron) < 2 and asyncio.get_running_loop().time() < limite:
            await asyncio.sleep(0.01)
        return resultado

    monkeypatch.setattr(aparatos, nombre, leer_y_esperar)


async def _borrar_confirmado(rid: UUID, *usuarios: UUID) -> None:
    async with async_session() as s:
        async with borrado_fisico(s):
            await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
            for uid in usuarios:
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
        await s.commit()


@pytest.mark.ac("AC-41.8")
async def test_dos_enlaces_a_la_vez_no_pasan_de_veinte_aparatos(
    esquema_migrado: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con 19 aparatos, dos dueños con su enlace cada uno y los dos teléfonos diciendo que sí a la vez."""
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        for i in range(aparatos.MAX_APARATOS - 1):
            await autorizar(s, restaurante.id, nombre=f"Aparato {i}")
        enlaces = [await _enlace(s, restaurante) for _ in range(2)]
    rid, slug = restaurante.id, restaurante.slug
    _esperar_al_segundo(monkeypatch, "_lleno")

    async def canjear(secreto: str) -> str:
        async with async_session() as s:
            try:
                await aparatos.canjear_pase(s, secreto, slug, None)
                return "ok"
            except ErrorCarta as error:
                return error.codigo

    try:
        resultados = await asyncio.gather(*(canjear(secreto) for secreto, _ in enlaces))
        assert sorted(resultados) == ["DEMASIADOS_APARATOS", "ok"]
        async with async_session() as s:
            assert len(await aparatos.listar(s, rid)) == aparatos.MAX_APARATOS
    finally:
        await _borrar_confirmado(rid, *(o.usuario_id for _, o in enlaces))


@pytest.mark.ac("AC-41.16")
async def test_dos_pedidos_a_la_vez_del_mismo_dueno_dejan_un_solo_enlace_vivo(
    esquema_migrado: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with async_session() as s:
        restaurante = await fabricas.crear_restaurante(s)
        operador = await fabricas.crear_operador(s, restaurante)
    rid, uid = restaurante.id, operador.usuario_id
    _esperar_al_segundo(monkeypatch, "restaurante_del_propietario")

    async def pedir() -> None:
        async with async_session() as s:
            await aparatos.pedir_pase(s, rid, uid)

    try:
        await asyncio.gather(pedir(), pedir())
        async with async_session() as s:
            pases = await s.scalars(
                select(PaseAparato.vence_en > func.clock_timestamp()).where(
                    PaseAparato.restaurante_id == rid
                )
            )
        assert sorted(pases) == [False, True]
    finally:
        await _borrar_confirmado(rid, uid)


@pytest.mark.ac("AC-41.8", "AC-41.16")
async def test_con_veinte_aparatos_el_enlace_bueno_lo_dice_y_no_se_gasta(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """El tope es lo único que se dice aparte, y sólo a quien trae un enlace bueno. Con lugar otra vez, el
    mismo enlace todavía sirve."""
    for i in range(aparatos.MAX_APARATOS):
        ultimo, _ = await autorizar(sesion, restaurante.id, nombre=f"Aparato {i}")
    secreto, _ = await _enlace(sesion, restaurante)
    antes = await huella(sesion)
    lleno = await _presentar(cliente, "canjear", secreto, restaurante.slug)
    assert (lleno.status_code, _sin_id(lleno)["codigo"]) == (409, "DEMASIADOS_APARATOS")
    assert "set-cookie" not in lleno.headers
    assert await huella(sesion) == antes
    inventado = await _presentar(cliente, "canjear", nuevo_secreto(), restaurante.slug)
    assert _sin_id(inventado)["codigo"] == "ENLACE_NO_VALIDO"
    await sesion.execute(
        text(
            "UPDATE aparato_personal SET activo = false, baja_en = now(), motivo_baja = 'dueno' "
            "WHERE id = :a"
        ),
        {"a": ultimo.id},
    )
    await sesion.commit()
    assert (await _presentar(cliente, "canjear", secreto, restaurante.slug)).status_code == 200


@pytest.mark.ac("AC-41.12", "AC-41.17")
async def test_al_decir_que_si_deja_de_servir_en_el_otro_restaurante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
) -> None:
    otro = await fabrica_restaurante(nombre="El Farolito")
    dueno_alla = await _dueno(sesion, otro)
    valor = await _autorizar_por_codigo(cliente, otro, dueno_alla)
    secreto, _ = await _enlace(sesion, restaurante)
    visto = await _presentar(cliente, "mirar", secreto, restaurante.slug, galleta(valor))
    assert (visto.json()["ya_autorizado"], visto.json()["dejara_de_servir_en"]) == (
        False,
        "El Farolito",
    )
    alla = f"{OP}/personal/{otro.slug}"
    assert (await cliente.get(alla, headers=_cookie(galleta(valor)))).status_code == 200
    hecho = await _presentar(cliente, "canjear", secreto, restaurante.slug, galleta(valor))
    nueva = galleta(_galletas(hecho)[COOKIE_APARATO].value)
    assert (await cliente.get(alla, headers=_cookie(galleta(valor)))).status_code == 403
    assert (await cliente.get(alla, headers=_cookie(nueva))).status_code == 403
    aqui = f"{OP}/personal/{restaurante.slug}"
    assert (await cliente.get(aqui, headers=_cookie(nueva))).status_code == 200
    [fila] = await _aparatos_de(sesion, otro.id)
    assert (fila.activo, fila.motivo_baja) == (False, "otro_restaurante")


@pytest.mark.ac("AC-41.17")
async def test_la_pregunta_nombra_al_otro_restaurante_aunque_este_de_baja(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
) -> None:
    """Puede volver a abrir: el teléfono también dejará de servir allí. Con esa autorización ya vencida por no
    usarse, no hay nada que advertir."""
    otro = await fabrica_restaurante(nombre="El Farolito")
    aparato, valor = await autorizar(sesion, otro.id)
    await sesion.execute(
        text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": otro.id}
    )
    secreto, _ = await _enlace(sesion, restaurante)

    async def dejara() -> str | None:
        visto = await _presentar(cliente, "mirar", secreto, restaurante.slug, galleta(valor))
        assert visto.status_code == 200, visto.text
        nombre: str | None = visto.json()["dejara_de_servir_en"]
        return nombre

    assert await dejara() == "El Farolito"
    # Ese restaurante sigue sin dejar pasar a nadie.
    alla = await cliente.get(f"{OP}/personal/{otro.slug}", headers=_cookie(galleta(valor)))
    assert alla.status_code == 403
    await sesion.execute(
        text("UPDATE aparato_personal SET ultimo_uso_en = now() - interval '4 days' WHERE id = :a"),
        {"a": aparato.id},
    )
    assert await dejara() is None


@pytest.mark.ac("AC-41.15")
async def test_un_telefono_ya_autorizado_aqui_no_crea_otro_aparato_ni_gasta_el_enlace(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    _, valor = await autorizar(sesion, restaurante.id, nombre="Mi teléfono")
    secreto, _ = await _enlace(sesion, restaurante)
    antes = await huella(sesion)
    visto = await _presentar(cliente, "mirar", secreto, restaurante.slug, galleta(valor))
    assert (visto.json()["ya_autorizado"], visto.json()["dejara_de_servir_en"]) == (True, None)
    hecho = await _presentar(cliente, "canjear", secreto, restaurante.slug, galleta(valor))
    assert hecho.status_code == 200
    assert "set-cookie" not in hecho.headers  # conserva la suya
    assert await huella(sesion) == antes


@pytest.mark.ac("AC-41.15")
@pytest.mark.parametrize("donde", ["aqui", "en_otro"])
async def test_autorizarse_con_el_enlace_vence_el_codigo_que_esperaba(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    donde: str,
) -> None:
    """El teléfono mostraba un código y su dueño lo autorizó con el enlace: aprobar ese código después crearía
    un segundo aparato que nadie recoge. Sólo vence el suyo, sea de este restaurante o de otro, y sólo si
    trae su secreto; con 20 aparatos no se autorizó, así que lo sigue esperando."""
    espera_en = restaurante if donde == "aqui" else await fabrica_restaurante()
    suyo = await aparatos.pedir_codigo(sesion, espera_en, None, None)
    ajeno = await aparatos.pedir_codigo(sesion, espera_en, None, None)
    rid, uid = espera_en.id, (await fabricas.crear_operador(sesion, espera_en)).usuario_id
    for i in range(aparatos.MAX_APARATOS):
        ultimo, _ = await autorizar(sesion, restaurante.id, nombre=f"Aparato {i}")
    secreto, operador = await _enlace(sesion, restaurante)
    galleta_de = f"{COOKIE_CODIGO_APARATO}={{}}.{{}}".format

    async def canjear(espera: str) -> int:
        nuevo, _ = await _enlace(sesion, restaurante, operador)
        hecho = await _presentar(cliente, "canjear", nuevo, restaurante.slug, espera)
        return hecho.status_code

    async def pendientes() -> int:
        return await aparatos.pendientes_del_restaurante(sesion, rid)

    con_el_suyo = galleta_de(suyo.credencial.id, suyo.credencial.secreto)
    assert (await canjear(con_el_suyo), await pendientes()) == (409, 2)
    await aparatos.dar_de_baja(sesion, restaurante.id, operador.usuario_id, ultimo.id)
    otro_secreto = galleta_de(ajeno.credencial.id, suyo.credencial.secreto)
    assert (await canjear(otro_secreto), await pendientes()) == (200, 2)
    # Por nombre: en la transacción de la prueba todos tienen la misma hora de autorización.
    [recien] = [
        a
        for a in await _aparatos_de(sesion, restaurante.id)
        if a.nombre == aparatos.NOMBRE_DEL_PASE
    ]
    await aparatos.dar_de_baja(sesion, restaurante.id, operador.usuario_id, recien.id)
    assert (await canjear(con_el_suyo), await pendientes()) == (200, 1)

    async def aprobar(codigo: str) -> None:
        await aparatos.aprobar(sesion, rid, uid, codigo, "Otro")

    with pytest.raises(ErrorCarta, match="ya no sirve"):
        await aprobar(suyo.codigo)
    if donde == "en_otro":
        await aprobar(ajeno.codigo)


@pytest.mark.ac("AC-41.2")
async def test_un_codigo_ya_aprobado_no_vence_porque_su_telefono_pida_otra_cosa(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_restaurante: Fabrica
) -> None:
    """Lo aprobado se recoge o se da de baja solo a los 10 min; ni pedir otro código ni el enlace lo cambian."""
    dueno = await fabricas.crear_operador(sesion, restaurante)
    aprobado = await aparatos.pedir_codigo(sesion, restaurante, None, None)
    await aparatos.aprobar(sesion, restaurante.id, dueno.usuario_id, aprobado.codigo, "Barra")
    otro = await fabrica_restaurante()
    await aparatos.pedir_codigo(sesion, otro, None, aprobado.credencial)
    secreto, _ = await _enlace(sesion, otro)
    await aparatos.canjear_pase(sesion, secreto, otro.slug, None, aprobado.credencial)
    fila = await sesion.get(CodigoAparato, aprobado.credencial.id, populate_existing=True)
    assert fila is not None
    assert fila.vence_en == aprobado.vence_en
    assert (await aparatos.consultar_codigo(sesion, aprobado.credencial)).estado == "autorizado"


@pytest.mark.ac("AC-41.15")
async def test_el_enlace_lleva_la_direccion_de_ahora_aunque_cambiara_mientras_esperaba(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """La ruta ya había leído el restaurante cuando la petición esperó su turno, y en ese rato el dueño le
    cambió la dirección: con la vieja, el enlace no serviría."""
    operador = await fabricas.crear_operador(sesion, restaurante)
    assert await aparatos.restaurante_del_propietario(sesion, operador.usuario_id, restaurante.id)
    vieja = restaurante.slug
    await sesion.execute(
        text("UPDATE restaurante SET slug = :s WHERE id = :r"),
        {"s": f"{vieja}-nueva", "r": restaurante.id},
    )
    pase = await aparatos.pedir_pase(sesion, restaurante.id, operador.usuario_id)
    assert pase.slug == f"{vieja}-nueva"


@pytest.mark.ac("AC-41.13", "AC-41.15")
async def test_la_autorizacion_nueva_vuelve_a_pedir_el_pin(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """El teléfono había vencido por no usarse y la persona todavía tenía su sesión de 12 h: es otra
    autorización, así que esa sesión no pasa a ella."""
    persona = await fabrica_personal(restaurante)
    aparato, valor = await autorizar(sesion, restaurante.id)
    personal = f"{COOKIE_PERSONAL}={await _token(sesion, persona, valor)}"
    de_antes = await cliente.get(f"{OP}/mesas", headers=_cookie(personal, galleta(valor)))
    assert de_antes.status_code == 200
    await sesion.execute(
        text("UPDATE aparato_personal SET ultimo_uso_en = now() - interval '4 days' WHERE id = :a"),
        {"a": aparato.id},
    )
    secreto, _ = await _enlace(sesion, restaurante)
    visto = await _presentar(cliente, "mirar", secreto, restaurante.slug, galleta(valor))
    assert visto.json()["ya_autorizado"] is False
    hecho = await _presentar(cliente, "canjear", secreto, restaurante.slug, galleta(valor))
    nueva = galleta(_galletas(hecho)[COOKIE_APARATO].value)
    respuesta = await cliente.get(f"{OP}/mesas", headers=_cookie(personal, nueva))
    assert (respuesta.status_code, _sin_id(respuesta)["codigo"]) == (401, "SESION_REVOCADA")


@pytest.mark.ac("AC-41.16")
async def test_el_secreto_del_enlace_no_queda_en_claro_en_ningun_lado(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Ni en la base, ni en el registro, ni en una respuesta que no sea la que lo creó: también al
    equivocarse de cuerpo, al repetirlo y al pegarlo en la ruta o en la consulta. Y el secreto con el que
    nace el aparato es otro."""
    caplog.set_level("DEBUG")
    dueno = await _dueno(sesion, restaurante)
    slug = restaurante.slug
    ruta = f"{A}/restaurantes/{restaurante.id}/aparatos"
    pedido = await cliente.post(f"{ruta}/pase", headers=dueno)
    secreto = pedido.json()["enlace"].partition("#pase=")[2]
    assert len(secreto) == 43
    respuestas = [
        await _presentar(cliente, "mirar", secreto, slug),
        await cliente.post(f"{PASE}/mirar", json={"pase": [secreto], "slug": slug}),
        await cliente.post(f"{PASE}/mirar", json={"pase": secreto, "slug": slug, "x": secreto}),
        await _presentar(cliente, "canjear", secreto, slug),
        await _presentar(cliente, "canjear", secreto, slug),
        await cliente.get(f"{ruta}", headers=dueno),
        await cliente.get(f"/staff/{slug}%23pase={secreto}"),
        await cliente.get(f"/staff/{slug}?pase={secreto}"),
        await cliente.post(f"{PASE}/{secreto}"),
        await cliente.post(f"{PASE}/canjear?pase={secreto}", json={}),
    ]
    assert [r.status_code for r in respuestas[:6]] == [200, 422, 422, 200, 410, 200]
    del_aparato = _galletas(respuestas[3])[COOKIE_APARATO].value.partition(".")[2]
    assert del_aparato != secreto
    tablas = await sesion.scalars(
        text(
            "SELECT to_jsonb(p)::text FROM pase_aparato p UNION ALL "
            "SELECT to_jsonb(a)::text FROM aparato_personal a"
        )
    )
    volcado = "\n".join(tablas)
    assert volcado.count("secreto_hash") == 2
    salida = capsys.readouterr()
    # Las líneas de `httpx` son de quien pide (la prueba), no del servidor.
    registro = [
        linea
        for linea in (caplog.text + salida.out + salida.err).splitlines()
        if "http://cliente-de-pruebas" not in linea
    ]
    assert len([linea for linea in registro if "carta.peticion" in linea]) >= len(respuestas)
    for en_claro in (secreto, del_aparato):
        assert en_claro not in volcado
        assert not [linea for linea in registro if en_claro in linea]
        for respuesta in respuestas:
            assert en_claro not in respuesta.text
    nuevo, _ = await _enlace(sesion, restaurante)
    otro = aparatos.PaseNuevo(slug, datetime.now(UTC), nuevo)
    assert nuevo not in repr(otro)


@pytest.mark.parametrize("paso", ["mirar", "canjear"])
async def test_la_peticion_se_etiqueta_con_el_restaurante_del_enlace(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
    paso: str,
) -> None:
    """El de Sentry y el registro es el del enlace, no el de la barra ni el del aparato que traía; también
    en un rechazo."""
    etiquetas: list[UUID] = []
    monkeypatch.setattr(observabilidad, "etiquetar_restaurante", etiquetas.append)
    otro = await fabrica_restaurante()
    _, valor = await autorizar(sesion, otro.id)
    secreto, _ = await _enlace(sesion, restaurante)
    mal = await _presentar(cliente, paso, secreto, otro.slug, galleta(valor))
    bien = await _presentar(cliente, paso, secreto, restaurante.slug, galleta(valor))
    nadie = await _presentar(cliente, paso, nuevo_secreto(), restaurante.slug, galleta(valor))
    assert [r.status_code for r in (mal, bien, nadie)] == [410, 200, 410]
    assert etiquetas == [restaurante.id, restaurante.id]


@pytest.mark.parametrize("paso", ["mirar", "canjear"])
async def test_el_enlace_cuenta_en_la_ip_y_no_se_presenta_desde_otro_sitio(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
    paso: str,
) -> None:
    secreto, _ = await _enlace(sesion, restaurante)
    antes = await huella(sesion)
    ajena = await cliente.post(
        f"{PASE}/{paso}",
        json={"pase": secreto, "slug": restaurante.slug},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert (ajena.status_code, _sin_id(ajena)["codigo"]) == (403, "ORIGEN_NO_PERMITIDO")
    monkeypatch.setattr(limites_op, "por_ip", VentanaMovil(1))
    primera = await _presentar(cliente, paso, nuevo_secreto(), restaurante.slug)
    segunda = await _presentar(cliente, paso, secreto, restaurante.slug)
    assert (primera.status_code, segunda.status_code) == (410, 429)
    assert await huella(sesion) == antes


async def test_los_enlaces_se_purgan_un_dia_despues_de_vencer(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """03 §7: usados o no. El aparato que nació de uno se queda."""
    usado, dueno = await _enlace(sesion, restaurante)
    await aparatos.canjear_pase(sesion, usado, restaurante.slug, None)
    sin_usar, _ = await _enlace(sesion, restaurante, dueno)
    await _envejecer(sesion, 24 * 3600 + 130)
    vencido_hace_poco, _ = await _enlace(sesion, restaurante, dueno)
    await _envejecer(sesion, 23 * 3600)
    assert [await aparatos.purgar_pases(sesion, lote=1) for _ in range(3)] == [1, 1, 0]
    assert await aparatos.restaurante_del_pase(sesion, usado) is None
    assert await aparatos.restaurante_del_pase(sesion, sin_usar) is None
    assert await aparatos.restaurante_del_pase(sesion, vencido_hace_poco) == restaurante.id
    assert len(await _aparatos_de(sesion, restaurante.id)) == 1


async def test_el_ciclo_borra_todos_los_enlaces_viejos_aunque_no_quepan_en_un_lote(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_sesion: Any
) -> None:
    for _ in range(2):
        await _enlace(sesion, restaurante)
    await _envejecer(sesion, 24 * 3600 + 130)
    await servicio_sesion.TrabajoPeriodico(fabrica_sesion, lote=1).ciclo()
    assert await sesion.scalar(select(func.count()).select_from(PaseAparato)) == 0
