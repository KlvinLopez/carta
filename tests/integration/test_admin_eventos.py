"""T-3.7 · la línea del panel del dueño: el pase de línea y `GET /admin/eventos` (ADR-018 §9).

Como `test_linea_personal.py`: datos **confirmados** (`tests/avisos_pruebas.py`) y la escucha
de avisos de este proceso. Se fija que:

- el pase se canjea sólo con el token de un dueño y para su restaurante, con la cookie
  `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/admin/eventos`;
- la línea abre sólo con el pase (sin él, vencido, de otra audiencia o con el token: 401) y su
  `hola` y sus `cambio` llevan el `ETag` de `mesas-vivo`, sin datos de negocio;
- revocar al operador (baja o cambio de rol) cierra su línea con `fin` (`acceso_revocado`) en el
  siguiente aviso o latido; un pase para un restaurante del que no es dueño no da nada;
- el pase **no abre ninguna otra ruta** de `/admin` (lecturas y escrituras).
"""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import jwt
import pytest
from httpx import AsyncClient
from sqlalchemy import text

from app.core.config import settings
from app.core.firebase import obtener_verificador
from app.core.seguridad import (
    COOKIE_LINEA_PANEL,
    Invitado,
    PaseLinea,
    emitir_pase_linea,
    emitir_token_invitado,
)
from app.db import async_session
from app.db.models import Restaurante, Usuario
from app.main import app
from app.services import avisos, bajas
from app.services import sesion as servicio_sesion
from tests import fabricas
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de
from tests.avisos_pruebas import (
    LineaCruda,
    MesaConfirmada,
    cliente_confirmado,
    con_cookie,
    entrar,
    escucha_en_proceso,
)
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import borrar_restaurante
from tests.integration.test_auth_admin import rutas_api

A = "/api/v1/admin"
# La línea del panel: una por restaurante (enmienda del ADR-018 §9, ronda de la maestra, B1). Es
# la **única** ruta de `/admin` con `{rid}` que no depende del token: abre con el pase.
RUTA_LINEA = f"{A}/eventos/{{rid}}"
UUID_X = "00000000-0000-4000-8000-0000000000aa"
# Lo único que puede viajar en un mensaje de la línea (ADR-018: ningún dato de negocio).
CAMPOS_DE_LINEA = {"evento", "etag", "ventana_reconexion_s", "motivo"}


@pytest.fixture(autouse=True)
def memoria_limpia() -> None:
    servicio_sesion.cache_estados.vida = servicio_sesion.VIDA_ESTADO_SEGUNDOS
    servicio_sesion.cache_estados.vaciar()


@pytest.fixture
def plazos_cortos(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "LINEA_LATIDO_S", 1.0)
    monkeypatch.setattr(settings, "LINEA_VIDA_S", 5.0)


@dataclass
class Fonda:
    """Un restaurante confirmado con una mesa, un platillo y su dueña."""

    mesa: MesaConfirmada
    platillo_id: UUID
    usuario_id: UUID
    cabecera: dict[str, str]

    @property
    def restaurante_id(self) -> UUID:
        return self.mesa.restaurante

    @property
    def base(self) -> str:
        return f"{A}/restaurantes/{self.restaurante_id}"


async def _fonda() -> Fonda:
    mesa = await MesaConfirmada.crear()
    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        categoria = await fabricas.crear_categoria(s, restaurante)
        platillo = await fabricas.crear_platillo(s, restaurante, categoria)
        operador = await fabricas.crear_operador(s, restaurante)
        usuario = await s.get(Usuario, operador.usuario_id)
        assert usuario is not None
        return Fonda(mesa, platillo.id, usuario.id, cabecera_de(usuario.firebase_uid))


@pytest.fixture
async def fondas(esquema_migrado: str) -> AsyncIterator[tuple[Fonda, Fonda]]:
    uno, otro = await _fonda(), await _fonda()
    try:
        yield uno, otro
    finally:
        # Los dos restaurantes antes que sus dueños: una prueba hace a una misma persona dueña de
        # los dos, y borrarla se llevaría en cascada su fila de operadora del que queda.
        for fonda in (uno, otro):
            await borrar_restaurante(async_session, fonda.restaurante_id)
        async with async_session() as s:
            async with borrado_fisico(s):
                for fonda in (uno, otro):
                    await s.execute(
                        text("DELETE FROM usuario WHERE id = :u"), {"u": fonda.usuario_id}
                    )
            await s.commit()


