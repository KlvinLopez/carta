"""T-4.116 (AC-49.31): volver a la `v0.3.0` con aceptaciones guardadas, y avanzar otra vez.

La `v0.3.0` no conoce `aceptacion_terminos`. Aquí corre **su código**, en otro proceso
(`tests/rollback_pruebas.py`), sobre una base con todas las migraciones: los restaurantes trabajan, se crea
uno más y la tabla queda como estaba. No hay archivo que correr después del Rollback.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.models import Restaurante, Usuario
from app.services import aceptaciones, operadores
from app.services.aceptaciones import Terminos
from tests.bd_pruebas import alembic, base_desechable
from tests.rollback_pruebas import V030, codigo_de, foto, servidor

TERMINOS = Terminos(version=1, huella="a" * 64, pedida=1)
RESTAURANTES = "/api/v1/admin/restaurantes"
TABLAS = ("aceptacion_terminos",)


class Panel:
    """El panel de una persona. Manda la cabecera, como una pestaña abierta con la versión nueva."""

    def __init__(self, api: httpx.Client, uid: str) -> None:
        self.api, self.uid = api, uid

    def __call__(self, metodo: str, ruta: str, cuerpo: Any = None) -> httpx.Response:
        return self.api.request(
            metodo,
            f"/api/v1/admin{ruta}",
            json=cuerpo,
            headers={"Authorization": f"Bearer {self.uid}", "X-Carta-Acepto": "terminos/1"},
        )

    def trabaja(self, rid: str, slug: str) -> None:
        """Una noche en su restaurante: lo ve, cambia un dato, arma su carta y abre una mesa."""
        assert rid in {r["id"] for r in self("GET", "/restaurantes").json()}
        cambio = self("PATCH", f"/restaurantes/{rid}", {"telefono": "555 0100"})
        assert cambio.status_code == 200, cambio.text
        assert "terminos" not in cambio.json()
        categoria = self("POST", f"/restaurantes/{rid}/categorias", {"nombre": "Moles"})
        assert categoria.status_code == 201, categoria.text
        platillo = {"nombre": "Mole", "precio": 180, "categoria_id": categoria.json()["id"]}
        assert self("POST", f"/restaurantes/{rid}/platillos", platillo).status_code == 201
        assert self("POST", f"/restaurantes/{rid}/mesas", {"cantidad": 1}).status_code == 201
        menu = self.api.get(f"/api/v1/p/menu/{slug}")
        assert menu.status_code == 200 and "Mole" in menu.text
        # Lo cierra y lo vuelve a abrir.
        baja = self("POST", f"/restaurantes/{rid}/baja", {"nombre": cambio.json()["nombre"]})
        assert baja.status_code == 200, baja.text
        assert self("POST", f"/bajas/{baja.json()['id']}/reabrir").status_code == 200


@pytest.mark.ac("AC-49.31")
async def test_los_cuatro_trabajan_las_tres_quedan_igual_y_al_cuarto_le_falta(
    url_bd: str, tmp_path: Path
) -> None:
    async with base_desechable(url_bd, "rb30") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)
        try:
            async with fabrica() as s:
                duenos = []
                for n in (1, 2, 3):
                    uid, nombre = f"dueno-{n}", f"Fonda {n}"
                    dueno = await operadores.usuario_de_identidad(s, uid, "google", nombre)
                    r = await operadores.crear_restaurante(
                        s, dueno, {"nombre": nombre}, acepta=TERMINOS
                    )
                    duenos.append((uid, str(r.id), r.slug))
            async with motor.connect() as c:
                antes = await foto(c, TABLAS)
            assert len(antes) == 3

            codigo = codigo_de(V030, tmp_path / "codigo")
            assert "aceptacion_terminos" not in (codigo / "app/db/models.py").read_text("utf-8")
            with servidor(codigo, url, tmp_path / "v030.log", cuentas=True) as api:
                cuarto = Panel(api, "dueno-4")("POST", "/restaurantes", {"nombre": "Fonda 4"})
                assert cuarto.status_code == 201, cuarto.text  # la cabecera de más se ignora
                duenos.append(("dueno-4", cuarto.json()["id"], cuarto.json()["slug"]))
                for uid, rid, slug in duenos:
                    Panel(api, uid).trabaja(rid, slug)
                acepta = Panel(api, "dueno-4")("POST", f"/restaurantes/{duenos[3][1]}/aceptacion")
                assert acepta.status_code == 404
            async with motor.connect() as c:
                assert await foto(c, TABLAS) == antes  # ni una fila reescrita

            # Otra vez en la versión nueva.
            falta = {}
            async with fabrica() as s:
                for uid, _, slug in duenos:
                    quien = await s.scalar(select(Usuario.id).where(Usuario.firebase_uid == uid))
                    rid = await s.scalar(select(Restaurante.id).where(Restaurante.slug == slug))
                    assert quien is not None and rid is not None
                    estado = await aceptaciones.de_sus_restaurantes(s, quien, [rid], TERMINOS)
                    falta[uid] = estado[rid].falta
                assert falta == {
                    "dueno-1": False,
                    "dueno-2": False,
                    "dueno-3": False,
                    "dueno-4": True,
                }
                hecha = await aceptaciones.aceptar(
                    s, usuario_id=quien, restaurante_id=rid, terminos=TERMINOS
                )
                assert hecha is not None
                assert await s.scalar(text("SELECT count(*) FROM aceptacion_terminos")) == 4
        finally:
            await motor.dispose()
