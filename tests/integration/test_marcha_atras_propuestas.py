"""T-4.85: volver a la versión publicada con cartas leídas en ésta, y abrir en ésta las leídas en aquélla.

Railway vuelve al código y deja la base como está. Aquí corre **el código de la versión publicada**, en otro
proceso (`tests/rollback_pruebas.py`), sobre una base con todas las migraciones: abre y confirma un borrador
que trae propuestas sin saber que las trae, y ninguna se vuelve a ver. Si vivieran dentro de `resultado`, daría
500 al abrirlo.
"""

from __future__ import annotations

import functools
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.services.assets import AlmacenLocal
from app.services.importacion_menu import extraer_menu_detallado
from app.services.procesador import Procesador
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.integration.test_marcha_atras_no_lo_lleva import CARTA, HUEVO, preguntar
from tests.rollback_pruebas import V020, codigo_de, insertar, servidor
from tests.unit.test_importacion import MENUS, ApiFalsa, con_cosas, grabada, ok


async def _importar(
    motor: Any, almacen: AlmacenLocal, respuesta: Any, rid: UUID, uid: UUID
) -> UUID:
    """Una carta de La Ceiba leída por el procesador de hoy, con las propuestas que diga `respuesta`."""
    async with motor.begin() as c:
        importacion: UUID = await insertar(
            c,
            "INSERT INTO importacion_menu (restaurante_id, solicitado_por, archivo_url, archivo_tipo) "
            "VALUES (:r, :u, 'importaciones/carta.pdf', 'application/pdf')",
            r=rid,
            u=uid,
        )
    api = ApiFalsa(ok(grabada("la-ceiba")), respuesta)
    extraer = functools.partial(extraer_menu_detallado, dormir=api.dormir, reloj=api.reloj)
    fabrica = async_sessionmaker(motor, expire_on_commit=False)
    assert await Procesador(fabrica, almacen, cliente=api.cliente, extraer=extraer).ciclo() == 1
    return importacion


@pytest.mark.ac("AC-47.26")
async def test_la_version_publicada_abre_y_confirma_un_borrador_con_propuestas(
    url_bd: str, tmp_path: Path
) -> None:
    almacen = AlmacenLocal(tmp_path / "almacen")
    pdf = (MENUS / "la-ceiba.pdf").read_bytes()
    await almacen.guardar_privado("importaciones/carta.pdf", pdf, "application/pdf")
    async with base_desechable(url_bd, "atras_propuestas") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            async with motor.begin() as c:
                rid = await insertar(
                    c, "INSERT INTO restaurante (nombre, slug) VALUES ('Ceiba', 'ceiba')"
                )
                uid = await insertar(
                    c, "INSERT INTO usuario (firebase_uid, provider) VALUES ('dueno', 'google')"
                )
                await insertar(
                    c,
                    "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
                    "VALUES (:u, :r, 'propietario')",
                    u=uid,
                    r=rid,
                )
            propuesto = ok(con_cosas((5, ["almendra", "cacahuate"])))
            con_ellas = await _importar(motor, almacen, propuesto, rid, uid)
            # Lo que deja la versión publicada: el borrador, y la columna que no conoce sin tocar.
            de_antes = await _importar(motor, almacen, ok(con_cosas()), rid, uid)
            ruta = f"/api/v1/admin/restaurantes/{rid}/importaciones"
            guardadas = text("SELECT propuestas FROM importacion_menu WHERE id = :i")
            async with motor.connect() as c:
                assert (await c.scalar(guardadas, {"i": con_ellas}))["platillos"]
                assert await c.scalar(guardadas, {"i": de_antes}) is None

            codigo = codigo_de(V020, tmp_path / "codigo")
            with servidor(codigo, url, tmp_path / "antes.log", dueno=uid) as antes:
                vistas = {}
                for cual in (con_ellas, de_antes):
                    r = antes.get(f"{ruta}/{cual}")
                    assert r.status_code == 200, r.text
                    vistas[cual] = r.json()
                    assert vistas[cual]["estado"] == "listo"
                    assert "propuestas" not in vistas[cual]
                borrador = vistas[con_ellas]["resultado"]
                assert sum(len(c["platillos"]) for c in borrador["categorias"]) == 20
                for categoria in borrador["categorias"]:
                    for platillo in categoria["platillos"]:
                        platillo["precio"] = platillo["precio"] or 420
                r = antes.post(f"{ruta}/{con_ellas}/confirmar", json=borrador)
                assert r.status_code == 200, r.text
            async with motor.connect() as c:
                menu = str(
                    await c.scalar(
                        text("SELECT string_agg(to_jsonb(p)::text, ' ') FROM platillo p")
                    )
                )
                assert "Mole negro" in menu
                assert "almendra" not in menu and "cacahuate" not in menu
                # No la vació porque no la conoce, y nada se lo impidió.
                assert await c.scalar(guardadas, {"i": con_ellas}) is not None

            with servidor(RAIZ, url, tmp_path / "despues.log", dueno=uid) as despues:
                ya = despues.get(f"{ruta}/{con_ellas}").json()
                assert (ya["estado"], ya["propuestas"]) == ("confirmado", None)
                # El de antes se abre igual que allá, sin fichas.
                abierto = despues.get(f"{ruta}/{de_antes}").json()
                assert abierto.pop("propuestas") is None
                assert json.dumps(abierto, sort_keys=True) == json.dumps(
                    vistas[de_antes], sort_keys=True
                )
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-47.22")
def test_al_confirmar_un_servidor_de_antes_rechaza_cada_lista_por_su_nombre(tmp_path: Path) -> None:
    """Con la revisión abierta desde antes de volver atrás, el panel dice que «¿Qué lleva?» no se puede guardar
    en vez de publicar la carta sin él (`frontend/src/admin/alta/PasoConfirmar.tsx`)."""
    lugar = {"categoria": 0, "platillo": 0}
    renglon = {"que_lleva": [{**lugar, "que_lleva": "almendra", "tocadas": 1}]}
    respuestas = {"no_lo_lleva": [{**HUEVO, **lugar}]}
    ruta = f"importaciones/{'0' * 8}-0000-4000-8000-{'0' * 12}/confirmar"
    contestado = preguntar(
        codigo_de(V020, tmp_path / "codigo"),
        [(ruta, {**CARTA, **renglon}), (ruta, {**CARTA, **renglon, **respuestas}), (ruta, CARTA)],
    )
    assert [r[0] for r in contestado[:2]] == [422, 422]
    assert contestado[2][0] != 422
    rechazos = [
        {(e["campo"], e["tipo"]) for e in r[1]["error"]["detalles"]["errores"]}
        for r in contestado[:2]
    ]
    de_mas = "extra_forbidden"
    assert rechazos == [
        {("body.que_lleva", de_mas)},
        {("body.que_lleva", de_mas), ("body.no_lo_lleva", de_mas)},
    ]