@pytest.fixture
async def http(esquema_migrado: str) -> AsyncIterator[AsyncClient]:
    app.dependency_overrides[obtener_verificador] = lambda: VERIFICADOR_DE_PRUEBA
    try:
        async with await cliente_confirmado() as cliente:
            yield cliente
    finally:
        app.dependency_overrides.pop(obtener_verificador, None)


@pytest.fixture
async def escucha(esquema_migrado: str) -> AsyncIterator[avisos.Escucha]:
    async for escucha in escucha_en_proceso():
        yield escucha


async def _canjear(http: AsyncClient, fonda: Fonda) -> str:
    respuesta = await http.post(f"{fonda.base}/linea", headers=fonda.cabecera)
    assert respuesta.status_code == 204, respuesta.text
    (galleta,) = [
        v for v in respuesta.headers.get_list("set-cookie") if v.startswith(COOKIE_LINEA_PANEL)
    ]
    return galleta.split(";", 1)[0].split("=", 1)[1]


def _rid_del(pase: str | None) -> str:
    try:
        return str(jwt.decode(pase or "", options={"verify_signature": False})["rid"])
    except (jwt.PyJWTError, KeyError):
        return UUID_X


def _linea(pase: str | None, rid: UUID | str | None = None, **extra: Any) -> LineaCruda:
    """La línea del restaurante `rid` (por omisión, el del pase) con ese pase en su cookie."""
    ruta = RUTA_LINEA.replace("{rid}", str(rid) if rid is not None else _rid_del(pase))
    return LineaCruda(pase, ruta=ruta, cookie=COOKIE_LINEA_PANEL, **extra)


async def _etag_vivo(http: AsyncClient, fonda: Fonda) -> str:
    respuesta = await http.get(f"{fonda.base}/mesas-vivo", headers=fonda.cabecera)
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.headers["etag"]


async def _comanda(http: AsyncClient, fonda: Fonda) -> None:
    token = await entrar(http, fonda.mesa.codigo)
    agregado = await http.post(
        "/api/v1/p/orden/items",
        json={"platillo_id": str(fonda.platillo_id), "cantidad": 1},
        headers=con_cookie(token),
    )
    assert agregado.status_code == 201, agregado.text
    confirmado = await http.post("/api/v1/p/orden/confirmar", headers=con_cookie(token))
    assert confirmado.status_code == 200, confirmado.text


def _sin_datos_de_negocio(*mensajes: Any) -> None:
    for mensaje in mensajes:
        assert set(mensaje.datos) <= CAMPOS_DE_LINEA, mensaje


async def _operador(fonda: Fonda, cambio: str) -> None:
    async with async_session() as s:
        await s.execute(
            text(f"UPDATE operador_restaurante SET {cambio} WHERE usuario_id = :u"),
            {"u": fonda.usuario_id},
        )
        await s.commit()


# ---------------------------------------------------------------------------
# El canje
# ---------------------------------------------------------------------------


async def test_el_pase_es_una_cookie_estricta_solo_para_la_linea(
    fondas: tuple[Fonda, Fonda], http: AsyncClient
) -> None:
    uno, _ = fondas
    respuesta = await http.post(f"{uno.base}/linea", headers=uno.cabecera)
    assert respuesta.status_code == 204
    assert respuesta.headers["cache-control"] == "private, no-store"
    (galleta,) = respuesta.headers.get_list("set-cookie")
    atributos = {a.strip().split("=", 1)[0].lower(): a for a in galleta.split(";")[1:]}
    assert {"httponly", "secure", "samesite", "path", "max-age"} <= set(atributos)
    assert atributos["samesite"].strip().lower() == "samesite=strict"
    assert atributos["path"].strip() == f"Path=/api/v1/admin/eventos/{uno.restaurante_id}"
    assert atributos["max-age"].strip() == "Max-Age=1800"
    # Sin token no hay pase.
    sin_token = await http.post(f"{uno.base}/linea")
    assert sin_token.status_code == 401
    assert "set-cookie" not in sin_token.headers


