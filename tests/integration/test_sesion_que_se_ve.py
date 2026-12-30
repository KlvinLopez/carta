"""T-4.146: lo que se toca en la mesa de antes no se hace en la de ahora (AC-34.7).

Ana tenía abierta la mesa 3 de El Faro en una pestaña y desde otra se cambió a la 7 de La Ceiba. La
cookie es una por teléfono: la pestaña que sigue enseñando la 3 escribía **en la 7**. Ahora toda
escritura puede decir qué sesión tenía a la vista (`X-Carta-Sesion`): si no es la del pase, 409
`SESION_NO_VIGENTE`, siempre igual y sin mirar la base.

- Las dos sesiones son de verdad y cada acción se prepara para que en la 7 **sí se pueda hacer**: el
  control es la misma petición sin la cabecera (la app de antes) y con la sesión de la 7.
- Toda escritura de `/p` está clasificada aquí: una ruta nueva sin clasificar pone la prueba en rojo.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import event, func, select, text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.api.publico import limites
from app.core.seguridad import emitir_token_invitado, invitado_de_la_mesa, verificar_token_invitado
from app.db.models import LoteAnalitica, Mesa, Restaurante, VisitaAnalitica
from app.main import app
from app.services import sesion as servicio_sesion
from tests.cambio_de_mesa_pruebas import foto_de_las_mesas
from tests.comanda_pruebas import agregar, confirmar
from tests.conftest import Fabrica
from tests.entrada_pruebas import valor_de
from tests.integration.test_auth_admin import rutas_api
from tests.invitado_pruebas import P, con_token, entrar
from tests.llave_pruebas import llaves_de_prueba
from tests.op_mesa_pruebas import Ceiba, ceiba

__all__ = ["ceiba"]

CABECERA = "X-Carta-Sesion"
CLAVE = "toque-6d1f0a52-4b7c-4e39-9d18-c2a7b5e0f431"


@dataclass
class DosMesas:
    """Ana ya está en la 7 de La Ceiba; `faro` es la sesión que su otra pestaña sigue enseñando."""

    c: Ceiba
    faro: str
    faro_mesa: UUID
    otra_de_la_ceiba: str
    cerrada: str
    ana: str
    pase_de_antes: str

    @property
    def suya(self) -> str:
        return self.c.sesion_id(self.ana)

    async def pedir(
        self,
        metodo: str,
        ruta: str,
        cuerpo: Any = None,
        *,
        ve: list[str] | None = None,
        clave: str | None = None,
        token: str | None = None,
    ) -> Response:
        """`ve`: los valores de `X-Carta-Sesion`, uno por cabecera; `None`, sin ella."""
        cabeceras: list[tuple[str, str | bytes]] = list(con_token(token or self.ana).items())
        cabeceras += [(CABECERA, valor.encode("latin-1")) for valor in ve or []]
        if clave is not None:
            cabeceras.append(("Idempotency-Key", clave))
        return await self.c.cliente.request(metodo, f"{P}{ruta}", json=cuerpo, headers=cabeceras)

    async def foto(self) -> Any:
        """Cada fila de las dos mesas con la transacción que la escribió, y las claves guardadas."""
        return await foto_de_las_mesas(self.c.sesion, self.c.mesa_id, self.faro_mesa)

    def que_no_son(self) -> dict[str, list[str]]:
        """Todo lo que no es «la sesión del pase», dicho una vez."""
        return {
            "de otro restaurante": [self.faro],
            "de otra mesa del mismo": [self.otra_de_la_ceiba],
            "cerrada": [self.cerrada],
            "inventada": [str(uuid4())],
            "sin forma": ["no-es-una-sesion"],
            "vacía": [""],
            "larguísima": ["a" * 4000],
            "con acentos": ["sesión"],
            "la suya en mayúsculas": [self.suya.upper()],
            "repetida, la suya dos veces": [self.suya, self.suya],
            "la suya y otra": [self.suya, self.faro],
            "en una sola cabecera": [f"{self.suya}, {self.suya}"],
        }


@pytest.fixture
async def dos(
    ceiba: Ceiba, fabrica_restaurante: Fabrica, fabrica_mesa: Fabrica, sesion: AsyncSession
) -> DosMesas:
    cliente = ceiba.cliente
    faro: Restaurante = await fabrica_restaurante(nombre="El Faro")
    tres: Mesa = await fabrica_mesa(faro, numero=3)
    ocho: Mesa = await fabrica_mesa(ceiba.restaurante, numero=8)
    nueve: Mesa = await fabrica_mesa(ceiba.restaurante, numero=9)
    siete = await sesion.get(Mesa, ceiba.mesa_id)
    assert siete is not None
    # Beto, en la 7, para que con Ana sean dos: sin él, su «Confirmar» mandaría la ronda.
    await ceiba.comensal()
    _, en_la_tres = await entrar(cliente, tres.codigo_publico)
    _, en_la_ocho = await entrar(cliente, ocho.codigo_publico)
    _, en_la_nueve = await entrar(cliente, nueve.codigo_publico)
    assert en_la_tres is not None and en_la_ocho is not None and en_la_nueve is not None
    # La cerró el personal: ya no está viva.
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": verificar_token_invitado(en_la_nueve).sesion_id},
    )
    await sesion.commit()
    # «Cambiarme a esta mesa», como lo hace la pantalla.
    llave = await llaves_de_prueba.token(sesion, siete)
    cambio = await cliente.post(
        f"{P}/sesion/entrar",
        json={"llave": llave, "cambiarme": True},
        headers=con_token(en_la_tres),
    )
    assert cambio.status_code == 200, cambio.text
    ana = _galleta(cambio)
    # El teléfono lee su mesa nueva: desde ahí el pase de la 3 ya no vale por el de la 7.
    leida = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    assert leida.status_code == 200, leida.text
    ana = _galleta(leida) or ana
    servicio_sesion.cache_estados.vaciar()
    return DosMesas(
        c=ceiba,
        faro=ceiba.sesion_id(en_la_tres),
        faro_mesa=tres.id,
        otra_de_la_ceiba=ceiba.sesion_id(en_la_ocho),
        cerrada=ceiba.sesion_id(en_la_nueve),
        ana=ana,
        pase_de_antes=en_la_tres,
    )


def _galleta(respuesta: Response) -> str:
    return valor_de(respuesta, "carta_invitado") or ""


# ---------------------------------------------------------------------------
# Cada escritura, lista para hacerse en la 7
# ---------------------------------------------------------------------------

Peticion = tuple[str, str, Any]
Preparar = Callable[[DosMesas], Awaitable[Peticion]]


async def _agregar(d: DosMesas) -> Peticion:
    return "POST", "/orden/items", {"platillo_id": str(d.c.platillo_id), "cantidad": 1}


async def _item(d: DosMesas) -> str:
    r = await agregar(d.c.cliente, d.ana, d.c.platillo_id)
    assert r.status_code == 201, r.text
    return str(r.json()["items"][0]["id"])


async def _cambiar(d: DosMesas) -> Peticion:
    return "PATCH", f"/orden/items/{await _item(d)}", {"cantidad": 3}


async def _quitar(d: DosMesas) -> Peticion:
    return "DELETE", f"/orden/items/{await _item(d)}", None


async def _confirmar(d: DosMesas) -> Peticion:
    await _item(d)
    return "POST", "/orden/confirmar", None


async def _no_voy(d: DosMesas) -> Peticion:
    return "POST", "/orden/no-voy-a-pedir", None


async def _deshacer(d: DosMesas) -> Peticion:
    await _item(d)
    r = await confirmar(d.c.cliente, d.ana)
    assert r.json()["estado"] == "confirmada", r.text
    return "POST", "/orden/deshacer", None


async def _llamar(d: DosMesas) -> Peticion:
    return "POST", "/llamar-mesero", None


async def _cerrar(d: DosMesas) -> Peticion:
    return "POST", "/cuenta/cerrar", {"propina_centavos": 500}


async def _con_la_cuenta_cerrada(d: DosMesas) -> None:
    r = await d.pedir("POST", "/cuenta/cerrar", {"propina_centavos": 500})
    assert r.status_code == 200, r.text


async def _propina(d: DosMesas) -> Peticion:
    await _con_la_cuenta_cerrada(d)
    return "PUT", "/cuenta/propina", {"propina_centavos": 900}


async def _ya_pague(d: DosMesas) -> Peticion:
    await _con_la_cuenta_cerrada(d)
    return "POST", "/cuenta/ya-pague", None


async def _tomar(d: DosMesas) -> Peticion:
    """Carla pidió, se fue y su cuenta quedó en la 7."""
    carla = await d.c.comensal()
    await agregar(d.c.cliente, carla, d.c.platillo_id)
    await confirmar(d.c.cliente, carla)
    r = await d.c.en_mesa("mandar-ronda", carla)
    assert r.status_code == 200, r.text
    r = await d.c.en_miembro("flotante", carla)
    assert r.status_code == 200, r.text
    servicio_sesion.cache_estados.vaciar()
    mesa = await d.c.cliente.get(f"{P}/sesion", headers=con_token(d.ana))
    (quedo,) = mesa.json()["cuentas_en_la_mesa"]
    cuerpo = {"total_visto_centavos": quedo["total_centavos"]}
    return "POST", f"/miembros/{quedo['miembro_id']}/tomar-cuenta", cuerpo


async def _alias(d: DosMesas) -> Peticion:
    return "PATCH", "/miembro", {"alias": "Anita"}


async def _no_lo_conozco(d: DosMesas) -> Peticion:
    despues = await d.c.comensal()
    return "POST", f"/miembros/{d.c.miembro(despues)}/no-lo-conozco", None


async def _agregar_a_alguien(d: DosMesas) -> Peticion:
    return "POST", "/mesa/agregar", None


async def _salir(d: DosMesas) -> Peticion:
    return "POST", "/mesa/salir", None


# (método, ruta) → cómo dejarla lista para que en la 7 salga bien. Lista cerrada.
COMPARAN: dict[tuple[str, str], Preparar] = {
    ("POST", "/orden/items"): _agregar,
    ("PATCH", "/orden/items/{item_id}"): _cambiar,
    ("DELETE", "/orden/items/{item_id}"): _quitar,
    ("POST", "/orden/confirmar"): _confirmar,
    ("POST", "/orden/no-voy-a-pedir"): _no_voy,
    ("POST", "/orden/deshacer"): _deshacer,
    ("POST", "/llamar-mesero"): _llamar,
    ("POST", "/cuenta/cerrar"): _cerrar,
    ("PUT", "/cuenta/propina"): _propina,
    ("POST", "/cuenta/ya-pague"): _ya_pague,
    ("POST", "/miembros/{miembro_id}/tomar-cuenta"): _tomar,
    ("PATCH", "/miembro"): _alias,
    ("POST", "/miembros/{miembro_id}/no-lo-conozco"): _no_lo_conozco,
    ("POST", "/mesa/agregar"): _agregar_a_alguien,
    ("POST", "/mesa/salir"): _salir,
}
# Escriben (o van por `POST`) y no contestan 409, cada una con su motivo.
NO_COMPARAN: dict[tuple[str, str], str] = {
    ("POST", "/mesa/ver"): "lee una mesa por el código de su QR; no escribe nada",
    # `test_cambio_de_mesa.py`: con `cambiarme` y otra mesa a la vista, 409 `YA_EN_OTRA_MESA`.
    ("POST", "/sesion/entrar"): "compara sólo al dejar una mesa, y dice en cuál está de verdad",
    ("POST", "/eventos"): "descarta el lote con su 202: la analítica nunca se ve en la app",
}
CASOS = pytest.mark.parametrize("clave", list(COMPARAN), ids=[f"{m} {r}" for m, r in COMPARAN])


def _escrituras() -> dict[tuple[str, str], bool]:
    """(método, ruta bajo `/p`) → ¿pasa por la comparación? De las rutas de la aplicación."""

    def llamadas(dependant: Any) -> Iterator[Any]:
        for d in dependant.dependencies:
            yield d.call
            yield from llamadas(d)

    return {
        (metodo, ruta.removeprefix(P)): invitado_de_la_mesa in list(llamadas(api.dependant))
        for ruta, api, _ in rutas_api()
        if ruta.startswith(f"{P}/")
        for metodo in api.methods - {"GET", "HEAD", "OPTIONS"}
    }


@pytest.mark.ac("AC-34.7")
def test_toda_escritura_del_comensal_esta_clasificada() -> None:
    vistas = _escrituras()
    assert set(vistas) == set(COMPARAN) | set(NO_COMPARAN), (
        "escritura de /p sin clasificar (¿dice qué mesa se ve?) o que ya no existe"
    )
    assert not set(COMPARAN) & set(NO_COMPARAN)
    for clave, compara in vistas.items():
        assert compara is (clave in COMPARAN), clave


@pytest.mark.ac("AC-34.7")
def test_el_409_esta_en_el_contrato_y_la_cabecera_no() -> None:
    """Con la cabecera en el contrato, `schemathesis` la inventaría y todo saldría 409 antes de llegar
    a la lógica, con la pasada en verde."""
    documento = app.openapi()
    for metodo, ruta in COMPARAN:
        operacion = documento["paths"][f"{P}{ruta}"][metodo.lower()]
        assert "409" in operacion["responses"], (metodo, ruta)
    assert "409" not in documento["paths"][f"{P}/eventos"]["post"]["responses"]
    assert CABECERA.lower() not in str(documento).lower()


# ---------------------------------------------------------------------------
# AC-34.7 · no se hace, y no dice de quién es la sesión
# ---------------------------------------------------------------------------


def _igual(respuesta: Response) -> tuple[int, bytes, list[tuple[str, str]]]:
    """La respuesta entera, byte por byte, sin el `request_id` que cambia en cada una."""
    rid = respuesta.headers["x-request-id"]
    cuerpo = respuesta.content.replace(rid.encode(), b"<rid>")
    assert cuerpo != respuesta.content
    cabeceras = [(k, v) for k, v in respuesta.headers.multi_items() if k != "x-request-id"]
    return respuesta.status_code, cuerpo, cabeceras


@contextmanager
def _sentencias(conexion: AsyncConnection) -> Iterator[list[str]]:
    vistas: list[str] = []

    def _anotar(conn: Any, cursor: Any, statement: str, *resto: Any) -> None:
        vistas.append(statement)

    event.listen(conexion.sync_connection, "before_cursor_execute", _anotar)
    try:
        yield vistas
    finally:
        event.remove(conexion.sync_connection, "before_cursor_execute", _anotar)


@pytest.mark.ac("AC-34.7")
@CASOS
async def test_con_otra_mesa_a_la_vista_no_se_hace_y_no_dice_por_que(
    dos: DosMesas,
    conexion_pruebas: AsyncConnection,
    caplog: pytest.LogCaptureFixture,
    clave: tuple[str, str],
) -> None:
    metodo, ruta, cuerpo = await COMPARAN[clave](dos)
    antes = await dos.foto()
    respuestas = {}
    with caplog.at_level(logging.DEBUG), _sentencias(conexion_pruebas) as sentencias:
        for caso, ve in dos.que_no_son().items():
            respuestas[caso] = _igual(await dos.pedir(metodo, ruta, cuerpo, ve=ve))
    assert sentencias == [], "miró la base: el tiempo diría si existe"
    assert await dos.foto() == antes

    primera = respuestas["inventada"]
    for caso, respuesta in respuestas.items():
        assert respuesta == primera, caso
    estado, contenido, cabeceras = primera
    assert estado == 409
    assert contenido.startswith(b'{"error":{"codigo":"SESION_NO_VIGENTE",')
    assert b'"detalles":{}' in contenido
    nombres = {nombre for nombre, _ in cabeceras}
    assert not nombres & {"set-cookie", "retry-after", "idempotent-replay"}
    # Lo que trajo la cabecera no llega al registro.
    registrado = "\n".join(str(vars(r)) for r in caplog.records)
    for ve in dos.que_no_son().values():
        for valor in ve:
            if valor and valor != dos.suya:
                assert valor not in registrado


@pytest.mark.ac("AC-34.7")
@CASOS
@pytest.mark.parametrize("como", ["sin la cabecera", "con la suya"])
async def test_sin_la_cabecera_o_con_la_suya_se_hace_como_siempre(
    dos: DosMesas, clave: tuple[str, str], como: str
) -> None:
    """El control: la acción estaba lista para hacerse, y la app de antes sigue igual."""
    metodo, ruta, cuerpo = await COMPARAN[clave](dos)
    antes = await dos.foto()
    respuesta = await dos.pedir(
        metodo, ruta, cuerpo, ve=None if como == "sin la cabecera" else [dos.suya]
    )
    assert respuesta.is_success, respuesta.text
    assert await dos.foto() != antes


# ---------------------------------------------------------------------------
# AC-34.7 · la repetición de algo que se tocó en la mesa de antes
# ---------------------------------------------------------------------------

CON_CLAVE = [
    ("POST", "/orden/items"),
    ("POST", "/orden/confirmar"),
    ("POST", "/orden/no-voy-a-pedir"),
    ("POST", "/llamar-mesero"),
]


@pytest.mark.ac("AC-34.7")
@pytest.mark.parametrize("clave", CON_CLAVE, ids=[r for _, r in CON_CLAVE])
async def test_la_clave_no_contesta_por_la_mesa_de_ahora(
    dos: DosMesas, clave: tuple[str, str]
) -> None:
    """La `Idempotency-Key` se busca después: con otra mesa a la vista no sale la respuesta guardada."""
    metodo, ruta, cuerpo = await COMPARAN[clave](dos)
    hecha = await dos.pedir(metodo, ruta, cuerpo, ve=[dos.suya], clave=CLAVE)
    assert hecha.is_success, hecha.text
    # El control: la clave sí está guardada.
    repetida = await dos.pedir(metodo, ruta, cuerpo, ve=[dos.suya], clave=CLAVE)
    assert repetida.headers["idempotent-replay"] == "true"

    antes = await dos.foto()
    de_antes = await dos.pedir(metodo, ruta, cuerpo, ve=[dos.faro], clave=CLAVE)
    assert (de_antes.status_code, de_antes.json()["error"]["codigo"]) == (409, "SESION_NO_VIGENTE")
    assert "idempotent-replay" not in de_antes.headers
    assert _igual(de_antes) == _igual(await dos.pedir(metodo, ruta, cuerpo, ve=[dos.faro]))
    assert await dos.foto() == antes


@pytest.mark.ac("AC-34.7")
async def test_agregar_sin_respuesta_en_la_de_antes_no_se_agrega_en_la_de_ahora(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: Ceiba,
    fabrica_mesa: Fabrica,
) -> None:
    """Ana tocó «Agregar» en la 8, la respuesta se perdió y se cambió a la 7: la pestaña repite."""
    ocho = await fabrica_mesa(ceiba.restaurante, numero=8)
    siete = await sesion.get(Mesa, ceiba.mesa_id)
    assert siete is not None
    _, en_la_ocho = await entrar(cliente, ocho.codigo_publico)
    assert en_la_ocho is not None
    vista = {CABECERA: ceiba.sesion_id(en_la_ocho), "Idempotency-Key": CLAVE}
    cuerpo = {"platillo_id": str(ceiba.platillo_id), "cantidad": 1}
    primera = await cliente.post(
        f"{P}/orden/items", json=cuerpo, headers={**con_token(en_la_ocho), **vista}
    )
    assert primera.status_code == 201, primera.text
    llave = await llaves_de_prueba.token(sesion, siete)
    cambio = await cliente.post(
        f"{P}/sesion/entrar",
        json={"llave": llave, "cambiarme": True},
        headers=con_token(en_la_ocho),
    )
    ana = _galleta(cambio)
    repetida = await cliente.post(
        f"{P}/orden/items", json=cuerpo, headers={**con_token(ana), **vista}
    )
    assert (repetida.status_code, repetida.json()["error"]["codigo"]) == (409, "SESION_NO_VIGENTE")
    assert await ceiba.items_de(ana) == []


# ---------------------------------------------------------------------------
# Lo que ya decidía la ruta va antes, y el pase no se renueva
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.7")
async def test_lo_que_va_antes_sigue_yendo_antes(dos: DosMesas) -> None:
    """Sin pase no hay con qué comparar (401), y una petición de otro sitio no llega (403)."""
    cliente = dos.c.cliente
    sin_pase = await cliente.post(f"{P}/orden/confirmar", headers={CABECERA: dos.faro})
    assert (sin_pase.status_code, sin_pase.json()["error"]["codigo"]) == (401, "SIN_CREDENCIAL")
    de_fuera = await cliente.post(
        f"{P}/orden/confirmar",
        headers={**con_token(dos.ana), CABECERA: dos.faro, "Sec-Fetch-Site": "cross-site"},
    )
    assert de_fuera.json()["error"]["codigo"] == "ORIGEN_NO_PERMITIDO"


@pytest.mark.ac("AC-34.7")
async def test_el_rechazo_no_renueva_el_pase_y_cuenta_en_su_limite(dos: DosMesas) -> None:
    invitado = verificar_token_invitado(dos.ana)
    viejo = emitir_token_invitado(invitado, ahora=datetime.now(UTC) - timedelta(hours=1))
    hecha = await dos.pedir("PATCH", "/miembro", {"alias": "Anita"}, ve=[dos.suya], token=viejo)
    assert _galleta(hecha), "el control: con la suya, usar el pase lo renueva"
    rechazada = await dos.pedir("PATCH", "/miembro", {"alias": "Ana"}, ve=[dos.faro], token=viejo)
    assert rechazada.status_code == 409
    assert "set-cookie" not in rechazada.headers
    # El límite general sigue contando: insistir no es gratis.
    limites.vaciar()
    codigos = [
        (await dos.pedir("POST", "/orden/confirmar", ve=[dos.faro])).status_code
        for _ in range(limites.LIMITE_POR_TOKEN + 1)
    ]
    assert codigos[-1] == 429
    assert set(codigos[:-1]) == {409}


@pytest.mark.ac("AC-34.7")
async def test_un_id_o_un_cuerpo_sin_forma_tampoco_lo_distingue(dos: DosMesas) -> None:
    """Con otra mesa a la vista sale el mismo 409, y no un 422 que diría que la comparación pasó."""
    bien = _igual(await dos.pedir("POST", "/orden/confirmar", ve=[dos.faro]))
    for metodo, ruta, cuerpo in (
        ("DELETE", "/orden/items/no-es-un-uuid", None),
        ("POST", "/orden/items", {"platillo_id": "x", "cantidad": 0}),
        ("PUT", "/cuenta/propina", {}),
        ("POST", "/miembros/no-es-un-uuid/tomar-cuenta", {}),
    ):
        assert _igual(await dos.pedir(metodo, ruta, cuerpo, ve=[dos.faro])) == bien, ruta


# ---------------------------------------------------------------------------
# POST /p/eventos · el lote de otra carta se descarta con su 202
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.7")
async def test_lo_que_se_vio_en_otra_carta_no_se_cuenta_en_esta(
    dos: DosMesas, conexion_pruebas: AsyncConnection
) -> None:
    async def guardado() -> tuple[int, int]:
        visitas = await dos.c.sesion.scalar(select(func.count()).select_from(VisitaAnalitica))
        lotes = await dos.c.sesion.scalar(select(func.count()).select_from(LoteAnalitica))
        return int(visitas or 0), int(lotes or 0)

    def lote() -> dict[str, Any]:
        ahora = datetime.now(UTC).isoformat()
        return {"lote_id": str(uuid4()), "eventos": [{"tipo": "menu_view", "ocurrido_en": ahora}]}

    respuestas = []
    with _sentencias(conexion_pruebas) as sentencias:
        for ve in dos.que_no_son().values():
            r = await dos.pedir("POST", "/eventos", lote(), ve=ve)
            respuestas.append((r.status_code, r.content, r.headers.get("cache-control")))
    assert set(respuestas) == {(202, b"", "no-store")}
    assert sentencias == []
    assert await guardado() == (0, 0)

    # El control: sin la cabecera, o con la suya, cuenta. Y contesta lo mismo que el descartado.
    for veces, ve_bien in enumerate((None, [dos.suya]), start=1):
        r = await dos.pedir("POST", "/eventos", lote(), ve=ve_bien)
        assert (r.status_code, r.content, r.headers.get("cache-control")) == respuestas[0]
        assert await guardado() == (1, veces)


# ---------------------------------------------------------------------------
# La cookie que regresa (T-4.157): el pase vuelve al de la mesa de antes
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.7")
async def test_si_el_pase_es_el_de_la_otra_mesa_tampoco_se_hace_alla(dos: DosMesas) -> None:
    """La pantalla de la 7 con la cookie de la 3: el 409, y nada cambia en la 3."""
    antes = await dos.foto()
    r = await dos.pedir("POST", "/llamar-mesero", ve=[dos.suya], token=dos.pase_de_antes)
    assert (r.status_code, r.json()["error"]["codigo"]) == (409, "SESION_NO_VIGENTE")
    assert await dos.foto() == antes


@pytest.mark.ac("AC-34.7")
async def test_salir_y_volver_a_la_misma_mesa_no_es_otra(dos: DosMesas) -> None:
    """Otro lugar en la misma sesión: la mesa que se ve sigue siendo la suya."""
    salio = await dos.pedir("POST", "/mesa/salir", ve=[dos.suya])
    assert salio.status_code == 204, salio.text
    otra_vez = await dos.c.comensal()
    assert dos.c.miembro(otra_vez) != dos.c.miembro(dos.ana)
    assert dos.c.sesion_id(otra_vez) == dos.suya
    r = await dos.pedir("PATCH", "/miembro", {"alias": "Anita"}, ve=[dos.suya], token=otra_vez)
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------------------
# GET /p/sesion · el «ya no estás» dice de qué mesa habla
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.7")
@pytest.mark.parametrize("memoria", ["recién leída", "guardada"])
@pytest.mark.parametrize("como", ["la quitaron", "se cerró"])
async def test_el_ya_no_estas_dice_de_que_mesa(dos: DosMesas, como: str, memoria: str) -> None:
    """El teléfono preguntó con la cookie que tuviera puesta: lo guardado de otra mesa no se borra por
    esto. Es la del propio pase, que él ya conoce."""
    if como == "la quitaron":
        r = await dos.pedir("POST", "/mesa/salir", ve=[dos.suya])
        assert r.status_code == 204, r.text
        esperado = (403, "FUERA_DE_LA_MESA")
    else:
        await dos.c.sesion.execute(
            text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
            {"s": UUID(dos.suya)},
        )
        await dos.c.sesion.commit()
        esperado = (410, "SESION_CERRADA")
    servicio_sesion.cache_estados.vaciar()
    for _ in range(2 if memoria == "guardada" else 1):
        r = await dos.c.cliente.get(f"{P}/sesion", headers=con_token(dos.ana))
    assert (r.status_code, r.json()["error"]["codigo"]) == esperado
    assert r.json()["error"]["detalles"] == {"sesion_id": dos.suya}


@pytest.mark.ac("AC-34.7")
async def test_sin_pase_que_valga_no_se_dice_ninguna_mesa(dos: DosMesas) -> None:
    r = await dos.c.cliente.get(f"{P}/sesion")
    assert (r.status_code, r.json()["error"]["detalles"]) == (401, {})
