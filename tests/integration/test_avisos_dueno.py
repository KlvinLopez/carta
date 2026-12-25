"""T-4.59 · los teléfonos del dueño (US-45, ADR-025 §3 a §6): el servidor de AC-45.8 a AC-45.10, AC-45.21 a
AC-45.27 y AC-45.29.

Todo va por las rutas de verdad contra un servicio de avisos simulado (`tests/push_pruebas.py`), y cada
teléfono lee lo suyo descifrándolo con sus propias llaves. Lo que pasa a la vez está en
`test_avisos_dueno_carreras.py`; lo que se registra, en `test_avisos_dueno_registro.py`; y las rutas con un
restaurante o un teléfono ajeno, además, en `test_aislamiento.py`.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.webpush import Mensajero
from app.db.models import (
    ComprobacionCorreo,
    IntentoAviso,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    SuscripcionAviso,
    Usuario,
)
from app.main import app
from app.services import permisos, telefonos_dueno
from app.services.correo_comprobado import Mandador, huellas, obtener_mandador
from app.services.sesion import TrabajoPeriodico
from app.services.telefonos_dueno import Acuse, SinAtender, Tipo, obtener_mensajero
from tests import borde, fabricas
from tests.auth_pruebas import cabecera_de
from tests.correo_pruebas import Resend, colgado, comprobado, contesta
from tests.push_pruebas import Navegador, ServicioFalso, con_estado, llave_nueva, sin_respuesta

ADMIN = "/api/v1/admin"
AVISOS = f"{ADMIN}/avisos"
RECURSO = (404, "RECURSO_NO_ENCONTRADO")
NO_VALIDA = (409, "SUSCRIPCION_NO_VALIDA")
CODIGO_MALO = (409, "CODIGO_NO_VALIDO")
MUCHOS = (409, "DEMASIADOS_TELEFONOS")
APAGADO = (503, "AVISOS_NO_DISPONIBLES")


def _codigo(r: Response) -> tuple[int, str]:
    return r.status_code, r.json()["error"]["codigo"]


@dataclass
class Dueno:
    e: Escena = field(repr=False)
    uid: str
    usuario_id: UUID
    rid: UUID

    @property
    def cabecera(self) -> dict[str, str]:
        return cabecera_de(self.uid)

    async def pide(self, metodo: str, ruta: str, **cuerpo: Any) -> Response:
        return await self.e.cliente.request(
            metodo, f"{AVISOS}{ruta}", json=cuerpo or None, headers=self.cabecera
        )

    async def activar(self, n: Navegador) -> Response:
        return await self.pide("POST", f"/{self.rid}/telefonos", **n.datos)

    async def escribir_codigo(self, codigo: str) -> Response:
        return await self.pide("POST", f"/{self.rid}/telefonos/codigo", codigo=codigo)

    async def escribir_numero(self, telefono: str, numero: str) -> Response:
        return await self.pide("POST", f"/{self.rid}/telefonos/{telefono}/numero", numero=numero)

    async def probar(self, telefono: str) -> Response:
        return await self.pide("POST", f"/{self.rid}/telefonos/{telefono}/prueba")

    async def quitar(self, telefono: str) -> Response:
        return await self.pide("DELETE", f"/telefonos/{telefono}")

    async def telefonos(self) -> list[dict[str, Any]]:
        r = await self.pide("GET", "")
        assert r.status_code == 200, r.text
        return list(r.json()["telefonos"])

    async def estados(self) -> list[str]:
        return [t["estado"] for t in await self.telefonos()]

    async def android(self) -> tuple[Navegador, str]:
        """Un Android ya conectado."""
        n = Navegador.nuevo("android")
        r = await self.activar(n)
        assert r.status_code == 201, r.text
        assert (await self.e.acusar(self.e.push.a(n)[-1])).status_code == 204
        return n, str(r.json()["telefono"]["id"])

    async def iphone(self) -> tuple[Navegador, str]:
        """Un iPhone ya conectado."""
        n, telefono = await self.iphone_que_espera_numero()
        r = await self.escribir_numero(telefono, self.e.numero(n))
        assert r.status_code == 200, r.text
        return n, telefono

    async def iphone_que_espera_numero(self) -> tuple[Navegador, str]:
        n = Navegador.nuevo("iphone")
        r = await self.escribir_codigo(await self.e.codigo(n))
        assert r.status_code == 200, r.text
        return n, str(r.json()["telefono"]["id"])


@dataclass
class Escena:
    cliente: AsyncClient
    s: AsyncSession
    push: ServicioFalso
    mensajero: Mensajero
    resend: Resend
    ip: int = 0
    lupe: Dueno = field(init=False)

    async def dueno(
        self, nombre: str = "Otro", *, rol: RolOperador = RolOperador.propietario, **valores: Any
    ) -> Dueno:
        restaurante = await fabricas.crear_restaurante(self.s, nombre=nombre, **valores)
        usuario = await fabricas.crear_usuario(self.s)
        await fabricas.crear_operador(self.s, restaurante, usuario, rol=rol)
        return Dueno(self, usuario.firebase_uid, usuario.id, restaurante.id)

    async def otro_restaurante(self, de: Dueno, nombre: str) -> Dueno:
        """Otro restaurante de la misma persona."""
        restaurante = await fabricas.crear_restaurante(self.s, nombre=nombre)
        usuario = await self.s.get(Usuario, de.usuario_id)
        assert usuario is not None
        await fabricas.crear_operador(self.s, restaurante, usuario, rol=RolOperador.propietario)
        return Dueno(self, de.uid, de.usuario_id, restaurante.id)

    async def otro_en(self, rid: UUID, rol: RolOperador = RolOperador.propietario) -> Dueno:
        restaurante = await self.s.get(Restaurante, rid)
        assert restaurante is not None
        usuario = await fabricas.crear_usuario(self.s)
        await fabricas.crear_operador(self.s, restaurante, usuario, rol=rol)
        return Dueno(self, usuario.firebase_uid, usuario.id, rid)

    async def sin_sesion(self, ruta: str, **cuerpo: Any) -> Response:
        return await self.cliente.post(f"{AVISOS}{ruta}", json=cuerpo)

    async def pedir_codigo(self, n: Navegador, ip: str | None = None) -> Response:
        """Con `ip`, por Cloudflare: la prueba activa antes `tests/borde.py`."""
        return await self.cliente.post(
            f"{AVISOS}/codigo", json=n.datos, headers=borde.via_borde(ip) if ip else None
        )

    async def codigo(self, n: Navegador) -> str:
        r = await self.pedir_codigo(n)
        assert r.status_code == 201, r.text
        return str(r.json()["codigo"])

    async def sigue(self, n: Navegador) -> bool:
        r = await self.sin_sesion("/sigo", destino=n.destino)
        assert r.status_code == 200 and list(r.json()) == ["conectado"], r.text
        return bool(r.json()["conectado"])

    async def acusar(self, aviso: dict[str, Any]) -> Response:
        """Lo que hace el worker al enseñarlo."""
        return await self.sin_sesion("/acuse", acuse=aviso["data"]["acuse"])

    def numero(self, n: Navegador) -> str:
        encontrado = re.fullmatch(r"Prueba · (\d\d) · .+", self.push.a(n)[-1]["title"])
        assert encontrado
        return encontrado[1]

    async def comandas(self, de: Dueno, **k: Any) -> list[telefonos_dueno.Envio]:
        """El aviso que T-4.61 va a mandar."""
        base: dict[str, Any] = {
            "cuantas": 3,
            "mesa": "7",
            "desde": datetime(2026, 12, 25, 3, 4, tzinfo=UTC),
            "revisada_en": datetime.now(UTC),
        }
        return await telefonos_dueno.avisar_comandas(
            self.s, self.mensajero, SinAtender(de.rid, **(base | k))
        )

    async def le_llegan(self, de: Dueno, *a: Navegador) -> list[bool]:
        """A cuáles de esos teléfonos les llega ahora un aviso de comandas de ese restaurante."""
        antes = len(self.push.llegaron)
        await self.comandas(de)
        destinos = [r.destino for r in self.push.llegaron[antes:]]
        assert len(destinos) == len(set(destinos))
        return [n.destino in destinos for n in a]

    async def filas(self) -> list[SuscripcionAviso]:
        self.s.expire_all()
        return list(await self.s.scalars(select(SuscripcionAviso)))

    async def ya_hubo(self, de: Dueno, **cuantos: int) -> None:
        """Intentos que esa persona gastó hace un momento, por motivo."""
        self.s.add_all(
            IntentoAviso(
                usuario_id=de.usuario_id,
                motivo=motivo,
                restaurante_id=de.rid if motivo == "correo" else None,
            )
            for motivo, n in cuantos.items()
            for _ in range(n)
        )
        await self.s.commit()

    async def cambia(self, tabla: Any, *donde: Any, **valores: Any) -> None:
        await self.s.execute(update(tabla).where(*donde).values(**valores))
        await self.s.commit()

    async def pasan(self, cuanto: timedelta) -> None:
        """Como si todo hubiera pasado hace `cuanto` más."""
        await self.cambia(SuscripcionAviso, vence_en=SuscripcionAviso.vence_en - cuanto)
        await self.cambia(IntentoAviso, en=IntentoAviso.en - cuanto)
        await self.cambia(ComprobacionCorreo, pedida_en=ComprobacionCorreo.pedida_en - cuanto)

    async def rol(self, de: Dueno, **valores: Any) -> None:
        await self.cambia(
            OperadorRestaurante,
            OperadorRestaurante.usuario_id == de.usuario_id,
            OperadorRestaurante.restaurante_id == de.rid,
            **valores,
        )

    def usar(self, mensajero: Mensajero | None) -> None:
        app.dependency_overrides[obtener_mensajero] = lambda: mensajero
        if mensajero is not None:
            self.mensajero = mensajero


@pytest.fixture
async def escena(cliente: AsyncClient, sesion: AsyncSession) -> AsyncIterator[Escena]:
    push, resend = ServicioFalso(), Resend()
    e = Escena(cliente, sesion, push, push.mensajero(), resend)
    e.lupe = await e.dueno("La Ceiba")
    mandador = resend.mandador()
    app.dependency_overrides[obtener_mandador] = lambda: mandador
    e.usar(e.mensajero)
    try:
        yield e
    finally:
        app.dependency_overrides.pop(obtener_mandador, None)
        app.dependency_overrides.pop(obtener_mensajero, None)


# ---------------------------------------------------------------------------------------------
# Un Android
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.8")
async def test_un_android_queda_conectado_solo_cuando_confirma_la_de_prueba(escena: Escena) -> None:
    lupe, n = escena.lupe, Navegador.nuevo("android")
    r = await lupe.activar(n)
    assert r.status_code == 201 and r.json()["salio"] == "si"
    [aviso] = escena.push.a(n)
    assert (aviso["title"], aviso["body"]) == (
        "Prueba · La Ceiba",
        "Así te van a llegar los avisos.",
    )
    assert escena.push.llegaron[0].cabeceras["ttl"] == "240"
    # Que el servicio lo aceptara no quiere decir que llegó.
    assert await lupe.estados() == ["espera_confirmacion"]
    assert await escena.le_llegan(lupe, n) == [False] and not await escena.sigue(n)
    assert (await escena.acusar(aviso)).status_code == 204
    [telefono] = await lupe.telefonos()
    assert telefono["estado"] == "conectado" and telefono["clase"] == "android"
    assert telefono["conectado_en"] and telefono["confirmado_en"]
    assert await escena.le_llegan(lupe, n) == [True] and await escena.sigue(n)


@pytest.mark.ac("AC-45.8")
async def test_sin_confirmar_en_diez_minutos_ya_no_se_conecta(escena: Escena) -> None:
    lupe, n = escena.lupe, Navegador.nuevo("android")
    await lupe.activar(n)
    aviso = escena.push.a(n)[0]
    await escena.pasan(timedelta(minutes=10))
    assert (await escena.acusar(aviso)).status_code == 204
    assert await lupe.telefonos() == [] and await escena.le_llegan(lupe, n) == [False]


@pytest.mark.ac("AC-45.8")
@pytest.mark.parametrize(
    ("contesta_push", "salio", "quedan"),
    [
        (con_estado(201), "si", 1),
        (con_estado(403), "no", 1),
        (con_estado(429), "no", 1),
        (con_estado(500), "quiza", 1),
        (sin_respuesta, "quiza", 1),
        (con_estado(410), "ya_no_existe", 0),
        (con_estado(404), "ya_no_existe", 0),
    ],
)
async def test_la_de_prueba_dice_como_salio(
    escena: Escena, contesta_push: Any, salio: str, quedan: int
) -> None:
    lupe, n = escena.lupe, Navegador.nuevo("android")
    escena.push.contesta[n.destino] = contesta_push
    r = await lupe.activar(n)
    assert r.status_code == 201 and r.json()["salio"] == salio
    assert (r.json()["telefono"] is None) == (quedan == 0)
    assert len(await lupe.telefonos()) == quedan


@pytest.mark.ac("AC-45.19")
async def test_la_de_prueba_no_sustituye_a_una_de_verdad_ni_confirma_comandas(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.android()
    await escena.comandas(lupe)
    r = await lupe.probar(telefono)
    assert r.status_code == 200 and r.json()["salio"] == "si"
    de_verdad, prueba = escena.push.a(n)[-2:]
    assert de_verdad["tag"] != prueba["tag"]
    temas = [p.cabeceras["topic"] for p in escena.push.llegaron[-2:]]
    assert temas == [de_verdad["tag"], prueba["tag"]]
    dicho = await telefonos_dueno.confirmar(
        escena.s, escena.mensajero.llave, prueba["data"]["acuse"]
    )
    assert dicho is not None and dicho.acuse.tipo is Tipo.PRUEBA


async def test_a_las_veinte_pruebas_en_una_hora_espera(escena: Escena) -> None:
    lupe, otra = escena.lupe, await escena.dueno()
    _, telefono = await lupe.android()  # ya gastó una
    for _ in range(19):
        assert (await lupe.probar(telefono)).status_code == 200
    r = await lupe.probar(telefono)
    assert _codigo(r) == (429, "DEMASIADOS_INTENTOS")
    assert 3500 < int(r.headers["retry-after"]) <= 3600
    llegaron = len(escena.push.llegaron)
    # También las que salen al activar otro. Las de otra persona son aparte.
    assert (await lupe.activar(Navegador.nuevo())).status_code == 429
    assert len(escena.push.llegaron) == llegaron
    await otra.android()
    await escena.pasan(timedelta(hours=1))
    assert (await lupe.probar(telefono)).status_code == 200


async def test_cada_tope_por_hora_cuenta_lo_suyo(escena: Escena) -> None:
    lupe, otra = escena.lupe, await escena.dueno()
    await escena.ya_hubo(lupe, codigo=20, correo=20)
    assert (await lupe.activar(Navegador.nuevo())).status_code == 201
    await escena.ya_hubo(otra, prueba=20, correo=20)
    assert _codigo(await otra.escribir_codigo("AAAA-AAAA")) == CODIGO_MALO


async def test_si_se_va_mientras_se_prepara_la_de_prueba_contesta_que_no_esta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """«Salir» desde ese teléfono no espera a la persona que lo está probando."""
    lupe = escena.lupe
    n, telefono = await lupe.android()
    a_quien = telefonos_dueno._a_quien

    async def y_se_va(s: AsyncSession, *a: Any, **k: Any) -> Any:
        encontrados = await a_quien(s, *a, **k)
        await s.execute(text("DELETE FROM suscripcion_aviso WHERE id = :t"), {"t": telefono})
        return encontrados

    antes = len(escena.push.llegaron)
    monkeypatch.setattr(telefonos_dueno, "_a_quien", y_se_va)
    assert _codigo(await lupe.probar(telefono)) == RECURSO
    assert len(escena.push.llegaron) == antes


# ---------------------------------------------------------------------------------------------
# Un iPhone
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.9")
async def test_el_codigo_del_iphone_no_hace_que_carta_llame_a_nadie(escena: Escena) -> None:
    n = Navegador.nuevo("iphone")
    r = await escena.pedir_codigo(n)
    assert r.status_code == 201
    assert re.fullmatch(r"[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}", r.json()["codigo"])
    assert r.json()["vence_en_s"] == 600
    assert escena.push.llegaron == [] and not await escena.sigue(n)
    [fila] = await escena.filas()
    assert fila.usuario_id is None and fila.vence_en is not None
    assert timedelta(minutes=9) < fila.vence_en - datetime.now(UTC) <= timedelta(minutes=10)
    guardado = " ".join(str(getattr(fila, c.name)) for c in SuscripcionAviso.__table__.columns)
    assert r.json()["codigo"].replace("-", "") not in guardado.upper()


@pytest.mark.ac("AC-45.10")
async def test_un_iphone_se_conecta_con_el_codigo_y_el_numero(escena: Escena) -> None:
    lupe, n = escena.lupe, Navegador.nuevo("iphone")
    codigo = await escena.codigo(n)
    r = await lupe.escribir_codigo(f" {codigo.lower()} ")
    assert r.status_code == 200 and r.json()["salio"] == "si"
    telefono = r.json()["telefono"]
    assert telefono["estado"] == "espera_numero"
    numero = escena.numero(n)
    [aviso] = escena.push.a(n)
    assert aviso["title"] == f"Prueba · {numero} · La Ceiba"
    assert aviso["navigate"].endswith("/admin/avisos/")
    # Que el iPhone la enseñe no basta: falta el número.
    assert (await escena.acusar(aviso)).status_code == 204
    assert await lupe.estados() == ["espera_numero"]
    assert await escena.le_llegan(lupe, n) == [False] and not await escena.sigue(n)
    r = await lupe.escribir_numero(telefono["id"], numero)
    assert r.status_code == 200 and r.json()["estado"] == "conectado"
    assert await escena.le_llegan(lupe, n) == [True] and await escena.sigue(n)
    # Repetir lo que quedó sin respuesta contesta lo mismo.
    r = await lupe.escribir_numero(telefono["id"], numero)
    assert r.status_code == 200 and r.json()["estado"] == "conectado"


@pytest.mark.ac("AC-45.10")
async def test_nada_de_lo_que_recibe_el_iphone_abre_el_panel(escena: Escena) -> None:
    """Conectado o no, ninguna respuesta le da una cookie ni un token, y su acuse no es una credencial."""
    lupe = escena.lupe
    n, _ = await lupe.iphone()
    acuse = escena.push.a(n)[-1]["data"]["acuse"]
    for r in (
        await escena.pedir_codigo(Navegador.nuevo("iphone")),
        await escena.sin_sesion("/sigo", destino=n.destino),
        await escena.sin_sesion("/acuse", acuse=acuse),
    ):
        assert "set-cookie" not in r.headers
    r = await escena.cliente.get(AVISOS, headers={"Authorization": f"Bearer {acuse}"})
    assert r.status_code == 401


def _otro_numero(numero: str) -> str:
    return "10" if numero != "10" else "11"


@pytest.mark.ac("AC-45.10")
async def test_al_tercer_numero_malo_hay_que_pedir_otro_codigo(escena: Escena) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.iphone_que_espera_numero()
    primero = escena.numero(n)
    malo = _otro_numero(primero)
    r = await lupe.escribir_numero(telefono, malo)
    assert _codigo(r) == (409, "NUMERO_INCORRECTO")
    assert r.json()["error"]["detalles"] == {"quedan": 2}
    # Mandar otra de prueba no da más intentos.
    r = await lupe.probar(telefono)
    assert r.json()["telefono"]["estado"] == "espera_numero"
    for quedan in (1, 0):
        r = await lupe.escribir_numero(telefono, malo)
        assert r.json()["error"]["detalles"] == {"quedan": quedan}
    assert _codigo(await lupe.escribir_numero(telefono, primero)) == RECURSO
    assert await lupe.telefonos() == [] and await escena.le_llegan(lupe, n) == [False]


@pytest.mark.ac("AC-45.10")
async def test_el_numero_que_quedo_en_la_pantalla_sirve_aunque_se_mande_otra_prueba(
    escena: Escena,
) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.iphone_que_espera_numero()
    primero = escena.numero(n)
    for _ in range(4):
        assert (await lupe.probar(telefono)).status_code == 200
        assert escena.numero(n) == primero
    # Cada código da un teléfono nuevo, con el suyo: no es el mismo para todos.
    otros = {escena.numero((await lupe.iphone_que_espera_numero())[0]) for _ in range(3)}
    assert otros != {primero}
    assert (await lupe.escribir_numero(telefono, primero)).status_code == 200


@pytest.mark.ac("AC-45.10")
async def test_otra_de_prueba_le_da_otros_diez_minutos(escena: Escena) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.iphone_que_espera_numero()
    await escena.pasan(timedelta(minutes=9))
    assert (await lupe.probar(telefono)).status_code == 200
    await escena.pasan(timedelta(minutes=9))
    assert (await lupe.escribir_numero(telefono, escena.numero(n))).status_code == 200


@pytest.mark.ac("AC-45.8")
async def test_un_android_no_se_conecta_escribiendo_un_numero(escena: Escena) -> None:
    lupe = escena.lupe
    r = await lupe.activar(Navegador.nuevo())
    telefono = r.json()["telefono"]["id"]
    numero = telefonos_dueno._numero_de(UUID(telefono))
    assert _codigo(await lupe.escribir_numero(telefono, numero)) == RECURSO
    assert await lupe.estados() == ["espera_confirmacion"]


@pytest.mark.ac("AC-45.10")
async def test_al_escribir_el_codigo_se_olvida_de_que_red_se_pidio(escena: Escena) -> None:
    await escena.codigo(Navegador.nuevo("iphone"))
    [fila] = await escena.filas()
    assert fila.red_huella is not None and fila.bloque_huella is not None
    await escena.lupe.iphone_que_espera_numero()
    [esperando] = [f for f in await escena.filas() if f.usuario_id is not None]
    assert (esperando.codigo_huella, esperando.red_huella, esperando.bloque_huella) == (None,) * 3


@pytest.mark.ac("AC-45.10")
async def test_el_codigo_y_el_numero_vencen_a_los_diez_minutos(escena: Escena) -> None:
    lupe, n = escena.lupe, Navegador.nuevo("iphone")
    codigo = await escena.codigo(n)
    await escena.pasan(timedelta(minutes=10))
    assert _codigo(await lupe.escribir_codigo(codigo)) == CODIGO_MALO
    n, telefono = await lupe.iphone_que_espera_numero()
    await escena.pasan(timedelta(minutes=10))
    assert _codigo(await lupe.escribir_numero(telefono, escena.numero(n))) == RECURSO
    assert _codigo(await lupe.probar(telefono)) == RECURSO
    assert await lupe.telefonos() == [] and await escena.le_llegan(lupe, n) == [False]


@pytest.mark.ac("AC-45.10")
async def test_un_codigo_sirve_una_vez_y_solo_a_quien_lo_escribio(escena: Escena) -> None:
    lupe, otra = escena.lupe, await escena.dueno()
    n = Navegador.nuevo("iphone")
    codigo = await escena.codigo(n)
    r = await lupe.escribir_codigo(codigo)
    telefono = r.json()["telefono"]["id"]
    for quien in (lupe, otra):
        assert _codigo(await quien.escribir_codigo(codigo)) == CODIGO_MALO
    # El número bueno, desde otra cuenta, no conecta nada ni gasta sus intentos.
    for _ in range(3):
        assert _codigo(await otra.escribir_numero(telefono, escena.numero(n))) == RECURSO
        assert _codigo(await otra.probar(telefono)) == RECURSO
    assert (await lupe.escribir_numero(telefono, escena.numero(n))).status_code == 200


@pytest.mark.ac("AC-45.10")
async def test_a_los_diez_codigos_en_una_hora_espera_aunque_el_siguiente_sea_bueno(
    escena: Escena,
) -> None:
    """También los que no tienen forma de código: gastan igual, y todos contestan lo mismo."""
    lupe, otra = escena.lupe, await escena.dueno()
    codigo = await escena.codigo(Navegador.nuevo("iphone"))
    respuestas = [
        await lupe.escribir_codigo(malo)
        for malo in ("AAAA-AAAA", "2222-2222", "nada", "0O1I-0O1I", "ñ") * 2
    ]
    assert {(_codigo(r), r.json()["error"]["mensaje"]) for r in respuestas} == {
        (CODIGO_MALO, "Ese código no sirve. Pide otro en el iPhone.")
    }
    r = await lupe.escribir_codigo(codigo)
    assert _codigo(r) == (429, "DEMASIADOS_INTENTOS") and int(r.headers["retry-after"]) > 3500
    assert (await otra.escribir_codigo(codigo)).status_code == 200


@pytest.mark.ac("AC-45.9")
async def test_pedir_otro_desde_el_mismo_iphone_sustituye_al_anterior(escena: Escena) -> None:
    lupe, n = escena.lupe, Navegador.nuevo("iphone")
    codigos = [await escena.codigo(n) for _ in range(5)]  # y no llena el tope de su red
    assert len(await escena.filas()) == 1
    assert _codigo(await lupe.escribir_codigo(codigos[-2])) == CODIGO_MALO
    assert (await lupe.escribir_codigo(codigos[-1])).status_code == 200


@pytest.mark.ac("AC-45.9")
@pytest.mark.parametrize("vencido", [False, True])
async def test_quien_se_quedo_a_medias_empieza_de_nuevo_sin_esperar(
    escena: Escena, vencido: bool
) -> None:
    """Con el código ya escrito y sin número, vencido o no, y sin que haya pasado la purga."""
    lupe = escena.lupe
    n, telefono = await lupe.iphone_que_espera_numero()
    viejo = escena.numero(n)
    if vencido:
        await escena.pasan(timedelta(minutes=10))
    codigo = await escena.codigo(n)
    assert _codigo(await lupe.escribir_numero(telefono, viejo)) == RECURSO
    r = await lupe.escribir_codigo(codigo)
    assert (await lupe.escribir_numero(r.json()["telefono"]["id"], escena.numero(n))).is_success
    # Ya conectado no pide otro: así nadie lo desconecta sin querer.
    assert _codigo(await escena.pedir_codigo(n)) == NO_VALIDA and await escena.sigue(n)


async def test_un_android_a_medias_de_otra_cuenta_se_puede_activar(escena: Escena) -> None:
    """Ernesto empezó en ese navegador y no terminó; entra Lupe."""
    lupe, ernesto, n = escena.lupe, await escena.dueno(), Navegador.nuevo()
    await ernesto.activar(n)
    r = await lupe.activar(n)
    assert r.status_code == 201 and await ernesto.telefonos() == []
    # La confirmación de la prueba de Ernesto ya no conecta nada.
    de_ernesto, de_lupe = escena.push.a(n)
    await escena.acusar(de_ernesto)
    assert await lupe.estados() == ["espera_confirmacion"]
    await escena.acusar(de_lupe)
    assert await lupe.estados() == ["conectado"] and await ernesto.telefonos() == []


@pytest.mark.ac("AC-45.9")
async def test_tres_codigos_sin_escribir_por_red(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    borde.activar(monkeypatch)
    lupe = escena.lupe

    async def pide(ip: str) -> Response:
        return await escena.pedir_codigo(Navegador.nuevo("iphone"), ip)

    codigos = [(await pide("203.0.113.7")).json()["codigo"] for _ in range(3)]
    r = await pide("203.0.113.7")
    assert _codigo(r) == (409, "DEMASIADOS_CODIGOS")
    assert "otra conexión (wifi o datos)" in r.json()["error"]["mensaje"]
    assert (await pide("203.0.113.8")).status_code == 201  # la de al lado no paga
    # Uno escrito ya no espera, y uno vencido tampoco.
    assert (await lupe.escribir_codigo(codigos[0])).status_code == 200
    assert (await pide("203.0.113.7")).status_code == 201
    assert (await pide("203.0.113.7")).status_code == 409
    await escena.pasan(timedelta(minutes=10))
    assert (await pide("203.0.113.7")).status_code == 201


@pytest.mark.ac("AC-45.9")
async def test_veinte_codigos_sin_escribir_por_bloque_de_redes(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Una conexión de casa trae un `/48` entero: cambiar de red ahí dentro no da más."""
    borde.activar(monkeypatch)

    async def pide(ip: str) -> Response:
        return await escena.pedir_codigo(Navegador.nuevo("iphone"), ip)

    assert [(await pide(f"2001:db8:1:1::{i}")).status_code for i in range(4)] == [201] * 3 + [409]
    for red in range(2, 19):
        assert (await pide(f"2001:db8:1:{red:x}::1")).status_code == 201
    r = await pide("2001:db8:1:ffff::1")
    assert _codigo(r) == (409, "DEMASIADOS_CODIGOS")
    assert "otra conexión (wifi o datos)" in r.json()["error"]["mensaje"]
    assert (await pide("2001:db8:2:1::1")).status_code == 201


