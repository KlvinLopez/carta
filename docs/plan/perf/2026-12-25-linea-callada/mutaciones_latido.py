"""Rompe el plazo del latido (`app/services/avisos.py`, T-4.89) de una forma cada vez, en copias, y
anota cuántas pruebas de `tests/unit/test_latido_con_plazo.py` lo notan.

    uv run python docs/plan/perf/2026-12-25-linea-callada/mutaciones_latido.py \
        > docs/plan/perf/2026-12-25-linea-callada/salidas/mutaciones-latido.tsv   (≈ 50 s)

Sale con 1 si alguna no la nota nadie, si su texto ya no está o si sin romper nada algo falla."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[4]
PRUEBA = "tests/unit/test_latido_con_plazo.py"
AVISOS = "app/services/avisos.py"
CANAL = "frontend/src/compartido/eventos/canal.ts"
MUCHOS = "frontend/src/compartido/eventos/muchos-telefonos.test.ts"
ESPERA = "        await asyncio.wait({lectura}, timeout=min(PLAZO_LECTURA_LATIDO_S, le_queda))\n"
SE_ACABA = (
    "                if le_queda < PLAZO_LECTURA_LATIDO_S:\n                    return None\n"
)

# Las cuatro que pidió la maestra B van primero.
MUTACIONES: list[tuple[str, ...]] = [
    ("sin plazo", AVISOS, "timeout=min(PLAZO_LECTURA_LATIDO_S, le_queda))", "timeout=None)"),
    ("un plazo de 20 s", AVISOS, "PLAZO_LECTURA_LATIDO_S = 5.0", "PLAZO_LECTURA_LATIDO_S = 20.0"),
    (
        "al vencer cancela la lectura, y con ella la de quien esperaba la misma",
        AVISOS,
        ESPERA,
        f"{ESPERA}        if not lectura.done():\n            lectura.cancel()\n",
    ),
    (
        "un latido a tiempo sale sin versión",
        AVISOS,
        "                etag = lectura.result()\n",
        "                lectura.result()\n                etag = None\n",
    ),
    (
        "el latido siguiente suelta la lectura colgada y pide otra",
        AVISOS,
        "not self._lectura.done():\n            return self._lectura\n",
        "not self._lectura.done():\n            self._lectura.cancel()\n",
    ),
    (
        "al irse la línea su lectura se queda",
        AVISOS,
        "        if not self.cerrada and self._lectura is not None:\n"
        "            self._lectura.cancel()\n",
        "",
    ),
    (
        "una lectura que falla tarde sale como excepción sin recoger",
        AVISOS,
        "        self._lectura.add_done_callback(self._al_acabar_la_lectura)\n",
        "",
    ),
    (
        "lo que la lectura diga tarde de quien ya no vale se tira",
        AVISOS,
        "            self.terminar(error.motivo)\n",
        "            pass\n",
    ),
    (
        "una lectura que falla tarde por la base manda `fin`",
        AVISOS,
        "isinstance(error := lectura.exception(), SinAcceso):\n"
        "            self.terminar(error.motivo)",
        "(error := lectura.exception()):\n"
        '            self.terminar(getattr(error, "motivo", "retirado"))',
    ),
    (
        "una línea cerrada se despierta con su última lectura",
        AVISOS,
        "        if self.cerrada:\n            return\n        self._fin = motivo\n",
        "        self._fin = motivo\n",
    ),
    (
        "la lectura de antes de un `cambio` da su versión",
        AVISOS,
        "return self._cambios != self._cambios_al_leer",
        "return False",
    ),
    (
        "cerrar dos veces cancela dos veces",
        AVISOS,
        "        if not self.cerrada and self._lectura is not None:\n",
        "        if self._lectura is not None:\n",
    ),
    (
        "al irse el teléfono, la cancelación de su lectura revienta el flujo",
        AVISOS,
        "        if linea.cerrada:  # el teléfono se fue y su lectura se canceló: este latido no sale\n"
        '            return Latido(evento="latido", etag=None)\n',
        "",
    ),
    (
        "un renglón de registro por latido",
        AVISOS,
        "        if self._turno is None:\n            self._escribir()\n",
        "        if True:\n            self._escribir()\n",
    ),
    (
        "el último grupo del registro se pierde",
        AVISOS,
        "        self._turno = None\n        if self._cuenta:\n            self._escribir()\n"
        "            self._esperar_turno()\n",
        "        self._turno = None\n        self._cuenta.clear()\n",
    ),
    (
        "al apagarse el worker, el grupo pendiente se pierde",
        AVISOS,
        "        self.sin_version.detener()\n",
        "",
    ),
    (
        "si la base falla dentro del plazo, el latido repite la versión de antes",
        AVISOS,
        "            sin_version.anotar(type(error).__name__)\n",
        "            sin_version.anotar(type(error).__name__)\n"
        "            etag = linea.ultimo_etag\n",
    ),
    (
        "la ventana de reconexión cambia y la simulación no se entera",
        AVISOS,
        "COSTO_APERTURA_S = 0.010",
        "COSTO_APERTURA_S = 0.020",
    ),
    (
        "el renglón de todos lleva la petición de quien arrancó el turno",
        AVISOS,
        "REGISTRO_LATIDOS_S, self._al_llegar_el_turno, context=contextvars.Context()",
        "REGISTRO_LATIDOS_S, self._al_llegar_el_turno",
    ),
    (
        "el registro no dice por qué",
        AVISOS,
        "sin_version.anotar(type(error).__name__)",
        'sin_version.anotar("error")',
    ),
    (
        "quien ya no vale recibe un latido en vez de `fin`",
        AVISOS,
        # Los dos sitios que lo dicen: la espera del latido y el final de la lectura.
        '            return Fin(evento="fin", motivo=sin_acceso.motivo)\n',
        "            etag = str(sin_acceso.motivo)\n",
        "            self.terminar(error.motivo)\n",
        "            pass\n",
    ),
    (
        "un `fin` que llegó durante la espera deja salir antes el latido",
        AVISOS,
        "if linea.tomar_fin() is None and not linea.cerrada:",
        "if not linea.cerrada:",
    ),
    (
        "el latido espera sus 5 s aunque la línea se acabe antes",
        AVISOS,
        "timeout=min(PLAZO_LECTURA_LATIDO_S, le_queda))",
        "timeout=PLAZO_LECTURA_LATIDO_S)",
    ),
    (
        "en los últimos 15 s de la línea el latido ya no vence",
        AVISOS,
        "timeout=min(PLAZO_LECTURA_LATIDO_S, le_queda))",
        "timeout=le_queda if le_queda < 15 else PLAZO_LECTURA_LATIDO_S)",
        "if le_queda < PLAZO_LECTURA_LATIDO_S:",
        "if le_queda < 15:",
    ),
    (
        "al acabarse la línea sale un latido sin versión",
        AVISOS,
        SE_ACABA,
        SE_ACABA.replace("None", 'Latido(evento="latido", etag=None)'),
    ),
    ("al acabarse la línea se anota que la base no contesta", AVISOS, SE_ACABA, ""),
    (
        "al acabarse la línea se tira el latido que sí llegó a tiempo",
        AVISOS,
        SE_ACABA,
        "",
        "        sin_version = linea.canal.registro.sin_version\n",
        "        sin_version = linea.canal.registro.sin_version\n"
        "        if le_queda < PLAZO_LECTURA_LATIDO_S:\n            return None\n",
    ),
    (
        "al acabarse la línea se pierde lo que llegó mientras tanto",
        AVISOS,
        "                    continue  # lo que haya llegado mientras tanto, y el cierre\n",
        "                    return\n",
    ),
    (
        "el servidor late cada 30 s",
        "app/core/config.py",
        "LATIDO_ADR_S = 25.0",
        "LATIDO_ADR_S = 30.0",
        "LINEA_LATIDO_S: float = Field(LATIDO_ADR_S, ge=1, le=25)",
        "LINEA_LATIDO_S: float = Field(LATIDO_ADR_S, ge=1, le=30)",
    ),
    ("el teléfono se cansa a los 35 s", CANAL, "SILENCIO_MS = 40_000", "SILENCIO_MS = 35_000"),
]


def correr(copia: Path) -> tuple[int, list[str]]:
    """Cuántas pruebas corrieron y cuáles fallaron."""
    r = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-rf", PRUEBA],
        cwd=copia,
        env={**os.environ, "PYTHONPATH": str(copia), "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True,
        text=True,
        timeout=120,
    )
    cuentas = re.findall(r"(\d+) (?:passed|failed)", r.stdout.splitlines()[-1] if r.stdout else "")
    return sum(map(int, cuentas)), re.findall(r"^FAILED \S+::(\w+)", r.stdout, re.M)


def probar(mutacion: tuple[str, ...] | None) -> tuple[int, list[str]] | None:
    with tempfile.TemporaryDirectory(prefix="carta-latido-") as d:
        copia = Path(d)
        for carpeta in ("app", "tests"):
            sin_cache = shutil.ignore_patterns("__pycache__")
            shutil.copytree(RAIZ / carpeta, copia / carpeta, ignore=sin_cache)
        shutil.copy(RAIZ / "pyproject.toml", copia)
        (copia / CANAL).parent.mkdir(parents=True)
        for archivo in (CANAL, MUCHOS):  # las pruebas leen sus números
            shutil.copy(RAIZ / archivo, copia / archivo)
        if mutacion is not None:
            _, archivo, *pares = mutacion
            texto = (copia / archivo).read_text(encoding="utf-8")
            for de, a in zip(pares[::2], pares[1::2], strict=True):
                if texto.count(de) != 1:
                    return None
                texto = texto.replace(de, a)
            (copia / archivo).write_text(texto, encoding="utf-8")
        return correr(copia)


def main() -> int:
    sana = probar(None)
    if sana is None or sana[0] == 0 or sana[1]:
        print(f"Sin romper nada no pasan todas: {sana}", file=sys.stderr)
        return 1
    with ThreadPoolExecutor(3) as hilos:
        filas = list(hilos.map(probar, MUTACIONES))
    mal = 0
    print("mutación\tpruebas en rojo\tla primera")
    for (nombre, *_), fila in zip(MUTACIONES, filas, strict=True):
        if fila is None:
            print(f"{nombre}\tsu texto ya no está\t")
        elif fila[0] != sana[0]:
            print(f"{nombre}\tno corrieron todas ({fila[0]} de {sana[0]})\t")
        else:
            print(f"{nombre}\t{len(fila[1])}\t{fila[1][0] if fila[1] else ''}")
        mal += fila is None or fila[0] != sana[0] or not fila[1]
    if mal:
        print(f"{mal} mutación(es) sin quien las note.", file=sys.stderr)
    return 1 if mal else 0


if __name__ == "__main__":
    raise SystemExit(main())
