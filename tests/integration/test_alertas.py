"""T-4.61 · las comandas sin atender: al personal en turno, después al dueño, y el correo sólo si está
encendido (US-45, Spec 007, ADR-025 §5 y §10). Lo del correo de T-4.29 está en `test_g1.py`.

La prueba entera es una transacción y `now()` no avanza: `Sala.pasan` mueve hacia atrás lo que la base
recuerda y hacia adelante el reloj del proceso, que es lo mismo visto desde la revisión.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import observabilidad
from app.core.config import Settings
from app.core.metricas import Metricas
from app.core.seguridad import COOKIE_PERSONAL, VIGENCIA_PERSONAL
from app.core.webpush import Mensajero
from app.db import async_session
from app.db.models import (
    AparatoPersonal,
    AvisoComanda,
    Comanda,
    OperadorRestaurante,
    PersonalRestaurante,
    Restaurante,
    SesionGrupal,
    SuscripcionAviso,
    SuscripcionPersonal,
)
from app.main import app
from app.services import alertas, comanda, telefonos_comun, telefonos_dueno, telefonos_personal
from app.services.alertas import Culpa, ErrorCorreo, Vigilante
from app.services.sesion import TrabajoPeriodico
from app.services.telefonos_dueno import obtener_mensajero
from tests import fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, galleta
from tests.auth_pruebas import cabecera_de
from tests.avisos_pruebas import MesaConfirmada
from tests.bd_pruebas import url_de_pruebas
from tests.candado_pruebas import soltar_y_esperar
from tests.correo_pruebas import comprobado
from tests.push_pruebas import (
    Navegador,
    ServicioFalso,
    con_estado,
    conectado,
    llave_nueva,
    sin_respuesta,
)

ACUSE_DEL_DUENO = "/api/v1/admin/avisos/acuse"
ACUSE_DEL_PERSONAL = "/api/v1/op/avisos/acuse"
CARTA = "operacion@carta.example"


class Muere(BaseException):
    """El proceso se acabó ahí: nadie la atrapa."""


@dataclass
class Correo:
    """Un Resend que apunta a quién le llegó. `falla`, con qué contesta; `al_llegar` corre una vez, con el
    primero, y `al_salir` cuando ya aceptó."""

    llegaron: list[tuple[str, str]] = field(default_factory=list)
    claves: list[str] = field(default_factory=list)
    falla: Exception | None = None
    al_llegar: Callable[[], Awaitable[None]] | None = None
    al_salir: Callable[[], None] | None = None

    async def enviar(self, para: str, asunto: str, texto: str, clave: str) -> None:
        if self.al_llegar is not None:
            ahora, self.al_llegar = self.al_llegar, None
            await ahora()
        if self.falla is not None:
            raise self.falla
        self.llegaron.append((para, texto))
        self.claves.append(clave)
        if self.al_salir is not None:
            self.al_salir()

    def nuevos(self) -> list[str]:
        """A quién le llegó desde la última vez que se preguntó."""
        vistos, self.llegaron = self.llegaron, []
        return [para for para, _ in vistos]


async def en_turno(
    s: AsyncSession, de: Restaurante, mensajero: Mensajero, clase: str = "android"
) -> Navegador:
    """Un aparato con los avisos activados y alguien del personal con su sesión abierta. Confirma."""
    persona = await fabricas.crear_personal(s, de)
    aparato, _ = await autorizar(s, de.id)
    navegador = Navegador.nuevo(clase)
    await s.execute(
        update(AparatoPersonal)
        .where(AparatoPersonal.id == aparato.id)
        .values(ultima_persona_id=persona.id, sesion_emitida_en=func.clock_timestamp())
        .execution_options(synchronize_session=False)
    )
    s.add(
        SuscripcionPersonal(
            restaurante_id=de.id,
            aparato_id=aparato.id,
            destino_huella=hashlib.sha256(navegador.destino.encode()).hexdigest(),
            llave_huella=mensajero.llave.huella,
            **navegador.datos,
        )
    )
    await s.commit()
    return navegador


@dataclass
class Sala:
    cliente: AsyncClient
    s: AsyncSession
    fabrica: async_sessionmaker[AsyncSession]
    push: ServicioFalso
    mensajero: Mensajero
    reloj: dict[str, float] = field(default_factory=lambda: {"t": 1000.0})
    correo: Correo | None = field(default_factory=Correo)
    vigilantes: list[Vigilante] = field(default_factory=list)
    vistos: int = 0

    # --- Quiénes ------------------------------------------------------------------------------

    async def restaurante(self, correo: str | None = None, **valores: Any) -> Restaurante:
        return await fabricas.crear_restaurante(self.s, **(comprobado(correo) | valores))

    async def comanda(
        self, de: Restaurante, minutos: float = 12, numero: int | None = None
    ) -> UUID:
        """Una mesa que acaba de abrir, con una comanda de hace `minutos`."""
        mesa = await fabricas.crear_mesa(self.s, de, **({"numero": numero} if numero else {}))
        sesion = SesionGrupal(mesa_id=mesa.id, restaurante_id=de.id)
        self.s.add(sesion)
        await self.s.flush()
        ahora = await self.s.scalar(select(func.now()))
        assert ahora is not None
        comanda = Comanda(
            restaurante_id=de.id,
            mesa_id=mesa.id,
            sesion_id=sesion.id,
            secuencia=1,
            total_estimado=0,
            num_comensales=1,
            creada_en=ahora - timedelta(minutes=minutos),
        )
        self.s.add(comanda)
        await self.s.commit()
        return comanda.id

    async def atiende(self, *comandas: UUID) -> None:
        await self.cambia(
            Comanda, Comanda.id.in_(comandas), estado="atendida", atendida_en=func.now()
        )

    async def dueno(
        self, *de: Restaurante, clase: str = "android", usuario_id: UUID | None = None
    ) -> tuple[Navegador, UUID]:
        """Un teléfono conectado y su persona, dueña de esos restaurantes."""
        if usuario_id is None:
            usuario_id = (await fabricas.crear_usuario(self.s)).id
            for uno in de:
                self.s.add(
                    OperadorRestaurante(
                        usuario_id=usuario_id, restaurante_id=uno.id, rol="propietario"
                    )
                )
            await self.s.commit()
        navegador, _ = await conectado(self.s, usuario_id, self.mensajero.llave, clase)
        return navegador, usuario_id

    async def en_turno(self, de: Restaurante, clase: str = "android") -> Navegador:
        return await en_turno(self.s, de, self.mensajero, clase)

    async def cambia(self, tabla: Any, *donde: Any, **valores: Any) -> None:
        await self.s.execute(
            update(tabla)
            .where(*donde)
            .values(**valores)
            .execution_options(synchronize_session=False)
        )
        await self.s.commit()

    # --- La revisión ---------------------------------------------------------------------------

    def vigilante(self, **kw: Any) -> Vigilante:
        """El de un proceso. Otro no revisa hasta que éste suelta el candado."""
        v = Vigilante(
            self.fabrica,
            url_de_pruebas(),
            self.correo,
            10,
            **({"mensajero": self.mensajero, "reloj": lambda: self.reloj["t"]} | kw),
        )
        self.vigilantes.append(v)
        return v

    async def revisa(self, v: Vigilante | None = None) -> None:
        await (v or (self.vigilantes or [self.vigilante()])[-1]).revisar()

    async def relevo(self, **kw: Any) -> Vigilante:
        """El proceso que revisaba se acaba y otro, sin su memoria, toma el candado."""
        await soltar_y_esperar(self.vigilantes[-1])
        return self.vigilante(**kw)

    async def pasan(self, minutos: float) -> None:
        antes = {"m": timedelta(minutes=minutos)}
        for sentencia in (
            "UPDATE comanda SET creada_en = creada_en - CAST(:m AS interval)",
            "UPDATE aviso_comanda SET vista_en = vista_en - CAST(:m AS interval), correo_en = correo_en - CAST(:m AS interval), "
            "confirmada_en = confirmada_en - CAST(:m AS interval), sin_via_en = sin_via_en - CAST(:m AS interval)",
            "UPDATE suscripcion_personal SET confirmada_hasta = confirmada_hasta - CAST(:m AS interval)",
            "UPDATE aparato_personal SET sesion_emitida_en = sesion_emitida_en - CAST(:m AS interval)",
            "UPDATE personal_restaurante SET sesiones_desde = sesiones_desde - CAST(:m AS interval)",
        ):
            await self.s.execute(text(sentencia), antes)
        await self.s.commit()
        self.reloj["t"] += minutos * 60

    def sonaron(self, *esperados: Navegador) -> list[bool]:
        """A cuáles les llegó algo desde la última vez que se preguntó, y a nadie más."""
        destinos = [r.destino for r in self.push.llegaron[self.vistos :]]
        self.vistos = len(self.push.llegaron)
        assert len(destinos) == len(set(destinos)), "a uno le llegó dos veces"
        assert set(destinos) <= {n.destino for n in esperados}, "le sonó a alguien más"
        return [n.destino in destinos for n in esperados]

    async def acusa(
        self, navegador: Navegador, cual: int = -1, ruta: str = ACUSE_DEL_DUENO
    ) -> None:
        """Lo que hace el worker del teléfono al enseñar uno de los que le llegaron."""
        acuse = self.push.a(navegador)[cual]["data"]["acuse"]
        r = await self.cliente.post(ruta, json={"acuse": acuse}, headers={SIN_APARATO: "1"})
        assert r.status_code == 204, r.text

    async def avisos(self) -> dict[UUID, tuple[bool, bool, bool]]:
        """Por comanda que ya le toca al dueño: (salió por correo, confirmada, dicho a Carta)."""
        filas = await self.s.scalars(select(AvisoComanda).execution_options(populate_existing=True))
        return {
            f.comanda_id: (
                f.correo_en is not None,
                f.confirmada_en is not None,
                f.sin_via_en is not None,
            )
            for f in filas
        }


SOLO_VISTA = (False, False, False)
POR_CORREO = (True, False, False)
CONFIRMADA = (False, True, False)


@pytest.fixture
async def sala(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[Sala]:
    # Las sesiones de una prueba comparten una conexión: los restaurantes van de uno en uno. A la vez, en
    # `test_un_servicio_que_no_contesta_no_detiene_a_los_demas_restaurantes`.
    monkeypatch.setattr(alertas, "A_LA_VEZ", 1)
    push = ServicioFalso()
    una = Sala(cliente, sesion, fabrica_sesion, push, push.mensajero())
    app.dependency_overrides[obtener_mensajero] = lambda: una.mensajero
    monkeypatch.setattr(telefonos_dueno, "obtener_mensajero", lambda: una.mensajero)
    try:
        yield una
    finally:
        app.dependency_overrides.pop(obtener_mensajero, None)
        await soltar_y_esperar(*una.vigilantes)


def _eventos(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Lo que sería un evento de Sentry (con excepción) desde la última vez que se preguntó."""
    vistos = [r.getMessage() for r in caplog.records if r.exc_info]
    caplog.clear()
    return vistos


