"""T-4.10: el escáner de secretos (`scripts/escanear_secretos.py`) y sus puntos ciegos.

Ninguna llave falsa existe completa en este archivo: se arman de mitades al correr (si no, el
propio escáner del CI las encontraría en el historial). Los repositorios son temporales.
"""

from __future__ import annotations

import hashlib
import re
import subprocess
from pathlib import Path

import pytest

from scripts import escanear_secretos as esc
from scripts.escanear_secretos import Linea

RAIZ = Path(__file__).resolve().parents[2]


def aws() -> str:
    return "AKIA" + "QYLPMN5HFIQ" + "R7XKQ2"


FAMILIAS = {
    "AWS Access Key": lambda: aws(),
    "Private Key": lambda: "-----BEGIN RSA PRIV" + "ATE KEY-----",
    "GitHub Token": lambda: "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8",
    "GitLab Token": lambda: "glpat-" + "a1B2c3D4e5F6g7H8i9J0",
    "Slack Token": lambda: (
        "xoxb-" + "123456789012-" + "1234567890123-" + "AbCdEfGhIjKlMnOpQrStUvWx"
    ),
    "Stripe Access Key": lambda: "sk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2",
    "OpenAI Token": lambda: (
        "sk-" + "proj-" + "a1B2c3D4e5F6g7H8i9J0" + "T3Blbk" + "FJ" + "a1B2c3D4e5F6g7H8i9J0"
    ),
    "SendGrid API Key": lambda: (
        "SG." + "a1B2c3D4e5F6g7H8i9J0kL" + "." + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0uV1"
    ),
    "Twilio API Key": lambda: "SK" + "0123456789abcdef0123456789abcdef",
    "Mailchimp Access Key": lambda: "0123456789abcdef0123456789abcdef" + "-us12",
    "NPM tokens": lambda: (
        "//registry.npmjs.org/:_authToken=" + "npm_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
    ),
    "Discord Bot Token": lambda: (
        "MTA" + "1Njc4OTAxMjM0NTY3ODkw" + "." + "GaBcDe" + "." + "a1B2c3D4e5F6g7H8i9J0k1L2m3N"
    ),
    "AnthropicKey": lambda: "sk-ant-" + "api03-" + "Ab3dEf6hIj9kLm2nOp5qRs8t",
    "AnthropicKeyOtroPrefijo": lambda: "sk-ant-" + "sid01-" + "Ab3dEf6hIj9kLm2nOp5qRs8t",
    "AgeSecretKey": lambda: "AGE-SECRET-KEY-1" + "Q" * 52,
    "GoogleApiKey": lambda: "AIza" + "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q",
    "UrlConClaveDeHostPublico": lambda: "postgresql://u:" + "abcdef1234@x.pro" + "xy.rlwy.net:1/r",
}
TIPO_ESPERADO = {
    "OpenAI Token": "OpenAI Token",
    "NPM tokens": "NPM tokens",
    "AnthropicKeyOtroPrefijo": "AnthropicKey",
}


def _tipos_esperados(nombre: str) -> str:
    return TIPO_ESPERADO.get(nombre, nombre)


# ---------------------------------------------------------------------------------------------
# Detectores: una llave por familia (si uno se saca de la lista, su prueba falla)


@pytest.mark.parametrize("nombre", sorted(FAMILIAS))
def test_cada_familia_de_llave_se_detecta(nombre: str) -> None:
    valor = FAMILIAS[nombre]()
    tipos = esc.tipos_de(f'x = "{valor}"' if nombre != "NPM tokens" else valor)
    assert tipos, f"{nombre}: el escáner no encontró nada"
    assert _tipos_esperados(nombre) in tipos or nombre == "OpenAI Token", tipos


def test_los_detectores_de_detect_secrets_estan_todos_en_la_lista() -> None:
    """La lista `DETECTORES` es la que se prueba arriba (uno por familia, sin filtros)."""
    cubiertos = {
        "AWSKeyDetector", "PrivateKeyDetector", "GitHubTokenDetector", "GitLabTokenDetector",
        "SlackDetector", "StripeDetector", "OpenAIDetector", "SendGridDetector",
        "TwilioKeyDetector", "MailchimpDetector", "NpmDetector", "DiscordBotTokenDetector",
    }  # fmt: skip
    assert set(esc.DETECTORES) == cubiertos


