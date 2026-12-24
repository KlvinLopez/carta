"""T-4.58 · el correo comprobado (US-45, AC-45.1 a AC-45.7 y AC-45.27, ADR-025 §7).

Lo que pasa a la vez está en `test_correo_comprobado_carreras.py`, y las rutas con un restaurante ajeno o
apagado, en `test_aislamiento.py`. Los correos salen por el enviador de verdad hacia un Resend simulado.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
import sentry_sdk
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import observabilidad
from app.core.config import Settings, settings
from app.db.models import (
    ComprobacionCorreo,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.main import app
from app.services import alertas, bajas, correo_comprobado
from app.services.aviso_de_baja import AvisadorDeBajas, obtener_avisador
from app.services.correo_comprobado import (
    ENTRE_TODOS,
    POR_BUZON,
    POR_CUENTA,
    POR_RESTAURANTE,
    RECHAZADAS_POR_CUENTA,
    REPETICIONES,
    Mandador,
    huellas,
    obtener_mandador,
)
from app.services.sesion import TrabajoPeriodico
from tests import fabricas
from tests.auth_pruebas import cabecera_de
from tests.correo_pruebas import (
    LLAVE,
    REMITENTE,
    Resend,
    colgado,
    comprobado,
    contesta,
    sin_conexion,
)
from tests.huella_pruebas import huella
from tests.unit.test_observabilidad import TransporteEnMemoria

ADMIN = "/api/v1/admin"
ENLACE = f"{ADMIN}/correo"
CUENTA = "lupe@correo.example"
OTRO = "caja@laceiba.example"
AJENO = "hola@lacieba.example"  # con el error de dedo: es de alguien más
RECURSO = (404, "RECURSO_NO_ENCONTRADO")


def _codigo(respuesta: Response) -> tuple[int, str]:
    return respuesta.status_code, respuesta.json()["error"]["codigo"]


@dataclass
class Dueno:
    """Alguien con su cuenta y un restaurante."""

    cliente: AsyncClient
    s: AsyncSession
    uid: str
    usuario_id: UUID
    rid: UUID
    cuenta: str | None = CUENTA

    @property
    def cabecera(self) -> dict[str, str]:
        return cabecera_de(self.uid, correo=self.cuenta)

    async def abrir_el_panel(self) -> None:
        r = await self.cliente.get(f"{ADMIN}/restaurantes", headers=self.cabecera)
        assert r.status_code == 200, r.text

    async def guardar(self, correo: str | None) -> Response:
        return await self.cliente.patch(
            f"{ADMIN}/restaurantes/{self.rid}", json={"email": correo}, headers=self.cabecera
        )

    async def pedir(self) -> Response:
        return await self.cliente.post(
            f"{ADMIN}/restaurantes/{self.rid}/correo/comprobacion", headers=self.cabecera
        )

    async def ver(self) -> dict[str, Any]:
        r = await self.cliente.get(f"{ADMIN}/restaurantes/{self.rid}/correo", headers=self.cabecera)
        assert r.status_code == 200, r.text
        return dict(r.json())

    async def estado(self) -> str:
        return str((await self.ver())["estado"])

    async def recibe(self) -> str | None:
        """A dónde le escribiría G1 ahora mismo."""
        destino = await alertas.leer_destino(self.s, self.rid)
        assert destino is not None
        return destino.correo


@dataclass
class Escena:
    cliente: AsyncClient
    s: AsyncSession
    resend: Resend
    lupe: Dueno
    otros: list[Dueno] = field(default_factory=list)

    async def otro(self, *, email: str | None = None, cuenta: str | None = None, **k: Any) -> Dueno:
        n = len(self.otros)
        restaurante = await fabricas.crear_restaurante(self.s, nombre=f"Otro {n}", email=email)
        usuario = k.get("usuario") or await fabricas.crear_usuario(self.s)
        await fabricas.crear_operador(self.s, restaurante, usuario)
        nuevo = Dueno(
            self.cliente,
            self.s,
            usuario.firebase_uid,
            usuario.id,
            restaurante.id,
            cuenta or f"dueno{n}@correo.example",
        )
        self.otros.append(nuevo)
        return nuevo

    async def otra_vez(self, de: Dueno) -> Response:
        """«Mandar otra vez», cuando ya no se confunde con un segundo toque."""
        await self.hace(correo_comprobado.EN_CURSO, de.rid)
        return await de.pedir()

    async def enlace(self, que: str, pase: str) -> Response:
        return await self.cliente.post(f"{ENLACE}/{que}", json={"pase": pase})

    async def acepta(self, pase: str) -> None:
        r = await self.enlace("aceptar", pase)
        assert r.status_code == 204, r.text

    async def rechaza(self, pase: str) -> None:
        r = await self.enlace("rechazar", pase)
        assert r.status_code == 204, r.text

    async def hace(self, cuanto: timedelta, rid: UUID | None = None) -> None:
        """Como si todo lo de la comprobación hubiera pasado hace `cuanto` más."""
        cambio = update(ComprobacionCorreo).values(
            pedida_en=ComprobacionCorreo.pedida_en - cuanto,
            salio_en=ComprobacionCorreo.salio_en - cuanto,
            rechazada_en=ComprobacionCorreo.rechazada_en - cuanto,
        )
        if rid is not None:
            cambio = cambio.where(ComprobacionCorreo.restaurante_id == rid)
        await self.s.execute(cambio)
        await self.s.commit()

    async def filas(self) -> int:
        return int(await self.s.scalar(select(func.count()).select_from(ComprobacionCorreo)) or 0)

    async def apunta(self, *quienes: UUID | None, buzon: str = "b", **valores: Any) -> None:
        """Un envío de `lupe` por cada cuenta, sin mandar nada."""
        for quien in quienes:
            base = {"motivo": "comprobacion", "huella": "h", "huella_buzon": buzon}
            self.s.add(
                ComprobacionCorreo(
                    restaurante_id=self.lupe.rid, usuario_id=quien, **(base | valores)
                )
            )
        await self.s.commit()

    async def rol(self, de: Dueno, **valores: Any) -> None:
        await self.s.execute(
            update(OperadorRestaurante)
            .where(
                OperadorRestaurante.usuario_id == de.usuario_id,
                OperadorRestaurante.restaurante_id == de.rid,
            )
            .values(**valores)
        )
        await self.s.commit()


@pytest.fixture
async def escena(cliente: AsyncClient, sesion: AsyncSession) -> AsyncIterator[Escena]:
    restaurante = await fabricas.crear_restaurante(sesion, nombre="La Ceiba")
    usuario = await fabricas.crear_usuario(sesion)
    await fabricas.crear_operador(sesion, restaurante, usuario)
    lupe = Dueno(cliente, sesion, usuario.firebase_uid, usuario.id, restaurante.id)
    resend = Resend()
    mandador = resend.mandador()
    app.dependency_overrides[obtener_mandador] = lambda: mandador
    try:
        yield Escena(cliente, sesion, resend, lupe)
    finally:
        app.dependency_overrides.pop(obtener_mandador, None)


def sin_llave() -> None:
    app.dependency_overrides[obtener_mandador] = lambda: Mandador(None)


# ---------------------------------------------------------------------------------------------
# Con el botón
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.1")
async def test_guardar_otro_correo_manda_uno_solo_y_no_recibe_nada_hasta_el_si(
    escena: Escena,
) -> None:
    lupe, resend = escena.lupe, escena.resend
    for _ in range(3):  # guardar lo mismo otra vez no manda otro
        r = await lupe.guardar(OTRO)
        assert r.status_code == 200 and r.json()["email"] == OTRO
    assert resend.a() == [OTRO]
    cuerpo = resend.llegaron[0].cuerpo
    assert "«La Ceiba»" in cuerpo["text"] and "«La Ceiba»" in cuerpo["html"]
    assert "La Ceiba" not in cuerpo["subject"]
    assert await lupe.estado() == "esperando" and await lupe.recibe() is None
    await escena.acepta(resend.llegaron[0].pase)
    assert await lupe.estado() == "comprobado" and await lupe.recibe() == OTRO


@pytest.mark.ac("AC-45.1")
async def test_el_correo_del_alta_se_comprueba_igual(escena: Escena) -> None:
    r = await escena.cliente.post(
        f"{ADMIN}/restaurantes",
        json={"nombre": "Nuevo", "email": OTRO},
        headers=escena.lupe.cabecera,
    )
    assert r.status_code == 201 and r.json()["email"] == OTRO
    assert escena.resend.a() == [OTRO]
    r = await escena.cliente.post(
        f"{ADMIN}/restaurantes",
        json={"nombre": "Nuevo con el suyo", "email": CUENTA.upper()},
        headers=escena.lupe.cabecera,
    )
    destino = await alertas.leer_destino(escena.s, UUID(r.json()["id"]))
    assert destino is not None and destino.correo == CUENTA.upper()
    assert escena.resend.a() == [OTRO]


@pytest.mark.ac("AC-45.1")
async def test_guardar_otra_cosa_no_manda_ningun_correo(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    r = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{escena.lupe.rid}",
        json={"telefono": "55 1234 5678"},
        headers=escena.lupe.cabecera,
    )
    assert r.status_code == 200 and len(escena.resend.llegaron) == 1


@pytest.mark.ac("AC-45.1")
@pytest.mark.parametrize("estado", ["falta", "esperando", "rechazado", "vencido"])
async def test_ningun_camino_le_escribe_a_un_correo_sin_comprobar(
    escena: Escena, estado: str
) -> None:
    """G1 y la baja, los dos que escriben a `restaurante.email`, y el correo que ya estaba escrito."""
    lupe = escena.lupe
    if estado == "falta":
        await escena.s.execute(update(Restaurante).values(email=OTRO))
        await escena.s.commit()
    else:
        await lupe.guardar(OTRO)
        if estado == "rechazado":
            await escena.rechaza(escena.resend.llegaron[0].pase)
        if estado == "vencido":
            await escena.hace(timedelta(hours=24))
    assert await lupe.estado() == ("falta" if estado == "vencido" else estado)
    assert await lupe.recibe() is None

    de_bajas = Resend()
    avisador = AvisadorDeBajas(de_bajas.enviador, None)
    app.dependency_overrides[obtener_avisador] = lambda: avisador
    try:
        r = await escena.cliente.post(
            f"{ADMIN}/restaurantes/{lupe.rid}/baja",
            json={"nombre": "La Ceiba"},
            headers=lupe.cabecera,
        )
        assert r.status_code == 200, r.text
        await avisador.esperar()
    finally:
        app.dependency_overrides.pop(obtener_avisador, None)
    assert de_bajas.a() == [CUENTA]  # la cuenta sí; el correo del restaurante, no


@pytest.mark.ac("AC-45.1")
async def test_el_correo_de_la_baja_si_llega_al_comprobado(escena: Escena) -> None:
    lupe = escena.lupe
    await lupe.guardar(OTRO)
    await escena.acepta(escena.resend.llegaron[0].pase)
    from datetime import UTC

    _, datos = await bajas.dar_de_baja(
        escena.s, lupe.usuario_id, lupe.rid, nombre="La Ceiba", entro_en=datetime.now(UTC)
    )
    assert datos is not None and datos.correo == OTRO


# ---------------------------------------------------------------------------------------------
# Solo: el correo con el que entra
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.2")
@pytest.mark.parametrize("escrito", [CUENTA, "LUPE@Correo.Example", f"  {CUENTA} "])
async def test_el_correo_de_la_cuenta_ya_escrito_sirve_con_abrir_el_panel(
    escena: Escena, escrito: str
) -> None:
    """Un restaurante de antes de este cambio: nadie toca nada y no sale ningún correo."""
    lupe = escena.lupe
    await escena.s.execute(update(Restaurante).values(email=escrito))
    await escena.s.commit()
    assert await lupe.recibe() is None
    await lupe.abrir_el_panel()
    assert await lupe.recibe() == escrito.strip()
    assert await lupe.estado() == "de_la_cuenta" and escena.resend.llegaron == []


@pytest.mark.ac("AC-45.1")
async def test_guardar_otra_vez_el_mismo_correo_no_manda_otro(escena: Escena) -> None:
    """Un panel de antes, o quien usa la API, puede mandar el correo sin haberlo cambiado."""
    await escena.lupe.guardar(OTRO)
    await escena.hace(timedelta(hours=1))
    await escena.lupe.guardar(OTRO.upper())
    assert len(escena.resend.llegaron) == 1
    await escena.acepta(escena.resend.llegaron[0].pase)


@pytest.mark.ac("AC-45.2")
async def test_guardar_el_de_su_cuenta_no_manda_nada_y_volver_a_el_tampoco(escena: Escena) -> None:
    lupe = escena.lupe
    await lupe.guardar(CUENTA)
    assert await lupe.recibe() == CUENTA
    await lupe.guardar(OTRO)
    assert await lupe.recibe() is None  # deja de valer solo, sin que nadie lo borre
    await lupe.guardar(CUENTA)
    assert await lupe.recibe() == CUENTA
    assert escena.resend.a() == [OTRO]


@pytest.mark.ac("AC-45.2")
async def test_sin_un_correo_verificado_en_el_acceso_no_se_comprueba_solo(escena: Escena) -> None:
    """`IdentidadFirebase.correo` llega vacío si Firebase no lo da por verificado (`test_firebase.py`)."""
    lupe = escena.lupe
    lupe.cuenta = None
    await escena.s.execute(update(Restaurante).values(email=CUENTA))
    await escena.s.commit()
    await lupe.abrir_el_panel()
    assert await lupe.estado() == "falta" and await lupe.recibe() is None


@pytest.mark.ac("AC-45.2")
async def test_sin_un_correo_verificado_en_el_acceso_no_se_le_escribe_a_nadie(
    escena: Escena,
) -> None:
    lupe = escena.lupe
    lupe.cuenta = None
    r = await lupe.guardar(OTRO)
    assert r.status_code == 200 and r.json()["email"] == OTRO  # guardar sigue funcionando
    r = await escena.cliente.post(
        f"{ADMIN}/restaurantes", json={"nombre": "Nuevo", "email": OTRO}, headers=lupe.cabecera
    )
    assert r.status_code == 201
    for suyo in (lupe, replace(lupe, rid=UUID(r.json()["id"]))):
        assert await suyo.estado() == "falta"
        r = await suyo.pedir()
        assert _codigo(r) == (409, "CUENTA_SIN_COMPROBAR")
        assert r.json()["error"]["mensaje"] == correo_comprobado.MENSAJE_CUENTA
    assert escena.resend.llegaron == [] and await escena.filas() == 0
    lupe.cuenta = CUENTA  # entra con Google: ya puede
    assert (await lupe.pedir()).json()["estado"] == "esperando"
    lupe.cuenta = None  # y lo que no manda nada no se niega
    await escena.acepta(escena.resend.llegaron[0].pase)
    assert (await lupe.pedir()).json()["estado"] == "comprobado"


@pytest.mark.ac("AC-45.2")
async def test_una_cuenta_verificada_que_no_puede_recibir_avisos_si_puede_pedir(
    escena: Escena,
) -> None:
    """Un correo con acentos no tiene huella, pero Firebase sí lo dio por verificado."""
    escena.lupe.cuenta = "ñandú@correo.example"
    assert huellas(escena.lupe.cuenta) is None
    await escena.lupe.guardar(OTRO)
    assert await escena.lupe.estado() == "esperando"


@pytest.mark.ac("AC-45.2")
async def test_abrir_el_panel_comprueba_todos_sus_restaurantes(escena: Escena) -> None:
    usuario = await escena.s.get(Usuario, escena.lupe.usuario_id)
    suyos = [escena.lupe, await escena.otro(usuario=usuario, cuenta=CUENTA)]
    await escena.s.execute(update(Restaurante).values(email=CUENTA))
    await escena.s.commit()
    await escena.lupe.abrir_el_panel()
    assert [await suyo.recibe() for suyo in suyos] == [CUENTA, CUENTA]


@pytest.mark.ac("AC-45.2")
async def test_otro_dueno_que_abre_el_panel_no_le_quita_el_suyo_al_primero(
    escena: Escena,
) -> None:
    lupe = escena.lupe
    await lupe.guardar(CUENTA)
    restaurante = await escena.s.get(Restaurante, lupe.rid)
    assert restaurante is not None
    socio = await fabricas.crear_usuario(escena.s)
    await fabricas.crear_operador(escena.s, restaurante, socio)
    el_socio = replace(
        lupe, uid=socio.firebase_uid, usuario_id=socio.id, cuenta="socio@correo.example"
    )
    antes = await huella(escena.s)
    await el_socio.abrir_el_panel()
    assert await el_socio.estado() == "comprobado"
    assert await lupe.recibe() == CUENTA and await huella(escena.s) == antes


@pytest.mark.ac("AC-45.2")
@pytest.mark.parametrize("cambio", [{"activo": False}, {"rol": RolOperador.gerente}])
async def test_deja_de_valer_si_esa_persona_deja_de_ser_duena(
    escena: Escena, cambio: dict[str, Any]
) -> None:
    lupe = escena.lupe
    await lupe.guardar(CUENTA)
    assert await lupe.recibe() == CUENTA
    await escena.rol(lupe, **cambio)
    assert await lupe.recibe() is None
    if "rol" in cambio:
        await lupe.abrir_el_panel()  # como gerente no lo vuelve a comprobar
        assert await lupe.recibe() is None and await lupe.estado() == "falta"


@pytest.mark.ac("AC-45.2")
async def test_el_comprobado_con_el_boton_no_depende_de_nadie(escena: Escena) -> None:
    lupe = escena.lupe
    await lupe.guardar(OTRO)
    await escena.acepta(escena.resend.llegaron[0].pase)
    await escena.rol(lupe, activo=False)
    assert await lupe.recibe() == OTRO


@pytest.mark.ac("AC-45.2")
async def test_el_correo_de_un_gerente_no_se_comprueba_solo(escena: Escena) -> None:
    gerente = await escena.otro(cuenta="gerente@correo.example")
    await escena.s.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.usuario_id == gerente.usuario_id)
        .values(restaurante_id=escena.lupe.rid, rol=RolOperador.gerente)
    )
    await escena.s.execute(update(Restaurante).values(email="gerente@correo.example"))
    await escena.s.commit()
    gerente.rid = escena.lupe.rid
    await gerente.abrir_el_panel()
    assert await gerente.estado() == "falta" and await escena.lupe.recibe() is None


@pytest.mark.ac("AC-45.2")
async def test_si_la_cuenta_cambia_de_correo_el_de_antes_deja_de_valer(escena: Escena) -> None:
    lupe = escena.lupe
    await lupe.guardar(CUENTA)
    lupe.cuenta = "lupe.nueva@correo.example"
    await lupe.abrir_el_panel()
    assert await lupe.recibe() is None and await lupe.estado() == "falta"


@pytest.mark.ac("AC-45.2")
async def test_abrir_el_panel_otra_vez_no_escribe_nada(escena: Escena) -> None:
    await escena.lupe.guardar(CUENTA)
    antes = await huella(escena.s)
    await escena.lupe.abrir_el_panel()
    await escena.lupe.ver()
    assert await huella(escena.s) == antes


# ---------------------------------------------------------------------------------------------
# El enlace: abrir no cambia nada, y cuándo deja de servir
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.3")
async def test_abrir_el_enlace_dice_quien_pregunta_y_no_cambia_nada(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    pase = escena.resend.llegaron[0].pase
    antes = await huella(escena.s)
    for _ in range(2):
        r = await escena.enlace("ver", pase)
        assert (r.status_code, r.json()) == (200, {"restaurante": "«La Ceiba»"})
    for que in ("ver", "aceptar", "rechazar"):
        for metodo in ("GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"):
            r = await escena.cliente.request(metodo, f"{ENLACE}/{que}", params={"pase": pase})
            assert r.status_code == 405, (metodo, que)
        r = await escena.cliente.post(f"{ENLACE}/{que}", params={"pase": pase})
        assert r.status_code == 422  # el pase sólo vale en el cuerpo
    for metodo in ("GET", "HEAD"):
        await escena.cliente.request(metodo, "/admin/correo")
    assert await huella(escena.s) == antes and await escena.lupe.recibe() is None


@pytest.mark.ac("AC-45.3")
async def test_ni_el_correo_ni_la_pagina_ensenan_el_telefono_que_traiga_el_nombre(
    escena: Escena,
) -> None:
    await escena.s.execute(
        update(Restaurante).values(nombre="Llama ya al +52 55 1234 5678", slug="al-55-1234-5678")
    )
    await escena.s.commit()
    await escena.lupe.guardar(OTRO)
    [recibido] = escena.resend.llegaron
    dice = recibido.cuerpo["text"] + recibido.cuerpo["html"]
    assert "1234" not in dice.replace(recibido.pase, "")
    r = await escena.enlace("ver", recibido.pase)
    assert r.json() == {"restaurante": "«Llama ya al •••»"}


@pytest.mark.ac("AC-45.3")
async def test_decir_que_si_dos_veces_contesta_lo_mismo(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    pase = escena.resend.llegaron[0].pase
    await escena.acepta(pase)
    await escena.acepta(pase)
    assert await escena.lupe.recibe() == OTRO


async def _no_sirve_para_decir_que_si(escena: Escena, pase: str) -> None:
    antes = await huella(escena.s)
    r = await escena.enlace("ver", pase)
    assert (r.status_code, r.json()) == (200, {"restaurante": None})
    r = await escena.enlace("aceptar", pase)
    assert _codigo(r) == (409, "ENLACE_YA_NO_SIRVE")
    assert r.json()["error"]["mensaje"] == "Este enlace ya no sirve."
    assert await huella(escena.s) == antes


@pytest.mark.ac("AC-45.5")
async def test_el_enlace_de_un_correo_que_ya_cambio_no_sirve(escena: Escena) -> None:
    """El escenario de la spec: `hola@…` cambiado a `caja@…`; tocar el primero no comprueba ninguno."""
    await escena.lupe.guardar(AJENO)
    await escena.lupe.guardar(OTRO)
    primero, segundo = (r.pase for r in escena.resend.llegaron)
    await _no_sirve_para_decir_que_si(escena, primero)
    assert await escena.lupe.recibe() is None
    await escena.acepta(segundo)
    assert await escena.lupe.recibe() == OTRO


@pytest.mark.ac("AC-45.5")
async def test_volver_al_primer_correo_no_revive_su_enlace(escena: Escena) -> None:
    await escena.lupe.guardar(AJENO)
    await escena.lupe.guardar(OTRO)
    await escena.s.execute(update(Restaurante).values(email=AJENO))
    await escena.s.commit()
    await _no_sirve_para_decir_que_si(escena, escena.resend.llegaron[0].pase)


@pytest.mark.ac("AC-45.5")
async def test_solo_sirve_el_ultimo_envio(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    assert 0 < (await escena.lupe.ver())["reintentar_en_s"] <= 20
    r = await escena.lupe.pedir()  # un segundo toque no manda otro
    assert r.json()["estado"] == "esperando" and len(escena.resend.llegaron) == 1
    r = await escena.otra_vez(escena.lupe)
    assert r.status_code == 200 and r.json()["estado"] == "esperando"
    primero, segundo = (r.pase for r in escena.resend.llegaron)
    assert primero != segundo
    await _no_sirve_para_decir_que_si(escena, primero)
    await escena.acepta(segundo)


@pytest.mark.ac("AC-45.5")
async def test_el_ultimo_lo_es_aunque_el_reloj_de_la_base_retroceda(escena: Escena) -> None:
    lupe = escena.lupe
    await lupe.guardar(OTRO)
    await escena.hace(timedelta(minutes=-2))  # salió con la hora adelantada
    await lupe.guardar("tercera@laceiba.example")
    viejo, nuevo = escena.resend.llegaron
    await _no_sirve_para_decir_que_si(escena, viejo.pase)
    await escena.acepta(nuevo.pase)
    assert await lupe.recibe() == "tercera@laceiba.example"


@pytest.mark.ac("AC-45.5")
async def test_a_las_24_horas_deja_de_servir(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    pase = escena.resend.llegaron[0].pase
    await escena.hace(timedelta(hours=23, minutes=59))
    assert (await escena.enlace("ver", pase)).json()["restaurante"]
    await escena.hace(timedelta(minutes=1))
    await _no_sirve_para_decir_que_si(escena, pase)
    assert await escena.lupe.estado() == "falta"


@pytest.mark.ac("AC-45.5")
async def test_con_el_restaurante_apagado_no_sirve_para_el_si_y_si_para_el_no(
    escena: Escena,
) -> None:
    await escena.lupe.guardar(OTRO)
    pase = escena.resend.llegaron[0].pase
    await escena.s.execute(update(Restaurante).values(activo=False))
    await escena.s.commit()
    await _no_sirve_para_decir_que_si(escena, pase)
    await escena.rechaza(pase)
    await escena.s.execute(update(Restaurante).values(activo=True))
    await escena.s.commit()
    assert await escena.lupe.estado() == "rechazado"


@pytest.mark.ac("AC-45.27")
async def test_un_pase_inventado_o_cambiado_da_el_mismo_404_en_las_tres(escena: Escena) -> None:
    otro = await escena.otro()
    await escena.lupe.guardar(OTRO)
    await otro.guardar("otro@x.example")
    mio, ajeno = (r.pase for r in escena.resend.llegaron)
    await escena.s.execute(
        text("DELETE FROM comprobacion_correo WHERE restaurante_id = :r"), {"r": otro.rid}
    )
    await escena.s.commit()
    id_, _, firma = mio.partition(".")
    malos = [
        "x",
        "x" * 200,
        mio[:-1],
        f"{id_}.{'A' * 43}",
        f"{ajeno.partition('.')[0]}.{firma}",
        ajeno,  # genuino, y su fila ya no existe
        f" {mio}",
        f"{mio}\n",
        "ñ" * 22 + "." + "A" * 43,
    ]
    antes = await huella(escena.s)
    cuerpos = set()
    for que in ("ver", "aceptar", "rechazar"):
        for malo in malos:
            r = await escena.enlace(que, malo)
            assert _codigo(r) == RECURSO, (que, malo)
            cuerpos.add(str({**r.json()["error"], "request_id": None}))
    assert len(cuerpos) == 1 and await huella(escena.s) == antes


# ---------------------------------------------------------------------------------------------
# «No es para mí»
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.4")
async def test_el_lunes_se_equivoca_el_jueves_le_dicen_que_no_y_el_bueno_sigue(
    escena: Escena,
) -> None:
    lupe = escena.lupe
    await lupe.guardar(AJENO)
    await lupe.guardar(OTRO)
    del_desconocido, el_bueno = (r.pase for r in escena.resend.llegaron)
    await escena.acepta(el_bueno)
    await escena.hace(timedelta(days=3))
    await escena.rechaza(del_desconocido)
    assert await lupe.estado() == "comprobado" and await lupe.recibe() == OTRO
    # Y a la dirección equivocada ya no se le escribe por este restaurante.
    await lupe.guardar(AJENO)
    assert await lupe.estado() == "rechazado"
    r = await lupe.pedir()
    assert r.status_code == 200 and r.json()["estado"] == "rechazado"
    assert escena.resend.a() == [AJENO, OTRO]


@pytest.mark.ac("AC-45.4")
async def test_quien_dijo_que_si_puede_arrepentirse(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    pase = escena.resend.llegaron[0].pase
    await escena.acepta(pase)
    await escena.rechaza(pase)
    assert await escena.lupe.recibe() is None and await escena.lupe.estado() == "rechazado"
    await _no_sirve_para_decir_que_si(escena, pase)  # el rechazo gana


@pytest.mark.ac("AC-45.4")
async def test_el_rechazo_por_un_restaurante_no_toca_al_otro(escena: Escena) -> None:
    otro = await escena.otro()
    for quien in (escena.lupe, otro):
        await quien.guardar(OTRO)
    uno, dos = (r.pase for r in escena.resend.llegaron)
    await escena.acepta(uno)
    await escena.acepta(dos)
    await escena.rechaza(uno)
    assert await escena.lupe.recibe() is None
    assert await otro.recibe() == OTRO and await otro.estado() == "comprobado"


@pytest.mark.ac("AC-45.4")
@pytest.mark.parametrize("variante", ["CAJA@LaCeiba.example", "caja+1@laceiba.example"])
async def test_el_rechazo_vale_para_el_mismo_buzon_escrito_de_otra_forma(
    escena: Escena, variante: str
) -> None:
    await escena.lupe.guardar(OTRO)
    await escena.rechaza(escena.resend.llegaron[0].pase)
    await escena.lupe.guardar(variante)
    assert await escena.lupe.estado() == "rechazado" and len(escena.resend.llegaron) == 1


@pytest.mark.ac("AC-45.4")
async def test_el_rechazo_de_un_alias_no_quita_la_comprobacion_del_otro(escena: Escena) -> None:
    """Dos direcciones del mismo buzón: quita la comprobación sólo la que rechaza, exacta."""
    lupe = escena.lupe
    await lupe.guardar("caja+1@laceiba.example")
    await lupe.guardar(OTRO)
    alias, buena = (r.pase for r in escena.resend.llegaron)
    await escena.acepta(buena)
    await escena.rechaza(alias)
    assert await lupe.recibe() == OTRO and await lupe.estado() == "comprobado"


@pytest.mark.ac("AC-45.4")
async def test_el_rechazo_dura_90_dias(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    await escena.hace(timedelta(days=2))  # vencido, y todavía se puede decir que no
    await escena.rechaza(escena.resend.llegaron[0].pase)
    await escena.hace(timedelta(days=89))
    assert await escena.lupe.estado() == "rechazado"
    await escena.hace(timedelta(days=1))
    assert await escena.lupe.estado() == "falta"
    assert (await escena.lupe.pedir()).json()["estado"] == "esperando"


@pytest.mark.ac("AC-45.4")
async def test_entrar_con_esa_cuenta_lo_levanta_solo_donde_es_duena(escena: Escena) -> None:
    lupe = escena.lupe
    otro = await escena.otro()
    for quien in (lupe, otro):
        await quien.guardar("lupe+avisos@correo.example" if quien is lupe else CUENTA)
    for r in list(escena.resend.llegaron):
        await escena.rechaza(r.pase)
    assert await lupe.estado() == "esperando"  # `ver` también lo levanta: es ella
    assert await otro.estado() == "rechazado"  # ahí no es dueña
    await lupe.guardar(CUENTA)
    assert await lupe.recibe() == CUENTA


# ---------------------------------------------------------------------------------------------
# Quién lo cambia
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.6")
@pytest.mark.parametrize("correo", [OTRO, CUENTA, None])
async def test_un_gerente_lo_ve_y_no_lo_cambia_ni_lo_pide(
    escena: Escena, correo: str | None
) -> None:
    lupe = escena.lupe
    await lupe.guardar(AJENO)
    await escena.rol(lupe, rol=RolOperador.gerente)
    antes = await huella(escena.s)
    # El mismo error que con la variante de entrada, y no cambia nada: tampoco lo que venga con él.
    r = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}",
        json={"email": correo, "nombre": "Otro nombre"},
        headers=lupe.cabecera,
    )
    variante = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}",
        json={"variante_entrada": "comoda"},
        headers=lupe.cabecera,
    )
    assert _codigo(r) == _codigo(variante) == _codigo(await lupe.pedir()) == RECURSO
    assert r.json()["error"]["mensaje"] == variante.json()["error"]["mensaje"]
    assert await huella(escena.s) == antes and len(escena.resend.llegaron) == 1
    visto = await lupe.ver()
    assert visto["puede_cambiarlo"] is False and visto["puede_desde"] is None
    assert (visto["correo"], visto["estado"]) == (AJENO, "falta")
    r = await escena.cliente.patch(
        f"{ADMIN}/restaurantes/{lupe.rid}", json={"nombre": "Otro nombre"}, headers=lupe.cabecera
    )
    assert r.status_code == 200  # lo demás sí lo edita


@pytest.mark.ac("AC-45.6")
async def test_un_gerente_solo_ve_si_esta_comprobado(escena: Escena) -> None:
    gerente = await escena.otro(cuenta="gerente@correo.example")
    await escena.s.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.usuario_id == gerente.usuario_id)
        .values(restaurante_id=escena.lupe.rid, rol=RolOperador.gerente)
    )
    await escena.s.commit()
    gerente.rid = escena.lupe.rid
    assert await gerente.estado() == "vacio"
    await escena.lupe.guardar(CUENTA)
    assert await gerente.estado() == "comprobado"
    await escena.lupe.guardar(OTRO)
    assert (await gerente.estado(), await escena.lupe.estado()) == ("falta", "esperando")
    await escena.rechaza(escena.resend.llegaron[0].pase)
    assert (await gerente.estado(), await escena.lupe.estado()) == ("falta", "rechazado")


# ---------------------------------------------------------------------------------------------
# Los topes
# ---------------------------------------------------------------------------------------------


async def _no_caben(respuesta: Response) -> datetime:
    assert _codigo(respuesta) == (409, "YA_NO_CABEN_CORREOS"), respuesta.text
    detalles = respuesta.json()["error"]["detalles"]
    assert set(detalles) == {"puede_desde"}  # ni cuál tope ni cuántos llevan otros
    return datetime.fromisoformat(detalles["puede_desde"])


async def _hora(escena: Escena) -> datetime:
    ahora = await escena.s.scalar(select(func.clock_timestamp()))
    assert ahora is not None
    return ahora


@pytest.mark.ac("AC-45.7")
async def test_tres_por_restaurante_y_dice_la_hora_exacta(escena: Escena) -> None:
    lupe = escena.lupe
    await lupe.guardar(OTRO)
    await escena.hace(timedelta(hours=5))
    for _ in range(POR_RESTAURANTE - 1):
        assert (await escena.otra_vez(lupe)).status_code == 200
    await escena.hace(correo_comprobado.EN_CURSO)
    primero = await escena.s.scalar(select(func.min(ComprobacionCorreo.pedida_en)))
    assert primero is not None
    antes = await huella(escena.s)
    assert await _no_caben(await lupe.pedir()) == primero + timedelta(hours=24)
    assert await huella(escena.s) == antes and len(escena.resend.llegaron) == POR_RESTAURANTE
    visto = await lupe.ver()
    assert visto["estado"] == "esperando"  # el enlace que ya tiene sigue sirviendo
    assert datetime.fromisoformat(visto["puede_desde"]) == primero + timedelta(hours=24)
    # A la hora dicha cabe otro.
    await escena.hace(timedelta(hours=19) - correo_comprobado.EN_CURSO)
    assert (await lupe.ver())["puede_desde"] is None
    assert (await lupe.pedir()).status_code == 200


@pytest.mark.ac("AC-45.7")
async def test_dos_duenos_no_suman_mas_de_tres_en_su_restaurante(escena: Escena) -> None:
    lupe = escena.lupe
    socio = await fabricas.crear_usuario(escena.s)
    restaurante = await escena.s.get(Restaurante, lupe.rid)
    assert restaurante is not None
    await fabricas.crear_operador(escena.s, restaurante, socio)
    el_socio = replace(
        lupe, uid=socio.firebase_uid, usuario_id=socio.id, cuenta="socio@correo.example"
    )
    await lupe.guardar(OTRO)
    assert (await escena.otra_vez(lupe)).status_code == 200
    assert (await escena.otra_vez(el_socio)).status_code == 200
    await _no_caben(await escena.otra_vez(el_socio))
    assert len(escena.resend.llegaron) == POR_RESTAURANTE


@pytest.mark.ac("AC-45.7")
async def test_tres_por_cuenta_entre_sus_restaurantes(escena: Escena) -> None:
    lupe = escena.lupe
    usuario = await escena.s.get(Usuario, lupe.usuario_id)
    suyos = [lupe, *[await escena.otro(usuario=usuario, cuenta=CUENTA) for _ in range(POR_CUENTA)]]
    for i, suyo in enumerate(suyos):
        await suyo.guardar(f"r{i}@x.example")
    assert len(escena.resend.llegaron) == POR_CUENTA
    # El correo quedó guardado; falta comprobarlo y ya sabe desde cuándo.
    visto = await suyos[-1].ver()
    assert (visto["correo"], visto["estado"]) == (f"r{POR_CUENTA}@x.example", "falta")
    assert visto["puede_desde"] is not None
    await _no_caben(await suyos[-1].pedir())
    ajeno = await escena.otro()
    await ajeno.guardar("ajeno@x.example")
    assert await ajeno.estado() == "esperando"


@pytest.mark.ac("AC-45.7")
async def test_seis_por_buzon_entre_restaurantes_distintos(escena: Escena) -> None:
    duenos = [await escena.otro() for _ in range(POR_BUZON + 1)]
    for i, dueno in enumerate(duenos):
        await dueno.guardar(f"Victima+{i}@x.example")
    assert len(escena.resend.llegaron) == POR_BUZON
    ultimo = duenos[-1]
    assert (await ultimo.ver())["puede_desde"] is None  # no le cuenta lo de los demás
    ahora = await _hora(escena)
    desde = await _no_caben(await ultimo.pedir())
    assert timedelta(0) <= desde - (ahora + timedelta(hours=24)) < timedelta(seconds=10)


@pytest.mark.ac("AC-45.7")
async def test_quince_entre_todos(escena: Escena, caplog: pytest.LogCaptureFixture) -> None:
    duenos = [await escena.otro() for _ in range(ENTRE_TODOS + 1)]
    for i, dueno in enumerate(duenos):
        await dueno.guardar(f"r{i}@x.example")
    assert len(escena.resend.llegaron) == ENTRE_TODOS
    ahora = await _hora(escena)
    desde = await _no_caben(await duenos[-1].pedir())
    assert timedelta(0) <= desde - (ahora + timedelta(hours=24)) < timedelta(seconds=10)
    # Carta se entera, una vez; y no de quién era.
    lineas = [r for r in caplog.records if "ya salieron los 15" in r.getMessage()]
    assert [bool(r.exc_info) for r in lineas] == [True, False]
    assert not any(hasattr(r, "restaurante_id") or "@" in r.getMessage() for r in lineas)
    # Las alertas y el correo de su cuenta no gastan de ahí.
    await duenos[-1].guardar(duenos[-1].cuenta)
    assert await duenos[-1].recibe() == duenos[-1].cuenta


@pytest.mark.ac("AC-45.4")
@pytest.mark.ac("AC-45.7")
async def test_con_un_no_a_tres_cuentas_no_se_le_pregunta_mas(escena: Escena) -> None:
    duenos = [await escena.otro() for _ in range(4)]
    for dueno in duenos[:3]:
        await dueno.guardar("victima@x.example")
    pases = [r.pase for r in escena.resend.llegaron]
    for pase in pases[:2]:
        await escena.rechaza(pase)
        await escena.rechaza(pase)  # repetirlo no suma
    await escena.hace(timedelta(days=5))
    await duenos[3].guardar("victima+x@x.example")
    assert len(escena.resend.llegaron) == 4  # con dos todavía se pregunta
    await escena.rechaza(pases[2])
    await escena.hace(timedelta(days=5))
    # El que no fue rechazado por ella no se entera de que otros sí: la respuesta es la de los topes.
    ahora = await _hora(escena)
    desde = await _no_caben(await duenos[3].pedir())
    assert timedelta(0) <= desde - (ahora + timedelta(hours=24)) < timedelta(seconds=10)
    assert await duenos[3].estado() == "falta" and len(escena.resend.llegaron) == 4


@pytest.mark.ac("AC-45.4", "AC-45.7")
async def test_una_sola_cuenta_no_deja_a_otra_persona_sin_su_correo(escena: Escena) -> None:
    """Quien molesta pone el correo de Lupe en sus tres restaurantes; ella dice que no en los tres, y aun
    así comprueba el suyo en La Ceiba."""
    malo = await escena.otro()
    usuario = await escena.s.get(Usuario, malo.usuario_id)
    suyos = [malo, *[await escena.otro(usuario=usuario) for _ in range(2)]]
    for suyo in suyos:
        await suyo.guardar(OTRO)
    for recibido in list(escena.resend.llegaron):
        await escena.rechaza(recibido.pase)
    assert [await suyo.estado() for suyo in suyos] == ["rechazado"] * 3
    await escena.lupe.guardar(OTRO)
    assert await escena.lupe.estado() == "esperando"


@pytest.mark.ac("AC-45.4", "AC-45.7")
async def test_las_cuentas_que_ya_no_estan_cuentan_juntas_como_una(escena: Escena) -> None:
    buzon = huellas(OTRO)
    assert buzon is not None
    ahora = await _hora(escena)
    dijeron_que_no = {"rechazada_en": ahora, "pedida_en": ahora - timedelta(days=5)}
    una, otra = [(await escena.otro()).usuario_id for _ in range(2)]
    victima = await escena.otro()
    await escena.apunta(None, None, None, None, una, buzon=buzon.buzon, **dijeron_que_no)
    await victima.guardar(OTRO)
    assert await victima.estado() == "esperando"
    await escena.apunta(otra, buzon=buzon.buzon, **dijeron_que_no)
    await _no_caben(await escena.otra_vez(victima))


@pytest.mark.ac("AC-45.7")
@pytest.mark.parametrize("ajeno", ["buzon lleno", "rechazado", "todos"])
async def test_con_lo_suyo_gastado_la_hora_no_dice_nada_de_los_demas(
    escena: Escena, ajeno: str
) -> None:
    lupe = escena.lupe
    await lupe.guardar("uno@x.example")
    await escena.hace(timedelta(hours=5))
    for _ in range(POR_RESTAURANTE - 1):
        assert (await escena.otra_vez(lupe)).status_code == 200
    primero = await escena.s.scalar(select(func.min(ComprobacionCorreo.pedida_en)))
    assert primero is not None
    otros = [await escena.otro() for _ in range(POR_BUZON if ajeno == "buzon lleno" else 3)]
    if ajeno == "todos":
        await escena.apunta(*[None] * (ENTRE_TODOS - POR_RESTAURANTE), motivo="otro_telefono")
    else:
        for otro in otros:
            await otro.guardar(OTRO)
        if ajeno == "rechazado":
            for recibido in escena.resend.llegaron[-3:]:
                await escena.rechaza(recibido.pase)
    await lupe.guardar(OTRO)
    assert await _no_caben(await lupe.pedir()) == primero + timedelta(hours=24)


@pytest.mark.ac("AC-45.7")
async def test_los_correos_de_otro_telefono_no_gastan_del_buzon_ni_del_restaurante_y_si_de_todos(
    escena: Escena,
) -> None:
    lupe, buzon = escena.lupe, huellas(OTRO)
    assert buzon is not None
    de_otro_telefono = {"motivo": "otro_telefono", "buzon": buzon.buzon}
    await escena.apunta(*[None] * POR_BUZON, **de_otro_telefono)
    await lupe.guardar(OTRO)
    assert await lupe.estado() == "esperando" and len(escena.resend.llegaron) == 1
    await escena.apunta(*[None] * (ENTRE_TODOS - POR_BUZON - 1), **de_otro_telefono)
    ajeno = await escena.otro()
    await ajeno.guardar("nuevo@x.example")
    assert await ajeno.estado() == "falta" and len(escena.resend.llegaron) == 1


@pytest.mark.ac("AC-45.7")
async def test_el_otro_correo_gasta_de_la_cuenta_y_de_todos_y_no_de_los_demas(
    escena: Escena,
) -> None:
    """«Se conectó otro teléfono» (T-4.60) escribirá aquí con su motivo."""
    lupe = escena.lupe
    await escena.apunta(*[lupe.usuario_id] * 2, motivo="otro_telefono")
    await lupe.guardar(OTRO)  # el tercero de la cuenta
    assert await lupe.estado() == "esperando"
    await _no_caben(await escena.otra_vez(lupe))


# ---------------------------------------------------------------------------------------------
# Si Resend falla, tarda o no se sabe
# ---------------------------------------------------------------------------------------------


@pytest.mark.ac("AC-45.1")
@pytest.mark.parametrize("falla", [sin_conexion, contesta(401), contesta(429)])
async def test_si_no_salio_no_gasta_y_se_puede_repetir(escena: Escena, falla: Any) -> None:
    lupe = escena.lupe
    escena.resend.fallas = [falla, falla]
    assert (await lupe.guardar(OTRO)).status_code == 200  # lo escrito queda guardado
    visto = await lupe.ver()
    assert (visto["estado"], visto["correo"]) == ("falta", OTRO)
    r = await lupe.pedir()
    assert _codigo(r) == (503, "CORREO_NO_SALIO") and await escena.filas() == 0
    assert (await lupe.pedir()).json()["estado"] == "esperando"
    assert await escena.filas() == 1


@pytest.mark.ac("AC-45.5")
async def test_si_mandar_otra_vez_no_sale_el_enlace_de_antes_sigue_sirviendo(
    escena: Escena,
) -> None:
    await escena.lupe.guardar(OTRO)
    escena.resend.fallas = [sin_conexion]
    assert _codigo(await escena.otra_vez(escena.lupe)) == (503, "CORREO_NO_SALIO")
    assert await escena.lupe.estado() == "esperando"
    await escena.acepta(escena.resend.llegaron[0].pase)


@pytest.mark.ac("AC-45.1")
async def test_una_direccion_que_resend_no_acepta_se_dice_y_no_gasta(escena: Escena) -> None:
    escena.resend.fallas = [contesta(422, json={"message": "Invalid `to` field."})] * 2
    await escena.lupe.guardar(OTRO)
    r = await escena.lupe.pedir()
    assert _codigo(r) == (409, "CORREO_NO_ACEPTADO") and OTRO not in r.text
    assert await escena.filas() == 0


@pytest.mark.ac("AC-45.1")
@pytest.mark.parametrize("falla", [colgado, contesta(500), contesta(200, text="<html>")])
async def test_si_quiza_salio_gasta_uno_y_repetirlo_es_el_mismo_correo(
    escena: Escena, falla: Any
) -> None:
    lupe = escena.lupe
    escena.resend.fallas = [falla]
    await lupe.guardar(OTRO)
    assert await lupe.estado() == "sin_saber" and await escena.filas() == 1
    # Todavía puede estar saliendo: un segundo toque no manda nada.
    assert (await lupe.pedir()).json()["estado"] == "sin_saber"
    assert len(escena.resend.llegaron) == 1
    assert 0 < (await lupe.ver())["reintentar_en_s"] <= 20
    await escena.hace(correo_comprobado.EN_CURSO)
    assert (await lupe.ver())["reintentar_en_s"] == 0
    escena.resend.fallas = [falla, sin_conexion]
    assert (await lupe.pedir()).json()["estado"] == "sin_saber"
    assert _codigo(await lupe.pedir()) == (503, "CORREO_NO_SALIO")
    assert await lupe.estado() == "sin_saber"  # el primero quizá sí salió: su fila se queda
    assert (await lupe.pedir()).json()["estado"] == "esperando"
    assert await escena.filas() == 1  # gastó uno
    primero, *demas = escena.resend.llegaron
    assert len(demas) == 3
    assert all((r.clave, r.cuerpo) == (primero.clave, primero.cuerpo) for r in demas)
    await escena.acepta(primero.pase)


@pytest.mark.ac("AC-45.1", "AC-45.27")
async def test_un_fallo_que_nadie_previo_no_tumba_ajustes_ni_dice_la_direccion(
    escena: Escena, caplog: pytest.LogCaptureFixture
) -> None:
    class Roto:
        plazo = 1.0

        async def enviar(self, para: str, *_: Any, **__: Any) -> None:
            raise RuntimeError(f"no pude con {para}")

    app.dependency_overrides[obtener_mandador] = lambda: Mandador(Roto())
    with caplog.at_level(logging.DEBUG):
        assert (await escena.lupe.guardar(OTRO)).status_code == 200
    assert await escena.lupe.estado() == "sin_saber"  # no se sabe: gasta, y se puede repetir
    formato = logging.Formatter()
    propios = [r for r in caplog.records if r.name.startswith("carta.")]
    assert any("quizá salió" in r.getMessage() for r in propios)
    assert not any(OTRO in formato.format(r) for r in propios)


@pytest.mark.ac("AC-45.1")
async def test_uno_que_quiza_salio_y_si_llego_se_puede_aceptar(escena: Escena) -> None:
    escena.resend.fallas = [colgado]
    await escena.lupe.guardar(OTRO)
    await escena.acepta(escena.resend.llegaron[0].pase)
    assert await escena.lupe.recibe() == OTRO


@pytest.mark.ac("AC-45.1")
async def test_sin_llave_no_dice_que_mando_nada(escena: Escena) -> None:
    sin_llave()
    lupe = escena.lupe
    assert (await lupe.guardar(OTRO)).status_code == 200
    visto = await lupe.ver()
    assert (visto["estado"], visto["puede_mandar"]) == ("falta", False)
    assert _codigo(await lupe.pedir()) == (503, "SIN_CORREO") and await escena.filas() == 0
    await lupe.guardar(CUENTA)  # y con el de su cuenta no hace falta
    assert await lupe.recibe() == CUENTA


@pytest.mark.ac("AC-45.7")
async def test_repetir_uno_que_quiza_salio_tiene_tope_y_despues_ya_es_otro(escena: Escena) -> None:
    """Cambiar el nombre cambia el correo y su clave, así que Resend los manda todos: sin tope, con una fila
    saldrían los que quisiera."""
    lupe = escena.lupe
    escena.resend.fallas = [colgado] * 40
    await lupe.guardar(OTRO)
    gastadas = []
    for i in range(20):
        await escena.s.execute(update(Restaurante).values(nombre=f"La Ceiba {'x' * i}"))
        await escena.s.commit()
        await escena.otra_vez(lupe)
        gastadas.append(await escena.filas())
    assert gastadas[:REPETICIONES] == [1] * REPETICIONES and gastadas[REPETICIONES] == 2
    assert len(escena.resend.llegaron) == POR_RESTAURANTE * (1 + REPETICIONES)
    visto = await lupe.ver()
    assert visto["estado"] == "sin_saber" and visto["puede_desde"] is not None
    await _no_caben(await lupe.pedir())


@pytest.mark.ac("AC-45.7")
async def test_mientras_se_pueda_repetir_no_dice_que_ya_no_caben(escena: Escena) -> None:
    lupe = escena.lupe
    escena.resend.fallas = [contesta(200, json={"id": "1"})] * 2 + [colgado]
    await lupe.guardar(OTRO)
    for _ in range(2):
        assert (await escena.otra_vez(lupe)).status_code == 200
    visto = await lupe.ver()
    assert (visto["estado"], visto["puede_desde"]) == ("sin_saber", None)
    assert (await escena.otra_vez(lupe)).json()["estado"] == "esperando"
    assert (await lupe.ver())["puede_desde"] is not None


async def test_pedir_en_bucle_no_llena_resend(escena: Escena) -> None:
    """Lo que falla no gasta de los topes de la base: lo frena el proceso."""
    mandador = Mandador(escena.resend.enviador, reloj=lambda: 0.0)
    app.dependency_overrides[obtener_mandador] = lambda: mandador
    escena.resend.fallas = [contesta(429)] * 50
    await escena.lupe.guardar(OTRO)
    codigos = [_codigo(await escena.lupe.pedir()) for _ in range(10)]
    assert len(escena.resend.llegaron) == correo_comprobado.INTENTOS_POR_MINUTO
    assert (
        codigos == [(503, "CORREO_NO_SALIO")] * 10
    )  # y un fallo que no es de la dirección no cuenta


@pytest.mark.ac("AC-45.7")
async def test_una_cuenta_con_direcciones_malas_no_deja_a_otra_sin_comprobar(
    escena: Escena,
) -> None:
    """Los turnos por minuto son de todos. Quien pide en bucle a direcciones que Resend no acepta se queda
    sin pedir 24 h, en todos sus restaurantes, y no gasta los turnos de los demás."""
    reloj = {"t": 0.0}
    mandador = Mandador(escena.resend.enviador, reloj=lambda: reloj["t"])
    app.dependency_overrides[obtener_mandador] = lambda: mandador
    malo = await escena.otro()
    usuario = await escena.s.get(Usuario, malo.usuario_id)
    su_otro = await escena.otro(usuario=usuario)
    escena.resend.fallas = [contesta(422)] * RECHAZADAS_POR_CUENTA
    await malo.guardar("mala@x.example")
    for _ in range(RECHAZADAS_POR_CUENTA - 1):
        reloj["t"] += 1
        assert _codigo(await malo.pedir()) == (409, "CORREO_NO_ACEPTADO")
    reloj["t"] = 60.0
    cabe = await _hora(escena) + timedelta(hours=24, seconds=-60)
    for _ in range(30):
        desde = await _no_caben(await malo.pedir())
    assert timedelta(0) <= desde - cabe < timedelta(seconds=10)
    await su_otro.guardar("buena@x.example")
    assert await su_otro.estado() == "falta" and len(escena.resend.llegaron) == 3
    visto = datetime.fromisoformat((await su_otro.ver())["puede_desde"])
    assert timedelta(0) <= visto - cabe < timedelta(seconds=10)
    assert await escena.filas() == 0

    await escena.lupe.guardar(OTRO)  # en el mismo minuto, y con los turnos que quedan
    assert await escena.lupe.estado() == "esperando"
    reloj["t"] = 24 * 3600.0
    assert (await su_otro.ver())["puede_desde"] is None
    assert (await su_otro.pedir()).json()["estado"] == "esperando"


def test_con_la_llave_puesta_el_mandador_del_proceso_manda(monkeypatch: pytest.MonkeyPatch) -> None:
    """Las demás pruebas lo cambian por el suyo: con `Mandador(None)` aquí, en producción no saldría nada."""
    monkeypatch.setattr(correo_comprobado, "_mandador", None)
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr(LLAVE))
    monkeypatch.setattr(settings, "ALERTAS_CORREO_DE", REMITENTE)
    assert obtener_mandador().puede and obtener_mandador() is obtener_mandador()
    monkeypatch.setattr(correo_comprobado, "_mandador", None)
    monkeypatch.setattr(settings, "RESEND_API_KEY", None)
    assert not obtener_mandador().puede


@pytest.mark.parametrize("correo", [None, "", "  ", "esto no es un correo"])
async def test_sin_una_direccion_no_se_manda_nada(escena: Escena, correo: str | None) -> None:
    assert (await escena.lupe.guardar(correo)).status_code == 200
    esperado = "no_sirve" if (correo or "").strip() else "vacio"
    assert await escena.lupe.estado() == esperado
    assert (await escena.lupe.pedir()).json()["estado"] == esperado
    assert escena.resend.llegaron == []


# ---------------------------------------------------------------------------------------------
# Lo que no sale en ningún sitio
# ---------------------------------------------------------------------------------------------


@pytest.fixture
def sentry() -> Iterator[None]:
    observabilidad.iniciar(
        Settings(SENTRY_DSN="https://k@o1.ingest.sentry.io/2"), transporte=TransporteEnMemoria
    )
    try:
        yield
    finally:
        sentry_sdk.init()


@pytest.mark.ac("AC-45.27")
async def test_ni_la_direccion_ni_el_pase_salen_en_registros_sentry_metricas_ni_respuestas(
    escena: Escena,
    sentry: None,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "METRICAS_TOKEN", SecretStr("m" * 40))
    respuestas: list[str] = []
    with caplog.at_level(logging.DEBUG):
        escena.resend.fallas = [
            contesta(401),
            contesta(200, json={"id": "1"}),
            contesta(500),
            contesta(401),
        ]
        await escena.lupe.guardar(OTRO)  # el que falla al guardar
        await escena.lupe.pedir()
        await escena.otra_vez(escena.lupe)
        respuestas.append((await escena.otra_vez(escena.lupe)).text)
        pase = escena.resend.llegaron[1].pase
        for que in ("ver", "aceptar", "rechazar"):
            respuestas.append((await escena.enlace(que, pase)).text)
            respuestas.append(
                (await escena.cliente.post(f"{ENLACE}/{que}", json={"pase": [pase]})).text
            )
            r = await escena.cliente.post(f"{ENLACE}/{que}", json={"pase": pase, "correo": OTRO})
            assert r.status_code == 422
            respuestas.append(r.text)

        async def falla(*_: Any, **__: Any) -> None:
            raise RuntimeError(f"algo que nadie previó con {pase}")

        monkeypatch.setattr(correo_comprobado, "aceptar", falla)
        respuestas.append((await escena.enlace("aceptar", pase)).text)
        metricas = await escena.cliente.get(
            "/metrics", headers={"Authorization": f"Bearer {'m' * 40}"}
        )
        assert metricas.status_code == 200
    sentry_sdk.flush()
    eventos = list(sentry_sdk.get_client().transport.eventos)  # type: ignore[union-attr]
    [del_enlace] = [e for e in eventos if e["exception"]["values"][-1]["type"] == "RuntimeError"]
    assert del_enlace["tags"]["restaurante_id"] == str(escena.lupe.rid)
    # La traza de la excepción de mentira sí lleva el pase en el registro local: es lo que se inventó.
    registro = "\n".join(
        f"{r.getMessage()} {vars(r)}"
        for r in caplog.records
        if "nadie previó" not in str(r.exc_info)
    )
    assert "al guardar no salió el correo" in registro
    todo = "\n".join([registro, repr(eventos), metricas.text, *respuestas])
    for secreto in (OTRO, "laceiba", CUENTA, *pase.split(".")):
        assert secreto not in todo, secreto


async def test_lo_que_se_guarda_no_lleva_ninguna_direccion(escena: Escena) -> None:
    await escena.lupe.guardar(OTRO)
    fila = await escena.s.scalar(text("SELECT c::text FROM comprobacion_correo c"))
    assert "@" not in fila and "laceiba" not in fila
    await escena.lupe.guardar(CUENTA)
    huella_guardada = await escena.s.scalar(select(Restaurante.correo_comprobado_huella))
    suyas = huellas(CUENTA)
    assert suyas is not None and huella_guardada == suyas.exacta


# ---------------------------------------------------------------------------------------------
# La purga
# ---------------------------------------------------------------------------------------------


async def test_a_los_90_dias_se_purga_todo_menos_el_enlace_del_que_recibe_avisos(
    escena: Escena, fabrica_sesion: async_sessionmaker[AsyncSession]
) -> None:
    rechazo, usado, viejo = [await escena.otro() for _ in range(3)]
    for i, dueno in enumerate((rechazo, usado, viejo)):
        await dueno.guardar(f"r{i}@x.example")
    pases = [r.pase for r in escena.resend.llegaron]
    await escena.acepta(pases[1])
    await escena.hace(timedelta(days=89))
    await escena.rechaza(pases[0])
    await escena.hace(timedelta(days=1, minutes=1))
    trabajo = TrabajoPeriodico(fabrica_sesion)
    await trabajo.ciclo()
    quedan = set(await escena.s.scalars(select(ComprobacionCorreo.restaurante_id)))
    assert quedan == {rechazo.rid, usado.rid}
    assert _codigo(await escena.enlace("rechazar", pases[2])) == RECURSO
    await escena.rechaza(pases[1])  # al que le llegan avisos todavía puede decir que no
    assert await usado.recibe() is None
    await escena.hace(timedelta(days=91))
    await trabajo.ciclo()
    assert await escena.filas() == 0


async def test_comprobado_como_en_las_pruebas_de_los_demas(escena: Escena) -> None:
    """`tests/correo_pruebas.comprobado` deja lo mismo que el botón."""
    await escena.s.execute(update(Restaurante).values(**comprobado(OTRO)))
    await escena.s.commit()
    assert await escena.lupe.estado() == "comprobado" and await escena.lupe.recibe() == OTRO