async def _en_sentry(sala: Sala) -> list[Any]:
    """Una revisión, y los eventos como salen de verdad: ya limpios (`observabilidad.limpiar_evento`)."""
    import sentry_sdk

    from tests.unit.test_observabilidad import TransporteEnMemoria

    observabilidad.limitador = observabilidad.LimitadorDeEventos()
    assert observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=TransporteEnMemoria
    )
    try:
        await sala.revisa()
        sentry_sdk.flush()
        return list(sentry_sdk.get_client().transport.eventos)  # type: ignore[union-attr]
    finally:
        sentry_sdk.init()


# ---------------------------------------------------------------------------------------------
# A quién y cuándo
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.30")
@pytest.mark.ac("AC-45.12")
async def test_a_los_10_minutos_al_personal_y_a_los_25_al_dueno(sala: Sala) -> None:
    ceiba = await sala.restaurante("lupe@x.example", nombre="La Ceiba")
    beto = await sala.en_turno(ceiba)
    await sala.cambia(AparatoPersonal, sesion_emitida_en=None)  # ya salió
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    otro = await sala.restaurante()
    ajenos = [beto, await sala.en_turno(otro), (await sala.dueno(otro))[0]]
    comanda = await sala.comanda(ceiba, minutos=9)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe, *ajenos) == [False] * 5
    await sala.pasan(3)  # 12
    await sala.revisa()
    assert sala.sonaron(marisol, lupe, *ajenos) == [True, False, False, False, False]
    await sala.pasan(12)  # 24: todavía es del personal
    await sala.revisa()
    assert sala.sonaron(marisol, lupe, *ajenos) == [True, False, False, False, False]
    assert await sala.avisos() == {} and sala.correo and sala.correo.nuevos() == []
    await sala.pasan(2)  # 26
    await sala.revisa()
    assert sala.sonaron(marisol, lupe, *ajenos) == [True, True, False, False, False]
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    assert sala.correo.nuevos() == []  # el teléfono tiene sus 4 minutos


@pytest.mark.ac("AC-45.33")
@pytest.mark.parametrize(
    "por_que", ["nadie", "ya_no_existe", "lo_rechaza", "esta_de_baja", "de_otro_restaurante"]
)
async def test_sin_nadie_del_personal_le_suena_al_dueno_en_esa_misma_revision(
    sala: Sala, por_que: str
) -> None:
    ceiba = await sala.restaurante()
    lupe, _ = await sala.dueno(ceiba)
    de = await sala.restaurante() if por_que == "de_otro_restaurante" else ceiba
    aparato = await sala.en_turno(de) if por_que != "nadie" else Navegador.nuevo()
    if por_que == "ya_no_existe":
        sala.push.contesta[aparato.destino] = con_estado(410)
    if por_que == "lo_rechaza":
        sala.push.contesta[aparato.destino] = con_estado(403)
    if por_que == "esta_de_baja":
        await sala.cambia(
            AparatoPersonal, activo=False, baja_en=func.clock_timestamp(), motivo_baja="dueno"
        )
    comanda = await sala.comanda(ceiba, minutos=11)
    await sala.revisa()
    llamado = por_que in ("ya_no_existe", "lo_rechaza")  # a ése se le intentó primero
    assert sala.sonaron(aparato, lupe) == [llamado, True]
    assert await sala.avisos() == {comanda: SOLO_VISTA}


@pytest.mark.ac("AC-45.33")
@pytest.mark.parametrize("contesta", [con_estado(429), con_estado(503), sin_respuesta])
async def test_un_aparato_al_que_no_le_consta_no_cuenta_y_se_le_sigue_intentando(
    sala: Sala, contesta: Any
) -> None:
    """Quizá la recibió: ante la duda, al dueño en esa revisión y no a los 25. Con otro en turno que sí la
    recibe, el dueño espera."""
    solo, con_otro = await sala.restaurante(), await sala.restaurante()
    marisol, (lupe, _) = await sala.en_turno(solo), await sala.dueno(solo)
    beto, ana = await sala.en_turno(con_otro), await sala.en_turno(con_otro)
    otra, _ = await sala.dueno(con_otro)
    for n in (marisol, beto):
        sala.push.contesta[n.destino] = contesta
    comanda = await sala.comanda(solo, minutos=12)
    await sala.comanda(con_otro, minutos=12)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe, beto, ana, otra) == [True, True, True, True, False]
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    sala.push.contesta.clear()
    await sala.acusa(lupe)
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe, beto, ana, otra) == [True, False, True, True, False]


@pytest.mark.ac("AC-45.33")
async def test_a_quien_ya_no_se_llego_a_llamar_no_cuenta_como_que_puede_recibir(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """Apple no contesta. Con ocho plazos vencidos seguidos no se le llama más en esa revisión: al dueño de
    quien sólo tenía iPhone le suena ya, y no a los 25 minutos. Quien tiene otro aparato que sí recibe, sigue
    esperando."""
    solo_iphone, otro_solo_iphone, con_tablet, nada_mas = [
        await sala.restaurante() for _ in range(4)
    ]
    suyos = [await sala.en_turno(solo_iphone, "iphone") for _ in range(9)]
    uno = await sala.en_turno(otro_solo_iphone, "iphone")
    otro, tablet = await sala.en_turno(con_tablet, "iphone"), await sala.en_turno(con_tablet)
    callado = await sala.en_turno(nada_mas, "iphone")  # ni siquiera tiene dueño con teléfono
    duenos = [(await sala.dueno(r))[0] for r in (solo_iphone, otro_solo_iphone, con_tablet)]
    comandas = [
        await sala.comanda(r, minutos=16 - i)
        for i, r in enumerate((solo_iphone, otro_solo_iphone, con_tablet, nada_mas))
    ]
    for iphone in (*suyos, uno, otro, callado):
        sala.push.contesta[iphone.destino] = sin_respuesta
    sala.correo = None
    await sala.revisa()
    llamados = [r.destino for r in sala.push.llegaron]
    assert sum(n.destino in llamados for n in suyos) == 8
    assert sala.sonaron(*suyos, uno, otro, callado, tablet, *duenos)[9:] == [
        *(False, False, False),  # a esos iPhone ya no se les llamó
        *(True, True, True, False),
    ]
    assert set(await sala.avisos()) == {comandas[0], comandas[1], comandas[3]}
    # Un evento, no uno por teléfono, y nadie está «sin ninguna vía»: el aparato existe.
    [evento] = [e for e in _eventos(caplog) if "resumen a Carta" not in e]
    assert "12 de 12 envíos (apple: no contesta)" in evento
    # En la siguiente se vuelve a intentar, y primero con aquellos a cuyo personal no se le llamó, aunque a su
    # dueño sí le haya sonado.
    sala.push.contesta.clear()
    await sala.pasan(5)
    await sala.revisa()
    iphones = {n.destino for n in (*suyos, uno, otro, callado)}
    orden = [r.destino for r in sala.push.llegaron[sala.vistos :] if r.destino in iphones]
    assert orden[:2] == [uno.destino, callado.destino]
    assert sala.sonaron(*suyos, uno, otro, callado, tablet, *duenos) == [
        *([True] * 13),
        *(True, True, False),
    ]


@pytest.mark.ac("AC-45.33")
async def test_quien_se_quedo_sin_tiempo_no_cuenta_como_que_puede_recibir(sala: Sala) -> None:
    """El primer aparato ya no existe y el servicio tardó en decirlo todo lo que había: al otro no se le llamó
    y al dueño tampoco, así que le suena en la siguiente, a los 17 minutos y no a los 25."""
    ceiba = await sala.restaurante()
    viejo, marisol = await sala.en_turno(ceiba), await sala.en_turno(ceiba)
    lupe, _ = await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba, minutos=12)
    for n in (viejo, marisol):
        sala.push.contesta[n.destino] = con_estado(410)

    async def tarda(_p: httpx.Request) -> None:
        sala.reloj["t"] += alertas.PLAZO_DE_LAS_NOTIFICACIONES_S

    sala.push.al_llegar = tarda
    await sala.revisa()
    assert sorted(sala.sonaron(viejo, marisol, lupe)) == [False, False, True]
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    sala.push.al_llegar = None
    sala.push.contesta.clear()
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(viejo, marisol, lupe)[2] is True


@pytest.mark.ac("AC-45.12")
async def test_un_servicio_lento_no_deja_siempre_al_mismo_dueno_sin_sonar(sala: Sala) -> None:
    """Apple contesta, pero tarda 16 s: el tiempo alcanza para un dueño por revisión. Al que se quedó sin él le
    toca primero en la siguiente, aunque a su personal sí se le haya llamado."""
    lugares = [await sala.restaurante() for _ in range(2)]
    iphones = [await sala.en_turno(r, "iphone") for r in lugares]
    duenos = [(await sala.dueno(r))[0] for r in lugares]
    for r in lugares:
        await sala.comanda(r, minutos=30)

    async def tarda(peticion: httpx.Request) -> None:
        if str(peticion.url) in {n.destino for n in iphones}:
            sala.reloj["t"] += 16

    sala.push.al_llegar = tarda
    veces = []
    for _ in range(4):
        await sala.revisa()
        veces.append(tuple(sala.sonaron(*iphones, *duenos)[2:]))
        await sala.pasan(5)
    assert sorted(veces[:2]) == sorted(veces[2:]) == [(False, True), (True, False)]


async def test_uno_que_gasta_todo_el_tiempo_no_deja_fuera_a_los_demas(sala: Sala) -> None:
    """El personal de cada uno se lleva la revisión entera. A ningún dueño se le alcanza a llamar, pero los dos
    restaurantes se turnan: no va siempre primero el que se quedó a medias."""
    lugares = [await sala.restaurante() for _ in range(2)]
    aparatos = [[await sala.en_turno(r, "iphone") for _ in range(2)] for r in lugares]
    duenos = [(await sala.dueno(r))[0] for r in lugares]
    for r in lugares:
        await sala.comanda(r, minutos=30)

    async def tarda(_peticion: httpx.Request) -> None:
        sala.reloj["t"] += 16

    sala.push.al_llegar = tarda
    veces = []
    for _ in range(4):
        await sala.revisa()
        uno, otro, *_ = zip(
            *[iter(sala.sonaron(*aparatos[0], *aparatos[1], *duenos))] * 2, strict=True
        )
        veces.append((any(uno), any(otro)))
        await sala.pasan(5)
    assert sorted(veces[:2]) == sorted(veces[2:]) == [(False, True), (True, False)]


