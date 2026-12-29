"""T-4.66: si dejan de salir respaldos, Carta se entera (05 §4, B24).

El revisor corre con el `Vigilante` de verdad (el candado, en una conexión real a la base de
pruebas), un R2 y un reloj de mentira y un correo en memoria. La lista de R2 (`listar_privado`)
tiene las suyas contra un S3 simulado (moto) y contra servidores que fallan.
"""

from __future__ import annotations

import asyncio
import logging
import re
import socket
import threading
import time
from collections import deque
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import boto3
import pytest
import sentry_sdk
from moto.server import ThreadedMotoServer
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import main
from app.core import observabilidad
from app.core.config import Settings, settings
from app.services import alertas, assets, respaldos
from app.services import sesion as servicio_sesion
from app.services.alertas import Culpa, EnvioACarta, ErrorCorreo, Vigilante
from app.services.assets import AlmacenLocal, AlmacenS3, ErrorAlmacen, ObjetoGuardado
from app.services.respaldos import VigiaDeRespaldos, prefijo_de, ultimo_respaldo
from tests import respaldo_pruebas
from tests.candado_pruebas import soltar_y_esperar
from tests.conftest import URL_PRUEBAS
from tests.integration.test_g1 import _terminar_backend
from tests.unit.test_cableado_observabilidad import _Tarea
from tests.unit.test_observabilidad import TransporteEnMemoria

RAIZ = Path(__file__).resolve().parents[2]
AHORA = datetime(2026, 12, 27, 12, 0, tzinfo=UTC)
CARTA = "operacion@carta.example"
# De mitades: Sentry adjunta las líneas de código de cada marco, y escritos enteros en la prueba
# saldrían de ahí y no del aviso.
BUCKET = "cubo-" + "reservado"
DE_BOTO = "mensaje-" + "de-boto"
CINCO_MINUTOS = timedelta(seconds=servicio_sesion.INTERVALO_CIERRE_SEGUNDOS)


class Reloj:
    """La hora del mundo y el reloj monótono del proceso avanzan juntos."""

    def __init__(self) -> None:
        self.ahora = AHORA
        self.segundos = 1_000.0

    def hora(self) -> datetime:
        return self.ahora

    def mono(self) -> float:
        return self.segundos

    def avanzar(self, **cuanto: float) -> None:
        pasa = timedelta(**cuanto)
        self.ahora += pasa
        self.segundos += pasa.total_seconds()


class R2:
    def __init__(self) -> None:
        self.objetos: list[ObjetoGuardado] = []
        self.error: Exception | None = None
        self.listas: list[str] = []

    async def listar_privado(self, prefijo: str) -> list[ObjetoGuardado]:
        self.listas.append(prefijo)
        if self.error is not None:
            raise self.error
        return list(self.objetos)


class Correo:
    def __init__(self) -> None:
        self.enviados: list[tuple[str, str, str, str]] = []  # para, asunto, texto, clave
        self.intentos: list[tuple[str, str, str, str]] = []
        self.falla: Exception | None = None

    async def enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
        self.intentos.append((para, asunto, texto, clave))
        if self.falla is not None:
            raise self.falla
        self.enviados.append((para, asunto, texto, clave))

    @property
    def asuntos(self) -> list[str]:
        return [asunto for _, asunto, _, _ in self.enviados]


def guardado(
    cuando: datetime, *, nombre: str | None = None, tamano: int = 4096, carpeta: str = "staging"
) -> ObjetoGuardado:
    nombre = respaldo_pruebas.nombre(cuando) if nombre is None else nombre
    return ObjetoGuardado(f"respaldos/{carpeta}/{nombre}", tamano, cuando)


NO_SALEN = "Carta (staging): no salen respaldos de la base"
SIN_MIRAR = "Carta (staging): no puedo comprobar los respaldos"
YA_HAY = "Carta (staging): ya hay respaldo de la base"
PUEDO = "Carta (staging): ya puedo comprobar los respaldos"


class Mundo:
    """Un worker: su vigilante de G1 (que gana el candado) y su revisor de respaldos."""

    def __init__(
        self,
        fabrica: async_sessionmaker[AsyncSession],
        reloj: Reloj,
        r2: R2,
        correo: Correo,
        *,
        con_resend: bool = True,
    ) -> None:
        self.reloj, self.r2, self.correo = reloj, r2, correo
        self.vigilante = Vigilante(
            fabrica,
            URL_PRUEBAS,
            correo if con_resend else None,
            10,
            correo_de_carta=CARTA,
            reloj=reloj.mono,
        )
        self.vigia = VigiaDeRespaldos(
            self.vigilante, lambda: r2, "staging", reloj=reloj.hora, monotono=reloj.mono
        )

    async def ciclo(self) -> None:
        """Lo que hace `TrabajoPeriodico`: primero G1 y después los respaldos."""
        await self.vigilante.revisar()
        await self.vigia.revisar()

    async def tras(self, **cuanto: float) -> None:
        self.reloj.avanzar(**cuanto)
        await self.ciclo()


@pytest.fixture
def reloj() -> Reloj:
    return Reloj()


@pytest.fixture
def r2() -> R2:
    return R2()


@pytest.fixture
def correo() -> Correo:
    return Correo()


@pytest.fixture
async def crear(
    fabrica_sesion: async_sessionmaker[AsyncSession], reloj: Reloj, r2: R2, correo: Correo
) -> AsyncIterator[Any]:
    creados: list[Mundo] = []

    def _crear(**kw: Any) -> Mundo:
        creados.append(Mundo(fabrica_sesion, reloj, r2, correo, **kw))
        return creados[-1]

    yield _crear
    await soltar_y_esperar(*(mundo.vigilante for mundo in creados))


@pytest.fixture
def mundo(crear: Any) -> Mundo:
    creado: Mundo = crear()
    return creado


@pytest.fixture
def sentry() -> Iterator[TransporteEnMemoria]:
    observabilidad.limitador = observabilidad.LimitadorDeEventos()
    dsn = "https://k@o1.ingest.sentry.io/2"
    assert observabilidad.iniciar(Settings(SENTRY_DSN=dsn), transporte=TransporteEnMemoria)
    transporte = sentry_sdk.get_client().transport
    assert isinstance(transporte, TransporteEnMemoria)
    yield transporte
    sentry_sdk.init()


