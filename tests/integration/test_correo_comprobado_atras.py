"""La marcha atrás de T-4.58: las versiones publicadas funcionan con las columnas y la tabla de `0019`, y lo que
hagan con el correo no deja comprobado uno que nadie comprobó.

Esas versiones no miran la comprobación: por eso `deploy/README.md` §4 quita antes `RESEND_API_KEY`.
"""

from __future__ import annotations

import secrets
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.models import ComprobacionCorreo, OperadorRestaurante, Restaurante, RolOperador, Usuario
from app.services import alertas, correo_comprobado
from app.services.correo_comprobado import Estado, Mandador
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.correo_pruebas import comprobado
from tests.rollback_pruebas import V010, V020, Etiqueta, codigo_de, servidor

EL_BUENO = "caja@laceiba.example"
OTRO = "otra@laceiba.example"


@pytest.mark.parametrize("etiqueta", [V010, V020], ids=lambda e: e.nombre)
@pytest.mark.ac("AC-45.1")
async def test_la_version_de_antes_funciona_y_no_deja_comprobado_lo_que_cambia(
    url_bd: str, tmp_path: Path, etiqueta: Etiqueta
) -> None:
    raiz = codigo_de(etiqueta, tmp_path / "antes")
    async with base_desechable(url_bd, "rb_correo") as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        fabrica = async_sessionmaker(motor, expire_on_commit=False)
        try:
            async with fabrica() as s:
                dueno = Usuario(firebase_uid="uid-correo-antes", provider="google")
                suyo = Restaurante(nombre="La Ceiba", slug="la-ceiba-atras", **comprobado(EL_BUENO))
                s.add_all([dueno, suyo])
                await s.flush()
                s.add(
                    OperadorRestaurante(
                        usuario_id=dueno.id, restaurante_id=suyo.id, rol=RolOperador.propietario
                    )
                )
                huellas = correo_comprobado.huellas(EL_BUENO)
                assert huellas is not None
                s.add(
                    ComprobacionCorreo(
                        restaurante_id=suyo.id,
                        usuario_id=dueno.id,
                        huella=huellas.exacta,
                        huella_buzon=huellas.buzon,
                        motivo="comprobacion",
                    )
                )
                await s.commit()
            rid = suyo.id

            async def como_esta() -> tuple[Estado, str | None]:
                async with fabrica() as s:
                    situacion = await correo_comprobado.situacion(
                        s, Mandador(None), rid, dueno.id, None
                    )
                    destino = await alertas.leer_destino(s, rid)
                    return situacion.estado, destino.correo if destino else None

            assert await como_esta() == (Estado.COMPROBADO, EL_BUENO)

            registro = tmp_path / "registro.log"
            with servidor(raiz, url, registro, dueno=dueno.id) as api:
                ruta = f"/api/v1/admin/restaurantes/{rid}"
                assert api.get(ruta).json()["email"] == EL_BUENO
                assert api.patch(ruta, json={"telefono": "3312345678"}).status_code == 200
                assert await como_esta() == (Estado.COMPROBADO, EL_BUENO)

                r = api.patch(ruta, json={"email": OTRO})
                assert r.status_code == 200, r.text
                assert await como_esta() == (Estado.FALTA, None)

                r = api.post(
                    "/api/v1/admin/restaurantes",
                    json={"nombre": f"Nuevo {secrets.token_hex(3)}", "email": OTRO},
                )
                assert r.status_code == 201, r.text
                nuevo = r.json()["id"]
                async with fabrica() as s:
                    destino = await alertas.leer_destino(s, UUID(nuevo))
                assert destino is not None and destino.correo is None

                # De vuelta en el que ya estaba comprobado: lo sigue estando.
                assert api.patch(ruta, json={"email": EL_BUENO}).status_code == 200
            assert await como_esta() == (Estado.COMPROBADO, EL_BUENO)
            async with fabrica() as s:
                filas = await s.scalar(select(func.count()).select_from(ComprobacionCorreo))
            assert filas == 1  # la de antes no la conoce ni la borra
            assert "Traceback" not in registro.read_text(encoding="utf-8")
        finally:
            await motor.dispose()


def test_la_guia_quita_la_llave_antes_de_pulsar_rollback() -> None:
    guia = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
    seccion = guia.split("\n## 4", 1)[1].split("\n## 5", 1)[0]
    assert "`RESEND_API_KEY`" in seccion
    assert seccion.index("`RESEND_API_KEY`") < seccion.index("**Rollback**")
