"""T-0.6: `deploy/respaldo/respaldar.sh` sin Docker, con `pg_dump`, `age` y `rclone` de mentira.

Los sustitutos (`tests/respaldo_pruebas.py`) registran su `argv` y producen los archivos que el
script espera. Así se comprueba el orden, los códigos de salida y que la contraseña nunca viaja
en la línea de comandos. La poda se prueba en `test_respaldo_poda.py`.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.respaldo_pruebas import (
    CLAVE_PUBLICA,
    ENTORNO_BASE,
    RESPALDAR,
    correr,
    preparar,
    registro,
)


@pytest.fixture
def entorno(tmp_path: Path) -> dict[str, str]:
    return preparar(tmp_path)


def test_respaldo_completo_en_orden_y_con_el_archivo_en_el_bucket(entorno: dict[str, str]) -> None:
    resultado = correr(entorno)
    assert resultado.returncode == 0, resultado.stderr
    ordenes = [linea.split(" ", 1)[0] for linea in registro(entorno)]
    assert ordenes == ["pg_dump", "age", "rclone", "rclone", "rclone"]
    lineas = registro(entorno)
    assert "--format=custom" in lineas[0] and "--no-password" in lineas[0]
    assert "--recipient " + CLAVE_PUBLICA in lineas[1]
    assert lineas[2].startswith("rclone copyto ") and lineas[2].endswith(".dump.age")
    assert lineas[3].startswith("rclone size --json r2:carta-privado/respaldos/staging/")
    assert lineas[3].split()[-1] == lineas[2].split()[-1]  # se mide el mismo objeto que se subió
    assert lineas[4] == (
        "rclone lsf --files-only --use-server-modtime --format tsp --separator ; "
        "--time-format unix r2:carta-privado/respaldos/staging"
    )
    subidos = list((Path(entorno["BUCKET"]) / "carta-privado" / "respaldos" / "staging").iterdir())
    assert len(subidos) == 1 and subidos[0].name.endswith(".dump.age")
    assert subidos[0].read_bytes().startswith(b"age-encryption.org/v1")
    assert "listo" in resultado.stdout


def test_la_contrasena_viaja_por_pgpassword_decodificada_y_nunca_en_argv(
    entorno: dict[str, str],
) -> None:
    assert correr(entorno).returncode == 0
    for linea in registro(entorno):
        assert "s%40cr3t" not in linea and "s@cr3t" not in linea and "postgres:5432" not in linea
    visto = Path(entorno["ENTORNO_VISTO"]).read_text(encoding="utf-8")
    assert "PGPASSWORD=s@cr3t:o " in visto  # %40 → @, %3A → :
    assert "PGHOST=postgres PGPORT=5432 PGUSER=carta PGDATABASE=carta_db PGSSLMODE=require" in visto


def test_una_arroba_sin_codificar_en_la_contrasena_no_parte_la_direccion(
    entorno: dict[str, str],
) -> None:
    """Se corta en la última `@`: antes, un trozo de la contraseña acababa de nombre del servidor."""
    url = ENTORNO_BASE["DATABASE_URL"].replace("s%40cr3t", "s@cr3t")
    resultado = correr({**entorno, "DATABASE_URL": url})
    assert resultado.returncode == 0, resultado.stderr
    visto = Path(entorno["ENTORNO_VISTO"]).read_text(encoding="utf-8")
    assert "PGPASSWORD=s@cr3t:o PGHOST=postgres PGPORT=5432 PGUSER=carta " in visto
    assert "cr3t" not in resultado.stdout + resultado.stderr


def test_respaldo_dias_cero_o_no_numerico_falla_antes_de_tocar_la_base(
    entorno: dict[str, str],
) -> None:
    for malo in ("0", "00", "abc", "-1", "7d"):  # vacío = 30 por defecto, como el brief
        resultado = correr({**entorno, "RESPALDO_DIAS": malo})
        assert resultado.returncode == 2, malo
        assert "RESPALDO_DIAS" in resultado.stderr
        assert registro(entorno) == []


@pytest.mark.parametrize(
    "variable", ["ENTORNO", "DATABASE_URL", "RESPALDO_CLAVE_AGE", "R2_BUCKET_PRIVADO"]
)
def test_sin_una_variable_obligatoria_sale_con_2(entorno: dict[str, str], variable: str) -> None:
    sin = {k: v for k, v in entorno.items() if k != variable}
    resultado = correr(sin)
    assert resultado.returncode == 2
    assert variable in resultado.stderr
    assert registro(entorno) == []


def test_entorno_solo_staging_o_produccion(entorno: dict[str, str]) -> None:
    resultado = correr({**entorno, "ENTORNO": "desarrollo"})
    assert resultado.returncode == 2
    assert "ENTORNO" in resultado.stderr
    assert registro(entorno) == []


def test_una_llave_privada_de_age_se_rechaza(entorno: dict[str, str]) -> None:
    resultado = correr({**entorno, "RESPALDO_CLAVE_AGE": "AGE-SECRET-KEY-1QQQQQ"})
    assert resultado.returncode == 2
    assert "PÚBLICA" in resultado.stderr
    assert registro(entorno) == []


def test_parametros_de_url_que_libpq_no_entiende_se_rechazan(entorno: dict[str, str]) -> None:
    url = ENTORNO_BASE["DATABASE_URL"].split("?")[0] + "?application_name=x"
    resultado = correr({**entorno, "DATABASE_URL": url})
    assert resultado.returncode == 2
    assert "libpq" in resultado.stderr


def test_si_pg_dump_falla_el_script_falla_sin_subir_nada(entorno: dict[str, str]) -> None:
    resultado = correr({**entorno, "PG_DUMP_FALLA": "1"})
    assert resultado.returncode != 0
    assert [linea.split(" ", 1)[0] for linea in registro(entorno)] == ["pg_dump"]
    assert not any((Path(entorno["BUCKET"])).rglob("*.age"))


@pytest.mark.parametrize("orden", ["pg_dump", "rclone copyto"])
def test_una_orden_colgada_se_corta_y_la_corrida_sale_en_rojo(
    entorno: dict[str, str], orden: str
) -> None:
    """Railway salta la corrida siguiente si la anterior sigue viva: ninguna puede colgarse."""
    resultado = correr({**entorno, "PLAZO_VENCE": orden})
    assert resultado.returncode != 0
    plazos = Path(entorno["PLAZOS"]).read_text(encoding="utf-8").splitlines()
    assert plazos[0].startswith("1800 pg_dump ")
    assert all(p.startswith("900 rclone ") for p in plazos[1:])
    assert not list(Path(entorno["BUCKET"]).rglob("*.dump.age"))


def test_si_no_se_puede_medir_lo_subido_se_queda_y_no_se_poda(entorno: dict[str, str]) -> None:
    """Sin saber el tamaño no se borra: S3 no deja objetos a medias y puede estar entero."""
    resultado = correr({**entorno, "PLAZO_VENCE": "rclone size"})
    assert resultado.returncode == 1
    assert "no pude comprobar el tamaño" in resultado.stderr
    assert len(list(Path(entorno["BUCKET"]).rglob("*.dump.age"))) == 1
    assert [linea.split()[1] for linea in registro(entorno)[2:]] == ["copyto"]


def test_un_tamano_que_no_se_entiende_tampoco_borra(entorno: dict[str, str]) -> None:
    """`rclone` contesta `-1` cuando no sabe cuánto mide: no es «llegó con otro tamaño»."""
    resultado = correr({**entorno, "TAMANO_REMOTO_FALSO": "-1"})
    assert resultado.returncode == 1
    assert "no entendí el tamaño" in resultado.stderr
    assert len(list(Path(entorno["BUCKET"]).rglob("*.dump.age"))) == 1
    assert [linea.split()[1] for linea in registro(entorno)[2:]] == ["copyto", "size"]


def test_rclone_sin_archivo_de_configuracion(entorno: dict[str, str]) -> None:
    texto = RESPALDAR.read_text(encoding="utf-8")
    assert "rclone.conf" not in texto.replace("sin rclone.conf", "")
    assert "RCLONE_CONFIG_R2_TYPE=s3" in texto
    assert json.dumps(ENTORNO_BASE)  # las credenciales de prueba no son reales