async def _llenan(escena: Escena, cuantos: int) -> None:
    """Códigos de `cuantos` bloques distintos, uno de cada uno."""
    ya = len(await escena.filas())
    await escena.s.execute(
        text(
            "INSERT INTO suscripcion_aviso (clase, destino, destino_huella, p256dh, auth, "
            "llave_huella, vence_en, codigo_huella, red_huella, bloque_huella) "
            "SELECT 'iphone', 'x', encode(sha256(('d' || i)::bytea), 'hex'), 'x', 'x', "
            "repeat('0', 64), now() + interval '5 min', encode(sha256(('c' || i)::bytea), 'hex'), "
            "h, h FROM (SELECT i, encode(sha256(('r' || i)::bytea), 'hex') AS h "
            "FROM generate_series(CAST(:de AS int), CAST(:a AS int)) AS i) AS t"
        ),
        {"de": ya + 1, "a": ya + cuantos},
    )
    await escena.s.commit()


@pytest.mark.ac("AC-45.9")
async def test_con_los_mil_llenos_todavia_entra_uno_por_bloque_que_no_tenga_ninguno(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    borde.activar(monkeypatch)

    async def pide(ip: str) -> Response:
        return await escena.pedir_codigo(Navegador.nuevo("iphone"), ip)

    await _llenan(escena, 998)
    # Mientras no estén llenos, el segundo del mismo bloque entra: con él son mil.
    assert (await pide("2001:db8:1:1::1")).status_code == 201
    assert (await pide("2001:db8:1:2::1")).status_code == 201
    r = await pide("2001:db8:1:3::1")
    assert _codigo(r) == (409, "DEMASIADOS_CODIGOS")
    assert (await pide("198.51.100.1")).status_code == 201
    assert (await pide("198.51.100.1")).status_code == 409
    # La reserva también tiene fin, y entonces cambiar de red no sirve de nada.
    await _llenan(escena, 998)
    assert (await pide("198.51.100.2")).status_code == 201
    r = await pide("198.51.100.3")
    assert _codigo(r) == (409, "DEMASIADOS_CODIGOS")
    assert "wifi" not in r.json()["error"]["mensaje"]
    # Lo ya conectado, y conectar un Android, siguen.
    await escena.lupe.android()


# ---------------------------------------------------------------------------------------------
# De quién es
# ---------------------------------------------------------------------------------------------


async def test_cinco_por_persona_y_el_sexto_se_rechaza(escena: Escena) -> None:
    lupe, otra = escena.lupe, await escena.dueno()
    n, espera = await lupe.iphone_que_espera_numero()
    pendiente = Navegador.nuevo("android")
    await lupe.activar(pendiente)
    conectados = [await lupe.android() for _ in range(5)]
    llegaron = len(escena.push.llegaron)
    assert _codigo(await lupe.activar(Navegador.nuevo())) == MUCHOS
    assert _codigo(await lupe.escribir_codigo("AAAA-AAAA")) == MUCHOS
    # Los que ya esperaban tampoco se cuelan.
    assert _codigo(await lupe.escribir_numero(espera, escena.numero(n))) == MUCHOS
    assert (await escena.acusar(escena.push.a(pendiente)[-1])).status_code == 204
    assert (await lupe.estados()).count("conectado") == 5
    assert len(escena.push.llegaron) == llegaron
    await otra.android()  # el tope es de cada persona
    await lupe.quitar(conectados[0][1])
    assert (await lupe.escribir_numero(espera, escena.numero(n))).status_code == 200


async def test_nadie_ve_ni_toca_los_telefonos_de_otra_persona(escena: Escena) -> None:
    """Ni otro dueño del mismo restaurante."""
    lupe = escena.lupe
    socio = await escena.otro_en(lupe.rid)
    n, telefono = await lupe.android()
    _, espera = await lupe.iphone_que_espera_numero()
    antes = len(escena.push.llegaron)
    assert await socio.telefonos() == []
    for t in (telefono, espera, str(uuid4())):
        assert _codigo(await socio.probar(t)) == RECURSO
        assert _codigo(await socio.quitar(t)) == RECURSO
        assert _codigo(await socio.escribir_numero(t, "47")) == RECURSO
    r = await socio.pide("POST", "/este", destino=n.destino)
    assert r.json() == {"conectado": False, "telefono_id": None}
    # Con la dirección de un teléfono ajeno, lo mismo que con una mala.
    ajena, mala = (
        await socio.activar(n),
        await socio.activar(Navegador("https://10.0.0.1/x", n.privada, n.auth)),
    )
    assert _codigo(ajena) == _codigo(mala) == NO_VALIDA
    assert ajena.json()["error"]["mensaje"] == mala.json()["error"]["mensaje"]
    assert len(escena.push.llegaron) == antes and await escena.sigue(n)


async def test_la_lista_no_ensena_la_direccion(escena: Escena) -> None:
    lupe = escena.lupe
    n, _ = await lupe.iphone()
    r = await lupe.pide("GET", "")
    assert set(r.json()["telefonos"][0]) == {
        "id",
        "clase",
        "estado",
        "conectado_en",
        "confirmado_en",
    }
    assert r.json()["maximo"] == 5
    assert r.json()["llave_publica"] == escena.mensajero.llave.publica
    for secreto in n.datos.values():
        assert secreto not in r.text


@pytest.mark.ac("AC-45.13")
async def test_el_aviso_de_comandas_va_solo_a_los_duenos_y_dice_solo_lo_suyo(
    escena: Escena,
) -> None:
    """Lo que llama la revisión; a qué hora, en `test_alertas.py`. Ernesto es gerente del mismo restaurante;
    Beto, dueño de otro."""
    lupe = escena.lupe
    socio, ernesto = await escena.otro_en(lupe.rid), await escena.otro_en(lupe.rid)
    beto = await escena.dueno()
    (a, _), (b, _), (c, _), (d, _) = (
        await lupe.android(),
        await socio.iphone(),
        await ernesto.android(),
        await beto.android(),
    )
    await escena.rol(ernesto, rol=RolOperador.gerente)
    assert await escena.le_llegan(lupe, a, b, c, d) == [True, True, False, False]
    aviso = escena.push.a(a)[-1]
    assert aviso["title"] == "3 comandas sin atender · La Ceiba"
    assert aviso["body"] == "La más antigua: mesa 7, desde las 21:04."
    assert aviso["navigate"].endswith("/admin/pedidos")
    assert set(aviso["data"]) == {"tipo", "restaurante_id", "acuse"}
    assert escena.push.llegaron[-1].cabeceras["ttl"] == "240"
    assert escena.push.llegaron[-1].cabeceras["urgency"] == "high"
    await escena.comandas(lupe, cuantas=1, mesa="Terraza 4")
    aviso_de_una = escena.push.a(a)[-1]
    assert aviso_de_una["title"] == "1 comanda sin atender · La Ceiba"
    assert aviso_de_una["body"] == "Mesa Terraza 4, desde las 21:04."
    assert aviso_de_una["tag"] == aviso["tag"]  # sustituye al anterior
    await escena.comandas(beto)
    assert escena.push.a(d)[-1]["tag"] != aviso["tag"]
    # La etiqueta viaja sin cifrar: no dice de quién es, y cabe.
    assert len(aviso["tag"]) == 32 and str(lupe.rid)[:8] not in aviso["tag"]


@pytest.mark.ac("AC-45.13")
@pytest.mark.parametrize(
    ("escrito", "sale"),
    [
        ("Tacos wa.me/5215512345678", "Tacos wa. me/•••"),
        ("Llama al 55 1234 5678", "Llama al •••"),
        ("Mariscos La Perla de Mazatlán y sus anexas", "Mariscos La Perla de Mazatlán y sus ane…"),
    ],
)
async def test_el_nombre_y_la_mesa_salen_cortos_sin_enlaces_ni_telefonos(
    escena: Escena, escrito: str, sale: str
) -> None:
    """Una prueba puede llegarle a quien nunca pidió nada: su código, mal escrito."""
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, nombre=escrito)
    n, _ = await lupe.android()
    await escena.comandas(lupe, cuantas=1, mesa=escrito)
    prueba, comandas = escena.push.a(n)
    assert prueba["title"] == f"Prueba · {sale}"
    assert comandas["title"] == f"1 comanda sin atender · {sale}"
    assert comandas["body"] == f"Mesa {sale}, desde las 21:04."


