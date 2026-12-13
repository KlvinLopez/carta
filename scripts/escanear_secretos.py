"""Escaneo de secretos (T-4.10): busca llaves en el árbol y en el historial de git, sin subir nada.

    uv run --locked python scripts/escanear_secretos.py arbol
    uv run --locked python scripts/escanear_secretos.py historial
    uv run --locked python scripts/escanear_secretos.py autoprueba

- `arbol`: cada archivo versionado de HEAD, línea por línea.
- `historial`: las líneas **añadidas** de todo `git log --all -p` (lo que alguna vez entró, aunque
  después se borrara). Un clon superficial no sirve: sale con 3 («historial incompleto»).
- `autoprueba`: arma en un directorio temporal, fuera del repositorio, un repositorio con una
  llave falsa añadida y borrada, una fusión y otra llave en el árbol, y exige que el escáner las
  encuentre. Ninguna cadena con forma de llave existe completa en el código ni en el historial
  de Carta: se arman de mitades en tiempo de ejecución.

Corre local (detect-secrets de Yelp, Apache-2.0, fijado en `uv.lock`): ni el código ni los
hallazgos salen de la máquina. **Nunca imprime el valor**: sólo archivo, línea, commit y tipo.
Sale con 0 limpio, 1 con algún hallazgo, 2 por uso incorrecto y 3 si el historial está
incompleto o git falla.

Límite conocido: un `.gitattributes` (`binary`, `-diff`) hace que git escriba «Binary files differ»
y el modo `historial` no vea las líneas; por eso, si alguno aparece en el historial, el modo
sale con 3 hasta que se amplíe el escáner.

No hay excepciones por archivo (una excepción por archivo deja pasar cualquier llave pegada ahí):
si un valor de ejemplo se confunde con una llave, se exceptúa por el SHA-256 del valor exacto en
`EXCEPCIONES_POR_VALOR`, con un comentario que diga qué es. Hoy no hay ninguna. El pragma
`# pragma: allowlist secret` de detect-secrets está desactivado a propósito.

Lo que el escáner NO puede ver por forma: tokens que son un UUID o una cadena hexadecimal sin
prefijo, y el PIN de un mesero. De eso se encarga el *secret scanning* con *push protection*
de GitHub, que activa Calvin en el panel (`docs/plan/seguridad/2026-12-13-lista-basica.md` §3).
"""

from __future__ import annotations

import hashlib
import io
import re
import subprocess
import sys
import tempfile
from collections.abc import Iterable, Iterator
from contextlib import AbstractContextManager, redirect_stderr, redirect_stdout
from pathlib import Path
from typing import NamedTuple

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

# Variables secretas de Carta (las de `.env.example` y `app/core/config.py` con forma de secreto;
# una prueba las ata) seguidas de `=` o `:` y un valor largo que no sea un marcador evidente.
NOMBRES_SECRETOS = (
    "SECRET_KEY",
    "SECRETO_DEL_BORDE",
    "SECRETO_DEL_BORDE_NUEVO",
    "ANTHROPIC_API_KEY",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "CLOUDFLARE_API_TOKEN",
    "RAILWAY_TOKEN",
    "RAILWAY_TOKEN_STAGING",
)
_ASIGNACION = re.compile(
    r"\b(?:" + "|".join(NOMBRES_SECRETOS) + r")\b[\"']?\s*[:=]\s*[\"']?([^\s\"',;#()]{20,})"
)
# Valores que se ven a la legua como marcadores y no como llaves (por el principio o por una
# palabra): los de `.env.example`, los de desarrollo y los centinelas de las pruebas.
_MARCADOR = re.compile(
    r"^(?:[$<{%]|\.\.\.|x{6,}|changeme|cambia|ejemplo|example|placeholder|tu[-_]|su[-_]|"
    r"secreto[-_]de[-_]|clave[-_]solo[-_]para|solo[-_]para[-_]desarrollo|id[-_]de[-_]|your[-_])"
    r"|centinela|change[-_]?(?:me|in)",
    re.IGNORECASE,
)

# Formas que detect-secrets no trae y que Carta usa. `valor` es el grupo 1 si existe.
EXTRAS: dict[str, re.Pattern[str]] = {
    "AnthropicKey": re.compile(r"sk-ant-[a-z]+\d{2}-[A-Za-z0-9_-]{20,}"),
    "AgeSecretKey": re.compile(r"AGE-SECRET-KEY-1[A-Z0-9]{50,}"),
    "GoogleApiKey": re.compile(r"AIza[0-9A-Za-z_-]{35}"),
    # URL con contraseña hacia un host público (las de localhost, Compose y `.internal` son de
    # desarrollo y no cuentan).
    "UrlConClaveDeHostPublico": re.compile(
        r"\b[a-z][a-z0-9+.-]*://[^\s:@/]+:[^\s@/]{4,}@[\w.-]*"
        r"(?:rlwy\.net|railway\.app|neon\.tech|supabase\.co|amazonaws\.com)\b"
    ),
}
ASIGNACION_SECRETA = "VariableSecretaConValor"