@pytest.mark.ac("AC-45.33")
async def test_si_su_personal_no_alcanza_turno_al_dueno_le_suena_en_esa_revision(
    sala: Sala,
) -> None:
    """El personal de otro restaurante gasta los 20 s que hay para todos: ni a su quinto aparato ni al de La
    Ceiba se les llama ya. Al dueño de La Ceiba le suena ahí mismo, a los 12 minutos, y en la siguiente su
    personal va primero."""
    otro, ceiba = await sala.restaurante(), await sala.restaurante()
    muchos = [await sala.en_turno(otro) for _ in range(5)]
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    ajena, _ = await sala.dueno(otro)
    await sala.comanda(otro, minutos=13)
    comanda = await sala.comanda(ceiba, minutos=12)

    async def tarda(_p: httpx.Request) -> None:
        sala.reloj["t"] += 5

    sala.push.al_llegar = tarda
    await sala.revisa()
    sonaron = sala.sonaron(*muchos, ajena, marisol, lupe)
    assert sonaron == [*[True] * 4, *[False] * 3, True]
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    await sala.pasan(5)
    await sala.revisa()
    assert sala.push.llegaron[sala.vistos].destino == marisol.destino


@pytest.mark.ac("AC-45.33")
async def test_si_falla_el_envio_al_personal_al_dueno_le_suena_ya(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """No se sabe si alguien la recibió: ante la duda, al dueño, en esa revisión y no a los 25 minutos."""
    ceiba = await sala.restaurante()
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba, minutos=12)

    async def lanza(*_: Any) -> Any:
        raise KeyError("Marte/Olimpo")

    monkeypatch.setattr(telefonos_personal, "avisar_comandas", lanza)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [False, True]
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    [evento] = _eventos(caplog)
    assert "falló la notificación al personal" in evento


