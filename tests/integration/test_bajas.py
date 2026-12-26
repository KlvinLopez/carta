"""T-4.47 · dar de baja un restaurante, volver a abrirlo y descargar su carta (US-44, ADR-024).

Lo que pasa a la vez que una baja está en `test_bajas_carreras.py`; todas las rutas con un restaurante
apagado, en `test_aislamiento.py`; y lo que ve una versión anterior, en `test_rollback_v010.py`.
"""

from __future__ import annotations

import csv
import io
import logging
import re
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
import sentry_sdk
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import observabilidad
from app.core.config import Settings, settings
from app.core.errores import sqlstate_de
from app.db import database
from app.db.models import (
    AparatoPersonal,
    BajaRestaurante,
    EstadoImportacion,
    Mesa,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    SesionGrupal,
    Usuario,
)
from app.main import app
from app.services import alertas, aviso_de_baja, avisos, bajas
from app.services import sesion as servicio_sesion
from app.services.alertas import Culpa, ErrorCorreo
from app.services.assets import AlmacenLocal
from app.services.aviso_de_baja import AvisadorDeBajas, obtener_avisador
from app.services.carta_csv import ENCABEZADO, celda, nombre_de_archivo
from app.services.importacion_menu import Extraccion
from app.services.procesador import Procesador
from scripts import seed, sembrar_carga
from tests import fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, con_cookie_aparato
from tests.auth_pruebas import cabecera_de
from tests.bd_pruebas import RAIZ
from tests.ciclo_pruebas import mesa_con_ronda
from tests.correo_pruebas import comprobado
from tests.huella_pruebas import huella
from tests.invitado_pruebas import P, entrar
from tests.personal_pruebas import cabecera_de as cabecera_personal
from tests.unit.test_observabilidad import TransporteEnMemoria

ADMIN = "/api/v1/admin"
OP = "/api/v1/op"
CUENTA = "lupe.cuenta@correo.example"
DEL_RESTAURANTE = "hola@laceiba.example"
OPERACION = "operacion@carta.example"
DIRECCION = re.compile(r"[\w.+-]+@[\w-]+\.\w+")


@dataclass
class Correo:
    """Un proveedor en memoria. `fallas` son las de los siguientes envíos, en orden."""

    enviados: list[tuple[str, str, str]] = field(default_factory=list)
    claves: list[str] = field(default_factory=list)
    fallas: list[Exception] = field(default_factory=list)

    async def enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
        self.claves.append(clave)
        if self.fallas:
            raise self.fallas.pop(0)
        self.enviados.append((para, asunto, texto))

    def a(self) -> list[str]:
        return [para for para, _, _ in self.enviados]


@dataclass
class Escena:
    cliente: AsyncClient
    s: AsyncSession
    rid: UUID
    slug: str
    lupe: Usuario
    mesa: Mesa
    platillo_id: UUID
    correo: Correo
    avisador: AvisadorDeBajas
    pausas: list[float]

    def cabecera(self, **k: Any) -> dict[str, str]:
        return cabecera_de(self.lupe.firebase_uid, **{"correo": CUENTA, **k})

    async def baja(self, nombre: str = "La Ceiba", **k: Any) -> Response:
        respuesta = await self.cliente.post(
            f"{ADMIN}/restaurantes/{self.rid}/baja",
            json={"nombre": nombre},
            headers=k.pop("headers", None) or self.cabecera(**k),
        )
        await self.avisador.esperar()
        return respuesta

    async def dada(self) -> str:
        respuesta = await self.baja()
        assert respuesta.status_code == 200, respuesta.text
        return str(respuesta.json()["id"])

    async def reabrir(self, baja_id: str, **k: Any) -> Response:
        return await self.cliente.post(
            f"{ADMIN}/bajas/{baja_id}/reabrir", headers=k.pop("headers", None) or self.cabecera(**k)
        )

    async def lista(self) -> list[dict[str, Any]]:
        respuesta = await self.cliente.get(f"{ADMIN}/bajas", headers=self.cabecera())
        assert respuesta.status_code == 200, respuesta.text
        return list(respuesta.json()["bajas"])

    async def activo(self) -> bool:
        return bool(
            await self.s.scalar(select(Restaurante.activo).where(Restaurante.id == self.rid))
        )

    async def cuantas(self) -> int:
        return int(await self.s.scalar(select(func.count()).select_from(BajaRestaurante)) or 0)

    async def hace(self, **cuanto: float) -> None:
        """Como si la última vez que se volvió a abrir fuera de hace `cuanto`."""
        antes = func.now() - timedelta(**cuanto)
        await self.s.execute(
            update(BajaRestaurante).values(pedida_en=antes - timedelta(days=9), deshecha_en=antes)
        )
        await self.s.commit()


@pytest.fixture
async def escena(cliente: AsyncClient, sesion: AsyncSession) -> AsyncIterator[Escena]:
    restaurante = await fabricas.crear_restaurante(
        sesion, nombre="La Ceiba", **comprobado(DEL_RESTAURANTE)
    )
    lupe = await fabricas.crear_usuario(sesion)
    await fabricas.crear_operador(sesion, restaurante, lupe)
    categoria = await fabricas.crear_categoria(sesion, restaurante)
    platillo = await fabricas.crear_platillo(sesion, restaurante, categoria)
    mesa = await fabricas.crear_mesa(sesion, restaurante, numero=3)
    correo, pausas = Correo(), []

    async def dormir(segundos: float) -> None:
        pausas.append(segundos)

    avisador = AvisadorDeBajas(correo, OPERACION, dormir=dormir)
    app.dependency_overrides[obtener_avisador] = lambda: avisador
    try:
        yield Escena(
            cliente,
            sesion,
            restaurante.id,
            restaurante.slug,
            lupe,
            mesa,
            platillo.id,
            correo,
            avisador,
            pausas,
        )
    finally:
        await avisador.esperar()
        app.dependency_overrides.pop(obtener_avisador, None)


def _error(respuesta: Response) -> tuple[int, str]:
    return respuesta.status_code, respuesta.json()["error"]["codigo"]


NO_EXISTE = (404, "RECURSO_NO_ENCONTRADO")


# ---------------------------------------------------------------------------
# AC-44.1: se apaga en el momento
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.1")
async def test_al_dar_la_baja_dejan_de_atenderse_los_comensales_el_personal_y_el_panel(
    escena: Escena,
) -> None:
    e = escena
    codigo = e.mesa.codigo_publico
    restaurante = await e.s.get_one(Restaurante, e.rid)
    marisol = await fabricas.crear_personal(e.s, restaurante)
    de_marisol = await cabecera_personal(e.s, marisol)
    abiertas = [
        await e.cliente.get(f"{P}/menu/{e.slug}"),  # y queda en la memoria del menú
        await e.cliente.post(f"{P}/mesa/ver", json={"codigo_mesa": codigo}),
        await e.cliente.get(f"{OP}/mesas", headers=de_marisol),
        await e.cliente.get(f"{ADMIN}/restaurantes/{e.rid}", headers=e.cabecera()),
    ]
    assert [r.status_code for r in abiertas] == [200] * 4, [r.text for r in abiertas]

    respuesta = await e.baja()
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    assert set(cuerpo) == {"id", "restaurante_id", "nombre", "pedida_en", "deshecha_en"}
    assert (cuerpo["restaurante_id"], cuerpo["nombre"]) == (str(e.rid), "La Ceiba")
    assert cuerpo["deshecha_en"] is None

    menu_ = await e.cliente.get(f"{P}/menu/{e.slug}")
    ver = await e.cliente.post(f"{P}/mesa/ver", json={"codigo_mesa": codigo})
    assert menu_.status_code == 404 and menu_.headers["cache-control"] == "no-store"
    assert _error(ver) == (404, "MESA_NO_ENCONTRADA")
    assert _error((await entrar(e.cliente, codigo))[0]) == (404, "MESA_NO_ENCONTRADA")
    assert (await e.cliente.get(f"{P}/platillos/{e.platillo_id}")).status_code == 404
    piso = await e.cliente.get(f"{OP}/mesas", headers=de_marisol)
    assert _error(piso) == (403, "APARATO_NO_AUTORIZADO")
    assert "baja" not in piso.text  # Marisol no se entera de que se dio de baja (AC-44.9)
    suyos = await e.cliente.get(f"{ADMIN}/restaurantes", headers=e.cabecera())
    assert suyos.status_code == 200 and str(e.rid) not in suyos.text
    ajustes = await e.cliente.get(f"{ADMIN}/restaurantes/{e.rid}", headers=e.cabecera())
    assert _error(ajustes) == NO_EXISTE


