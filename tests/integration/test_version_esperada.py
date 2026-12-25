"""Una lectura que dice qué versión espera (T-4.87, AC-40.2; ADR-018 punto 3).

El aviso llega a los dos workers por separado. Aquí este proceso es «el otro», el que todavía no se
enteró: la foto se queda en su memoria y el cambio se escribe directo en la base, sin invalidarla
(en las pruebas no corre la escucha). La versión anunciada es la que daría la base.

El reloj de las dos memorias es de la prueba: la edad de una foto se fija, no se espera.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.linea import CABECERA_VERSION
from app.core.errores import ErrorCarta
from app.core.seguridad import COOKIE_APARATO, COOKIE_PERSONAL, Invitado
from app.db.models import Restaurante, Usuario
from app.services import avisos
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from app.services.sesion import PUERTA_VERSION_S
from tests.aparato_pruebas import autorizar
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.comanda_pruebas import comensales
from tests.conftest import Fabrica
from tests.invitado_pruebas import con_token
from tests.personal_pruebas import cabecera_de, token_de

OP = "/api/v1/op"
P = "/api/v1/p"
A = "/api/v1/admin"
INVENTADA = '"' + "0" * 32 + '"'
MEMORIAS: tuple[Any, ...] = (avisos.memoria_piso, servicio_sesion.cache_estados)


@pytest.fixture
def reloj(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[float]]:
    """Las dos memorias, con la vida de la escucha sana y la hora en la mano."""
    hora = [1000.0]
    antes = [m.vida for m in MEMORIAS]
    for memoria in MEMORIAS:
        monkeypatch.setattr(memoria, "reloj", lambda: hora[0])
        memoria.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
        memoria.vaciar()
    yield hora
    for memoria, vida in zip(MEMORIAS, antes, strict=True):
        memoria.vida = vida
        memoria.vaciar()


@dataclass
class Local:
    cliente: AsyncClient
    sesion: AsyncSession
    restaurante: Restaurante
    fabrica_mesa: Fabrica
    codigo: str
    cabeceras: dict[str, dict[str, str]]
    lecturas: list[UUID]

    async def leer(self, ruta: str, **extra: str) -> Response:
        """`extra`: `espera` (la versión anunciada) y `tengo` (`If-None-Match`)."""
        cabeceras = dict(self.cabeceras[ruta])
        if "espera" in extra:
            cabeceras[CABECERA_VERSION] = extra["espera"]
        if "tengo" in extra:
            cabeceras["If-None-Match"] = extra["tengo"]
        return await self.cliente.get(ruta, headers=cabeceras)

    async def cambia(self) -> None:
        """Otro worker escribió: este proceso no se entera."""
        await self.fabrica_mesa(self.restaurante, numero=77)
        await self.sesion.execute(
            text(
                "UPDATE miembro_sesion SET alias = 'Lucha' WHERE sesion_id IN "
                "(SELECT id FROM sesion_grupal WHERE restaurante_id = :r)"
            ),
            {"r": self.restaurante.id},
        )
        await self.sesion.commit()

    async def anunciada(self, ruta: str) -> str:
        """La versión de la base, la que anunció el worker que sí se enteró, sin tocar la memoria
        de éste ni contar la lectura."""
        guardadas = [dict(m._fotos) for m in MEMORIAS]
        for memoria in MEMORIAS:
            memoria._fotos.clear()
        respuesta = await self.leer(ruta)
        assert respuesta.status_code == 200, respuesta.text
        for memoria, fotos in zip(MEMORIAS, guardadas, strict=True):
            memoria._fotos.clear()
            memoria._fotos.update(fotos)
        self.lecturas.clear()
        return version_en(ruta, respuesta)


def version_en(ruta: str, respuesta: Response) -> str:
    """La versión del estado: el `ETag`, y en las comandas, la del piso del que salieron."""
    nombre = CABECERA_VERSION if ruta.endswith("/comandas") else "etag"
    valor: str = respuesta.headers[nombre]
    return valor


ESTADO = f"{P}/sesion"
MESAS, COMANDAS = f"{OP}/mesas", f"{OP}/comandas"
PANEL_MESAS, PANEL_COMANDAS = "panel/mesas-vivo", "panel/comandas"
RUTAS = [ESTADO, MESAS, COMANDAS, PANEL_MESAS, PANEL_COMANDAS]


@pytest.fixture
async def local(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
    reloj: list[float],
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[Local]:
    mesa = await fabrica_mesa(restaurante)
    (token,) = await comensales(cliente, mesa.codigo_publico, 1)
    dueno = await sesion.get(Usuario, (await fabrica_operador(restaurante)).usuario_id)
    assert dueno is not None
    del_personal = await cabecera_de(sesion, await fabrica_personal(restaurante))
    lecturas: list[UUID] = []

    def contada(leer: Callable[..., Awaitable[Any]]) -> Callable[..., Awaitable[Any]]:
        async def leer_y_contar(s: AsyncSession, clave: UUID) -> Any:
            lecturas.append(clave)
            return await leer(s, clave)

        return leer_y_contar

    monkeypatch.setattr(servicio_comanda, "leer_foto", contada(servicio_comanda.leer_foto))
    monkeypatch.setattr(servicio_sesion, "leer_estado", contada(servicio_sesion.leer_estado))
    panel = f"{A}/restaurantes/{restaurante.id}/"
    cabeceras = {
        ESTADO: con_token(token),
        MESAS: del_personal,
        COMANDAS: del_personal,
        PANEL_MESAS: cabecera_admin(dueno.firebase_uid),
        PANEL_COMANDAS: cabecera_admin(dueno.firebase_uid),
    }
    local = Local(
        cliente, sesion, restaurante, fabrica_mesa, mesa.codigo_publico, cabeceras, lecturas
    )
    original = local.cliente.get

    async def get(ruta: str, **resto: Any) -> Response:
        return await original(ruta.replace("panel/", panel, 1), **resto)

    monkeypatch.setattr(local.cliente, "get", get)
    yield local


async def _con_un_cambio(local: Local, ruta: str) -> tuple[str, str]:
    """La foto en la memoria y un cambio del que este worker no se enteró: (la que tiene, la
    anunciada)."""
    primera = await local.leer(ruta)
    assert primera.status_code == 200, primera.text
    await local.cambia()
    vieja, nueva = version_en(ruta, primera), await local.anunciada(ruta)
    assert vieja != nueva
    return vieja, nueva


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("ruta", RUTAS)
async def test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base(
    local: Local, reloj: list[float], ruta: str
) -> None:
    vieja, nueva = await _con_un_cambio(local, ruta)
    reloj[0] += 10
    respuesta = await local.leer(ruta, espera=nueva, tengo=vieja)
    assert respuesta.status_code == 200, respuesta.text
    assert version_en(ruta, respuesta) == nueva
    assert len(local.lecturas) == 1
    # Y esa lectura sirve a los siguientes: la copia ya es la nueva.
    assert version_en(ruta, await local.leer(ruta, espera=nueva)) == nueva
    assert version_en(ruta, await local.leer(ruta)) == nueva
    assert len(local.lecturas) == 1


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("ruta", RUTAS)
async def test_un_telefono_que_no_dice_que_espera_recibe_lo_de_siempre(
    local: Local, reloj: list[float], ruta: str
) -> None:
    """El de `v0.2.0`: la copia de la memoria, sin una lectura de más."""
    vieja, _ = await _con_un_cambio(local, ruta)
    reloj[0] += 10
    assert version_en(ruta, await local.leer(ruta)) == vieja
    assert local.lecturas == []


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("ruta", RUTAS)
async def test_la_puerta_cuenta_desde_que_empezo_a_leerse_la_copia(
    local: Local, reloj: list[float], ruta: str
) -> None:
    """Antes de `PUERTA_VERSION_S` la copia sirve aunque no sea la esperada: es lo que frena a
    quien mande una versión inventada en cada lectura. Desde ahí, se lee."""
    vieja, nueva = await _con_un_cambio(local, ruta)
    reloj[0] += PUERTA_VERSION_S - 0.0625
    assert version_en(ruta, await local.leer(ruta, espera=nueva)) == vieja
    assert local.lecturas == []
    reloj[0] += 0.0625
    assert version_en(ruta, await local.leer(ruta, espera=nueva)) == nueva
    assert len(local.lecturas) == 1


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("ruta", RUTAS)
@pytest.mark.parametrize("debil", ["", "W/"])
async def test_la_copia_que_ya_es_la_esperada_no_se_vuelve_a_leer(
    local: Local, reloj: list[float], ruta: str, debil: str
) -> None:
    """También si el borde debilitó el `ETag` al comprimir (`W/`)."""
    tengo = version_en(ruta, await local.leer(ruta))
    local.lecturas.clear()
    reloj[0] += 10
    respuesta = await local.leer(ruta, espera=f"{debil}{tengo}")
    assert version_en(ruta, respuesta) == tengo
    assert local.lecturas == []


@pytest.mark.parametrize("ruta", RUTAS)
async def test_si_ni_la_base_la_tiene_contesta_con_lo_que_hay_sin_mas_vueltas(
    local: Local, reloj: list[float], ruta: str
) -> None:
    """Los `ETag` no se ordenan: la anunciada pudo quedar atrás. Una lectura, no un bucle; y si es
    lo que el teléfono ya tiene, 304."""
    primera = await local.leer(ruta)
    local.lecturas.clear()
    reloj[0] += 10
    respuesta = await local.leer(ruta, espera=INVENTADA, tengo=primera.headers["etag"])
    assert respuesta.status_code == 304
    assert version_en(ruta, respuesta) == version_en(ruta, primera)
    assert len(local.lecturas) == 1
    # En bucle, como mucho una lectura por cada `PUERTA_VERSION_S`.
    for _ in range(20):
        reloj[0] += PUERTA_VERSION_S / 4
        await local.leer(ruta, espera=INVENTADA)
    assert len(local.lecturas) == 1 + 5


@pytest.mark.parametrize("ruta", RUTAS)
async def test_una_cabecera_sin_forma_de_version_se_ignora_y_no_se_registra(
    local: Local, reloj: list[float], ruta: str, caplog: pytest.LogCaptureFixture
) -> None:
    vieja, _ = await _con_un_cambio(local, ruta)
    reloj[0] += 10
    with caplog.at_level(logging.DEBUG):
        for rara in ("no-es-un-etag", '"' + "z" * 5000 + '"', '"zzz zzz"', "*"):
            assert version_en(ruta, await local.leer(ruta, espera=rara)) == vieja
        await local.leer(ruta, espera=INVENTADA)
    assert len(local.lecturas) == 1  # sólo la última, que sí tiene forma
    registrado = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    assert not any(t in registrado for t in ("no-es-un-etag", "zzz", INVENTADA))


# ---------------------------------------------------------------------------
# Las comandas dicen de qué piso son
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("mesas, comandas", [(MESAS, COMANDAS), (PANEL_MESAS, PANEL_COMANDAS)])
async def test_las_comandas_dicen_de_que_version_de_las_mesas_son(
    local: Local, reloj: list[float], mesas: str, comandas: str
) -> None:
    del_piso = await local.leer(mesas)
    pendientes = await local.leer(comandas, espera=del_piso.headers["etag"])
    assert pendientes.headers[CABECERA_VERSION] == del_piso.headers["etag"]
    sin_cambios = await local.leer(comandas, tengo=pendientes.headers["etag"])
    assert sin_cambios.status_code == 304
    assert sin_cambios.headers[CABECERA_VERSION] == del_piso.headers["etag"]
    # Con las mesas ya nuevas (de otro worker) y las comandas de esta memoria, se nota.
    await local.cambia()
    nueva = await local.anunciada(mesas)
    atrasadas = await local.leer(comandas, espera=nueva)
    assert atrasadas.headers[CABECERA_VERSION] == del_piso.headers["etag"] != nueva


@pytest.mark.ac("AC-40.2")
@pytest.mark.parametrize("de_la_base", [False, True], ids=["al leer", "al repartir un aviso"])
async def test_la_copia_de_la_mesa_lleva_la_hora_en_que_empezo_a_leerse(
    local: Local, reloj: list[float], monkeypatch: pytest.MonkeyPatch, de_la_base: bool
) -> None:
    """Con la hora de guardarla, una lectura lenta que empezó antes del cambio contaría como
    recién hecha, y la repetición del teléfono recibiría lo viejo."""
    await local.leer(ESTADO)
    (mesa,) = local.lecturas
    servicio_sesion.cache_estados.vaciar()
    leer = servicio_sesion.leer_estado

    async def lenta(s: AsyncSession, sesion_id: UUID) -> servicio_sesion.FotoEstado:
        foto = await leer(s, sesion_id)
        reloj[0] += 1.0
        return foto

    monkeypatch.setattr(servicio_sesion, "leer_estado", lenta)
    empezo = reloj[0]
    await servicio_sesion.foto_de_sesion(local.sesion, mesa, de_la_base=de_la_base)
    guardada = servicio_sesion.cache_estados.obtener_con_hora(mesa)
    assert guardada is not None and guardada[1] == empezo == reloj[0] - 1.0


async def test_las_comandas_por_estado_no_salen_de_la_foto_y_no_dicen_version(
    local: Local,
) -> None:
    respuesta = await local.leer(COMANDAS)
    assert CABECERA_VERSION in respuesta.headers
    respuesta = await local.cliente.get(
        f"{COMANDAS}?estado=servida", headers=local.cabeceras[COMANDAS]
    )
    assert respuesta.status_code == 200 and CABECERA_VERSION not in respuesta.headers


async def test_unas_comandas_sin_foto_no_dicen_la_version_de_nadie(
    local: Local, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def sin_foto(_sesion: Any, _rid: UUID) -> Any:
        raise avisos.SinAcceso("restaurante_inactivo")

    monkeypatch.setattr(servicio_comanda, "leer_foto", sin_foto)
    respuesta = await local.leer(COMANDAS, espera=INVENTADA)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers[CABECERA_VERSION] == servicio_comanda.SIN_VERSION


# ---------------------------------------------------------------------------
# Un rechazo sigue siendo de una foto recién leída
# ---------------------------------------------------------------------------


async def test_sus_comandas_dicen_de_que_version_son_aunque_la_copia_de_este_worker_no_lo_tenga(
    local: Local, reloj: list[float], fabrica_personal: Fabrica
) -> None:
    """Sus mesas las leyó otro worker; aquí la copia es de antes de autorizarlo. Contestar «no lo
    puedo decir» le costaría repetir la lectura del piso, y otra en cada latido."""
    await local.leer(MESAS)
    antes = dict(avisos.memoria_piso._fotos)
    nuevo, valor = await autorizar(local.sesion, local.restaurante.id, "Tablet nueva")
    persona = await fabrica_personal(local.restaurante, nombre="Ernesto")
    token = await token_de(local.sesion, persona, aparato_id=nuevo.id)
    suya = {"Cookie": f"{COOKIE_PERSONAL}={token}; {COOKIE_APARATO}={valor}"}
    version = (await local.cliente.get(MESAS, headers=suya)).headers["ETag"]
    avisos.memoria_piso._fotos.update(antes)
    reloj[0] += 10.0
    respuesta = await local.cliente.get(COMANDAS, headers={**suya, CABECERA_VERSION: version})
    assert respuesta.headers[CABECERA_VERSION] == version


@pytest.mark.parametrize(
    "extra", [{}, {CABECERA_VERSION: INVENTADA}], ids=["un teléfono de antes", "uno de ahora"]
)
async def test_unas_comandas_de_una_copia_que_no_lo_conoce_no_dicen_version(
    local: Local, reloj: list[float], fabrica_personal: Fabrica, extra: dict[str, str]
) -> None:
    """La copia es de antes de autorizarlo y sirve: sin la cabecera, siempre; con ella, porque es
    de ahora mismo. Las comandas son las de todos y se dan; la versión, que depende de quién
    pregunta, no se puede decir. Nunca un 500, ni la de otra persona."""
    de_otro = version_en(COMANDAS, await local.leer(COMANDAS))
    nuevo, valor = await autorizar(local.sesion, local.restaurante.id, "Tablet nueva")
    persona = await fabrica_personal(local.restaurante, nombre="Ernesto")
    token = await token_de(local.sesion, persona, aparato_id=nuevo.id)
    local.lecturas.clear()
    respuesta = await local.cliente.get(
        COMANDAS, headers={"Cookie": f"{COOKIE_PERSONAL}={token}; {COOKIE_APARATO}={valor}"} | extra
    )
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers[CABECERA_VERSION] == servicio_comanda.SIN_VERSION != de_otro
    assert local.lecturas == []  # salió de la copia: es lo que se quería probar


@pytest.mark.parametrize("edad", [0.0, 10.0])
async def test_un_aparato_recien_autorizado_entra_tambien_diciendo_que_espera(
    local: Local, reloj: list[float], fabrica_personal: Fabrica, edad: float
) -> None:
    """Con la copia de ahora mismo (sirve por la puerta, pero no lo tiene) y con una vieja."""
    await local.leer(MESAS)
    nuevo, valor = await autorizar(local.sesion, local.restaurante.id, "Tablet nueva")
    persona = await fabrica_personal(local.restaurante, nombre="Ernesto")
    token = await token_de(local.sesion, persona, aparato_id=nuevo.id)
    reloj[0] += edad
    local.lecturas.clear()
    respuesta = await local.cliente.get(
        MESAS,
        headers={
            "Cookie": f"{COOKIE_PERSONAL}={token}; {COOKIE_APARATO}={valor}",
            CABECERA_VERSION: INVENTADA,
        },
    )
    assert respuesta.status_code == 200, respuesta.text
    assert len(local.lecturas) == 1


@pytest.mark.parametrize("edad", [0.0, 10.0])
async def test_quien_acaba_de_entrar_a_la_mesa_no_recibe_401_de_una_copia_sin_el(
    local: Local, reloj: list[float], edad: float
) -> None:
    """Entró por otro worker: la copia de éste no lo tiene, sea de ahora mismo o vieja."""
    await local.leer(ESTADO)
    sin_el = dict(servicio_sesion.cache_estados._fotos)
    (token,) = await comensales(local.cliente, local.codigo, 1)
    servicio_sesion.cache_estados._fotos.update(sin_el)
    reloj[0] += edad
    local.lecturas.clear()
    respuesta = await local.cliente.get(
        ESTADO, headers={**con_token(token), CABECERA_VERSION: INVENTADA}
    )
    assert respuesta.status_code == 200, respuesta.text
    assert len(local.lecturas) == 1


@pytest.mark.parametrize("edad", [0.0, 10.0])
async def test_a_quien_no_es_de_la_mesa_se_le_niega_con_una_sola_lectura(
    local: Local, reloj: list[float], edad: float
) -> None:
    await local.leer(ESTADO)
    (sesion_id,) = servicio_sesion.cache_estados._fotos
    reloj[0] += edad
    local.lecturas.clear()
    with pytest.raises(ErrorCarta) as rechazo:
        await servicio_sesion.estado(
            local.sesion, Invitado(uuid4(), sesion_id, local.restaurante.id), esperada=INVENTADA
        )
    assert rechazo.value.http == 401
    assert len(local.lecturas) == 1


# ---------------------------------------------------------------------------
# Muchos a la vez: una sola lectura
# ---------------------------------------------------------------------------


class _SesionDoble:
    async def connection(self) -> None:
        return None


class _Foto:
    def __init__(self, sesion_id: UUID, version: str) -> None:
        self.sesion_id = sesion_id
        self.version = version


class _Vuelo:
    """`sesion.Vuelo` con una memoria y unas lecturas que terminan cuando la prueba dice."""

    def __init__(self, *versiones: str) -> None:
        self.clave = uuid4()
        self.hora = 1000.0
        self.memoria: servicio_sesion.CacheEstados[Any] = servicio_sesion.CacheEstados(
            vida=60.0, reloj=lambda: self.hora
        )
        self.vuelo: servicio_sesion.Vuelo[Any] = servicio_sesion.Vuelo()
        self.versiones = versiones
        self.senales: list[asyncio.Event] = []

    async def leer(self, _sesion: Any, clave: UUID) -> _Foto:
        n = len(self.senales)
        self.senales.append(asyncio.Event())
        await self.senales[n].wait()
        return _Foto(clave, self.versiones[n])

    def pedir(self, esperada: str | None = None) -> asyncio.Task[tuple[_Foto, bool]]:
        al_dia = None if esperada is None else lambda f: f.version == esperada
        sesion: Any = _SesionDoble()
        return asyncio.create_task(
            self.vuelo.foto(sesion, self.memoria, self.clave, self.leer, al_dia=al_dia)
        )

    async def vueltas(self) -> None:
        for _ in range(50):
            await asyncio.sleep(0)


async def test_todos_los_que_esperan_la_misma_version_comparten_una_lectura() -> None:
    v = _Vuelo("nueva")
    v.memoria.guardar(_Foto(v.clave, "vieja"), 0, empezo=990.0)
    pedidas = [v.pedir("nueva") for _ in range(12)]
    await v.vueltas()
    assert len(v.senales) == 1
    # Mientras tanto, quien no dice qué espera recibe la copia sin esperar a nadie.
    assert (await v.pedir())[0].version == "vieja"
    v.senales[0].set()
    fotos = await asyncio.gather(*pedidas)
    assert {f.version for f, _ in fotos} == {"nueva"}
    assert [leida for _, leida in fotos].count(True) == 1  # sólo quien la leyó puede rechazar
    assert len(v.senales) == 1 and v.vuelo.en_curso == {}


async def test_una_lectura_en_curso_demasiado_vieja_se_espera_y_despues_se_hace_una_sola() -> None:
    """Empezó antes de la puerta y no trae la versión: puede ser anterior al cambio. Nadie lee a la
    vez que ella, y la siguiente sirve a todos."""
    v = _Vuelo("vieja", "nueva")
    lenta = v.pedir()
    await v.vueltas()
    v.hora += 5
    pedidas = [v.pedir("nueva") for _ in range(6)]
    await v.vueltas()
    assert len(v.senales) == 1
    v.senales[0].set()
    await v.vueltas()
    assert (await lenta)[0].version == "vieja"
    assert len(v.senales) == 2
    v.senales[1].set()
    assert {f.version for f, _ in await asyncio.gather(*pedidas)} == {"nueva"}
    assert len(v.senales) == 2


async def test_una_lectura_en_curso_recien_empezada_sirve_aunque_traiga_otra_version() -> None:
    v = _Vuelo("otra")
    primera = v.pedir()
    await v.vueltas()
    v.hora += PUERTA_VERSION_S / 2
    segunda = v.pedir("nueva")
    await v.vueltas()
    v.hora += 10  # lo que tarde no cuenta: cuenta cuándo empezó frente a cuándo llegó quien pide
    v.senales[0].set()
    assert (await primera)[0].version == (await segunda)[0].version == "otra"
    assert len(v.senales) == 1


async def test_leer_por_la_version_esperada_no_tira_la_lectura_de_los_demas() -> None:
    """No invalida: una lectura normal en curso sigue pudiendo guardarse."""
    v = _Vuelo("nueva")
    antes = v.memoria.generacion(v.clave)
    v.memoria.guardar(_Foto(v.clave, "vieja"), antes, empezo=990.0)
    pedida = v.pedir("nueva")
    await v.vueltas()
    v.senales[0].set()
    await pedida
    assert v.memoria.generacion(v.clave) == antes
    guardada = v.memoria.obtener(v.clave)
    assert guardada is not None and guardada.version == "nueva"