async def test_una_zona_que_python_no_conoce_no_deja_sin_avisos(escena: Escena) -> None:
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, zona_horaria="Mars/Base")
    n, _ = await lupe.android()
    assert await escena.le_llegan(lupe, n) == [True]
    assert escena.push.a(n)[-1]["body"].endswith("desde las 21:04.")


async def test_no_salen_mas_de_ocho_a_la_vez(escena: Escena) -> None:
    lupe = escena.lupe
    socio = await escena.otro_en(lupe.rid)
    for quien in (lupe, socio):
        for _ in range(5):
            await quien.android()
    dentro, mas, ocho = 0, 0, asyncio.Event()

    async def espera_a_los_demas(_: httpx.Request) -> None:
        nonlocal dentro, mas
        dentro += 1
        mas = max(mas, dentro)
        if dentro == 8:
            ocho.set()
        await ocho.wait()
        for _ in range(50):  # si cupiera otro, ya estaría aquí
            await asyncio.sleep(0)
        dentro -= 1

    escena.push.al_llegar = espera_a_los_demas
    async with asyncio.timeout(5):
        envios = await escena.comandas(lupe)
    assert len(envios) == 10 and mas == 8


@pytest.mark.ac("AC-45.22")
async def test_quien_deja_de_ser_dueno_no_recibe_nada_y_si_vuelve_recibe_otra_vez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.android()
    otro, _ = await lupe.iphone()

    async def nada() -> None:
        assert await escena.le_llegan(lupe, n, otro) == [False, False]
        antes = len(escena.push.llegaron)
        await telefonos_dueno.avisar_del_correo(
            escena.s, escena.mensajero, restaurante_id=lupe.rid, lo_cambio=lupe.usuario_id
        )
        assert (await lupe.probar(telefono)).status_code == 404
        assert len(escena.push.llegaron) == antes

    await escena.rol(lupe, activo=False)
    await nada()
    await escena.rol(lupe, activo=True, rol=RolOperador.gerente)
    await nada()
    await escena.rol(lupe, rol=RolOperador.propietario)
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, activo=False)
    await nada()
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, activo=True)
    assert await escena.le_llegan(lupe, n, otro) == [True, True]
    # Quién cuenta como dueño se lee al enviar.
    monkeypatch.setattr(permisos, "ROLES_DUENO", frozenset({RolOperador.gerente}))
    assert await escena.le_llegan(lupe, n, otro) == [False, False]


