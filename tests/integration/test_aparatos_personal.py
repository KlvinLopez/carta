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
from http.cookies import SimpleCookie
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion.dependencias import aparato_autorizado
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
    PersonalRestaurante,
    Platillo,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import aparatos, avisos
from app.services import comanda as servicio_comanda
from tests import auth_pruebas, fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, galleta
from tests.avisos_pruebas import LineaCruda, escucha_en_proceso
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import Fabrica
from tests.integration.test_auth_admin import rutas_api
from tests.integration.test_permisos_personal import CLASIFICACION, CODIGO_APARATO
from tests.personal_pruebas import alguien_espera_un_candado, token_de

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
    cliente: AsyncClient, slug: str, *cookies: str
) -> tuple[Response, str | None]:
    """`POST /op/aparatos/codigo`; devuelve la respuesta y la cookie de espera."""
    respuesta = await cliente.post(
        f"{OP}/aparatos/codigo", json={"slug": slug}, headers=_cookie(*cookies)
    )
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
            if CLASIFICACION.get((metodo, ruta.removeprefix(OP))) != CODIGO_APARATO:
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
    `test_toda_ruta_de_op_esta_clasificada` ata a la app) salvo las del código del aparato, y
    todas dependen de `aparato_autorizado` antes que de nada más."""
    esperadas = {c for c, clase in CLASIFICACION.items() if clase != CODIGO_APARATO}
    assert set(RUTAS_CON_APARATO) == esperadas
    assert len(RUTAS_CON_APARATO) >= 29
    for ruta, _api, heredadas in rutas_api():
        if ruta.startswith(OP + "/") and "/aparatos/" not in ruta:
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
    if ruta == "/personal/{slug}":
        return f"{OP}/personal/{e.restaurante.slug}", None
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
    # La credencial se entrega una sola vez.
    assert (await _consultar(cliente, espera)).status_code == 410
    _ = marisol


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
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    dueno = await _dueno(sesion, restaurante)
    codigos = []
    for _ in range(aparatos.MAX_PENDIENTES):
        pedido, _ = await _pedir_codigo(cliente, restaurante.slug)
        assert pedido.status_code == 201
        codigos.append(pedido.json()["codigo"])
    lleno, espera = await _pedir_codigo(cliente, restaurante.slug)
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
    assert len(RUTAS_DEL_DUENO) == 4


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
    if url.endswith("/baja"):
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
    cabecera = _cookie(f"{COOKIE_PERSONAL}={await token_de(sesion, marisol)}", galleta(telefono))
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
        token = await token_de(s, persona)
        aparato, cookie = await autorizar(s, restaurante.id, nombre="Teléfono de Marisol")
        datos = LocalConfirmado(
            restaurante.id, operador.usuario_id, persona, token, aparato, cookie
        )
    try:
        yield datos
    finally:
        async with async_session() as s:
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
    """3 días sin usarse no avisan (es el reloj): lo ve el latido, que relee de la base."""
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
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "aparato_no_autorizado")
    finally:
        await linea.cerrar()


@pytest.mark.ac("AC-41.5")
async def test_una_baja_mientras_la_accion_espera_su_candado_no_deja_nada_hecho(
    motor_pruebas: Any,
) -> None:
    """Nota 11 de la maestra: atender espera el candado de la sesión; mientras, el dueño da de
    baja el aparato. Al soltarse el candado, la acción no se hace (el 403 del aparato)."""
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
            comanda_id = await s.scalar(
                select(Comanda.id).where(Comanda.sesion_id == invitado.sesion_id)
            )
        assert comanda_id is not None

        async def atender() -> object:
            async with real.fabrica() as s:
                return await servicio_comanda.atender(
                    s, real.restaurante_id, comanda_id, persona.id, aparato_id=aparato.id
                )

        async with real.fabrica() as candado:
            await candado.execute(
                text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"),
                {"s": invitado.sesion_id},
            )
            tarea = asyncio.create_task(atender())
            await alguien_espera_un_candado()
            async with real.fabrica() as s:
                await aparatos.dar_de_baja(s, real.restaurante_id, operador.usuario_id, aparato.id)
            await candado.rollback()
        with pytest.raises(Exception) as error:
            await asyncio.wait_for(tarea, 5)
        assert getattr(error.value, "codigo", None) == "APARATO_NO_AUTORIZADO"
        async with real.fabrica() as s:
            estado = await s.scalar(
                text("SELECT estado::text FROM comanda WHERE id = :c"), {"c": comanda_id}
            )
            # `mesa_confirmada` borra el restaurante (y al operador), no la cuenta del dueño.
            await s.execute(
                text("DELETE FROM operador_restaurante WHERE id = :o"), {"o": operador.id}
            )
            await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": operador.usuario_id})
            await s.commit()
        assert estado == "abierta"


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
    cabecera = _cookie(f"{COOKIE_PERSONAL}={await token_de(sesion, persona)}", galleta(cookie))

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
    en_ceiba = _cookie(f"{COOKIE_PERSONAL}={await token_de(sesion, luis)}", galleta(telefono))
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    # AC-41.9: en la entrada del otro, como no autorizado; pedir el código no le quita La Ceiba.
    ajena = await cliente.get(f"{OP}/personal/{otro.slug}", headers=_cookie(galleta(telefono)))
    assert ajena.status_code == 403
    pedido, espera = await _pedir_codigo(cliente, otro.slug, galleta(telefono))
    assert pedido.status_code == 201
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 200
    aprobado = await _aprobar(cliente, otro, dueno_otro, pedido.json()["codigo"], "Luis")
    assert aprobado.status_code == 201
    # Ya no entra a La Ceiba desde ese teléfono, y Doña Lupe deja de verlo.
    assert (await cliente.get(f"{OP}/mesas", headers=en_ceiba)).status_code == 403
    lista = await cliente.get(f"{A}/restaurantes/{ceiba.id}/aparatos", headers=lupe)
    assert lista.json()["aparatos"] == []
    viejo = await sesion.scalar(
        select(AparatoPersonal)
        .where(AparatoPersonal.restaurante_id == ceiba.id)
        .execution_options(populate_existing=True)
    )
    assert viejo is not None and (viejo.activo, viejo.motivo_baja) == (False, "otro_restaurante")
    # El teléfono recoge su nueva credencial y opera el otro restaurante.
    listo = await _consultar(cliente, espera)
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
    await sesion.execute(
        text(
            "UPDATE codigo_aparato SET creado_en = now() - interval '2 days', "
            "vence_en = now() - interval '1 day 1 minute' WHERE id = :c"
        ),
        {"c": viejo.credencial.id},
    )
    await sesion.commit()
    aparato, _ = await autorizar(sesion, restaurante.id)
    assert await aparatos.purgar_codigos(sesion, lote=1) == 1
    quedan = await sesion.scalars(
        select(CodigoAparato.id).where(CodigoAparato.restaurante_id == restaurante.id)
    )
    assert list(quedan.all()) == [reciente.credencial.id]
    assert await sesion.get(AparatoPersonal, aparato.id) is not None