@pytest.mark.ac("AC-44.2")
async def test_quien_seguia_sentado_donde_carta_suspendio_puede_sentarse_en_otro_restaurante(
    escena: Escena,
) -> None:
    """Su mesa sigue abierta en la base hasta el siguiente paso del trabajo periódico, pero ya no es una mesa:
    con el restaurante abierto, «ya estás en la mesa N»."""
    e = escena
    vecino = await fabricas.crear_mesa(e.s, await fabricas.crear_restaurante(e.s))
    _, pase = await entrar(e.cliente, e.mesa.codigo_publico)
    assert _error((await entrar(e.cliente, vecino.codigo_publico, pase))[0]) == (
        409,
        "YA_EN_OTRA_MESA",
    )
    await _a_mano(e, "suspender")
    respuesta, _ = await entrar(e.cliente, vecino.codigo_publico, pase)
    assert respuesta.status_code == 200, respuesta.text


@pytest.mark.ac("AC-44.1")
async def test_la_baja_vacia_lo_que_este_worker_recordaba_del_piso(escena: Escena) -> None:
    """Con la memoria del piso viva y llena, como en producción. El aviso del disparador también la vacía,
    pero llega después: quien pregunta en medio vería el restaurante abierto."""
    marisol = await fabricas.crear_personal(
        escena.s, await escena.s.get_one(Restaurante, escena.rid)
    )
    avisos.memoria_piso.vida = (
        servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    )  # `conftest` la quita
    piso = await escena.cliente.get(
        f"{OP}/mesas", headers=await cabecera_personal(escena.s, marisol)
    )
    assert piso.status_code == 200, piso.text
    assert avisos.memoria_piso.obtener(escena.rid) is not None
    await escena.dada()
    assert avisos.memoria_piso.obtener(escena.rid) is None


@pytest.mark.ac("AC-44.1", "AC-44.7")
async def test_repetir_la_baja_devuelve_la_misma_sin_pedir_nada_y_sin_otro_correo(
    escena: Escena,
) -> None:
    primera = await escena.baja()
    correos = len(escena.correo.enviados)
    # Ni entrar otra vez ni el nombre: ya está hecho, y contestar que no confundiría.
    segunda = await escena.baja("otro nombre", hace=timedelta(days=3))
    assert (segunda.status_code, segunda.json()) == (200, primera.json())
    assert (await escena.cuantas(), len(escena.correo.enviados)) == (1, correos)


# ---------------------------------------------------------------------------
# AC-44.2: sólo el propietario
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("quien", ["gerente", "propietario-retirado", "dueno-de-otro", "nadie"])
@pytest.mark.ac("AC-44.2", "AC-44.9")
async def test_a_quien_no_es_propietario_le_contesta_como_si_no_existiera(
    escena: Escena, quien: str
) -> None:
    e = escena
    restaurante = await e.s.get_one(Restaurante, e.rid)
    otro = await fabricas.crear_usuario(e.s)
    if quien == "gerente":
        await fabricas.crear_operador(e.s, restaurante, otro, rol=RolOperador.gerente)
    elif quien == "propietario-retirado":
        await fabricas.crear_operador(e.s, restaurante, otro, activo=False)
    elif quien == "dueno-de-otro":
        await fabricas.crear_operador(e.s, await fabricas.crear_restaurante(e.s), otro)
    suya = cabecera_de(otro.firebase_uid)

    def sin_id(r: Response) -> tuple[int, Any]:
        cuerpo = r.json()
        cuerpo["error"].pop("request_id", None)
        return r.status_code, cuerpo

    async def probar(baja_id: str) -> None:
        nadie = uuid4()
        rutas = [
            ("POST", "restaurantes/{}/baja", e.rid),
            ("GET", "restaurantes/{}/carta.csv", e.rid),
            ("POST", "bajas/{}/reabrir", baja_id),
            ("GET", "bajas/{}/carta.csv", baja_id),
        ]
        for metodo, ruta, suyo in rutas:
            cuerpo = {"nombre": "La Ceiba"} if ruta.endswith("/baja") else None
            pedidas = [
                await e.cliente.request(
                    metodo, f"{ADMIN}/{ruta.format(id_)}", headers=suya, json=cuerpo
                )
                for id_ in (suyo, nadie)
            ]
            assert sin_id(pedidas[0]) == sin_id(pedidas[1]), ruta
            assert _error(pedidas[0]) == NO_EXISTE, ruta
        lista = await e.cliente.get(f"{ADMIN}/bajas", headers=suya)
        assert (lista.status_code, lista.json()) == (200, {"bajas": []})

    antes = await huella(e.s, sin={"usuario"})
    await probar(str(uuid4()))
    assert await huella(e.s, sin={"usuario"}) == antes
    baja_id = await e.dada()
    antes = await huella(e.s, sin={"usuario"})
    await probar(baja_id)
    assert await huella(e.s, sin={"usuario"}) == antes
    assert not await e.activo()


async def test_sin_token_es_401(escena: Escena) -> None:
    for metodo, ruta in (
        ("POST", f"restaurantes/{escena.rid}/baja"),
        ("GET", "bajas"),
        ("POST", f"bajas/{uuid4()}/reabrir"),
        ("GET", f"restaurantes/{escena.rid}/carta.csv"),
        ("GET", f"bajas/{uuid4()}/carta.csv"),
    ):
        respuesta = await escena.cliente.request(metodo, f"{ADMIN}/{ruta}")
        assert respuesta.status_code == 401, ruta


# ---------------------------------------------------------------------------
# AC-44.3 a AC-44.5 y AC-44.11: lo que la detiene
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.3")
async def test_quien_entro_hace_mas_de_cinco_minutos_tiene_que_entrar_otra_vez(
    escena: Escena,
) -> None:
    """403 y no 401: el panel cierra la sesión con un 401 (AC-44.3, «sin sacarla del panel»)."""
    antes = await huella(escena.s)
    for hace in (timedelta(days=3), timedelta(minutes=5, seconds=1)):
        respuesta = await escena.baja(hace=hace)
        assert _error(respuesta) == (403, "ENTRA_OTRA_VEZ")
    assert await huella(escena.s) == antes
    assert escena.correo.enviados == []
    # Sigue dentro: su mismo token abre lo demás.
    dentro = escena.cabecera(hace=timedelta(days=3))
    ajustes = await escena.cliente.get(f"{ADMIN}/restaurantes/{escena.rid}", headers=dentro)
    assert ajustes.status_code == 200
    assert (await escena.baja(hace=timedelta(minutes=4, seconds=50))).status_code == 200


@pytest.mark.parametrize(
    ("suyo", "escrito", "vale"),
    [
        ("La Ceiba", "la ceiba", True),
        ("La Ceiba", "  LA   CEIBA ", True),
        ("La Ceiba", "La Ceibita", False),
        ("La Ceiba", "Ceiba", False),
        ("La Ceiba", "La Ceiba 2", False),
        ("La Ceiba", "   ", False),
        ("Café Ñandú", "cafe nandu", True),
        ("Café Ñandú", "Cafe\u0301 N\u0303andu\u0301", True),
        ("Doña Lupe's", "doña lupe’s", True),
        ("El \u201cPatrón\u201d", 'El "Patron"', True),
        ("İskender", "iskender", True),
        ("La Straße", "LA STRASSE", True),
        ("La Ceiba", "La\u200b Ceiba", True),
        ("寿司屋", "寿司屋", True),
        ("寿司屋", "寿司", False),
    ],
)
@pytest.mark.ac("AC-44.4")
async def test_el_nombre_vale_sin_contar_mayusculas_acentos_ni_espacios(
    escena: Escena, suyo: str, escrito: str, vale: bool
) -> None:
    await escena.s.execute(update(Restaurante).values(nombre=suyo))
    await escena.s.commit()
    respuesta = await escena.baja(escrito)
    if vale:
        assert respuesta.status_code == 200, respuesta.text
    else:
        assert respuesta.status_code in (409, 422), respuesta.text
        if escrito.strip():
            assert _error(respuesta) == (409, "NOMBRE_NO_COINCIDE")
    assert await escena.activo() is not vale


