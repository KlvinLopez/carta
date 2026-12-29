"""T-4.134: crear el restaurante o las mesas dos veces con la misma `Idempotency-Key` crea una sola vez
(AC-21.1, AC-49.17).

La respuesta se pierde después del `commit()` y el panel repite: la segunda petición devuelve lo que ya se
creó, leído otra vez, con `Idempotent-Replay: true`. Aquí la primera respuesta llega y la prueba la ignora,
que para el servidor es lo mismo. Los cruces entre dos conexiones, en `test_crear_una_sola_vez_carreras.py`;
la red cortada de verdad, en `frontend/scripts/verificar-panel.mjs`.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    AceptacionTerminos,
    ClaveIdempotencia,
    Mesa,
    OperadorRestaurante,
    Restaurante,
    Usuario,
)
from app.main import app
from app.services import operadores
from app.services.correo_comprobado import obtener_mandador
from tests import fabricas
from tests.aceptaciones_pruebas import TextosDePrueba, acepta, textos_de_prueba
from tests.auth_pruebas import cabecera_de
from tests.correo_pruebas import Resend

ADMIN = "/api/v1/admin"
RESTAURANTES = f"{ADMIN}/restaurantes"
UNA, OTRA = "intento-7f3a9e2b", "intento-0c1d2e3f"
SEGUNDA = date(2027, 3, 22)
# Lo que escribe quien llena el formulario entero: nada de esto se guarda para repetir.
DATOS = {
    "nombre": "La Ceiba",
    "direccion": "Calle 60 #491, Centro, Mérida",
    "telefono": "999 123 4567",
    "email": "ceiba@otro.example",
}


@pytest.fixture
def textos(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TextosDePrueba]:
    with textos_de_prueba(monkeypatch, tmp_path) as t:
        yield t


@dataclass
class Escena:
    """Lupe y Beto, cada quien con su cuenta y sin restaurante."""

    cliente: AsyncClient
    s: AsyncSession
    resend: Resend
    lupe: Usuario
    beto: Usuario

    async def crear(
        self, clave: str | None = UNA, *, quien: str | None = None, version: int = 0, **datos: Any
    ) -> Response:
        return await self.cliente.post(
            RESTAURANTES,
            json=datos or DATOS,
            headers={
                **cabecera_de(quien or self.lupe.firebase_uid, correo="lupe@cuenta.example"),
                **({} if clave is None else {"Idempotency-Key": clave}),
                **(acepta(version) if version else {}),
            },
        )

    async def mesas(
        self, rid: str, clave: str | None = UNA, cantidad: int = 10, capacidad: int = 4
    ) -> Response:
        return await self.cliente.post(
            f"{RESTAURANTES}/{rid}/mesas",
            json={"cantidad": cantidad, "capacidad": capacidad},
            headers={
                **cabecera_de(self.lupe.firebase_uid),
                **({} if clave is None else {"Idempotency-Key": clave}),
            },
        )

    async def suyos(self) -> list[str]:
        filas = await self.s.scalars(
            select(Restaurante.slug)
            .join(OperadorRestaurante, OperadorRestaurante.restaurante_id == Restaurante.id)
            .where(OperadorRestaurante.usuario_id == self.lupe.id)
            .order_by(Restaurante.slug)
        )
        return list(filas)

    async def cuantas(self, rid: str) -> int:
        consulta = select(func.count()).select_from(Mesa).where(Mesa.restaurante_id == UUID(rid))
        return int(await self.s.scalar(consulta) or 0)

    async def guardadas(self) -> list[ClaveIdempotencia]:
        filas = await self.s.scalars(
            select(ClaveIdempotencia)
            .where(ClaveIdempotencia.ambito.like("crear_%"))
            .order_by(ClaveIdempotencia.creada_en)
            .execution_options(populate_existing=True)
        )
        return list(filas)

    async def aceptadas(self) -> list[tuple[str, int]]:
        a = AceptacionTerminos
        filas = await self.s.execute(select(a.restaurante_id, a.version))
        return [(str(f[0]), f[1]) for f in filas]


@pytest.fixture
async def escena(
    cliente: AsyncClient, sesion: AsyncSession, textos: TextosDePrueba
) -> AsyncIterator[Escena]:
    lupe, beto = [await fabricas.crear_usuario(sesion) for _ in range(2)]
    resend = Resend()
    mandador = resend.mandador()
    app.dependency_overrides[obtener_mandador] = lambda: mandador
    try:
        yield Escena(cliente, sesion, resend, lupe, beto)
    finally:
        app.dependency_overrides.pop(obtener_mandador, None)


def _codigo(respuesta: Response) -> tuple[int, str]:
    return respuesta.status_code, respuesta.json()["error"]["codigo"]


def _repetida(respuesta: Response) -> bool:
    assert respuesta.status_code == 201, respuesta.text
    return respuesta.headers.get("Idempotent-Replay") == "true"


# ---------------------------------------------------------------------------
# El restaurante
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-49.17")
async def test_repetir_el_alta_devuelve_el_mismo_con_una_sola_aceptacion(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    primera = await escena.crear(version=1)
    assert not _repetida(primera)
    segunda = await escena.crear(version=1)
    assert _repetida(segunda)
    assert segunda.json() == primera.json()
    assert await escena.suyos() == ["la-ceiba"]
    assert await escena.aceptadas() == [(primera.json()["id"], 1)]
    assert escena.resend.a() == [DATOS["email"]]  # y un solo correo del botón


@pytest.mark.ac("AC-49.17")
async def test_lo_que_se_guarda_para_repetir_es_solo_el_id(escena: Escena) -> None:
    creado = (await escena.crear()).json()
    [fila] = await escena.guardadas()
    assert fila.ambito == f"crear_restaurante:{escena.lupe.id}"
    assert fila.clave == hashlib.sha256(UNA.encode()).hexdigest()
    assert (fila.estado_http, fila.respuesta) == (201, {"restaurante_id": creado["id"]})


@pytest.mark.ac("AC-49.17")
@pytest.mark.parametrize("clave", [None, ""])
async def test_sin_clave_el_panel_de_antes_sigue_igual(escena: Escena, clave: str | None) -> None:
    assert not _repetida(await escena.crear(clave))
    assert not _repetida(await escena.crear(clave))
    assert await escena.suyos() == ["la-ceiba", "la-ceiba-2"]
    assert await escena.guardadas() == []


async def test_otra_clave_es_otro_restaurante(escena: Escena) -> None:
    """Quien quiere dos con el mismo nombre los tiene: lo que no se repite es el intento."""
    assert not _repetida(await escena.crear(UNA))
    assert not _repetida(await escena.crear(OTRA))
    assert await escena.suyos() == ["la-ceiba", "la-ceiba-2"]


@pytest.mark.ac("AC-49.17")
async def test_la_misma_clave_con_otro_nombre_sigue_con_el_que_quedo(escena: Escena) -> None:
    """Quien no supo si quedó y cambia el nombre: si quedó, es ése, con lo que llevaba."""
    primera = await escena.crear()
    segunda = await escena.crear(nombre="La Ceiba del Centro")
    assert _repetida(segunda)
    assert segunda.json() == primera.json()
    assert await escena.suyos() == ["la-ceiba"]


@pytest.mark.ac("AC-49.17")
async def test_la_misma_clave_desde_otra_cuenta_no_ensena_ni_confirma_nada(escena: Escena) -> None:
    de_lupe = await escena.crear()
    de_beto = await escena.crear(quien=escena.beto.firebase_uid, nombre="El Fogón")
    assert not _repetida(de_beto)
    assert de_beto.json()["nombre"] == "El Fogón"
    assert de_beto.json()["id"] != de_lupe.json()["id"]
    # Y el rechazo de su cuenta es el de siempre: no dice que esa clave exista.
    assert _repetida(await escena.crear())


@pytest.mark.ac("AC-49.17")
async def test_al_repetir_se_lee_lo_de_ahora(escena: Escena) -> None:
    creado = (await escena.crear()).json()
    cambio = await escena.cliente.patch(
        f"{RESTAURANTES}/{creado['id']}",
        json={"nombre": "La Ceiba Vieja", "slug": "ceiba-vieja"},
        headers=cabecera_de(escena.lupe.firebase_uid),
    )
    assert cambio.status_code == 200, cambio.text
    segunda = await escena.crear()
    assert _repetida(segunda)
    assert (segunda.json()["nombre"], segunda.json()["slug"]) == ("La Ceiba Vieja", "ceiba-vieja")


@pytest.mark.ac("AC-49.17", "AC-49.20")
async def test_si_quedo_y_despues_cambiaron_los_terminos_vale_la_que_acepto(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    textos.hoy = SEGUNDA - timedelta(days=1)
    creado = (await escena.crear(version=1)).json()
    textos.hoy = SEGUNDA
    for version in (1, 2):  # la misma pantalla que repite sola, y la que ya leyó los de ahora
        repetida = await escena.crear(version=version)
        assert _repetida(repetida)
        assert repetida.json()["id"] == creado["id"]
        assert repetida.json()["terminos"]["aceptada"]["version"] == 1
    assert await escena.aceptadas() == [(creado["id"], 1)]


@pytest.mark.ac("AC-49.17", "AC-49.20")
async def test_si_no_quedo_y_cambiaron_los_terminos_es_409_y_despues_se_crea_con_los_nuevos(
    escena: Escena, textos: TextosDePrueba
) -> None:
    textos.publicar()
    textos.version(2, desde=SEGUNDA)
    textos.hoy = SEGUNDA
    assert _codigo(await escena.crear(version=1)) == (409, "TERMINOS_CAMBIADOS")
    assert (await escena.suyos(), await escena.aceptadas(), await escena.guardadas()) == (
        [],
        [],
        [],
    )
    creado = await escena.crear(version=2)
    assert not _repetida(creado)
    assert await escena.aceptadas() == [(creado.json()["id"], 2)]


@pytest.mark.ac("AC-49.17")
async def test_repetir_no_cuenta_para_el_tope_ni_lo_salta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(operadores.settings, "MAX_RESTAURANTES_POR_CUENTA", 1)
    assert not _repetida(await escena.crear())
    assert _repetida(await escena.crear())
    assert _codigo(await escena.crear(OTRA)) == (409, "TOPE_DE_RESTAURANTES")
    # Un rechazo no se guarda: con lugar, el mismo intento sí crea.
    monkeypatch.setattr(operadores.settings, "MAX_RESTAURANTES_POR_CUENTA", 2)
    assert not _repetida(await escena.crear(OTRA))


@pytest.mark.ac("AC-49.17")
async def test_si_ya_no_se_puede_ver_lo_dice_y_no_crea_otro(escena: Escena) -> None:
    creado = (await escena.crear()).json()
    lupe = cabecera_de(escena.lupe.firebase_uid)
    baja = await escena.cliente.post(
        f"{RESTAURANTES}/{creado['id']}/baja", json={"nombre": "La Ceiba"}, headers=lupe
    )
    assert baja.status_code == 200, baja.text
    respuesta = await escena.crear()
    assert _codigo(respuesta) == (409, "RESTAURANTE_YA_NO_ESTA")
    assert respuesta.json()["error"].get("detalles") in (None, {})
    assert await escena.suyos() == ["la-ceiba"]

    # Vuelto a abrir, el mismo intento contesta con él.
    abierto = await escena.cliente.post(f"{ADMIN}/bajas/{baja.json()['id']}/reabrir", headers=lupe)
    assert abierto.status_code == 200, abierto.text
    assert _repetida(await escena.crear())


@pytest.mark.ac("AC-49.17")
async def test_quien_dejo_de_ser_operador_no_lo_vuelve_a_leer(escena: Escena) -> None:
    creado = (await escena.crear()).json()
    await escena.s.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.restaurante_id == UUID(creado["id"]))
        .values(activo=False)
    )
    await escena.s.commit()
    respuesta = await escena.crear()
    assert _codigo(respuesta) == (409, "RESTAURANTE_YA_NO_ESTA")
    assert "La Ceiba" not in respuesta.text and DATOS["direccion"] not in respuesta.text


@pytest.mark.ac("AC-45.1")
async def test_si_el_correo_del_alta_no_alcanzo_a_salir_sale_al_repetir(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """El worker se fue entre el `commit()` y el correo del botón. El restaurante quedó; el correo, no."""
    from app.api.admin import restaurantes

    async def se_fue(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("el worker se fue")

    with monkeypatch.context() as parche:
        parche.setattr(restaurantes.correo_comprobado, "al_guardar", se_fue)
        escena.cliente._transport.raise_app_exceptions = False  # type: ignore[attr-defined]
        assert (await escena.crear()).status_code == 500
    assert escena.resend.a() == []
    assert _repetida(await escena.crear())
    assert escena.resend.a() == [DATOS["email"]]


async def test_una_cuenta_deja_como_mucho_tres_filas(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(operadores.settings, "MAX_RESTAURANTES_POR_CUENTA", 5)
    for n in range(5):
        assert not _repetida(await escena.crear(f"intento-{n}"))
    assert len(await escena.guardadas()) == 3


async def test_una_clave_demasiado_larga_es_422(escena: Escena) -> None:
    assert (await escena.crear("x" * 201)).status_code == 422
    assert await escena.suyos() == []


# ---------------------------------------------------------------------------
# Las mesas
# ---------------------------------------------------------------------------


@pytest.fixture
async def rid(escena: Escena) -> str:
    return str((await escena.crear(None)).json()["id"])


@pytest.mark.ac("AC-21.1")
async def test_repetir_las_mesas_devuelve_las_mismas(escena: Escena, rid: str) -> None:
    primera = await escena.mesas(rid)
    assert not _repetida(primera)
    segunda = await escena.mesas(rid)
    assert _repetida(segunda)
    assert segunda.json() == primera.json()
    assert [m["numero"] for m in segunda.json()] == list(range(1, 11))
    assert await escena.cuantas(rid) == 10


@pytest.mark.ac("AC-21.1")
async def test_lo_que_se_guarda_de_las_mesas_no_lleva_ningun_codigo(
    escena: Escena, rid: str
) -> None:
    creadas = (await escena.mesas(rid, cantidad=3)).json()
    [fila] = await escena.guardadas()
    assert fila.ambito == f"crear_mesas:{rid}"
    assert (fila.estado_http, fila.respuesta) == (201, {"mesas": [m["id"] for m in creadas]})
    guardado = json.dumps(fila.respuesta)
    assert not any(m["codigo_publico"] in guardado for m in creadas)


@pytest.mark.ac("AC-21.1", "AC-21.3")
async def test_si_se_regenero_un_codigo_entre_los_dos_sale_el_de_ahora(
    escena: Escena, rid: str
) -> None:
    creadas = (await escena.mesas(rid, cantidad=2)).json()
    nueva = await escena.cliente.post(
        f"{ADMIN}/mesas/{creadas[0]['id']}/regenerar-codigo",
        headers=cabecera_de(escena.lupe.firebase_uid),
    )
    assert nueva.status_code == 200, nueva.text
    repetida = await escena.mesas(rid, cantidad=2)
    assert _repetida(repetida)
    assert repetida.json()[0]["codigo_publico"] == nueva.json()["codigo_publico"]
    assert creadas[0]["codigo_publico"] not in repetida.text
    assert repetida.json()[1] == creadas[1]


@pytest.mark.ac("AC-21.1")
async def test_una_mesa_dada_de_baja_entre_los_dos_sale_de_baja(escena: Escena, rid: str) -> None:
    creadas = (await escena.mesas(rid, cantidad=2)).json()
    await escena.s.execute(
        update(Mesa).where(Mesa.id == UUID(creadas[1]["id"])).values(activa=False)
    )
    await escena.s.commit()
    repetida = await escena.mesas(rid, cantidad=2)
    assert _repetida(repetida)
    assert [m["activa"] for m in repetida.json()] == [True, False]


@pytest.mark.ac("AC-21.1")
async def test_la_misma_clave_con_otra_cantidad_no_crea_mas(escena: Escena, rid: str) -> None:
    primera = await escena.mesas(rid, cantidad=10)
    segunda = await escena.mesas(rid, cantidad=12, capacidad=6)
    assert _repetida(segunda)
    assert segunda.json() == primera.json()
    assert await escena.cuantas(rid) == 10


@pytest.mark.ac("AC-21.1")
async def test_sin_clave_o_con_otra_se_crean_las_que_se_piden(escena: Escena, rid: str) -> None:
    for clave in (None, None, UNA, OTRA):
        assert not _repetida(await escena.mesas(rid, clave, cantidad=2))
    assert await escena.cuantas(rid) == 8
    assert len(await escena.guardadas()) == 2


@pytest.mark.ac("AC-21.1")
async def test_la_clave_de_un_restaurante_no_vale_en_otro(escena: Escena, rid: str) -> None:
    otro = str((await escena.crear(None, nombre="El Fogón")).json()["id"])
    de_uno = await escena.mesas(rid, cantidad=2)
    de_otro = await escena.mesas(otro, cantidad=3)
    assert not _repetida(de_otro)
    assert len(de_otro.json()) == 3
    assert not {m["id"] for m in de_uno.json()} & {m["id"] for m in de_otro.json()}


@pytest.mark.ac("AC-21.1")
async def test_repetir_vale_con_el_tope_de_mesas_lleno(escena: Escena, rid: str) -> None:
    for n in range(5):
        assert not _repetida(await escena.mesas(rid, f"cien-{n}", cantidad=100))
    assert _repetida(await escena.mesas(rid, "cien-4", cantidad=100))
    lleno = await escena.mesas(rid, "una-mas", cantidad=1)
    assert lleno.status_code == 422
    assert lleno.json()["error"]["detalles"]["errores"][0]["tipo"] == "limite_de_mesas"
    assert len(await escena.guardadas()) == 3


@pytest.mark.ac("AC-21.1")
async def test_con_el_restaurante_dado_de_baja_es_el_404_de_siempre(
    escena: Escena, rid: str
) -> None:
    creadas = (await escena.mesas(rid, cantidad=2)).json()
    baja = await escena.cliente.post(
        f"{RESTAURANTES}/{rid}/baja",
        json={"nombre": "La Ceiba"},
        headers=cabecera_de(escena.lupe.firebase_uid),
    )
    assert baja.status_code == 200, baja.text
    respuesta = await escena.mesas(rid, cantidad=2)
    assert _codigo(respuesta) == (404, "RECURSO_NO_ENCONTRADO")
    assert creadas[0]["codigo_publico"] not in respuesta.text


def test_el_contrato_dice_la_cabecera_en_las_dos() -> None:
    contrato = app.openapi()
    for ruta in ("/api/v1/admin/restaurantes", "/api/v1/admin/restaurantes/{rid}/mesas"):
        cabeceras = {
            p["name"]: p
            for p in contrato["paths"][ruta]["post"]["parameters"]
            if p["in"] == "header"
        }
        assert cabeceras["Idempotency-Key"]["required"] is False
        assert (
            "Idempotent-Replay"
            in contrato["paths"][ruta]["post"]["responses"]["201"]["description"]
        )