async def test_el_canje_pone_su_propio_cache_control_sin_contar_con_el_middleware() -> None:
    """Microrronda de la maestra (M3): por HTTP la mutación que quita `Cache-Control` del canje
    es equivalente, porque `app/core/cabeceras.py` pone `private, no-store` a lo que responde
    `/api/v1/admin` sin el suyo. La respuesta que lleva el `Set-Cookie` del pase no depende de
    eso: llamada sin la pila de middlewares, ya trae la cabecera."""
    from uuid import uuid4

    from app.api.admin.dependencias import DuenoActual
    from app.api.admin.pedidos import SIN_CACHE, canjear_pase
    from app.services import permisos

    rid = uuid4()
    restaurante = Restaurante(id=rid, nombre="x", slug="x")
    dueno = DuenoActual(usuario_id=uuid4(), restaurante=restaurante, actor=permisos.Dueno(rid))
    respuesta = await canjear_pase(dueno=dueno)
    assert respuesta.status_code == 204
    assert respuesta.headers["cache-control"] == SIN_CACHE == "private, no-store"
    assert f"Path=/api/v1/admin/eventos/{rid}" in respuesta.headers["set-cookie"]


async def test_el_pase_de_otro_restaurante_no_se_emite(
    fondas: tuple[Fonda, Fonda], http: AsyncClient
) -> None:
    """Regla dura 6: con su token y el `rid` de otro restaurante, el 404 de siempre y sin
    cookie."""
    uno, otro = fondas
    respuesta = await http.post(f"{otro.base}/linea", headers=uno.cabecera)
    assert respuesta.status_code == 404
    assert respuesta.json()["error"]["codigo"] == "RECURSO_NO_ENCONTRADO"
    assert "set-cookie" not in respuesta.headers


# ---------------------------------------------------------------------------
# T-4.39 (ADR-023 §3) · Una cookie falsa con el mismo nombre
# ---------------------------------------------------------------------------


def _firmado_con_otra_clave(fonda: Fonda) -> str:
    """Lo que puede fabricar quien no tiene `SECRET_KEY`: los mismos datos, con otra firma."""
    bueno = emitir_pase_linea(
        PaseLinea(usuario_id=fonda.usuario_id, restaurante_id=fonda.restaurante_id)
    )
    datos = jwt.decode(bueno, options={"verify_signature": False})
    return jwt.encode(datos, "z" * 43, algorithm="HS256")


@pytest.mark.parametrize(
    "donde", ["antes", "despues", "rodeada", "en_la_primera_cabecera", "en_la_segunda_cabecera"]
)
async def test_una_cookie_falsa_no_tapa_a_la_buena(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, escucha: avisos.Escucha, donde: str
) -> None:
    """Una página de la carta puede poner una `carta_linea_panel` para todo el dominio, y el
    navegador manda las dos. Antes ganaba la última y Pedidos se quedaba sin línea."""
    uno, otro = fondas
    pase = await _canjear(http, uno)
    falsas = [
        "x",
        "",
        "a" * 5000,
        _firmado_con_otra_clave(uno),
        emitir_token_invitado(Invitado(uno.usuario_id, uno.usuario_id, uno.restaurante_id)),
        await _canjear(http, otro),  # buena, pero de otro restaurante
    ]
    ruido = "; ".join(f"{COOKIE_LINEA_PANEL}={v}" for v in falsas)
    buena = f"{COOKIE_LINEA_PANEL}={pase}"
    # HTTP/2 puede partir las cookies en varias cabeceras. `LineaCruda` pone la suya en la primera
    # y ésta es la segunda.
    if donde == "en_la_primera_cabecera":
        linea = _linea(pase, uno.restaurante_id, cabeceras={"Cookie": ruido})
    elif donde == "en_la_segunda_cabecera":
        linea = _linea("x", uno.restaurante_id, cabeceras={"Cookie": f"{ruido}; {buena}"})
    else:
        partes = {
            "antes": [ruido, buena],
            "despues": [buena, ruido],
            "rodeada": ["otra=1", ruido, buena, ruido],
        }[donde]
        linea = _linea(None, uno.restaurante_id, cabeceras={"Cookie": "; ".join(partes)})
    await linea.abrir()
    try:
        assert linea.estado == 200, linea.cuerpo
        assert (await linea.siguiente()).datos["etag"] == await _etag_vivo(http, uno)
    finally:
        await linea.cerrar()


