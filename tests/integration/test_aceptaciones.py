"""Quién aceptó los términos (T-4.116, Spec 011, ADR-027 §6): al crear el restaurante, después, quién lo ve y
qué queda. Los cruces entre dos conexiones, en `test_aceptaciones_carreras.py`."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import sqlstate_de
from app.db.models import (
    AceptacionTerminos,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.main import app
from app.services import aceptaciones, operadores
from tests import fabricas
from tests.aceptaciones_pruebas import PRIMER_DIA, TextosDePrueba, acepta, textos_de_prueba
from tests.auth_pruebas import cabecera_de
from tests.borrado_pruebas import borrado_fisico
from tests.textos_pruebas import DATOS

ADMIN = "/api/v1/admin"
RESTAURANTES = f"{ADMIN}/restaurantes"
SEGUNDA = date(2027, 3, 22)
TERCERA = date(2027, 6, 1)


@pytest.fixture
def textos(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TextosDePrueba]:
    with textos_de_prueba(monkeypatch, tmp_path) as t:
        yield t


@dataclass
class Escena:
    """La Ceiba, que existe desde antes de los textos, con dos dueños y un gerente."""

    cliente: AsyncClient
    s: AsyncSession
    rid: UUID
    lupe: Usuario
    beto: Usuario
    gerente: Usuario

    async def ver(self, quien: Usuario) -> dict[str, Any]:
        respuesta = await self.cliente.get(
            f"{RESTAURANTES}/{self.rid}", headers=cabecera_de(quien.firebase_uid)
        )
        assert respuesta.status_code == 200, respuesta.text
        cuerpo: dict[str, Any] = respuesta.json()
        return cuerpo

    async def aceptar(self, quien: Usuario, version: int | str | None = 1) -> Response:
        return await self.cliente.post(
            f"{RESTAURANTES}/{self.rid}/aceptacion",
            headers={
                **cabecera_de(quien.firebase_uid),
                **({} if version is None else acepta(version)),
            },
        )

    async def crear(self, version: int | str | None = 1, **datos: Any) -> Response:
        return await self.cliente.post(
            RESTAURANTES,
            json={"nombre": "El Fogón", **datos},
            headers={
                **cabecera_de(self.lupe.firebase_uid),
                **({} if version is None else acepta(version)),
            },
        )

    async def filas(self) -> list[tuple[Any, ...]]:
        a = AceptacionTerminos
        orden = (a.aceptada_en, a.usuario_id)
        filas = await self.s.execute(
            select(a.restaurante_id, a.usuario_id, a.version, a.huella, a.aceptada_en).order_by(
                *orden
            )
        )
        return [tuple(f) for f in filas]

    async def cuantos(self) -> int:
        return int(await self.s.scalar(select(func.count()).select_from(Restaurante)) or 0)

    async def baja(self) -> str:
        respuesta = await self.cliente.post(
            f"{RESTAURANTES}/{self.rid}/baja",
            json={"nombre": "La Ceiba"},
            headers=cabecera_de(self.lupe.firebase_uid),
        )
        assert respuesta.status_code == 200, respuesta.text
        return str(respuesta.json()["id"])


@pytest.fixture
async def escena(cliente: AsyncClient, sesion: AsyncSession, textos: TextosDePrueba) -> Escena:
    r = await fabricas.crear_restaurante(sesion, nombre="La Ceiba")
    gente = [
        await fabricas.crear_usuario(sesion, nombre_display=nombre)
        for nombre in ("Doña Lupe", "Beto", "Gerente")
    ]
    lupe, beto, gerente = gente
    await fabricas.crear_operador(sesion, r, lupe)
    await fabricas.crear_operador(sesion, r, beto)
    await fabricas.crear_operador(sesion, r, gerente, RolOperador.gerente)
    return Escena(cliente, sesion, r.id, lupe, beto, gerente)


def _codigo(respuesta: Response) -> tuple[int, str]:
    return respuesta.status_code, respuesta.json()["error"]["codigo"]


# ---------------------------------------------------------------------------
# Con los textos sin publicar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("cabecera", [None, 1, "x" * 4000])
async def test_apagados_crear_es_como_antes_y_la_cabecera_se_ignora(
    escena: Escena, cabecera: int | str | None
) -> None:
    respuesta = await escena.crear(cabecera)
    assert respuesta.status_code == 201, respuesta.text
    assert "terminos" not in respuesta.json()  # ni como `null`: es la respuesta de siempre
    assert "terminos" not in await escena.ver(escena.lupe)
    lista = await escena.cliente.get(RESTAURANTES, headers=cabecera_de(escena.lupe.firebase_uid))
    assert len(lista.json()) == 2 and all("terminos" not in r for r in lista.json())
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.5")
async def test_apagados_aceptar_contesta_lo_de_una_ruta_que_no_existe(escena: Escena) -> None:
    inventada = await escena.cliente.post(
        f"{RESTAURANTES}/{escena.rid}/aceptacion-inventada",
        headers=cabecera_de(escena.lupe.firebase_uid),
    )
    for version in (1, None):
        respuesta = await escena.aceptar(escena.lupe, version)
        assert _codigo(respuesta) == _codigo(inventada) == (404, "RECURSO_NO_ENCONTRADO")
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.6")
async def test_encendidos_con_un_dato_vacio_es_como_apagados(
    escena: Escena, textos: TextosDePrueba, monkeypatch: pytest.MonkeyPatch
) -> None:
    textos.publicar()
    monkeypatch.setattr(aceptaciones.settings, "LEGAL_DOMICILIO", None)
    assert "terminos" not in await escena.ver(escena.lupe)
    assert (await escena.crear()).status_code == 201
    assert (await escena.aceptar(escena.lupe)).status_code == 404
    assert await escena.filas() == []


# ---------------------------------------------------------------------------
# Al crear
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.17")
async def test_al_crear_quedan_el_restaurante_y_su_aceptacion(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    antes = await escena.s.scalar(select(func.clock_timestamp()))
    respuesta = await escena.crear()
    despues = await escena.s.scalar(select(func.clock_timestamp()))
    assert respuesta.status_code == 201, respuesta.text
    [(rid, quien, version, huella, cuando)] = await escena.filas()
    assert (str(rid), quien, version) == (respuesta.json()["id"], escena.lupe.id, 1)
    assert huella == textos.huella(1)
    assert antes is not None and despues is not None and antes < cuando < despues
    terminos = respuesta.json()["terminos"]
    assert (terminos["falta"], terminos["version"]) == (False, 1)
    assert terminos["aceptada"]["version"] == 1
    assert datetime.fromisoformat(terminos["aceptada"]["aceptada_en"]) == cuando


@pytest.mark.ac("AC-49.17")
async def test_si_la_base_falla_a_la_mitad_no_queda_ninguno_y_otra_vez_quedan_los_dos(
    escena: Escena, textos: TextosDePrueba, cliente: AsyncClient
) -> None:
    """La base rechaza la aceptación con el restaurante ya escrito. Un disparador de esta prueba, que se
    va con su transacción, hace el papel de la base que falla."""
    textos.publicar()
    await escena.s.execute(
        text(
            "CREATE FUNCTION pg_temp.falla() RETURNS trigger LANGUAGE plpgsql AS "
            "$$ BEGIN RAISE EXCEPTION 'falla' USING ERRCODE = 'disk_full'; END $$"
        )
    )
    await escena.s.execute(
        text(
            "CREATE TRIGGER tr_falla BEFORE INSERT ON aceptacion_terminos "
            "FOR EACH ROW EXECUTE FUNCTION pg_temp.falla()"
        )
    )
    await escena.s.commit()
    antes = await escena.cuantos()
    cliente._transport.raise_app_exceptions = False  # type: ignore[attr-defined]
    respuesta = await escena.crear()
    assert respuesta.status_code == 500, respuesta.text
    assert (await escena.cuantos(), await escena.filas()) == (antes, [])
    operadas = select(func.count()).select_from(OperadorRestaurante)
    assert await escena.s.scalar(operadas) == 3  # tampoco quedó dueña de nada

    await escena.s.execute(text("DROP TRIGGER tr_falla ON aceptacion_terminos"))
    await escena.s.commit()
    assert (await escena.crear()).status_code == 201
    [(_, quien, version, _, _)] = await escena.filas()
    assert (await escena.cuantos(), quien, version) == (antes + 1, escena.lupe.id, 1)


@pytest.mark.ac("AC-49.17")
async def test_sin_poder_crear_el_restaurante_no_queda_aceptacion(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    ocupada = await escena.s.scalar(select(Restaurante.slug).where(Restaurante.id == escena.rid))
    respuesta = await escena.crear(slug=ocupada)
    assert _codigo(respuesta) == (409, "CONFLICTO")
    assert (await escena.cuantos(), await escena.filas()) == (1, [])


@pytest.mark.ac("AC-49.17")
async def test_si_la_respuesta_no_llego_y_lo_repite_cada_restaurante_lleva_la_suya(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """Repetir el alta crea otro restaurante, como antes de esta tarea: el alta no lleva clave de intento.
    Lo que no puede pasar es que uno de los dos quede sin su aceptación o con la del otro."""
    textos.publicar()
    creados = [(await escena.crear()).json() for _ in range(2)]
    assert [r["slug"] for r in creados] == ["el-fogon", "el-fogon-2"]
    assert sorted(str(f[0]) for f in await escena.filas()) == sorted(r["id"] for r in creados)


@pytest.mark.ac("AC-49.18", "AC-49.19")
async def test_sin_la_cabecera_se_crea_igual_y_le_falta(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    respuesta = await escena.crear(None)
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.json()["terminos"] == {"falta": True, "version": 1, "aceptada": None}
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.20")
@pytest.mark.parametrize("trae", [1, 3, 0, "", "2 ", "02", "+2", "dos", "2/2"])
async def test_con_una_version_que_no_es_la_vigente_no_se_crea_nada(
    escena: Escena, textos: TextosDePrueba, trae: int | str
) -> None:
    """La pantalla abierta desde el domingo 21; el lunes 22 vale la 2."""
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    textos.hoy = SEGUNDA
    respuesta = await escena.crear(trae)
    assert _codigo(respuesta) == (409, "TERMINOS_CAMBIADOS")
    assert respuesta.json()["error"]["detalles"] == {"vigente": 2}
    assert (await escena.cuantos(), await escena.filas()) == (1, [])
    assert (await escena.crear(2)).status_code == 201
    [(_, _, version, huella, _)] = await escena.filas()
    assert (version, huella) == (2, textos.huella(2))


@pytest.mark.ac("AC-49.20")
def test_el_panel_dice_lo_mismo_que_este_rechazo() -> None:
    """Cuando se entera solo, en su siguiente lectura (`useTerminosVistos.ts`)."""
    panel = Path(__file__).parents[2] / "frontend/src/admin/textos/useTerminosVistos.ts"
    texto = f"TERMINOS_CAMBIARON = '{aceptaciones.MENSAJE_TERMINOS_CAMBIADOS}';"
    assert texto in panel.read_text(encoding="utf-8")


@pytest.mark.ac("AC-49.20")
async def test_la_version_nueva_no_se_acepta_antes_de_su_dia(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    textos.hoy = SEGUNDA - timedelta(days=1)
    assert _codigo(await escena.crear(2)) == (409, "TERMINOS_CAMBIADOS")
    assert (await escena.crear(1)).status_code == 201


@pytest.mark.ac("AC-49.17", "AC-49.21")
async def test_con_la_siguiente_ya_anunciada_se_guarda_la_huella_de_la_que_vale(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """Desde que se congela la 2, `terminos.md` ya es la 2; quien acepta sigue leyendo la 1."""
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    assert textos.huella(1) != textos.huella(2)
    assert (await escena.aceptar(escena.lupe)).status_code == 200
    assert (await escena.crear()).status_code == 201
    assert [(version, huella) for _, _, version, huella, _ in await escena.filas()] == [
        (1, textos.huella(1))
    ] * 2


@pytest.mark.ac("AC-49.20")
@pytest.mark.parametrize("valor", ["", " "])
async def test_una_cabecera_vacia_no_es_como_no_mandarla(
    escena: Escena, textos: TextosDePrueba, valor: str
) -> None:
    """Sin ella se crea y queda pendiente; vacía, alguien tocó «Acepto» y no sabemos qué leyó."""
    textos.publicar()
    respuesta = await escena.cliente.post(
        RESTAURANTES,
        json={"nombre": "El Fogón"},
        headers={**cabecera_de(escena.lupe.firebase_uid), "X-Carta-Acepto": valor},
    )
    assert _codigo(respuesta) == (409, "TERMINOS_CAMBIADOS")
    assert (await escena.cuantos(), await escena.filas()) == (1, [])


async def test_el_tope_de_restaurantes_sigue_igual(
    escena: Escena, textos: TextosDePrueba, monkeypatch: pytest.MonkeyPatch
) -> None:
    textos.publicar()
    monkeypatch.setattr(operadores.settings, "MAX_RESTAURANTES_POR_CUENTA", 1)
    assert _codigo(await escena.crear()) == (409, "TOPE_DE_RESTAURANTES")
    assert await escena.filas() == []


# ---------------------------------------------------------------------------
# Después
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.19")
async def test_se_le_pide_a_los_dos_duenos_y_no_al_gerente_hasta_que_acepta_uno(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    pide = {"falta": True, "version": 1, "aceptada": None}
    assert (await escena.ver(escena.lupe))["terminos"] == pide
    assert (await escena.ver(escena.beto))["terminos"] == pide
    del_gerente = await escena.ver(escena.gerente)
    assert "terminos" not in del_gerente
    listado = await escena.cliente.get(RESTAURANTES, headers=cabecera_de(escena.beto.firebase_uid))
    assert [r["terminos"] for r in listado.json()] == [pide]

    respuesta = await escena.aceptar(escena.beto)
    assert respuesta.status_code == 200, respuesta.text
    esperado = {"falta": False, "version": 1, "aceptada": respuesta.json()}
    for dueno in (escena.lupe, escena.beto):
        assert (await escena.ver(dueno))["terminos"] == esperado
    assert await escena.ver(escena.gerente) == del_gerente


@pytest.mark.ac("AC-49.19")
async def test_guardar_ajustes_contesta_tambien_como_van_los_terminos(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """El panel se queda con esta respuesta: sin el campo, la franja se iría al guardar."""

    async def guardar(quien: Usuario) -> dict[str, Any]:
        respuesta = await escena.cliente.patch(
            f"{RESTAURANTES}/{escena.rid}",
            json={"direccion": "Calle de Ejemplo 1"},
            headers=cabecera_de(quien.firebase_uid),
        )
        assert respuesta.status_code == 200, respuesta.text
        cuerpo: dict[str, Any] = respuesta.json()
        return cuerpo

    assert "terminos" not in await guardar(escena.lupe)
    textos.publicar()
    pide = {"falta": True, "version": 1, "aceptada": None}
    assert (await guardar(escena.lupe))["terminos"] == pide
    assert "terminos" not in await guardar(escena.gerente)
    aceptada = (await escena.aceptar(escena.beto)).json()
    assert (await guardar(escena.lupe))["terminos"] == {
        "falta": False,
        "version": 1,
        "aceptada": aceptada,
    }


@pytest.mark.ac("AC-49.19")
async def test_un_gerente_no_acepta_ni_se_entera_de_que_la_ruta_existe(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    for version in (1, 2, None):  # tampoco le dice cuál es la vigente
        respuesta = await escena.aceptar(escena.gerente, version)
        assert _codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
        assert (
            "detalles" not in respuesta.json()["error"]
            or not (respuesta.json()["error"]["detalles"])
        )
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.19")
async def test_quien_dejo_de_ser_dueno_no_acepta(escena: Escena, textos: TextosDePrueba) -> None:
    textos.publicar()
    for cambio in ({"activo": False}, {"activo": True, "rol": RolOperador.gerente}):
        await escena.s.execute(
            update(OperadorRestaurante)
            .where(OperadorRestaurante.usuario_id == escena.beto.id)
            .values(**cambio)
        )
        await escena.s.commit()
        assert (await escena.aceptar(escena.beto)).status_code == 404
        # Ni se le dice cómo va, lo pregunte quien lo pregunte.
        hoy = aceptaciones.terminos_de_hoy()
        assert hoy is not None
        suyos = await aceptaciones.de_sus_restaurantes(escena.s, escena.beto.id, [escena.rid], hoy)
        assert suyos == {}
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.21")
async def test_repetir_devuelve_la_primera_con_su_hora(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """La respuesta que no llegó: el panel repite y recibe lo que ya estaba."""
    textos.publicar()
    primera = await escena.aceptar(escena.lupe)
    antes = await escena.filas()
    for _ in range(2):
        otra = await escena.aceptar(escena.lupe)
        assert (otra.status_code, otra.json()) == (200, primera.json())
    assert await escena.filas() == antes and len(antes) == 1


@pytest.mark.ac("AC-49.21")
async def test_cada_dueno_que_acepta_deja_la_suya_y_se_ensena_la_primera(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    primera = (await escena.aceptar(escena.lupe)).json()
    segunda = (await escena.aceptar(escena.beto)).json()
    assert segunda["aceptada_en"] > primera["aceptada_en"]
    assert [f[1] for f in await escena.filas()] == [escena.lupe.id, escena.beto.id]
    assert (await escena.ver(escena.beto))["terminos"]["aceptada"] == primera


@pytest.mark.ac("AC-49.20")
@pytest.mark.parametrize("trae", [1, 3, None, "", "2 ", "dos"])
async def test_despues_tampoco_se_acepta_una_que_no_es_la_vigente(
    escena: Escena, textos: TextosDePrueba, trae: int | str | None
) -> None:
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    textos.hoy = SEGUNDA
    respuesta = await escena.aceptar(escena.lupe, trae)
    assert _codigo(respuesta) == (409, "TERMINOS_CAMBIADOS")
    assert respuesta.json()["error"]["detalles"] == {"vigente": 2}
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.25", "AC-49.19")
async def test_una_version_que_no_lo_pide_no_le_falta_a_nadie_y_una_que_si_a_todos(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    textos.version(3, desde=TERCERA, pide_aceptar=True)
    primera = (await escena.aceptar(escena.lupe)).json()
    nuevo = (await escena.crear(None)).json()["id"]  # a éste le falta desde el principio

    async def terminos() -> dict[str, Any]:
        lista = await escena.cliente.get(
            RESTAURANTES, headers=cabecera_de(escena.lupe.firebase_uid)
        )
        return {r["id"]: r["terminos"] for r in lista.json()}

    ceiba = str(escena.rid)
    for dia, vigente, falta in (
        (SEGUNDA - timedelta(days=1), 1, False),
        (SEGUNDA, 2, False),
        (TERCERA - timedelta(days=1), 2, False),
        (TERCERA, 3, True),
    ):
        textos.hoy = dia
        assert await terminos() == {
            ceiba: {"falta": falta, "version": vigente, "aceptada": primera},
            nuevo: {"falta": True, "version": vigente, "aceptada": None},
        }, dia
    tercera = (await escena.aceptar(escena.lupe, 3)).json()
    assert (await terminos())[ceiba] == {"falta": False, "version": 3, "aceptada": tercera}
    assert [f[2] for f in await escena.filas()] == [1, 3]  # la primera sigue


@pytest.mark.ac("AC-49.25")
async def test_quien_acepto_una_mas_nueva_que_la_que_se_pide_no_debe_nada(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """La 2 pide aceptarse y la 3 no: quien creó su restaurante con la 3 ya aceptó."""
    textos.publicar()
    textos.version(2, desde=SEGUNDA, pide_aceptar=True)
    textos.version(3, desde=TERCERA)
    textos.hoy = TERCERA
    creado = (await escena.crear(3)).json()
    assert creado["terminos"]["falta"] is False
    assert (await escena.ver(escena.lupe))["terminos"]["falta"] is True  # La Ceiba, ninguna


# ---------------------------------------------------------------------------
# Lo que queda
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.21")
async def test_sigue_igual_tras_la_baja_reabrir_y_dejar_de_ser_dueno(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    antes = await escena.filas()

    baja_id = await escena.baja()
    assert await escena.filas() == antes
    assert (await escena.aceptar(escena.beto)).status_code == 404  # cerrado no se acepta nada
    reabierto = await escena.cliente.post(
        f"{ADMIN}/bajas/{baja_id}/reabrir", headers=cabecera_de(escena.lupe.firebase_uid)
    )
    assert reabierto.status_code == 200, reabierto.text
    assert (await escena.ver(escena.lupe))["terminos"]["falta"] is False

    await escena.s.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.usuario_id == escena.lupe.id)
        .values(activo=False)
    )
    await escena.s.commit()
    assert await escena.filas() == antes
    # El contrato es del restaurante: al otro dueño no se le vuelve a pedir.
    assert (await escena.ver(escena.beto))["terminos"]["falta"] is False


async def _la_rechaza_la_base(sesion: AsyncSession, sql: str, estado: str) -> None:
    with pytest.raises(DBAPIError) as fallo:
        async with sesion.begin_nested():
            await sesion.execute(text(sql))
    assert sqlstate_de(fallo.value) == estado, fallo.value


@pytest.mark.ac("AC-49.21")
@pytest.mark.parametrize(
    "cambio",
    [
        "aceptada_en = now()",
        "aceptada_en = aceptada_en",
        "version = 2",
        "huella = repeat('0', 64)",
        "usuario_id = (SELECT id FROM usuario WHERE nombre_display = 'Beto')",
        "restaurante_id = gen_random_uuid()",
    ],
)
async def test_la_base_no_deja_cambiarla_ni_con_la_puerta_del_borrado_abierta(
    escena: Escena, textos: TextosDePrueba, cambio: str
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    antes = await escena.filas()
    sql = f"UPDATE aceptacion_terminos SET {cambio}"
    await _la_rechaza_la_base(escena.s, sql, "23514")
    async with borrado_fisico(escena.s):
        await _la_rechaza_la_base(escena.s, sql, "23514")
    encima = (
        "INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) "
        "SELECT restaurante_id, usuario_id, version, huella FROM aceptacion_terminos "
        "ON CONFLICT ON CONSTRAINT pk_aceptacion_terminos DO UPDATE SET huella = excluded.huella"
    )
    await _la_rechaza_la_base(escena.s, encima, "23514")
    assert await escena.filas() == antes


@pytest.mark.ac("AC-49.21")
async def test_la_base_no_deja_borrarla_ni_borrar_a_quien_la_dio(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    await escena.aceptar(escena.lupe)
    for sql in ("DELETE FROM aceptacion_terminos", "TRUNCATE aceptacion_terminos"):
        await _la_rechaza_la_base(escena.s, sql, "R9001")
    async with borrado_fisico(escena.s):  # las dos llaves la retienen aun con la puerta abierta
        for sql in (
            f"DELETE FROM restaurante WHERE id = '{escena.rid}'",
            f"DELETE FROM usuario WHERE id = '{escena.lupe.id}'",
        ):
            with pytest.raises(IntegrityError, match="aceptacion_terminos"):
                async with escena.s.begin_nested():
                    await escena.s.execute(text(sql))
    assert len(await escena.filas()) == 1


@pytest.mark.ac("AC-49.21")
@pytest.mark.parametrize(
    ("version", "huella"),
    [(0, "a" * 64), (1, "a" * 63), (1, "A" * 64), (1, "g" * 64), (1, "")],
    ids=["version-0", "corta", "mayusculas", "no-hex", "vacia"],
)
async def test_la_base_no_guarda_una_que_no_prueba_nada(
    escena: Escena, version: int, huella: str
) -> None:
    fila = AceptacionTerminos(
        restaurante_id=escena.rid, usuario_id=escena.lupe.id, version=version, huella=huella
    )
    with pytest.raises(IntegrityError, match="ck_aceptacion_terminos_"):
        async with escena.s.begin_nested():
            escena.s.add(fila)
    assert await escena.filas() == []


@pytest.mark.ac("AC-49.17", "AC-49.21")
async def test_la_hora_la_pone_la_base_aunque_quien_escribe_mande_otra(escena: Escena) -> None:
    inventada = datetime(2020, 1, 1, tzinfo=UTC)
    escena.s.add(
        AceptacionTerminos(
            restaurante_id=escena.rid,
            usuario_id=escena.lupe.id,
            version=1,
            huella="a" * 64,
            aceptada_en=inventada,
        )
    )
    await escena.s.commit()
    [(*_, cuando)] = await escena.filas()
    ahora = await escena.s.scalar(select(func.clock_timestamp()))
    assert ahora is not None and timedelta(0) < ahora - cuando < timedelta(minutes=1)


@pytest.mark.ac("AC-49.17")
async def test_la_hora_que_mande_el_panel_no_entra(escena: Escena, textos: TextosDePrueba) -> None:
    """Ni en el cuerpo del alta, que rechaza lo que no conoce, ni en el de aceptar, que no lleva."""
    textos.publicar()
    respuesta = await escena.crear(aceptada_en="2020-01-01T00:00:00Z")
    assert respuesta.status_code == 422
    aceptada = await escena.cliente.post(
        f"{RESTAURANTES}/{escena.rid}/aceptacion",
        json={"aceptada_en": "2020-01-01T00:00:00Z", "version": 7},
        headers={**cabecera_de(escena.lupe.firebase_uid), **acepta(1)},
    )
    assert aceptada.status_code == 200 and aceptada.json()["version"] == 1
    assert aceptada.json()["aceptada_en"] > "2026-12"


@pytest.mark.ac("AC-49.22")
async def test_la_fila_no_dice_quien_es_ni_lo_dice_ninguna_respuesta(
    escena: Escena, textos: TextosDePrueba, caplog: pytest.LogCaptureFixture
) -> None:
    textos.publicar()
    correo = "lupe@example.com"
    caplog.set_level("DEBUG")
    respuesta = await escena.cliente.post(
        f"{RESTAURANTES}/{escena.rid}/aceptacion",
        headers={**cabecera_de(escena.lupe.firebase_uid, correo=correo), **acepta(1)},
    )
    assert set(respuesta.json()) == {"version", "aceptada_en"}
    fila = await escena.s.scalar(text("SELECT to_jsonb(a)::text FROM aceptacion_terminos a"))
    del_otro = json.dumps(await escena.ver(escena.beto), ensure_ascii=False)
    for texto_ in (fila, respuesta.text, del_otro, caplog.text):
        for dato in (
            "Doña Lupe",
            correo,
            escena.lupe.firebase_uid,
            *DATOS.values(),
        ):
            assert dato not in texto_, dato
    assert set(json.loads(fila)) == {
        "restaurante_id",
        "usuario_id",
        "version",
        "huella",
        "aceptada_en",
    }


# ---------------------------------------------------------------------------
# La versión que se acepta
# ---------------------------------------------------------------------------


async def test_en_revision_se_guarda_la_huella_de_la_copia_que_se_enseno(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """Staging, antes de congelar nada: `publicados`, versión 1 y sin archivo congelado."""
    textos.encender()
    assert (await escena.aceptar(escena.lupe)).status_code == 200
    import hashlib

    de_trabajo = hashlib.sha256((textos.carpeta / "terminos.md").read_bytes()).hexdigest()
    [(_, _, version, huella, _)] = await escena.filas()
    assert (version, huella) == (1, de_trabajo)


@pytest.mark.ac("AC-49.20")
async def test_se_acepta_la_version_que_dice_admin_textos(
    escena: Escena, textos: TextosDePrueba
) -> None:
    """La pantalla manda la de `GET /admin/textos`: las dos rutas dicen siempre la misma."""
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    for dia in (PRIMER_DIA, SEGUNDA):
        textos.hoy = dia
        version = (await escena.cliente.get(f"{ADMIN}/textos")).json()["version_terminos"]
        assert (await escena.aceptar(escena.lupe, version)).status_code == 200
        assert (await escena.ver(escena.lupe))["terminos"]["version"] == version
    assert [f[2] for f in await escena.filas()] == [1, 2]


def test_el_contrato_dice_la_cabecera_y_el_409() -> None:
    contrato = app.openapi()["paths"]
    for ruta in (RESTAURANTES, f"{RESTAURANTES}/{{rid}}/aceptacion"):
        operacion = contrato[ruta]["post"]
        [cabecera] = [p for p in operacion["parameters"] if p["in"] == "header"]
        assert (cabecera["name"], cabecera["required"]) == ("X-Carta-Acepto", False)
        assert "409" in operacion["responses"]
