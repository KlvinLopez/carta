"""Escaneo de secretos (T-4.10): busca llaves en el árbol y en el historial de git, sin subir nada.

    uv run --locked python scripts/escanear_secretos.py arbol
    uv run --locked python scripts/escanear_secretos.py historial
    uv run --locked python scripts/escanear_secretos.py autoprueba

- `arbol`: cada archivo versionado (`git ls-files`) tal como está en el directorio de trabajo, línea
  por línea. Un archivo versionado que no se puede leer sale con 3; un enlace simbólico o un
  submódulo no se sigue y se avisa por stderr.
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
`EXCEPCIONES_POR_VALOR`, con un comentario que diga qué es. Hoy hay dos (de pruebas, en commits viejos). El pragma
`# pragma: allowlist secret` de detect-secrets está desactivado a propósito.

Límites: un UTF-16 con BOM sólo se ve en `arbol` (git lo da por binario en el historial, y el
modo `historial` no lo lee); el árbol se lee del directorio de trabajo, no de HEAD.

Lo que el escáner NO puede ver por forma: tokens que son un UUID o una cadena hexadecimal sin
prefijo, y el PIN de un mesero. De eso se encarga el *secret scanning* con *push protection*
de GitHub, que activa Calvin en el panel (`docs/plan/seguridad/2026-12-13-lista-basica.md` §3).
"""

from __future__ import annotations

import codecs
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
    "METRICAS_TOKEN",
    "RESEND_API_KEY",
    "RAILWAY_TOKEN",
    "RAILWAY_TOKEN_STAGING",
)
# Hasta dónde, después del nombre, se busca el valor: cubre `os.environ.setdefault("NOMBRE", "…")` y
# `NOMBRE: SecretStr = SecretStr("…")`, y no llega a un literal cualquiera de una línea larga de
# prosa (una fila de documento que menciona el nombre y, más allá, `America/Ciudad_Juarez`).
VENTANA_DEL_VALOR = 80
_NOMBRE = re.compile(r"\b(?:" + "|".join(NOMBRES_SECRETOS) + r")\b")
# (a) `NOMBRE = valor` / `NOMBRE: valor` sin comillas: el valor se corta en espacio, coma, `;`, `#`
# y paréntesis (y si lo sigue un `(` es una llamada, código y no un literal).
_SIN_COMILLAS = re.compile(r"""^[\"']?\s*[:=]\s*([^\s\"',;#()]{20,})""")
# (b) cualquier literal entre comillas, de 20 caracteres o más y sin espacios, que venga DESPUÉS
# del nombre en la misma línea: cubre `SECRET_KEY: str = "…"`, `Field(default="…")`,
# `os.environ.get("SECRET_KEY", "…")`, `monkeypatch.setenv(…)`. Dentro de las comillas entra
# todo (`#`, `(`, `,`): sólo cierra la comilla.
_LITERAL = re.compile(r"""(["'])([^"'\s]{20,})\1""")
# Un literal que es otro NOMBRE_DE_VARIABLE (`"SECRETO_DEL_BORDE_NUEVO"`, en MAYÚSCULAS con guion bajo)
# o una plantilla con `{…}` (`f"carta:ip_hash:{dia}"`) es código, no una llave.
_NOMBRE_DE_CONSTANTE = re.compile(r"^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$")
_PLANTILLA = re.compile(r"\{[^{}]*\}")


def _es_codigo(valor: str) -> bool:
    return bool(_NOMBRE_DE_CONSTANTE.match(valor) or _PLANTILLA.search(valor))