@pytest.mark.parametrize("estado", servicio_sesion.ESTADOS_VIVOS)
@pytest.mark.ac("AC-44.5")
async def test_una_mesa_abierta_en_cualquier_estado_detiene_la_baja(
    escena: Escena, estado: str
) -> None:
    """También con la cuenta cerrada, y pagada sin liberar."""
    marcas: dict[str, Any] = {}
    if estado in ("cuenta_cerrada", "pagada"):
        marcas["cuenta_cerrada_en"] = datetime.now(UTC)
    if estado == "pagada":
        marcas["pagada_en"] = datetime.now(UTC)
    escena.s.add(
        SesionGrupal(mesa_id=escena.mesa.id, restaurante_id=escena.rid, estado=estado, **marcas)
    )
    await escena.s.commit()
    antes = await huella(escena.s)
    respuesta = await escena.baja()
    assert _error(respuesta) == (409, "MESAS_ABIERTAS")
    error = respuesta.json()["error"]
    assert error["mensaje"] == "Primero cierra la mesa 3."
    assert error["detalles"] == {"mesas": [3]}
    assert await huella(escena.s) == antes
    assert escena.correo.enviados == []


@pytest.mark.ac("AC-44.3", "AC-44.5")
async def test_entrar_otra_vez_se_pide_antes_que_cerrar_las_mesas(escena: Escena) -> None:
    """A quien no acaba de entrar no se le dice nada del restaurante, tampoco que tiene gente."""
    escena.s.add(SesionGrupal(mesa_id=escena.mesa.id, restaurante_id=escena.rid))
    await escena.s.commit()
    assert _error(await escena.baja(hace=timedelta(days=1))) == (403, "ENTRA_OTRA_VEZ")
    assert _error(await escena.baja()) == (409, "MESAS_ABIERTAS")