# SHA-256 de valores exactos que se confunden con una llave y no lo son (nunca el valor ni el
# archivo). Cada entrada lleva un comentario que dice qué es. Hoy: ninguna.
EXCEPCIONES_POR_VALOR: frozenset[str] = frozenset()

# Los dos lockfiles se escanean: una URL `resolved` con credenciales es una fuga clásica.
LECTURA_BINARIA = 8192  # el mismo criterio de git: un NUL en los primeros 8 KB es binario


class Linea(NamedTuple):
    ruta: str
    numero: int  # 0 si no se conoce
    texto: str
    commit: str  # "" en el árbol


class Hallazgo(NamedTuple):
    ruta: str
    numero: int
    commit: str
    tipo: str


def _hash(valor: str) -> str:
    return hashlib.sha256(valor.encode("utf-8", "replace")).hexdigest()


def _ajustes() -> AbstractContextManager[object]:
    """Ajustes de detect-secrets: los detectores de la lista y **ningún filtro**. Sin filtros no
    hay `# pragma: allowlist secret` que silencie una línea, ni heurísticas que descarten una
    llave por parecer un id."""
    return transient_settings(
        {"plugins_used": [{"name": n} for n in DETECTORES], "filters_used": []}
    )


def _tipos(texto: str) -> list[str]:
    """Como `tipos_de`, con los ajustes ya puestos (entrar a ellos por línea cuesta minutos)."""
    valores = [(str(s.type), str(s.secret_value)) for s in scan_line(texto)]
    for nombre, patron in EXTRAS.items():
        valores += [(nombre, encontrado.group(0)) for encontrado in patron.finditer(texto)]
    for encontrado in _ASIGNACION.finditer(texto):
        valor = encontrado.group(1)
        # Un valor seguido de `(` es una llamada (`secrets.token_urlsafe(48)`): código, no un literal.
        es_llamada = texto[encontrado.end(1) : encontrado.end(1) + 1] == "("
        if not es_llamada and not _MARCADOR.search(valor):
            valores.append((ASIGNACION_SECRETA, valor))
    return [tipo for tipo, valor in valores if _hash(valor) not in EXCEPCIONES_POR_VALOR]


def tipos_de(texto: str) -> list[str]:
    """Tipos de llave que aparecen en una línea (sin los valores)."""
    with _ajustes():
        return _tipos(texto)


def texto_si_no_es_binario(datos: bytes) -> str | None:
    """Decodifica por contenido, no por extensión; `None` sólo para un binario de verdad."""
    if datos.startswith((b"\xff\xfe", b"\xfe\xff")):
        return datos.decode("utf-16", errors="replace")
    if b"\0" in datos[:LECTURA_BINARIA]:
        return None
    return datos.decode("utf-8", errors="replace")


def lineas_del_arbol(raiz: Path) -> Iterator[Linea]:
    salida = subprocess.run(
        ["git", "-c", "core.quotePath=false", "ls-files", "-z"],
        cwd=raiz,
        check=True,
        capture_output=True,
    ).stdout
    for ruta in salida.decode("utf-8", "replace").split("\0"):
        if not ruta:
            continue
        try:
            datos = (raiz / ruta).read_bytes()
        except OSError:
            continue
        texto = texto_si_no_es_binario(datos)
        if texto is None:
            continue
        for numero, linea in enumerate(texto.splitlines(), start=1):
            yield Linea(ruta, numero, linea, "")


