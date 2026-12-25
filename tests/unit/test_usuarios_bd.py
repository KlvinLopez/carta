"""El usuario de sólo lectura no ve huellas de secretos (03 §6, `scripts/usuarios_bd.sql`).

El `SELECT` general le da toda tabla nueva entera: una con una columna de huella necesita su bloque, y olvidarlo
no falla en ningún otro sitio (pasó con `pase_aparato`, T-4.64).
"""

import re
from pathlib import Path

import pytest

from app.db.models import Base

GUION = (Path(__file__).resolve().parents[2] / "scripts" / "usuarios_bd.sql").read_text(
    encoding="utf-8"
)
# Lo que nunca se lee: la huella de un secreto, un código, una IP o una red.
CON_HUELLA = {
    nombre: {c.name for c in tabla.columns if c.name.endswith("_hash")}
    for nombre, tabla in Base.metadata.tables.items()
    if any(c.name.endswith("_hash") for c in tabla.columns)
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


@pytest.mark.parametrize("tabla", sorted(CON_HUELLA))
def test_el_lector_no_lee_huellas(tabla: str) -> None:
    lee = _columnas_que_lee(tabla)
    assert not lee & CON_HUELLA[tabla]
    assert lee <= {c.name for c in Base.metadata.tables[tabla].columns}, "columna que no existe"