@pytest.mark.ac("AC-45.18")
async def test_si_falla_el_envio_al_personal_no_se_dice_que_no_hay_por_donde(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Sin correo y sin teléfono del dueño. Que el envío falle no quiere decir que no haya un aparato en turno:
    a Carta le llega el fallo, y no que a ese restaurante no hay por dónde avisarle."""
    ceiba = await sala.restaurante()
    marisol = await sala.en_turno(ceiba)
    comanda = await sala.comanda(ceiba, minutos=30)
    sala.correo = None

    async def lanza(*_: Any) -> Any:
        raise KeyError("Marte/Olimpo")

    monkeypatch.setattr(telefonos_personal, "avisar_comandas", lanza)
    await sala.revisa()
    assert sala.sonaron(marisol) == [False]
    [evento] = _eventos(caplog)
    assert "falló la notificación al personal" in evento
    assert await sala.avisos() == {comanda: SOLO_VISTA}  # `sin_via_en`, vacía


@pytest.mark.ac("AC-45.31")
async def test_uno_que_confirma_no_calla_a_los_demas_ni_al_dueno(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    tablet, marisol = await sala.en_turno(ceiba), await sala.en_turno(ceiba)
    lupe, _ = await sala.dueno(ceiba)
    await sala.comanda(ceiba, minutos=12)
    await sala.revisa()
    assert sala.sonaron(tablet, marisol, lupe) == [True, True, False]
    await sala.acusa(tablet, ruta=ACUSE_DEL_PERSONAL)
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(tablet, marisol, lupe) == [False, True, False]
    await sala.acusa(marisol, ruta=ACUSE_DEL_PERSONAL)
    await sala.pasan(9)  # 26: las dos la enseñaron y nadie la atendió
    otra = await sala.comanda(ceiba, minutos=9)
    await sala.revisa()
    assert sala.sonaron(tablet, marisol, lupe) == [False, False, True]
    await sala.pasan(2)  # la otra cumple sus 10: vuelve a sonar en las dos
    await sala.revisa()
    assert sala.sonaron(tablet, marisol, lupe) == [True, True, True]
    assert otra not in await sala.avisos()


@pytest.mark.ac("AC-45.31")
async def test_que_el_dueno_la_ensene_no_calla_al_personal(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba, minutos=30)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [True, True]
    await sala.acusa(lupe)
    assert await sala.avisos() == {comanda: CONFIRMADA}
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [True, False]


@pytest.mark.ac("AC-45.31")
@pytest.mark.ac("AC-45.33")
async def test_a_quien_entra_despues_en_la_misma_tablet_si_le_suena(sala: Sala) -> None:
    """Beto la vio y salió sin atenderla. Marisol entra con su PIN en esa tablet: a ella nadie se la enseñó."""
    ceiba = await sala.restaurante()
    beto, marisol = [await fabricas.crear_personal(sala.s, ceiba) for _ in range(2)]
    _, cookie = await autorizar(sala.s, ceiba.id)
    tablet, (lupe, _) = Navegador.nuevo("android"), await sala.dueno(ceiba)

    async def pide(ruta: str, persona: str = "", **cuerpo: Any) -> httpx.Response:
        r = await sala.cliente.post(
            f"/api/v1/op{ruta}", json=cuerpo, headers={"Cookie": f"{galleta(cookie)}{persona}"}
        )
        assert r.is_success, r.text
        sala.cliente.cookies.clear()
        return r

    async def entra(quien: PersonalRestaurante) -> str:
        r = await pide("/entrar", slug=ceiba.slug, personal_id=str(quien.id), pin="1234")
        return f"; {COOKIE_PERSONAL}={r.cookies[COOKIE_PERSONAL]}"

    de_beto = await entra(beto)
    await pide("/avisos/activar", de_beto, **tablet.datos)
    await sala.comanda(ceiba, minutos=12)
    await sala.revisa()
    assert sala.sonaron(tablet, lupe) == [True, False]
    await sala.acusa(tablet, ruta=ACUSE_DEL_PERSONAL)
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(tablet, lupe) == [False, False]  # Beto ya la vio y sigue en turno
    await pide("/salir", de_beto)
    await sala.revisa()
    assert sala.sonaron(tablet, lupe) == [False, True]  # no hay nadie: ya le toca al dueño
    await entra(marisol)
    await sala.revisa()
    assert sala.sonaron(tablet, lupe) == [True, True]
    await sala.acusa(tablet, ruta=ACUSE_DEL_PERSONAL)
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(tablet, lupe) == [False, True]


@pytest.mark.ac("AC-45.31")
async def test_el_acuse_no_calla_una_que_su_aviso_no_contaba(sala: Sala) -> None:
    """Una comanda cumple sus 10 minutos justo mientras se mira: qué cuenta el aviso y hasta cuándo vale su
    acuse salen del mismo instante. Con dos horas distintas, el acuse la callaba sin que nadie la viera."""
    ceiba = await sala.restaurante()
    marisol = await sala.en_turno(ceiba)
    await sala.comanda(ceiba, minutos=12)
    justa = await sala.comanda(ceiba)
    hace_diez = func.clock_timestamp() - timedelta(minutes=10)  # `now()` se quedó antes
    await sala.cambia(Comanda, Comanda.id == justa, creada_en=hace_diez)
    await sala.revisa()
    assert sala.sonaron(marisol) == [True]
    await sala.acusa(marisol, ruta=ACUSE_DEL_PERSONAL)
    await sala.pasan(5)
    await sala.revisa()
    sono_otra_vez = sala.sonaron(marisol) == [True]
    assert ("2 comandas" in sala.push.a(marisol)[0]["title"]) or sono_otra_vez


@pytest.mark.ac("AC-45.13")
async def test_el_aviso_cuenta_las_que_siguen_sin_atender_y_nombra_la_mas_antigua(
    sala: Sala,
) -> None:
    ceiba = await sala.restaurante(nombre="La Ceiba", zona_horaria="America/Mexico_City")
    lupe, _ = await sala.dueno(ceiba)
    # En desorden: la más antigua no es la primera que se anotó ni la de la mesa más baja.
    await sala.comanda(ceiba, minutos=20, numero=5)
    primera = await sala.comanda(ceiba, minutos=30, numero=7)
    await sala.comanda(ceiba, minutos=3, numero=6)  # todavía no cuenta
    await sala.revisa()
    [aviso] = sala.push.a(lupe)
    creada = await sala.s.scalar(select(Comanda.creada_en).where(Comanda.id == primera))
    assert creada is not None
    esperado = telefonos_comun.texto_de_comandas(
        restaurante="La Ceiba", zona="America/Mexico_City", cuantas=2, mesa="7", desde=creada
    )
    assert (aviso["title"], aviso["body"]) == esperado and "2 comandas" in aviso["title"]
    # Confirmadas las dos, la tercera cumple su plazo: el aviso la suma a las que siguen olvidadas.
    await sala.acusa(lupe)
    await sala.pasan(8)
    await sala.revisa()
    assert len(sala.push.a(lupe)) == 2 and "3 comandas" in sala.push.a(lupe)[-1]["title"]


async def test_lo_que_cambia_a_media_revision_se_vuelve_a_leer(sala: Sala) -> None:
    """Mientras suena el primero, en el segundo atienden, al tercero lo apagan y al cuarto le quitan a su
    dueño: a ninguno le suena."""
    lugares = [await sala.restaurante() for _ in range(4)]
    duenos = [await sala.dueno(r) for r in lugares]
    comandas = [await sala.comanda(r, minutos=40 - i) for i, r in enumerate(lugares)]

    async def cambia_todo(_p: httpx.Request) -> None:
        if len(sala.push.llegaron) > 1:
            return
        await sala.atiende(comandas[1])
        await sala.cambia(Restaurante, Restaurante.id == lugares[2].id, activo=False)
        await sala.cambia(
            OperadorRestaurante, OperadorRestaurante.usuario_id == duenos[3][1], activo=False
        )

    sala.push.al_llegar = cambia_todo
    await sala.revisa()
    assert sala.sonaron(*(n for n, _ in duenos)) == [True, False, False, False]


@pytest.mark.parametrize("quien", ["personal", "dueno"])
async def test_un_restaurante_que_falla_no_detiene_a_los_demas(
    sala: Sala, quien: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Lo que falle al avisar en uno (una zona horaria que no existe, por ejemplo) se queda ahí: suena lo
    demás de ese restaurante, los que siguen y, a su hora, su correo. Carta se entera, además del resumen."""
    monkeypatch.setattr(alertas, "A_LA_VEZ", 1)  # en fila, y el que falla va primero
    roto, sano = await sala.restaurante("roto@x.example"), await sala.restaurante()
    suenan = [n for r in (roto, sano) for n in (await sala.en_turno(r), (await sala.dueno(r))[0])]
    await sala.comanda(roto, minutos=40)
    await sala.comanda(sano, minutos=30)
    modulo: Any = telefonos_personal if quien == "personal" else telefonos_dueno
    avisar, turnos = modulo.avisar_comandas, []

    async def falla_en_el_roto(sesion: Any, mensajero: Any, que: Any) -> Any:
        turnos.append(que.restaurante_id)
        if que.restaurante_id == roto.id:
            raise KeyError("Marte/Olimpo")
        return await avisar(sesion, mensajero, que)

    monkeypatch.setattr(modulo, "avisar_comandas", falla_en_el_roto)
    _eventos(caplog)
    await sala.revisa()
    assert turnos == [roto.id, sano.id]
    assert sala.sonaron(*suenan) == [quien != "personal", quien != "dueno", True, True]
    evento, resumen = _eventos(caplog)
    assert str(roto.id) in evento and "resumen a Carta" in resumen
    await sala.pasan(5)
    await sala.revisa()
    assert sala.correo is not None and sala.correo.nuevos() == ["roto@x.example"]


@pytest.mark.ac("AC-45.15")
async def test_antes_de_cada_correo_se_vuelve_a_mirar_si_todavia_hace_falta(sala: Sala) -> None:
    """Mientras sale el primer correo, un teléfono confirma la del segundo y otro proceso ya le escribió al
    tercero: sólo sale el primero."""
    lugares = [await sala.restaurante(f"r{i}@x.example") for i in range(3)]
    duenos = [(await sala.dueno(r))[0] for r in lugares]
    comandas = [await sala.comanda(r, minutos=40 - i) for i, r in enumerate(lugares)]
    correo = sala.correo
    assert correo is not None

    async def cambia_todo() -> None:
        await sala.acusa(duenos[1])
        await sala.cambia(
            AvisoComanda, AvisoComanda.comanda_id == comandas[2], correo_en=func.clock_timestamp()
        )

    await sala.revisa()
    assert correo.nuevos() == []
    await sala.pasan(5)
    correo.al_llegar = cambia_todo
    await sala.revisa()
    assert correo.nuevos() == ["r0@x.example"]


@pytest.mark.ac("AC-45.22")
async def test_quien_deja_de_ser_dueno_deja_de_recibir_y_vuelve_sin_tocar_nada(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    lupe, persona = await sala.dueno(ceiba)
    ernesto, gerente = await sala.dueno(ceiba)
    await sala.cambia(OperadorRestaurante, OperadorRestaurante.usuario_id == gerente, rol="gerente")
    await sala.comanda(ceiba, minutos=30)
    await sala.revisa()
    assert sala.sonaron(lupe, ernesto) == [True, False]
    suyo = OperadorRestaurante.usuario_id == persona
    for vuelta in (False, True):
        await sala.cambia(OperadorRestaurante, suyo, activo=vuelta)
        await sala.pasan(5)
        await sala.revisa()
        assert sala.sonaron(lupe, ernesto) == [vuelta, False]
    for abierto in (False, True):
        await sala.cambia(Restaurante, Restaurante.id == ceiba.id, activo=abierto)
        await sala.pasan(5)
        await sala.revisa()
        assert sala.sonaron(lupe, ernesto) == [abierto, False]


@pytest.mark.ac("AC-45.31")
@pytest.mark.ac("AC-45.14")
async def test_deja_de_sonar_a_las_6_horas_o_al_atenderla(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    vieja = await sala.comanda(ceiba, minutos=6 * 60 - 1)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [True, True]
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [False, False]
    nueva = await sala.comanda(ceiba, minutos=30)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [True, True]
    await sala.atiende(nueva)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [False, False]
    assert set(await sala.avisos()) == {vieja, nueva}


# ---------------------------------------------------------------------------------------------
# La notificación, el acuse y el correo
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.14")
@pytest.mark.ac("AC-45.15")
@pytest.mark.ac("AC-45.17")
async def test_solo_el_acuse_calla_la_notificacion_y_el_correo_sale_una_vez(sala: Sala) -> None:
    """Que el servicio acepte la notificación (201) no es que alguien la vio, y que Resend acepte el correo
    tampoco: puede rebotar."""
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    lupe, _ = await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba)
    await sala.revisa()
    assert sala.sonaron(lupe) == [True] and sala.correo.nuevos() == []
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(lupe) == [True]
    [(para, texto)] = sala.correo.llegaron
    assert para == "lupe@x.example" and "Tu teléfono no confirmó la notificación." in texto
    assert await sala.avisos() == {comanda: POR_CORREO}
    sala.correo.nuevos()
    for _ in range(3):
        await sala.pasan(5)
        await sala.revisa()
        assert sala.sonaron(lupe) == [True] and sala.correo.nuevos() == []
    await sala.acusa(lupe)
    assert await sala.avisos() == {comanda: (True, True, False)}
    for _ in range(2):
        await sala.pasan(5)
        await sala.revisa()
        assert sala.sonaron(lupe) == [False] and sala.correo.nuevos() == []


@pytest.mark.ac("AC-45.16")
@pytest.mark.parametrize(
    ("contestan", "motivo"),
    [
        ([], "No tienes ningún teléfono conectado."),
        ([410], "No tienes ningún teléfono conectado."),
        ([403], "Tu teléfono no confirmó la notificación."),
        ([429], "Tu teléfono no confirmó la notificación."),
        ([410, 403, 429], "Tu teléfono no confirmó la notificación."),
        ([403, 201], None),
        ([410, 500], None),
    ],
)
async def test_si_nadie_puede_recibirla_el_correo_sale_en_la_misma_revision(
    sala: Sala, contestan: list[int], motivo: str | None
) -> None:
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    for estado in contestan:
        navegador, _ = await sala.dueno(ceiba)
        sala.push.contesta[navegador.destino] = con_estado(estado)
    comanda = await sala.comanda(ceiba)
    await sala.revisa()
    if motivo is None:
        assert sala.correo.llegaron == [] and await sala.avisos() == {comanda: SOLO_VISTA}
        return
    [(_, texto)] = sala.correo.llegaron
    assert motivo in texto and await sala.avisos() == {comanda: POR_CORREO}


@pytest.mark.ac("AC-45.16")
async def test_a_quien_pidio_esperar_no_se_le_llama_antes_y_mientras_va_el_correo(
    sala: Sala,
) -> None:
    assert sala.correo is not None
    ceiba, otro = await sala.restaurante("lupe@x.example"), await sala.restaurante()
    lupe, _ = await sala.dueno(ceiba)
    demas, _ = await sala.dueno(otro)
    await sala.comanda(ceiba)
    await sala.comanda(otro)
    sala.push.contesta[lupe.destino] = con_estado(429, **{"Retry-After": "900"})
    await sala.revisa()
    assert sala.sonaron(lupe, demas) == [True, True] and sala.correo.nuevos() == ["lupe@x.example"]
    del sala.push.contesta[lupe.destino]
    for _ in range(2):  # 5 y 10 minutos
        await sala.pasan(5)
        nueva = await sala.comanda(ceiba)
        await sala.revisa()
        assert sala.sonaron(lupe, demas) == [False, True]
        assert sala.correo.nuevos() == ["lupe@x.example"]
        assert (await sala.avisos())[nueva] == POR_CORREO
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(lupe, demas) == [True, True]


async def test_un_servicio_no_puede_pedir_mas_de_una_hora(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    lupe, _ = await sala.dueno(ceiba)
    await sala.comanda(ceiba)
    sala.push.contesta[lupe.destino] = con_estado(429, **{"Retry-After": "999999"})
    await sala.revisa()
    await sala.pasan(59)
    await sala.revisa()
    assert sala.sonaron(lupe) == [True]  # la primera
    await sala.pasan(1)
    await sala.revisa()
    assert sala.sonaron(lupe) == [True]


@pytest.mark.ac("AC-45.17")
async def test_el_acuse_vale_para_las_de_su_aviso_y_su_restaurante(sala: Sala) -> None:
    """Una persona con dos restaurantes: enseña el aviso de uno, tarde, cuando ya había otra comanda."""
    ceiba, otro = await sala.restaurante(), await sala.restaurante()
    lupe, persona = await sala.dueno(ceiba, otro)
    tableta, _ = await sala.dueno(usuario_id=persona, clase="iphone")
    de_ceiba, del_otro = await sala.comanda(ceiba, minutos=20), await sala.comanda(otro)
    await sala.revisa()
    assert len(sala.push.a(lupe)) == len(sala.push.a(tableta)) == 2
    assert await sala.avisos() == {de_ceiba: SOLO_VISTA, del_otro: SOLO_VISTA}
    [cual] = [
        i for i, a in enumerate(sala.push.a(lupe)) if a["data"]["restaurante_id"] == str(ceiba.id)
    ]
    await sala.pasan(5)
    posterior = await sala.comanda(ceiba)
    await sala.revisa()
    await sala.acusa(lupe, cual)
    assert await sala.avisos() == {
        de_ceiba: CONFIRMADA,
        posterior: SOLO_VISTA,
        del_otro: SOLO_VISTA,
    }
    # Basta un teléfono; el otro restaurante sigue, y el de La Ceiba sólo por la que faltaba.
    await sala.acusa(tableta)
    await sala.pasan(5)
    sala.vistos = len(sala.push.llegaron)
    await sala.revisa()
    nuevos = [a["data"]["restaurante_id"] for a in sala.push.a(lupe)[4:]]
    confirmo_ceiba = sala.push.a(tableta)[3]["data"]["restaurante_id"] == str(ceiba.id)
    assert nuevos == [str(otro.id if confirmo_ceiba else ceiba.id)]


@pytest.mark.ac("AC-45.17")
@pytest.mark.parametrize("que", ["prueba", "cuenta", "quitado", "ya_no_es_dueno", "del_personal"])
async def test_un_acuse_que_no_es_de_un_aviso_a_su_dueno_no_marca_nada(
    sala: Sala, que: str
) -> None:
    ceiba = await sala.restaurante()
    lupe, persona = await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba)
    await sala.revisa()
    acuse = sala.push.a(lupe)[-1]["data"]["acuse"]
    telefono = await sala.s.scalar(select(SuscripcionAviso.id))
    assert telefono is not None
    ahora = datetime.now(UTC) + timedelta(seconds=5)
    if que in ("prueba", "cuenta"):
        tipo = telefonos_dueno.Tipo(que)
        acuse = telefonos_dueno.firmar_acuse(telefonos_dueno.Acuse(telefono, ceiba.id, tipo, ahora))
    elif que == "quitado":
        await sala.s.execute(text("DELETE FROM suscripcion_aviso"))
        await sala.s.commit()
    elif que == "ya_no_es_dueno":
        suyo = OperadorRestaurante.usuario_id == persona
        await sala.cambia(OperadorRestaurante, suyo, activo=False)
    else:
        acuse = telefonos_personal.firmar_acuse(telefono, ahora)
    r = await sala.cliente.post(ACUSE_DEL_DUENO, json={"acuse": acuse})
    assert r.status_code == 204 and await sala.avisos() == {comanda: SOLO_VISTA}


async def test_70_comandas_a_la_vez_son_una_notificacion_y_cada_una_va_por_correo_una_vez(
    sala: Sala,
) -> None:
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    lupe, _ = await sala.dueno(ceiba)
    primera = await sala.comanda(ceiba, minutos=30)
    await sala.s.execute(
        text(
            "INSERT INTO comanda (id, restaurante_id, mesa_id, sesion_id, secuencia, estado, "
            "total_estimado, num_comensales, creada_en) SELECT gen_random_uuid(), c.restaurante_id, "
            "c.mesa_id, c.sesion_id, 1 + g, 'abierta', 0, 1, c.creada_en + g * interval '1 second' "
            "FROM comanda c, generate_series(1, 69) g WHERE c.id = :c"
        ),
        {"c": primera},
    )
    await sala.s.commit()
    await sala.revisa()
    [aviso] = sala.push.a(lupe)
    assert "70 comandas" in aviso["title"] and len(await sala.avisos()) == 70
    cuentas = []
    for _ in range(5):
        await sala.pasan(5)
        await sala.revisa()
        cuentas.append(sum(correo for correo, _, _ in (await sala.avisos()).values()))
    assert cuentas == [20, 40, 60, 70, 70] and len(sala.correo.llegaron) == 4
    await sala.acusa(lupe)  # el último aviso las contaba todas
    assert all(confirmada for _, confirmada, _ in (await sala.avisos()).values())


@pytest.mark.ac("AC-45.14")
async def test_con_resend_en_401_los_telefonos_siguen_sonando(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """La cuenta mal y su pausa son sólo de los correos; al volver, sale el que faltaba."""
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba, minutos=30)
    sala.correo.falla = ErrorCorreo("Resend respondió 401", culpa=Culpa.CUENTA, esperar_s=1800)
    for _ in range(4):
        await sala.revisa()
        assert sala.sonaron(marisol, lupe) == [True, True]
        await sala.pasan(5)
    assert len([e for e in _eventos(caplog) if "401" in e]) == 1
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    sala.correo.falla = None
    await sala.pasan(30)
    await sala.revisa()
    assert sala.correo.nuevos() == ["lupe@x.example"]


# ---------------------------------------------------------------------------------------------
# Fallos de un servicio
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.26")
async def test_un_403_no_borra_el_telefono_ni_detiene_a_los_demas(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """Un evento por hora y tipo, sin decir de quién; corregido el fallo, vuelve a sonar solo."""
    lugares = [await sala.restaurante() for _ in range(3)]
    duenos = [(await sala.dueno(r))[0] for r in lugares]
    segundo, _ = await sala.dueno(lugares[0], clase="firefox")
    for i, r in enumerate(lugares):
        await sala.comanda(r, minutos=40 - i)
    for malo in (duenos[0], duenos[1]):
        sala.push.contesta[malo.destino] = con_estado(403)
    await sala.revisa()
    assert sala.sonaron(*duenos, segundo) == [True] * 4
    [evento] = [e for e in _eventos(caplog) if "servicio de notificaciones" in e]
    assert "2 de 3 envíos (google: 403)" in evento
    assert not any(str(r.id) in evento for r in lugares)
    await sala.pasan(5)
    await sala.revisa()
    assert [e for e in _eventos(caplog) if "servicio de notificaciones" in e] == []
    await sala.pasan(55)
    sala.push.contesta.clear()
    sala.push.contesta[duenos[2].destino] = con_estado(403)
    sala.vistos = len(sala.push.llegaron)
    await sala.revisa()
    assert sala.sonaron(*duenos, segundo) == [True] * 4
    assert len([e for e in _eventos(caplog) if "servicio de notificaciones" in e]) == 1


async def test_ningun_envio_ocurre_con_una_transaccion_abierta(
    sala: Sala, monkeypatch: pytest.MonkeyPatch
) -> None:
    abiertas: list[AsyncSession] = []
    a_medias: list[bool] = []

    def fabrica() -> AsyncSession:
        nueva = sala.fabrica()
        abiertas.append(nueva)
        return nueva

    async def mira(_p: httpx.Request) -> None:
        a_medias.append(any(s.in_transaction() for s in abiertas))

    ceiba = await sala.restaurante("lupe@x.example")
    await sala.en_turno(ceiba)
    lupe, _ = await sala.dueno(ceiba)
    sala.push.contesta[lupe.destino] = con_estado(403)
    await sala.comanda(ceiba, minutos=30)
    sala.push.al_llegar = mira
    assert sala.correo is not None
    sala.correo.al_salir = lambda: a_medias.append(any(s.in_transaction() for s in abiertas))
    v = sala.vigilante()
    v.fabrica = fabrica  # type: ignore[assignment]
    await v.revisar()
    assert a_medias == [False, False, False] and abiertas


async def test_la_mitad_de_la_ronda_es_de_las_notificaciones_y_la_otra_del_correo(
    sala: Sala,
) -> None:
    """Cada envío gasta 10 s: caben tres notificaciones y tres correos. Al que no le tocó turno le toca
    primero en la siguiente, y su correo no espera más (AC-45.15)."""
    assert sala.correo is not None
    lugares = [await sala.restaurante(f"r{i}@x.example") for i in range(5)]
    duenos = [(await sala.dueno(r))[0] for r in lugares]
    for i, r in enumerate(lugares):
        await sala.comanda(r, minutos=50 - i)

    async def tarda(_p: httpx.Request) -> None:
        sala.reloj["t"] += 10

    def gasta() -> None:
        sala.reloj["t"] += 10

    sala.push.al_llegar, sala.correo.al_salir = tarda, gasta
    await sala.revisa()
    assert sala.sonaron(*duenos) == [True, True, True, False, False]
    assert sala.correo.nuevos() == []
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(*duenos) == [True, False, False, True, True]
    assert sala.correo.nuevos() == [f"r{i}@x.example" for i in range(3)]
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(*duenos) == [False, True, True, True, False]
    assert sala.correo.nuevos() == ["r3@x.example", "r4@x.example"]


# ---------------------------------------------------------------------------------------------
# Un proceso que muere y otro que sigue
# ---------------------------------------------------------------------------------------------


async def test_un_relevo_a_los_pocos_segundos_no_adelanta_ni_repite_el_correo(sala: Sala) -> None:
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    lupe, _ = await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba)
    await sala.revisa()
    assert sala.sonaron(lupe) == [True]
    await sala.pasan(0.2)
    await sala.relevo()
    await sala.revisa()  # el teléfono no ha tenido sus 4 minutos
    assert sala.sonaron(lupe) == [True] and sala.correo.nuevos() == []
    await sala.pasan(5)
    await sala.revisa()
    assert sala.correo.nuevos() == ["lupe@x.example"]
    await sala.pasan(0.2)
    await sala.relevo()
    await sala.revisa()
    assert sala.correo.nuevos() == [] and await sala.avisos() == {comanda: POR_CORREO}
    # Confirmado en el otro proceso, el que tome el candado ya no avisa.
    await sala.acusa(lupe)
    sala.vistos = len(sala.push.llegaron)
    await sala.relevo()
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(lupe) == [False]


@pytest.mark.parametrize(
    "donde", ["al_ver", "al_personal", "al_dueno", "antes_del_correo", "tras_el_correo"]
)
async def test_si_el_proceso_muere_a_media_revision_el_siguiente_sigue(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, donde: str
) -> None:
    """En cada punto: lo que ya constaba no se repite y lo que faltaba sale. Sólo se repite el correo que
    Resend aceptó y no dio tiempo de anotar (ADR-025 §5)."""
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    comanda = await sala.comanda(ceiba, minutos=26)
    v = sala.vigilante()
    if donde in ("antes_del_correo", "tras_el_correo"):
        await v.revisar()  # la vio y le sonó; el correo toca en la siguiente
        await sala.pasan(5)
        sala.vistos = len(sala.push.llegaron)

    async def muere_en(peticion: httpx.Request) -> None:
        if str(peticion.url) == {"al_personal": marisol, "al_dueno": lupe}[donde].destino:
            raise Muere

    def muere(*_: Any) -> None:
        raise Muere

    if donde in ("al_personal", "al_dueno"):
        sala.push.al_llegar = muere_en
    elif donde == "al_ver":
        monkeypatch.setattr(alertas, "restaurantes_con_alerta", muere)
    elif donde == "antes_del_correo":
        monkeypatch.setattr(alertas, "comandas_sin_atender", muere)
    else:
        sala.correo.al_salir = muere
    with pytest.raises(Muere):
        await v.revisar()
    assert await sala.avisos() == {comanda: SOLO_VISTA}  # se anotó antes de enviar nada
    monkeypatch.undo()
    monkeypatch.setattr(alertas, "A_LA_VEZ", 1)
    sala.push.al_llegar = sala.correo.al_salir = None
    sala.vistos = len(sala.push.llegaron)
    ya_salio = len(sala.correo.llegaron)
    await sala.relevo()
    await sala.pasan(0.2)
    await sala.revisa()
    assert sala.sonaron(marisol, lupe) == [True, True]
    if donde in ("al_ver", "al_personal", "al_dueno"):
        assert sala.correo.llegaron == []
        await sala.pasan(5)
        await sala.revisa()
    assert len(sala.correo.llegaron) - ya_salio == 1 and ya_salio == (donde == "tras_el_correo")
    assert await sala.avisos() == {comanda: POR_CORREO}
    await sala.pasan(5)
    await sala.revisa()
    assert len(sala.correo.llegaron) == 1 + ya_salio


async def test_un_correo_que_salio_y_no_se_pudo_anotar_se_repite_con_su_misma_clave(
    sala: Sala, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con la misma clave Resend no manda otro."""
    assert sala.correo is not None
    ceiba = await sala.restaurante("lupe@x.example")
    comanda = await sala.comanda(ceiba)
    marcar = alertas._marcar

    async def sin_base(*_a: Any) -> Any:
        raise RuntimeError("la base no contestó")

    monkeypatch.setattr(alertas, "_marcar", sin_base)
    await sala.revisa()
    assert await sala.avisos() == {comanda: SOLO_VISTA}
    monkeypatch.setattr(alertas, "_marcar", marcar)
    await sala.pasan(5)
    await sala.revisa()
    assert len(sala.correo.claves) == 2 and len(set(sala.correo.claves)) == 1
    assert await sala.avisos() == {comanda: POR_CORREO}


# ---------------------------------------------------------------------------------------------
# Lo que se entera Carta, y volver atrás
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.18")
async def test_sin_ninguna_via_carta_se_entera_una_vez_al_dia(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """Tres comandas de un restaurante sin nada: un evento con su id, y otro proceso no lo repite."""
    sala.correo = None
    ceiba = await sala.restaurante("lupe@x.example", nombre="La Ceiba")
    for i in range(3):
        await sala.comanda(ceiba, minutos=20 + i, numero=77 + i)
    await sala.revisa()
    [evento] = _eventos(caplog)
    assert str(ceiba.id) in evento and "La Ceiba" not in evento and "77" not in evento.split()
    assert all(dicho for _, _, dicho in (await sala.avisos()).values())
    await sala.pasan(5)
    await sala.comanda(ceiba)
    await sala.relevo()
    await sala.revisa()
    assert _eventos(caplog) == []
    await sala.pasan(24 * 60)
    await sala.comanda(ceiba)
    await sala.revisa()
    assert len(_eventos(caplog)) == 1


@pytest.mark.ac("AC-45.18")
async def test_en_26_horas_con_una_comanda_nueva_cada_dos_son_dos_eventos(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """Las comandas de la primera ya no están: lo que cuenta el día es la fila, no la comanda viva."""
    sala.correo = None
    ceiba = await sala.restaurante()
    cuando = []
    for hora in range(0, 27, 2):
        await sala.comanda(ceiba)
        await sala.revisa()
        cuando += [hora] * len(_eventos(caplog))
        await sala.pasan(120)
    assert cuando == [0, 24]


@pytest.mark.ac("AC-45.18")
async def test_un_aparato_que_ya_no_existe_no_es_una_via(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """Era el único y su servicio dice en esa revisión que ya no está: Carta se entera ahí mismo."""
    sala.correo = None
    ceiba = await sala.restaurante()
    viejo = await sala.en_turno(ceiba)
    sala.push.contesta[viejo.destino] = con_estado(410)
    await sala.comanda(ceiba, minutos=12)
    await sala.revisa()
    [evento] = _eventos(caplog)
    assert str(ceiba.id) in evento and "por dónde avisarle" in evento


@pytest.mark.ac("AC-45.18")
async def test_el_sin_via_de_un_restaurante_no_calla_el_de_otro(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    sala.correo = None
    ceiba, otro = await sala.restaurante(), await sala.restaurante()
    await sala.comanda(ceiba)
    await sala.revisa()
    assert [str(ceiba.id) in e for e in _eventos(caplog)] == [True]
    await sala.pasan(5)
    await sala.comanda(otro)
    await sala.revisa()
    [evento] = [e for e in _eventos(caplog) if "por dónde avisarle" in e]
    assert str(otro.id) in evento


async def test_en_una_caida_general_primero_el_resumen_y_los_sin_via_de_diez_en_diez(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """Con uno por restaurante, los eventos por minuto se llenaban y se perdía justo el resumen."""
    sala.correo = None
    lugares = [await sala.restaurante() for _ in range(35)]
    for r in lugares:
        await sala.comanda(r)
    dichos: list[str] = []
    for esperados in (10, 10, 10, 5, 0):
        await sala.revisa()
        eventos = _eventos(caplog)
        if not dichos:
            assert "35 de 35 restaurantes" in eventos.pop(0)
        assert len(eventos) == esperados <= alertas.MAX_SIN_VIA_POR_REVISION
        dichos += eventos
        await sala.pasan(5)
    assert all(sum(str(r.id) in e for e in dichos) == 1 for r in lugares)


async def test_con_la_base_lenta_los_sin_via_se_cortan_con_la_ronda(
    sala: Sala, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Es uno por restaurante: sin corte, la vuelta calla más de lo que aguanta la conexión del candado
    (`tests/vuelta_de_g1.py`) y otro proceso revisa a la vez. Los que faltan, en la siguiente."""
    sala.correo = None
    lugares = [await sala.restaurante() for _ in range(3)]
    for r in lugares:
        await sala.comanda(r)
    decir = Vigilante._decir_que_no_tiene_por_donde

    async def lento(v: Vigilante, s: AsyncSession, restaurante_id: UUID) -> bool:
        sala.reloj["t"] += alertas.PLAZO_DE_LA_RONDA_S
        return await decir(v, s, restaurante_id)

    monkeypatch.setattr(Vigilante, "_decir_que_no_tiene_por_donde", lento)
    dichos: list[str] = []
    for _ in lugares:
        await sala.revisa()
        suyos = [e for e in _eventos(caplog) if "por dónde avisarle" in e]
        assert len(suyos) == 1
        dichos += suyos
    assert all(sum(str(r.id) in e for e in dichos) == 1 for r in lugares)


@pytest.mark.ac("AC-45.18")
@pytest.mark.parametrize("resend_contesta", [True, False])
async def test_los_sin_via_no_dejan_sin_correo_a_quien_si_tiene(
    sala: Sala,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    resend_contesta: bool,
) -> None:
    """Seis sin vía a 12 s cada uno pasan de lo que dura la ronda: delante de los correos, en ninguna revisión
    salía ninguno. Y al revés: aunque los correos se la gasten entera, de los sin vía se dice uno."""
    assert sala.correo is not None
    con_correo = await sala.restaurante("lupe@x.example")
    lugares = [await sala.restaurante() for _ in range(6)]
    for r in (con_correo, *lugares):
        await sala.comanda(r)
    decir = Vigilante._decir_que_no_tiene_por_donde

    async def lento(v: Vigilante, s: AsyncSession, restaurante_id: UUID) -> bool:
        sala.reloj["t"] += 12
        return await decir(v, s, restaurante_id)

    async def colgado() -> None:
        sala.reloj["t"] += alertas.PLAZO_DE_LA_RONDA_S

    monkeypatch.setattr(Vigilante, "_decir_que_no_tiene_por_donde", lento)
    if not resend_contesta:
        sala.correo.falla = ErrorCorreo("plazo agotado")
    dichos: list[str] = []
    salieron = []
    for _ in range(8):
        if not resend_contesta:
            sala.correo.al_llegar = colgado
        await sala.revisa()
        salieron.append(sala.correo.nuevos())
        dichos += [e for e in _eventos(caplog) if "por dónde avisarle" in e]
        await sala.pasan(5)
    assert salieron == [["lupe@x.example"] if resend_contesta else []] + [[]] * 7
    assert len(dichos) == 6 and all(sum(str(r.id) in e for e in dichos) == 1 for r in lugares)


@pytest.mark.ac("AC-45.18")
async def test_al_que_ya_se_le_dijo_no_se_le_mira_en_24_horas(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """También tras un relevo: el que llega mira una vez, lee `sin_via_en` y no vuelve hasta que se cumplen."""
    sala.correo = None
    ceiba = await sala.restaurante()
    decir, mirados = Vigilante._decir_que_no_tiene_por_donde, 0

    async def contado(v: Vigilante, s: AsyncSession, restaurante_id: UUID) -> bool:
        nonlocal mirados
        mirados += 1
        return await decir(v, s, restaurante_id)

    monkeypatch.setattr(Vigilante, "_decir_que_no_tiene_por_donde", contado)

    async def revisa() -> tuple[int, int]:
        """Cuántas veces se le miró y cuántas se dijo, con una comanda recién olvidada."""
        nonlocal mirados
        mirados = 0
        await sala.comanda(ceiba)
        await sala.revisa()
        return mirados, sum("por dónde avisarle" in e for e in _eventos(caplog))

    assert await revisa() == (1, 1)
    await sala.pasan(5)
    assert await revisa() == (0, 0)
    await sala.pasan(20 * 60)
    await sala.relevo()
    assert await revisa() == (1, 0)
    assert await revisa() == (0, 0)
    await sala.pasan(4 * 60 - 6)
    assert await revisa() == (0, 0)
    await sala.pasan(2)
    assert await revisa() == (1, 1)


@pytest.mark.ac("AC-45.18")
async def test_si_no_se_pueden_leer_los_correos_los_sin_via_se_dicen_igual(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    ceiba = await sala.restaurante()
    await sala.comanda(ceiba)
    monkeypatch.setattr(alertas, "comandas_sin_atender", _lanza)
    with pytest.raises(KeyError):
        await sala.revisa()
    [evento] = _eventos(caplog)
    assert "por dónde avisarle" in evento and str(ceiba.id) in evento


@pytest.mark.ac("AC-45.18")
@pytest.mark.parametrize(
    "via",
    [
        "personal",
        "personal_403",
        "dueno",
        "dueno_403",
        "correo",
        "correo_sin_comprobar",
        "ya_lo_supo",
    ],
)
async def test_con_alguna_via_no_hay_nada_que_decirle_a_carta(
    sala: Sala, caplog: pytest.LogCaptureFixture, via: str
) -> None:
    ceiba = await sala.restaurante("lupe@x.example" if via in ("correo", "ya_lo_supo") else None)
    if via == "correo_sin_comprobar":
        await sala.cambia(Restaurante, Restaurante.id == ceiba.id, email="lupe@x.example")
    # Uno conectado cuenta aunque su servicio lo rechace: eso ya es otro evento (ADR-025 §5).
    if via.startswith("personal"):
        navegador = await sala.en_turno(ceiba)
    if via.startswith("dueno"):
        navegador, _ = await sala.dueno(ceiba)
    if via.endswith("403"):
        sala.push.contesta[navegador.destino] = con_estado(403)
    await sala.comanda(ceiba, minutos=30)
    await sala.revisa()
    if via == "ya_lo_supo":  # salió por correo, y después quitó su dirección
        await sala.cambia(Restaurante, Restaurante.id == ceiba.id, email=None)
        await sala.pasan(5)
        await sala.revisa()
    dichos = [e for e in _eventos(caplog) if "por dónde avisarle" in e]
    assert len(dichos) == (via == "correo_sin_comprobar")


@pytest.mark.ac("AC-45.37")
async def test_con_el_correo_apagado_el_resumen_a_carta_sale_por_su_reporte_de_errores(
    sala: Sala,
) -> None:
    """Llega a Sentry de verdad (sólo le llega lo que trae excepción), con números y nada más."""
    sala.correo = None
    lugares = [await sala.restaurante(nombre=f"Fonda {i}") for i in range(3)]
    for r in lugares:
        await sala.dueno(r)
    for r in lugares[:2]:
        await sala.comanda(r, minutos=30, numero=77)
    await sala.comanda(lugares[2], minutos=1)

    async def eventos() -> list[Any]:
        return await _en_sentry(sala)

    [evento] = await eventos()
    dicho = evento["logentry"]["message"] % tuple(evento["logentry"]["params"])
    assert dicho == "G1: resumen a Carta (por este reporte): 2 de 3 restaurantes, 2 comanda(s)"
    crudo = json.dumps(evento, default=str)
    assert "Fonda" not in crudo and not any(str(r.id) in crudo for r in lugares)
    await sala.pasan(65)
    await sala.comanda(lugares[2], minutos=30)
    assert await eventos() == []  # por correo sería uno por hora; por aquí, uno al día
    await sala.pasan(11 * 60)  # 12 h después
    for r in lugares[:2]:
        await sala.comanda(r, minutos=29)
    assert await eventos() == []
    await sala.pasan(12 * 60)
    for r in lugares[:2]:
        await sala.comanda(r, minutos=29)  # más nuevas que las que ya contó
    assert len(await eventos()) == 1


@pytest.mark.ac("AC-45.18")
async def test_lo_que_carta_se_dice_se_puede_leer_en_su_reporte(sala: Sala) -> None:
    """De un registro, a Sentry le llegan la plantilla y, de sus argumentos, sólo números e ids (T-4.102): cuál
    restaurante, qué contestó cada servicio y cuántos envíos tienen que caber en eso."""
    sala.correo = None
    sin_via, con_403 = await sala.restaurante(), await sala.restaurante()
    navegador, _ = await sala.dueno(con_403)
    sala.push.contesta[navegador.destino] = con_estado(403)
    await sala.comanda(sin_via, minutos=30)
    await sala.comanda(con_403, minutos=30)
    dichos = {}
    for evento in await _en_sentry(sala):
        [excepcion] = evento["exception"]["values"]
        argumentos = " ".join(map(str, evento["logentry"]["params"]))
        dichos[excepcion["value"]] = argumentos
    assert str(sin_via.id) in dichos["restaurante sin ninguna vía para sus avisos"]
    assert dichos["notificación no aceptada: google: 403"].startswith("1 1 ")
    assert "comandas sin atender en varios restaurantes a la vez" in dichos


async def _lanza(*_: Any, **__: Any) -> Any:
    raise KeyError("Marte/Olimpo")


@pytest.mark.parametrize(
    ("caso", "dice"),
    [
        ("personal", "G1: falló la notificación al personal del restaurante %s (%s)"),
        ("dueno", "G1: falló la notificación al dueño del restaurante %s (%s)"),
        ("sin_via", "G1: no se pudo revisar por dónde avisarle al restaurante %s (%s)"),
        ("aviso", "G1: falló el aviso del restaurante %s (%s)"),
        ("correo", "G1: no salió el correo del restaurante %s (%s)"),
        (
            "rechazo",
            "G1: Resend rechazó la dirección del restaurante %s (%s); no se intenta otra vez",
        ),
        ("carta", "G1: el resumen a Carta no salió (%s)"),
        ("carta_inesperado", "G1: falló el resumen a Carta (%s)"),
        (
            "rechazo_carta",
            "G1: Resend rechazó la dirección de ALERTAS_CORREO_PARA (%s); no se intenta",
        ),
    ],
)
async def test_un_fallo_dice_en_sentry_que_fallo_y_de_que_restaurante(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, caso: str, dice: str
) -> None:
    """Dentro de una frase, el id y lo que falló se quedaban en «<valor>» (T-4.102): el evento se mira ya
    limpio, no el texto del registro."""
    de_carta = "carta" in caso
    ceiba = await sala.restaurante(
        "lupe@x.example" if caso in ("aviso", "correo", "rechazo") else None
    )
    if caso == "personal":
        await sala.en_turno(ceiba)
        monkeypatch.setattr(telefonos_personal, "avisar_comandas", _lanza)
    elif caso == "dueno":
        await sala.dueno(ceiba)
        monkeypatch.setattr(telefonos_dueno, "avisar_comandas", _lanza)
    elif caso == "sin_via":
        monkeypatch.setattr(Vigilante, "_decir_que_no_tiene_por_donde", _lanza)
    elif caso == "aviso":
        monkeypatch.setattr(alertas, "leer_destino", _lanza)
    elif caso == "carta_inesperado":
        monkeypatch.setattr(alertas, "contar_panorama", _lanza)
    else:
        culpa = Culpa.DIRECCION if "rechazo" in caso else Culpa.CAMINO
        sala.correo = Correo(falla=ErrorCorreo("Resend respondió 500", culpa=culpa))
    if de_carta:
        sala.vigilante(correo_de_carta=CARTA)
        await sala.comanda(await sala.restaurante(), minutos=30)
    await sala.comanda(ceiba, minutos=30)
    primero, *_ = await _en_sentry(sala)
    assert primero["logentry"]["message"].startswith(dice)
    ids = [p for p in primero["logentry"]["params"] if p != observabilidad.VALOR]
    assert ids == ([] if de_carta else [repr(ceiba.id)])


@pytest.mark.ac("AC-45.37")
@pytest.mark.parametrize("resend", [False, True])
async def test_un_resumen_de_pocos_no_calla_uno_del_doble(
    sala: Sala, caplog: pytest.LogCaptureFixture, resend: bool
) -> None:
    """Uno de dos restaurantes, y media hora después son tres, y luego cuatro. Las que se suman son más viejas
    que las que ya contó: su personal las tenía. También con Resend encendido si no hay a dónde escribirle a
    Carta."""
    if not resend:
        sala.correo = None
    lugares = [await sala.restaurante() for _ in range(5)]
    for r in lugares:
        await sala.dueno(r)

    async def resumen() -> list[str]:
        await sala.revisa()
        return [e.split(": ")[-1] for e in _eventos(caplog) if "resumen a Carta" in e]

    for r in lugares[:2]:
        await sala.comanda(r, minutos=12)
    assert await resumen() == ["2 de 2 restaurantes, 2 comanda(s)"]
    await sala.pasan(5)
    await sala.comanda(lugares[2], minutos=40)
    assert await resumen() == []
    await sala.pasan(5)
    await sala.comanda(lugares[3], minutos=40)
    assert await resumen() == ["4 de 4 restaurantes, 4 comanda(s)"]
    await sala.pasan(5)
    await sala.comanda(lugares[4], minutos=12)
    assert await resumen() == []  # ahora el doble son ocho


@pytest.mark.ac("AC-45.29")
async def test_al_quitar_la_llave_todo_sale_por_correo_en_la_revision_siguiente(
    sala: Sala, caplog: pytest.LogCaptureFixture
) -> None:
    """La marcha atrás: sin `AVISOS_LLAVE`, a los 10 minutos y a quien lo tenga comprobado."""
    assert sala.correo is not None
    ceiba, sin_correo = await sala.restaurante("lupe@x.example"), await sala.restaurante()
    navegadores = [await sala.en_turno(ceiba), (await sala.dueno(ceiba, sin_correo))[0]]
    comanda = await sala.comanda(ceiba, minutos=15)
    await sala.comanda(sin_correo, minutos=15)
    await sala.revisa()
    assert sala.sonaron(*navegadores) == [True, True] and comanda not in await sala.avisos()
    _eventos(caplog)
    await sala.relevo(mensajero=None)
    await sala.pasan(5)
    await sala.revisa()
    assert sala.sonaron(*navegadores) == [False, False]
    [(para, texto)] = sala.correo.llegaron
    assert para == "lupe@x.example" and "Por qué te llega: este correo está" in texto
    assert (await sala.avisos())[comanda] == POR_CORREO
    evento = _eventos(caplog)[-1]
    assert str(sin_correo.id) in evento
    # Con otra llave, las suscripciones de antes no reciben, y el correo sigue.
    sala.mensajero = sala.push.mensajero(llave_nueva())
    await sala.relevo()
    await sala.comanda(ceiba)
    await sala.revisa()
    assert sala.sonaron(*navegadores) == [False, False] and len(sala.correo.llegaron) == 2


async def test_las_cuentas_de_metrics_no_nombran_a_nadie(
    sala: Sala, monkeypatch: pytest.MonkeyPatch
) -> None:
    cuentas = Metricas()
    for modulo in (
        "app.services.alertas",
        "app.services.telefonos_personal",
        "app.api.admin.avisos",
    ):
        monkeypatch.setattr(f"{modulo}.metricas", cuentas)
    ceiba = await sala.restaurante("lupe@x.example")
    marisol, (lupe, _) = await sala.en_turno(ceiba), await sala.dueno(ceiba)
    apagado, _ = await sala.dueno(ceiba)
    sala.push.contesta[apagado.destino] = con_estado(503)
    for minutos in (30, 31, 32):  # tres comandas, un correo
        await sala.comanda(ceiba, minutos=minutos)
    await sala.revisa()
    await sala.acusa(marisol, ruta=ACUSE_DEL_PERSONAL)
    await sala.pasan(5)
    await sala.revisa()
    await sala.acusa(lupe)
    # Uno que no vale no cuenta: inventado, o del otro.
    await sala.acusa(lupe, ruta=ACUSE_DEL_PERSONAL)
    await sala.acusa(marisol, ruta=ACUSE_DEL_DUENO)
    for ruta in (ACUSE_DEL_DUENO, ACUSE_DEL_PERSONAL):
        r = await sala.cliente.post(ruta, json={"acuse": "x" * 20}, headers={SIN_APARATO: "1"})
        assert r.status_code == 204
    assert cuentas.instantanea()["avisos"] == {
        "personal": {"enviadas": 1, "confirmadas": 1},
        "dueno": {"enviadas": 2, "confirmadas": 1, "por_correo": 1},
    }


# ---------------------------------------------------------------------------------------------
# Lo que lee Pedidos: si alguien del personal recibiría
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.18")
async def test_pedidos_dice_a_su_dueno_si_alguien_del_personal_recibiria(sala: Sala) -> None:
    """La misma regla con que se avisa, sin decir cuál aparato ni de quién. Cambia la versión del dueño, que
    es con lo que su pantalla se entera, y no la del personal."""
    ceiba, otro = await sala.restaurante(), await sala.restaurante()
    lupe = await fabricas.crear_usuario(sala.s)
    await fabricas.crear_operador(sala.s, ceiba, lupe)

    async def lee(etag: str | None = None) -> tuple[Any, str]:
        cabeceras = cabecera_de(lupe.firebase_uid) | ({"If-None-Match": etag} if etag else {})
        r = await sala.cliente.get(
            f"/api/v1/admin/restaurantes/{ceiba.id}/mesas-vivo", headers=cabeceras
        )
        return (r.json()["personal_recibe"] if r.status_code == 200 else r.status_code), r.headers[
            "ETag"
        ]

    async def huella() -> str:
        return (await comanda.leer_foto(sala.s, ceiba.id)).huella

    await sala.en_turno(otro)
    recibe, sin_nadie = await lee()
    assert recibe is False and await lee(sin_nadie) == (304, sin_nadie)
    del_personal = await huella()
    await sala.en_turno(ceiba)
    recibe, con_alguien = await lee(sin_nadie)
    assert recibe is True and con_alguien != sin_nadie and await huella() == del_personal
    # Y la foto no vive más que esa sesión abierta: el reloj no avisa.
    foto = await comanda.leer_foto(sala.s, ceiba.id)
    abierta = await sala.s.scalar(
        select(AparatoPersonal.sesion_emitida_en).where(AparatoPersonal.restaurante_id == ceiba.id)
    )
    assert abierta is not None and foto.caduca_en == abierta + VIGENCIA_PERSONAL
    for apaga in ("sale", "otra_llave", "sin_llave"):
        if apaga == "sale":
            await sala.cambia(AparatoPersonal, sesion_emitida_en=None)
        else:
            await sala.cambia(AparatoPersonal, sesion_emitida_en=func.clock_timestamp())
            assert (await lee())[0] is True
            sala.mensajero = sala.push.mensajero() if apaga == "otra_llave" else None  # type: ignore[assignment]
        assert await lee() == (False, sin_nadie)
        if apaga == "otra_llave":
            await sala.cambia(SuscripcionPersonal, llave_huella=sala.mensajero.llave.huella)


async def test_el_personal_no_ve_lo_que_es_del_dueno(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    persona = await fabricas.crear_personal(sala.s, ceiba)
    foto = await comanda.leer_foto(sala.s, ceiba.id)
    assert set(foto.cuerpo_del_dueno()) - set(foto.cuerpo(persona.id)) == {"personal_recibe"}


# ---------------------------------------------------------------------------------------------
# La tabla
# ---------------------------------------------------------------------------------------------


async def test_los_avisos_se_purgan_a_las_48_horas(sala: Sala) -> None:
    ceiba = await sala.restaurante()
    viejas = [await sala.comanda(ceiba) for _ in range(3)]
    await sala.revisa()
    await sala.pasan(48 * 60 - 5)
    reciente = await sala.comanda(ceiba)
    await sala.revisa()
    trabajo = TrabajoPeriodico(sala.fabrica, vigilante=sala.vigilantes[-1])
    trabajo.lote = 2  # más de un lote en una vuelta
    await trabajo.ciclo()
    assert set(await sala.avisos()) == {*viejas, reciente}
    await sala.pasan(5)
    await trabajo.ciclo()
    assert set(await sala.avisos()) == {reciente}
    assert await sala.s.scalar(select(func.count()).select_from(Comanda)) == 4  # sólo la fila


# --- Con datos confirmados: varias conexiones a la vez --------------------------------------------


@dataclass
class Confirmados:
    lugares: list[MesaConfirmada]
    comandas: list[UUID]


@pytest.fixture
async def confirmados(
    _tablas_vacias: None,
) -> AsyncIterator[Callable[[int], Awaitable[Confirmados]]]:
    lugares: list[MesaConfirmada] = []

    async def crear(cuantos: int) -> Confirmados:
        comandas = []
        for i in range(cuantos):
            lugar = await MesaConfirmada.crear()
            lugares.append(lugar)
            async with async_session() as s:
                sesion = SesionGrupal(mesa_id=lugar.mesas[0][0], restaurante_id=lugar.restaurante)
                s.add(sesion)
                await s.flush()
                comanda = Comanda(
                    restaurante_id=lugar.restaurante,
                    mesa_id=lugar.mesas[0][0],
                    sesion_id=sesion.id,
                    secuencia=1,
                    total_estimado=0,
                    num_comensales=1,
                    creada_en=datetime.now(UTC) - timedelta(minutes=40 - i),
                )
                s.add(comanda)
                await s.commit()
                comandas.append(comanda.id)
        return Confirmados(lugares, comandas)

    yield crear
    for lugar in lugares:
        await lugar.borrar()


@pytest.fixture
async def _tablas_vacias() -> None:
    """`Vigilante` mira todos los restaurantes: otra prueba no puede haber dejado comandas confirmadas."""
    async with async_session() as s:
        assert await s.scalar(select(func.count()).select_from(Comanda)) == 0


async def test_un_servicio_que_no_contesta_no_detiene_a_los_demas_restaurantes(
    confirmados: Callable[[int], Awaitable[Confirmados]],
) -> None:
    """Al primero no le contesta nadie y los otros cinco suenan mientras tanto."""
    todos = await confirmados(6)
    push = ServicioFalso()
    mensajero = push.mensajero()
    navegadores = []
    for lugar in todos.lugares:
        async with async_session() as s:
            restaurante = await s.get(Restaurante, lugar.restaurante)
            assert restaurante is not None
            operador = await fabricas.crear_operador(s, restaurante)
            navegadores.append((await conectado(s, operador.usuario_id, mensajero.llave))[0])
    ya, atorado = asyncio.Event(), asyncio.Event()

    async def se_cuelga(peticion: httpx.Request) -> None:
        if str(peticion.url) == navegadores[0].destino:
            atorado.set()
            await ya.wait()

    push.al_llegar = se_cuelga
    v = Vigilante(async_session, url_de_pruebas(), None, 10, mensajero=mensajero)
    revision = asyncio.create_task(v.revisar())
    try:
        await asyncio.wait_for(atorado.wait(), 5)
        for _ in range(250):
            if len(push.llegaron) == 6:
                break
            await asyncio.sleep(0.02)
        assert {r.destino for r in push.llegaron} == {n.destino for n in navegadores}
        assert not revision.done()
    finally:
        ya.set()
        await revision
        await soltar_y_esperar(v)


@pytest.mark.ac("AC-45.12")
async def test_apple_colgado_no_deja_sin_sonar_a_los_duenos_con_android(
    confirmados: Callable[[int], Awaitable[Confirmados]],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Ocho restaurantes con seis iPhone del personal y Apple que no contesta: con un turno para los tres
    servicios, los 48 plazos se comían la revisión entera y no sonaba ningún dueño, ni en ésa ni en las
    siguientes. Los plazos, a la décima parte de los de verdad."""
    todos = await confirmados(8)
    monkeypatch.setattr(alertas, "PLAZO_DE_LAS_NOTIFICACIONES_S", 3.0)
    push = ServicioFalso()
    mensajero = push.mensajero(plazo_s=0.5)
    duenos, de_apple = [], set()
    async with async_session() as s:
        for lugar in todos.lugares:
            restaurante = await s.get(Restaurante, lugar.restaurante)
            assert restaurante is not None
            for _ in range(6):
                de_apple.add((await en_turno(s, restaurante, mensajero, "iphone")).destino)
            operador = await fabricas.crear_operador(s, restaurante)
            duenos.append((await conectado(s, operador.usuario_id, mensajero.llave))[0])

    async def se_cuelga(peticion: httpx.Request) -> None:
        if str(peticion.url) in de_apple:
            await asyncio.sleep(60)

    push.al_llegar = se_cuelga
    v = Vigilante(async_session, url_de_pruebas(), None, 10, mensajero=mensajero)
    try:
        for vez in (1, 2):
            await v.revisar()
            assert [len(push.a(n)) for n in duenos] == [vez] * 8
            llamados = sum(r.destino in de_apple for r in push.llegaron)
            assert 8 * vez <= llamados < 2 * 8 * vez
        # Y a Carta le llega uno por Apple, no uno por teléfono.
        [evento] = [e for e in _eventos(caplog) if "apple" in e]
        assert "48 de 48 envíos (apple: no contesta)" in evento
        assert alertas.PLAZOS_VENCIDOS_SEGUIDOS == 8
    finally:
        await soltar_y_esperar(v)


async def test_una_comanda_que_alguien_atiende_no_detiene_la_revision(
    confirmados: Callable[[int], Awaitable[Confirmados]],
) -> None:
    todos = await confirmados(2)
    async with async_session() as mesero, async_session() as revision:
        await mesero.execute(
            select(Comanda.id).where(Comanda.id == todos.comandas[0]).with_for_update()
        )
        await asyncio.wait_for(alertas.anotar_vistas(revision, 10, None), 5)
        assert set(await revision.scalars(select(AvisoComanda.comanda_id))) == {todos.comandas[1]}
        await mesero.rollback()
        await alertas.anotar_vistas(revision, 10, None)
        assert set(await revision.scalars(select(AvisoComanda.comanda_id))) == set(todos.comandas)


async def test_dos_procesos_que_anotan_la_misma_dejan_una_fila(
    confirmados: Callable[[int], Awaitable[Confirmados]],
) -> None:
    """La segunda espera a la primera, no falla y no mueve la hora en que se vio."""
    todos = await confirmados(1)
    async with async_session() as una, async_session() as otra, async_session() as mira:
        vista_en = datetime.now(UTC) - timedelta(minutes=3)
        una.add(
            AvisoComanda(
                comanda_id=todos.comandas[0],
                restaurante_id=todos.lugares[0].restaurante,
                vista_en=vista_en,
            )
        )
        await una.flush()
        espera = asyncio.create_task(alertas.anotar_vistas(otra, 10, None))
        await asyncio.sleep(0.2)
        assert not espera.done()
        await una.commit()
        await asyncio.wait_for(espera, 5)
        assert (await mira.scalars(select(AvisoComanda.vista_en))).all() == [vista_en]


async def test_el_acuse_y_el_correo_a_la_vez_dejan_las_dos_marcas(
    confirmados: Callable[[int], Awaitable[Confirmados]],
) -> None:
    """Las dos sentencias tocan las mismas filas: la segunda espera y no pisa a la primera."""
    todos = await confirmados(1)
    [lugar], [comanda] = todos.lugares, todos.comandas
    async with async_session() as correo, async_session() as acuse, async_session() as mira:
        await alertas.anotar_vistas(mira, 10, None)
        await correo.execute(
            update(AvisoComanda)
            .where(AvisoComanda.comanda_id == comanda)
            .values(correo_en=func.clock_timestamp())
        )
        hasta = datetime.now(UTC) + timedelta(seconds=5)
        espera = asyncio.create_task(alertas.anotar_confirmadas(acuse, lugar.restaurante, hasta))
        await asyncio.sleep(0.2)
        assert not espera.done()
        await correo.commit()
        await asyncio.wait_for(espera, 5)
        fila = await mira.get(AvisoComanda, comanda, populate_existing=True)
        assert fila is not None and fila.correo_en is not None and fila.confirmada_en is not None


async def test_la_comanda_y_su_aviso_son_del_mismo_restaurante(sala: Sala) -> None:
    """INV-10: la base no deja anotar la comanda de uno a nombre de otro."""
    ceiba, otro = await sala.restaurante(), await sala.restaurante()
    comanda = await sala.comanda(ceiba)
    sala.s.add(AvisoComanda(comanda_id=comanda, restaurante_id=otro.id, vista_en=datetime.now(UTC)))
    with pytest.raises(IntegrityError, match="fk_aviso_comanda_comanda_id"):
        await sala.s.commit()
    await sala.s.rollback()
    assert await sala.avisos() == {}


@pytest.mark.parametrize(
    ("tabla", "se_cae"),
    [("aviso_comanda", True), ("suscripcion_personal", True), ("suscripcion_aviso", False)],
)
async def test_una_consulta_atorada_se_rinde_sola(
    confirmados: Callable[[int], Awaitable[Confirmados]],
    tabla: str,
    se_cae: bool,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Otra conexión tiene la tabla tomada: la revisión termina, no espera a que la suelten, y así los demás
    pasos de `TrabajoPeriodico` corren (`test_g1.py` prueba que uno que lanza no los detiene). Con la tabla
    libre, la siguiente avisa."""
    todos = await confirmados(1)
    push = ServicioFalso()
    mensajero = push.mensajero()
    async with async_session() as s:
        restaurante = await s.get(Restaurante, todos.lugares[0].restaurante)
        assert restaurante is not None
        operador = await fabricas.crear_operador(s, restaurante)
        navegador, _ = await conectado(s, operador.usuario_id, mensajero.llave)
    monkeypatch.setattr(alertas, "PLAZO_CONSULTA_S", 0.4)
    v = Vigilante(async_session, url_de_pruebas(), None, 10, mensajero=mensajero)
    try:
        async with async_session() as otra:
            await otra.execute(text(f"LOCK TABLE {tabla} IN ACCESS EXCLUSIVE MODE"))
            if se_cae:
                with pytest.raises(DBAPIError, match="statement timeout"):
                    await asyncio.wait_for(v.revisar(), 10)
            else:
                await asyncio.wait_for(v.revisar(), 10)
                assert any(
                    "falló la notificación al dueño" in r.getMessage() for r in caplog.records
                )
            assert push.a(navegador) == []
            await otra.rollback()
        await v.revisar()
        assert len(push.a(navegador)) == 1
    finally:
        await soltar_y_esperar(v)