_TROZO = re.compile(r"^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_MARCA_COMMIT = "\x01COMMIT "


def lineas_del_diff(salida: Iterable[str]) -> Iterator[Linea]:
    """Líneas añadidas de un `git log -p`, con una máquina de estados.

    La cabecera de cada archivo va desde `diff --git` hasta el primer `@@`; dentro de un trozo
    se cuentan las líneas con los números de `@@ -a,b +c,d @@`, así que una línea de contenido
    como `++ b/uv.lock` o `+++ b/x` nunca pasa por cabecera.
    """
    commit, ruta = "", ""
    viejas = nuevas = 0  # líneas que le faltan al trozo actual
    numero = 0
    for cruda in salida:
        linea = cruda.rstrip("\n")
        if viejas > 0 or nuevas > 0:
            if linea.startswith("+"):
                nuevas -= 1
                numero += 1
                yield Linea(ruta, numero, linea[1:], commit)
            elif linea.startswith("-"):
                viejas -= 1
            elif linea.startswith("\\"):
                pass  # «\ No newline at end of file»
            else:  # contexto (o línea vacía de contexto)
                viejas -= 1
                nuevas -= 1
                numero += 1
            continue
        if linea.startswith(_MARCA_COMMIT):
            commit, ruta = linea[len(_MARCA_COMMIT) :][:12], ""
        elif linea.startswith("diff --git "):
            ruta = ""  # cada archivo reinicia la ruta: nunca hereda la del anterior
        elif linea.startswith("+++ "):
            destino = linea[4:].split("\t")[0]
            ruta = "" if destino == "/dev/null" else destino.removeprefix("b/")
        elif (trozo := _TROZO.match(linea)) is not None:
            viejas = int(trozo.group(1)) if trozo.group(1) is not None else 1
            nuevas = int(trozo.group(3)) if trozo.group(3) is not None else 1
            numero = int(trozo.group(2)) - 1


def lineas_del_historial(raiz: Path) -> Iterator[Linea]:
    superficial = subprocess.run(
        ["git", "rev-parse", "--is-shallow-repository"],
        cwd=raiz,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if superficial == "true":
        raise ErrorDeHistorial("historial incompleto: el clon es superficial (usa fetch-depth: 0)")
    atributos = subprocess.run(
        ["git", "log", "--all", "--format=%h", "-1", "--", ".gitattributes", "**/.gitattributes"],
        cwd=raiz,
        capture_output=True,
        text=True,
    )
    if atributos.returncode != 0:
        raise ErrorDeHistorial("git log falló: el historial no se pudo leer")
    if atributos.stdout.strip():
        raise ErrorDeHistorial(
            "hay un .gitattributes en el historial: puede marcar texto como binario y el modo "
            "historial no lo vería; amplía el escáner (`git log --text`) antes de añadirlo"
        )
    # `--diff-merges=first-parent`: de una fusión se ve lo que trae respecto de su primer padre
    # (lo metido al resolver un conflicto y lo que llegó de la otra rama). `-m` mostraría además
    # el diff contra cada padre y repetiría cada línea; el diff contra el segundo padre ya sale
    # en los commits de esa rama, que `--all` recorre. `--no-renames`: un renombrado puro no
    # esconde el archivo ni su ruta. Sin `--text`: lo que git llama binario (un NUL en los primeros
    # 8 KB, el mismo criterio que `arbol`) no se escanea; con `--text` son 490 MB de ruido.
    proceso = subprocess.Popen(
        [
            "git",
            "-c",
            "core.quotePath=false",
            "log",
            "--all",
            "-p",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--diff-merges=first-parent",
            f"--format={_MARCA_COMMIT}%H",
        ],
        cwd=raiz,
        stdout=subprocess.PIPE,
    )
    assert proceso.stdout is not None
    flujo = (b.decode("utf-8", errors="replace") for b in proceso.stdout)
    yield from lineas_del_diff(flujo)
    if proceso.wait() != 0:
        raise ErrorDeHistorial("git log falló: el historial no se pudo leer")


class ErrorDeHistorial(Exception):
    """El historial no se pudo leer completo: no se declara limpio."""


def escanear(origen: Iterable[Linea]) -> list[Hallazgo]:
    hallazgos: set[Hallazgo] = set()
    with _ajustes():
        for item in origen:
            for tipo in _tipos(item.texto):
                hallazgos.add(Hallazgo(item.ruta, item.numero, item.commit, tipo))
    return sorted(hallazgos)


def _imprimir(modo: str, hallazgos: list[Hallazgo]) -> None:
    print(f"{modo}: {len(hallazgos)} hallazgo(s).")
    for h in hallazgos:
        donde = f"{h.ruta}:{h.numero}" if h.numero else h.ruta
        origen = f" (commit {h.commit})" if h.commit else ""
        print(f"  {donde}{origen} [{h.tipo}]")


def _git(raiz: Path, *args: str) -> None:
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=autoprueba",
            "-c",
            "user.email=autoprueba@example.invalid",
            "-c",
            "commit.gpgsign=false",
            *args,
        ],
        cwd=raiz,
        check=True,
        capture_output=True,
    )


def llaves_falsas() -> dict[str, str]:
    """Valores con forma real armados de mitades: la cadena completa sólo vive en memoria."""
    return {
        "aws": "AKIA" + "QYLPMN5HFIQ" + "R7XKQ2",
        "google": "AIza" + "Sy" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q",
        "claude": "sk-ant-" + "sid01-" + "Ab3dEf6hIj9kLm2nOp5qRs8t",
    }