@pytest.mark.parametrize("variable", esc.NOMBRES_SECRETOS)
@pytest.mark.parametrize("plantilla", ["{n}={v}", '{n}: "{v}"', "export {n}='{v}'", '"{n}": "{v}"'])
def test_asignaciones_por_nombre_de_variable(variable: str, plantilla: str) -> None:
    valor = "Zk3pQ8vN1x" + "R7mT4cY9wB2hL6"
    assert esc.ASIGNACION_SECRETA in esc.tipos_de(plantilla.format(n=variable, v=valor))


@pytest.mark.parametrize(
    "linea",
    [
        "SECRET_KEY=",
        "SECRET_KEY=cambia-este-secreto-en-produccion",
        "SECRET_KEY: clave-solo-para-ci-de-github-actions-sin-valor-real-0123456789",
        "SECRETO_DEL_BORDE=${SECRETO_DEL_BORDE:-}",
        "SECRETO_DEL_BORDE=secrets.token_hex(32)",
        '"SECRET_KEY": secrets.token_urlsafe(48),',
        "ANTHROPIC_API_KEY=<tu llave de la consola de Claude aquí, sin comillas>",
        "RAILWAY_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxx",
        "R2_SECRET_ACCESS_KEY: corto",
    ],
)
def test_los_marcadores_evidentes_no_son_llaves(linea: str) -> None:
    assert esc.tipos_de(linea) == []


def test_los_nombres_secretos_cubren_las_variables_de_env_example() -> None:
    """Toda variable con forma de secreto de `.env.example` está en `NOMBRES_SECRETOS`."""
    texto = (RAIZ / ".env.example").read_text(encoding="utf-8")
    con_forma = set(
        re.findall(
            r"^#?\s*([A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|ACCESS_KEY|SECRETO)\w*)=", texto, re.M
        )
    )
    assert con_forma, "la expresión ya no encuentra ninguna variable"
    assert con_forma <= set(esc.NOMBRES_SECRETOS), con_forma - set(esc.NOMBRES_SECRETOS)


# ---------------------------------------------------------------------------------------------
# A1, A2: nada de excepciones por archivo ni de pragma


@pytest.mark.parametrize("ruta", [".github/workflows/ci.yml", "tests/unit/test_railway.py", "x.py"])
def test_ningun_archivo_esta_exceptuado(ruta: str) -> None:
    assert [h.tipo for h in esc.escanear([Linea(ruta, 1, f'K: "{aws()}"', "")])] == [
        "AWS Access Key"
    ]


@pytest.mark.parametrize(
    "comentario", ["  # pragma: allowlist secret", "  // pragma: allowlist secret"]
)
def test_el_pragma_de_allowlist_no_silencia_nada(comentario: str) -> None:
    assert esc.tipos_de(f'K = "{aws()}"{comentario}') == ["AWS Access Key"]


def test_la_excepcion_es_por_el_hash_del_valor_exacto(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        esc, "EXCEPCIONES_POR_VALOR", frozenset({hashlib.sha256(aws()[:20].encode()).hexdigest()})
    )
    assert esc.tipos_de(f'K = "{aws()}"') == []
    otra = "AKIA" + "QYLPMN5HFIT" + "R7XKQ2"
    assert esc.tipos_de(f'K = "{otra}"') == ["AWS Access Key"]


def test_las_excepciones_son_hashes_de_valores_exactos() -> None:
    assert len(esc.EXCEPCIONES_POR_VALOR) == 2  # cada una se agrega a propósito, con su comentario
    assert all(re.fullmatch(r"[0-9a-f]{64}", h) for h in esc.EXCEPCIONES_POR_VALOR)
    assert not hasattr(esc, "EXCEPCIONES") and not hasattr(esc, "EXCEPCIONES_CI")


# ---------------------------------------------------------------------------------------------
# Repositorios temporales


def _repo(tmp_path: Path) -> Path:
    raiz = tmp_path / "repo"
    raiz.mkdir()
    esc._git(raiz, "init", "-q", "-b", "principal")
    return raiz


