"""Escaneo de secretos (T-4.10): busca llaves en el árbol y en el historial de git, sin subir nada.

    uv run --no-project --with detect-secrets==1.5.0 python scripts/escanear_secretos.py arbol
    uv run --no-project --with detect-secrets==1.5.0 python scripts/escanear_secretos.py historial
    uv run --no-project --with detect-secrets==1.5.0 python scripts/escanear_secretos.py autoprueba

- `arbol`: cada archivo versionado de HEAD, línea por línea.
- `historial`: las líneas **añadidas** de `git log --all -p` (lo que alguna vez entró).
- `autoprueba`: arma en un directorio temporal, fuera del repositorio, una llave falsa con
  forma real a partir de dos mitades y exige que el escáner la encuentre. La cadena completa
  nunca aparece en el código ni en el historial: el propio escaneo la marcaría.

Corre local (detect-secrets de Yelp, Apache-2.0): ni el código ni los hallazgos salen de la
máquina. **Nunca imprime el valor**: sólo archivo, línea y tipo de detector. Sale con 1 si
hay un hallazgo fuera de `EXCEPCIONES`.
"""

from __future__ import annotations

import re
import subprocess
import sys
import tempfile
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

from detect_secrets.core.scan import scan_line
from detect_secrets.settings import transient_settings

RAIZ = Path(__file__).resolve().parents[1]

DETECTORES = [
    "AWSKeyDetector",
    "PrivateKeyDetector",
    "GitHubTokenDetector",
    "GitLabTokenDetector",
    "SlackDetector",
    "StripeDetector",
    "OpenAIDetector",
    "SendGridDetector",
    "TwilioKeyDetector",
    "MailchimpDetector",
    "NpmDetector",
    "DiscordBotTokenDetector",
]

# Formas que detect-secrets no trae y que Carta usa (llaves de Claude y llave privada de age).
EXTRAS = {
    "AnthropicKey": re.compile(r"sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,}"),
    # URL con contraseña hacia un host público (las de localhost, Compose y `.internal` son de
    # desarrollo y no cuentan).
    "UrlConClaveDeHostPublico": re.compile(
        r"\b[a-z][a-z0-9+.-]*://[^\s:@/]+:[^\s@/]{4,}@[\w.-]*"
        r"(?:rlwy\.net|railway\.app|neon\.tech|supabase\.co|amazonaws\.com)\b"
    ),
    "AgeSecretKey": re.compile(r"AGE-SECRET-KEY-1[A-Z0-9]{50,}"),
}

# Sólo los valores de ejemplo de las pruebas del cliente de Railway (decisión del plan, T-4.10).
# Nada más entra aquí: una excepción nueva es una decisión, no una comodidad.
EXCEPCIONES = {"tests/unit/test_railway.py"}

# Credenciales efímeras de la base de la CI, públicas a propósito (comentario en `ci.yml`).
EXCEPCIONES_CI = {".github/workflows/ci.yml"}

# Lo que no es texto o es una dependencia fijada por hash.
SIN_ESCANEAR = re.compile(r"(^|/)(uv\.lock|package-lock\.json)$|\.(png|jpe?g|webp|woff2?|pdf|ico)$")


def hallazgos_de(linea: str) -> list[str]:
    tipos = [s.type for s in scan_line(linea)]
    tipos += [nombre for nombre, patron in EXTRAS.items() if patron.search(linea)]
    return tipos


def lineas_del_arbol(raiz: Path) -> Iterator[tuple[str, int, str]]:
    salida = subprocess.run(
        ["git", "ls-files", "-z"], cwd=raiz, check=True, capture_output=True
    ).stdout
    for ruta in salida.decode().split("\0"):
        if not ruta or SIN_ESCANEAR.search(ruta):
            continue
        try:
            texto = (raiz / ruta).read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for numero, linea in enumerate(texto.splitlines(), start=1):
            yield ruta, numero, linea


def lineas_del_historial(raiz: Path) -> Iterator[tuple[str, int, str]]:
    proceso = subprocess.Popen(
        ["git", "log", "--all", "-p", "--no-color", "--no-ext-diff", "--format=commit %h"],
        cwd=raiz,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert proceso.stdout is not None
    ruta, commit = "", ""
    for linea in proceso.stdout:
        if linea.startswith("commit "):
            commit = linea.split()[1]
        elif linea.startswith("+++ b/"):
            ruta = linea[6:].rstrip("\n")
        elif (
            linea.startswith("+") and not linea.startswith("+++") and not SIN_ESCANEAR.search(ruta)
        ):
            yield ruta, 0, linea[1:].rstrip("\n") + f"\0{commit}"
    proceso.wait()


def escanear(origen: Iterator[tuple[str, int, str]]) -> tuple[Counter[str], int]:
    """Devuelve los hallazgos por «archivo [tipo]» y cuántos quedaron en excepciones."""
    encontrados: Counter[str] = Counter()
    exceptuados = 0
    with transient_settings({"plugins_used": [{"name": n} for n in DETECTORES]}):
        for ruta, numero, linea in origen:
            commit = ""
            if "\0" in linea:
                linea, commit = linea.split("\0")
            for tipo in hallazgos_de(linea):
                if ruta in EXCEPCIONES or ruta in EXCEPCIONES_CI:
                    exceptuados += 1
                    continue
                donde = f"{ruta}:{numero}" if numero else f"{ruta} (commit {commit})"
                encontrados[f"{donde} [{tipo}]"] += 1
    return encontrados, exceptuados


def autoprueba() -> int:
    # Dos mitades: la llave completa sólo existe en memoria y en un directorio temporal.
    mitad_a, mitad_b = "AKIA" + "QYLPMN5HFIQ", "R7XKQ2"
    with tempfile.TemporaryDirectory() as tmp:
        raiz = Path(tmp)
        subprocess.run(["git", "init", "-q"], cwd=raiz, check=True)
        (raiz / "falsa.py").write_text(f'AWS_KEY = "{mitad_a}{mitad_b}"\n', encoding="utf-8")
        subprocess.run(["git", "add", "falsa.py"], cwd=raiz, check=True)
        encontrados, _ = escanear(lineas_del_arbol(raiz))
    if not encontrados:
        print("AUTOPRUEBA FALLIDA: el escáner no encontró la llave falsa.", file=sys.stderr)
        return 1
    print("autoprueba ok: el escáner encuentra una llave con forma de AWS.")
    return 0


def main(argv: list[str]) -> int:
    modo = argv[1] if len(argv) > 1 else ""
    if modo == "autoprueba":
        return autoprueba()
    if modo not in {"arbol", "historial"}:
        print(__doc__, file=sys.stderr)
        return 2
    origen = lineas_del_arbol(RAIZ) if modo == "arbol" else lineas_del_historial(RAIZ)
    encontrados, exceptuados = escanear(origen)
    print(f"{modo}: {len(encontrados)} hallazgo(s), {exceptuados} en excepciones.")
    for clave in sorted(encontrados):
        print(f"  {clave}")
    return 1 if encontrados else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
