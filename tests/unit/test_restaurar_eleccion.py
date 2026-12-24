"""T-4.50: qué archivo baja `scripts/restaurar.sh` de R2 (`deploy/README.md` §8.6, pasos 5 y 6).

Corre el guion de verdad con `rclone` de mentira; se detiene al abrir lo descargado (el `age` de
mentira no descifra), así que no toca ninguna base. El recorrido entero, con una llave y un
PostgreSQL, es `scripts/probar_restauracion.sh`.
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]
RESTAURAR = RAIZ / "scripts" / "restaurar.sh"

DE_LAS_03 = "2026-12-19T030015Z.dump.age"
DE_LAS_04 = "2026-12-19T040015Z.dump.age"
A_MANO_04 = "2026-12-19T044000Z.dump.age"  # hecho a mano después del de en punto
DE_LAS_05 = "2026-12-19T050015Z.dump.age"
RESPALDOS = ["2026-12-18T040000Z.dump.age", DE_LAS_03, DE_LAS_04, A_MANO_04, DE_LAS_05]
# Terminan en `.dump.age` o se parecen, y ordenan antes o después de los de verdad.
AJENOS = [
    "2026-12-19T04.dump.age",
    "2026-12-19T0400Z.dump.age",
    "2026-12-19T040000Z.dump.age.bak",
    "2026-12-19T999999Z-copia.dump.age",
    "2026-12-20Tnota.dump.age",
    "copia-2026-12-19T060000Z.dump.age",
    "zzz.dump.age",
]

RCLONE = """#!/bin/sh
case "$1" in
  lsf) cat "$LISTA" ;;
  copyto) for destino in "$@"; do :; done; printf 'cifrado' >"$destino" ;;
  *) exit 9 ;;
esac
"""


def _restaurar(tmp_path: Path, fecha: str) -> subprocess.CompletedProcess[str]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    for orden, cuerpo in (
        ("rclone", RCLONE),
        ("age", "#!/bin/sh\nexit 1\n"),
        ("psql", "#!/bin/sh\nexit 9\n"),
        ("pg_restore", "#!/bin/sh\nexit 9\n"),
    ):
        (bin_dir / orden).write_text(cuerpo)
        (bin_dir / orden).chmod(0o755)
    llave = tmp_path / "llave.txt"
    llave.write_text("AGE-SECRET-" + "KEY-1DEPRUEBA\n")  # de mitades: el escáner de secretos
    lista = tmp_path / "lista.txt"
    lista.write_text("\n".join([*AJENOS, *RESPALDOS, "subcarpeta/"]) + "\n")
    entorno = {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TMPDIR": str(tmp_path),
        "LISTA": str(lista),
        "R2_ENDPOINT": "https://invalido.example",
        "R2_ACCESS_KEY_ID": "x",
        "R2_SECRET_ACCESS_KEY": "x",
        "R2_BUCKET_PRIVADO": "cubo",
    }
    return subprocess.run(
        ["sh", str(RESTAURAR), fecha, "--entorno", "produccion", "--llave", str(llave),
         "--base", "carta_restauracion_prueba"],
        env=entorno,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )  # fmt: skip


@pytest.mark.parametrize(
    ("fecha", "esperado"),
    [
        ("2026-12-19T04", DE_LAS_04),  # el PRIMERO de esa hora, no el de a mano
        ("2026-12-19T03", DE_LAS_03),
        ("2026-12-19", DE_LAS_05),  # con sólo el día, el último
        ("ultimo", DE_LAS_05),
    ],
)
def test_elige_el_respaldo(tmp_path: Path, fecha: str, esperado: str) -> None:
    resultado = _restaurar(tmp_path, fecha)
    assert re.findall(r"bajando (\S+) de", resultado.stdout) == [esperado], resultado.stderr
    assert resultado.returncode == 4  # ahí se detiene: el `age` de mentira no abre nada


@pytest.mark.parametrize("fecha", ["2026-12-19T06", "2026-12-20"])
def test_un_nombre_ajeno_no_hace_las_veces_de_respaldo(tmp_path: Path, fecha: str) -> None:
    resultado = _restaurar(tmp_path, fecha)
    assert resultado.returncode == 4
    assert f"no hay respaldo de '{fecha}'" in resultado.stderr
    assert "bajando" not in resultado.stdout
