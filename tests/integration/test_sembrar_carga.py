"""El sembrador de las pruebas de carga (`scripts/sembrar_carga.py`, T-4.4) se niega a tocar lo
que no es suyo (revisión de la maestra, M4):

- **Un restaurante es de carga** sólo con `slug` `carga-NNN` **y** su propietario sintético (el
  usuario con `firebase_uid` igual al `slug` que crea el propio guion): uno real que se llame así
  no se reutiliza, ni se libera, ni se da de baja.
- **En staging**, `--confirmo-staging` exige `--base-esperada`, y la base a la que se conectó
  tiene que llamarse así (`current_database()`).
- **El manifiesto** (credenciales de prueba) se abre ya con 0600, también si existía con otros
  permisos, y sin seguir un enlace simbólico.
"""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models import Restaurante
from scripts import sembrar_carga
from tests import fabricas


async def test_solo_es_de_carga_el_restaurante_con_su_dueno_sintetico(sesion: AsyncSession) -> None:
    ajeno = await fabricas.crear_restaurante(sesion, slug="carga-901")
    await fabricas.crear_operador(sesion, ajeno)  # un dueño real, no el sintético
    sintetico = await sembrar_carga._restaurante(sesion, 902)
    largo = await fabricas.crear_restaurante(sesion, slug="carga-9031")
    usuario = await fabricas.crear_usuario(sesion, firebase_uid="carga-9031")
    await fabricas.crear_operador(sesion, largo, usuario)  # dueño «sintético», slug que no casa
    de_carga = set(
        (
            await sesion.scalars(
                select(Restaurante.slug).where(
                    sembrar_carga.es_de_carga(),
                    Restaurante.slug.in_(["carga-901", "carga-902", "carga-9031"]),
                )
            )
        ).all()
    )
    assert de_carga == {sintetico.slug} == {"carga-902"}
    with pytest.raises(sembrar_carga.Negativa, match="no es de carga"):
        await sembrar_carga._restaurante(sesion, 901)  # el ajeno no se reutiliza
    assert await sembrar_carga._restaurante(sesion, 902) is not None  # el suyo, sí


def test_en_staging_hace_falta_la_base_esperada(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENTORNO", "staging")
    with pytest.raises(sembrar_carga.Negativa, match="--confirmo-staging"):
        sembrar_carga.exigir_entorno(False, "carta_staging")
    with pytest.raises(sembrar_carga.Negativa, match="--base-esperada"):
        sembrar_carga.exigir_entorno(True, None)
    sembrar_carga.exigir_entorno(True, "carta_staging")
    # Por la línea de órdenes: sale con 2 sin conectarse.
    codigo = sembrar_carga.main(["--confirmo-staging", "--solo-liberar"])
    assert codigo == sembrar_carga.CODIGO_ENTORNO


async def test_la_base_tiene_que_ser_la_esperada(sesion: AsyncSession) -> None:
    actual = await sesion.scalar(text("SELECT current_database()"))
    await sembrar_carga.comprobar_base(sesion, actual)
    await sembrar_carga.comprobar_base(sesion, None)  # sin --base-esperada no se comprueba
    with pytest.raises(sembrar_carga.Negativa, match="no «otra_base»"):
        await sembrar_carga.comprobar_base(sesion, "otra_base")


def test_el_manifiesto_se_abre_con_0600_aunque_ya_existiera(tmp_path: Path) -> None:
    destino = tmp_path / "manifiesto.json"
    destino.write_text("viejo", encoding="utf-8")
    destino.chmod(0o644)
    sembrar_carga.escribir_manifiesto(destino, {"restaurantes": []})
    assert stat.S_IMODE(destino.stat().st_mode) == 0o600
    assert json.loads(destino.read_text(encoding="utf-8")) == {"restaurantes": []}
    enlace = tmp_path / "enlace.json"
    os.symlink(tmp_path / "otro.json", enlace)
    with pytest.raises(sembrar_carga.Negativa, match="no se pudo abrir"):
        sembrar_carga.escribir_manifiesto(enlace, {"restaurantes": []})
    assert not (tmp_path / "otro.json").exists()