# ---------------------------------------------------------------------------------------------
# Quitar, y «¿sigo conectado?»
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.21", "AC-45.23")
async def test_quitar_uno_lo_calla_y_se_lo_dice(escena: Escena) -> None:
    lupe = escena.lupe
    (n, telefono), (otro, _) = await lupe.iphone(), await lupe.android()
    antes = len(escena.push.a(otro))
    assert (await lupe.quitar(telefono)).status_code == 204
    ultimo = escena.push.a(n)[-1]
    assert ultimo["title"] == "Este teléfono ya no recibe avisos"
    assert escena.push.llegaron[-1].cabeceras["ttl"] == "86400"
    assert ultimo["data"]["acuse"] is None
    assert len(escena.push.a(otro)) == antes
    assert not await escena.sigue(n)
    assert await escena.le_llegan(lupe, n, otro) == [False, True]
    assert _codigo(await lupe.quitar(telefono)) == RECURSO


async def test_a_uno_que_no_llego_a_conectarse_no_se_le_dice_nada(escena: Escena) -> None:
    lupe = escena.lupe
    _, telefono = await lupe.iphone_que_espera_numero()
    antes = len(escena.push.llegaron)
    assert (await lupe.quitar(telefono)).status_code == 204
    assert len(escena.push.llegaron) == antes and await lupe.telefonos() == []


