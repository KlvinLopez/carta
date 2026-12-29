"""El usuario de sólo lectura no ve secretos ni sus huellas (03 §6, `scripts/usuarios_bd.sql`).

El `SELECT` general le da toda tabla nueva entera: una con un secreto o una huella necesita su bloque, y olvidarlo
no falla en ningún otro sitio (pasó con `pase_aparato`, T-4.64, y con `suscripcion_aviso`, T-4.59).
"""

import re
from pathlib import Path

import pytest

from app.db.models import Base

GUION = (Path(__file__).resolve().parents[2] / "scripts" / "usuarios_bd.sql").read_text(
    encoding="utf-8"
)
# Lo que nunca se lee: la huella de un secreto, un código, una IP o una red, y lo que un navegador da para que
# se le escriba (T-4.59), que se guarda en claro porque sin eso no se le puede escribir.
_SECRETA = re.compile(r".*_hash|(.*_)?huella(_.*)?|destino|p256dh|auth")
# Las que sí se leen, con su porqué.
SE_LEEN = {
    # Va con la llave de Carta, y la dirección de la que sale está al lado, en `restaurante.email`.
    ("restaurante", "correo_comprobado_huella"),
    # La de un texto público: con ella se comprueba qué términos aceptó (T-4.116).
    ("aceptacion_terminos", "huella"),
}
CON_HUELLA = {
    nombre: secretas
    for nombre, tabla in Base.metadata.tables.items()
    if (
        secretas := {
            c.name
            for c in tabla.columns
            if _SECRETA.fullmatch(c.name) and (nombre, c.name) not in SE_LEEN
        }
    )
}


def _columnas_que_lee(tabla: str) -> set[str]:
    """Las columnas del `GRANT` de esa tabla al lector, tras quitarle el `SELECT` general."""
    bloque = re.search(
        rf"to_regclass\('public\.{tabla}'\) IS NOT NULL THEN\s+"
        rf"REVOKE SELECT ON public\.{tabla} FROM carta_lector;\s+"
        rf"GRANT SELECT \(([^)]*)\)\s+ON public\.{tabla} TO carta_lector;\s+END IF;",
        GUION,
    )
    assert bloque is not None, f"{tabla} tiene {sorted(CON_HUELLA.get(tabla, ()))} y no su bloque"
    return {c.strip() for c in bloque.group(1).split(",")}


def test_el_lector_no_lee_a_donde_se_le_escribe_a_un_aparato() -> None:
    """T-4.70: con la dirección, sus dos llaves y la de Carta se le manda un aviso a ese aparato."""
    lee = _columnas_que_lee("suscripcion_personal")
    assert lee == {"id", "restaurante_id", "aparato_id", "creada_en", "confirmada_hasta"}


def test_se_reconocen_las_tablas_con_huella() -> None:
    assert {"personal_restaurante", "aparato_personal", "llave_mesa"} <= CON_HUELLA.keys()
    assert CON_HUELLA["comprobacion_correo"] == {"huella", "huella_buzon"}
    assert {"destino", "p256dh", "auth", "destino_huella"} <= CON_HUELLA["suscripcion_aviso"]


def test_las_que_si_se_leen_todavia_existen() -> None:
    for tabla, columna in SE_LEEN:
        assert columna in Base.metadata.tables[tabla].columns


@pytest.mark.parametrize("tabla", sorted(CON_HUELLA))
def test_el_lector_no_lee_huellas(tabla: str) -> None:
    lee = _columnas_que_lee(tabla)
    assert not lee & CON_HUELLA[tabla]
    assert lee <= {c.name for c in Base.metadata.tables[tabla].columns}, "columna que no existe"
