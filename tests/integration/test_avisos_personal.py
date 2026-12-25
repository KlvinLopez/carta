"""T-4.70 · los avisos al personal en turno: activar un aparato, a quién le suena y quién deja de recibir
(US-45, ADR-025 §10). Se entra con el PIN de verdad: la sesión abierta la escribe `POST /op/entrar`.

AC-45.30, .31, .33 y .34 no se marcan aquí: los minutos, las 6 horas, el aviso al dueño y la pantalla son de T-4.61
y T-4.71."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import jwt
import pytest
from httpx import AsyncClient, Response
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.seguridad import (
    COOKIE_APARATO,
    COOKIE_CODIGO_APARATO,
    COOKIE_PERSONAL,
    VIGENCIA_PERSONAL,
)
from app.core.webpush import Mensajero
from app.db import get_db_session
from app.db.models import (
    AparatoPersonal,
    PersonalRestaurante,
    Restaurante,
    RolPersonal,
    SuscripcionAviso,
    SuscripcionPersonal,
)
from app.main import app
from app.services import (
    analitica,
    aparatos,
    bajas,
    telefonos_comun,
    telefonos_dueno,
    telefonos_personal,
)
from app.services.sesion import TrabajoPeriodico
from app.services.telefonos_dueno import obtener_mensajero
from app.services.telefonos_personal import Avisados, SinAtender
from tests import fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, galleta
from tests.auth_pruebas import cabecera_de
from tests.push_pruebas import (
    Navegador,
    ServicioFalso,
    con_estado,
    conectado,
    llave_nueva,
    sin_respuesta,
)

OP = "/api/v1/op"
AVISOS = f"{OP}/avisos"
MESA_7 = UUID("00000000-0000-4000-8000-000000000007")


@dataclass
class Aparato:
    """Un teléfono o tablet del personal: sus cookies y su navegador."""

    e: Escena
    id: UUID
    rid: UUID
    slug: str
    valor: str = field(repr=False)
    navegador: Navegador = field(repr=False)
    token: str | None = field(default=None, repr=False)

    def con_la_cookie(self, r: Response, de: Restaurante) -> Aparato:
        """El mismo navegador, con la autorización que acaba de recibir para `de`."""
        assert r.status_code == 200, r.text
        valor = r.cookies[COOKIE_APARATO]
        self.e.cliente.cookies.clear()
        return Aparato(self.e, UUID(valor.partition(".")[0]), de.id, de.slug, valor, self.navegador)

    async def pide(self, ruta: str, **cuerpo: Any) -> Response:
        cookies = galleta(self.valor)
        if self.token is not None:
            cookies += f"; {COOKIE_PERSONAL}={self.token}"
        return await self.e.cliente.post(f"{OP}{ruta}", json=cuerpo, headers={"Cookie": cookies})

    async def entra(self, persona: PersonalRestaurante) -> None:
        self.token = None
        r = await self.pide("/entrar", slug=self.slug, personal_id=str(persona.id), pin="1234")
        assert r.status_code == 200, r.text
        self.token = r.cookies[COOKIE_PERSONAL]
        self.e.cliente.cookies.clear()

    async def sale(self) -> None:
        assert (await self.pide("/salir")).status_code == 204

    async def activa(self, n: Navegador | None = None) -> Response:
        return await self.pide("/avisos/activar", **(n or self.navegador).datos)

    async def recibe(self) -> bool:
        r = await self.pide("/avisos/este", destino=self.navegador.destino)
        assert r.status_code == 200, r.text
        return bool(r.json()["recibe"])


@dataclass
class Escena:
    cliente: AsyncClient
    s: AsyncSession
    push: ServicioFalso
    mensajero: Mensajero
    restaurante: Restaurante
    marisol: PersonalRestaurante
    beto: PersonalRestaurante

    @property
    def rid(self) -> UUID:
        return self.restaurante.id

    async def dueno(self, de: Restaurante) -> UUID:
        return (await fabricas.crear_operador(self.s, de)).usuario_id

    async def canjea(self, de: Restaurante, dueno: UUID, *cookies: str) -> Response:
        """«Usar este teléfono», desde el navegador que trae esas cookies."""
        pase = await aparatos.pedir_pase(self.s, de.id, dueno)
        return await self.cliente.post(
            f"{OP}/aparatos/pase/canjear",
            json={"pase": pase.secreto, "slug": de.slug},
            headers={"Cookie": "; ".join(cookies)},
        )

    async def pide_codigo(self, de: Restaurante, dueno: UUID, *cookies: str) -> str:
        """Pide el código, el dueño lo aprueba, y queda sin recoger. La cookie con la que espera."""
        r = await self.cliente.post(
            f"{OP}/aparatos/codigo", json={"slug": de.slug}, headers={"Cookie": "; ".join(cookies)}
        )
        assert r.status_code == 201, r.text
        espera = f"{COOKIE_CODIGO_APARATO}={r.cookies[COOKIE_CODIGO_APARATO]}"
        self.cliente.cookies.clear()
        await aparatos.aprobar(self.s, de.id, dueno, r.json()["codigo"], "Tablet")
        return espera

    async def recoge(self, *cookies: str) -> Response:
        return await self.cliente.get(
            f"{OP}/aparatos/codigo", headers={"Cookie": "; ".join(cookies)}
        )

    async def aparato(self, de: Restaurante | None = None, clase: str = "android") -> Aparato:
        de = de or self.restaurante
        fila, valor = await autorizar(self.s, de.id)
        return Aparato(self, fila.id, de.id, de.slug, valor, Navegador.nuevo(clase))

    async def con_avisos(self, persona: PersonalRestaurante) -> Aparato:
        de = await self.s.get(Restaurante, persona.restaurante_id)
        a = await self.aparato(de)
        await a.entra(persona)
        r = await a.activa()
        assert r.status_code == 200 and r.json()["recibe"] is True, r.text
        return a

    async def comandas(self, rid: UUID | None = None, **k: Any) -> Avisados:
        """El aviso que T-4.61 va a mandar."""
        ahora = datetime.now(UTC)
        base: dict[str, Any] = {
            "cuantas": 3,
            "mesa": "7",
            "mesa_id": MESA_7,
            "desde": datetime(2026, 12, 25, 3, 4, tzinfo=UTC),
            "olvidada_la_ultima_en": ahora - timedelta(minutes=2),
            "revisada_en": ahora,
        }
        return await telefonos_personal.avisar_comandas(
            self.s, self.mensajero, SinAtender(rid or self.rid, **(base | k))
        )

    async def le_suena(self, *a: Aparato, rid: UUID | None = None, **k: Any) -> list[bool]:
        """A cuáles les llega ahora una comanda sin atender de ese restaurante."""
        antes = len(self.push.llegaron)
        await self.comandas(rid, **k)
        destinos = [r.destino for r in self.push.llegaron[antes:]]
        assert len(destinos) == len(set(destinos))
        assert set(destinos) <= {uno.navegador.destino for uno in a}, "le sonó a alguien más"
        return [uno.navegador.destino in destinos for uno in a]

    async def acusa(self, a: Aparato) -> Response:
        """Lo que hace el worker al enseñar el último que le llegó: sin ninguna cookie."""
        acuse = self.push.a(a.navegador)[-1]["data"]["acuse"]
        return await self.cliente.post(
            f"{AVISOS}/acuse", json={"acuse": acuse}, headers={SIN_APARATO: "1"}
        )

    async def cambia(self, tabla: Any, *donde: Any, **valores: Any) -> None:
        await self.s.execute(
            update(tabla)
            .where(*donde)
            .values(**valores)
            .execution_options(synchronize_session=False)
        )
        await self.s.commit()

    async def da_de_baja(self, a: Aparato) -> None:
        hoy = func.clock_timestamp()
        await self.cambia(
            AparatoPersonal,
            AparatoPersonal.id == a.id,
            activo=False,
            baja_en=hoy,
            motivo_baja="dueno",
        )

    async def filas(self) -> list[SuscripcionPersonal]:
        return list(
            await self.s.scalars(
                select(SuscripcionPersonal)
                .order_by(SuscripcionPersonal.creada_en)
                .execution_options(populate_existing=True)
            )
        )

    async def abierta(self, a: Aparato) -> tuple[UUID | None, datetime | None]:
        fila = await self.s.execute(
            select(AparatoPersonal.ultima_persona_id, AparatoPersonal.sesion_emitida_en).where(
                AparatoPersonal.id == a.id
            )
        )
        persona, emitida = fila.one()
        return persona, emitida

    def usar(self, mensajero: Mensajero | None) -> None:
        app.dependency_overrides[obtener_mensajero] = lambda: mensajero
        if mensajero is not None:
            self.mensajero = mensajero


@pytest.fixture
async def escena(cliente: AsyncClient, sesion: AsyncSession) -> AsyncIterator[Escena]:
    restaurante = await fabricas.crear_restaurante(sesion, nombre="La Ceiba")
    push = ServicioFalso()
    e = Escena(
        cliente,
        sesion,
        push,
        push.mensajero(),
        restaurante,
        await fabricas.crear_personal(sesion, restaurante, nombre="Marisol"),
        await fabricas.crear_personal(sesion, restaurante, nombre="Beto"),
    )
    e.usar(e.mensajero)
    try:
        yield e
    finally:
        app.dependency_overrides.pop(obtener_mensajero, None)


def _codigo(r: Response) -> tuple[int, str]:
    return r.status_code, r.json()["error"]["codigo"]


@contextmanager
def sentencias(sesion: AsyncSession) -> Iterator[list[str]]:
    """Lo que se le manda a la base, sin los puntos de guardado de la prueba."""
    vistas: list[str] = []
    conexion = sesion.get_bind()

    def anota(_c: Any, _cur: Any, sql: str, *_: Any) -> None:
        if "SAVEPOINT" not in sql:
            vistas.append(sql)

    event.listen(conexion, "before_cursor_execute", anota)
    try:
        yield vistas
    finally:
        event.remove(conexion, "before_cursor_execute", anota)


# ---------------------------------------------------------------------------------------------
# Activar, preguntar, probar y quitar
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.35")
async def test_un_aparato_recibe_solo_despues_de_activarlo(escena: Escena) -> None:
    a = await escena.aparato()
    await a.entra(escena.marisol)
    r = await a.pide("/avisos/este")
    assert r.status_code == 200
    assert r.json() == {"recibe": False, "llave_publica": escena.mensajero.llave.publica}
    assert await a.recibe() is False and await escena.le_suena(a) == [False]

    r = await a.activa()
    assert r.status_code == 200
    assert r.json() == {"recibe": True, "llave_publica": escena.mensajero.llave.publica}
    assert await a.recibe() is True and await escena.le_suena(a) == [True]
    # Sin decir por qué dirección no se afirma nada, y por otra tampoco.
    assert (await a.pide("/avisos/este")).json()["recibe"] is False
    otra = Navegador.nuevo().destino
    assert (await a.pide("/avisos/este", destino=otra)).json()["recibe"] is False

    r = await a.pide("/avisos/quitar")
    assert r.status_code == 200 and r.json()["recibe"] is False
    assert await a.recibe() is False and await escena.le_suena(a) == [False]
    assert (await a.pide("/avisos/quitar")).status_code == 200


@pytest.mark.ac("AC-45.35")
async def test_activar_otra_vez_sustituye_la_del_aparato(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    await escena.le_suena(a)
    assert (await escena.acusa(a)).status_code == 204
    [antes] = await escena.filas()
    antes_id = antes.id
    assert antes.confirmada_hasta is not None
    vieja, a.navegador = a.navegador, Navegador.nuevo("iphone")
    assert (await a.activa()).status_code == 200
    [fila] = await escena.filas()
    assert fila.id != antes_id and fila.aparato_id == a.id and fila.confirmada_hasta is None
    antes_n = len(escena.push.llegaron)
    await escena.comandas()
    assert [r.destino for r in escena.push.llegaron[antes_n:]] == [a.navegador.destino]
    assert vieja.destino != a.navegador.destino
    # La misma dirección otra vez también vale.
    assert (await a.activa()).json()["recibe"] is True and len(await escena.filas()) == 1


@pytest.mark.ac("AC-45.35")
async def test_la_direccion_de_otro_aparato_autorizado_no_se_quita_ni_se_comparte(
    escena: Escena,
) -> None:
    a, b = await escena.con_avisos(escena.marisol), await escena.aparato()
    await b.entra(escena.beto)
    r = await b.activa(a.navegador)
    assert _codigo(r) == (409, "SUSCRIPCION_NO_VALIDA")
    assert "aparato" not in r.text and await a.recibe() is True
    assert [f.aparato_id for f in await escena.filas()] == [a.id]
    # El mismo navegador que se autorizó otra vez, con su autorización de antes ya de baja.
    await escena.da_de_baja(a)
    b.navegador = a.navegador
    assert (await b.activa()).json()["recibe"] is True
    assert [f.aparato_id for f in await escena.filas()] == [b.id]


@pytest.mark.ac("AC-45.35")
@pytest.mark.parametrize(
    "malo",
    [
        {"destino": "https://otro.example/x"},
        {"destino": "http://fcm.googleapis.com/fcm/send/x"},
        {"p256dh": "AAAA"},
        {"auth": "AAAA"},
    ],
)
async def test_una_suscripcion_que_no_sirve_no_quita_la_que_habia(
    escena: Escena, malo: dict[str, str]
) -> None:
    a = await escena.con_avisos(escena.marisol)
    r = await a.pide("/avisos/activar", **(Navegador.nuevo().datos | malo))
    assert _codigo(r) == (409, "SUSCRIPCION_NO_VALIDA")
    assert "otro.example" not in r.text and await a.recibe() is True


@pytest.mark.ac("AC-45.35")
async def test_la_direccion_de_un_aparato_de_otro_restaurante_tampoco_se_quita(
    escena: Escena,
) -> None:
    otro = await fabricas.crear_restaurante(escena.s, nombre="El Mirador")
    ana = await fabricas.crear_personal(escena.s, otro, nombre="Ana")
    suyo, a = await escena.con_avisos(ana), await escena.aparato()
    await a.entra(escena.marisol)
    assert _codigo(await a.activa(suyo.navegador)) == (409, "SUSCRIPCION_NO_VALIDA")
    assert await suyo.recibe() is True
    assert [f.aparato_id for f in await escena.filas()] == [suyo.id]


@pytest.mark.ac("AC-45.35")
async def test_la_direccion_guardada_con_la_llave_anterior_se_sustituye(escena: Escena) -> None:
    """Ya no le suena a nadie: no puede impedir que ese navegador active los avisos con la llave de hoy."""
    a, b = await escena.con_avisos(escena.marisol), await escena.aparato()
    await b.entra(escena.beto)
    escena.usar(escena.push.mensajero(llave_nueva()))
    b.navegador = a.navegador
    r = await b.activa()
    assert r.status_code == 200 and r.json()["recibe"] is True, r.text
    assert [f.aparato_id for f in await escena.filas()] == [b.id]


async def test_los_telefonos_del_dueno_y_los_aparatos_del_personal_no_se_mezclan(
    escena: Escena,
) -> None:
    """La misma dirección en las dos tablas no puede salir de un navegador de verdad (cada dirección de Carta
    tiene la suya); si pasara, cada quien se queda con lo suyo."""
    dueno = await fabricas.crear_usuario(escena.s)
    await fabricas.crear_operador(escena.s, escena.restaurante, dueno)
    suyo, telefono = await conectado(escena.s, dueno.id, escena.mensajero.llave)
    a = await escena.aparato()
    a.navegador = suyo
    await a.entra(escena.marisol)
    assert (await a.activa()).json()["recibe"] is True
    assert await escena.le_suena(a) == [True]
    assert await escena.s.scalar(select(SuscripcionAviso.id)) == telefono
    # El acuse de uno no vale para el otro, aunque los firme la misma llave.
    aviso = escena.push.a(suyo)[-1]["data"]["acuse"]
    assert await telefonos_dueno.confirmar(escena.s, escena.mensajero.llave, aviso) is None
    del_dueno = telefonos_dueno.firmar_acuse(
        telefonos_dueno.Acuse(
            telefono, escena.rid, telefonos_dueno.Tipo.COMANDAS, datetime.now(UTC)
        )
    )
    assert await telefonos_personal.confirmar(escena.s, del_dueno) is None
    assert (await a.pide("/avisos/quitar")).status_code == 200
    assert await escena.filas() == []
    assert await escena.s.scalar(select(SuscripcionAviso.id)) == telefono


@pytest.mark.ac("AC-45.35")
@pytest.mark.parametrize(
    ("contesta", "salio", "recibe"),
    [
        (con_estado(201), "si", True),
        (con_estado(403), "no", True),
        (con_estado(429), "no", True),
        (con_estado(500), "quiza", True),
        (sin_respuesta, "quiza", True),
        (con_estado(410), "ya_no_existe", False),
        (con_estado(404), "ya_no_existe", False),
    ],
)
async def test_la_de_prueba_dice_como_salio(
    escena: Escena, contesta: Any, salio: str, recibe: bool
) -> None:
    a = await escena.con_avisos(escena.marisol)
    escena.push.contesta[a.navegador.destino] = contesta
    r = await a.pide("/avisos/prueba")
    assert r.status_code == 200 and r.json() == {"salio": salio}
    [aviso] = escena.push.a(a.navegador)
    assert aviso["title"] == "Este aparato te avisa"
    assert aviso["navigate"] == f"https://pruebas/staff/{escena.restaurante.slug}"
    assert aviso["data"] == {"tipo": "prueba", "acuse": None}
    assert await a.recibe() is recibe


@pytest.mark.ac("AC-45.35")
async def test_la_de_prueba_solo_sale_si_sonaria_una_de_verdad(escena: Escena) -> None:
    a = await escena.aparato()
    await a.entra(escena.marisol)
    assert _codigo(await a.pide("/avisos/prueba")) == (409, "AVISOS_SIN_ACTIVAR")
    await a.activa()
    escena.usar(escena.push.mensajero(llave_nueva()))  # Carta cambió de llave
    assert _codigo(await a.pide("/avisos/prueba")) == (409, "AVISOS_SIN_ACTIVAR")
    assert escena.push.llegaron == []


async def test_a_las_veinte_pruebas_en_una_hora_espera_solo_ese_aparato(escena: Escena) -> None:
    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    for _ in range(20):
        assert (await a.pide("/avisos/prueba")).status_code == 200
    r = await a.pide("/avisos/prueba")
    assert _codigo(r) == (429, "DEMASIADOS_INTENTOS")
    assert 3500 < int(r.headers["retry-after"]) <= 3600
    # Quitar los avisos y activarlos otra vez no lo vacía, y una comanda de verdad sale igual.
    await a.pide("/avisos/quitar")
    await a.activa()
    assert (await a.pide("/avisos/prueba")).status_code == 429
    assert (await b.pide("/avisos/prueba")).status_code == 200
    assert await escena.le_suena(a, b) == [True, True]


async def test_sin_la_llave_de_avisos_no_se_activa_ni_se_manda_nada(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    escena.usar(None)
    for ruta, cuerpo in (
        ("este", {}),
        ("activar", a.navegador.datos),
        ("prueba", {}),
        ("acuse", {"acuse": "x"}),
    ):
        r = await a.pide(f"/avisos/{ruta}", **cuerpo)
        assert _codigo(r) == (503, "AVISOS_NO_DISPONIBLES"), ruta
    # Entrar y salir no se enteran.
    await a.sale()
    await a.entra(escena.beto)


@pytest.mark.ac("AC-45.35")
async def test_sin_la_llave_de_avisos_se_puede_quitar_y_al_volver_no_suena(escena: Escena) -> None:
    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    de_siempre = escena.mensajero
    escena.usar(None)
    for _ in range(2):
        r = await a.pide("/avisos/quitar")
        assert (r.status_code, r.json()) == (200, {"recibe": False, "llave_publica": None})
    escena.usar(de_siempre)
    assert await escena.le_suena(a, b) == [False, True]


@pytest.mark.ac("AC-45.32")
@pytest.mark.parametrize("ruta", ["este", "activar", "prueba", "quitar"])
async def test_el_aparato_solo_no_basta_ni_la_persona_sola(escena: Escena, ruta: str) -> None:
    a = await escena.con_avisos(escena.marisol)
    cuerpo = Navegador.nuevo().datos if ruta == "activar" else {}
    token, a.token = a.token, None
    assert (await a.pide(f"/avisos/{ruta}", **cuerpo)).status_code == 401
    r = await escena.cliente.post(
        f"{AVISOS}/{ruta}",
        json=cuerpo,
        headers={"Cookie": f"{COOKIE_PERSONAL}={token}", SIN_APARATO: "1"},
    )
    assert _codigo(r) == (403, "APARATO_NO_AUTORIZADO")
    a.token = token
    assert await a.recibe() is True and escena.push.llegaron == []


# ---------------------------------------------------------------------------------------------
# A quién le suena
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.32")
async def test_le_suena_a_quien_tiene_su_sesion_abierta_y_a_nadie_mas(escena: Escena) -> None:
    marisol, beto = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    assert await escena.le_suena(marisol, beto) == [True, True]
    await beto.sale()
    assert await escena.le_suena(marisol, beto) == [True, False]
    assert await escena.abierta(beto) == (escena.beto.id, None)
    # Su cookie, si otra pestaña la conserva, vale hasta 12 h: la pantalla no puede decir que le va a sonar.
    assert await beto.recibe() is False
    assert _codigo(await beto.pide("/avisos/prueba")) == (409, "AVISOS_SIN_ACTIVAR")
    # Vuelve a entrar: suena otra vez, sin activar nada.
    await beto.entra(escena.beto)
    assert await beto.recibe() is True
    assert await escena.le_suena(marisol, beto) == [True, True]


@pytest.mark.ac("AC-45.32")
async def test_a_un_capitan_tambien_le_suena(escena: Escena) -> None:
    capitan = await fabricas.crear_personal(
        escena.s, escena.restaurante, nombre="Rosa", rol=RolPersonal.capitan
    )
    a = await escena.con_avisos(capitan)
    assert await escena.le_suena(a) == [True]


@pytest.mark.ac("AC-41.12")
@pytest.mark.parametrize("como", ["con el enlace", "con un código"])
async def test_la_tablet_que_paso_a_otro_restaurante_no_recibe_del_que_vuelve_a_abrir(
    escena: Escena, como: str
) -> None:
    """La Ceiba estaba de baja cuando la tablet pasó a El Mirador: al volver a abrir, las mesas de La Ceiba no le
    llegan a Ana."""
    e, otro = escena, await fabricas.crear_restaurante(escena.s, nombre="El Mirador")
    ana = await fabricas.crear_personal(e.s, otro, nombre="Ana")
    aqui, alla = await e.dueno(e.restaurante), await e.dueno(otro)
    a = await e.con_avisos(e.marisol)
    baja, _ = await bajas.dar_de_baja(
        e.s, aqui, e.rid, nombre="La Ceiba", entro_en=datetime.now(UTC)
    )
    if como == "con el enlace":
        r = await e.canjea(otro, alla, galleta(a.valor))
    else:
        r = await e.recoge(await e.pide_codigo(otro, alla, galleta(a.valor)), galleta(a.valor))
    b = a.con_la_cookie(r, otro)
    await b.entra(ana)
    await bajas.reabrir(e.s, aqui, baja.id)
    assert await e.le_suena(a) == [False]
    r = await b.activa()
    assert r.status_code == 200 and r.json()["recibe"] is True, r.text
    assert await e.le_suena(b) == [False] and await e.le_suena(b, rid=otro.id) == [True]
    fila = await e.s.get(AparatoPersonal, a.id, populate_existing=True)
    assert fila is not None and (fila.activo, fila.motivo_baja) == (False, "otro_restaurante")


@pytest.mark.ac("AC-41.12")
@pytest.mark.parametrize("ya_entregado", [False, True], ids=["sin recoger", "respuesta perdida"])
async def test_la_autorizacion_que_consiguio_mientras_esperaba_el_codigo_tambien_se_va(
    escena: Escena, ya_entregado: bool
) -> None:
    """Pidió el código de El Mirador sin estar en ningún lado; antes de tener su credencial la autorizaron en La
    Ceiba. Quien recoge es el navegador que trae esa cookie, y la pierde."""
    e, otro = escena, await fabricas.crear_restaurante(escena.s, nombre="El Mirador")
    ana = await fabricas.crear_personal(e.s, otro, nombre="Ana")
    aqui, alla = await e.dueno(e.restaurante), await e.dueno(otro)
    espera = await e.pide_codigo(otro, alla)
    if ya_entregado:
        assert (await e.recoge(espera)).status_code == 200
        e.cliente.cookies.clear()
    a = (await e.aparato()).con_la_cookie(
        await e.canjea(e.restaurante, aqui, espera), e.restaurante
    )
    await a.entra(e.marisol)
    assert (await a.activa()).json()["recibe"] is True
    b = a.con_la_cookie(await e.recoge(espera, galleta(a.valor)), otro)
    assert await e.le_suena(a) == [False]
    await b.entra(ana)
    r = await b.activa()
    assert r.status_code == 200 and r.json()["recibe"] is True, r.text


@pytest.mark.ac("AC-45.32")
async def test_recoger_un_codigo_de_aqui_retira_la_que_dio_el_enlace(escena: Escena) -> None:
    """Las dos son de La Ceiba: el navegador se queda sólo con la del código, y la otra seguía sonando."""
    e = escena
    dueno = await e.dueno(e.restaurante)
    espera = await e.pide_codigo(e.restaurante, dueno)
    r = await e.canjea(e.restaurante, dueno, espera)
    a = (await e.aparato()).con_la_cookie(r, e.restaurante)
    await a.entra(e.marisol)
    assert (await a.activa()).status_code == 200
    b = a.con_la_cookie(await e.recoge(espera, galleta(a.valor)), e.restaurante)
    await b.entra(e.beto)
    assert (await b.activa()).status_code == 200
    await b.sale()
    assert await e.le_suena(b) == [False]
    # Repetir la entrega con la cookie buena no se retira a sí misma.
    b = b.con_la_cookie(await e.recoge(espera, galleta(b.valor)), e.restaurante)
    await b.entra(e.beto)
    assert await e.le_suena(b) == [True]


@pytest.mark.ac("AC-45.32")
async def test_la_tablet_que_cambia_de_manos_le_suena_a_quien_entro(escena: Escena) -> None:
    tablet = await escena.con_avisos(escena.marisol)
    de_marisol = tablet.token
    await tablet.entra(escena.beto)
    assert await tablet.recibe() is True and await escena.le_suena(tablet) == [True]
    # Desde aquí es de Beto: que a Marisol le cambien el PIN o la den de baja no la calla.
    await escena.cambia(
        PersonalRestaurante, PersonalRestaurante.id == escena.marisol.id, activo=False
    )
    assert await escena.le_suena(tablet) == [True]
    # Un «Salir» de Marisol que llega tarde, tampoco.
    await escena.cambia(
        PersonalRestaurante, PersonalRestaurante.id == escena.marisol.id, activo=True
    )
    tablet.token, de_beto = de_marisol, tablet.token
    await tablet.sale()
    assert await escena.le_suena(tablet) == [True]
    # Y si a Beto lo dan de baja, sí.
    tablet.token = de_beto
    await escena.cambia(PersonalRestaurante, PersonalRestaurante.id == escena.beto.id, activo=False)
    assert await escena.le_suena(tablet) == [False]


@pytest.mark.ac("AC-45.32")
async def test_el_pin_nuevo_la_baja_y_la_reactivacion(escena: Escena) -> None:
    dueno = await fabricas.crear_usuario(escena.s)
    await fabricas.crear_operador(escena.s, escena.restaurante, dueno)
    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    panel = cabecera_de(dueno.firebase_uid)
    persona = f"/api/v1/admin/personal/{escena.marisol.id}"
    assert (
        await escena.cliente.post(f"{persona}/pin", json={"pin": "5678"}, headers=panel)
    ).status_code == 204
    assert await escena.le_suena(a, b) == [False, True]
    otra = f"/api/v1/admin/personal/{escena.beto.id}"
    for activo in (False, True):  # reactivar a alguien no le devuelve la sesión
        r = await escena.cliente.patch(otra, json={"activo": activo}, headers=panel)
        assert r.status_code == 200, r.text
        assert await escena.le_suena(a, b) == [False, False]
    await b.entra(escena.beto)
    assert await escena.le_suena(a, b) == [False, True]


@pytest.mark.ac("AC-45.32")
async def test_a_las_doce_horas_deja_de_sonar(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    _, emitida = await escena.abierta(a)
    assert emitida is not None
    # Las dos horas, atrás: el sello de la persona no es lo que lo calla.
    for falta, suena in ((timedelta(minutes=1), True), (-timedelta(seconds=1), False)):
        hace = func.clock_timestamp() - VIGENCIA_PERSONAL + falta
        await escena.cambia(
            PersonalRestaurante,
            PersonalRestaurante.id == escena.marisol.id,
            sesiones_desde=hace - timedelta(hours=1),
        )
        await escena.cambia(AparatoPersonal, AparatoPersonal.id == a.id, sesion_emitida_en=hace)
        assert await escena.le_suena(a) == [suena], falta


@pytest.mark.ac("AC-45.32")
@pytest.mark.parametrize(
    "valores",
    [
        {"activo": False, "baja_en": func.clock_timestamp(), "motivo_baja": "dueno"},
        {"ultimo_uso_en": func.clock_timestamp() - aparatos.SIN_USO - timedelta(seconds=1)},
    ],
    ids=["de baja", "sin uso"],
)
async def test_el_aparato_que_ya_no_vale_no_suena(escena: Escena, valores: dict[str, Any]) -> None:
    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    await escena.cambia(AparatoPersonal, AparatoPersonal.id == a.id, **valores)
    assert await escena.le_suena(a, b) == [False, True]
    assert _codigo(await a.activa()) == (403, "APARATO_NO_AUTORIZADO")


@pytest.mark.ac("AC-45.32")
async def test_recibir_un_aviso_no_es_usar_el_aparato(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    ayer = datetime.now(UTC) - timedelta(days=1)
    await escena.cambia(AparatoPersonal, AparatoPersonal.id == a.id, ultimo_uso_en=ayer)
    assert await escena.le_suena(a) == [True]
    assert (await escena.acusa(a)).status_code == 204
    assert (
        await escena.s.scalar(
            select(AparatoPersonal.ultimo_uso_en).where(AparatoPersonal.id == a.id)
        )
        == ayer
    )


async def test_a_otro_restaurante_no_le_suena(escena: Escena) -> None:
    otro = await fabricas.crear_restaurante(escena.s, nombre="El Mirador")
    ana = await fabricas.crear_personal(escena.s, otro, nombre="Ana")
    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(ana)
    assert await escena.le_suena(a, b) == [True, False]
    assert await escena.le_suena(a, b, rid=otro.id) == [False, True]
    assert await escena.le_suena(a, b, rid=uuid4()) == [False, False]
    # La cookie de la persona de un restaurante con el aparato del otro no activa ninguno.
    b.token = a.token
    assert _codigo(await b.activa()) == (403, "APARATO_NO_AUTORIZADO")
    # Un restaurante apagado no recibe nada.
    await escena.cambia(Restaurante, Restaurante.id == otro.id, activo=False)
    assert await escena.le_suena(a, b, rid=otro.id) == [False, False]


@pytest.mark.ac("AC-45.32")
async def test_con_la_sesion_de_antes_de_esta_version_pide_el_pin(escena: Escena) -> None:
    """Quien ya tenía su sesión abierta cuando llegó T-4.70 no la tiene anotada: activar diría «te avisa» y no
    sonaría."""
    a = await escena.aparato()
    await a.entra(escena.marisol)
    await escena.cambia(AparatoPersonal, AparatoPersonal.id == a.id, sesion_emitida_en=None)
    r = await a.activa()
    assert _codigo(r) == (409, "AVISOS_PIDEN_TU_PIN")
    assert "Escribe tu PIN otra vez" in r.json()["error"]["mensaje"]
    assert await escena.filas() == [] and await a.recibe() is False
    await a.entra(escena.marisol)
    assert (await a.activa()).json()["recibe"] is True


@pytest.mark.ac("AC-45.32")
async def test_activar_con_la_sesion_que_ya_no_es_la_abierta_pide_el_pin(escena: Escena) -> None:
    """Dos pestañas de la misma tablet: la de Marisol sigue viva, pero la última en entrar fue Beto."""
    a = await escena.aparato()
    await a.entra(escena.marisol)
    de_marisol = a.token
    await a.entra(escena.beto)
    a.token = de_marisol
    assert _codigo(await a.activa()) == (409, "AVISOS_PIDEN_TU_PIN")
    assert await escena.filas() == []


@pytest.mark.ac("AC-45.32")
async def test_salir_con_una_cookie_que_no_se_puede_leer_tambien_calla(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    a.token = "nada"
    await a.sale()
    assert await escena.abierta(a) == (escena.marisol.id, None)
    assert await escena.le_suena(a) == [False]


@pytest.mark.ac("AC-45.32")
async def test_salir_cuando_la_respuesta_de_entrar_se_perdio(escena: Escena) -> None:
    """El servidor anotó la sesión y el navegador no recibió la cookie: «Salir» es lo único que puede tocar."""
    a = await escena.con_avisos(escena.marisol)
    de_antes, a.token = a.token, None
    assert _codigo(await a.pide("/salir")) == (401, "SIN_CREDENCIAL")
    assert await escena.abierta(a) == (escena.marisol.id, None)
    assert await escena.le_suena(a) == [False]
    # Si entró dos veces, le queda la cookie de la primera.
    await a.entra(escena.marisol)
    assert await escena.le_suena(a) == [True]
    a.token = de_antes
    await a.sale()
    assert await escena.le_suena(a) == [False]


@pytest.mark.ac("AC-45.32")
async def test_salir_cierra_el_aparato_de_su_cookie_y_no_el_que_pide(escena: Escena) -> None:
    """El navegador se autorizó otra vez y todavía trae la sesión de la autorización anterior."""
    antes, ahora = (
        await escena.con_avisos(escena.marisol),
        await escena.con_avisos(escena.marisol),
    )
    ahora.token = antes.token
    await ahora.sale()
    assert await escena.le_suena(antes, ahora) == [False, True]


@pytest.mark.ac("AC-45.32")
async def test_volver_a_la_version_anterior_y_otra_vez_adelante(escena: Escena) -> None:
    """La versión de antes escribe quién entró y no toca la hora: queda Beto con la de Marisol, y si Beto sale
    allá, nadie la vacía. Le puede sonar, pero sólo hasta 12 horas después de la última entrada con esta
    versión, y entrar o salir con ésta lo arregla (03 §2.12)."""
    a = await escena.con_avisos(escena.marisol)
    await escena.cambia(
        AparatoPersonal, AparatoPersonal.id == a.id, ultima_persona_id=escena.beto.id
    )
    assert await escena.le_suena(a) == [True]
    hace = func.clock_timestamp() - VIGENCIA_PERSONAL
    await escena.cambia(AparatoPersonal, AparatoPersonal.id == a.id, sesion_emitida_en=hace)
    assert await escena.le_suena(a) == [False]
    await a.entra(escena.beto)
    assert await escena.le_suena(a) == [True]
    await a.sale()
    assert await escena.le_suena(a) == [False]


# ---------------------------------------------------------------------------------------------
# Qué dice el aviso, el acuse y cuántos pueden recibir
# ---------------------------------------------------------------------------------------------


async def test_lo_que_dice_y_lo_que_abre(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    await escena.comandas()
    await escena.comandas(cuantas=1, mesa="Terraza 2")
    varias, una = escena.push.a(a.navegador)
    assert varias["title"] == "3 comandas sin atender · La Ceiba"
    assert varias["body"] == "La más antigua: mesa 7, desde las 21:04."
    assert una["title"] == "1 comanda sin atender · La Ceiba"
    assert una["body"] == "Mesa Terraza 2, desde las 21:04."
    abre = f"https://pruebas/staff/{escena.restaurante.slug}/mesa/{MESA_7}"
    assert varias["navigate"] == una["navigate"] == abre
    # La nueva sustituye a la anterior, y no a la de prueba.
    await a.pide("/avisos/prueba")
    prueba = escena.push.a(a.navegador)[-1]
    assert varias["tag"] == una["tag"] != prueba["tag"]
    temas = [r.cabeceras["topic"] for r in escena.push.llegaron]
    assert temas == [varias["tag"], una["tag"], prueba["tag"]]
    assert {r.cabeceras["ttl"] for r in escena.push.llegaron} == {"240"}


async def test_una_zona_que_python_no_conoce_no_deja_sin_avisos(escena: Escena) -> None:
    a = await escena.con_avisos(escena.marisol)
    await escena.cambia(Restaurante, Restaurante.id == escena.rid, zona_horaria="Mars/Base")
    assert await escena.le_suena(a) == [True]
    assert escena.push.a(a.navegador)[-1]["body"].endswith("desde las 21:04.")  # la de México


async def test_lo_que_enseno_a_quien_ya_salio_no_calla_a_quien_entra(escena: Escena) -> None:
    """Beto la vio y salió; la comanda sigue sin atender y ahora la tablet es de Marisol."""
    tablet = await escena.con_avisos(escena.beto)
    olvidada = datetime.now(UTC) - timedelta(minutes=2)

    async def suena() -> bool:
        [si] = await escena.le_suena(tablet, olvidada_la_ultima_en=olvidada)
        return si

    assert await suena() is True
    assert (await escena.acusa(tablet)).status_code == 204
    assert await suena() is False
    await tablet.sale()
    await tablet.entra(escena.marisol)
    assert await suena() is True
    # Uno que se mandó antes del cambio y se confirma después tampoco cuenta.
    await tablet.entra(escena.beto)
    assert (await escena.acusa(tablet)).status_code == 204
    assert await suena() is True
    assert (await escena.acusa(tablet)).status_code == 204
    assert await suena() is False
    # Y callada no quiere decir que no pueda recibir.
    assert (await escena.comandas(olvidada_la_ultima_en=olvidada)).pueden_recibir == 1


async def test_el_que_la_enseno_se_calla_y_los_demas_no(escena: Escena) -> None:
    tablet, marisol = await escena.con_avisos(escena.beto), await escena.con_avisos(escena.marisol)
    ahora = datetime.now(UTC)
    olvidada = ahora - timedelta(minutes=2)
    k = {"olvidada_la_ultima_en": olvidada, "revisada_en": ahora}
    assert await escena.le_suena(tablet, marisol, **k) == [True, True]
    assert (await escena.acusa(tablet)).status_code == 204
    cinco = ahora + timedelta(minutes=5)
    k = {"olvidada_la_ultima_en": olvidada, "revisada_en": cinco}
    assert await escena.le_suena(tablet, marisol, **k) == [False, True]
    # Otra comanda que se olvidó después sí le suena a la tablet.
    k = {"olvidada_la_ultima_en": ahora + timedelta(seconds=1), "revisada_en": cinco}
    assert await escena.le_suena(tablet, marisol, **k) == [True, True]


async def test_el_acuse_vale_con_la_sesion_terminada_y_contesta_siempre_lo_mismo(
    escena: Escena,
) -> None:
    a = await escena.con_avisos(escena.marisol)
    ahora = datetime.now(UTC)
    await escena.comandas(revisada_en=ahora)
    await a.sale()
    assert (await escena.acusa(a)).status_code == 204
    [fila] = await escena.filas()
    assert fila.confirmada_hasta == ahora
    # Uno de antes que llega tarde no lo hace retroceder.
    viejo = telefonos_personal.firmar_acuse(fila.id, ahora - timedelta(minutes=5))
    vencido = telefonos_personal.firmar_acuse(fila.id, ahora - timedelta(minutes=11))
    ajeno = jwt.encode({"sus": str(fila.id), "rev": ahora.isoformat()}, "x" * 40, "HS256")
    de_nadie = telefonos_personal.firmar_acuse(uuid4(), ahora)
    # Con la firma del acuse del dueño, aunque diga lo mismo que uno de aquí.
    luego = ahora + timedelta(minutes=5)
    dicho = {"sus": str(fila.id), "rev": luego.isoformat(), "exp": luego + timedelta(minutes=5)}
    del_dueno = jwt.encode(dicho, telefonos_comun.hmac_de("acuse"), "HS256")
    for texto in (viejo, vencido, ajeno, de_nadie, del_dueno, "x"):
        r = await escena.cliente.post(f"{AVISOS}/acuse", json={"acuse": texto})
        assert (r.status_code, r.content) == (204, b"")
        [fila] = await escena.filas()
        assert fila.confirmada_hasta == ahora
    # Un acuse vencido no cuenta ni aunque adelantara la marca.
    await escena.cambia(SuscripcionPersonal, confirmada_hasta=None)
    await escena.cliente.post(f"{AVISOS}/acuse", json={"acuse": vencido})
    [fila] = await escena.filas()
    assert fila.confirmada_hasta is None


async def test_dice_cuantos_pueden_recibir(escena: Escena) -> None:
    assert (await escena.comandas()).pueden_recibir == 0
    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    antes = await escena.comandas()
    assert antes.pueden_recibir == 2
    assert {e.aparato_id for e in antes.envios} == {a.id, b.id}
    # Quien ya la enseñó puede recibir, aunque no se le mande otra vez.
    await escena.acusa(a)
    await escena.acusa(b)
    luego = await escena.comandas(
        olvidada_la_ultima_en=datetime.now(UTC) - timedelta(minutes=3),
    )
    assert (luego.pueden_recibir, luego.envios) == (2, [])
    # Sólo cuenta aquel a quien le salió: ni rechazado, ni sin respuesta, ni uno que ya no existe.
    otra = {"olvidada_la_ultima_en": datetime.now(UTC) + timedelta(minutes=1)}
    escena.push.contesta[a.navegador.destino] = con_estado(403)
    assert (await escena.comandas(**otra)).pueden_recibir == 1
    escena.push.contesta[b.navegador.destino] = sin_respuesta
    assert (await escena.comandas(**otra)).pueden_recibir == 0
    assert len(await escena.filas()) == 2  # y no se quitan
    escena.push.contesta[b.navegador.destino] = con_estado(410)
    assert (await escena.comandas(**otra)).pueden_recibir == 0
    assert [f.aparato_id for f in await escena.filas()] == [a.id]


# ---------------------------------------------------------------------------------------------
# Entrar y salir no se encarecen, y la purga
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.32")
async def test_entrar_no_manda_ninguna_sentencia_de_mas(escena: Escena) -> None:
    """Medido el 25 de diciembre de 2026 con el código de antes: entrar mandaba las mismas 7, con avisos o sin
    ellos; salir mandaba 1 (el aparato, como toda ruta de `/op`) y ahora 2, la segunda para cerrar la sesión."""
    sin, con = await escena.aparato(), await escena.con_avisos(escena.marisol)
    cuentas = []
    for a in (sin, con):
        with sentencias(escena.s) as entrar:
            await a.entra(escena.beto)
        with sentencias(escena.s) as salir:
            await a.sale()
        assert not any("suscripcion_personal" in q for q in entrar + salir)
        cuentas.append((len(entrar), len(salir)))
    assert cuentas[0] == cuentas[1]
    assert cuentas[0] == (7, 2)


async def test_la_purga_quita_los_de_aparatos_que_ya_no_valen(escena: Escena) -> None:
    vive, baja, sin_uso, salio = [await escena.con_avisos(escena.marisol) for _ in range(4)]
    await escena.da_de_baja(baja)
    hace = func.clock_timestamp() - aparatos.SIN_USO
    await escena.cambia(AparatoPersonal, AparatoPersonal.id == sin_uso.id, ultimo_uso_en=hace)
    await salio.sale()
    assert await telefonos_personal.purgar(escena.s, lote=1) == 1
    assert await telefonos_personal.purgar(escena.s, lote=500) == 1
    assert await telefonos_personal.purgar(escena.s, lote=500) == 0
    assert {f.aparato_id for f in await escena.filas()} == {vive.id, salio.id}


async def test_el_trabajo_periodico_la_corre_y_si_falla_sigue_con_los_demas(
    escena: Escena,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bajas = [await escena.con_avisos(escena.marisol) for _ in range(3)]
    for a in bajas:
        await escena.da_de_baja(a)
    corridos: list[str] = []

    async def rota(*_: Any, **__: Any) -> int:
        raise RuntimeError("base caída")

    async def anota(*_: Any, **__: Any) -> int:
        corridos.append("visitas")
        return 0

    with monkeypatch.context() as parche:
        parche.setattr(telefonos_personal, "purgar", rota)
        parche.setattr(analitica, "purgar_visitas", anota)  # el paso que va después
        await TrabajoPeriodico(fabrica_sesion).ciclo()
    assert corridos == ["visitas"] and len(await escena.filas()) == 3
    await TrabajoPeriodico(fabrica_sesion, lote=1).ciclo()
    assert await escena.filas() == []


async def test_mientras_se_envia_no_hay_ninguna_transaccion_abierta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    abiertas: list[AsyncSession] = [escena.s]
    de_siempre = app.dependency_overrides[get_db_session]

    async def anotada() -> AsyncIterator[AsyncSession]:
        async for s in de_siempre():
            abiertas.append(s)
            yield s

    vistas: list[bool] = []

    async def mira(_: Any) -> None:
        vistas.append(any(s.in_transaction() for s in abiertas))

    a, b = await escena.con_avisos(escena.marisol), await escena.con_avisos(escena.beto)
    monkeypatch.setitem(app.dependency_overrides, get_db_session, anotada)
    escena.push.al_llegar = mira
    await escena.s.commit()
    await a.pide("/avisos/prueba")
    escena.push.contesta[b.navegador.destino] = con_estado(410)
    await escena.comandas()
    assert len(vistas) == len(escena.push.llegaron) == 3 and not any(vistas)
    # Tampoco se queda abierta después, con uno borrado o sin nadie a quien avisar.
    assert not escena.s.in_transaction()
    await escena.comandas(uuid4())
    assert not escena.s.in_transaction()


async def test_la_que_se_activo_mientras_se_enviaba_la_vieja_se_queda(escena: Escena) -> None:
    """Un «ya no existe» quita la que se le mandó, no la que ese aparato activó mientras tanto."""
    a = await escena.con_avisos(escena.marisol)
    viejo, nuevo = a.navegador, Navegador.nuevo()
    escena.push.contesta[viejo.destino] = con_estado(410)

    async def activa_otra(_: Any) -> None:
        escena.push.al_llegar = None
        a.navegador = nuevo
        assert (await a.activa()).json()["recibe"] is True

    escena.push.al_llegar = activa_otra
    await escena.comandas()
    assert await a.recibe() is True and len(await escena.filas()) == 1