@pytest.mark.ac("AC-45.21")
async def test_salir_y_entrar_con_otra_cuenta_callan_a_ese_telefono(escena: Escena) -> None:
    lupe, ernesto = escena.lupe, await escena.dueno()
    (n, _), (otro, _) = await lupe.android(), await lupe.android()
    assert (await lupe.pide("POST", "/salir", destino=n.destino)).status_code == 204
    assert await escena.le_llegan(lupe, n, otro) == [False, True]
    # Ernesto entra en el otro: el navegador manda su propia dirección con la cuenta de Ernesto.
    r = await ernesto.pide("POST", "/salir", destino=otro.destino)
    assert r.status_code == 204 and await escena.le_llegan(lupe, otro) == [False]
    # Una que no estaba contesta igual.
    for destino in (otro.destino, "lo que sea"):
        r = await ernesto.pide("POST", "/salir", destino=destino)
        assert r.status_code == 204 and r.content == b""
    r = await escena.sin_sesion("/salir", destino=otro.destino)
    assert r.status_code == 401


@pytest.mark.ac("AC-45.24")
async def test_preguntar_si_sigue_conectado_dice_si_o_no_y_no_cambia_nada(escena: Escena) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.android()
    [antes] = [(f.id, f.confirmada_en, f.conectada_en) for f in await escena.filas()]
    r = await lupe.pide("POST", "/este", destino=n.destino)
    assert r.json() == {"conectado": True, "telefono_id": telefono}
    assert await escena.sigue(n)
    for destino in (Navegador.nuevo().destino, "https://10.0.0.1/", "lo que sea"):
        r = await lupe.pide("POST", "/este", destino=destino)
        assert r.json() == {"conectado": False, "telefono_id": None}
        r = await escena.sin_sesion("/sigo", destino=destino)
        assert (r.status_code, r.json()) == (200, {"conectado": False})
    # Dejar de ser dueño no lo desconecta: si vuelve, recibe sin tocar nada.
    await escena.rol(lupe, activo=False)
    assert await escena.sigue(n)
    assert [(f.id, f.confirmada_en, f.conectada_en) for f in await escena.filas()] == [antes]


# ---------------------------------------------------------------------------------------------
# Los avisos sobre la cuenta (AC-45.23)
# ---------------------------------------------------------------------------------------------

SE_CONECTO = "Se conectó otro teléfono"


async def _titulos(escena: Escena, n: Navegador) -> list[str]:
    return [a["title"] for a in escena.push.a(n)]


@pytest.mark.ac("AC-45.23")
@pytest.mark.parametrize("clase", ["android", "iphone"])
async def test_conectar_uno_se_les_dice_a_los_otros_y_al_correo_comprobado(
    escena: Escena, clase: str
) -> None:
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    socio = await escena.otro_en(lupe.rid)
    (a, _), (b, _), (del_socio, _) = (
        await lupe.android(),
        await lupe.iphone(),
        await socio.android(),
    )
    escena.push.llegaron.clear()
    escena.resend.llegaron.clear()
    await escena.pasan(timedelta(days=1))
    nuevo, _ = await getattr(lupe, clase)()
    for n in (a, b):
        [aviso] = escena.push.a(n)
        assert aviso["title"] == SE_CONECTO and aviso["data"]["tipo"] == "cuenta"
    assert SE_CONECTO not in await _titulos(escena, nuevo)
    assert escena.push.a(del_socio) == []  # es de otra persona
    de_cuenta = [r for r in escena.push.llegaron if r.destino != nuevo.destino]
    assert {r.cabeceras["ttl"] for r in de_cuenta} == {"86400"}
    [correo] = escena.resend.llegaron
    assert correo.para == "caja@x.example"
    assert correo.cuerpo["subject"] == "Se conectó otro teléfono a tu cuenta de Carta"
    assert "«La Ceiba»" in correo.cuerpo["text"] and "://" not in correo.cuerpo["text"]


@pytest.mark.ac("AC-45.23")
async def test_repetir_el_numero_no_lo_dice_otra_vez(escena: Escena) -> None:
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    a, _ = await lupe.android()
    escena.resend.llegaron.clear()
    n, telefono = await lupe.iphone()
    for _ in range(3):
        assert (await lupe.escribir_numero(telefono, escena.numero(n))).status_code == 200
    assert (await _titulos(escena, a)).count(SE_CONECTO) == 1
    assert escena.resend.a() == ["caja@x.example"]


@pytest.mark.ac("AC-45.23")
async def test_cada_aviso_de_cuenta_lleva_su_etiqueta(escena: Escena) -> None:
    """Si no, el segundo borraría de la cola al primero: a quien estaba en el metro le llegaría uno solo."""
    lupe = escena.lupe
    a, _ = await lupe.android()
    await lupe.android()
    await lupe.android()
    await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}", json={"email": "z@x.example"}, headers=lupe.cabecera
    )
    await escena.comandas(lupe)
    etiquetas = [x["tag"] for x in escena.push.a(a)]
    assert len(etiquetas) == len(set(etiquetas)) == 5  # la de prueba, dos, el correo y las comandas


@pytest.mark.ac("AC-45.23")
async def test_un_correo_por_direccion_y_solo_a_los_comprobados(escena: Escena) -> None:
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))

    async def tambien_de(
        rol: RolOperador = RolOperador.propietario, sigue: bool = True, **valores: Any
    ) -> None:
        r = await fabricas.crear_restaurante(escena.s, nombre="Otro suyo", **valores)
        await escena.s.execute(
            text(
                "INSERT INTO operador_restaurante (restaurante_id, usuario_id, rol, activo) "
                "VALUES (:r, :u, :rol, :sigue)"
            ),
            {"r": r.id, "u": lupe.usuario_id, "rol": rol.value, "sigue": sigue},
        )
        await escena.s.commit()

    await tambien_de(**comprobado("Caja@x.example"))  # la misma
    await tambien_de(**comprobado("bar@x.example"))
    await tambien_de(email="sin-comprobar@x.example")
    await tambien_de(RolOperador.gerente, **comprobado("de-otro-dueno@x.example"))
    await tambien_de(sigue=False, **comprobado("ya-no-es-suyo@x.example"))
    await tambien_de(activo=False, **comprobado("cerrado@x.example"))
    await lupe.android()
    assert sorted(x.lower() for x in escena.resend.a()) == ["bar@x.example", "caja@x.example"]