def _commit(raiz: Path, mensaje: str = "c") -> None:
    esc._git(raiz, "add", "-A")
    esc._git(raiz, "commit", "-q", "--allow-empty", "-m", mensaje)


def _historial(raiz: Path) -> list[esc.Hallazgo]:
    return esc.escanear(esc.lineas_del_historial(raiz))


def _arbol(raiz: Path) -> list[esc.Hallazgo]:
    return esc.escanear(esc.lineas_del_arbol(raiz))


def test_historial_ruta_no_ascii_tras_un_lockfile(tmp_path: Path) -> None:
    """A3a: git entrecomilla `ñandú.txt`; no debe heredar la ruta (y el descarte) de `uv.lock`."""
    raiz = _repo(tmp_path)
    (raiz / "uv.lock").write_text("version = 1\n", encoding="utf-8")
    (raiz / "ñandú.txt").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    (raiz / "ñandú.txt").unlink()
    _commit(raiz)
    encontrados = _historial(raiz)
    assert [h.ruta for h in encontrados] == ["ñandú.txt"]
    assert _arbol(raiz) == []  # el árbol ya no la ve: el historial es la única red


def test_historial_ruta_con_espacios_y_tras_un_binario(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.bin").write_bytes(b"\0\1\2\3" * 10)
    (raiz / "con espacios.txt").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    (raiz / "con espacios.txt").unlink()
    _commit(raiz)
    assert [h.ruta for h in _historial(raiz)] == ["con espacios.txt"]


def test_historial_renombrado_puro_no_esconde_la_ruta(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    (raiz / "a.txt").rename(raiz / "b.txt")
    _commit(raiz)
    (raiz / "b.txt").unlink()
    _commit(raiz)
    assert {h.ruta for h in _historial(raiz)} == {"a.txt", "b.txt"}


def test_historial_una_linea_de_contenido_no_pasa_por_cabecera(tmp_path: Path) -> None:
    """A3b: `++ b/uv.lock` aparece como `+++ b/uv.lock`; y toda línea que empieza por `++`."""
    raiz = _repo(tmp_path)
    (raiz / "notas.txt").write_text(f'++ b/uv.lock\nK = "{aws()}"\n++ {aws()}\n', encoding="utf-8")
    _commit(raiz)
    (raiz / "notas.txt").unlink()
    _commit(raiz)
    assert [(h.ruta, h.numero) for h in _historial(raiz)] == [("notas.txt", 2), ("notas.txt", 3)]


def test_historial_ve_lo_que_una_fusion_metio_al_resolver_un_conflicto(tmp_path: Path) -> None:
    """A3c: `git log -p` a secas no enseña el diff de una fusión."""
    raiz = _repo(tmp_path)
    (raiz / "f.txt").write_text("base\n", encoding="utf-8")
    _commit(raiz, "base")
    esc._git(raiz, "checkout", "-q", "-b", "rama")
    (raiz / "f.txt").write_text("rama\n", encoding="utf-8")
    _commit(raiz, "rama")
    esc._git(raiz, "checkout", "-q", "principal")
    (raiz / "f.txt").write_text("principal\n", encoding="utf-8")
    _commit(raiz, "principal")
    fusion = subprocess.run(
        ["git", "merge", "--no-commit", "--no-ff", "rama"], cwd=raiz, capture_output=True
    )
    assert fusion.returncode != 0
    (raiz / "f.txt").write_text(f"resuelto {aws()}\n", encoding="utf-8")
    _commit(raiz, "fusión")
    (raiz / "f.txt").write_text("limpio\n", encoding="utf-8")
    _commit(raiz, "limpia")
    assert [h.ruta for h in _historial(raiz)] == ["f.txt"]


def test_historial_recorre_todas_las_ramas(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text("a\n", encoding="utf-8")
    _commit(raiz)
    esc._git(raiz, "checkout", "-q", "-b", "otra")
    (raiz / "b.txt").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    esc._git(raiz, "checkout", "-q", "principal")
    assert [h.ruta for h in _historial(raiz)] == ["b.txt"]


def test_diff_linea_con_nul_se_escanea_entera_y_no_revienta() -> None:
    """A3d: el commit viaja como campo propio, no pegado con `\\0`."""
    diff = [
        "\x01COMMIT 0123456789abcdef\n",
        "diff --git a/x.txt b/x.txt\n",
        "--- /dev/null\n",
        "+++ b/x.txt\n",
        "@@ -0,0 +1,2 @@\n",
        f"+antes\0medio\0{aws()}\n",
        "+otra\n",
    ]
    lineas = list(esc.lineas_del_diff(diff))
    assert [(item.ruta, item.numero, item.commit) for item in lineas] == [
        ("x.txt", 1, "0123456789ab"),
        ("x.txt", 2, "0123456789ab"),
    ]
    assert [h.tipo for h in esc.escanear(lineas)] == ["AWS Access Key"]


def test_diff_cuenta_las_lineas_de_contexto_para_dar_el_numero() -> None:
    diff = [
        "diff --git a/y.py b/y.py\n",
        "+++ b/y.py\n",
        "@@ -3,3 +3,4 @@\n",
        " uno\n",
        "-dos\n",
        "+dos y medio\n",
        "+tres\n",
        " cuatro\n",
        "\\ No newline at end of file\n",
    ]
    assert [(i.numero, i.texto) for i in esc.lineas_del_diff(diff)] == [
        (4, "dos y medio"),
        (5, "tres"),
    ]


def test_historial_superficial_es_un_error_no_un_historial_limpio(tmp_path: Path) -> None:
    origen = _repo(tmp_path)
    (origen / "a.txt").write_text("a\n", encoding="utf-8")
    _commit(origen, "uno")
    (origen / "a.txt").write_text("b\n", encoding="utf-8")
    _commit(origen, "dos")
    clon = tmp_path / "clon"
    subprocess.run(
        ["git", "clone", "-q", "--depth", "1", f"file://{origen}", str(clon)], check=True
    )
    with pytest.raises(esc.ErrorDeHistorial, match="historial incompleto"):
        list(esc.lineas_del_historial(clon))
    assert esc.main(["escanear", "historial"], raiz=clon) == 3


# ---------------------------------------------------------------------------------------------
# A4: por contenido, no por extensión ni por codificación


def test_arbol_ve_latin1_utf16_y_extensiones_de_imagen_con_texto(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    linea = f'K = "{aws()}"\n'
    (raiz / "latin1.txt").write_bytes(("café\n" + linea).encode("latin-1"))
    (raiz / "utf16.txt").write_bytes(b"\xff\xfe" + linea.encode("utf-16-le"))
    (raiz / "notas.pdf").write_text(linea, encoding="utf-8")
    (raiz / "DATOS.PNG").write_text(linea, encoding="utf-8")
    (raiz / "uv.lock").write_text(linea, encoding="utf-8")
    (raiz / "package-lock.json").write_text(linea, encoding="utf-8")
    (raiz / "real.bin").write_bytes(b"\0\1\2" * 100 + linea.encode())  # binario de verdad: se salta
    _commit(raiz)
    assert {h.ruta for h in _arbol(raiz)} == {
        "latin1.txt", "utf16.txt", "notas.pdf", "DATOS.PNG", "uv.lock", "package-lock.json",
    }  # fmt: skip


def test_historial_ve_un_pdf_que_es_texto(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    (raiz / "notas.pdf").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    (raiz / "notas.pdf").unlink()
    _commit(raiz)
    assert [h.ruta for h in _historial(raiz)] == ["notas.pdf"]


def test_los_lockfiles_reales_del_repositorio_dan_cero() -> None:
    """Se escanean (una URL `resolved` con credenciales es una fuga clásica) y no dan ruido."""
    for nombre in ("uv.lock", "frontend/package-lock.json"):
        texto = (RAIZ / nombre).read_text(encoding="utf-8")
        assert (
            esc.escanear(
                Linea(nombre, i, linea, "") for i, linea in enumerate(texto.splitlines(), 1)
            )
            == []
        )


# ---------------------------------------------------------------------------------------------
# main: códigos de salida y salida sin valores


def test_main_codigos_de_salida(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text("nada\n", encoding="utf-8")
    _commit(raiz)
    assert esc.main(["escanear", "arbol"], raiz=raiz) == 0
    assert esc.main(["escanear", "historial"], raiz=raiz) == 0
    assert esc.main(["escanear"], raiz=raiz) == 2
    assert esc.main(["escanear", "otro"], raiz=raiz) == 2
    (raiz / "a.txt").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    assert esc.main(["escanear", "arbol"], raiz=raiz) == 1
    assert esc.main(["escanear", "historial"], raiz=raiz) == 1
    capsys.readouterr()


@pytest.mark.parametrize("modo", ["arbol", "historial"])
def test_la_salida_nunca_lleva_el_valor(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], modo: str
) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text(
        f'K = "{aws()}"\nGOOGLE = "{FAMILIAS["GoogleApiKey"]()}"\n', encoding="utf-8"
    )
    _commit(raiz)
    assert esc.main(["escanear", modo], raiz=raiz) == 1
    visto = capsys.readouterr()
    for valor in (aws(), FAMILIAS["GoogleApiKey"](), "QYLPMN5HFIQ"):
        assert valor not in visto.out + visto.err
    assert "[AWS Access Key]" in visto.out and "a.txt:1" in visto.out


# ---------------------------------------------------------------------------------------------
# La autoprueba del job: si el escáner está roto en el entorno de la CI, falla


def test_autoprueba_pasa_con_el_escaner_sano(capsys: pytest.CaptureFixture[str]) -> None:
    assert esc.main(["escanear", "autoprueba"]) == 0
    assert "autoprueba ok" in capsys.readouterr().out


@pytest.mark.parametrize(
    "mutacion",
    [
        "historial_muerto",
        "extras_vacio",
        "sin_all",
        "detector_fuera",
        "siempre_cero",
        "pragma_activo",
    ],
)
def test_autoprueba_falla_con_un_escaner_roto(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], mutacion: str
) -> None:
    if mutacion == "historial_muerto":
        monkeypatch.setattr(esc, "lineas_del_historial", lambda raiz: iter(()))
    elif mutacion == "extras_vacio":
        monkeypatch.setattr(esc, "EXTRAS", {})
    elif mutacion == "sin_all":
        original = esc.subprocess.Popen

        def sin_all(orden: list[str], **kw: object) -> subprocess.Popen[bytes]:
            return original([a for a in orden if a != "--all"], **kw)  # type: ignore[call-overload]

        monkeypatch.setattr(esc.subprocess, "Popen", sin_all)
    elif mutacion == "detector_fuera":
        monkeypatch.setattr(esc, "DETECTORES", [d for d in esc.DETECTORES if d != "AWSKeyDetector"])
    elif mutacion == "siempre_cero":
        monkeypatch.setattr(esc, "escanear", lambda origen: [])
    elif mutacion == "pragma_activo":
        monkeypatch.setattr(esc, "_ajustes", lambda: __import__("contextlib").nullcontext())
    assert esc.autoprueba() == 1, capsys.readouterr()


# ---------------------------------------------------------------------------------------------
# Revisión de la maestra: llamadas, .gitattributes y fallos de git


@pytest.mark.parametrize(
    "linea",
    [
        '"SECRET_KEY": secrets.token_urlsafe(48),',
        "R2_SECRET_ACCESS_KEY: os.environ.get_de_la_aplicacion_con_nombre_largo('X')",
        "SECRETO_DEL_BORDE = generar_secreto_del_borde_con_nombre_largo(32)",
    ],
)
def test_una_llamada_no_es_un_literal(linea: str) -> None:
    assert esc.tipos_de(linea) == []


@pytest.mark.parametrize(
    "plantilla", ["SECRET_KEY={v}", 'SECRET_KEY = "{v}"', "SECRET_KEY: {v}", "SECRET_KEY={v} # x"]
)
def test_un_valor_largo_sigue_siendo_hallazgo(plantilla: str) -> None:
    valor = "Zk3pQ8vN1x" + "R7mT4cY9wB2hL6"
    assert esc.tipos_de(plantilla.format(v=valor)) == [esc.ASIGNACION_SECRETA]


@pytest.mark.parametrize("nombre", [".gitattributes", "sub/.gitattributes"])
def test_un_gitattributes_en_el_historial_es_un_error_no_un_historial_limpio(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], nombre: str
) -> None:
    """C5: `*.dat binary` / `*.gen -diff` dejan a git sin líneas que leer (`Binary files differ`)."""
    raiz = _repo(tmp_path)
    ruta = raiz / nombre
    ruta.parent.mkdir(exist_ok=True)
    ruta.write_text("*.dat binary\n*.gen -diff\n", encoding="utf-8")
    (raiz / "a.dat").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    assert esc.main(["escanear", "historial"], raiz=raiz) == 3
    assert ".gitattributes" in capsys.readouterr().err


def test_un_repositorio_sin_gitattributes_se_lee_normal(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text("a\n", encoding="utf-8")
    _commit(raiz)
    assert esc.main(["escanear", "historial"], raiz=raiz) == 0


@pytest.mark.parametrize("modo", ["arbol", "historial"])
def test_si_git_falla_no_se_declara_limpio(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], modo: str
) -> None:
    """C6: un directorio que no es un repositorio da 3 y nunca «0 hallazgo(s)»."""
    vacio = tmp_path / "no-es-un-repo"
    vacio.mkdir()
    assert esc.main(["escanear", modo], raiz=vacio) == 3
    visto = capsys.readouterr()
    assert "0 hallazgo" not in visto.out + visto.err


def test_si_git_log_muere_a_media_lectura_no_se_declara_limpio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """C6, la rama de `proceso.wait() != 0`: `git rev-parse` y el chequeo de atributos pasan y
    sólo el `git log` principal falla (se le pasa una opción inválida)."""
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text("a\n", encoding="utf-8")
    _commit(raiz)
    original = esc.subprocess.Popen

    def roto(orden: list[str], **kw: object) -> subprocess.Popen[bytes]:
        return original([*orden, "--opcion-que-no-existe"], **kw)  # type: ignore[call-overload]

    monkeypatch.setattr(esc.subprocess, "Popen", roto)
    with pytest.raises(esc.ErrorDeHistorial, match="git log falló"):
        list(esc.lineas_del_historial(raiz))
    assert esc.main(["escanear", "historial"], raiz=raiz) == 3


# ---------------------------------------------------------------------------------------------
# Micro-ronda de la maestra: formas de asignación de config.py, comillas, marcadores, mensajes


def _valor() -> str:
    return "Zk3pQ8vN1xR7mT4c" + "Y9wB2hL6" + "dF5gJ0sA7uE3iO1p"  # 40 caracteres


FORMAS_DE_CONFIG = [
    'SECRET_KEY: str = "{v}"',
    'RAILWAY_TOKEN: SecretStr = SecretStr("{v}")',
    'SECRETO_DEL_BORDE: str = Field(default="{v}")',
    'os.environ.get("SECRET_KEY", "{v}")',
    'os.environ.setdefault("SECRET_KEY", "{v}")',
    'monkeypatch.setenv("SECRET_KEY", "{v}")',
    "SECRET_KEY='{v}'",
]


@pytest.mark.parametrize("plantilla", FORMAS_DE_CONFIG)
def test_las_formas_de_config_con_un_valor_real_son_hallazgo(plantilla: str) -> None:
    assert esc.tipos_de(plantilla.format(v=_valor())) == [esc.ASIGNACION_SECRETA]


@pytest.mark.parametrize("plantilla", FORMAS_DE_CONFIG)
@pytest.mark.parametrize(
    "marcador", ["cambia-este-secreto-en-produccion", "CENTINELA-DE-LA-PRUEBA-1234"]
)
def test_las_mismas_formas_con_un_marcador_no(plantilla: str, marcador: str) -> None:
    assert esc.tipos_de(plantilla.format(v=marcador)) == []


def test_una_descripcion_con_espacios_no_salta() -> None:
    linea = 'SECRET_KEY: str = Field(description="clave para firmar los pases del comensal")'
    assert esc.tipos_de(linea) == []


@pytest.mark.parametrize("separador", ["#", ",", "(", ")", ";"])
def test_un_valor_entre_comillas_llega_hasta_la_comilla_de_cierre(separador: str) -> None:
    valor = "Zk3pQ8vN1" + separador + "R7mT4cY9wB2hL6dF5gJ0"
    assert esc.tipos_de(f'SECRET_KEY="{valor}"') == [esc.ASIGNACION_SECRETA]
    assert esc.tipos_de(f"SECRET_KEY: '{valor}'") == [esc.ASIGNACION_SECRETA]


@pytest.mark.parametrize("palabra", ["changein", "ChangeMe", "centinela", "CENTINELA", "your-"])
def test_una_palabra_de_marcador_en_medio_de_un_valor_real_sigue_siendo_hallazgo(
    palabra: str,
) -> None:
    valor = "Zk3pQ8vN1x" + palabra + "R7mT4cY9wB2hL6dF5gJ0sA"
    assert esc.tipos_de(f"SECRET_KEY={valor}") == [esc.ASIGNACION_SECRETA]


def test_los_marcadores_de_env_example_no_dan_hallazgo() -> None:
    for linea in (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines():
        assert esc.tipos_de(linea) == [], linea.split("=")[0]


def test_el_mensaje_de_un_commit_se_escanea(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text("a\n", encoding="utf-8")
    esc._git(raiz, "add", "-A")
    esc._git(raiz, "commit", "-q", "-m", f"clave en el mensaje\n\nK = {aws()}")
    hallazgos = _historial(raiz)
    assert [(h.ruta, h.numero, h.tipo) for h in hallazgos] == [
        ("mensaje de commit", 3, "AWS Access Key")
    ]
    assert esc.main(["escanear", "historial"], raiz=raiz) == 1
    assert aws() not in capsys.readouterr().out


def test_un_archivo_versionado_que_no_se_puede_leer_sale_con_3(tmp_path: Path) -> None:
    raiz = _repo(tmp_path)
    (raiz / "a.txt").write_text("a\n", encoding="utf-8")
    _commit(raiz)
    (raiz / "a.txt").unlink()  # sigue en el índice: versionado y ausente
    assert esc.main(["escanear", "arbol"], raiz=raiz) == 3


def test_un_enlace_simbolico_no_se_sigue_y_se_avisa(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    raiz = _repo(tmp_path)
    (raiz / "real.txt").write_text(f'K = "{aws()}"\n', encoding="utf-8")
    (raiz / "carpeta").mkdir()
    (raiz / "carpeta" / "x.txt").write_text("x\n", encoding="utf-8")
    (raiz / "enlace.txt").symlink_to("real.txt")
    (raiz / "enlace-dir").symlink_to("carpeta")
    _commit(raiz)
    assert [h.ruta for h in _arbol(raiz)] == [
        "real.txt"
    ]  # el destino se escanea una vez, por su ruta
    assert "se salta enlace.txt" in capsys.readouterr().err


def test_la_ruta_entrecomillada_por_git_se_ve_sin_comillas(tmp_path: Path) -> None:
    """C4: nombre con tabulación y con comilla: git lo entrecomilla aun con `quotePath=false`."""
    raiz = _repo(tmp_path)
    nombre = 'con\\ttab"y\\\\barra.txt'
    (raiz / nombre).write_text(f'K = "{aws()}"\n', encoding="utf-8")
    _commit(raiz)
    (raiz / nombre).unlink()
    _commit(raiz)
    assert [h.ruta for h in _historial(raiz)] == [nombre]


@pytest.mark.parametrize(
    "literal", ["SECRETO_DEL_BORDE_NUEVO", "R2_SECRET_ACCESS_KEY_PRUEBA", "carta:ip_hash:{dia}-x"]
)
def test_un_literal_que_es_codigo_no_es_una_llave(literal: str) -> None:
    assert esc.tipos_de(f'for nombre in ("SECRET_KEY", "{literal}"):') == []


def test_un_valor_en_minusculas_con_guion_bajo_sigue_siendo_hallazgo() -> None:
    valor = "zk3pq8vn1x_" + "r7mt4cy9wb2hl6"
    assert esc.tipos_de(f'SECRET_KEY: str = "{valor}"') == [esc.ASIGNACION_SECRETA]


def test_un_literal_lejos_del_nombre_en_una_linea_larga_no_cuenta() -> None:
    valor = "Zk3pQ8vN1x" + "R7mT4cY9wB2hL6dF5g"
    cerca = f'os.environ.setdefault("SECRET_KEY", "{valor}")'
    lejos = f"SECRET_KEY se menciona en esta fila de documento y {'palabras ' * 20}luego '{valor}'"
    assert esc.tipos_de(cerca) == [esc.ASIGNACION_SECRETA]
    assert esc.tipos_de(lejos) == []