def tipos(sentry: TransporteEnMemoria) -> list[str]:
    return [e["exception"]["values"][-1]["type"] for e in sentry.eventos]


# --- La forma del nombre, atada al guion -----------------------------------------------------


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
def test_lo_que_sube_respaldar_sh_cuenta_como_respaldo(tmp_path: Path, entorno: str) -> None:
    """Se corre el guion de verdad: la carpeta y el nombre salen de él, no de una copia."""
    ambiente = {**respaldo_pruebas.preparar(tmp_path), "ENTORNO": entorno}
    hecho = respaldo_pruebas.correr(respaldo_pruebas.a_las(ambiente, AHORA))
    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    bucket = Path(ambiente["BUCKET"]) / ambiente["R2_BUCKET_PRIVADO"]
    subidos = [
        ObjetoGuardado(
            a.relative_to(bucket).as_posix(),
            a.stat().st_size,
            datetime.fromtimestamp(a.stat().st_mtime, UTC),
        )
        for a in bucket.rglob("*")
        if a.is_file()
    ]
    assert len(subidos) == 1
    assert ultimo_respaldo(subidos, prefijo_de(entorno), AHORA) == AHORA


def test_el_primer_respaldo_por_hora_de_staging_cuenta() -> None:
    """Medido en staging el 24 de diciembre de 2026: nombre y tamaño del de las 04:00 UTC."""
    llego = datetime(2026, 12, 24, 4, 0, 23, tzinfo=UTC)
    objeto = ObjetoGuardado("respaldos/staging/2026-12-24T040020Z.dump.age", 247_873, llego)
    assert ultimo_respaldo([objeto], prefijo_de("staging"), llego) == llego


def test_la_edad_es_la_hora_en_que_llego_no_la_del_nombre() -> None:
    viejo_de_nombre = respaldo_pruebas.nombre(AHORA - timedelta(days=9))
    objeto = guardado(AHORA, nombre=viejo_de_nombre)
    assert ultimo_respaldo([objeto], "respaldos/staging/", AHORA) == AHORA


# --- Al día y atrasado -----------------------------------------------------------------------


async def test_con_un_respaldo_reciente_no_dice_nada(
    mundo: Mundo, sentry: TransporteEnMemoria, caplog: pytest.LogCaptureFixture
) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=1))]
    with caplog.at_level(logging.INFO, "carta.respaldos"):
        await mundo.ciclo()
    assert mundo.r2.listas == ["respaldos/staging/"]
    assert mundo.correo.intentos == [] and sentry.eventos == []
    # Lo único que deja es la línea con la que se comprueba que sí está mirando.
    [linea] = [r for r in caplog.records if r.name == "carta.respaldos"]
    assert linea.levelno == logging.INFO
    assert linea.getMessage() == "respaldos: al día (el último llegó el 2026-12-27 11:00 UTC)"


@pytest.mark.parametrize(("de_mas", "avisa"), [(0, 0), (1, 1)])
async def test_el_limite_son_tres_horas(mundo: Mundo, de_mas: int, avisa: int) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=3, seconds=de_mas))]
    await mundo.ciclo()
    assert len(mundo.correo.enviados) == avisa


async def test_atrasado_manda_un_evento_y_un_correo_que_dice_desde_cuando(
    mundo: Mundo, sentry: TransporteEnMemoria, caplog: pytest.LogCaptureFixture
) -> None:
    ultimo = AHORA - timedelta(hours=5)
    mundo.r2.objetos = [guardado(ultimo), guardado(AHORA - timedelta(hours=30))]
    with caplog.at_level(logging.WARNING):
        await mundo.ciclo()
    [(para, asunto, texto, _)] = mundo.correo.enviados
    assert (para, asunto) == (CARTA, NO_SALEN)
    assert "llegó a R2 el 2026-12-27 07:00 UTC, hace más de 3 horas" in texto
    assert "servicio respaldo" in texto and respaldos.GUIA in texto
    assert tipos(sentry) == ["RespaldoAtrasado"]
    assert respaldo_pruebas.nombre(ultimo) not in texto + str(sentry.eventos) + caplog.text


@pytest.mark.parametrize(
    "objetos",
    [
        pytest.param([], id="lista vacía"),
        pytest.param(
            [
                guardado(AHORA, nombre="2026-12-27T120000Z.dump"),
                guardado(AHORA, nombre="2026-12-27T120000Z.dump.age.tmp"),
                guardado(AHORA, nombre="copia-2026-12-27T120000Z.dump.age"),
                guardado(AHORA, nombre="2026-12-27.dump.age"),
                guardado(AHORA, nombre="sub/2026-12-27T120000Z.dump.age"),
                guardado(AHORA, nombre="notas.txt"),
            ],
            id="otros nombres",
        ),
        pytest.param([guardado(AHORA, carpeta="produccion")], id="de otro ambiente"),
        pytest.param(
            [ObjetoGuardado(respaldo_pruebas.nombre(AHORA), 4096, AHORA)], id="suelto, sin carpeta"
        ),
        pytest.param([guardado(AHORA, tamano=0)], id="vacío"),
        pytest.param([guardado(AHORA + timedelta(hours=2))], id="del futuro"),
    ],
)
async def test_lo_que_no_es_un_respaldo_no_calla_el_aviso(
    mundo: Mundo, objetos: list[ObjetoGuardado]
) -> None:
    mundo.r2.objetos = objetos
    await mundo.ciclo()
    assert mundo.correo.asuntos == [NO_SALEN]
    assert "no hay ningún respaldo de la base de staging" in mundo.correo.enviados[0][2]


async def test_un_reloj_un_poco_adelantado_en_r2_no_avisa(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA + timedelta(minutes=50))]
    await mundo.ciclo()
    assert mundo.correo.intentos == []


async def test_mira_una_vez_por_hora_aunque_el_trabajo_corra_cada_5_minutos(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA)]
    await mundo.ciclo()
    for _ in range(11):
        await mundo.tras(seconds=CINCO_MINUTOS.total_seconds())
    assert len(mundo.r2.listas) == 1
    await mundo.tras(seconds=CINCO_MINUTOS.total_seconds())
    assert len(mundo.r2.listas) == 2