async def test_un_fallo_de_la_base_que_no_es_la_espera_no_se_contesta_como_ocupado(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Un 503 invita a repetir y no deja rastro en Sentry: sólo vale para el plazo del candado."""

    async def falla(sesion: AsyncSession, _: UUID) -> None:
        await sesion.execute(text("SELECT 1 / 0"))

    monkeypatch.setattr(bajas, "_exigir_mesas_cerradas", falla)
    with pytest.raises(DBAPIError) as error:
        await bajas.dar_de_baja(
            escena.s, escena.lupe.id, escena.rid, nombre="La Ceiba", entro_en=datetime.now(UTC)
        )
    assert sqlstate_de(error.value) == "22012"
    await escena.s.rollback()
    assert await escena.activo()


@pytest.mark.ac("AC-44.5")
async def test_la_mesa_que_ya_se_libero_y_la_de_otro_restaurante_no_detienen_nada(
    escena: Escena,
) -> None:
    otro = await fabricas.crear_restaurante(escena.s)
    de_otro = await fabricas.crear_mesa(escena.s, otro)
    escena.s.add_all(
        [
            SesionGrupal(
                mesa_id=escena.mesa.id,
                restaurante_id=escena.rid,
                estado="cerrada",
                fin=datetime.now(UTC),
            ),
            SesionGrupal(mesa_id=de_otro.id, restaurante_id=otro.id),
        ]
    )
    await escena.s.commit()
    assert (await escena.baja()).status_code == 200


@pytest.mark.parametrize(
    ("numeros", "dice"),
    [
        ([3], "Primero cierra la mesa 3."),
        ([3, 7], "Primero cierra las mesas 3 y 7."),
        ([1, 3, 7], "Primero cierra las mesas 1, 3 y 7."),
        (range(1, 11), "Primero cierra las mesas 1, 2, 3, 4, 5, 6, 7, 8, 9 y 10."),
        (range(1, 13), "Primero cierra las mesas 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 y 2 más."),
    ],
)
@pytest.mark.ac("AC-44.5")
def test_como_dice_que_mesas_hay_que_cerrar(numeros: Any, dice: str) -> None:
    assert bajas._mensaje_de_mesas(list(numeros)) == dice


@pytest.mark.ac("AC-44.11")
async def test_vuelto_a_abrir_hace_menos_de_un_dia_no_hay_otra_baja(escena: Escena) -> None:
    """Cuenta desde que se volvió a abrir: una baja de hace nueve días no acorta la espera."""
    assert (await escena.reabrir(await escena.dada())).status_code == 200
    await escena.hace(hours=23, minutes=59)
    respuesta = await escena.baja()
    assert _error(respuesta) == (409, "REABIERTO_HACE_POCO")
    desde = datetime.fromisoformat(respuesta.json()["error"]["detalles"]["puede_desde"])
    assert timedelta(0) < desde - datetime.now(UTC) < timedelta(minutes=2)
    assert await escena.activo()
    await escena.hace(hours=24, minutes=1)
    assert (await escena.baja()).status_code == 200
    assert await escena.cuantas() == 2  # cada baja es una fila nueva


@pytest.mark.ac("AC-44.11")
async def test_la_espera_de_un_restaurante_no_detiene_a_otro(escena: Escena) -> None:
    otro = await fabricas.crear_restaurante(escena.s, nombre="La Fonda")
    await fabricas.crear_operador(escena.s, otro, escena.lupe)
    await escena.reabrir(await escena.dada())
    respuesta = await escena.cliente.post(
        f"{ADMIN}/restaurantes/{otro.id}/baja",
        json={"nombre": "la fonda"},
        headers=escena.cabecera(),
    )
    assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# AC-44.9, AC-44.10 y AC-44.12: guardado, y de vuelta como estaba
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.9")
async def test_el_propietario_ve_su_baja_y_deja_de_verla_al_volver_a_abrir(escena: Escena) -> None:
    assert await escena.lista() == []
    respuesta = await escena.baja()
    assert await escena.lista() == [respuesta.json()]
    assert (await escena.reabrir(respuesta.json()["id"])).status_code == 200
    assert await escena.lista() == []


@pytest.mark.ac("AC-44.9")
async def test_las_bajas_salen_de_la_mas_reciente_a_la_mas_vieja(escena: Escena) -> None:
    pedidas = [await escena.dada()]
    for nombre in ("La Fonda", "El Fogón"):
        otro = await fabricas.crear_restaurante(escena.s, nombre=nombre)
        await fabricas.crear_operador(escena.s, otro, escena.lupe)
        respuesta = await escena.cliente.post(
            f"{ADMIN}/restaurantes/{otro.id}/baja",
            json={"nombre": nombre},
            headers=escena.cabecera(),
        )
        assert respuesta.status_code == 200, respuesta.text
        pedidas.append(respuesta.json()["id"])
    assert [b["id"] for b in await escena.lista()] == pedidas[::-1]


@pytest.mark.ac("AC-44.10")
async def test_se_vuelve_a_abrir_aunque_el_reloj_de_la_base_se_haya_atrasado(
    escena: Escena,
) -> None:
    """La hora de la base retrocede (una base restaurada en otra máquina): la baja parece pedida dentro de
    una hora, y la fila no admite que se deshaga antes de pedirse."""
    baja_id = await escena.dada()
    await escena.s.execute(
        update(BajaRestaurante).values(pedida_en=func.now() + timedelta(hours=1))
    )
    await escena.s.commit()
    respuesta = await escena.reabrir(baja_id)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["deshecha_en"] == respuesta.json()["pedida_en"]
    assert await escena.activo()


@pytest.mark.ac("AC-44.10", "AC-44.12")
async def test_dar_de_baja_y_volver_a_abrir_no_cambia_ni_una_fila_de_lo_demas(
    escena: Escena,
) -> None:
    e = escena
    ana, token = await entrar(e.cliente, e.mesa.codigo_publico)  # historial de una mesa ya cerrada
    assert ana.status_code == 200 and token
    ronda = await fabricas.crear_mesa(e.s, await e.s.get_one(Restaurante, e.rid))
    await mesa_con_ronda(e.s, ronda, e.platillo_id)
    await e.s.execute(update(SesionGrupal).values(estado="cerrada", fin=func.now()))
    marisol = await fabricas.crear_personal(e.s, await e.s.get_one(Restaurante, e.rid))
    de_marisol = await cabecera_personal(e.s, marisol)
    assert (await e.cliente.get(f"{OP}/mesas", headers=de_marisol)).status_code == 200
    await e.s.commit()

    # `restaurante` va aparte: `activo` cambia y `actualizado_en` se mueve con él.
    aparte = {"baja_restaurante", "restaurante"}
    del_restaurante = text(
        "SELECT (to_jsonb(r) - 'activo' - 'actualizado_en')::text FROM restaurante r WHERE id = :r"
    )
    antes = await huella(e.s, sin=aparte), await e.s.scalar(del_restaurante, {"r": e.rid})
    baja_id = await e.dada()
    assert (await huella(e.s, sin=aparte), await e.s.scalar(del_restaurante, {"r": e.rid})) == antes
    # Volver a abrir no pide entrar otra vez: quien se equivocó no puede quedarse fuera.
    respuesta = await e.reabrir(baja_id, hace=timedelta(days=30))
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["deshecha_en"] is not None
    assert (await huella(e.s, sin=aparte), await e.s.scalar(del_restaurante, {"r": e.rid})) == antes

    assert await e.activo()
    assert (await e.cliente.get(f"{P}/menu/{e.slug}")).status_code == 200
    ver = await e.cliente.post(f"{P}/mesa/ver", json={"codigo_mesa": e.mesa.codigo_publico})
    assert ver.status_code == 200  # el QR pegado en la mesa
    assert (await e.cliente.get(f"{OP}/mesas", headers=de_marisol)).status_code == 200
    assert len(e.correo.enviados) == 3  # los de la baja; volver a abrir no manda ninguno


@pytest.mark.ac("AC-44.10")
async def test_repetir_volver_a_abrir_contesta_lo_mismo_y_no_cambia_nada(escena: Escena) -> None:
    baja_id = await escena.dada()
    primera = await escena.reabrir(baja_id)
    antes = await huella(escena.s)
    segunda = await escena.reabrir(baja_id)
    assert (segunda.status_code, segunda.json()) == (200, primera.json())
    assert await huella(escena.s) == antes


@pytest.mark.ac("AC-44.12")
async def test_su_direccion_sigue_ocupada_y_cuenta_para_el_tope_de_la_cuenta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    await escena.dada()
    ernesto = cabecera_de((await fabricas.crear_usuario(escena.s)).firebase_uid)
    pedida = await escena.cliente.post(
        f"{ADMIN}/restaurantes", json={"nombre": "La Ceiba", "slug": escena.slug}, headers=ernesto
    )
    assert _error(pedida) == (409, "CONFLICTO")
    monkeypatch.setattr(settings, "MAX_RESTAURANTES_POR_CUENTA", 1)
    otro = await escena.cliente.post(
        f"{ADMIN}/restaurantes", json={"nombre": "Otro"}, headers=escena.cabecera()
    )
    assert _error(otro) == (409, "TOPE_DE_RESTAURANTES")


# ---------------------------------------------------------------------------
# Lo que apagó Carta (ADR-024 §2)
# ---------------------------------------------------------------------------


def _sentencias_de_la_guia() -> dict[str, str]:
    """Las dos del bloque de `deploy/README.md`, tal como Calvin las pega."""
    guia = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
    titulo = "## Suspender un restaurante, o volver a abrirlo, a mano"
    bloque = guia[guia.index(titulo) :].split("\n## ", 1)[0]
    # Ni aquí ni en ningún paso con prisa: va antes de §8.
    assert guia.index(titulo) < guia.index("\n## 8. ")
    suspender, reabrir = re.findall(r"```sql\n(.*?)```", bloque, re.S)
    assert "<id del restaurante>" in suspender and "<id del restaurante>" in reabrir
    return {"suspender": suspender, "reabrir": reabrir}


async def _a_mano(e: Escena, cual: str) -> int:
    sql = _sentencias_de_la_guia()[cual].replace("<id del restaurante>", str(e.rid))
    # Aquí toda la prueba es una transacción que empezó antes que la baja, como quien pega la sentencia
    # mientras el dueño la da: con `now()` la fila no admitiría deshacerse antes de pedirse.
    resultado = await e.s.execute(text(sql))
    await e.s.commit()
    return int(resultado.rowcount)  # type: ignore[attr-defined]


@pytest.mark.parametrize("con_baja", [True, False])
@pytest.mark.ac("AC-44.2", "AC-44.10")
async def test_lo_que_suspendio_carta_no_lo_abre_su_dueno_ni_repitiendo_la_peticion(
    escena: Escena, con_baja: bool
) -> None:
    baja_id = await escena.dada()
    if not con_baja:  # se suspende uno abierto que había tenido una baja
        await escena.reabrir(baja_id)
    assert await _a_mano(escena, "suspender") == 1
    antes = await huella(escena.s, sin={"usuario"})
    for _ in range(3):
        assert _error(await escena.reabrir(baja_id)) == NO_EXISTE
        assert _error(await escena.baja()) == NO_EXISTE
    csv_ = await escena.cliente.get(f"{ADMIN}/bajas/{baja_id}/carta.csv", headers=escena.cabecera())
    assert _error(csv_) == NO_EXISTE
    assert await escena.lista() == []
    assert await huella(escena.s, sin={"usuario"}) == antes
    assert not await escena.activo()
    assert await _a_mano(escena, "reabrir") == 0  # no hay baja que deshacer
    assert not await escena.activo()


async def test_reabrir_a_mano_con_la_sentencia_de_la_guia(escena: Escena) -> None:
    baja_id = await escena.dada()
    assert await _a_mano(escena, "reabrir") == 1
    assert await escena.activo() and await escena.lista() == []
    assert (await escena.reabrir(baja_id)).status_code == 200  # ya estaba: no cambia nada


async def test_una_baja_viva_olvidada_no_estorba_a_la_siguiente(escena: Escena) -> None:
    """Alguien puso `activo = true` a secas. La siguiente baja la cierra y crea la suya."""
    olvidada = await escena.dada()
    await escena.s.execute(update(Restaurante).values(activo=True))
    await escena.s.commit()
    assert await escena.lista() == []
    # Está abierto: su carta se descarga por la ruta de siempre, no por la de la baja.
    por_la_baja = await escena.cliente.get(
        f"{ADMIN}/bajas/{olvidada}/carta.csv", headers=escena.cabecera()
    )
    assert _error(por_la_baja) == NO_EXISTE
    respuesta = await escena.baja()
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["id"] != olvidada
    assert await escena.lista() == [respuesta.json()]
    vivas = select(func.count()).select_from(BajaRestaurante)
    assert await escena.s.scalar(vivas.where(BajaRestaurante.deshecha_en.is_(None))) == 1


async def test_reabrir_por_el_panel_una_olvidada_la_cierra(escena: Escena) -> None:
    olvidada = await escena.dada()
    await escena.s.execute(update(Restaurante).values(activo=True))
    await escena.s.commit()
    respuesta = await escena.reabrir(olvidada)
    assert respuesta.status_code == 200 and respuesta.json()["deshecha_en"] is not None


# ---------------------------------------------------------------------------
# AC-44.8: las cartas que se estaban leyendo
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.8")
async def test_las_importaciones_a_medias_quedan_fallidas_y_las_terminadas_no_se_tocan(
    escena: Escena,
) -> None:
    restaurante = await escena.s.get_one(Restaurante, escena.rid)
    otro = await fabricas.crear_restaurante(escena.s)
    ahora = datetime.now(UTC)
    una = {
        estado: await fabricas.crear_importacion(
            escena.s,
            restaurante,
            escena.lupe,
            estado=estado,
            iniciado_en=ahora,
            confirmado_en=ahora if estado is EstadoImportacion.confirmado else None,
            resultado={"categorias": []},
        )
        for estado in EstadoImportacion
    }
    ajena = await fabricas.crear_importacion(escena.s, otro, escena.lupe)
    await escena.dada()
    for fila in (*una.values(), ajena):
        await escena.s.refresh(fila)
    a_medias = {EstadoImportacion.pendiente, EstadoImportacion.procesando}
    for estado, fila in una.items():
        if estado in a_medias:
            assert fila.estado is EstadoImportacion.fallido
            assert fila.error_mensaje == bajas.MENSAJE_IMPORTACION and fila.finalizado_en
        else:
            assert (fila.estado, fila.error_mensaje) == (estado, None)
    assert ajena.estado is EstadoImportacion.pendiente


@pytest.mark.ac("AC-44.8")
async def test_la_que_se_estaba_leyendo_no_llega_a_la_carta_aunque_termine_despues(
    escena: Escena, fabrica_sesion: async_sessionmaker[AsyncSession], almacen: AlmacenLocal
) -> None:
    from app.schemas.importacion import ResultadoImportacion

    restaurante = await escena.s.get_one(Restaurante, escena.rid)
    fila = await fabricas.crear_importacion(escena.s, restaurante, escena.lupe)
    await almacen.guardar_privado(fila.archivo_url, b"%PDF-1.4", "application/pdf")

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        await escena.dada()  # la baja llega mientras la API lee la carta
        return Extraccion(ResultadoImportacion(categorias=[]), "un-modelo", 10, 20, 1, 1)

    assert await Procesador(fabrica_sesion, almacen, extraer=extraer).procesar_una()
    await escena.s.refresh(fila)
    assert (fila.estado, fila.resultado) == (EstadoImportacion.fallido, None)


@pytest.mark.parametrize("estado", [EstadoImportacion.pendiente, EstadoImportacion.procesando])
@pytest.mark.ac("AC-44.8")
async def test_el_procesador_no_toma_la_de_un_restaurante_apagado(
    escena: Escena,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    estado: EstadoImportacion,
) -> None:
    """La baja ya las deja fallidas; ésta es la que se cuela, o la de uno que suspendió Carta. La del
    restaurante de al lado sale igual, aunque sea más nueva."""
    hace_rato = datetime.now(UTC) - timedelta(hours=1)
    restaurante = await escena.s.get_one(Restaurante, escena.rid)
    apagada = await fabricas.crear_importacion(
        escena.s,
        restaurante,
        escena.lupe,
        estado=estado,
        iniciado_en=hace_rato,
        creado_en=hace_rato,
    )
    otro = await fabricas.crear_restaurante(escena.s)
    suya = await fabricas.crear_importacion(escena.s, otro, escena.lupe)
    await escena.s.execute(
        update(Restaurante).where(Restaurante.id == escena.rid).values(activo=False)
    )
    await escena.s.commit()
    procesador = Procesador(fabrica_sesion, almacen)
    tomada = await procesador.tomar()
    assert tomada is not None and tomada.id == suya.id
    assert await procesador.tomar() is None
    await escena.s.refresh(apagada)
    assert (apagada.estado, apagada.intentos) == (estado, 0)


# ---------------------------------------------------------------------------
# Los aparatos del personal
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.1", "AC-44.10")
async def test_un_aparato_aprobado_sin_recoger_no_pierde_el_otro_restaurante(
    escena: Escena,
) -> None:
    """La tablet trabaja en La Fonda y se aprobó en La Ceiba, que se da de baja antes de que la
    recoja. Recogerla retiraría la autorización de La Fonda por una de un restaurante apagado."""
    e = escena
    fonda = await fabricas.crear_restaurante(e.s, nombre="La Fonda")
    de_la_fonda, valor = await autorizar(e.s, fonda.id)
    pedido = await e.cliente.post(
        f"{OP}/aparatos/codigo", json={"slug": e.slug}, headers=con_cookie_aparato(valor)
    )
    assert pedido.status_code in (200, 201), pedido.text
    espera = "; ".join(f"{k}={v}" for k, v in pedido.cookies.items())
    e.cliente.cookies.clear()
    aprobado = await e.cliente.post(
        f"{ADMIN}/restaurantes/{e.rid}/aparatos",
        json={"codigo": pedido.json()["codigo"], "nombre": "Tablet"},
        headers=e.cabecera(),
    )
    assert aprobado.status_code in (200, 201), aprobado.text
    baja_id = await e.dada()

    async def recoger() -> Response:
        cabeceras = {**con_cookie_aparato(valor), SIN_APARATO: "1"}
        cabeceras["Cookie"] += f"; {espera}"
        respuesta = await e.cliente.get(f"{OP}/aparatos/codigo", headers=cabeceras)
        e.cliente.cookies.clear()
        return respuesta

    assert _error(await recoger()) == (410, "CODIGO_VENCIDO")
    vigente = select(AparatoPersonal.activo).where(AparatoPersonal.id == de_la_fonda.id)
    assert await e.s.scalar(vigente) is True
    nombres = await e.cliente.get(f"{OP}/personal/{fonda.slug}", headers=con_cookie_aparato(valor))
    assert nombres.status_code == 200, nombres.text
    # Si se vuelve a abrir dentro del margen, la recoge como si nada.
    await e.reabrir(baja_id)
    assert (await recoger()).status_code == 200


@pytest.mark.ac("AC-44.1", "AC-44.10")
async def test_un_codigo_por_aprobar_deja_de_esperar_mientras_dura_la_baja(escena: Escena) -> None:
    """Si siguiera «pendiente», la tablet esperaría a un dueño que ya no lo puede aprobar."""
    e = escena
    pedido = await e.cliente.post(f"{OP}/aparatos/codigo", json={"slug": e.slug})
    assert pedido.status_code in (200, 201), pedido.text
    espera = {"Cookie": "; ".join(f"{k}={v}" for k, v in pedido.cookies.items())}
    e.cliente.cookies.clear()

    async def preguntar() -> Response:
        return await e.cliente.get(f"{OP}/aparatos/codigo", headers=espera)

    assert (await preguntar()).json()["estado"] == "pendiente"
    baja_id = await e.dada()
    assert _error(await preguntar()) == (410, "CODIGO_VENCIDO")
    await e.reabrir(baja_id)
    assert (await preguntar()).json()["estado"] == "pendiente"


# ---------------------------------------------------------------------------
# AC-44.7: el correo
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-44.7")
async def test_el_aviso_llega_a_la_cuenta_al_restaurante_y_a_operacion_si_hubo_comandas(
    escena: Escena,
) -> None:
    await mesa_con_ronda(escena.s, escena.mesa, escena.platillo_id)
    await escena.s.execute(update(SesionGrupal).values(estado="cerrada", fin=func.now()))
    await escena.s.commit()
    await escena.dada()
    assert escena.correo.a() == [CUENTA, DEL_RESTAURANTE, OPERACION]
    (_, asunto, texto), _, (_, a_operacion, detalle) = escena.correo.enviados
    assert asunto == "Tu restaurante se dio de baja. ¿No fuiste tú? Vuelve a abrirlo"
    assert "«La Ceiba»" in texto and "Volver a abrir" in texto
    # El plazo del PDF es el único que se dice (ADR-024 §8): el resto de la frase, en
    # `tests/unit/test_frase_de_la_baja.py`. El nombre, que escribe el dueño, sólo en el cuerpo.
    assert re.findall(r"\d+ (?:días|meses|horas)", texto) == ["90 días"]
    assert "de lo demás te avisaremos antes de borrarlo" in texto
    assert "Ceiba" not in asunto + a_operacion
    assert str(escena.rid) in detalle and re.search(r"\d{4}-\d\d-\d\d \d\d:\d\d UTC", detalle)
    for _, _, cuerpo in escena.correo.enviados:
        assert not DIRECCION.search(cuerpo)
    assert len(set(escena.correo.claves)) == 3


@pytest.mark.parametrize(
    ("cuenta", "del_restaurante", "a_quien"),
    [
        (CUENTA, None, [CUENTA]),
        (CUENTA, CUENTA.upper(), [CUENTA]),  # la misma persona recibe uno
        (None, DEL_RESTAURANTE, [DEL_RESTAURANTE]),  # la cuenta no trae un correo verificado
        (CUENTA, "a@b.example, c@d.example", [CUENTA]),  # dos en el campo de una: no se manda
        (None, None, []),
    ],
)
@pytest.mark.ac("AC-44.7")
async def test_a_quien_le_llega_segun_los_correos_que_haya(
    escena: Escena, cuenta: str | None, del_restaurante: str | None, a_quien: list[str]
) -> None:
    await escena.s.execute(update(Restaurante).values(**comprobado(del_restaurante)))
    await escena.s.commit()
    assert (await escena.baja(correo=cuenta)).status_code == 200
    assert escena.correo.a() == a_quien  # sin comandas, operación no recibe nada
    assert not await escena.activo()


@pytest.mark.ac("AC-44.7")
async def test_las_comandas_de_otro_restaurante_no_cuentan(escena: Escena) -> None:
    otro = await fabricas.crear_restaurante(escena.s)
    platillo = await fabricas.crear_platillo(
        escena.s, otro, await fabricas.crear_categoria(escena.s, otro)
    )
    await mesa_con_ronda(escena.s, await fabricas.crear_mesa(escena.s, otro), platillo.id)
    await escena.s.commit()
    await escena.dada()
    assert escena.correo.a() == [CUENTA, DEL_RESTAURANTE]


@pytest.mark.ac("AC-44.7")
async def test_un_nombre_con_enlaces_no_deja_ninguno_en_los_tres_correos() -> None:
    """El nombre lo escribe quien da la baja, y el correo sale de Carta: sería un anuncio con su firma."""
    correo = Correo()
    avisador = AvisadorDeBajas(correo, OPERACION)
    nombre = "Premios http://malo.example/x www.malo.com"
    datos = bajas.DatosDelAviso(uuid4(), nombre, datetime.now(UTC), True, DEL_RESTAURANTE)
    avisador.avisar(datos, CUENTA)
    await avisador.esperar()
    assert correo.a() == [CUENTA, DEL_RESTAURANTE, OPERACION]
    for _, asunto, texto in correo.enviados:
        assert "«Premios" in texto and "Premios" not in asunto
        assert not re.search(r"http:|malo\.example|www\.malo|malo\.com", asunto + texto)


async def test_el_avisador_es_uno_por_proceso_y_escribe_con_lo_que_dicen_los_ajustes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Uno por petición no tendría topes: son su memoria."""
    monkeypatch.setattr(aviso_de_baja, "_avisador", None)
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr("de-prueba"))
    monkeypatch.setattr(settings, "ALERTAS_CORREO_DE", "Carta <avisos@carta.example>")
    monkeypatch.setattr(settings, "ALERTAS_CORREO_PARA", OPERACION)
    uno = obtener_avisador()
    assert obtener_avisador() is uno
    assert isinstance(uno.enviador, alertas.EnviadorResend) and uno.operacion == OPERACION