async def test_una_cookie_falsa_no_gana(fondas: tuple[Fonda, Fonda], http: AsyncClient) -> None:
    """Ninguna sola, ni todas juntas, abre la línea; ni la de otro restaurante la suya aquí."""
    uno, otro = fondas
    falsas = ["x", "a" * 5000, _firmado_con_otra_clave(uno), await _canjear(http, otro)]
    for valores in ([v] for v in falsas):
        await _es_401(uno, valores)
    await _es_401(uno, falsas)


async def test_con_muchas_iguales_se_prueban_las_primeras_y_no_mas(
    fondas: tuple[Fonda, Fonda],
    http: AsyncClient,
    escucha: avisos.Escucha,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Comprobar una firma cuesta: una petición con miles de cookies iguales no paga miles. Las que
    otra página puede poner por delante de la buena (una por ruta) caben de sobra."""
    from app.core import seguridad

    uno, _ = fondas
    pase = await _canjear(http, uno)
    firmas: list[str] = []
    leer = seguridad._leer_pase_linea

    def contar(token: str) -> PaseLinea:
        firmas.append(token)
        return leer(token)

    monkeypatch.setattr(seguridad, "_leer_pase_linea", contar)
    vacias = f"{COOKIE_LINEA_PANEL}=; " * 40  # no cuentan: no hay nada que comprobar
    falsas = [f"{COOKIE_LINEA_PANEL}=x{n}" for n in range(3000)]
    buena = f"{COOKIE_LINEA_PANEL}={pase}"
    linea = _linea(
        None, uno.restaurante_id, cabeceras={"Cookie": vacias + "; ".join([*falsas[:31], buena])}
    )
    await linea.abrir()
    await linea.cerrar()
    assert linea.estado == 200, linea.cuerpo
    firmas.clear()
    linea = await _linea(None, uno.restaurante_id, cabeceras={"Cookie": "; ".join(falsas)}).abrir()
    await linea.cerrar()
    assert linea.estado == 401
    assert firmas == [f"x{n}" for n in range(32)]


async def _es_401(fonda: Fonda, valores: list[str]) -> None:
    galletas = "; ".join(f"{COOKIE_LINEA_PANEL}={v}" for v in valores)
    linea = await _linea(None, fonda.restaurante_id, cabeceras={"Cookie": galletas}).abrir()
    await linea.cerrar()
    assert linea.estado == 401, valores


# ---------------------------------------------------------------------------
# La línea
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.6")
async def test_el_hola_y_el_cambio_llevan_el_etag_de_mesas_vivo_y_nada_mas(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, escucha: avisos.Escucha
) -> None:
    uno, otro = fondas
    linea = await _linea(await _canjear(http, uno)).abrir()
    linea_otro = await _linea(await _canjear(http, otro)).abrir()
    try:
        assert linea.estado == 200
        assert linea.cabeceras_respuesta["cache-control"] == "no-store, no-transform"
        hola = await linea.siguiente()
        assert hola.evento == "hola" and hola.retry == 3000
        assert hola.datos["etag"] == await _etag_vivo(http, uno)
        assert (await linea_otro.siguiente()).evento == "hola"
        await _comanda(http, uno)
        # Entrar y pedir también avisan: se toma el último cambio y se compara con la lectura.
        cambio = await linea.siguiente()
        etag = await _etag_vivo(http, uno)
        mensajes = [hola, cambio]
        while cambio.datos["etag"] != etag:
            assert cambio.evento == "cambio"
            cambio = await linea.siguiente()
            mensajes.append(cambio)
        assert cambio.evento == "cambio"
        await linea_otro.nada_en(0.3)
        _sin_datos_de_negocio(*mensajes)
    finally:
        await linea.cerrar()
        await linea_otro.cerrar()


@pytest.mark.parametrize(
    "cambio", ["activo = false", "rol = 'gerente'"], ids=["baja", "deja de ser dueño"]
)
async def test_revocar_al_operador_cierra_su_linea_en_el_siguiente_aviso(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, escucha: avisos.Escucha, cambio: str
) -> None:
    """El cambio en `operador_restaurante` avisa (0008): la línea lee la foto, ve que ya no es
    dueño y manda `fin` con `acceso_revocado`, sin más mensajes."""
    uno, _ = fondas
    linea = await _linea(await _canjear(http, uno)).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        await _operador(uno, cambio)
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "acceso_revocado")
        _sin_datos_de_negocio(fin)
        await linea.esperar_fin()
        await linea.nada_en(0.2)
    finally:
        await linea.cerrar()
    assert avisos.registro.total == 0


@pytest.mark.ac("AC-44.1")
async def test_dar_de_baja_el_restaurante_cierra_la_linea_y_no_deja_abrir_otra(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, escucha: avisos.Escucha
) -> None:
    """T-4.47. La pantalla de Pedidos abierta en otro aparato se entera por el aviso del disparador; con el
    pase que ya tenía, la siguiente línea sólo recibe su `fin`. La de otro restaurante sigue."""
    uno, otro = fondas
    pase = await _canjear(http, uno)
    linea = await _linea(pase).abrir()
    de_otro = await _linea(await _canjear(http, otro)).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        assert (await de_otro.siguiente()).evento == "hola"
        async with async_session() as s:
            restaurante = await s.get_one(Restaurante, uno.restaurante_id)
            await bajas.dar_de_baja(
                s,
                uno.usuario_id,
                uno.restaurante_id,
                nombre=restaurante.nombre,
                entro_en=datetime.now(UTC),
            )
        fin = await linea.siguiente()
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "restaurante_inactivo")
        _sin_datos_de_negocio(fin)
        await linea.esperar_fin()
        tarde = await _linea(pase).abrir()
        try:
            assert tarde.estado == 200
            assert (await tarde.siguiente()).datos == {
                "motivo": "restaurante_inactivo",
                **fin.datos,
            }
            await tarde.esperar_fin()
            assert tarde.mensajes.empty()
        finally:
            await tarde.cerrar()
        await de_otro.nada_en(0.3)
    finally:
        await linea.cerrar()
        await de_otro.cerrar()
    canje = await http.post(f"{uno.base}/linea", headers=uno.cabecera)
    assert canje.status_code == 404


async def test_sin_aviso_el_latido_revalida_al_operador_y_cierra(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, plazos_cortos: None
) -> None:
    """Sin escucha (ningún aviso llega): el siguiente latido lee la base y manda `fin`."""
    uno, _ = fondas
    linea = await _linea(await _canjear(http, uno)).abrir()
    try:
        assert (await linea.siguiente()).evento == "hola"
        latido = await linea.siguiente(3)
        assert latido.evento == "latido"
        _sin_datos_de_negocio(latido)
        await _operador(uno, "activo = false")
        fin = await linea.siguiente(3)
        assert (fin.evento, fin.datos["motivo"]) == ("fin", "acceso_revocado")
    finally:
        await linea.cerrar()


async def test_quien_ya_no_es_dueno_al_abrir_recibe_un_solo_fin(
    fondas: tuple[Fonda, Fonda], http: AsyncClient
) -> None:
    """Con un pase vigente de alguien que dejó de ser dueño, y con un pase (firmado, de esta
    audiencia) para un restaurante del que no es dueño: un solo `fin`, sin `hola` ni versión."""
    uno, otro = fondas
    pase = await _canjear(http, uno)
    ajeno = emitir_pase_linea(
        PaseLinea(usuario_id=uno.usuario_id, restaurante_id=otro.restaurante_id)
    )
    await _operador(uno, "activo = false")
    for valor in (pase, ajeno):
        linea = await _linea(valor).abrir()
        try:
            assert linea.estado == 200
            fin = await linea.siguiente()
            assert (fin.evento, fin.datos["motivo"]) == ("fin", "acceso_revocado")
            await linea.esperar_fin()
            assert "etag" not in linea.cuerpo.decode()
        finally:
            await linea.cerrar()
    assert avisos.registro.total == 0


async def test_sin_pase_vencido_o_de_otra_audiencia_no_hay_linea(
    fondas: tuple[Fonda, Fonda], http: AsyncClient
) -> None:
    uno, _ = fondas
    pase = PaseLinea(usuario_id=uno.usuario_id, restaurante_id=uno.restaurante_id)
    vencido = emitir_pase_linea(pase, ahora=datetime.now(UTC) - timedelta(minutes=31))
    # El mismo contenido con la audiencia del comensal: no pasa por pase de línea.
    otra_audiencia = jwt.encode(
        {
            **jwt.decode(emitir_pase_linea(pase), options={"verify_signature": False}),
            "aud": "carta:invitado",
        },
        settings.SECRET_KEY,
        algorithm=settings.JWT_ALGORITMO,
    )
    comensal = emitir_token_invitado(
        Invitado(
            miembro_id=uno.usuario_id, sesion_id=uno.usuario_id, restaurante_id=uno.restaurante_id
        )
    )
    casos = {
        "sin pase": (_linea(None), "SIN_CREDENCIAL"),
        "vencido": (_linea(vencido), "TOKEN_EXPIRADO"),
        "otra audiencia": (_linea(otra_audiencia), "TOKEN_INVALIDO"),
        "token del comensal": (_linea(comensal), "TOKEN_INVALIDO"),
        "manipulado": (_linea(emitir_pase_linea(pase)[:-3] + "abc"), "TOKEN_INVALIDO"),
        "con el token y sin pase": (
            _linea(None, cabeceras={"Authorization": uno.cabecera["Authorization"]}),
            "SIN_CREDENCIAL",
        ),
    }
    for nombre, (linea, codigo) in casos.items():
        await linea.abrir()
        await linea.esperar_fin()
        assert linea.estado == 401, nombre
        assert codigo in linea.cuerpo.decode(), (nombre, linea.cuerpo)
        assert linea.cabeceras_respuesta["cache-control"] == "no-store", nombre
    otro_sitio = await _linea(
        emitir_pase_linea(pase), cabeceras={"Sec-Fetch-Site": "cross-site"}
    ).abrir()
    await otro_sitio.esperar_fin()
    assert otro_sitio.estado == 403
    navegacion = await _linea(
        emitir_pase_linea(pase), cabeceras={"Sec-Fetch-Mode": "navigate"}
    ).abrir()
    await navegacion.esperar_fin()
    assert navegacion.estado == 403
    assert avisos.registro.total == 0


# ---------------------------------------------------------------------------
# Un pase por restaurante (ronda de la maestra, B1)
# ---------------------------------------------------------------------------


async def test_un_mismo_navegador_guarda_un_pase_por_restaurante_y_cada_linea_escucha_el_suyo(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, escucha: avisos.Escucha
) -> None:
    """La dueña de dos restaurantes, con **un solo** tarro de cookies (un navegador): canjear el
    pase de B no pisa el de A (cada uno en su `Path`), cada línea saluda con el `ETag` de su
    restaurante y un cambio en A sale por la línea de A y no por la de B."""
    uno, otro = fondas
    async with async_session() as s:
        restaurante = await s.get(Restaurante, otro.restaurante_id)
        usuario = await s.get(Usuario, uno.usuario_id)
        assert restaurante is not None and usuario is not None
        await fabricas.crear_operador(s, restaurante, usuario=usuario)
    dos = Fonda(otro.mesa, otro.platillo_id, uno.usuario_id, uno.cabecera)
    for fonda in (uno, dos):
        respuesta = await http.post(f"{fonda.base}/linea", headers=fonda.cabecera)
        assert respuesta.status_code == 204, respuesta.text
        (galleta,) = respuesta.headers.get_list("set-cookie")
        assert f"Path=/api/v1/admin/eventos/{fonda.restaurante_id}" in galleta
    tarro = {c.path: c.value for c in http.cookies.jar if c.name == COOKIE_LINEA_PANEL}
    assert set(tarro) == {
        f"/api/v1/admin/eventos/{uno.restaurante_id}",
        f"/api/v1/admin/eventos/{dos.restaurante_id}",
    }
    pase_a = tarro[f"/api/v1/admin/eventos/{uno.restaurante_id}"]
    pase_b = tarro[f"/api/v1/admin/eventos/{dos.restaurante_id}"]
    linea_a = await _linea(pase_a, uno.restaurante_id).abrir()
    linea_b = await _linea(pase_b, dos.restaurante_id).abrir()
    try:
        assert (await linea_a.siguiente()).datos["etag"] == await _etag_vivo(http, uno)
        assert (await linea_b.siguiente()).datos["etag"] == await _etag_vivo(http, dos)
        await _comanda(http, uno)
        cambio = await linea_a.siguiente()
        assert cambio.evento == "cambio"
        await linea_b.nada_en(0.5)
    finally:
        await linea_a.cerrar()
        await linea_b.cerrar()
    # El pase de A presentado a mano en la línea de B: el mismo 401 que sin pase.
    cruzada = await _linea(pase_a, dos.restaurante_id).abrir()
    await cruzada.esperar_fin()
    assert cruzada.estado == 401
    assert "SIN_CREDENCIAL" in cruzada.cuerpo.decode()
    assert avisos.registro.total == 0


# No miran ninguna sesión: lo comprueba la prueba de abajo, y su lista es cerrada (`test_auth_admin.py`).
DE_LOS_AVISOS = [f"{A}/avisos/{que}" for que in ("acuse", "codigo", "llave", "sigo")]
DEL_ENLACE = [f"{A}/correo/{que}" for que in ("aceptar", "rechazar", "ver")]
# Los textos legales se leen antes de que haya sesión (T-4.112; `test_textos_rutas.py`).
DE_LOS_TEXTOS = f"{A}/textos"


def test_la_linea_es_la_unica_ruta_de_admin_con_rid_que_no_depende_del_token() -> None:
    """Las guardas de las demás pruebas siguen en pie: toda ruta de `/admin` depende de
    `operador_actual` salvo la línea del panel, que abre con el pase, las tres del enlace del correo
    (T-4.58), las cuatro de la página de avisos (T-4.59) y la de los textos legales (T-4.112), que no
    llevan `rid`."""
    sin_token = sorted(
        ruta
        for ruta, api, heredadas in rutas_api()
        if ruta.startswith(f"{A}/")
        and "operador_actual"
        not in {getattr(d.dependency, "__name__", "") for d in heredadas}
        | {getattr(sub.call, "__name__", "") for sub in api.dependant.dependencies}
    )
    assert sin_token == [*DE_LOS_AVISOS, *DEL_ENLACE, RUTA_LINEA, DE_LOS_TEXTOS]


# ---------------------------------------------------------------------------
# El pase no abre ninguna otra ruta de `/admin`
# ---------------------------------------------------------------------------


def _rutas_admin() -> list[tuple[str, str]]:
    return sorted(
        (metodo, ruta)
        for ruta, api, _ in rutas_api()
        if ruta.startswith(f"{A}/")
        and ruta != RUTA_LINEA
        and ruta not in (*DE_LOS_AVISOS, *DEL_ENLACE, DE_LOS_TEXTOS)
        for metodo in api.methods
    )


RUTAS_ADMIN = _rutas_admin()


def test_el_recorrido_ve_las_rutas_del_panel() -> None:
    vistas = {r for _, r in RUTAS_ADMIN}
    assert f"{A}/restaurantes/{{rid}}/mesas-vivo" in vistas
    assert f"{A}/restaurantes/{{rid}}/pedidos/miembros/{{miembro_id}}/pago/validar" in vistas
    assert len(RUTAS_ADMIN) > 50


@pytest.mark.parametrize(("metodo", "ruta"), RUTAS_ADMIN, ids=[f"{m} {r}" for m, r in RUTAS_ADMIN])
async def test_el_pase_no_abre_ninguna_otra_ruta_de_admin(
    fondas: tuple[Fonda, Fonda], http: AsyncClient, metodo: str, ruta: str
) -> None:
    """Con un pase vigente de la dueña (y los ids de su restaurante), sin `Authorization`:
    toda ruta de `/admin`, de lectura o de escritura, responde 401 como sin credencial."""
    uno, _ = fondas
    pase = emitir_pase_linea(
        PaseLinea(usuario_id=uno.usuario_id, restaurante_id=uno.restaurante_id)
    )
    url = re.sub(
        r"\{(\w+)\}", lambda m: str(uno.restaurante_id) if m.group(1) == "rid" else UUID_X, ruta
    )
    respuesta = await http.request(metodo, url, headers={"Cookie": f"{COOKIE_LINEA_PANEL}={pase}"})
    assert respuesta.status_code == 401, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "SIN_CREDENCIAL"