@pytest.mark.ac("AC-45.23", "AC-45.7")
async def test_al_cuarto_en_24_horas_ya_no_sale_correo_y_se_conecta_igual(escena: Escena) -> None:
    lupe, otra = escena.lupe, await escena.dueno(**comprobado("otra@x.example"))
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    for _ in range(4):  # conectar y quitar sin parar
        _, telefono = await lupe.android()
        assert await lupe.estados() == ["conectado"]
        await lupe.quitar(telefono)
    assert escena.resend.a() == ["caja@x.example"] * 3
    await otra.android()
    assert escena.resend.a()[3:] == ["otra@x.example"]
    # Comprobar un correo gasta del mismo tope.
    r = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}",
        json={"email": "nuevo@x.example"},
        headers=cabecera_de(lupe.uid, correo="lupe@x.example"),
    )
    assert r.status_code == 200 and len(escena.resend.a()) == 4
    await escena.pasan(timedelta(days=1))
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    await lupe.android()
    assert escena.resend.a()[4:] == ["caja@x.example"]


@pytest.mark.ac("AC-45.23")
async def test_con_los_quince_de_todos_gastados_se_conecta_igual(escena: Escena) -> None:
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    base = {"motivo": "comprobacion", "huella": "h", "huella_buzon": "b"}
    escena.s.add_all([ComprobacionCorreo(restaurante_id=lupe.rid, **base) for _ in range(15)])
    await escena.s.commit()
    n, _ = await lupe.android()
    assert escena.resend.llegaron == [] and await escena.sigue(n)


@pytest.mark.ac("AC-45.23")
async def test_ese_correo_no_deja_sin_servir_un_enlace_pendiente(escena: Escena) -> None:
    """Lupe tiene dos restaurantes: en uno espera el botón y el otro tiene su correo comprobado."""
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    cabecera = cabecera_de(lupe.uid, correo="lupe@x.example")
    r = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}", json={"email": "nuevo@x.example"}, headers=cabecera
    )
    assert r.status_code == 200
    pase = escena.resend.llegaron[0].pase
    # Vuelve a quedar comprobado el de antes, y se conecta un teléfono a ese mismo restaurante.
    suyas = huellas("nuevo@x.example")
    assert suyas is not None
    await escena.cambia(
        Restaurante, Restaurante.id == lupe.rid, correo_comprobado_huella=suyas.exacta
    )
    await lupe.android()
    assert escena.resend.a() == ["nuevo@x.example"] * 2
    r = await escena.cliente.post(f"{ADMIN}/correo/ver", json={"pase": pase})
    assert r.json() == {"restaurante": "«La Ceiba»"}
    r = await escena.cliente.post(f"{ADMIN}/correo/aceptar", json={"pase": pase})
    assert r.status_code == 204


@pytest.mark.ac("AC-45.23")
@pytest.mark.parametrize(
    ("falla", "gasta"), [(contesta(500), 1), (colgado, 1), (contesta(422), 0), (contesta(401), 0)]
)
async def test_si_ese_correo_no_sale_se_conecta_igual_y_solo_gasta_si_quiza_salio(
    escena: Escena, falla: Any, gasta: int
) -> None:
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    escena.resend.fallas = [falla]
    n, _ = await lupe.android()
    assert await escena.sigue(n) and len(escena.resend.llegaron) == 1
    assert await escena.s.scalar(select(func.count()).select_from(ComprobacionCorreo)) == gasta


@pytest.mark.ac("AC-45.23")
async def test_sin_llave_de_correo_se_conecta_igual(escena: Escena) -> None:
    app.dependency_overrides[obtener_mandador] = lambda: Mandador(None)
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    n, _ = await lupe.android()
    assert await escena.sigue(n)
    assert await escena.s.scalar(select(func.count()).select_from(ComprobacionCorreo)) == 0


@pytest.mark.ac("AC-45.23")
async def test_si_cambia_el_correo_se_les_dice_a_todos_los_duenos(escena: Escena) -> None:
    lupe = escena.lupe
    socio, gerente = await escena.otro_en(lupe.rid), await escena.otro_en(lupe.rid)
    (a, _), (b, _), (c, _) = await lupe.android(), await socio.iphone(), await gerente.android()
    de_otro, _ = await (await escena.dueno()).android()
    await escena.rol(gerente, rol=RolOperador.gerente)
    escena.push.llegaron.clear()

    async def guardar(**cambios: Any) -> None:
        r = await escena.cliente.patch(
            f"{ADMIN}/restaurantes/{lupe.rid}", json=cambios, headers=lupe.cabecera
        )
        assert r.status_code == 200, r.text

    await guardar(email="nuevo@x.example")
    for n in (a, b):
        [aviso] = escena.push.a(n)
        assert aviso["title"] == "Cambió el correo de los avisos · La Ceiba"
        assert "nuevo@" not in str(aviso)
    assert escena.push.a(c) == [] and escena.push.a(de_otro) == []
    assert {r.cabeceras["ttl"] for r in escena.push.llegaron} == {"86400"}
    await guardar(email="nuevo@x.example", telefono="55 1234 5678")  # el mismo
    await guardar(nombre="La Ceiba Roja")
    assert len(escena.push.a(a)) == 1
    await guardar(email=None)
    assert len(escena.push.a(a)) == 2


@pytest.mark.ac("AC-45.23")
async def test_cambiarlo_sin_parar_deja_de_hacerlos_sonar_y_el_ultimo_lo_dice(
    escena: Escena,
) -> None:
    """Con una sesión robada: si el décimo no lo dijera, el siguiente cambio pasaría sin que nadie supiera."""
    lupe = escena.lupe
    socio, callado = await escena.otro_en(lupe.rid), await escena.dueno()
    en_otro = await escena.otro_restaurante(lupe, "El Mezquite")
    n, _ = await lupe.android()
    uno = "¿No fuiste tú? Revísalo en tu panel: Ajustes."
    ultimo = (
        "Cambió muchas veces. En la próxima hora no te avisaremos de otros cambios: "
        "revísalo en tu panel."
    )

    async def cambian(quien: Dueno, correo: str) -> list[str]:
        """Qué le llega a Lupe."""
        antes = len(escena.push.a(n))
        r = await escena.cliente.patch(
            f"{ADMIN}/restaurantes/{quien.rid}", json={"email": correo}, headers=quien.cabecera
        )
        assert r.status_code == 200 and r.json()["email"] == correo
        return [x["body"] for x in escena.push.a(n)[antes:]]

    dichos = [await cambian(lupe, f"c{i}@x.example") for i in range(11)]
    assert dichos == [[uno]] * 9 + [[ultimo], []]
    decimo = escena.push.a(n)[-1]
    assert decimo["title"] == "Cambió el correo de los avisos · La Ceiba"
    # Gastarlos en un restaurante no calla los de otro, ni los de otra persona en el mismo.
    assert await cambian(en_otro, "mezquite@x.example") == [uno]
    assert await cambian(socio, "del-socio@x.example") == [uno]
    # Ninguno de los que llegan después sustituye al que avisa que ya no se va a avisar.
    assert [x["tag"] for x in escena.push.a(n)].count(decimo["tag"]) == 1
    await escena.pasan(timedelta(hours=1))
    assert await cambian(lupe, "otra-vez@x.example") == [uno]
    # Sin nadie a quien decírselo no gasta nada.
    await cambian(callado, "nuevo@x.example")
    de_callado = select(func.count()).where(IntentoAviso.usuario_id == callado.usuario_id)
    assert await escena.s.scalar(de_callado) == 0


@pytest.mark.ac("AC-45.23")
async def test_si_rechazan_el_correo_se_les_dice_una_vez(escena: Escena) -> None:
    lupe = escena.lupe
    n, _ = await lupe.android()
    cabecera = cabecera_de(lupe.uid, correo="lupe@x.example")
    for correo in ("viejo@x.example", "nuevo@x.example"):
        await escena.cliente.patch(
            f"{ADMIN}/restaurantes/{lupe.rid}", json={"email": correo}, headers=cabecera
        )
    viejo, nuevo = (r.pase for r in escena.resend.llegaron)
    escena.push.llegaron.clear()
    # Uno que ya no es el suyo no se cuenta; el de ahora, una vez aunque lo toquen muchas.
    for pase in (viejo, nuevo, nuevo, nuevo):
        r = await escena.cliente.post(f"{ADMIN}/correo/rechazar", json={"pase": pase})
        assert r.status_code == 204
    [aviso] = escena.push.a(n)
    assert aviso["title"] == "Ya no escribimos al correo · La Ceiba"


async def test_un_fallo_al_avisar_no_cambia_lo_que_ya_quedo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def truena(*_: Any, **__: Any) -> None:
        raise RuntimeError("se cayó")

    lupe = escena.lupe
    monkeypatch.setattr(telefonos_dueno, "avisar_que_se_conecto", truena)
    n, _ = await lupe.android()
    assert await escena.sigue(n)
    assert "falló avisar que se conectó otro teléfono" in caplog.text