async def test_el_correo_no_hereda_nada_de_la_peticion() -> None:
    """La tarea vive más que la petición: con su contexto, un fallo de este correo saldría en Sentry con las
    etiquetas de quien lo pidió, y las suyas quedarían en otra."""
    de_la_peticion: ContextVar[str | None] = ContextVar("de_la_peticion", default=None)
    visto: list[str | None] = []

    class Mira(Correo):
        async def enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
            visto.append(de_la_peticion.get())

    de_la_peticion.set("algo")
    avisador = AvisadorDeBajas(Mira(), None)
    avisador.avisar(_datos(), CUENTA)
    await avisador.esperar()
    assert visto == [None]


@pytest.fixture
def sentry() -> Iterator[None]:
    """Con Sentry encendido hacia la memoria: `_eventos()` dice lo que habría salido."""
    observabilidad.limitador = observabilidad.LimitadorDeEventos()
    assert observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=TransporteEnMemoria
    )
    try:
        yield
    finally:
        sentry_sdk.init()


def _eventos() -> list[dict[str, Any]]:
    sentry_sdk.flush()
    return list(sentry_sdk.get_client().transport.eventos)  # type: ignore[union-attr]


@pytest.mark.parametrize(
    "falla",
    [
        lambda: ErrorCorreo("Resend respondió 401", culpa=Culpa.CUENTA),
        lambda: ErrorCorreo("no se pudo conectar", culpa=Culpa.CAMINO),
        lambda: RuntimeError(f"no se pudo entregar a {CUENTA}"),  # un fallo que nadie previó
    ],
    ids=["cuenta", "camino", "inesperado"],
)
@pytest.mark.ac("AC-44.7")
async def test_con_el_correo_caido_la_baja_sigue_y_el_fallo_se_ve_sin_ninguna_direccion(
    escena: Escena,
    sentry: None,
    caplog: pytest.LogCaptureFixture,
    falla: Callable[[], Exception],
) -> None:
    caplog.set_level(logging.DEBUG)
    escena.correo.fallas = [falla() for _ in range(9)]
    assert (await escena.baja()).status_code == 200
    assert not await escena.activo() and len(await escena.lista()) == 1
    assert escena.correo.enviados == []
    fallos = [r for r in caplog.records if "el correo a dueños" in r.getMessage()]
    assert len(fallos) == 2 and all(str(escena.rid) in f.getMessage() for f in fallos)
    eventos = _eventos()
    assert len(eventos) == 2 and all(str(escena.rid) in repr(e) for e in eventos)
    metricas = await escena.cliente.get("/metrics")
    todo = caplog.text + repr([r.__dict__ for r in caplog.records]) + repr(eventos) + metricas.text
    assert not re.search("correo.example|laceiba.example|carta.example", todo)


