"""T-4.82: volver a la versión publicada con la base de hoy y platillos que ya traen «¿Qué lleva?».

Railway vuelve al código y deja la base como está. Aquí corre **el código de la versión publicada**, en
otro proceso (`tests/rollback_pruebas.py`), sobre una base con todas las migraciones: enseña el menú sin
el dato, guarda otros cambios sin borrarlo, y al volver a la versión nueva sigue ahí.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.integration.test_marcha_atras_no_lo_lleva import CARTA, PLATILLO, preguntar
from tests.rollback_pruebas import V020, codigo_de, insertar, servidor

ESCRITO = "almendra, cacahuate, ajonjolí, chocolate"


async def _sembrar(motor: Any) -> dict[str, Any]:
    async with motor.begin() as c:
        rid = await insertar(c, "INSERT INTO restaurante (nombre, slug) VALUES ('Ceiba', 'ceiba')")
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
        categoria = await insertar(
            c, "INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'Moles')", r=rid
        )
        mole = await insertar(
            c,
            "INSERT INTO platillo (restaurante_id, categoria_id, nombre, precio, alergenos, que_lleva) "
            "VALUES (:r, :c, 'Mole', 385, '[\"cacahuate\"]', :q)",
            r=rid,
            c=categoria,
            q=ESCRITO,
        )
    return {"dueno": uid, "restaurante": rid, "mole": mole}


@pytest.mark.ac("AC-47.15")
async def test_la_version_publicada_no_ve_el_dato_no_lo_borra_y_al_volver_sigue(
    url_bd: str, tmp_path: Path
) -> None:
    async with base_desechable(url_bd, "atras_que_lleva") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            ids = await _sembrar(motor)
            panel = f"/api/v1/admin/platillos/{ids['mole']}"
            codigo = codigo_de(V020, tmp_path / "codigo")
            with servidor(codigo, url, tmp_path / "antes.log", dueno=ids["dueno"]) as antes:
                [seccion] = antes.get("/api/v1/p/menu/ceiba").json()["categorias"]
                [mole] = seccion["platillos"]
                assert mole["nombre"] == "Mole" and "que_lleva" not in mole
                assert antes.get(f"/api/v1/p/platillos/{ids['mole']}").status_code == 200
                # El dueño sube el precio, cambia la descripción y lo da de baja y de alta.
                for cambios in (
                    {"precio": 400},
                    {"descripcion": "Con pato"},
                    {"alergenos": ["cacahuate", "ajonjoli"]},
                    {"activo": False},
                    {"activo": True},
                ):
                    r = antes.patch(panel, json=cambios)
                    assert r.status_code == 200, r.text
                nuevo = antes.post(
                    f"/api/v1/admin/restaurantes/{ids['restaurante']}/platillos",
                    json={"nombre": "Limonada", "precio": 55},
                )
                assert nuevo.status_code == 201, nuevo.text
            async with motor.connect() as c:
                filas = (
                    await c.execute(text("SELECT nombre, precio, que_lleva FROM platillo"))
                ).all()
            assert {f[0]: (int(f[1]), f[2]) for f in filas} == {
                "Mole": (400, ESCRITO),
                "Limonada": (55, None),
            }
            with servidor(RAIZ, url, tmp_path / "despues.log", dueno=ids["dueno"]) as despues:
                [seccion] = despues.get("/api/v1/p/menu/ceiba").json()["categorias"]
                [mole] = seccion["platillos"]
                assert (mole["precio"], mole["descripcion"]) == (400, "Con pato")
                assert mole["que_lleva"] == ESCRITO
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-47.15")
def test_un_servidor_de_antes_rechaza_cada_campo_nuevo_por_su_nombre(tmp_path: Path) -> None:
    """Con una pestaña abierta desde antes de volver atrás, el panel quita sólo lo que ese servidor no
    conoce y dice que el renglón no quedó (`frontend/src/admin/menu/marchaAtras.ts`)."""
    huevo = {"alergeno": "huevo", "trozo": "Con mayonesa"}
    los_dos = {**PLATILLO, "no_lo_lleva": [huevo], "que_lleva": ESCRITO}
    solo_el_renglon = {**PLATILLO, "que_lleva": ESCRITO}
    contestado = preguntar(
        codigo_de(V020, tmp_path / "codigo"),
        [("platillos", los_dos), ("platillos", solo_el_renglon), ("platillos", PLATILLO)],
    )
    rechazados = [
        {(e["campo"], e["tipo"]) for e in r[1]["error"]["detalles"]["errores"]}
        for r in contestado[:2]
    ]
    renglon, respuestas = (
        (f"body.{campo}", "extra_forbidden") for campo in ("que_lleva", "no_lo_lleva")
    )
    assert [r[0] for r in contestado[:2]] == [422, 422]
    assert rechazados == [{renglon, respuestas}, {renglon}]
    assert contestado[2][0] != 422
    panel = (RAIZ / "frontend/src/admin/menu/marchaAtras.ts").read_text(encoding="utf-8")
    assert "'body.que_lleva'" in panel
    assert CARTA["categorias"]  # la importación no manda el renglón: es de T-4.85