# ---------------------------------------------------------------------------------------------
# A dónde, y qué contesta el servicio
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.25")
@pytest.mark.parametrize(
    "destino",
    [
        "https://10.0.0.1/x",
        "http://fcm.googleapis.com/fcm/send/x",
        "https://malopush.apple.com/x",
        "https://fcm.googleapis.com:8443/x",
        "https://fcm.googleapis.com@10.0.0.1/x",
        "https://postgres.railway.internal/x",
    ],
)
async def test_una_direccion_de_otro_sitio_se_rechaza_y_no_se_llama_a_nadie(
    escena: Escena, destino: str
) -> None:
    lupe, bueno = escena.lupe, Navegador.nuevo("iphone")
    malo = Navegador(destino, bueno.privada, bueno.auth)
    assert _codigo(await lupe.activar(malo)) == NO_VALIDA
    assert _codigo(await escena.pedir_codigo(malo)) == NO_VALIDA
    assert escena.push.llegaron == [] and await escena.filas() == []


@pytest.mark.ac("AC-45.25")
async def test_cada_clase_de_telefono_entra_por_su_camino(escena: Escena) -> None:
    """Un Mac con Safari no se activa desde el panel, y un Chrome no pide código."""
    assert _codigo(await escena.lupe.activar(Navegador.nuevo("iphone"))) == NO_VALIDA
    for clase in ("android", "firefox"):
        assert _codigo(await escena.pedir_codigo(Navegador.nuevo(clase))) == NO_VALIDA
    assert (await escena.lupe.activar(Navegador.nuevo("firefox"))).status_code == 201


@pytest.mark.ac("AC-45.25")
async def test_si_la_fila_guardara_otra_direccion_tampoco_se_llama(escena: Escena) -> None:
    lupe = escena.lupe
    (n, telefono), (otro, _) = await lupe.android(), await lupe.android()
    await escena.cambia(
        SuscripcionAviso, SuscripcionAviso.id == UUID(telefono), destino="https://10.0.0.1/x"
    )
    assert await escena.le_llegan(lupe, n, otro) == [False, True]
    assert "https://10.0.0.1/x" not in [r.destino for r in escena.push.llegaron]
    assert (await lupe.probar(telefono)).json()["salio"] == "no"
    assert len(await lupe.telefonos()) == 2  # no se borra


@pytest.mark.ac("AC-45.26")
async def test_el_fallo_de_uno_no_toca_a_los_demas_y_solo_se_borra_el_que_ya_no_existe(
    escena: Escena,
) -> None:
    lupe = escena.lupe
    iphone, _ = await lupe.iphone()
    androides = [(await lupe.android())[0] for _ in range(4)]
    escena.push.contesta = {
        iphone.destino: con_estado(404),  # en Apple, un error de Carta
        androides[0].destino: con_estado(403),
        androides[1].destino: sin_respuesta,
        androides[2].destino: con_estado(410),
    }
    envios = await escena.comandas(lupe)
    assert sorted(e.resultado.que for e in envios) == [
        "quiza",
        "rechazado",
        "rechazado",
        "salio",
        "ya_no_existe",
    ]
    assert [await escena.sigue(n) for n in (iphone, *androides)] == [True, True, True, False, True]
    escena.push.contesta.clear()
    assert await escena.le_llegan(lupe, iphone, *androides) == [True, True, True, False, True]


# ---------------------------------------------------------------------------------------------
# El acuse
# ---------------------------------------------------------------------------------------------


async def test_el_acuse_de_las_comandas_dice_cual_restaurante_y_hasta_cuando(
    escena: Escena,
) -> None:
    """Lo que T-4.61 necesita para marcarlas. Aquí no marca nada."""
    lupe = escena.lupe
    n, telefono = await lupe.android()
    revisada = datetime.now(UTC) - timedelta(seconds=30)
    await escena.comandas(lupe, revisada_en=revisada)
    acuse = escena.push.a(n)[-1]["data"]["acuse"]
    dicho = await telefonos_dueno.confirmar(escena.s, escena.mensajero.llave, acuse)
    assert dicho is not None
    assert dicho.acuse == Acuse(UUID(telefono), lupe.rid, Tipo.COMANDAS, revisada)
    assert (dicho.usuario_id, dicho.se_conecto) == (lupe.usuario_id, False)


async def test_un_acuse_que_no_vale_contesta_lo_mismo_y_no_cambia_nada(escena: Escena) -> None:
    lupe, otra = escena.lupe, await escena.dueno()
    n, telefono = await lupe.android()
    quitado, id_quitado = await lupe.android()
    await escena.comandas(lupe)
    bueno = escena.push.a(n)[-1]["data"]["acuse"]
    del_quitado = escena.push.a(quitado)[-1]["data"]["acuse"]
    await lupe.quitar(id_quitado)

    def firmado(**k: Any) -> str:
        base: dict[str, Any] = {
            "telefono_id": UUID(telefono),
            "restaurante_id": lupe.rid,
            "tipo": Tipo.COMANDAS,
            "revisada_en": datetime.now(UTC),
        }
        return telefonos_dueno.firmar_acuse(Acuse(**(base | k)))

    contenido = jwt.decode(bueno, options={"verify_signature": False})
    malos = [
        "x",
        bueno[:-2] + ("AA" if bueno[-2:] != "AA" else "BB"),
        jwt.encode(contenido, settings.SECRET_KEY, algorithm="HS256"),  # firmado para otra cosa
        jwt.encode(contenido, "", algorithm="none"),
        del_quitado,
        firmado(revisada_en=datetime.now(UTC) - timedelta(minutes=10, seconds=1)),
        firmado(restaurante_id=otra.rid),  # no es dueña de ése
        firmado(telefono_id=uuid4()),
    ]
    await escena.cambia(SuscripcionAviso, confirmada_en=None)
    for malo in malos:
        assert await telefonos_dueno.confirmar(escena.s, escena.mensajero.llave, malo) is None
        r = await escena.sin_sesion("/acuse", acuse=malo)
        assert (r.status_code, r.content) == (204, b"")
    assert [f.confirmada_en for f in await escena.filas()] == [None]
    r = await escena.sin_sesion("/acuse", acuse=bueno)
    assert (r.status_code, r.content) == (204, b"")
    assert (await escena.filas())[0].confirmada_en is not None
    await escena.rol(lupe, activo=False)
    assert await telefonos_dueno.confirmar(escena.s, escena.mensajero.llave, bueno) is None


@pytest.mark.ac("AC-45.29")
async def test_un_acuse_despues_de_cambiar_la_llave_no_cuenta(escena: Escena) -> None:
    """Ese teléfono ya no recibe: lo que diga no calla ninguna comanda."""
    lupe, antes = escena.lupe, escena.mensajero
    n, _ = await lupe.android()
    await escena.comandas(lupe)
    acuse = escena.push.a(n)[-1]["data"]["acuse"]
    await escena.cambia(SuscripcionAviso, confirmada_en=None)
    otra = escena.push.mensajero(llave_nueva())
    escena.usar(otra)
    assert await telefonos_dueno.confirmar(escena.s, otra.llave, acuse) is None
    assert (await escena.sin_sesion("/acuse", acuse=acuse)).status_code == 204
    assert (await escena.filas())[0].confirmada_en is None
    assert await telefonos_dueno.confirmar(escena.s, antes.llave, acuse) is not None


async def test_el_acuse_de_un_aviso_de_comandas_no_conecta_a_nadie(escena: Escena) -> None:
    lupe = escena.lupe
    r = await lupe.activar(Navegador.nuevo())
    acuse = telefonos_dueno.firmar_acuse(
        Acuse(UUID(r.json()["telefono"]["id"]), lupe.rid, Tipo.COMANDAS, datetime.now(UTC))
    )
    assert (await escena.sin_sesion("/acuse", acuse=acuse)).status_code == 204
    assert await lupe.estados() == ["espera_confirmacion"]


# ---------------------------------------------------------------------------------------------
# Con otra llave, y sin ninguna
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.29")
async def test_con_otra_llave_los_de_antes_no_se_intentan_y_con_la_misma_vuelven(
    escena: Escena,
) -> None:
    lupe, antes = escena.lupe, escena.mensajero
    (n, telefono), (otro, _) = await lupe.android(), await lupe.iphone()
    escena.usar(escena.push.mensajero(llave_nueva()))
    assert await escena.le_llegan(lupe, n, otro) == [False, False]
    assert await lupe.estados() == ["ya_no_recibe", "ya_no_recibe"]
    assert not await escena.sigue(n) and _codigo(await lupe.probar(telefono)) == RECURSO
    escena.usar(antes)
    assert await escena.le_llegan(lupe, n, otro) == [True, True]
    # Activar con la nueva quita los que ya no sirven, y no cuentan para el tope.
    for _ in range(3):
        await lupe.android()
    escena.usar(escena.push.mensajero(llave_nueva()))
    nuevo, _ = await lupe.android()
    assert await lupe.estados() == ["conectado"]
    assert await escena.le_llegan(lupe, n, nuevo) == [False, True]