@pytest.mark.parametrize("ruta", ["restaurantes/{rid}/baja", "bajas/{baja_id}/reabrir"])
async def test_un_fallo_inesperado_dice_en_sentry_de_que_restaurante_es(
    escena: Escena, sentry: None, monkeypatch: pytest.MonkeyPatch, ruta: str
) -> None:
    baja_id = await escena.dada()

    async def falla(*_: Any, **__: Any) -> None:
        raise RuntimeError("algo que nadie previó")

    monkeypatch.setattr(bajas, "dar_de_baja" if ruta.endswith("/baja") else "reabrir", falla)
    try:
        await escena.cliente.post(
            f"{ADMIN}/{ruta.format(rid=escena.rid, baja_id=baja_id)}",
            json={"nombre": "La Ceiba"},
            headers=escena.cabecera(),
        )
    except RuntimeError:  # el transporte de las pruebas la deja pasar después del 500
        pass
    (evento,) = _eventos()
    assert evento["tags"]["restaurante_id"] == str(escena.rid)


async def test_los_datos_del_aviso_no_ensenan_la_direccion_al_imprimirse(escena: Escena) -> None:
    _, datos = await bajas.dar_de_baja(
        escena.s, escena.lupe.id, escena.rid, nombre="La Ceiba", entro_en=datetime.now(UTC)
    )
    assert datos is not None and datos.correo == DEL_RESTAURANTE
    assert DEL_RESTAURANTE not in repr(datos)


@pytest.mark.ac("AC-44.7")
async def test_un_fallo_del_camino_se_reintenta_con_la_misma_clave(escena: Escena) -> None:
    await escena.s.execute(update(Restaurante).values(email=None))
    await escena.s.commit()
    escena.correo.fallas = [
        ErrorCorreo("sin respuesta", culpa=Culpa.CAMINO, pudo_salir=True),
        ErrorCorreo("Resend respondió 429", culpa=Culpa.CUENTA, esperar_s=1.0),
    ]
    await escena.dada()
    assert escena.correo.a() == [CUENTA]
    assert len(escena.correo.claves) == 3 and len(set(escena.correo.claves)) == 1
    assert escena.pausas == [aviso_de_baja.PAUSAS_S[0], 1.0]


def _datos(con_comandas: bool = False) -> bajas.DatosDelAviso:
    return bajas.DatosDelAviso(uuid4(), "La Ceiba", datetime.now(UTC), con_comandas, None)


@pytest.mark.ac("AC-44.7")
async def test_los_topes_son_propios_y_no_se_estorban(
    sentry: None, caplog: pytest.LogCaptureFixture
) -> None:
    """Quien crea restaurantes de usar y tirar y los da de baja no deja sin aviso a un dueño de verdad ni a
    operación; y con un proceso, ni todos juntos ni con G1 pasan de lo que Resend da al día."""
    correo, ahora = Correo(), [0.0]
    avisador = AvisadorDeBajas(correo, OPERACION, reloj=lambda: ahora[0])

    async def bajas_de(cuantas: int, quien: str | None, *, con_comandas: bool) -> list[str]:
        """A quién le llegó un correo por cada una de esas bajas."""
        antes = len(correo.enviados)
        for n in range(cuantas):
            cuenta = None if quien is None else f"{quien}{n}@correo.example"
            avisador.avisar(_datos(con_comandas=con_comandas), cuenta)
            await avisador.esperar()
        return correo.a()[antes:]

    de_usar_y_tirar = await bajas_de(9, "nueva", con_comandas=False)
    assert de_usar_y_tirar == [f"nueva{n}@correo.example" for n in range(3)]
    assert "tope alcanzado" in caplog.text and not DIRECCION.search(caplog.text)
    assert len(_eventos()) == 1  # uno en 24 h, no uno por baja
    de_verdad = await bajas_de(9, "duena", con_comandas=True)
    assert [a for a in de_verdad if a != OPERACION] == [
        f"duena{n}@correo.example" for n in range(6)
    ]
    assert de_verdad.count(OPERACION) == 6
    assert await bajas_de(2, None, con_comandas=True) == []
    ahora[0] = alertas.VENTANA_DEL_TOPE_S  # 24 horas corridas después
    assert await bajas_de(1, "nueva", con_comandas=False) == ["nueva0@correo.example"]
    assert await bajas_de(1, "duena", con_comandas=True) == ["duena0@correo.example", OPERACION]
    # 100 correos al día en el plan gratuito (`alertas.MAX_CORREOS_DEL_PROCESO` cita la fuente). El
    # ADR-024 §5 dice esta suma.
    propios = (
        aviso_de_baja.MAX_A_DUENOS,
        aviso_de_baja.MAX_A_DUENOS_SIN_COMANDAS,
        aviso_de_baja.MAX_A_OPERACION,
    )
    assert alertas.MAX_CORREOS_DEL_PROCESO + sum(propios) == 95