def repositorio_de_autoprueba(raiz: Path) -> dict[str, str]:
    """Repositorio con llaves añadidas y borradas, una fusión y una llave en el árbol."""
    llaves = llaves_falsas()
    _git(raiz, "init", "-q", "-b", "principal")
    (raiz / "base.txt").write_text("base\n", encoding="utf-8")
    _git(raiz, "add", "-A")
    _git(raiz, "commit", "-q", "-m", "base")
    # 1) añadida y borrada: sólo el historial la ve.
    (raiz / "historia.py").write_text(f'K = "{llaves["aws"]}"\n', encoding="utf-8")
    _git(raiz, "add", "-A")
    _git(raiz, "commit", "-q", "-m", "añade")
    (raiz / "historia.py").unlink()
    _git(raiz, "add", "-A")
    _git(raiz, "commit", "-q", "-m", "borra")
    # 2) una rama y una fusión con conflicto resuelto a mano que mete una llave y la borra después.
    _git(raiz, "checkout", "-q", "-b", "rama")
    (raiz / "base.txt").write_text("rama\n", encoding="utf-8")
    _git(raiz, "commit", "-q", "-am", "rama")
    _git(raiz, "checkout", "-q", "principal")
    (raiz / "base.txt").write_text("principal\n", encoding="utf-8")
    _git(raiz, "commit", "-q", "-am", "principal")
    proceso = subprocess.run(
        ["git", "merge", "--no-commit", "--no-ff", "rama"], cwd=raiz, capture_output=True
    )
    assert proceso.returncode != 0, "la autoprueba esperaba un conflicto"
    (raiz / "base.txt").write_text(f"resuelto {llaves['google']}\n", encoding="utf-8")
    _git(raiz, "add", "-A")
    _git(raiz, "commit", "-q", "-m", "fusión")
    (raiz / "base.txt").write_text("limpio\n", encoding="utf-8")
    _git(raiz, "commit", "-q", "-am", "limpia")
    # 3) una rama que nunca se fusiona: sólo `git log --all` la ve.
    _git(raiz, "checkout", "-q", "-b", "huerfana")
    (raiz / "huerfana.py").write_text(f'K = "{llaves["aws"]}"\n', encoding="utf-8")
    _git(raiz, "add", "-A")
    _git(raiz, "commit", "-q", "-m", "huérfana")
    _git(raiz, "checkout", "-q", "principal")
    # 4) una llave que sigue en el árbol, con un patrón propio (EXTRAS).
    (raiz / "viva.txt").write_text(f"clave: {llaves['claude']}\n", encoding="utf-8")
    _git(raiz, "add", "-A")
    _git(raiz, "commit", "-q", "-m", "viva")
    return llaves


def autoprueba() -> int:
    """El escáner se prueba a sí mismo: si no encuentra lo que debe, el job falla."""
    with tempfile.TemporaryDirectory() as tmp:
        raiz = Path(tmp)
        llaves = repositorio_de_autoprueba(raiz)
        historial = escanear(lineas_del_historial(raiz))
        arbol = escanear(lineas_del_arbol(raiz))
        buscado = [
            ("historial", historial, "historia.py", "AWS Access Key"),
            ("historial (fusión)", historial, "base.txt", "GoogleApiKey"),
            ("historial (rama sin fusionar)", historial, "huerfana.py", "AWS Access Key"),
            ("árbol", arbol, "viva.txt", "AnthropicKey"),
        ]
        fallos = [
            nombre
            for nombre, lista, ruta, tipo in buscado
            if not any(h.ruta == ruta and h.tipo == tipo for h in lista)
        ]
        salida, errores = io.StringIO(), io.StringIO()
        with redirect_stdout(salida), redirect_stderr(errores):
            codigo = main(["escanear", "historial"], raiz=raiz)
        if codigo != 1:
            fallos.append("código de salida 1 con hallazgos")
        if any(v in salida.getvalue() + errores.getvalue() for v in llaves.values()):
            fallos.append("la salida no debe llevar el valor")
    if fallos:
        print("AUTOPRUEBA FALLIDA: " + "; ".join(fallos), file=sys.stderr)
        return 1
    print("autoprueba ok: el escáner encuentra llaves en el historial, la fusión y el árbol.")
    return 0


def main(argv: list[str], raiz: Path = RAIZ) -> int:
    modo = argv[1] if len(argv) > 1 else ""
    if modo == "autoprueba":
        return autoprueba()
    if modo not in {"arbol", "historial"}:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        origen = lineas_del_arbol(raiz) if modo == "arbol" else lineas_del_historial(raiz)
        hallazgos = escanear(origen)
    except (ErrorDeHistorial, subprocess.CalledProcessError) as error:
        print(f"{modo}: no se pudo escanear completo: {error.__class__.__name__}", file=sys.stderr)
        if isinstance(error, ErrorDeHistorial):
            print(f"  {error}", file=sys.stderr)
        return 3
    _imprimir(modo, hallazgos)
    return 1 if hallazgos else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
