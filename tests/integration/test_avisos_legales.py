"""La franja del panel (T-4.117, Spec 011, ADR-027 §7): a quién le toca cada aviso, qué dice y hasta cuándo."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import paginas_legales, textos_legales
from app.core.config import settings
from app.core.markdown_legal import ErrorTexto, un_renglon
from app.db.models import OperadorRestaurante, Restaurante, RolOperador, Usuario
from app.services import aceptaciones, avisos_legales
from tests import fabricas
from tests.aceptaciones_pruebas import PRIMER_DIA, TextosDePrueba, acepta, textos_de_prueba
from tests.auth_pruebas import cabecera_de
from tests.textos_pruebas import DATOS

RESTAURANTES = "/api/v1/admin/restaurantes"
SEGUNDA = date(2027, 3, 22)
TERCERA = date(2027, 6, 1)
CUARTA = date(2027, 9, 1)
UN_DIA = timedelta(days=1)
PRIVACIDAD, PERSONAL, DUENO = "aviso-de-privacidad", "aviso-del-personal", "aviso-del-dueno"


@pytest.fixture
def textos(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TextosDePrueba]:
    with textos_de_prueba(monkeypatch, tmp_path) as t:
        yield t


def leido(aviso: dict[str, Any]) -> str:
    """El aviso como se lee: sin formato, con sus párrafos en un renglón."""
    assert all(b["tipo"] == "parrafo" for b in aviso["bloques"])
    return " ".join("".join(t["texto"] for t in b["trozos"]) for b in aviso["bloques"])


def enlaces(aviso: dict[str, Any]) -> list[str]:
    return [t["enlace"] for b in aviso["bloques"] for t in b["trozos"] if t["enlace"]]


@dataclass
class Escena:
    """La Ceiba, de antes de los textos, con dos dueños y un gerente."""

    cliente: AsyncClient
    s: AsyncSession
    rid: UUID
    lupe: Usuario
    beto: Usuario
    gerente: Usuario

    async def pedir(self, quien: Usuario, rid: UUID | None = None) -> Response:
        return await self.cliente.get(
            f"{RESTAURANTES}/{rid or self.rid}/avisos-legales",
            headers=cabecera_de(quien.firebase_uid),
        )

    async def avisos(self, quien: Usuario) -> list[dict[str, Any]]:
        respuesta = await self.pedir(quien)
        assert respuesta.status_code == 200, respuesta.text
        cuerpo = respuesta.json()
        assert set(cuerpo) == {"en_revision", "avisos"}
        avisos: list[dict[str, Any]] = cuerpo["avisos"]
        return avisos

    async def tipos(self, quien: Usuario) -> list[str]:
        return [a["tipo"] for a in await self.avisos(quien)]

    async def aceptar(self, quien: Usuario, version: int = 1) -> None:
        respuesta = await self.cliente.post(
            f"{RESTAURANTES}/{self.rid}/aceptacion",
            headers={**cabecera_de(quien.firebase_uid), **acepta(version)},
        )
        assert respuesta.status_code == 200, respuesta.text


@pytest.fixture
async def escena(cliente: AsyncClient, sesion: AsyncSession, textos: TextosDePrueba) -> Escena:
    r = await fabricas.crear_restaurante(sesion, nombre="La Ceiba")
    lupe, beto, gerente = [
        await fabricas.crear_usuario(sesion, nombre_display=nombre)
        for nombre in ("Doña Lupe", "Beto", "Gerente")
    ]
    await fabricas.crear_operador(sesion, r, lupe)
    await fabricas.crear_operador(sesion, r, beto)
    await fabricas.crear_operador(sesion, r, gerente, RolOperador.gerente)
    return Escena(cliente, sesion, r.id, lupe, beto, gerente)


# ---------------------------------------------------------------------------
# Quién puede leerla
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.5")
async def test_sin_publicar_no_hay_nada_que_decir_y_no_se_mira_la_base(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def no(*_: object) -> None:
        raise AssertionError("se consultó quién aceptó con los textos apagados")

    monkeypatch.setattr(aceptaciones, "de_sus_restaurantes", no)
    for quien in (escena.lupe, escena.gerente):
        respuesta = await escena.pedir(quien)
        assert (respuesta.status_code, respuesta.json()) == (
            200,
            {"en_revision": False, "avisos": []},
        )


@pytest.mark.ac("AC-49.19")
async def test_el_de_otro_y_el_que_no_existe_dan_el_mismo_404(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    ajeno = await fabricas.crear_restaurante(escena.s, nombre="El Fogón")
    await fabricas.crear_operador(
        escena.s, ajeno, await fabricas.crear_usuario(escena.s, nombre_display="Otra")
    )
    respuestas = [await escena.pedir(escena.lupe, rid) for rid in (ajeno.id, uuid4())]
    for respuesta in respuestas:
        error = respuesta.json()["error"]
        assert (respuesta.status_code, error["codigo"]) == (404, "RECURSO_NO_ENCONTRADO")
        assert "Fogón" not in respuesta.text
    assert (
        await escena.cliente.get(f"{RESTAURANTES}/{escena.rid}/avisos-legales")
    ).status_code == 401


@pytest.mark.ac("AC-49.19")
async def test_dado_de_baja_no_dice_nada(escena: Escena, textos: TextosDePrueba) -> None:
    textos.publicar()
    await escena.s.execute(
        update(Restaurante).where(Restaurante.id == escena.rid).values(activo=False)
    )
    await escena.s.commit()
    assert (await escena.pedir(escena.lupe)).status_code == 404


# ---------------------------------------------------------------------------
# Falta aceptar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.19")
async def test_la_leen_los_dos_duenos_y_no_el_gerente_hasta_que_acepta_uno(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    [de_lupe] = await escena.avisos(escena.lupe)
    assert (de_lupe["tipo"], de_lupe["acepta"]) == ("falta_aceptar", 1)
    assert leido(de_lupe).startswith("Falta que aceptes los términos del servicio para La Ceiba.")
    assert enlaces(de_lupe) == ["/terminos#restaurantes", "/privacidad"]
    assert (de_lupe["pagina"], de_lupe["pagina_aceptada"]) == (None, None)
    assert await escena.avisos(escena.beto) == [de_lupe]
    assert await escena.avisos(escena.gerente) == []

    await escena.aceptar(escena.beto)
    for quien in (escena.lupe, escena.beto, escena.gerente):
        assert await escena.avisos(quien) == []


@pytest.mark.ac("AC-49.19")
async def test_quien_dejo_de_ser_dueno_deja_de_leerla(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.s.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.usuario_id == escena.beto.id)
        .values(rol=RolOperador.gerente)
    )
    await escena.s.commit()
    assert await escena.avisos(escena.beto) == []
    assert await escena.tipos(escena.lupe) == ["falta_aceptar"]


@pytest.mark.ac("AC-49.19")
async def test_el_nombre_del_restaurante_sale_como_texto_y_en_un_renglon(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    raro = "[Clic](https://malo.example) **La** {qué cambia} <b>Ceiba</b>"
    guardado = raro.replace("**La**", "**La**\u202e\n\n")  # como quizá lo dejó una versión anterior
    await escena.s.execute(
        update(Restaurante).where(Restaurante.id == escena.rid).values(nombre=guardado)
    )
    await escena.s.commit()
    [aviso] = await escena.avisos(escena.lupe)
    en_un_renglon = un_renglon(guardado)
    assert "\n" not in en_un_renglon and "\u202e" not in en_un_renglon
    assert f"para {en_un_renglon}." in leido(aviso)
    assert enlaces(aviso) == ["/terminos#restaurantes", "/privacidad"]


async def test_en_revision_lo_dice(escena: Escena, textos: TextosDePrueba) -> None:
    textos.encender()  # sin ninguna versión congelada: la copia de trabajo
    cuerpo = (await escena.pedir(escena.lupe)).json()
    assert cuerpo["en_revision"] is True
    assert [(a["tipo"], a["acepta"]) for a in cuerpo["avisos"]] == [("falta_aceptar", 1)]


async def test_fuera_de_produccion_la_primera_que_va_a_empezar_no_es_un_cambio(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """Con todo congelado para más adelante, staging ya enseña ésas (T-4.113): se aceptan y nada «va a cambiar»."""
    textos.publicar()
    textos.hoy = PRIMER_DIA - 40 * UN_DIA
    falta = [(a["tipo"], a["acepta"]) for a in await escena.avisos(escena.lupe)]
    assert falta == [("falta_aceptar", 1)]

    # Corregidas para el mismo día, con cualquier motivo: siguen siendo las primeras.
    textos.cambia("terminos", desde=PRIMER_DIA)
    textos.cambia(PERSONAL, desde=PRIMER_DIA, motivo="proveedor", urgente="No esperaba")
    textos.cambia(PRIVACIDAD, desde=PRIMER_DIA, motivo="proveedor")
    textos.cambia(DUENO, desde=PRIMER_DIA, motivo="uso_nuevo")
    falta = [(a["tipo"], a["acepta"]) for a in await escena.avisos(escena.lupe)]
    assert falta == [("falta_aceptar", 2)]
    await escena.aceptar(escena.lupe, 2)
    assert await escena.avisos(escena.lupe) == []

    # La que viene después de ésas sí es un cambio.
    textos.cambia("terminos", desde=SEGUNDA, que_cambia="Aclaramos la sección 9.")
    assert await escena.tipos(escena.lupe) == ["antes_de_que_cambien"]


@pytest.mark.ac("AC-49.24")
@pytest.mark.ac("AC-49.26")
@pytest.mark.ac("AC-49.27")
async def test_todo_lo_que_enlaza_la_franja_abre_una_pagina(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    textos.version(2, desde=SEGUNDA, pide_aceptar=True)
    textos.cambia("terminos", desde=TERCERA)
    textos.cambia(PERSONAL, desde=TERCERA, motivo="proveedor", que_cambia="Uno.")
    textos.cambia(PRIVACIDAD, desde=TERCERA, motivo="proveedor", que_cambia="Otro.")
    textos.cambia(DUENO, desde=TERCERA, motivo="uso_nuevo")
    textos.hoy = SEGUNDA
    avisos = await escena.avisos(escena.lupe)
    assert {a["tipo"] for a in avisos} == {
        "nuevos_piden_aceptarse",
        "antes_de_que_cambien",
        "cambia_un_proveedor",
        "uso_nuevo",
    }
    rutas = {r for a in avisos for r in (a["pagina"], a["pagina_aceptada"], *enlaces(a)) if r}
    assert rutas >= {
        "/terminos/restaurantes/1",
        "/terminos/restaurantes/2",
        "/terminos/restaurantes/3",
        "/privacidad/personal/2",
        "/privacidad/2",
    }
    for ruta in rutas:
        sola, _, parte = ruta.partition("#")
        hoja = paginas_legales.pagina(sola, settings)
        assert hoja is not None, ruta
        assert not parte or f'id="{parte}"' in hoja.cuerpo.decode(), ruta


# ---------------------------------------------------------------------------
# Los términos cambian
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.24")
async def test_antes_de_que_cambien_lo_dice_aunque_falte_aceptar_los_de_ahora(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """La franja dice las dos cosas: la de aceptar no tapa la del cambio."""
    textos.publicar()
    textos.cambia("terminos", desde=SEGUNDA, que_cambia="Aclaramos la sección 9.")
    textos.hoy = date(2027, 2, 20)
    falta, cambia = await escena.avisos(escena.lupe)
    assert (falta["tipo"], falta["acepta"]) == ("falta_aceptar", 1)
    assert (cambia["tipo"], cambia["acepta"]) == ("antes_de_que_cambien", None)
    assert leido(cambia).startswith(
        "Los términos cambian el 22 de marzo de 2027. Aclaramos la sección 9. Si no estás de acuerdo"
    )
    assert cambia["pagina"] == "/terminos/restaurantes/2"
    assert await escena.avisos(escena.gerente) == []

    await escena.aceptar(escena.beto)
    assert await escena.avisos(escena.lupe) == [cambia]  # sigue, y con la misma clave

    textos.hoy = SEGUNDA  # entra en su fecha sin pedir nada
    assert await escena.avisos(escena.lupe) == []


@pytest.mark.ac("AC-49.24")
async def test_una_que_se_corrigio_antes_de_su_dia_no_se_anuncia(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    textos.cambia("terminos", desde=SEGUNDA, que_cambia="Con un error.")
    textos.cambia("terminos", desde=SEGUNDA, que_cambia="Bien escrito.")
    textos.cambia("terminos", desde=TERCERA, que_cambia="Otra cosa.")
    avisos = await escena.avisos(escena.lupe)
    assert [a["pagina"] for a in avisos] == ["/terminos/restaurantes/3", "/terminos/restaurantes/4"]
    assert not any("Con un error." in leido(a) for a in avisos)
    assert len({a["clave"] for a in avisos}) == 2


@pytest.mark.ac("AC-49.25")
async def test_una_que_pide_aceptarse_dice_que_cambio_y_cual_le_sigue_valiendo(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    textos.cambia("terminos", desde=SEGUNDA, que_cambia="Aclaramos la sección 9.")
    textos.cambia("terminos", desde=TERCERA, que_cambia="Carta tiene un precio.", pide_aceptar=True)
    textos.hoy = TERCERA - UN_DIA
    assert await escena.tipos(escena.beto) == ["antes_de_que_cambien"]

    textos.hoy = TERCERA
    [aviso] = await escena.avisos(escena.beto)
    assert (aviso["tipo"], aviso["acepta"]) == ("nuevos_piden_aceptarse", 3)
    # Se acepta el texto entero de hoy: también lo que cambió sin pedirlo.
    assert (
        "cambiaron el 1 de junio de 2027 y este cambio necesita que lo aceptes para La Ceiba. "
        "Aclaramos la sección 9. Carta tiene un precio. Al tocar" in leido(aviso)
    )
    assert leido(aviso).endswith("Mientras tanto te siguen valiendo los que ya aceptaste.")
    assert aviso["pagina"] == "/terminos/restaurantes/3"
    assert aviso["pagina_aceptada"] == "/terminos/restaurantes/1"
    assert await escena.avisos(escena.gerente) == []

    await escena.aceptar(escena.lupe, 3)
    assert await escena.avisos(escena.beto) == []


@pytest.mark.ac("AC-49.25")
async def test_se_acepta_la_de_hoy_aunque_la_que_lo_pide_sea_una_anterior(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    textos.cambia("terminos", desde=SEGUNDA, que_cambia="Carta tiene un precio.", pide_aceptar=True)
    textos.cambia("terminos", desde=TERCERA, que_cambia="Aclaramos la sección 9.")
    textos.cambia("terminos", desde=CUARTA, que_cambia="Carta cambia de nombre.")
    textos.hoy = TERCERA
    aviso, viene = await escena.avisos(escena.lupe)
    assert (aviso["acepta"], aviso["pagina"]) == (3, "/terminos/restaurantes/3")
    # El día es el de la que lo pide, y lo que cambia más adelante no es parte de lo que se acepta.
    assert "cambiaron el 22 de marzo de 2027 y este cambio necesita que lo aceptes" in leido(aviso)
    assert "Carta tiene un precio. Aclaramos la sección 9. Al tocar" in leido(aviso)
    assert (viene["tipo"], viene["acepta"]) == ("antes_de_que_cambien", None)
    assert "Carta cambia de nombre." in leido(viene)
    await escena.aceptar(escena.lupe, aviso["acepta"])  # la que el servidor admite
    assert await escena.tipos(escena.lupe) == ["antes_de_que_cambien"]


@pytest.mark.ac("AC-49.25")
async def test_a_quien_no_acepto_ninguna_no_se_le_dice_que_le_sigue_valiendo_otra(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    textos.version(2, desde=SEGUNDA, pide_aceptar=True)
    textos.hoy = SEGUNDA
    [aviso] = await escena.avisos(escena.lupe)
    assert (aviso["tipo"], aviso["acepta"]) == ("falta_aceptar", 2)
    assert "siguen valiendo" not in leido(aviso) and aviso["pagina_aceptada"] is None


# ---------------------------------------------------------------------------
# Cambia un proveedor
# ---------------------------------------------------------------------------


async def _aceptado(escena: Escena, textos: TextosDePrueba) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)


@pytest.mark.ac("AC-49.27")
async def test_un_proveedor_que_cambia_se_dice_30_dias_antes_y_solo_a_los_duenos(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    # El mismo cambio en los dos textos que lo nombran: se dice una vez.
    for texto in (PERSONAL, PRIVACIDAD):
        textos.cambia(texto, desde=SEGUNDA, motivo="proveedor", que_cambia="Pasamos de A a B.")
    textos.hoy = SEGUNDA - timedelta(days=30)
    [aviso] = await escena.avisos(escena.lupe)
    assert (aviso["tipo"], aviso["acepta"]) == ("cambia_un_proveedor", None)
    assert "El 22 de marzo de 2027 cambia uno de los servicios" in leido(aviso)
    assert "Pasamos de A a B." in leido(aviso)
    assert aviso["pagina"] == "/privacidad/2"
    assert [a["tipo"] for a in await escena.avisos(escena.beto)] == ["cambia_un_proveedor"]
    assert await escena.avisos(escena.gerente) == []
    textos.hoy = SEGUNDA
    assert await escena.avisos(escena.lupe) == []


@pytest.mark.ac("AC-49.27")
async def test_corregir_el_aviso_de_un_proveedor_no_lo_calla(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """Con las dos salidas que da `congelar_texto.py`: el mismo motivo, o al día siguiente."""
    await _aceptado(escena, textos)
    textos.cambia(PERSONAL, desde=SEGUNDA, motivo="proveedor", que_cambia="Otro servidor.")
    textos.cambia(PERSONAL, desde=SEGUNDA + UN_DIA, que_cambia="Una coma.")
    textos.cambia(PRIVACIDAD, desde=TERCERA, motivo="proveedor", que_cambia="Otro correo.")
    textos.cambia(PRIVACIDAD, desde=TERCERA, motivo="proveedor", que_cambia="Otro correo, mejor.")
    avisos = await escena.avisos(escena.lupe)
    assert [(a["tipo"], a["pagina"]) for a in avisos] == [
        ("cambia_un_proveedor", "/privacidad/3"),
        ("cambia_un_proveedor", "/privacidad/personal/2"),
    ]
    assert "Otro correo, mejor." in leido(avisos[0])
    assert "Otro servidor." in leido(avisos[1])


@pytest.mark.ac("AC-49.27")
async def test_uno_urgente_se_dice_el_mismo_dia_y_se_queda(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    textos.cambia(
        PERSONAL,
        desde=SEGUNDA,
        motivo="proveedor",
        que_cambia="Nos mudamos porque el de antes falló.",
        urgente="El de antes falló.",
    )
    textos.hoy = SEGUNDA
    [aviso] = await escena.avisos(escena.lupe)
    assert (aviso["tipo"], aviso["pagina"]) == ("cambio_un_proveedor", "/privacidad/personal/2")
    assert "El 22 de marzo de 2027 cambiamos uno de los servicios" in leido(aviso)
    assert "Nos mudamos porque el de antes falló. No pudimos avisarte antes" in leido(aviso)
    assert await escena.avisos(escena.gerente) == []
    textos.hoy = SEGUNDA + timedelta(days=90)
    assert await escena.avisos(escena.lupe) == [aviso]  # hasta que lo dé por leído


@pytest.mark.ac("AC-49.27")
async def test_a_un_restaurante_que_nacio_despues_no_se_le_dice(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    textos.cambia(PRIVACIDAD, desde=SEGUNDA, motivo="proveedor", urgente="Falló.")
    textos.hoy = TERCERA
    for creado, se_dice in (
        (datetime(2027, 3, 22, 5, 59, tzinfo=UTC), True),  # las 23:59 del día 21 en México
        (datetime(2027, 3, 22, 6, 1, tzinfo=UTC), False),
    ):
        await escena.s.execute(
            update(Restaurante).where(Restaurante.id == escena.rid).values(creado_en=creado)
        )
        await escena.s.commit()
        assert (await escena.tipos(escena.lupe) == ["cambio_un_proveedor"]) is se_dice


@pytest.mark.ac("AC-49.24")
async def test_un_cambio_de_los_terminos_por_un_proveedor_se_dice_una_vez_y_como_de_los_terminos(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    textos.cambia("terminos", desde=SEGUNDA, motivo="proveedor", que_cambia="Pasamos de A a B.")
    assert await escena.tipos(escena.lupe) == ["antes_de_que_cambien"]


async def test_un_cambio_que_no_es_de_un_proveedor_no_sale_en_la_franja(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    for texto in (PRIVACIDAD, DUENO, "acerca", "condiciones-del-comensal"):
        textos.cambia(texto, desde=SEGUNDA)
    for textos.hoy in (PRIMER_DIA, SEGUNDA):
        assert await escena.avisos(escena.lupe) == []


# ---------------------------------------------------------------------------
# Un uso nuevo
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.26")
async def test_un_uso_nuevo_tambien_se_le_dice_al_gerente_y_antes_de_empezar(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    textos.cambia(PRIVACIDAD, desde=SEGUNDA, motivo="uso_nuevo")
    textos.cambia(DUENO, desde=SEGUNDA, motivo="uso_nuevo", que_cambia="Guardamos tu cumpleaños.")
    textos.hoy = SEGUNDA - UN_DIA
    [del_gerente] = await escena.avisos(escena.gerente)
    [de_lupe] = await escena.avisos(escena.lupe)
    for aviso in (del_gerente, de_lupe):
        assert (aviso["tipo"], aviso["acepta"]) == ("uso_nuevo", None)
        assert "Desde el 22 de marzo de 2027 vamos a usar tus datos también" in leido(aviso)
        assert "Guardamos tu cumpleaños." in leido(aviso)
        assert aviso["pagina"] == "/privacidad/2"  # el que ya lo dice todavía no es el vigente
    # Cada quien recuerda lo suyo, y la clave no dice de quién es.
    assert del_gerente["clave"] != de_lupe["clave"]
    assert str(escena.lupe.id) not in de_lupe["clave"] and "aviso" not in de_lupe["clave"]

    textos.hoy = SEGUNDA
    [despues] = await escena.avisos(escena.gerente)
    assert (despues["clave"], despues["pagina"]) == (del_gerente["clave"], None)
    assert enlaces(despues) == ["/privacidad"]


@pytest.mark.ac("AC-49.26")
async def test_a_quien_entro_despues_no_se_le_dice_y_el_de_los_comensales_tampoco(
    escena: Escena, textos: TextosDePrueba
) -> None:
    await _aceptado(escena, textos)
    textos.cambia("aviso-corto-comensal", desde=SEGUNDA, motivo="uso_nuevo")
    textos.hoy = SEGUNDA
    assert await escena.avisos(escena.gerente) == []
    textos.cambia(DUENO, desde=TERCERA, motivo="uso_nuevo")
    textos.hoy = TERCERA + UN_DIA
    await escena.s.execute(
        update(Usuario)
        .where(Usuario.id == escena.gerente.id)
        .values(creado_en=datetime(2027, 6, 1, 18, tzinfo=UTC))
    )
    await escena.s.commit()
    assert await escena.avisos(escena.gerente) == []
    assert await escena.tipos(escena.lupe) == ["uso_nuevo"]


# ---------------------------------------------------------------------------
# Que nada de esto tumbe el panel
# ---------------------------------------------------------------------------


async def test_una_frase_que_no_se_arma_no_se_lleva_a_las_demas(
    escena: Escena,
    textos: TextosDePrueba,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    textos.publicar()
    textos.cambia("terminos", desde=SEGUNDA)
    de_verdad = textos_legales.armar_frase

    def falla(frases: Any, clave: str, *a: Any) -> Any:
        if clave == "falta_aceptar":
            raise ErrorTexto("frases-de-las-pantallas: falta el título")
        return de_verdad(frases, clave, *a)

    assert await escena.tipos(escena.lupe) == ["falta_aceptar", "antes_de_que_cambien"]
    monkeypatch.setattr(textos_legales, "armar_frase", falla)
    assert await escena.tipos(escena.lupe) == ["antes_de_que_cambien"]
    assert "no se pudo armar «falta_aceptar»" in caplog.text


@pytest.mark.ac("AC-49.6")
async def test_ningun_dato_de_quien_opera_carta_sale_en_la_franja(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    textos.cambia("terminos", desde=SEGUNDA)
    respuesta = await escena.pedir(escena.lupe)
    assert not any(valor in respuesta.text for valor in DATOS.values())


def test_toda_frase_de_la_franja_esta_en_el_archivo_de_frases() -> None:
    tipos = avisos_legales.Tipo.__args__  # type: ignore[attr-defined]
    assert set(tipos) <= set(textos_legales.FRASES) and len(tipos) == 6