async def _sin_dormir(_: float) -> None: ...


@pytest.mark.ac("AC-44.7")
async def test_lo_que_quiza_salio_gasta_el_tope_aunque_despues_falle_de_otra_forma() -> None:
    """Resend quizá lo mandó en el primer intento, y los otros dos ni conectaron: cuenta como mandado."""
    quiza = ErrorCorreo("sin respuesta", culpa=Culpa.CAMINO, pudo_salir=True)
    no_salio = ErrorCorreo("no se pudo conectar", culpa=Culpa.CAMINO)
    correo = Correo(fallas=[quiza, no_salio, no_salio] * aviso_de_baja.MAX_A_DUENOS)
    avisador = AvisadorDeBajas(correo, None, dormir=_sin_dormir)
    for n in range(aviso_de_baja.MAX_A_DUENOS + 2):
        avisador.avisar(_datos(con_comandas=True), f"cuenta{n}@correo.example")
        await avisador.esperar()
    assert correo.fallas == [] and correo.enviados == []
    assert len(correo.claves) == 3 * aviso_de_baja.MAX_A_DUENOS


@pytest.mark.ac("AC-44.7")
async def test_si_resend_pide_esperar_un_dia_no_se_espera_ni_se_insiste(escena: Escena) -> None:
    """La cuota diaria agotada trae un `Retry-After` de horas. La tarea se quedaría viva ese tiempo."""
    await escena.s.execute(update(Restaurante).values(email=None))
    await escena.s.commit()
    escena.correo.fallas = [
        ErrorCorreo("Resend respondió 429", culpa=Culpa.CUENTA, esperar_s=86_400.0)
    ]
    await escena.dada()
    assert (escena.pausas, len(escena.correo.claves), escena.correo.enviados) == ([], 1, [])


async def test_lo_que_no_salio_no_gasta_el_tope(escena: Escena) -> None:
    correo = Correo(fallas=[ErrorCorreo("Resend respondió 422", culpa=Culpa.DIRECCION)] * 20)
    avisador = AvisadorDeBajas(correo, None)
    for _ in range(20):
        avisador.avisar(_datos(), CUENTA)
        await avisador.esperar()
    avisador.avisar(_datos(), CUENTA)
    await avisador.esperar()
    assert correo.a() == [CUENTA]


async def test_sin_correo_configurado_la_baja_se_da_y_queda_dicho_en_el_registro(
    escena: Escena, caplog: pytest.LogCaptureFixture
) -> None:
    avisador = AvisadorDeBajas(None, None)
    app.dependency_overrides[obtener_avisador] = lambda: avisador
    assert (await escena.baja()).status_code == 200
    await avisador.esperar()
    assert "sin correo configurado" in caplog.text


# ---------------------------------------------------------------------------
# AC-44.23: la carta en un archivo
# ---------------------------------------------------------------------------


def _filas(respuesta: Response) -> list[list[str]]:
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["content-type"] == "text/csv; charset=utf-8"
    assert respuesta.headers["cache-control"] == "private, no-store"
    assert respuesta.content.startswith(b"\xef\xbb\xbf")  # Excel reconoce así los acentos
    return list(csv.reader(io.StringIO(respuesta.content.decode("utf-8-sig"), newline="")))


@pytest.mark.ac("AC-44.23")
async def test_la_carta_de_la_ceiba_con_sus_22_platillos_antes_y_durante_la_baja(
    cliente: AsyncClient, sesion: AsyncSession, almacen: AlmacenLocal
) -> None:
    ceiba = await seed.sembrar(sesion, almacen)
    dueno = await sesion.scalar(
        select(Usuario)
        .join(OperadorRestaurante, OperadorRestaurante.usuario_id == Usuario.id)
        .where(OperadorRestaurante.restaurante_id == ceiba.restaurante_id)
    )
    assert dueno is not None
    lupe = cabecera_de(dueno.firebase_uid)
    antes = await cliente.get(
        f"{ADMIN}/restaurantes/{ceiba.restaurante_id}/carta.csv", headers=lupe
    )
    encabezado, *platillos = _filas(antes)
    assert tuple(encabezado) == ENCABEZADO
    assert len(platillos) == 22 and all(
        len(f) == len(ENCABEZADO) == 7 and all(f[:2]) for f in platillos
    )
    mole = next(f for f in platillos if "Mole" in f[1])
    assert re.fullmatch(r"\d+\.\d\d", mole[4])
    assert any("á" in "".join(f) or "ó" in "".join(f) for f in platillos)
    assert antes.headers["content-disposition"] == 'attachment; filename="carta-la-ceiba.csv"'

    dada = await cliente.post(
        f"{ADMIN}/restaurantes/{ceiba.restaurante_id}/baja",
        json={"nombre": "la ceiba"},
        headers=lupe,
    )
    assert dada.status_code == 200, dada.text
    durante = await cliente.get(f"{ADMIN}/bajas/{dada.json()['id']}/carta.csv", headers=lupe)
    assert durante.content == antes.content
    por_la_de_siempre = await cliente.get(
        f"{ADMIN}/restaurantes/{ceiba.restaurante_id}/carta.csv", headers=lupe
    )
    assert _error(por_la_de_siempre) == NO_EXISTE
    await cliente.post(f"{ADMIN}/bajas/{dada.json()['id']}/reabrir", headers=lupe)
    ya_abierto = await cliente.get(f"{ADMIN}/bajas/{dada.json()['id']}/carta.csv", headers=lupe)
    assert _error(ya_abierto) == NO_EXISTE

    # Sembrar otra vez se lleva también sus bajas, y sólo las suyas.
    otro = await fabricas.crear_restaurante(sesion)
    sesion.add(BajaRestaurante(restaurante_id=otro.id))
    await sesion.commit()
    await seed.sembrar(sesion, almacen)
    assert (await sesion.scalars(select(BajaRestaurante.restaurante_id))).all() == [otro.id]


@pytest.mark.ac("AC-44.23")
async def test_que_trae_y_que_no_la_carta(escena: Escena) -> None:
    e = escena
    restaurante = await e.s.get_one(Restaurante, e.rid)
    await e.s.execute(text("UPDATE platillo SET activo = false"))
    tacos = await fabricas.crear_categoria(e.s, restaurante, nombre="Tacos", orden=2)
    vacia = await fabricas.crear_categoria(e.s, restaurante, nombre="Postres", orden=1)
    retirada = await fabricas.crear_categoria(e.s, restaurante, nombre="Fuera", activa=False)
    await fabricas.crear_platillo(
        e.s,
        restaurante,
        tacos,
        nombre="Pastor, con piña",
        descripcion='Con "todo"\ny salsa',
        precio=20,
        orden=2,
        alergenos=["lacteos", "frutos_secos"],
        disponible=False,
    )
    await fabricas.crear_platillo(e.s, restaurante, tacos, nombre="Suadero", precio=18.5, orden=1)
    await fabricas.crear_platillo(e.s, restaurante, retirada, nombre="No sale")
    ajeno = await fabricas.crear_restaurante(e.s)
    await fabricas.crear_platillo(
        e.s, ajeno, await fabricas.crear_categoria(e.s, ajeno), nombre="Ajeno"
    )
    respuesta = await e.cliente.get(f"{ADMIN}/restaurantes/{e.rid}/carta.csv", headers=e.cabecera())
    filas = [f for f in _filas(respuesta)[1:] if f[0] in ("Tacos", vacia.nombre, "Fuera") or f[1]]
    assert filas == [
        ["Postres", "", "", "", "", "", ""],
        ["Tacos", "Suadero", "", "", "18.50", "", ""],
        [
            "Tacos",
            "Pastor, con piña",
            'Con "todo"\ny salsa',
            "",
            "20.00",
            "lacteos, frutos secos",
            "",
        ],
    ]