async def test_se_repite_cada_24_horas_y_no_antes(
    mundo: Mundo, sentry: TransporteEnMemoria
) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    for _ in range(23):
        await mundo.tras(hours=1)
    assert len(mundo.correo.enviados) == 1 and len(sentry.eventos) == 1
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN, NO_SALEN]
    assert len(sentry.eventos) == 2
    assert mundo.correo.enviados[0][3] != mundo.correo.enviados[1][3]  # otra clave: otro correo


async def test_al_volver_los_respaldos_avisa_una_vez_y_otra_caida_avisa_en_seguida(
    mundo: Mundo,
) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    mundo.r2.objetos = [guardado(AHORA + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN, YA_HAY]
    assert "llegó a R2 el 2026-12-27 12:30 UTC" in mundo.correo.enviados[1][2]
    await mundo.tras(hours=1)
    assert len(mundo.correo.enviados) == 2
    await mundo.tras(hours=2)  # 3 h 30 min desde el último: otra caída, sin esperar 24 h
    assert mundo.correo.asuntos == [NO_SALEN, YA_HAY, NO_SALEN]


async def test_tras_un_reinicio_repite_lo_que_sigue_atrasado(crear: Any) -> None:
    antes: Mundo = crear()
    antes.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await antes.ciclo()
    # Un rojo suelto (29 de diciembre de 2026, sin repetirse en 460 veces) no dijo si faltó el
    # candado o el correo: cada cosa por su lado.
    assert antes.vigilante.es_lider, "el primero no ganó el candado"
    await soltar_y_esperar(antes.vigilante)
    despues: Mundo = crear()
    await despues.tras(minutes=5)
    assert despues.vigilante.es_lider, "el segundo no ganó el candado"
    assert antes.correo.asuntos == [NO_SALEN, NO_SALEN]


async def test_un_proceso_que_no_aviso_no_dice_que_ya_hay(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA)]
    await mundo.ciclo()
    await mundo.tras(hours=1)
    assert mundo.correo.intentos == []


# --- No se pudo mirar ------------------------------------------------------------------------


async def test_un_corte_corto_de_r2_no_avisa(mundo: Mundo, sentry: TransporteEnMemoria) -> None:
    mundo.r2.objetos = [guardado(AHORA)]
    mundo.r2.error = ErrorAlmacen("EndpointConnectionError")
    await mundo.ciclo()
    await mundo.tras(hours=1)
    await mundo.tras(hours=1)  # 2 h sin poder
    mundo.r2.error, mundo.r2.objetos = None, [guardado(AHORA + timedelta(hours=3))]
    await mundo.tras(hours=1)
    mundo.r2.error = ErrorAlmacen("EndpointConnectionError")
    await mundo.tras(hours=1)  # la cuenta de las 3 h empieza de nuevo
    await mundo.tras(hours=2)
    assert mundo.correo.intentos == [] and sentry.eventos == []


async def test_tres_horas_sin_poder_mirar_es_su_propio_aviso(
    mundo: Mundo, sentry: TransporteEnMemoria, caplog: pytest.LogCaptureFixture
) -> None:
    mundo.r2.error = RuntimeError(f"{DE_BOTO} {BUCKET}")
    with caplog.at_level(logging.WARNING):
        await mundo.ciclo()
        await mundo.tras(hours=1)
        await mundo.tras(hours=1)
        assert mundo.correo.intentos == [] and sentry.eventos == []
        await mundo.tras(hours=1)
    [(_, asunto, texto, _)] = mundo.correo.enviados
    assert asunto == SIN_MIRAR
    assert "desde el 2026-12-27 12:00 UTC" in texto and "No quiere decir que falten" in texto
    assert tipos(sentry) == ["RespaldosSinMirar"]
    todo = texto + str(sentry.eventos) + caplog.text
    assert BUCKET not in todo and DE_BOTO not in todo
    assert "no se pudo mirar la lista (RuntimeError)" in caplog.text
    for _ in range(23):
        await mundo.tras(hours=1)
    assert len(mundo.correo.enviados) == 1
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [SIN_MIRAR, SIN_MIRAR]


async def test_si_no_se_puede_ni_armar_el_almacen_tambien_cuenta_como_no_mirar(
    mundo: Mundo,
) -> None:
    def sin_almacen() -> Any:
        raise ValueError("configuración")

    mundo.vigia._almacen = sin_almacen
    await mundo.ciclo()
    await mundo.tras(hours=3)
    assert mundo.correo.asuntos == [SIN_MIRAR]


