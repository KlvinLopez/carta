"""T-4.108: dónde vive un dato de una persona, buscado en el esquema y no de memoria.

Una tabla o una columna nueva falla aquí hasta que alguien decide qué se hace con ella
(`tests/datos_personales_pruebas.py`), y la lista se compara con lo que el servicio quita de verdad.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import Enum, String, Table, Text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.models import Base
from app.services import derechos
from app.services.derechos import Clase, Numero
from tests.datos_personales_pruebas import (
    DE_PASO,
    PERSONAS,
    QUIEN_LO_HIZO,
    SE_BORRA,
    SE_QUEDA,
    SE_QUITA,
)
from tests.derechos_pruebas import (
    abrir_mesa,
    cambios,
    ejecutar,
    escena,
    foto,
    hace,
    llenar_lo_de_todos,
    pagar_y_liberar,
    sentar,
)

RAIZ = Path(__file__).resolve().parents[2]


def _admite_texto(tabla: Table) -> set[str]:
    return {
        c.name
        for c in tabla.columns
        if isinstance(c.type, String | Text | JSONB | ARRAY) and not isinstance(c.type, Enum)
    }


def _apunta_a_una_persona(tabla: Table) -> bool:
    """Las llaves compuestas llevan también `restaurante_id` o `sesion_id`: cuenta la que va a su `id`."""
    return any(f.target_fullname in {f"{p}.id" for p in PERSONAS} for f in tabla.foreign_keys)


def _las_que_se_quedan() -> set[str]:
    return {
        f"{tabla}.{columna}"
        for tabla, grupos in SE_QUEDA.items()
        for columnas in grupos
        for columna in columnas.split()
    }


@pytest.mark.ac("AC-48.2", "AC-48.5")
def test_toda_columna_que_puede_decir_quien_es_esta_clasificada() -> None:
    por_clasificar = {
        f"{t.name}.{c}"
        for t in Base.metadata.sorted_tables
        if t.name not in SE_BORRA
        for c in ({c.name for c in t.columns} if t.name in PERSONAS else _admite_texto(t))
    }
    quedan = _las_que_se_quedan()
    assert not quedan & SE_QUITA.keys(), "o se quita o se queda"
    # Las que se quitan sin ser texto ni de una tabla de personas (`correo_comprobado_usuario_id`).
    otras = {c for c in SE_QUITA if c not in por_clasificar}
    todas = {f"{t.name}.{c.name}" for t in Base.metadata.sorted_tables for c in t.columns}
    assert otras <= todas and DE_PASO <= todas
    assert (quedan | (SE_QUITA.keys() - otras) | (DE_PASO & por_clasificar)) == por_clasificar


@pytest.mark.ac("AC-48.2", "AC-48.5")
def test_toda_tabla_que_apunta_a_una_persona_esta_clasificada() -> None:
    apuntan = {t.name for t in Base.metadata.sorted_tables if _apunta_a_una_persona(t)}
    assert not QUIEN_LO_HIZO.keys() & SE_BORRA.keys()
    # Sin llave foránea: el id va dentro de un texto (`clave_idempotencia.ambito`).
    assert SE_BORRA.keys() - apuntan == {"clave_idempotencia"}
    assert QUIEN_LO_HIZO.keys() | (SE_BORRA.keys() & apuntan) == apuntan


@pytest.mark.ac("AC-48.2", "AC-48.5")
async def test_lo_que_se_quita_es_lo_que_dice_la_lista(motor_pruebas: AsyncEngine) -> None:
    """Las tres clases de persona con **todo** lleno; se quitan las tres y se mira qué cambió."""
    async with escena(motor_pruebas) as e:
        async with e.fabrica() as s:
            mesa = await abrir_mesa(s, e.local, hace(1))
            v = await sentar(s, e.local, mesa, "Ana", ("sin cacahuate",), llego=hace(1))
            await pagar_y_liberar(s, mesa)
            await llenar_lo_de_todos(s, e.local, v)
            await ejecutar(
                s,
                "UPDATE personal_restaurante SET activo = false, intentos_fallidos = 2 WHERE id = :p",
                p=e.local.persona_id,
            )
            await ejecutar(s, "UPDATE restaurante SET activo = false WHERE id = :r", r=e.local.id)
            await s.commit()
            antes = await foto(s)
        for clase, quien in (
            (Clase.comensal, v.miembro_id),
            (Clase.personal, e.local.persona_id),
            (Clase.dueno, e.local.dueno_id),
        ):
            async with e.fabrica() as s:
                await derechos.quitar(s, Numero(clase, quien), hoy=datetime.now(UTC).date())
        async with e.fabrica() as s:
            que = cambios(antes, await foto(s))
    borradas = {tabla for (tabla, _), v in que.items() if v == "borrada"}
    cambiadas = {
        f"{tabla}.{columna}"
        for (tabla, _), v in que.items()
        if isinstance(v, dict)
        for columna in v
    }
    assert borradas == SE_BORRA.keys()
    assert cambiadas - DE_PASO == SE_QUITA.keys()


def test_la_lista_esta_en_el_plan() -> None:
    """03 §5.2 dice qué se quita y qué se borra: que no se quede atrás."""
    plan = (RAIZ / "docs" / "plan" / "03_Datos_v1.md").read_text("utf-8")
    seccion = plan.split("### 5.2 ", 1)[1].split("\n---\n", 1)[0]
    quita, borra = seccion.split("**La fila se borra**", 1)
    assert set(re.findall(r"`(\w+\.\w+)`", quita.split("**Se quita**", 1)[1])) == SE_QUITA.keys()
    assert set(re.findall(r"^\| `(\w+)`", borra, re.M)) == SE_BORRA.keys()