@pytest.mark.parametrize(
    "texto",
    [
        "=1+1",
        "+52 55",
        "-2+3",
        "@SUMA(A1)",
        "=cmd|' /C calc'!A0",
        '=HYPERLINK("http://x.example","ver")',
        "\t=1+1",
        "\r=1+1",
        "\n=1+1",
        "  =1+1",
        '"=1+1',
        '""=1+1',
        "'=1+1",
        "“=1+1”",
        "«=1+1»",
        "\u202e=1+1",
        "\u2066=1+1",
        "\u200b=1+1",
        "\ufeff=1+1",
        "\u00a0=1+1",
        "＝1+1",
        "＋1",
        "－1",
        "＠x",
        "Tacos\n=1+1",
        "Tacos\r\n  @x",
        "Tacos;=1+1",
        'Tacos";"=1+1',
        "Tacos\t=1+1",
        "\tTacos",
        "\rTacos",
        "\nTacos",
        "\n\n\n=1+1",
        '"\n =1+1',
        "Tacos;\r\n\t =1+1",
        " \u200b\n\u200b =1+1",
    ],
)
@pytest.mark.ac("AC-44.23")
def test_ninguna_celda_se_ejecuta_en_excel(texto: str) -> None:
    """Se lee la celda como la leería Excel: entera, y partida por el separador que tenga puesto. Ningún
    pedazo empieza, quitando lo que no se ve, por un signo de fórmula, ni por un control."""
    seguro = celda(texto)
    assert seguro.replace("'", "") == texto.replace("'", ""), "sólo añade apóstrofos"
    for pedazo in [seguro, *re.split(r"[;\t\r\n]", seguro)]:
        visible = re.sub('^[\\s"“”‘’«»\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+', "", pedazo)
        assert not re.match(r"[=+\-@＝＋－＠]", visible), (texto, seguro)
    assert not re.match(r"[\t\r\n]", seguro)


@pytest.mark.parametrize("relleno", ["\n", "\t", "\r\n", ";", " ", "\n'", "; ", "\u200b\n"])
@pytest.mark.ac("AC-44.23")
def test_limpiar_una_celda_tarda_lo_que_mide(relleno: str) -> None:
    """Una carta de 1000 platillos con descripciones llenas de saltos detenía el proceso 4 s, y con él a
    todos los restaurantes. 40,000 caracteres se limpian en milisegundos; recorriéndolos otra vez en
    cada salto serían segundos."""
    texto = (relleno * 40_000)[:40_000] + "Tacos"
    empezo = time.perf_counter()
    celda(texto)
    assert time.perf_counter() - empezo < 0.5


@pytest.mark.parametrize(
    "texto",
    ["Enchiladas suizas", "Pan de muerto (2 pzas.)", "Mole - negro", "50% agave", "", "a=b"],
)
def test_un_texto_normal_no_cambia(texto: str) -> None:
    assert celda(texto) == texto


@pytest.mark.ac("AC-44.23")
async def test_una_carta_hostil_sale_con_todas_sus_celdas_a_salvo(escena: Escena) -> None:
    e = escena
    restaurante = await e.s.get_one(Restaurante, e.rid)
    mala = await fabricas.crear_categoria(e.s, restaurante, nombre="=1+1")
    await fabricas.crear_platillo(
        e.s,
        restaurante,
        mala,
        nombre="@SUM(1)",
        descripcion="+x",
        que_lleva="=2+2",
        etiquetas=["-1"],
    )
    respuesta = await e.cliente.get(f"{ADMIN}/restaurantes/{e.rid}/carta.csv", headers=e.cabecera())
    fila = next(f for f in _filas(respuesta) if "SUM" in f[1])
    assert fila[:4] == ["'=1+1", "'@SUM(1)", "'+x", "'=2+2"] and fila[6] == "'-1"


@pytest.mark.ac("AC-47.18")
async def test_la_carta_descargada_trae_que_lleva_en_su_columna(escena: Escena) -> None:
    e = escena
    restaurante = await e.s.get_one(Restaurante, e.rid)
    categoria = await fabricas.crear_categoria(e.s, restaurante, nombre="Moles")
    escrito = "almendra, cacahuate, ajonjolí, chocolate"
    for nombre, que_lleva in (("Mole negro", escrito), ("Arroz", None)):
        await fabricas.crear_platillo(
            e.s, restaurante, categoria, nombre=nombre, descripcion="Con pato", que_lleva=que_lleva
        )
    respuesta = await e.cliente.get(f"{ADMIN}/restaurantes/{e.rid}/carta.csv", headers=e.cabecera())
    encabezado, *filas = _filas(respuesta)
    columna = encabezado.index("¿Qué lleva?")
    assert encabezado[columna - 1 : columna + 2] == ["Descripción", "¿Qué lleva?", "Precio"]
    assert {f[1]: f[columna] for f in filas if f[0] == "Moles"} == {
        "Mole negro": escrito,
        "Arroz": "",
    }


@pytest.mark.ac("AC-44.23")
async def test_diez_descargas_por_minuto_y_operador_entre_las_dos_rutas(escena: Escena) -> None:
    """Armar una carta de 5,000 platillos ocupa el procesador 119 ms, y nadie necesita diez."""
    e = escena
    abierta = f"{ADMIN}/restaurantes/{e.rid}/carta.csv"
    estados = [(await e.cliente.get(abierta, headers=e.cabecera())).status_code for _ in range(5)]
    baja_id = await e.dada()
    de_la_baja = f"{ADMIN}/bajas/{baja_id}/carta.csv"
    estados += [
        (await e.cliente.get(de_la_baja, headers=e.cabecera())).status_code for _ in range(5)
    ]
    assert estados == [200] * 10
    for ruta in (de_la_baja, abierta):  # antes de mirar de quién es: la segunda daría 404
        limitada = await e.cliente.get(ruta, headers=e.cabecera())
        assert _error(limitada) == (429, "DEMASIADAS_PETICIONES")
        assert 1 <= int(limitada.headers["retry-after"]) <= 60
    # Es de esa persona y de esas rutas: lo demás de su panel sigue, y a otra no le toca.
    assert len(await e.lista()) == 1
    ernesto = cabecera_de((await fabricas.crear_usuario(e.s)).firebase_uid)
    assert _error(await e.cliente.get(de_la_baja, headers=ernesto)) == NO_EXISTE
    rutas = app.openapi()["paths"]
    for ruta in ("restaurantes/{rid}/carta.csv", "bajas/{baja_id}/carta.csv"):
        assert "429" in rutas[f"{ADMIN}/{ruta}"]["get"]["responses"], ruta


@pytest.mark.parametrize(
    ("slug", "archivo"),
    [("la-ceiba", "carta-la-ceiba.csv"), ('x"; a=b\r\n', "carta-xab.csv"), ("--", "carta.csv")],
)
def test_el_nombre_del_archivo_no_lleva_nada_que_parta_la_cabecera(slug: str, archivo: str) -> None:
    assert nombre_de_archivo(slug) == archivo


# ---------------------------------------------------------------------------
# El sembrador de carga, y lo que sale por la línea del registro
# ---------------------------------------------------------------------------


async def test_el_sembrador_de_carga_no_deja_viva_ninguna_baja_de_los_suyos(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    suyo = await sembrar_carga._restaurante(sesion, 904)
    ajeno = await fabricas.crear_restaurante(sesion)
    sesion.add_all([BajaRestaurante(restaurante_id=r.id) for r in (suyo, ajeno)])
    suyo.activo = False
    await sesion.commit()
    assert (await sembrar_carga._restaurante(sesion, 904)).activo
    vivas = select(BajaRestaurante.restaurante_id).where(BajaRestaurante.deshecha_en.is_(None))
    assert (await sesion.scalars(vivas)).all() == [ajeno.id]

    # Al retirarlos tampoco: con una viva, su dueño volvería a abrir el que se retiró.
    sesion.add(BajaRestaurante(restaurante_id=suyo.id))
    await sesion.commit()

    @asynccontextmanager
    async def la_de_la_prueba() -> AsyncIterator[AsyncSession]:
        yield sesion

    async def nada() -> None: ...

    monkeypatch.setattr(database, "async_session", la_de_la_prueba)
    monkeypatch.setattr(database, "close_db", nada)
    assert await sembrar_carga.retirar() == 1
    assert (await sesion.scalars(vivas)).all() == [ajeno.id]


async def test_el_registro_dice_que_se_dio_de_baja_y_que_se_volvio_a_abrir(
    escena: Escena, caplog: pytest.LogCaptureFixture
) -> None:
    baja_id = await escena.dada()
    await escena.reabrir(baja_id)
    lineas = [r.getMessage() for r in caplog.records if r.name == "carta.bajas"]
    assert lineas == [
        f"baja: el restaurante {escena.rid} se dio de baja",
        f"baja: el restaurante {escena.rid} se volvió a abrir",
    ]