@pytest.mark.ac("AC-45.29", "AC-45.10")
async def test_un_codigo_pedido_con_la_llave_anterior_no_sirve(escena: Escena) -> None:
    """Su suscripción es para esa llave: nunca le llegaría nada."""
    lupe, antes = escena.lupe, escena.mensajero
    n = Navegador.nuevo("iphone")
    codigo = await escena.codigo(n)
    escena.usar(escena.push.mensajero(llave_nueva()))
    assert _codigo(await lupe.escribir_codigo(codigo)) == CODIGO_MALO
    assert escena.push.a(n) == [] and await lupe.telefonos() == []
    escena.usar(antes)
    assert (await lupe.escribir_codigo(codigo)).status_code == 200


async def test_sin_la_llave_no_se_conecta_ni_se_envia_y_todas_contestan_lo_mismo(
    escena: Escena,
) -> None:
    lupe = escena.lupe
    n, telefono = await lupe.android()
    escena.usar(None)
    nuevo, iphone = Navegador.nuevo(), Navegador.nuevo("iphone")
    cuantos = await escena.s.scalar(select(func.count()).select_from(IntentoAviso))
    respuestas = [
        await lupe.activar(nuevo),
        await lupe.escribir_codigo("AAAA-AAAA"),
        await lupe.escribir_numero(telefono, "47"),
        await lupe.probar(telefono),
        await lupe.pide("POST", "/este", destino=n.destino),
        await escena.cliente.get(f"{AVISOS}/llave"),
        await escena.pedir_codigo(iphone),
        await escena.sin_sesion("/sigo", destino=n.destino),
        await escena.sin_sesion("/acuse", acuse="x"),
    ]
    assert {(_codigo(r), r.json()["error"]["mensaje"]) for r in respuestas} == {
        (APAGADO, "Por ahora Carta no manda avisos al teléfono.")
    }
    assert len(await escena.filas()) == 1
    assert await escena.s.scalar(select(func.count()).select_from(IntentoAviso)) == cuantos
    # Lo demás sigue: cambiar el correo no necesita los avisos.
    r = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}", json={"email": "z@x.example"}, headers=lupe.cabecera
    )
    assert r.status_code == 200
    escena.usar(escena.mensajero)
    assert await escena.sigue(n)


@pytest.mark.ac("AC-45.21")
async def test_sin_la_llave_se_pueden_ver_quitar_y_salir_y_al_volver_no_suenan(
    escena: Escena,
) -> None:
    lupe, otra = escena.lupe, await escena.dueno()
    (queda, _), (quitado, id_quitado), (sale, _) = (
        await lupe.android(),
        await lupe.iphone(),
        await lupe.android(),
    )
    antes = len(escena.push.llegaron)
    escena.usar(None)
    r = await lupe.pide("GET", "")
    assert r.status_code == 200 and r.json()["llave_publica"] is None
    assert [t["estado"] for t in r.json()["telefonos"]] == ["conectado"] * 3
    assert _codigo(await otra.quitar(id_quitado)) == RECURSO
    assert (await lupe.quitar(id_quitado)).status_code == 204
    assert (await lupe.pide("POST", "/salir", destino=sale.destino)).status_code == 204
    assert len(await lupe.telefonos()) == 1 and len(escena.push.llegaron) == antes
    escena.usar(escena.mensajero)
    assert await escena.le_llegan(lupe, queda, quitado, sale) == [True, False, False]


def test_el_mensajero_del_proceso_sale_de_la_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    from pydantic import SecretStr

    from tests.push_pruebas import valor_de_llave

    monkeypatch.setattr(telefonos_dueno, "_mensajero", None)
    monkeypatch.setattr(settings, "AVISOS_LLAVE", None)
    assert obtener_mensajero() is None
    monkeypatch.setattr(settings, "AVISOS_LLAVE", SecretStr(valor_de_llave()))
    mensajero = obtener_mensajero()
    assert mensajero is not None and mensajero is obtener_mensajero()
    assert mensajero._contacto == f"https://{settings.DOMINIO_PANEL}"
    monkeypatch.setattr(telefonos_dueno, "_mensajero", None)


# ---------------------------------------------------------------------------------------------
# Quién puede llamar a lo que no lleva sesión
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("cabeceras", "pasa"),
    [
        ({}, True),
        ({"Sec-Fetch-Site": "same-origin", "Origin": "http://panel.localhost"}, True),
        ({"Origin": f"https://{settings.DOMINIO_PANEL}"}, True),
        ({"Origin": "http://localhost"}, False),  # la carta
        ({"Origin": f"https://{settings.DOMINIO}"}, False),
        ({"Origin": "https://malo.example"}, False),
        ({"Origin": "null"}, False),
        ({"Sec-Fetch-Site": "same-site"}, False),
        ({"Sec-Fetch-Site": "cross-site"}, False),
        ({"Sec-Fetch-Site": "none"}, False),
    ],
)
async def test_solo_desde_la_direccion_del_panel(
    escena: Escena, cabeceras: dict[str, str], pasa: bool
) -> None:
    n = Navegador.nuevo("iphone")
    for ruta, cuerpo in (
        ("codigo", n.datos),
        ("sigo", {"destino": n.destino}),
        ("acuse", {"acuse": "x"}),
    ):
        r = await escena.cliente.post(f"{AVISOS}/{ruta}", json=cuerpo, headers=cabeceras)
        if pasa:
            assert r.status_code in (200, 201, 204), r.text
        else:
            assert _codigo(r) == (403, "ORIGEN_NO_PERMITIDO")
    assert len(await escena.filas()) == (1 if pasa else 0)


async def test_lo_que_no_lleva_sesion_cuenta_en_el_limite_por_ip(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.admin import limites
    from app.api.publico.limites import VentanaMovil

    monkeypatch.setattr(limites, "por_ip", VentanaMovil(3))
    for ruta, cuerpo in (("sigo", {"destino": "x"}), ("acuse", {"acuse": "x"}), ("sigo", {})):
        r = await escena.cliente.post(f"{AVISOS}/{ruta}", json=cuerpo)
        assert r.status_code != 429
    r = await escena.pedir_codigo(Navegador.nuevo("iphone"))
    assert _codigo(r) == (429, "DEMASIADAS_PETICIONES")


# ---------------------------------------------------------------------------------------------
# La purga
# ---------------------------------------------------------------------------------------------


async def test_la_purga_quita_lo_que_no_se_conecto_y_deja_lo_conectado(
    escena: Escena, fabrica_sesion: async_sessionmaker[AsyncSession]
) -> None:
    lupe = escena.lupe
    n, _ = await lupe.android()
    await escena.codigo(Navegador.nuevo("iphone"))
    await lupe.iphone_que_espera_numero()
    await lupe.activar(Navegador.nuevo())
    trabajo = TrabajoPeriodico(fabrica_sesion, lote=1)
    await trabajo.ciclo()
    assert len(await escena.filas()) == 4
    await escena.pasan(timedelta(minutes=10))
    await trabajo.ciclo()
    assert [f.destino for f in await escena.filas()] == [n.destino]
    contar = select(func.count()).select_from(IntentoAviso)
    assert await escena.s.scalar(contar) == 4
    await escena.pasan(timedelta(days=1))
    await trabajo.ciclo()
    assert await escena.s.scalar(contar) == 0


async def test_el_correo_de_otro_telefono_se_purga_aunque_la_direccion_siga_comprobada(
    escena: Escena, fabrica_sesion: async_sessionmaker[AsyncSession]
) -> None:
    """El de comprobar se queda, porque su enlace todavía sirve para decir que no. Éste no lleva enlace."""
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    await lupe.android()
    await escena.pasan(timedelta(days=91))
    await TrabajoPeriodico(fabrica_sesion).ciclo()
    assert await escena.s.scalar(select(func.count()).select_from(ComprobacionCorreo)) == 0


# ---------------------------------------------------------------------------------------------
# Nadie espera al servicio con algo en la mano
# ---------------------------------------------------------------------------------------------


async def test_mientras_se_envia_no_hay_ninguna_transaccion_abierta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Todo envío, también los de después de contestar, y el correo."""
    from app.db import get_db_session

    abiertas: list[AsyncSession] = [escena.s]
    de_siempre = app.dependency_overrides[get_db_session]

    async def anotada() -> AsyncIterator[AsyncSession]:
        async for s in de_siempre():
            abiertas.append(s)
            yield s

    vistas: list[bool] = []
    al_mandar_correo: list[bool] = []

    async def mira(_: httpx.Request) -> None:
        vistas.append(any(s.in_transaction() for s in abiertas))

    def mira_el_correo(_: httpx.Request) -> httpx.Response:
        al_mandar_correo.append(any(s.in_transaction() for s in abiertas))
        return httpx.Response(200, json={"id": "1"})

    monkeypatch.setitem(app.dependency_overrides, get_db_session, anotada)
    escena.push.al_llegar = mira
    escena.resend.fallas = [mira_el_correo] * 9
    lupe = escena.lupe
    await escena.cambia(Restaurante, Restaurante.id == lupe.rid, **comprobado("caja@x.example"))
    _, telefono = await lupe.android()
    await lupe.iphone()
    await lupe.probar(telefono)
    await escena.s.commit()
    await escena.comandas(lupe)
    await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}", json={"email": "z@x.example"}, headers=lupe.cabecera
    )
    await lupe.quitar(telefono)
    assert len(vistas) == len(escena.push.llegaron) >= 9 and not any(vistas)
    assert len(al_mandar_correo) == len(escena.resend.llegaron) >= 2 and not any(al_mandar_correo)