async def test_tras_no_poder_mirar_dice_si_ademas_faltan_o_si_ya_hay(mundo: Mundo) -> None:
    mundo.r2.error = ErrorAlmacen("ClientError")
    await mundo.ciclo()
    await mundo.tras(hours=3)
    mundo.r2.error = None  # se puede mirar y resulta que no hay ninguno: aviso aparte, ya
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [SIN_MIRAR, NO_SALEN]
    mundo.r2.objetos = [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [SIN_MIRAR, NO_SALEN, YA_HAY]


async def test_el_log_dice_de_que_tipo_fue_el_fallo(
    mundo: Mundo, caplog: pytest.LogCaptureFixture
) -> None:
    """Es lo que la guía manda leer: el tipo de `boto3`, no el de la envoltura."""
    mundo.r2.error = ErrorAlmacen("ClientError")
    with caplog.at_level(logging.WARNING, "carta.respaldos"):
        await mundo.ciclo()
    assert "no se pudo mirar la lista (ClientError)" in caplog.text


async def test_otra_vez_sin_poder_mirar_el_mismo_dia_vuelve_a_avisar(mundo: Mundo) -> None:
    mundo.r2.error = ErrorAlmacen("ClientError")
    await mundo.ciclo()
    await mundo.tras(hours=3)
    mundo.r2.error, mundo.r2.objetos = None, [guardado(mundo.reloj.ahora + timedelta(hours=1))]
    await mundo.tras(hours=1)  # una lectura buena
    mundo.r2.error = ErrorAlmacen("ClientError")
    await mundo.tras(hours=1)
    await mundo.tras(hours=3)
    assert mundo.correo.asuntos == [SIN_MIRAR, PUEDO, SIN_MIRAR]


@pytest.mark.parametrize("atraso_sin_correo", [False, True])
async def test_si_solo_se_supo_que_no_podia_mirar_el_cierre_no_dice_que_algo_se_detuvo(
    mundo: Mundo, atraso_sin_correo: bool
) -> None:
    mundo.r2.error = ErrorAlmacen("ClientError")
    await mundo.ciclo()
    await mundo.tras(hours=3)
    mundo.r2.error = None
    if atraso_sin_correo:  # al poder mirar faltaban, pero ese aviso no salió
        mundo.correo.falla = ErrorCorreo("Resend respondió 500")
        await mundo.tras(hours=1)
        mundo.correo.falla = None
    mundo.r2.objetos = [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [SIN_MIRAR, PUEDO]
    texto = mundo.correo.enviados[-1][2]
    assert "ya puedo comprobar los respaldos" in texto and "llegó a R2 el 2026-12-27" in texto
    assert "servicio respaldo" not in texto and "detuvo" not in texto


async def test_si_se_supo_que_faltaban_el_cierre_dice_que_ya_hay(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    mundo.r2.error = ErrorAlmacen("ClientError")
    await mundo.tras(hours=1)
    await mundo.tras(hours=3)
    mundo.r2.error, mundo.r2.objetos = None, [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN, SIN_MIRAR, YA_HAY]


async def test_el_cierre_de_una_averia_no_lleva_lo_que_se_supo_de_la_anterior(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    mundo.r2.objetos = [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)  # cerrada
    mundo.r2.error = ErrorAlmacen("ClientError")
    await mundo.tras(hours=1)
    await mundo.tras(hours=3)
    mundo.r2.error, mundo.r2.objetos = None, [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN, YA_HAY, SIN_MIRAR, PUEDO]


async def test_un_fallo_al_avisar_no_arrastra_el_de_r2(
    mundo: Mundo, sentry: TransporteEnMemoria, caplog: pytest.LogCaptureFixture
) -> None:
    """Con R2 y Resend caídos a la vez, el error del correo no lleva encadenado el de `boto3`,
    que puede traer el *endpoint* con el id de la cuenta."""
    mundo.r2.error = ValueError(f"{DE_BOTO} {BUCKET}")
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    with caplog.at_level(logging.WARNING):
        await mundo.ciclo()
        await mundo.tras(hours=3)
    assert len(mundo.correo.intentos) == 1 and "ErrorCorreo" in tipos(sentry)
    todo = caplog.text + str(sentry.eventos)
    assert BUCKET not in todo and DE_BOTO not in todo


# --- El correo que no sale -------------------------------------------------------------------


@pytest.mark.parametrize("pudo_salir", [False, True])
async def test_un_correo_sin_confirmar_no_cuenta_y_se_repite_con_la_misma_clave(
    mundo: Mundo, sentry: TransporteEnMemoria, pudo_salir: bool
) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    mundo.correo.falla = ErrorCorreo("Resend respondió 500", pudo_salir=pudo_salir)
    await mundo.ciclo()
    await mundo.tras(hours=1)
    mundo.correo.falla = None
    await mundo.tras(hours=1)
    await mundo.tras(hours=1)
    assert len(mundo.correo.intentos) == 3 and len(mundo.correo.enviados) == 1
    assert len({(i[1], i[2], i[3]) for i in mundo.correo.intentos}) == 1
    assert tipos(sentry).count("RespaldoAtrasado") == 1
    assert mundo.vigilante._correos_en_el_tope_comun() == 1


async def test_si_el_aviso_quiza_salio_tambien_se_avisa_la_vuelta(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    mundo.correo.falla = ErrorCorreo("sin respuesta", pudo_salir=True)
    await mundo.ciclo()
    mundo.correo.falla = None
    mundo.r2.objetos = [guardado(AHORA + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [YA_HAY]


async def test_si_el_aviso_seguro_no_salio_no_se_avisa_la_vuelta(
    mundo: Mundo, caplog: pytest.LogCaptureFixture
) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    mundo.correo.falla = ErrorCorreo("no conectó")
    await mundo.ciclo()
    mundo.correo.falla = None
    mundo.r2.objetos = [guardado(AHORA + timedelta(minutes=30))]
    with caplog.at_level(logging.WARNING, "carta.respaldos"):
        await mundo.tras(hours=1)
    assert mundo.correo.enviados == []
    assert "ya hay un respaldo reciente" in caplog.text


async def test_la_vuelta_que_falla_se_reintenta_y_se_descarta_si_vuelve_a_faltar(
    mundo: Mundo,
) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    mundo.r2.objetos = [guardado(AHORA + timedelta(minutes=30))]
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    await mundo.tras(hours=1)
    await mundo.tras(hours=1)
    assert [i[1] for i in mundo.correo.intentos] == [NO_SALEN, YA_HAY, YA_HAY]
    assert mundo.correo.intentos[1][3] == mundo.correo.intentos[2][3]
    mundo.correo.falla = None
    await mundo.tras(hours=2)  # ya pasaron 3 h 30 min: el «ya hay» dejó de ser cierto
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN, NO_SALEN]


async def test_la_vuelta_que_no_salio_no_sale_despues_con_la_hora_vieja(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    mundo.r2.objetos = [guardado(AHORA + timedelta(minutes=30))]
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    await mundo.tras(hours=1)  # la vuelta no sale
    await mundo.tras(hours=3)  # otra caída, y su aviso tampoco sale
    mundo.correo.falla = None
    mundo.r2.objetos = [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN, YA_HAY]
    assert "llegó a R2 el 2026-12-27 16:30 UTC" in mundo.correo.enviados[-1][2]


async def test_si_el_texto_cambia_el_pendiente_es_otro_correo(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    await mundo.ciclo()
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=3, minutes=30))]  # llegó otro, ya viejo
    await mundo.tras(hours=1)
    [primero, segundo] = mundo.correo.intentos
    assert "08:00 UTC" in primero[2] and "08:30 UTC" in segundo[2]
    assert primero[3] != segundo[3]


async def test_un_pendiente_de_mas_de_24_horas_cambia_de_clave(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    await mundo.ciclo()
    for _ in range(24):
        await mundo.tras(hours=1)
    claves = [intento[3] for intento in mundo.correo.intentos]
    assert len(claves) == 25 and len(set(claves[:24])) == 1 and claves[24] != claves[0]


async def test_un_ya_hay_que_no_sale_caduca_a_las_24_horas(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    for _ in range(30):
        mundo.r2.objetos = [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
        await mundo.tras(hours=1)
    vueltas = [i for i in mundo.correo.intentos if i[1] == YA_HAY]
    assert len(vueltas) == 24 and len({i[3] for i in vueltas}) == 1
    mundo.correo.falla = None
    mundo.r2.objetos = [guardado(mundo.reloj.ahora + timedelta(minutes=30))]
    await mundo.tras(hours=1)
    assert mundo.correo.asuntos == [NO_SALEN]


async def test_sin_resend_quedan_el_evento_y_el_log(
    crear: Any, sentry: TransporteEnMemoria
) -> None:
    mundo: Mundo = crear(con_resend=False)
    await mundo.ciclo()
    await mundo.tras(hours=1)
    assert tipos(sentry) == ["RespaldoAtrasado"]
    mundo.r2.objetos = [guardado(mundo.reloj.ahora)]
    await mundo.tras(hours=1)
    assert mundo.correo.intentos == [] and mundo.vigia._vuelta is None


async def test_respeta_el_retry_after(mundo: Mundo) -> None:
    vigilante, reloj, correo = mundo.vigilante, mundo.reloj, mundo.correo
    correo.falla = ErrorCorreo("429", culpa=Culpa.CUENTA, esperar_s=1800)
    assert await vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.NO
    correo.falla = None
    reloj.avanzar(minutes=29)
    assert await vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.NO
    assert len(correo.intentos) == 1
    reloj.avanzar(minutes=1)
    assert await vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.ENVIADO


async def test_una_direccion_rechazada_no_se_insiste_hasta_manana(mundo: Mundo) -> None:
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    mundo.correo.falla = ErrorCorreo("422", culpa=Culpa.DIRECCION)
    await mundo.ciclo()
    for _ in range(23):
        await mundo.tras(hours=1)
    assert len(mundo.correo.intentos) == 1
    mundo.correo.falla = None
    await mundo.tras(hours=2)
    assert len(mundo.correo.enviados) == 1


async def test_cuenta_en_el_tope_comun_y_el_primero_sale_aunque_este_lleno(mundo: Mundo) -> None:
    await mundo.ciclo()  # sin respaldos: el primero del día
    vigilante = mundo.vigilante
    assert vigilante._correos_en_el_tope_comun() == 1
    vigilante._correos = {UUID(int=1): deque([mundo.reloj.mono()] * 80)}
    vigilante._a_carta.clear()
    assert await vigilante.avisar_a_carta("a", "t", "k1") is EnvioACarta.ENVIADO
    assert await vigilante.avisar_a_carta("b", "t", "k2") is EnvioACarta.NO
    assert await vigilante.avisar_a_carta("a", "t", "k1") is EnvioACarta.ENVIADO  # repetir
    assert vigilante._correos_en_el_tope_comun() == alertas.MAX_CORREOS_DEL_PROCESO + 1
    mundo.reloj.avanzar(hours=25)
    vigilante._olvidar_lo_viejo()
    assert vigilante._correos_en_el_tope_comun() == 0


async def test_un_aviso_a_carta_ocupa_sitio_en_el_tope_de_g1(mundo: Mundo) -> None:
    vigilante, ahora, suyo = mundo.vigilante, mundo.reloj.mono(), UUID(int=1)
    otros = alertas.MAX_CORREOS_DEL_PROCESO - 2
    vigilante._correos = {suyo: deque([ahora]), UUID(int=2): deque([ahora] * otros)}
    assert vigilante._tope_alcanzado(suyo, set()) is None
    assert await vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.ENVIADO
    assert vigilante._tope_alcanzado(suyo, set()) == "TOPE_COMUN_DE_CORREOS"


async def test_sin_correo_de_operacion_no_intenta_nada(mundo: Mundo) -> None:
    mundo.vigilante.correo_de_carta = None
    assert await mundo.vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.SIN_CORREO
    assert mundo.correo.intentos == []


async def test_un_fallo_al_mandarlo_queda_en_sentry(
    mundo: Mundo, sentry: TransporteEnMemoria
) -> None:
    mundo.correo.falla = ErrorCorreo("Resend respondió 500")
    assert await mundo.vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.NO
    assert tipos(sentry) == ["ErrorCorreo"]
    assert mundo.vigilante._correos_en_el_tope_comun() == 0


async def test_el_que_quiza_salio_ocupa_sitio(mundo: Mundo) -> None:
    mundo.correo.falla = ErrorCorreo("sin respuesta", pudo_salir=True)
    assert await mundo.vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.QUIZA
    assert mundo.vigilante._correos_en_el_tope_comun() == 1


async def test_un_envio_bueno_quita_a_carta_de_los_que_cortaron(mundo: Mundo) -> None:
    mundo.correo.falla = ErrorCorreo("401", culpa=Culpa.CUENTA)
    assert await mundo.vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.NO
    assert None in mundo.vigilante._cortaron
    mundo.correo.falla = None
    assert await mundo.vigilante.avisar_a_carta("a", "t", "k") is EnvioACarta.ENVIADO
    assert None not in mundo.vigilante._cortaron


async def test_pasadas_24_horas_el_aviso_vuelve_a_ser_el_primero(mundo: Mundo) -> None:
    vigilante = mundo.vigilante
    assert await vigilante.avisar_a_carta("a", "t", "k1") is EnvioACarta.ENVIADO
    mundo.reloj.avanzar(hours=25)
    lleno = [mundo.reloj.mono()] * alertas.MAX_CORREOS_DEL_PROCESO
    vigilante._correos = {UUID(int=1): deque(lleno)}
    assert await vigilante.avisar_a_carta("b", "t", "k2") is EnvioACarta.ENVIADO


# --- Un solo aviso entre workers -------------------------------------------------------------


async def test_con_dos_workers_sale_un_solo_aviso(crear: Any, sentry: TransporteEnMemoria) -> None:
    uno: Mundo = crear()
    dos: Mundo = crear()
    for mundo in (uno, dos, uno, dos):
        await mundo.ciclo()
    assert len(uno.r2.listas) == 1
    assert uno.correo.asuntos == [NO_SALEN] and len(sentry.eventos) == 1
    assert uno.vigilante.es_lider and not dos.vigilante.es_lider


async def test_quien_pierde_el_candado_no_cuenta_el_tiempo_que_no_miro(crear: Any) -> None:
    uno: Mundo = crear()
    uno.r2.error = ErrorAlmacen("ClientError")
    await uno.ciclo()
    await soltar_y_esperar(uno.vigilante)
    uno.reloj.avanzar(hours=4)
    await uno.vigia.revisar()  # sin el candado: ni mira ni cuenta
    assert len(uno.r2.listas) == 1
    await uno.ciclo()  # lo recupera: las 3 h vuelven a empezar
    assert len(uno.r2.listas) == 2
    assert uno.correo.intentos == []


async def _cambiar_de_manos(de: Mundo, a: Mundo) -> None:
    await soltar_y_esperar(de.vigilante)
    await a.ciclo()
    await de.ciclo()  # ya no lo tiene, y se entera
    assert a.vigilante.es_lider and not de.vigilante.es_lider


async def test_al_recuperar_el_candado_avisa_la_averia_nueva(
    crear: Any, sentry: TransporteEnMemoria
) -> None:
    a: Mundo = crear()
    b: Mundo = crear()
    a.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await a.ciclo()
    a.reloj.avanzar(hours=1)
    await _cambiar_de_manos(a, b)  # B no sabe que ya se avisó
    a.r2.objetos = [guardado(a.reloj.ahora + timedelta(hours=2))]
    await b.tras(hours=2)  # vuelven
    await b.tras(hours=3, minutes=30)  # y dejan de salir otra vez
    await _cambiar_de_manos(b, a)
    assert a.correo.asuntos == [NO_SALEN, NO_SALEN, YA_HAY, NO_SALEN, NO_SALEN]
    assert tipos(sentry) == ["RespaldoAtrasado"] * 4


async def test_al_recuperar_el_candado_el_no_poder_mirar_cuenta_de_nuevo(crear: Any) -> None:
    a: Mundo = crear()
    b: Mundo = crear()
    a.r2.error = ErrorAlmacen("ClientError")
    await a.ciclo()
    await a.tras(hours=3)
    a.r2.error, a.r2.objetos = None, [guardado(a.reloj.ahora + timedelta(hours=1))]
    await _cambiar_de_manos(a, b)
    a.reloj.avanzar(hours=5)
    a.r2.error = ErrorAlmacen("ClientError")
    await _cambiar_de_manos(b, a)
    await a.tras(hours=3)
    assert a.correo.asuntos == [SIN_MIRAR, SIN_MIRAR]


async def test_al_recuperar_el_candado_no_repite_un_ya_hay(
    crear: Any, caplog: pytest.LogCaptureFixture
) -> None:
    a: Mundo = crear()
    b: Mundo = crear()
    a.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await a.ciclo()
    a.reloj.avanzar(hours=1)
    await _cambiar_de_manos(a, b)
    a.r2.objetos = [guardado(a.reloj.ahora + timedelta(minutes=30))]
    await b.tras(hours=1)
    a.reloj.avanzar(hours=72)
    a.r2.objetos = [guardado(a.reloj.ahora)]
    caplog.clear()
    with caplog.at_level(logging.WARNING, "carta.respaldos"):
        await _cambiar_de_manos(b, a)
    assert a.correo.asuntos == [NO_SALEN, NO_SALEN, YA_HAY]
    assert "ya hay un respaldo reciente" not in caplog.text


async def test_al_recuperar_el_candado_no_arrastra_lo_que_se_habia_contado(crear: Any) -> None:
    """Ni un cierre que quedó sin salir ni el recuerdo de que se supo que faltaban."""
    a: Mundo = crear()
    b: Mundo = crear()
    a.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await a.ciclo()
    a.r2.objetos = [guardado(AHORA + timedelta(minutes=30))]
    a.correo.falla = ErrorCorreo("Resend respondió 500")
    await a.tras(hours=1)  # el «ya hay» queda pendiente
    a.correo.falla = None
    await _cambiar_de_manos(a, b)
    miradas = len(a.r2.listas)
    await _cambiar_de_manos(b, a)
    assert len(a.r2.listas) == miradas + 1  # mira en el acto, sin esperar su hora
    assert a.correo.asuntos == [NO_SALEN]
    a.r2.error = ErrorAlmacen("ClientError")
    await a.tras(hours=1)
    await a.tras(hours=3)
    a.r2.error, a.r2.objetos = None, [guardado(a.reloj.ahora + timedelta(minutes=30))]
    await a.tras(hours=1)
    assert a.correo.asuntos == [NO_SALEN, SIN_MIRAR, PUEDO]


async def test_un_parpadeo_del_candado_no_repite_el_aviso(
    mundo: Mundo, sentry: TransporteEnMemoria
) -> None:
    """La conexión del candado cae y el mismo worker lo recupera en la misma llamada."""
    mundo.r2.objetos = [guardado(AHORA - timedelta(hours=4))]
    await mundo.ciclo()
    await _terminar_backend(mundo.vigilante)
    await mundo.tras(hours=1)
    assert mundo.vigilante.es_lider and len(mundo.r2.listas) == 2
    assert mundo.correo.asuntos == [NO_SALEN] and len(sentry.eventos) == 1


# --- Dónde corre y qué no estorba ------------------------------------------------------------


@pytest.mark.parametrize(
    ("entorno", "en_nube", "corre"),
    [
        ("desarrollo", True, False),
        ("pruebas", True, False),
        ("staging", False, False),
        ("produccion", False, False),
        ("staging", True, True),
        ("produccion", True, True),
    ],
)
def test_solo_en_staging_y_produccion_con_r2(entorno: str, en_nube: bool, corre: bool) -> None:
    ajustes: Any = SimpleNamespace(ENTORNO=entorno, almacen_en_nube=en_nube)
    vigia = VigiaDeRespaldos.desde_settings(SimpleNamespace(), ajustes)  # type: ignore[arg-type]
    assert (vigia is not None) == corre
    if vigia is not None:
        assert vigia.prefijo == f"respaldos/{entorno}/"


@pytest.mark.parametrize(("hace_horas", "avisos"), [(1, []), (5, [NO_SALEN])])
async def test_sin_inyectar_nada_usa_la_hora_de_verdad_y_el_almacen_de_la_app(
    mundo: Mundo,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    hace_horas: int,
    avisos: list[str],
) -> None:
    mundo.r2.objetos = [guardado(datetime.now(UTC) - timedelta(hours=hace_horas))]
    monkeypatch.setattr(assets, "_almacen", mundo.r2)
    ajustes: Any = SimpleNamespace(ENTORNO="staging", almacen_en_nube=True)
    vigia = VigiaDeRespaldos.desde_settings(mundo.vigilante, ajustes)
    assert vigia is not None
    await mundo.vigilante.revisar()
    with caplog.at_level(logging.INFO, "carta.respaldos"):
        await vigia.revisar()
    assert mundo.r2.listas == ["respaldos/staging/"] and mundo.correo.asuntos == avisos
    assert ("respaldos: al día" in caplog.text) == (not avisos)
    assert vigia._monotono is time.monotonic
    antes = vigia.reloj()
    await asyncio.sleep(0.02)
    assert antes.utcoffset() == timedelta(0) and vigia.reloj() > antes


async def test_el_lifespan_lo_instala_con_el_vigilante_de_g1(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _Tarea.instancias = []

    class TrabajoFalso(_Tarea):
        pass

    async def sin_cerrar_la_base() -> None:
        return None

    creado = object()
    visto: list[tuple[Any, Any]] = []

    def desde_settings(vigilante: Any, ajustes: Any) -> object:
        visto.append((vigilante, ajustes))
        return creado

    monkeypatch.setattr(main.procesador, "Procesador", _Tarea)
    monkeypatch.setattr(main.avisos, "Escucha", _Tarea)
    monkeypatch.setattr(main.sesion, "TrabajoPeriodico", TrabajoFalso)
    monkeypatch.setattr(main, "close_db", sin_cerrar_la_base)
    monkeypatch.setattr(main.respaldos.VigiaDeRespaldos, "desde_settings", desde_settings)
    aplicacion = main.create_app()
    async with main.lifespan(aplicacion):
        [trabajo] = [t for t in _Tarea.instancias if isinstance(t, TrabajoFalso)]
        assert trabajo.kwargs["respaldos"] is creado
        assert visto == [(trabajo.kwargs["vigilante"], settings)]


@pytest.mark.parametrize(
    ("rota", "linea"),
    [("g1", "falló la revisión de G1"), ("respaldos", "falló la revisión de los respaldos")],
)
async def test_va_despues_de_g1_y_el_fallo_de_uno_no_detiene_a_los_demas(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    rota: str,
    linea: str,
) -> None:
    orden: list[str] = []

    class G1:
        async def revisar(self) -> None:
            orden.append("g1")
            if rota == "g1":
                raise RuntimeError("roto")

        async def soltar(self) -> None:
            return None

    class Roto:
        async def revisar(self) -> None:
            orden.append("respaldos")
            if rota == "respaldos":
                raise RuntimeError("roto")

    async def borrar(self: Any) -> None:
        orden.append("fotos")

    monkeypatch.setattr(servicio_sesion.TrabajoPeriodico, "_borrar_fotos_sin_uso", borrar)
    trabajo = servicio_sesion.TrabajoPeriodico(
        fabrica_sesion,
        vigilante=G1(),  # type: ignore[arg-type]
        respaldos=Roto(),  # type: ignore[arg-type]
    )
    await trabajo.ciclo()
    assert orden == ["g1", "respaldos", "fotos"]
    assert linea in caplog.text


def test_la_guia_que_cita_el_correo_existe() -> None:
    citada = re.match(r"sección ([A-Z]), punto ([0-9]+),", respaldos.GUIA)
    assert citada is not None
    letra, punto = citada.groups()
    texto = (RAIZ / "deploy/railway/README.md").read_text(encoding="utf-8")
    seccion = texto.split(f"\n## {letra}.", 1)[1].split("\n## ", 1)[0]
    marca = f"\n**{punto}. "
    assert marca in seccion and "respaldos" in seccion.split(marca, 1)[1]


# --- La lista de R2 --------------------------------------------------------------------------

PUBLICO, PRIVADO = "carta-publico", BUCKET
PREFIJO = "respaldos/staging/"


@pytest.fixture(scope="module")
def s3_falso() -> Iterator[str]:
    """Con más de mil objetos que ordenan antes que cualquier respaldo: el bueno va en la
    segunda página."""
    servidor = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    servidor.start()
    host, puerto = servidor.get_host_and_port()
    endpoint = f"http://{host}:{puerto}"
    admin = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id="prueba",
        aws_secret_access_key="prueba",
        region_name="us-east-1",
    )
    admin.create_bucket(Bucket=PRIVADO)
    for n in range(1005):
        admin.put_object(Bucket=PRIVADO, Key=f"{PREFIJO}0000-{n:04d}", Body=b"x")
    admin.put_object(Bucket=PRIVADO, Key=f"{PREFIJO}2026-12-27T120000Z.dump.age", Body=b"age")
    admin.put_object(Bucket=PRIVADO, Key="respaldos/produccion/otro", Body=b"x")
    try:
        yield endpoint
    finally:
        servidor.stop()


def _s3(endpoint: str, **cambios: Any) -> AlmacenS3:
    datos: dict[str, Any] = {
        "endpoint": endpoint,
        "llave_id": "prueba",
        "llave_secreta": "prueba",
        "bucket_publico": PUBLICO,
        "bucket_privado": PRIVADO,
        "url_publica": "https://img.pruebas.carta",
        "plazo_conexion": 1.0,
        "plazo_lectura": 5.0,
        "intentos": 1,
    }
    datos.update(cambios)
    return AlmacenS3(**datos)


class _SoloLista:
    """El cliente de `boto3` sin nada más que `LIST`."""

    def __init__(self, cliente: Any) -> None:
        self._cliente = cliente
        self.llamadas = 0

    def list_objects_v2(self, **kw: Any) -> Any:
        self.llamadas += 1
        return self._cliente.list_objects_v2(**kw)

    def __getattr__(self, nombre: str) -> Any:
        raise AssertionError(f"la lista no debe llamar a {nombre}")


async def test_la_lista_pagina_y_solo_usa_list(s3_falso: str) -> None:
    almacen = _s3(s3_falso)
    cliente = almacen._cliente = _SoloLista(almacen._cliente)
    objetos = await almacen.listar_privado(PREFIJO)
    assert len(objetos) == 1006 and cliente.llamadas == 2
    ahora = datetime.now(UTC)
    ultimo = ultimo_respaldo(objetos, PREFIJO, ahora)
    assert ultimo is not None and abs(ahora - ultimo) < timedelta(minutes=10)
    [bueno] = [o for o in objetos if o.clave.endswith(".dump.age")]
    assert bueno.tamano == 3


async def test_con_mas_paginas_de_las_que_caben_es_un_error_no_una_lista_a_medias(
    s3_falso: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(assets, "MAX_PAGINAS_DE_LISTA", 1)
    with pytest.raises(ErrorAlmacen, match="^DemasiadasPaginas$"):
        await _s3(s3_falso).listar_privado(PREFIJO)


async def _exigir_error_sin_detalles(almacen: AlmacenS3) -> str:
    with pytest.raises(ErrorAlmacen) as fallo:
        await almacen.listar_privado(PREFIJO)
    assert BUCKET not in str(fallo.value)
    assert fallo.value.__cause__ is None and fallo.value.__suppress_context__
    return str(fallo.value)


async def test_sin_bucket_es_un_error_sin_su_nombre(s3_falso: str) -> None:
    sin_bucket = _s3(s3_falso, bucket_privado=BUCKET + "-no-existe")
    assert await _exigir_error_sin_detalles(sin_bucket) == "NoSuchBucket"


async def test_r2_caido_es_un_error() -> None:
    with socket.socket() as libre:
        libre.bind(("127.0.0.1", 0))
        puerto = libre.getsockname()[1]
    await _exigir_error_sin_detalles(_s3(f"http://127.0.0.1:{puerto}"))


async def test_r2_lento_se_corta_por_el_plazo_de_toda_la_lista(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(assets, "PLAZO_ALMACEN_SEGUNDOS", 0.3)
    with socket.socket() as mudo:  # acepta (lo hace el sistema) y nunca contesta
        mudo.bind(("127.0.0.1", 0))
        mudo.listen()
        almacen = _s3(f"http://127.0.0.1:{mudo.getsockname()[1]}", plazo_lectura=2.0)
        inicio = asyncio.get_running_loop().time()
        assert await _exigir_error_sin_detalles(almacen) == "TimeoutError"
        assert asyncio.get_running_loop().time() - inicio < 1.5


class _DosPaginasLentas:
    """Dos páginas de 0.25 s: cada una cabe en el plazo, las dos no."""

    def __init__(self) -> None:
        self.llamadas = 0

    def list_objects_v2(self, **kw: Any) -> Any:
        self.llamadas += 1
        time.sleep(0.25)
        if self.llamadas == 1:
            return {"IsTruncated": True, "NextContinuationToken": "sigue"}
        return {"IsTruncated": False}


async def test_el_plazo_no_se_reinicia_en_cada_pagina(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(assets, "PLAZO_ALMACEN_SEGUNDOS", 0.4)
    almacen = _s3("http://127.0.0.1:9")
    almacen._cliente = _DosPaginasLentas()
    assert await _exigir_error_sin_detalles(almacen) == "TimeoutError"


class _Portal(BaseHTTPRequestHandler):
    """Un 200 que no es la respuesta de S3 (un portal, un proxy): no es «no hay respaldos»."""

    cuerpo = b""

    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("Content-Length", str(len(self.cuerpo)))
        self.end_headers()
        self.wfile.write(self.cuerpo)

    def log_message(self, *args: Any) -> None:
        return None


@pytest.mark.parametrize(
    "cuerpo", [b"", b"<html><body>mantenimiento</body></html>", b"<a></a>", b"no es xml"]
)
async def test_una_respuesta_que_no_es_de_s3_es_un_error(cuerpo: bytes) -> None:
    servidor = ThreadingHTTPServer(("127.0.0.1", 0), type("P", (_Portal,), {"cuerpo": cuerpo}))
    hilo = threading.Thread(target=servidor.serve_forever, daemon=True)
    hilo.start()
    try:
        await _exigir_error_sin_detalles(_s3(f"http://127.0.0.1:{servidor.server_address[1]}"))
    finally:
        servidor.shutdown()
        servidor.server_close()


async def test_el_almacen_local_lista_su_carpeta(tmp_path: Path) -> None:
    almacen = AlmacenLocal(tmp_path, "https://img.pruebas.carta")
    assert await almacen.listar_privado(PREFIJO) == []
    carpeta = tmp_path / "privado" / "respaldos" / "staging"
    carpeta.mkdir(parents=True)
    (carpeta / "2026-12-27T120000Z.dump.age").write_bytes(b"age")
    [objeto] = await almacen.listar_privado(PREFIJO)
    assert (objeto.clave, objeto.tamano) == (PREFIJO + "2026-12-27T120000Z.dump.age", 3)
    assert objeto.modificado_en.tzinfo is not None


@pytest.mark.parametrize("prefijo", ["", "respaldos", "../respaldos/", "/respaldos/"])
async def test_la_lista_exige_una_carpeta(tmp_path: Path, prefijo: str) -> None:
    with pytest.raises(ValueError):
        await AlmacenLocal(tmp_path, "https://img.pruebas.carta").listar_privado(prefijo)
    with pytest.raises(ValueError):
        await _s3("http://127.0.0.1:9").listar_privado(prefijo)
