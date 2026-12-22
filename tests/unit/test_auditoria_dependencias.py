"""Las excepciones de `pip-audit` en la CI: una por aviso, con motivo y con caducidad (05 §6).

Una excepción sólo vale mientras el aviso no tiene versión corregida y Carta no usa lo que
falla. Aquí se comprueban las dos cosas: si la dependencia cambia de versión, o si alguien usa
la función afectada, la prueba falla hasta que se quite `--ignore-vuln` de `ci.yml`.
"""

from __future__ import annotations

import re
import tomllib
from dataclasses import dataclass
from pathlib import Path

import pytest
import yaml

RAIZ = Path(__file__).resolve().parents[2]
CI = RAIZ / ".github" / "workflows" / "ci.yml"
CERRADO = RAIZ / "uv.lock"
CODIGO = ("app", "scripts", "migrations")


@dataclass(frozen=True)
class Excepcion:
    paquete: str
    version: str  # la afectada: con cualquier otra, la excepción sobra
    prohibido: str  # lo que Carta no puede usar mientras la excepción exista


# Decisión D15 de Calvin (22 de diciembre de 2026): el arreglo irá en Pillow 13.1.0.
EXCEPCIONES = {
    "GHSA-rr9w-vmjp-9cg9": Excepcion("pillow", "13.0.0", r"ImageMath|_imagingmath"),
}


def _comando_de_auditoria() -> str:
    trabajos = yaml.safe_load(CI.read_text(encoding="utf-8"))["jobs"]
    comandos = [
        paso["run"]
        for trabajo in trabajos.values()
        for paso in trabajo["steps"]
        if "pip-audit " in paso.get("run", "")
    ]
    assert len(comandos) == 1, "se esperaba un solo paso con pip-audit en ci.yml"
    return comandos[0]


def test_la_ci_ignora_solo_los_avisos_con_excepcion_escrita() -> None:
    comando = _comando_de_auditoria()
    ignorados = re.findall(r"--ignore-vuln[= ]+(\S+)", comando)
    assert comando.count("--ignore-vuln") == len(ignorados)
    assert sorted(ignorados) == sorted(EXCEPCIONES)
    assert "--strict" in comando


@pytest.mark.parametrize("aviso", EXCEPCIONES)
def test_la_excepcion_caduca_al_cambiar_de_version(aviso: str) -> None:
    excepcion = EXCEPCIONES[aviso]
    paquetes = tomllib.loads(CERRADO.read_text(encoding="utf-8"))["package"]
    versiones = [p["version"] for p in paquetes if p["name"] == excepcion.paquete]
    assert versiones == [excepcion.version], (
        f"{excepcion.paquete} ya no está en {excepcion.version}: quita `--ignore-vuln {aviso}` de "
        "ci.yml y su fila de EXCEPCIONES (05 §6)"
    )


@pytest.mark.parametrize("aviso", EXCEPCIONES)
def test_carta_no_usa_lo_que_falla(aviso: str) -> None:
    patron = re.compile(EXCEPCIONES[aviso].prohibido)
    archivos = [a for carpeta in CODIGO for a in (RAIZ / carpeta).rglob("*.py")]
    assert archivos
    usos = [
        str(a.relative_to(RAIZ)) for a in archivos if patron.search(a.read_text(encoding="utf-8"))
    ]
    assert not usos, f"con {aviso} sin arreglar no se puede usar {patron.pattern}: {usos}"