# Valores que se ven a la legua como marcadores y no como llaves: los de `.env.example`, los de
# desarrollo y los centinelas de las pruebas. TODO anclado al principio del valor: una llave real
# que contenga la palabra en medio (`…changein…`) sigue siendo hallazgo.
_MARCADOR = re.compile(
    r"^(?:[$<{%]|\.\.\.|x{6,}|changeme|change[-_]in|cambia|ejemplo|example|placeholder|centinela|"
    r"tu[-_]|su[-_]|secreto[-_]de[-_]|clave[-_]solo[-_]para|solo[-_]para[-_]desarrollo|"
    r"id[-_]de[-_]|your[-_])",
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
# archivo). Cada entrada lleva un comentario que dice qué es.
EXCEPCIONES_POR_VALOR: frozenset[str] = frozenset(
    {
        # Centinela de `tests/unit/test_un_error_de_arranque_no_vuelca_secretos` (test_config.py)
        # en los commits viejos, antes de que T-4.10 lo cambiara por uno que empieza por el
        # marcador; el historial no se reescribe.
        "0ddabe675616e274afb538b621f63b7b9b0f83371c1c58ad21785ad165f04007",
        # La `SECRET_KEY` inventada de `test_la_huella_no_es_la_de_la_direccion_sola` (T-4.58) en un
        # commit de su rama, antes de cambiarla.
        "4389c179487c374d92a2d7d32a0737b3445fe8dbde6bc0b4ce6ab71621547e34",
    }
)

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
    for aparicion in _NOMBRE.finditer(texto):
        resto = texto[aparicion.end() : aparicion.end() + VENTANA_DEL_VALOR]
        candidatos: list[str] = []
        if (sin := _SIN_COMILLAS.match(resto)) is not None:
            # Un valor seguido de `(` es una llamada (`secrets.token_urlsafe(48)`): código.
            if resto[sin.end(1) : sin.end(1) + 1] != "(":
                candidatos.append(sin.group(1))
        candidatos += [literal.group(2) for literal in _LITERAL.finditer(resto)]
        valores += [
            (ASIGNACION_SECRETA, valor)
            for valor in candidatos
            if not _MARCADOR.match(valor) and not _es_codigo(valor)
        ]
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
        destino = raiz / ruta
        if destino.is_symlink() or destino.is_dir():
            print(f"arbol: se salta {ruta} (enlace simbólico o submódulo)", file=sys.stderr)
            continue
        try:
            datos = destino.read_bytes()
        except OSError as error:
            raise ErrorDeHistorial(f"no se pudo leer el archivo versionado {ruta}") from error
        texto = texto_si_no_es_binario(datos)
        if texto is None:
            continue
        for numero, linea in enumerate(texto.splitlines(), start=1):
            yield Linea(ruta, numero, linea, "")


_TROZO = re.compile(r"^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_MARCA_COMMIT = "\x01COMMIT "


def _ruta_de_cabecera(destino: str) -> str:
    """Ruta de una línea `+++ `: git entrecomilla con escapes de C un nombre con tabulación,
    comilla o barra invertida (aun con `core.quotePath=false`), y pone un TAB tras uno con espacios."""
    if destino.startswith('"'):
        fin = destino.rfind('"')
        crudo = codecs.escape_decode(destino[1:fin].encode("utf-8"))[0]
        destino = crudo.decode("utf-8", errors="replace")
    else:
        destino = destino.split("\t")[0]
    return "" if destino == "/dev/null" else destino.removeprefix("b/")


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
            ruta = _ruta_de_cabecera(linea[4:])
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
    # 8 KB) no se escanea; con `--text` son 490 MB de ruido. `arbol` usa el mismo criterio salvo un
    # UTF-16 con BOM, que sí lee: git lo da por binario y ese caso sólo se ve en `arbol`.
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
    yield from lineas_de_mensajes(raiz)


def lineas_de_mensajes(raiz: Path) -> Iterator[Linea]:
    """Los mensajes de commit (también públicos), línea por línea, como «mensaje de commit»."""
    proceso = subprocess.run(
        ["git", "log", "--all", f"--format={_MARCA_COMMIT}%h%n%B"],
        cwd=raiz,
        capture_output=True,
    )
    if proceso.returncode != 0:
        raise ErrorDeHistorial("git log falló: el historial no se pudo leer")
    commit, numero = "", 0
    for linea in proceso.stdout.decode("utf-8", errors="replace").splitlines():
        if linea.startswith(_MARCA_COMMIT):
            commit, numero = linea[len(_MARCA_COMMIT) :], 0
        else:
            numero += 1
            yield Linea("mensaje de commit", numero, linea, commit)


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
