"""La guía para recuperar producción (`deploy/README.md` §8, T-4.37) se lee una sola vez, con prisa:
una sección que ya no existe, un botón o un mensaje que cambió de texto detiene a quien la sigue. Estas
pruebas la atan a lo que cita."""

import re
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]
GUIA = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
CITAN = [
    "scripts/restaurar.sh",
    "scripts/probar_restauracion.sh",
    "scripts/dia_perdido.py",
    "deploy/recuperacion/que_se_perdio.sql",
    "deploy/recuperacion/carta_de_antes.sql",
    "deploy/railway/README.md",
    "docs/plan/05_Operacion.md",
    "docs/plan/perf/restauraciones.md",
]


def _secciones() -> dict[str, str]:
    """`8.6` → su texto, y `8` → el de toda la recuperación."""
    recuperacion = GUIA[GUIA.index("\n## 8. ") :]
    trozos = re.split(r"^### (8\.\d+) ", recuperacion, flags=re.MULTILINE)
    return {"8": recuperacion} | dict(zip(trozos[1::2], trozos[2::2], strict=True))


SECCIONES = _secciones()


def _normal(texto: str) -> str:
    return re.sub(r"\s+", " ", texto)


@pytest.mark.parametrize("ruta", CITAN)
def test_las_secciones_que_citan_los_demas_existen(ruta: str) -> None:
    texto = (RAIZ / ruta).read_text(encoding="utf-8")
    citadas = set(re.findall(r"§(8(?:\.\d+)?)", texto)) if "deploy/README.md" in texto else set()
    if ruta == "docs/plan/05_Operacion.md":  # ahí «§8» a secas es la suya o la de otro documento
        citadas.discard("8")
    assert citadas <= SECCIONES.keys(), citadas - SECCIONES.keys()


def test_los_pasos_que_la_guia_cita_existen() -> None:
    pasos = {
        numero: {int(n) for n in re.findall(r"^(\d+)\. ", texto, flags=re.MULTILINE)}
        for numero, texto in SECCIONES.items()
    }
    todo = SECCIONES["8"].replace("*", "")
    citas = re.findall(r"(8\.\d+), pasos? (\d+)", todo)
    citas += [(s, n) for n, s in re.findall(r"pasos? (\d+)(?: a \d+)? de (8\.\d+)", todo)]
    assert len(citas) >= 7
    assert [c for c in citas if int(c[1]) not in pasos[c[0]]] == []
    sueltas = set(re.findall(r"\b(8\.\d+)\b", SECCIONES["8"]))
    assert sueltas <= SECCIONES.keys()


def test_los_textos_de_la_aplicacion_son_los_de_hoy() -> None:
    fuentes = _normal(
        " ".join(
            a.read_text(encoding="utf-8")
            for a in (RAIZ / "frontend" / "src").rglob("*.ts*")
            if ".test." not in a.name and "mocks" not in a.parts
        )
    )
    citados = set(re.findall(r"«([^»]+)»", SECCIONES["8.9"]))
    assert len(citados) >= 9
    assert {c for c in citados if c not in fuentes} == set()


def test_los_mensajes_de_restaurar_son_los_de_hoy() -> None:
    guion = (RAIZ / "scripts" / "restaurar.sh").read_text(encoding="utf-8")
    tabla = re.findall(r"^\s+\| «([^»]+)» \|", SECCIONES["8.6"], flags=re.MULTILINE)
    assert len(tabla) == 8
    for mensaje in tabla:
        fijo = re.split(r" r2:| '…'", mensaje)[0]
        assert fijo in guion, mensaje


def test_ninguna_orden_restaura_en_una_base_que_las_pruebas_vacien() -> None:
    """Las pruebas VACÍAN toda base que lleve `test`: la que va a servir producción nunca lo lleva."""
    bases = re.findall(r"BASE ?= ?\"?(\S+?)[\"$]", SECCIONES["8.6"])
    assert bases and all(b.startswith("carta_restauracion_") for b in bases)
    assert "carta_test" not in SECCIONES["8"]


def test_las_ordenes_de_psql_apuntan_a_guiones_que_existen() -> None:
    ordenes = re.findall(r"-w /repo/(\S+) carta-respaldo psql .*-f (\S+)", SECCIONES["8"])
    assert sorted(guion for _, guion in ordenes) == [
        "carta_de_antes.sql",
        "que_se_perdio.sql",
        "v0.1.0.sql",
    ]
    for carpeta, guion in ordenes:
        assert (RAIZ / carpeta / guion).is_file(), guion
