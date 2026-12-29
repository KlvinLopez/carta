"""T-4.133: el 503 `SERVICIO_OCUPADO` se construye en un solo sitio.

Dice «no se hizo, espera y repite», y sólo sirve si trae cuánto esperar.
`app.core.errores.servicio_ocupado` lo arma siempre con `Retry-After`; aquí se comprueba que nadie más
en `app/` escribe el código. Se mira el árbol sintáctico y no el texto: los docstrings y las
descripciones del contrato lo nombran. Un valor que sea exactamente el código, esté donde esté (un
argumento, uno con nombre o una variable), es alguien armándolo a mano.
"""

from __future__ import annotations

import ast
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"
SU_SITIO = "core/errores.py"
CODIGO = "SERVICIO_OCUPADO"


def _lo_escriben(carpeta: Path) -> list[str]:
    hallados = []
    for archivo in sorted(carpeta.rglob("*.py")):
        relativo = archivo.relative_to(carpeta).as_posix()
        if relativo == SU_SITIO:
            continue
        arbol = ast.parse(archivo.read_text(encoding="utf-8"))
        hallados += [
            f"{relativo}:{nodo.lineno}"
            for nodo in ast.walk(arbol)
            if isinstance(nodo, ast.Constant) and nodo.value == CODIGO
        ]
    return hallados


def test_en_app_el_codigo_solo_se_escribe_en_su_sitio() -> None:
    assert _lo_escriben(APP) == [], f"usa `servicio_ocupado` de `app/{SU_SITIO}`"


def test_el_control_ve_el_error_lanzado_a_mano(tmp_path: Path) -> None:
    """Sin esto, una búsqueda que no encuentra nada también estaría en verde."""
    archivos = {
        SU_SITIO: f'raise ErrorCarta("{CODIGO}", "m", 503)\n',  # su sitio: no cuenta
        "services/a_mano.py": f'raise ErrorCarta("{CODIGO}", "m", 503)\n',
        "services/con_nombre.py": f'raise ErrorCarta(codigo="{CODIGO}", mensaje="m", http=503)\n',
        "services/en_variable.py": f'CUAL = "{CODIGO}"\n\nraise ErrorCarta(CUAL, "m", 503)\n',
        "api/solo_lo_nombra.py": f'"""503 `{CODIGO}`."""\n\nDICE = "`{CODIGO}`: hay cola."\n',
    }
    for nombre, texto in archivos.items():
        (tmp_path / nombre).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / nombre).write_text(texto, encoding="utf-8")
    assert _lo_escriben(tmp_path) == [
        "services/a_mano.py:1",
        "services/con_nombre.py:1",
        "services/en_variable.py:1",
    ]


def test_lo_que_construye_siempre_dice_cuanto_esperar() -> None:
    from app.core.errores import servicio_ocupado

    error = servicio_ocupado("Hay cola.", 7)
    assert (error.codigo, error.mensaje, error.http) == (CODIGO, "Hay cola.", 503)
    assert error.cabeceras == {"Retry-After": "7"}
    assert error.detalles == {}
