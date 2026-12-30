"""T-0.6 y T-0.7: los archivos de la imagen y del despliegue dicen lo que el brief exige.

Lo que de verdad prueba la imagen (`docker build`, `docker run`, `curl`) corre en el job
`imagen` de `.github/workflows/ci.yml`: en las sesiones de agente no hay daemon de Docker.
Aquí se comprueba lo que sí se puede sin Docker: que la configuración de registro del
supervisor de uvicorn produce JSON y no duplica manejadores, que el compose, cloud-init y el
workflow son YAML válido con la forma acordada (pyyaml, dependencia de desarrollo), y que el
`Dockerfile`, `.dockerignore` y el Caddyfile llevan lo acordado (instrucción por instrucción,
no por `grep`).

T-0.7 añade el despliegue a Railway: `.github/workflows/deploy.yml` (producción en etiquetas
`v*`, imagen en GHCR), `.railwayignore`, la guía `deploy/railway/README.md` y el traslado de
`terraform/` a `deploy/etapa2-gcp/`. No hay `railway.toml`: Railway dejó de leer «Config as
Code» en servicios nuevos (docs.railway.com/config-as-code/reference, 04 §11), así que la
configuración del servicio vive en el panel y la guía dice exactamente qué poner.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from httpx import ASGITransport, AsyncClient

from app.core.config import settings
from app.core.versiones_legales import TEXTOS
from app.main import create_app

RAIZ = Path(__file__).resolve().parents[2]
DOCKERFILE = RAIZ / "Dockerfile"
DOCKERIGNORE = RAIZ / ".dockerignore"
LOG_CONFIG = RAIZ / "deploy" / "uvicorn_log.json"
COMPOSE_VPS = RAIZ / "deploy" / "vps" / "docker-compose.yml"
CLOUD_INIT = RAIZ / "deploy" / "vps" / "cloud-init.yml"
CADDYFILE = RAIZ / "deploy" / "vps" / "Caddyfile"
CI = RAIZ / ".github" / "workflows" / "ci.yml"
DEPLOY = RAIZ / ".github" / "workflows" / "deploy.yml"
RESPALDAR = RAIZ / "deploy" / "respaldo" / "respaldar.sh"
DOCKERFILE_RESPALDO = RAIZ / "deploy" / "respaldo" / "Dockerfile"
RAILWAYIGNORE = RAIZ / ".railwayignore"
GUIA_RAILWAY = RAIZ / "deploy" / "railway" / "README.md"
GUIA_DESPLIEGUE = RAIZ / "deploy" / "README.md"
OPERACION = RAIZ / "docs" / "plan" / "05_Operacion.md"
DEPENDABOT = RAIZ / ".github" / "dependabot.yml"
PYPROJECT = RAIZ / "pyproject.toml"
PREDESPLIEGUE = "uv run python scripts/predespliegue.py"
ETAPA2 = RAIZ / "deploy" / "etapa2-gcp"
# Dueño, repositorio y, si la acción vive en una carpeta suya (`actions/cache/save`), la carpeta.
ACCION_POR_SHA = r"[\w.-]+/[\w.-]+(?:/[\w.-]+)*@[0-9a-f]{40}"
DIGEST = r"@sha256:[0-9a-f]{64}"
LLAVE_PUBLICA_AGE = "age1snv8uknzuhdupcpkh8dljw39979dlcjdr0x9p5ck68xgeqn09y6qj267mk"


def instrucciones_dockerfile(texto: str) -> list[tuple[str, str]]:
    """`[(INSTRUCCION, argumentos)]` con las continuaciones `\\` unidas y sin comentarios."""
    lineas: list[str] = []
    pendiente = ""
    for cruda in texto.splitlines():
        linea = cruda.rstrip()
        if not pendiente and (not linea.strip() or linea.lstrip().startswith("#")):
            continue
        if linea.endswith("\\"):
            pendiente += linea[:-1] + " "
            continue
        lineas.append((pendiente + linea).strip())
        pendiente = ""
    resultado = []
    for linea in lineas:
        nombre, _, argumentos = linea.partition(" ")
        resultado.append((nombre.upper(), argumentos.strip()))
    return resultado


# --- registro del supervisor de uvicorn ---------------------------------------------------


def test_log_config_del_supervisor_produce_json_por_linea_sin_duplicar_manejadores() -> None:
    """Con `--workers N` uvicorn configura el registro con `--log-config` en el padre y en
    cada hijo; luego `configurar_registro()` corre al importar la aplicación. Las dos cosas
    deben dejar **un** manejador JSON en el raíz y nada de texto plano."""
    programa = """
import json, logging, logging.config, sys
logging.config.dictConfig(json.load(open(sys.argv[1], encoding="utf-8")))
logging.getLogger("uvicorn.error").info("Started parent process [%d]", 1)
logging.getLogger("uvicorn.error").error("Exception in ASGI application")
logging.getLogger("uvicorn.access").info("esto no debe salir")
from app.core.registro import NOMBRE_MANEJADOR, configurar_registro
configurar_registro()
logging.getLogger("uvicorn").warning("Started server process [%d]", 2)
raiz = logging.getLogger()
print(json.dumps({"manejadores": [h.get_name() for h in raiz.handlers]}))
"""
    resultado = subprocess.run(
        [sys.executable, "-c", programa, str(LOG_CONFIG)],
        capture_output=True,
        text=True,
        cwd=RAIZ,
        timeout=30,
        check=False,
    )
    assert resultado.returncode == 0, resultado.stderr
    lineas = [json.loads(linea) for linea in resultado.stdout.splitlines() if linea.strip()]
    mensajes = [linea.get("mensaje") for linea in lineas]
    assert "Started parent process [1]" in mensajes
    assert "Started server process [2]" in mensajes
    assert "esto no debe salir" not in mensajes
    assert "Exception in ASGI application" not in mensajes
    assert mensajes.count("Started server process [2]") == 1
    assert lineas[-1] == {"manejadores": ["carta_json"]}
    for linea in lineas[:-1]:
        assert {"ts", "nivel", "logger", "mensaje", "request_id"} <= set(linea)


def test_log_config_reutiliza_el_formateador_de_la_aplicacion() -> None:
    config = json.loads(LOG_CONFIG.read_text(encoding="utf-8"))
    assert config["version"] == 1
    assert config["disable_existing_loggers"] is False
    formateadores = {f.get("()") for f in config["formatters"].values()}
    assert formateadores == {"app.core.registro.FormateadorJson"}
    assert config["loggers"]["uvicorn.access"]["propagate"] is False


# --- Dockerfile y .dockerignore -----------------------------------------------------------


def test_dockerfile_multietapa_instruccion_por_instruccion() -> None:
    texto = DOCKERFILE.read_text(encoding="utf-8")
    # Sin `# syntax=`: no estaba fijado y sin cache mounts no hace falta (T-0.7).
    assert not texto.lstrip().startswith("# syntax=")
    instrucciones = instrucciones_dockerfile(texto)
    froms = [arg for ins, arg in instrucciones if ins == "FROM"]
    # Toda imagen externa, también una etapa intermedia nueva, con digest.
    for desde in froms:
        assert re.search(DIGEST + r"( AS \w+)?$", desde), desde
    for arg in (a for i, a in instrucciones if i == "COPY" and a.startswith("--from=")):
        origen = arg.split()[0].removeprefix("--from=")
        if origen not in {"frontend"}:  # las etapas propias no llevan digest
            assert re.search(DIGEST + "$", origen), origen
    # Tag legible (Dependabot lo sigue) + digest fijo (T-0.7): el build es reproducible.
    assert re.fullmatch(r"node:22-slim" + DIGEST + r" AS frontend", froms[0]), froms[0]
    assert re.fullmatch(r"python:3\.12-slim" + DIGEST + r" AS api", froms[-1]), froms[-1]

    copias = [arg for ins, arg in instrucciones if ins == "COPY"]
    assert any(
        re.match(r"--from=ghcr\.io/astral-sh/uv:0\.11\.32" + DIGEST + " ", arg) for arg in copias
    )
    assert not any(arg.split()[-2] == "." for arg in copias), "ninguna COPY con origen `.`"
    assert any("frontend/dist" in arg for arg in copias)

    runs = [arg for ins, arg in instrucciones if ins == "RUN"]
    syncs = [arg for arg in runs if "uv sync" in arg]
    assert syncs and all("--locked" in arg and "--no-dev" in arg for arg in syncs)
    assert not any("alembic upgrade" in arg for arg in runs)
    # Railway rechaza los cache mounts sin `id=s/<servicio>-…` (T-0.7): ninguno.
    assert not any("type=cache" in arg for arg in runs)
    assert all("--no-cache" in arg for arg in syncs), "la caché de uv no entra en la capa"

    usuarios = [arg for ins, arg in instrucciones if ins == "USER"]
    assert usuarios and usuarios[-1] not in ("root", "0")

    envs = " ".join(arg for ins, arg in instrucciones if ins == "ENV")
    for variable in ("PYTHONIOENCODING=utf-8", "PYTHONUNBUFFERED=1", "FORWARDED_ALLOW_IPS=*"):
        assert variable in envs, variable

    (healthcheck,) = [arg for ins, arg in instrucciones if ins == "HEALTHCHECK"]
    assert "/health" in healthcheck and "urlopen" in healthcheck

    (cmd,) = [arg for ins, arg in instrucciones if ins == "CMD"]
    partes = json.loads(cmd)
    assert partes[:2] == ["sh", "-c"]
    guion = partes[2]
    assert guion.startswith("case ")
    assert "exec uvicorn app.main:app" in guion
    assert '--workers "${WORKERS:-2}"' in guion
    assert '--port "${PORT:-8000}"' in guion
    assert "--log-config deploy/uvicorn_log.json" in guion
    # ADR-018 (T-3.20): las líneas de avisos no retienen el apagado; sin tope de concurrencia.
    assert "--timeout-graceful-shutdown 3" in guion
    assert "--limit-concurrency" not in guion
    assert "alembic" not in guion


def test_el_cmd_rechaza_workers_no_numerico_y_acepta_un_entero() -> None:
    instrucciones = instrucciones_dockerfile(DOCKERFILE.read_text(encoding="utf-8"))
    (cmd,) = [arg for ins, arg in instrucciones if ins == "CMD"]
    guion = json.loads(cmd)[2].replace("exec uvicorn", "exec echo uvicorn")
    entorno_base = {"PATH": "/usr/bin:/bin"}
    for malo in ("abc", "0", "2x", "-1"):
        r = subprocess.run(
            ["sh", "-c", guion],
            env={**entorno_base, "WORKERS": malo},
            capture_output=True,
            text=True,
        )
        assert r.returncode == 1, malo
        assert "WORKERS" in r.stderr
    r = subprocess.run(
        ["sh", "-c", guion],
        env={**entorno_base, "WORKERS": "4", "PORT": "9000"},
        capture_output=True,
        text=True,
    )
    assert r.returncode == 0
    assert "--port 9000 --workers 4" in r.stdout
    # Sin WORKERS, o vacía, vale el valor por defecto del brief: 2.
    for entorno in (entorno_base, {**entorno_base, "WORKERS": ""}):
        r = subprocess.run(["sh", "-c", guion], env=entorno, capture_output=True, text=True)
        assert r.returncode == 0 and "--port 8000 --workers 2" in r.stdout


# Los plazos publicados de cada proxy que puede ir delante, en segundos, con su fuente (leídas el
# 30 de diciembre de 2026). uvicorn tiene que cerrar después que todos: si cierra antes, una
# petición que el proxy mande en ese instante es un 502 que la aplicación nunca recibe (T-4.136;
# medido en docs/plan/perf/2026-12-30-conexion-callada.md). Los de Caddy y cloudflared son de la
# conexión con la aplicación; el de Railway no.
PLAZOS_DE_LOS_PROXIES_S = {
    # La única cifra que publica Railway, y es de la conexión del cliente con su borde («Edge
    # Traffic»); de la que tiene el borde con la aplicación no dice nada:
    # https://docs.railway.com/networking/public-networking/specs-and-limits
    "railway": 60,
    # `keepalive` de fábrica de reverse_proxy, la VM (deploy/vps/):
    # https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
    "caddy": 120,
    # `keepAliveTimeout` de fábrica, la otra salida de la VM (docker-compose.yml):
    # https://developers.cloudflare.com/tunnel/reference/origin-parameters/
    "cloudflared": 90,
}


def test_uvicorn_guarda_la_conexion_callada_mas_que_cualquier_proxy() -> None:
    instrucciones = instrucciones_dockerfile(DOCKERFILE.read_text(encoding="utf-8"))
    (cmd,) = [arg for ins, arg in instrucciones if ins == "CMD"]
    guion = json.loads(cmd)[2]
    # Una sola vez: repetido (también con comillas o con una variable) valdría el último.
    assert guion.count("--timeout-keep-alive") == 1, "sin el argumento, uvicorn cierra a los 5 s"
    assert guion.count("exec uvicorn") == 1
    # Y en la orden que de verdad arranca: no en una rama del `case` de antes, ni detrás de un `;`
    # o de un comentario, donde uvicorn no lo recibe.
    orden = guion[guion.index("exec uvicorn app.main:app") :]
    assert ";" not in orden and "#" not in orden
    plazo = re.search(r"--timeout-keep-alive[ =](\d+)(?!\S)", orden)
    assert plazo, "el plazo va escrito en el CMD, como número"
    assert int(plazo[1]) > max(PLAZOS_DE_LOS_PROXIES_S.values()), PLAZOS_DE_LOS_PROXIES_S
    # En la VM, `api` arranca con el CMD de la imagen: otra orden en el compose lo perdería.
    api = yaml.safe_load(COMPOSE_VPS.read_text(encoding="utf-8"))["services"]["api"]
    assert not {"command", "entrypoint"} & api.keys()
    # Con un `keepalive` propio en el Caddyfile, la cifra de Caddy de arriba ya no diría nada.
    caddy = [
        linea
        for linea in CADDYFILE.read_text(encoding="utf-8").splitlines()
        if not linea.lstrip().startswith("#")
    ]
    assert not [linea for linea in caddy if "keepalive" in linea]


# De docs/ entran a la imagen sólo los textos legales que se publican (ADR-027, T-4.112).
TEXTOS_EN_LA_IMAGEN = [f"docs/legal/{texto}.md" for texto in TEXTOS]


def test_la_imagen_copia_los_textos_legales_uno_por_uno() -> None:
    instrucciones = instrucciones_dockerfile(DOCKERFILE.read_text(encoding="utf-8"))
    de_docs = [a.split() for i, a in instrucciones if i == "COPY" and "docs/" in a]
    assert de_docs == [
        [*TEXTOS_EN_LA_IMAGEN, "docs/legal/"],
        ["docs/legal/versiones/", "docs/legal/versiones/"],
    ]
    for ruta in TEXTOS_EN_LA_IMAGEN:
        assert (RAIZ / ruta).is_file(), ruta
    assert (RAIZ / "docs/legal/versiones/indice.json").is_file()


def test_dockerignore_deja_fuera_secretos_datos_y_lo_que_no_entra_en_la_imagen() -> None:
    lineas = [
        linea.strip()
        for linea in DOCKERIGNORE.read_text(encoding="utf-8").splitlines()
        if linea.strip() and not linea.startswith("#")
    ]
    # Lo único que se reabre, archivo por archivo, y después de cerrar `docs/`.
    excepciones = [linea for linea in lineas if linea.startswith("!")]
    assert excepciones == [
        *(f"!{ruta}" for ruta in TEXTOS_EN_LA_IMAGEN),
        "!docs/legal/versiones/indice.json",
        "!docs/legal/versiones/*/*.md",
    ]
    assert lineas.index("docs/") < lineas.index(excepciones[0])
    patrones = set(lineas)
    # Los patrones van anclados a la raíz: lo que puede vivir en subcarpetas lleva `**/`.
    for patron in (
        "**/.env*",
        "datos/",
        ".venv/",
        "frontend/node_modules/",
        "frontend/dist/",
        "**/__pycache__/",
        "**/*.pyc",
        "**/.pytest_cache/",
        "**/.mypy_cache/",
        "**/.ruff_cache/",
        "**/.vite/",
        "tests/",
        "docs/",
        "prototipo/",
        "marketing/",
        "deploy/etapa2-gcp/",
        ".git/",
    ):
        assert patron in patrones, patron
    assert ".env*" not in patrones and "__pycache__/" not in patrones, (
        "sin `**/` no cubre subcarpetas"
    )
    for necesario in ("app/", "migrations/", "frontend/src/", "deploy/", "uv.lock", "frontend/"):
        assert necesario not in patrones, necesario


def test_ningun_archivo_de_app_sabe_en_que_proveedor_corre() -> None:
    for archivo in (RAIZ / "app").rglob("*.py"):
        texto = archivo.read_text(encoding="utf-8").lower()
        for proveedor in ("railway", "hetzner", "cloud run", "vultr"):
            assert proveedor not in texto, (archivo, proveedor)


# --- deploy/ ------------------------------------------------------------------------------


def test_compose_de_la_vm_es_valido_y_tiene_la_forma_acordada() -> None:
    compose = yaml.safe_load(COMPOSE_VPS.read_text(encoding="utf-8"))
    servicios = compose["services"]
    assert set(servicios) >= {"caddy", "api", "postgres", "migracion", "respaldo"}
    assert "caddy" in servicios["caddy"].get("profiles", []), "caddy es opcional (perfil)"
    assert (
        servicios["api"]["depends_on"]["migracion"]["condition"] == "service_completed_successfully"
    )
    assert servicios["migracion"]["depends_on"]["postgres"]["condition"] == "service_healthy"
    assert " ".join(servicios["migracion"]["command"]) == PREDESPLIEGUE
    assert any("postgresql/data" in v for v in servicios["postgres"]["volumes"])
    assert "ports" not in servicios["postgres"], "la base no se expone fuera del stack"
    assert all(str(p).startswith("127.0.0.1:") for p in servicios["api"]["ports"])
    assert servicios["postgres"]["environment"]["POSTGRES_PASSWORD"] == "${POSTGRES_PASSWORD:-}"
    # La imagen se construye si no está en el registro; `config` no necesita .env.
    for nombre in ("api", "migracion"):
        assert servicios[nombre]["build"] == {"context": "../..", "dockerfile": "Dockerfile"}
    for nombre in ("api", "migracion", "respaldo"):
        assert "env_file" not in servicios[nombre], "cada servicio recibe sólo sus variables"
    entorno_api = servicios["api"]["environment"]
    entorno_respaldo = servicios["respaldo"]["environment"]
    assert "POSTGRES_PASSWORD" not in entorno_api and "RESPALDO_CLAVE_AGE" not in entorno_api
    assert "SECRET_KEY" not in entorno_respaldo and "ANTHROPIC_API_KEY" not in entorno_respaldo
    assert {
        "DATABASE_URL",
        "SECRET_KEY",
        "ENTORNO",
        "DOMINIO",
        "DOMINIO_PANEL",  # T-4.39: sin ella la API no arranca fuera de desarrollo
        "WORKERS",
        "R2_URL_PUBLICA",
        "SECRETO_DEL_BORDE",  # T-2.8: sin ella la API no arranca fuera de desarrollo
        # T-2.8, ronda 3, B2: la rotación del paso K.7 también en la VM.
        "SECRETO_DEL_BORDE_NUEVO",
    } <= set(entorno_api)
    assert entorno_api["SECRETO_DEL_BORDE_NUEVO"] == "${SECRETO_DEL_BORDE_NUEVO:-}"
    assert "SECRETO_DEL_BORDE" not in entorno_respaldo
    assert "SECRETO_DEL_BORDE_NUEVO" not in entorno_respaldo
    # Ronda 3, C3: `migracion` importa `Settings`, que valida R2, DOMINIO y el secreto del borde
    # fuera de desarrollo; con menos variables que `api` fallaba y `api` nunca arrancaba.
    assert servicios["migracion"]["environment"] == entorno_api
    assert {"DATABASE_URL", "RESPALDO_CLAVE_AGE", "RESPALDO_DIAS", "R2_BUCKET_PRIVADO"} <= set(
        entorno_respaldo
    )
    texto = COMPOSE_VPS.read_text(encoding="utf-8")
    assert "password" not in texto.lower().replace("postgres_password", "")


def test_cloud_init_endurece_la_vm_y_programa_el_respaldo() -> None:
    texto = CLOUD_INIT.read_text(encoding="utf-8")
    assert texto.splitlines()[0] == "#cloud-config"
    config = yaml.safe_load(texto)
    assert config["ssh_pwauth"] is False
    assert config["disable_root"] is True
    permitidos = {
        linea.removeprefix("ufw allow ").strip()
        for linea in config["runcmd"]
        if isinstance(linea, str) and linea.startswith("ufw allow ")
    }
    assert permitidos <= {"22/tcp", "80/tcp", "443/tcp", "443/udp"}
    assert any("ufw --force enable" in str(linea) for linea in config["runcmd"])
    cron = [a for a in config["write_files"] if a["path"] == "/etc/cron.d/carta-respaldo"]
    assert cron and "docker compose run --rm respaldo" in cron[0]["content"]
    assert "0 * * * * carta" in cron[0]["content"]
    assert not re.search(r"ssh-ed25519 AAAA", texto), "sin llaves reales"


def test_caddyfile_solo_hace_proxy_y_tls() -> None:
    texto = CADDYFILE.read_text(encoding="utf-8")
    directivas = [
        linea.strip().split()[0]
        for linea in texto.splitlines()
        if linea.strip() and not linea.strip().startswith("#")
    ]
    assert "header" not in directivas, "las cabeceras las pone la aplicación"
    assert "reverse_proxy api:8000" in texto
    # T-4.39: las dos direcciones van a la misma API, que decide por `Host`. Caddy sólo ve las
    # variables que el compose le pasa: una que falte deja el nombre vacío y no arranca.
    assert re.search(r"(?m)^\{\$DOMINIO\}, \{\$DOMINIO_PANEL\} \{$", texto)
    caddy = yaml.safe_load(COMPOSE_VPS.read_text(encoding="utf-8"))["services"]["caddy"]
    assert set(re.findall(r"\{\$(\w+)", texto)) <= set(caddy["environment"])
    assert "header_up" not in texto, "el `Host` llega a la API tal como lo mandó el navegador"


def test_ci_tiene_el_job_imagen_con_el_verificar_del_brief() -> None:
    texto = CI.read_text(encoding="utf-8")
    ci = yaml.safe_load(texto)
    imagen = ci["jobs"]["imagen"]
    assert "needs" not in imagen, "corre en paralelo con `calidad`"
    pasos = "\n".join(paso.get("run", "") for paso in imagen["steps"])
    for fragmento in (
        "docker build -t carta:test .",
        "docker run -d -p 127.0.0.1:8000:8000 --env-file .env.example -e ENTORNO=pruebas",
        "curl -sf localhost:8000/health",
        '<div id="app"',
        "content-security-policy",
        "docker compose -f deploy/vps/docker-compose.yml config",
        "content-type: font/woff2",
        "cache-control: no-store",
        "docker build -t carta-respaldo:test deploy/respaldo",
        "docker exec carta-test uv run python scripts/predespliegue.py",
        "python3 scripts/comprobar_cabeceras.py --local",
    ):
        assert fragmento in pasos, fragmento
    for job in ci["jobs"].values():
        for paso in job["steps"]:
            assert "secrets." not in json.dumps(paso), "los jobs no usan secretos"
            if "uses" in paso:
                assert re.fullmatch(ACCION_POR_SHA, paso["uses"]), paso["uses"]


def test_la_base_de_la_ci_no_espera_al_disco_y_dice_quien_retiene() -> None:
    """Una parada del disco de la máquina detenía el `COMMIT` de otra base y dejaba en rojo una
    carrera que no se había equivocado (04 §11, 30 de diciembre de 2026)."""
    servicios = [
        job["services"]["postgres"]["env"]
        for job in yaml.safe_load(CI.read_text(encoding="utf-8"))["jobs"].values()
        if "postgres" in job.get("services", {})
    ]
    assert len(servicios) >= 5
    for env in servicios:
        ajustes = env.get("POSTGRES_INITDB_ARGS", "")
        for ajuste in ("fsync=off", "log_lock_waits=on", "log_min_duration_statement=1000"):
            assert f"-c {ajuste}" in ajustes, ajuste


@pytest.mark.ac("AC-43.19")
def test_ci_no_puede_saltarse_ni_tragarse_la_comprobacion_de_cabeceras() -> None:
    imagen = yaml.safe_load(CI.read_text(encoding="utf-8"))["jobs"]["imagen"]
    (paso,) = [p for p in imagen["steps"] if "comprobar_cabeceras.py" in p.get("run", "")]
    for nodo in (paso, imagen):
        assert "continue-on-error" not in nodo and "if" not in nodo
    assert "||" not in paso["run"] and "set +e" not in paso["run"]
    assert paso["run"].strip().startswith("python3 scripts/comprobar_cabeceras.py --local")


def test_ci_no_cancela_la_corrida_de_otro_evento_sobre_la_misma_punta() -> None:
    """La regla de `master` cuenta un trabajo exigido cancelado como no pasado.

    Con un grupo común, abrir el PR cancelaba la corrida del push sobre la misma punta y el PR
    no se podía fusionar con la corrida del PR en verde (04 §11, 15 de diciembre de 2026).
    """
    concurrencia = yaml.safe_load(CI.read_text(encoding="utf-8"))["concurrency"]
    grupo = concurrencia["group"]
    assert "github.event_name" in grupo, "push y pull_request no comparten grupo"
    assert "github.head_ref || github.ref_name" in grupo, "una corrida por rama y evento"
    assert concurrencia["cancel-in-progress"] == "${{ github.ref != 'refs/heads/master' }}"


def test_script_de_respaldo_falla_pronto_y_no_trae_secretos() -> None:
    texto = RESPALDAR.read_text(encoding="utf-8")
    assert texto.startswith("#!/bin/sh")
    assert "set -eu" in texto
    assert "pg_dump" in texto and "age" in texto and "rclone" in texto
    for variable in (
        "DATABASE_URL",
        "RESPALDO_CLAVE_AGE",
        "R2_BUCKET_PRIVADO",
        "RESPALDO_DIAS",
        "PGPASSWORD",
    ):
        assert variable in texto, variable
    assert not re.search(r"(AKIA|age1[a-z0-9]{50,})", texto)
    resultado = subprocess.run(["sh", "-n", str(RESPALDAR)], capture_output=True, text=True)
    assert resultado.returncode == 0, resultado.stderr


def test_imagen_de_respaldo_fija_su_base_por_digest() -> None:
    instrucciones = instrucciones_dockerfile(DOCKERFILE_RESPALDO.read_text(encoding="utf-8"))
    (base,) = [arg for ins, arg in instrucciones if ins == "FROM"]
    assert re.fullmatch(r"alpine:3\.\d+" + DIGEST, base), base


def test_imagen_de_respaldo_usa_el_cliente_18_de_la_base_de_railway() -> None:
    """La base de la plantilla de Railway es PostgreSQL 18 y `pg_dump` se niega a volcar un
    servidor más nuevo que él: el cliente de la imagen es 18, y la versión se afirma al
    construir y en la CI (en Alpine el `pg_dump` del PATH depende de qué versión queda)."""
    texto = DOCKERFILE_RESPALDO.read_text(encoding="utf-8")
    instrucciones = instrucciones_dockerfile(texto)
    (base,) = [arg for ins, arg in instrucciones if ins == "FROM"]
    assert re.fullmatch(r"alpine:3\.\d+@sha256:[0-9a-f]{64}", base), base
    assert re.findall(r"postgresql\d+-client", texto) == ["postgresql18-client"]
    comprobaciones = [
        arg for ins, arg in instrucciones if ins == "RUN" and "pg_dump --version" in arg
    ]
    assert comprobaciones and all(r"PostgreSQL) 18\." in arg for arg in comprobaciones)
    paso = next(
        p
        for p in yaml.safe_load(CI.read_text(encoding="utf-8"))["jobs"]["imagen"]["steps"]
        if p.get("name") == "Imagen de respaldo"
    )
    assert "pg_dump --version | grep -q 'PostgreSQL) 18\\.'" in paso["run"]


# --- T-0.7: Railway ----------------------------------------------------------------------


def _deploy() -> dict:
    flujo = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))
    assert isinstance(flujo, dict)
    return flujo


def _disparadores(flujo: dict) -> dict:
    # PyYAML (YAML 1.1) lee la clave `on` como el booleano True.
    disparadores = flujo.get("on", flujo.get(True))
    assert isinstance(disparadores, dict)
    return disparadores


def _pasos(job: dict) -> str:
    return "\n".join(paso.get("run", "") for paso in job["steps"])


def _checkouts(job: dict) -> list[dict]:
    return [p for p in job["steps"] if p.get("uses", "").startswith("actions/checkout@")]


def test_no_hay_config_as_code_de_railway() -> None:
    """Railway no lee `railway.toml`/`railway.json` en servicios nuevos y deja de leerlos en
    todos el 2026-12-01: un archivo así sería configuración muerta que parece viva."""
    for nombre in ("railway.toml", "railway.json"):
        assert not (RAIZ / nombre).exists(), nombre


def test_deploy_dispara_en_etiquetas_v_y_a_mano_con_la_etiqueta() -> None:
    disparadores = _disparadores(_deploy())
    assert set(disparadores) == {"push", "workflow_dispatch"}
    assert disparadores["push"] == {"tags": ["v*"]}, "sólo etiquetas: nada de ramas"
    entrada = disparadores["workflow_dispatch"]["inputs"]["etiqueta"]
    assert entrada["required"] is True and entrada["type"] == "string"


def test_deploy_trabajos_permisos_y_secretos_minimos() -> None:
    texto = DEPLOY.read_text(encoding="utf-8")
    assert set(re.findall(r"secrets\.(\w+)", texto)) == {"RAILWAY_TOKEN"}
    flujo = _deploy()
    assert flujo["permissions"] == {"contents": "read"}
    assert flujo["concurrency"]["cancel-in-progress"] is False, "un despliegue nunca cancela otro"
    # Con `shell: bash` explícito GitHub usa `bash -eo pipefail`: un `curl | grep` roto falla.
    assert flujo["defaults"] == {"run": {"shell": "bash"}}
    trabajos = flujo["jobs"]
    assert set(trabajos) == {"verificar", "produccion", "humo", "publicar"}
    assert trabajos["verificar"]["permissions"] == {"contents": "read", "actions": "read"}
    assert trabajos["humo"]["permissions"] == {"contents": "read"}
    assert trabajos["publicar"]["permissions"] == {"contents": "read", "packages": "write"}
    # `deployments: read` es para la guarda de los 30 días (B54, T-4.112); nada más.
    assert trabajos["produccion"]["permissions"] == {"contents": "read", "deployments": "read"}
    # RAILWAY_TOKEN es secreto del Environment `produccion` de GitHub, no del repositorio.
    # La dirección lleva el commit de la etiqueta, no el de la corrida (T-4.112).
    assert trabajos["produccion"]["environment"] == {
        "name": "produccion",
        "url": "https://carta.cooking/?version=${{ needs.verificar.outputs.sha }}",
    }
    for nombre, job in trabajos.items():
        if nombre != "produccion":
            assert "environment" not in job, nombre
            assert "RAILWAY_TOKEN" not in json.dumps(job), nombre


def test_deploy_pasos_sin_interpolar_en_run_y_acciones_por_sha() -> None:
    for nombre, job in _deploy()["jobs"].items():
        for paso in job["steps"]:
            if "uses" in paso:
                assert re.fullmatch(ACCION_POR_SHA, paso["uses"]), paso["uses"]
            # Inyección: nada se interpola dentro de un `run`; todo viaja por `env`.
            assert "${{" not in paso.get("run", ""), (nombre, paso.get("name"))
        for checkout in _checkouts(job):
            assert checkout["with"]["persist-credentials"] is False, nombre


def test_deploy_cada_trabajo_saca_el_commit_verificado() -> None:
    trabajos = _deploy()["jobs"]
    (propio,) = _checkouts(trabajos["verificar"])
    assert propio["with"]["ref"].startswith("refs/tags/")
    assert propio["with"]["fetch-depth"] == 0, "merge-base necesita la historia"
    for nombre in ("produccion", "humo", "publicar"):
        for checkout in _checkouts(trabajos[nombre]):
            assert checkout["with"]["ref"] == "${{ needs.verificar.outputs.sha }}", nombre
    assert _checkouts(trabajos["produccion"]) and _checkouts(trabajos["publicar"])


def test_deploy_exige_ci_en_verde_master_y_etiqueta_semver() -> None:
    trabajos = _deploy()["jobs"]
    assert trabajos["produccion"]["needs"] == "verificar"
    # `humo` baja el código del SHA que verificó `verificar` (spec 005 §8, T-4.43).
    assert trabajos["humo"]["needs"] == ["verificar", "produccion"]
    # `:latest` en GHCR sólo se mueve si producción quedó desplegada.
    assert {"verificar", "produccion"} <= set(trabajos["publicar"]["needs"])
    # La imagen se publica aunque `humo` salga en rojo: producción ya está sirviendo ese código.
    assert "humo" not in trabajos["publicar"]["needs"]
    # Con un `if`, un *Rollback* a mano (`workflow_dispatch`) podría quedarse sin humo (AC-43.19).
    assert "if" not in trabajos["humo"]
    pasos = trabajos["verificar"]["steps"]
    (ci,) = [p for p in pasos if "actions/workflows/ci.yml/runs" in p.get("run", "")]
    assert "status=success" in ci["run"]
    assert re.search(r"if \[.*\]; then.*\n.*exit 1", ci["run"], re.S), ci["run"]
    guion = _pasos(trabajos["verificar"])
    assert 'merge-base --is-ancestor "$SHA" origin/master' in guion
    assert "exit 1" in guion.split("merge-base --is-ancestor", 1)[1]
    (validar,) = [p for p in pasos if "=~" in p.get("run", "")]
    patron = re.search(r"\[\[ \"\$ETIQUETA\" =~ (\S+) \]\]", validar["run"])
    assert patron, validar["run"]
    # En el `=~` de bash `$` es el final de la cadena; en Python `\Z`.
    expresion = re.compile(patron.group(1).removesuffix("$") + r"\Z")
    for buena in ("v0.0.1", "v1.2.3", "v1.0.0-rc.1"):
        assert expresion.match(buena), buena
    malas = ("v1", "1.0.0", "v1.0.0;rm", "v1.0.0 x", "main", "v1.0.0\n")
    for mala in (*malas, "xv1.0.0", "a v1.0.0", "v1.0.0-"):
        assert not expresion.search(mala), mala


def test_deploy_instala_la_cli_fijada_y_despliega_sin_tragarse_errores() -> None:
    trabajos = _deploy()["jobs"]
    produccion = trabajos["produccion"]
    texto = json.dumps(produccion)
    assert re.search(r'"RAILWAY_CLI_VERSION": "\d+\.\d+\.\d+"', texto)
    assert re.search(r'"RAILWAY_CLI_SHA256": "[0-9a-f]{64}"', texto)
    guion = _pasos(produccion)
    assert "sha256sum -c" in guion
    assert "railway up --environment produccion --service api" in guion
    # Staging no se despliega desde aquí: lo hace Railway desde la rama del panel.
    assert "staging" not in guion
    for nombre in ("produccion", "humo"):
        for paso in trabajos[nombre]["steps"]:
            assert "continue-on-error" not in paso, (nombre, paso.get("name"))
            guion = paso.get("run", "")
            assert "|| true" not in guion and "set +e" not in guion, (nombre, paso.get("name"))
        assert "continue-on-error" not in trabajos[nombre]


def test_humo_en_su_propio_trabajo_contra_la_url_de_la_variable() -> None:
    humo = _deploy()["jobs"]["humo"]
    assert humo["env"]["URL_PRODUCCION"] == "https://carta.cooking"
    assert "secrets." not in json.dumps(humo)
    guion = _pasos(humo)
    curls = [linea for linea in guion.splitlines() if "curl " in linea]
    assert curls and all('"$URL_PRODUCCION' in linea for linea in curls), curls
    (sondas,) = [p["run"] for p in humo["steps"] if "curl " in p.get("run", "")]
    assert "https://carta.cooking" not in sondas, "la URL sale de la variable"
    for fragmento in ('/health"', '/ready"', "content-security-policy", "strict-transport"):
        assert fragmento in guion, fragmento
    assert 'curl -sI "$URL_PRODUCCION/" | grep -i content-security-policy' in guion


def _paso_de_cabeceras() -> str:
    humo = _deploy()["jobs"]["humo"]
    pasos = [p for p in humo["steps"] if "comprobar_cabeceras.py" in p.get("run", "")]
    (paso,) = pasos
    assert "if" not in paso, "sólo la etiqueta decide si se salta, y lo dice"
    return str(paso["run"])


def _correr_paso_de_cabeceras(
    carpeta: Path, etiqueta: str, ruta: str | None = None
) -> subprocess.CompletedProcess[str]:
    """El paso tal cual, con las banderas que usa GitHub con `shell: bash`."""
    guion = carpeta / "paso.sh"
    guion.write_text(_paso_de_cabeceras(), encoding="utf-8")
    entorno = {"PATH": ruta or os.environ["PATH"], "ETIQUETA": etiqueta}
    return subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", str(guion)],
        cwd=carpeta,
        env=entorno,
        capture_output=True,
        text=True,
        timeout=30,
    )


@pytest.mark.ac("AC-43.18")
def test_deploy_comprueba_las_cabeceras_de_las_dos_direcciones(tmp_path: Path) -> None:
    pasos = _deploy()["jobs"]["humo"]["steps"]
    posiciones = {
        "checkout": next(i for i, p in enumerate(pasos) if "uses" in p),
        "cabeceras": next(
            i for i, p in enumerate(pasos) if "comprobar_cabeceras" in p.get("run", "")
        ),
    }
    assert posiciones["checkout"] < posiciones["cabeceras"], "sin el código no hay guion"
    falso = tmp_path / "bin"
    falso.mkdir()
    (falso / "python3").write_text('#!/bin/sh\necho "$@"\nexit 7\n', encoding="utf-8")
    (falso / "python3").chmod(0o755)
    hecho = _correr_paso_de_cabeceras(tmp_path, "v0.3.0", f"{falso}:{os.environ['PATH']}")
    assert hecho.returncode == 7, "el rojo del guion es el rojo del paso"
    assert hecho.stdout.split() == [
        "scripts/comprobar_cabeceras.py",
        "--carta",
        "https://carta.cooking",
        "--panel",
        "https://panel.carta.cooking",
    ]


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize("etiqueta", ["v0.1.0", "v0.1.9", "v0.2.0", "v0.2.7", "v0.2.0-rc.1"])
def test_deploy_salta_las_cabeceras_solo_en_las_versiones_de_antes(
    tmp_path: Path, etiqueta: str
) -> None:
    """Un *Rollback* a una versión sin el guion no puede salir en rojo por eso."""
    hecho = _correr_paso_de_cabeceras(tmp_path, etiqueta)
    assert hecho.returncode == 0, hecho.stderr
    assert "es anterior a esta comprobación" in hecho.stdout


@pytest.mark.ac("AC-43.19")
@pytest.mark.parametrize(
    "etiqueta", ["v0.3.0", "v0.3.1", "v0.10.0", "v0.20.0", "v1.0.0", "v1.2.0", "v10.1.0", ""]
)
def test_deploy_sin_el_guion_sale_en_rojo(tmp_path: Path, etiqueta: str) -> None:
    """La lista de etiquetas que se saltan es cerrada: fuera de ella, sin archivo no hay verde."""
    hecho = _correr_paso_de_cabeceras(tmp_path, etiqueta)
    assert hecho.returncode != 0, hecho.stdout
    assert "es anterior" not in hecho.stdout


def test_deploy_la_lista_de_etiquetas_que_se_saltan_es_cerrada() -> None:
    patrones = re.findall(r"^\s*(v\S*)\)\s*$", _paso_de_cabeceras(), re.M)
    assert patrones == ["v0.1.*|v0.2.*"]


def test_publicar_sube_la_imagen_a_ghcr_con_la_etiqueta_y_latest() -> None:
    publicar = _deploy()["jobs"]["publicar"]
    guion = _pasos(publicar)
    assert "docker login ghcr.io" in guion and "--password-stdin" in guion
    assert publicar["env"]["IMAGEN"] == "ghcr.io/klvinlopez/carta"
    assert publicar["env"]["IMAGEN_RESPALDO"] == "ghcr.io/klvinlopez/carta-respaldo"
    lineas = {linea.strip() for linea in guion.splitlines()}
    for push in (
        'docker push "$IMAGEN:$ETIQUETA"',
        'docker push "$IMAGEN:latest"',
        'docker push "$IMAGEN_RESPALDO:$ETIQUETA"',
        'docker push "$IMAGEN_RESPALDO:latest"',
    ):
        assert push in lineas, push
    assert "org.opencontainers.image.source" in guion
    ultimo = publicar["steps"][-1]
    assert "docker logout" in ultimo["run"] and ultimo["if"] == "always()"


def test_dependabot_vigila_actions_y_las_dos_imagenes_docker() -> None:
    config = yaml.safe_load(DEPENDABOT.read_text(encoding="utf-8"))
    vigilados = {(u["package-ecosystem"], u["directory"]) for u in config["updates"]}
    assert {
        ("github-actions", "/"),
        ("docker", "/"),
        ("docker", "/deploy/respaldo"),
    } <= vigilados


def test_build_system_fijado() -> None:
    """El segundo `uv sync` construye `carta` con el backend de `[build-system]`, que no está
    en `uv.lock`: sin versión exacta, el build de la imagen no es reproducible."""
    import tomllib

    requisitos = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))["build-system"]["requires"]
    assert requisitos and all("==" in r for r in requisitos), requisitos


def test_railwayignore_no_deja_fuera_nada_que_copie_el_dockerfile() -> None:
    patrones = {
        linea.strip()
        for linea in RAILWAYIGNORE.read_text(encoding="utf-8").splitlines()
        if linea.strip() and not linea.startswith("#")
    }
    for pesado in (
        "/marketing/",
        "/docs/*",
        "/prototipo/",
        "/stitch/",
        "/tests/",
        "/datos/",
        "/.venv/",
        "**/.env*",
    ):
        assert pesado in patrones, pesado
    # Sintaxis de .gitignore: una carpeta sin `/` delante coincide a cualquier profundidad
    # (`pruebas/` taparía frontend/src/pruebas/). Todas ancladas salvo las `**/`.
    for patron in patrones:
        assert patron.removeprefix("!").startswith(("/", "**/")), patron
    instrucciones = instrucciones_dockerfile(DOCKERFILE.read_text(encoding="utf-8"))
    copiados = {
        origen.rstrip("/")
        for ins, arg in instrucciones
        if ins == "COPY" and not arg.startswith("--from")
        for origen in arg.split()[:-1]
    }
    copiados |= {"Dockerfile", "uv.lock", "pyproject.toml", "scripts/predespliegue.py"}
    for ruta in copiados:
        for patron in patrones:
            if patron.startswith("!") or ruta.startswith("docs/"):
                continue  # los textos los comprueba la prueba de abajo, con git
            limpio = patron.strip("/")
            assert not (ruta == limpio or ruta.startswith(limpio + "/")), (ruta, patron)


def test_railway_sube_de_docs_solo_los_textos_que_se_publican(tmp_path: Path) -> None:
    """Con la semántica de `.gitignore`, que es la de `.railwayignore`: de una carpeta excluida no
    se recupera nada, así que la regla se prueba con git y no leyendo patrones."""
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True, timeout=60)
    (tmp_path / ".gitignore").write_text(RAILWAYIGNORE.read_text(encoding="utf-8"))
    deben_subir = [
        *TEXTOS_EN_LA_IMAGEN,
        "docs/legal/versiones/indice.json",
        "docs/legal/versiones/terminos/1.md",
    ]
    no_suben = [
        "docs/legal/hoja-para-revisar.md",
        "docs/legal/inventario-de-datos.md",
        "docs/legal/LEEME.md",
        "docs/legal/.env",
        "docs/legal/versiones/.env",
        "docs/piloto/acuerdo.md",
        "docs/plan/README.md",
        "docs/nuevo.md",
    ]
    rutas = [*deben_subir, *no_suben]
    for ruta in rutas:
        (tmp_path / ruta).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / ruta).touch()
    hecho = subprocess.run(
        ["git", "-C", str(tmp_path), "-c", "core.excludesFile=/dev/null", "check-ignore", *rutas],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert sorted(hecho.stdout.split()) == sorted(no_suben)


def test_terraform_vive_en_el_anexo_de_la_etapa_2() -> None:
    assert not (RAIZ / "terraform").exists()
    assert (ETAPA2 / "main.tf").is_file()
    assert "no se usa en la v1" in (ETAPA2 / "README.md").read_text(encoding="utf-8")


def test_el_comando_previo_es_el_script_de_predespliegue() -> None:
    """`alembic upgrade head` a secas falla cuando la base va por delante del código (rollback
    por etiqueta); el comando previo es `scripts/predespliegue.py` en todos los sitios."""
    assert (RAIZ / "scripts" / "predespliegue.py").is_file()
    for archivo in (GUIA_RAILWAY, GUIA_DESPLIEGUE, OPERACION):
        texto = archivo.read_text(encoding="utf-8")
        assert PREDESPLIEGUE in texto, archivo
        assert "`uv run alembic upgrade head`" not in texto, archivo


def test_guias_de_despliegue_dicen_que_poner() -> None:
    guia = GUIA_RAILWAY.read_text(encoding="utf-8")
    for fragmento in (
        "/health",
        "0 * * * *",
        "${{Postgres.DATABASE_URL}}",
        "staging.carta.cooking",
        "| `master` |",  # la rama que sigue staging (PR #1 fusionado)
        "VITE_FIREBASE_API_KEY",  # la app web de Firebase se hornea en la imagen
        "ANTHROPIC_API_KEY=<",  # la importación (T-1.8/T-1.9) ya la necesita
        "console.firebase.google.com",
        "Authorized domains",
        "console.anthropic.com",
        "carta-publico-staging",
        "carta-privado-produccion",
        "https://img-staging.carta.cooking",
        "https://img.carta.cooking",
        "RESPALDO_DIAS=30",
        "WORKERS=2",
        "/deploy/respaldo/**",
        "Wait for CI",
        "openssl rand -base64 32",
        "RandomNumberGenerator",
        "Account ID",
        "TXT",
        "Environments",
        "Environment secrets",
    ):
        assert fragmento in guia, fragmento
    pasos = GUIA_DESPLIEGUE.read_text(encoding="utf-8")
    for fragmento in ("git tag", "git push origin", "Rollback", "deploy.yml", "workflow_dispatch"):
        assert fragmento in pasos, fragmento
    # La llave PÚBLICA de age de Calvin va escrita (la misma en los dos ambientes).
    assert guia.count(f"RESPALDO_CLAVE_AGE={LLAVE_PUBLICA_AGE}") == 2


PALABRA_SECRETA = re.compile(r"TOKEN|SECRET|KEY|PASSWORD|CLAVE", re.I)
VALOR_LARGO = re.compile(r"[A-Za-z0-9_+/=-]{32,}")
PERMITIDOS = re.compile(r"<[^>]*>|\$\{\{[^}]*\}\}|" + re.escape(LLAVE_PUBLICA_AGE))
TOKEN_GITHUB = re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}")
UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)


def test_guias_de_despliegue_no_traen_secretos() -> None:
    archivos = [*sorted((RAIZ / "deploy").rglob("*.md")), OPERACION]
    for archivo in archivos:
        for numero, linea in enumerate(archivo.read_text(encoding="utf-8").splitlines(), 1):
            donde = f"{archivo.relative_to(RAIZ)}:{numero}"
            assert "AGE-SECRET-KEY-" not in linea.upper(), donde
            assert not TOKEN_GITHUB.search(linea), donde
            assert not UUID.search(linea), donde
            if PALABRA_SECRETA.search(linea):
                assert not VALOR_LARGO.search(PERMITIDOS.sub("", linea)), donde
            otras = set(re.findall(r"age1[a-z0-9]{50,}", linea)) - {LLAVE_PUBLICA_AGE}
            assert not otras, donde


def test_caddy_no_registra_cabeceras_ni_el_codigo_de_mesa() -> None:
    """T-2.8 (ronda 2, B4): el log de acceso de Caddy escribe todas las cabeceras salvo Cookie
    y Authorization, y la URI entera. Se borran **todas** las cabeceras (la secreta del borde,
    la IP del comensal en X-Forwarded-For, True-Client-Ip, Cf-Connecting-Ip y Cf-Pseudo-Ipv4, y
    el Referer con la URL de la mesa) y la URI de la mesa se tacha como en `peticion.py`. Se
    quedan `remote_ip` y `client_ip`, que 02 §12 permite. Validado con Caddy 2.11.9 (04 §11)."""
    texto = (RAIZ / "deploy" / "vps" / "Caddyfile").read_text(encoding="utf-8")
    sin_comentarios = "\n".join(linea.split("#", 1)[0] for linea in texto.splitlines())
    assert "format json" not in sin_comentarios, "sin filtro, las cabeceras van al log"
    assert "format filter" in sin_comentarios
    assert "request>headers delete" in sin_comentarios
    # T-4.39: el `Location` de la mudanza repite el enlace de acceso del dueño con su código.
    assert "resp_headers>Location delete" in sin_comentarios
    linea_uri = next(
        linea.strip() for linea in sin_comentarios.splitlines() if "/m/<codigo>" in linea
    )
    patron, reemplazo = re.findall(r'"([^"]*)"', linea_uri)
    assert reemplazo == "/m/<codigo>"
    compilado = re.compile(patron.replace("(?is)", ""), re.IGNORECASE | re.DOTALL)
    codigo = "AbCdEfGhIjKlMnOpQrStUv"
    for uri in (f"/m/{codigo}/menu", f"//M/{codigo}?x=1", "/m", f"/m/{codigo}"):
        assert compilado.sub(reemplazo, uri) == "/m/<codigo>", uri
    for uri in ("/manifest.webmanifest", "/menu", "/api/v1/p/menu/la-ceiba", "/admin/m/x"):
        assert compilado.sub(reemplazo, uri) == uri, uri


def test_caddy_tacha_el_codigo_en_cualquier_segmento_como_peticion_py() -> None:
    """T-2.8, ronda 3, C2: como `peticion.ruta_para_log`, además de `/m/…` se tacha cualquier
    segmento de 22 caracteres de `token_urlsafe`. Las reglas de `multi_regexp` se aplican en
    orden con la semántica de Go (`ReplaceAllString`, sin solapes), que aquí reproduce
    `re.sub`; la segunda regla va dos veces para dos códigos seguidos. Validado con Caddy
    2.11.9 (04 §11)."""
    texto = (RAIZ / "deploy" / "vps" / "Caddyfile").read_text(encoding="utf-8")
    sin_comentarios = "\n".join(linea.split("#", 1)[0] for linea in texto.splitlines())
    bloque = sin_comentarios[sin_comentarios.index("request>uri multi_regexp {") :]
    lineas = bloque.splitlines()[1:]
    lineas = lineas[: next(i for i, linea in enumerate(lineas) if linea.strip() == "}")]
    reglas = [re.findall(r'"([^"]*)"', linea) for linea in lineas]
    assert all(linea.strip().startswith("regexp ") for linea in lineas)
    assert len(reglas) == 4

    def tachar(uri: str) -> str:
        for patron, reemplazo in reglas:
            # Caddy escribe `${1}`; Python, `\g<1>`. `(?is)` va en las banderas.
            compilado = re.compile(re.sub(r"^\(\?is?\)", "", patron), re.IGNORECASE | re.DOTALL)
            uri = compilado.sub(reemplazo.replace("${1}", r"\g<1>"), uri)
        return uri

    codigo = "AbCdEfGhIjKlMnOpQrStUv"
    assert tachar(f"/api/v1/p/x/{codigo}") == "/api/v1/p/x/<codigo>"
    assert tachar(f"/api/v1/p/x/{codigo}/y?z=1") == "/api/v1/p/x/<codigo>/y?z=1"
    assert tachar(f"/a/{codigo}/{codigo}/{codigo}?q") == "/a/<codigo>/<codigo>/<codigo>?q"
    assert tachar(f"/m/{codigo}/menu") == "/m/<codigo>"
    for intacta in ("/api/v1/p/menu/la-ceiba", f"/api/v1/p/x/{codigo}xx", "/manifest.webmanifest"):
        assert tachar(intacta) == intacta, intacta
    # T-4.39: el código de acceso del dueño, suelto o dentro de otro enlace codificado.
    acceso = "Zz9_-secreto.del%2Bdueno"
    assert (
        tachar(f"/admin/acceso?apiKey=x&oobCode={acceso}&mode=signIn")
        == "/admin/acceso?apiKey=x&oobCode=<codigo>&mode=signIn"
    )
    for uri in (
        f"/admin/acceso?oobCode={acceso}",
        f"/admin/acceso?OOBCODE={acceso}",
        f"/admin/x?link=https%3A%2F%2Fa.b%2F%3FoobCode%3D{acceso}%26mode%3DsignIn&z=1",
    ):
        assert "secreto" not in tachar(uri), uri
        assert "<codigo>" in tachar(uri), uri


def test_la_guia_del_borde_genera_el_secreto_despues_de_todo_lo_que_se_copia() -> None:
    """T-2.8 (ronda 2, B2): el secreto viaja en el portapapeles y cualquier copia posterior lo
    sustituye. En el paso K, los bloques que generan el valor (`Set-Clipboard`, `pbcopy`) van
    después de todo bloque que haya que copiar antes de pegarlo, y los nombres se escriben."""
    guia = (RAIZ / "deploy" / "railway" / "README.md").read_text(encoding="utf-8")
    seccion = guia[guia.index("## K. La cabecera secreta del borde") :]
    siguiente = seccion.find("\n## ", 1)
    seccion = seccion if siguiente == -1 else seccion[:siguiente]
    hasta_pegar = seccion[: seccion.index("4. **Comprueba que la regla es de petición")]
    bloques = re.findall(r"```[a-z]*\n(.*?)```", hasta_pegar, re.DOTALL)
    generan = [i for i, b in enumerate(bloques) if "Set-Clipboard" in b or "pbcopy" in b]
    copian = [i for i, b in enumerate(bloques) if i not in generan]
    assert generan, "la guía debe generar el valor"
    assert copian, "la expresión de la regla se copia de la guía"
    assert min(generan) > max(copian), "copiar después de generar sustituiría el secreto"
    pegar = hasta_pegar.index("Pégalo en los dos sitios")
    assert hasta_pegar.index("RandomNumberGenerator") < pegar
    assert hasta_pegar.index("openssl rand -hex 32") < pegar
    assert "escribe** el nombre `SECRETO_DEL_BORDE`" in hasta_pegar
    assert "64 caracteres" in hasta_pegar[pegar:]
    # La rotación espera a que el borde propague antes de quitar el valor viejo (B3).
    rotacion = seccion[seccion.index("7. **Rotar el secreto") :]
    assert rotacion.index("Espera unos minutos") < rotacion.index("⋮ → Delete")


def test_la_guia_del_borde_exige_regla_de_peticion_y_lo_comprueba() -> None:
    """T-2.8 (ronda 2, B6): en staging y en producción las reglas se crearon como de
    **respuesta** y entregaban el secreto a cualquiera. La guía nombra «Request Header
    Transform», avisa contra la de respuesta y comprueba, en Windows y en Mac y para los dos
    dominios, que ninguna respuesta trae la cabecera."""
    guia = (RAIZ / "deploy" / "railway" / "README.md").read_text(encoding="utf-8")
    seccion = guia[guia.index("## K. La cabecera secreta del borde") :]
    assert "Request Header Transform Rule" in seccion
    assert "Response Header Transform Rule" in seccion  # el aviso de no elegirla
    comprobacion = seccion[seccion.index("4. **Comprueba que la regla es de petición") :]
    comprobacion = comprobacion[: comprobacion.index("5. **Vacía el portapapeles")]
    assert "Request Header Transform Rules" in comprobacion
    assert ".Headers.ContainsKey('X-Carta-Borde')" in comprobacion
    assert "grep -ci x-carta-borde" in comprobacion
    for dominio in ("https://staging.carta.cooking/health", "https://carta.cooking/health"):
        assert dominio in comprobacion, dominio
    assert "valor nuevo" in comprobacion
    # Ronda 3, B1: comprobación positiva, en Windows y en Mac, de que el valor casa: sin ella
    # una regla ausente o un valor mal tecleado pasaban por buenos.
    assert "(Invoke-RestMethod https://staging.carta.cooking/health).borde" in comprobacion
    assert "curl -s https://staging.carta.cooking/health" in comprobacion
    assert '"borde":"vigente"' in comprobacion
    # En la rotación: `nuevo` antes de quitar el viejo y `vigente` después del cambio de Railway.
    rotacion = seccion[seccion.index("7. **Rotar el secreto") :]
    antes, despues = rotacion.split("⋮ → Delete", 1)
    assert "**debe decir `nuevo`**" in antes and "no quites el viejo" in antes
    assert "**debe decir `vigente`**" in despues
    assert "carta.limites" not in rotacion, "los logs no prueban nada con poco tráfico"
    # La expresión de producción no es la de staging (se parecen).
    assert "sin** `staging`" in seccion


CARTAS_Y_PANELES = {
    "staging": ("staging.carta.cooking", "panel-staging.carta.cooking"),
    "produccion": ("carta.cooking", "panel.carta.cooking"),
}


def _expresiones(seccion: str) -> list[str]:
    """Las expresiones de Cloudflare de una sección de la guía, las que se copian y se pegan."""
    return [x.strip() for x in seccion.splitlines() if x.strip().startswith("(http.host")]


def _hosts(expresion: str) -> set[str]:
    lista = re.match(r"\(http\.host in \{([^}]*)\}", expresion)
    assert lista, expresion
    return set(re.findall(r'"([^"]+)"', lista[1]))


def test_las_reglas_del_borde_nombran_la_carta_y_el_panel() -> None:
    """T-4.39: sin el panel en la regla de la cabecera secreta, el servidor cuenta a todos los
    dueños como un solo visitante. Cada ambiente nombra sus dos direcciones y ninguna del otro."""
    guia = GUIA_RAILWAY.read_text(encoding="utf-8")
    seccion = guia[guia.index("## K. La cabecera secreta del borde") : guia.index("\n## L.")]
    assert [_hosts(x) for x in _expresiones(seccion)] == [
        set(CARTAS_Y_PANELES["staging"]),
        set(CARTAS_Y_PANELES["produccion"]),
    ]


def test_la_regla_de_las_lineas_cubre_todas_las_de_la_aplicacion_y_nada_mas() -> None:
    """La expresión de la sección J, evaluada contra las rutas SSE que publica la aplicación: la
    del panel lleva el restaurante al final y la expresión de antes no la cubría (T-4.39)."""
    from app.main import app

    guia = GUIA_RAILWAY.read_text(encoding="utf-8")
    seccion = guia[guia.index("\n## J.") : guia.index("## K. La cabecera secreta del borde")]
    (expresion,) = _expresiones(seccion)
    assert _hosts(expresion) == {h for par in CARTAS_Y_PANELES.values() for h in par}
    exactas = re.search(r"http\.request\.uri\.path in \{([^}]*)\}", expresion)
    prefijo = re.search(r'starts_with\(http\.request\.uri\.path, "([^"]+)"\)', expresion)
    assert exactas and prefijo
    rutas = set(re.findall(r'"([^"]+)"', exactas[1]))

    def cubre(ruta: str) -> bool:
        return ruta in rutas or ruta.startswith(prefijo[1])

    lineas, demas = set(), set()
    for ruta, metodos in app.openapi()["paths"].items():
        for metodo in metodos.values():
            contenido = metodo["responses"].get("200", {}).get("content", {})
            (lineas if "text/event-stream" in contenido else demas).add(ruta.split("{")[0])
    assert len(lineas) == 3, lineas
    assert {ruta for ruta in lineas if not cubre(ruta)} == set()
    assert {ruta for ruta in demas if cubre(ruta)} == set()


def test_la_marcha_atras_dice_que_hacer_con_el_panel() -> None:
    """T-4.39: la versión de antes no conoce la dirección del panel. Lo de Firebase va antes de
    volver, y la variable se mira después: sin ella la siguiente versión no arranca."""
    guia = GUIA_DESPLIEGUE.read_text(encoding="utf-8")
    seccion = guia[guia.index("\n## 4.") : guia.index("\n## 5.")]
    assert "**Mira que `DOMINIO_PANEL` siga ahí**" in seccion
    panel = seccion[seccion.index("**El panel, si vuelves a una versión anterior a T-4.39**") :]
    panel = panel[: panel.index("**Recarga las pantallas")]
    assert panel.index("**Antes de volver, mira Firebase:**") < panel.index("**No quites nada**")
    assert "**Add domain** → `carta.cooking`" in panel
    # La lista de Firebase no se arregla sola al avanzar otra vez: hay que decir que se quita.
    quitar = panel[panel.index("**Después de volver a avanzar, quítalo otra vez**") :].splitlines()[
        0
    ]
    assert "**Authorized domains**" in quitar and "una semana (Spec 005 §6.6)" in quitar
    assert "Firebase y los monitores, no" in panel
    # Los monitores marcarían caída sin serlo: van antes de volver.
    vigias = panel[panel.index("**Antes de volver, los monitores**") :].splitlines()[0]
    assert "**pausa `Carta panel`**" in vigias
    assert "en `Carta producción` cambia **Keyword** a `ok`" in vigias
    for documento in (
        RAIZ / "docs" / "mvp" / "adr" / "ADR-023-panel-en-su-subdominio.md",
        RAIZ / "docs" / "specs" / "005-panel-en-su-subdominio" / "spec.md",
    ):
        assert re.search(r"[Qq]u[íi]ta(lo)?\*?\*? otra vez", documento.read_text(encoding="utf-8"))


async def test_los_monitores_se_enteran_si_la_carta_deja_de_contestar_en_su_direccion() -> None:
    """T-4.39: con el `Host` equivocado todo da 404 menos `/health`, que sigue en 200 con `ok`. La
    palabra que buscan es la que contesta la aplicación cuando la dirección es la suya."""
    async with AsyncClient(
        transport=ASGITransport(app=create_app()), base_url="http://otro.ejemplo"
    ) as http:
        # Letra por letra: el monitor busca el texto, no lee el JSON.
        propia = await http.get("/health", headers={"Host": settings.DOMINIO})
        ajena = await http.get("/health")
    assert (propia.status_code, ajena.status_code) == (200, 200)
    assert '"sitio":"carta"' in propia.text
    assert '"sitio":null' in ajena.text and '"status":"ok"' in ajena.text

    guia = GUIA_RAILWAY.read_text(encoding="utf-8")
    pasos = {
        nombre: next(linea for linea in guia.splitlines() if marca in linea)
        for nombre, marca in (
            ("staging", "**Monitor Name:** `Carta staging`"),
            ("produccion", "Repite con `Carta producción`"),
        )
    }
    assert '**Keyword:** `"sitio":"carta"`' in pasos["staging"]
    assert "la palabra es `ok` **hasta que se publique v0.3.0**" in pasos["produccion"]
    assert '`"sitio":"carta"` desde ese día' in pasos["produccion"]
    assert '`"sitio":"panel"`' in pasos["produccion"]
    # Y un humo en rojo por la variable no se despacha como DNS.
    despliegue = GUIA_DESPLIEGUE.read_text(encoding="utf-8")
    publicar = despliegue[despliegue.index("\n## 3.") : despliegue.index("\n## 4.")]
    caso = next(linea for linea in publicar.splitlines() if '`"sitio":null`' in linea)
    assert "`DOMINIO`" in caso and "`DOMINIO_PANEL`" in caso


# Lo que contesta cada dirección en cada momento de la mudanza. `None`: no hay quien conteste.
MOMENTOS = {
    "antes": {"carta.cooking": "200", "panel.carta.cooking": None},
    "despues": {"carta.cooking": "302", "panel.carta.cooking": "200"},
}


@pytest.mark.parametrize("momento", MOMENTOS)
@pytest.mark.parametrize("autorizada", [True, False])
@pytest.mark.parametrize("ventana_de_google", ["200", "403", "000"])
def test_comprobar_paneles_pregunta_donde_vive_el_panel(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    momento: str,
    autorizada: bool,
    ventana_de_google: str,
) -> None:
    """T-4.39: con la carta redirigiendo `/admin`, el guion decía «no encontré la llave» y nadie
    vigilaba la restricción. Y del 16 al 25 de diciembre de 2026 dijo «RESTRINGIDA» de una llave
    que tampoco dejaba entrar con Google. La red es de mentira."""
    ruta = RAIZ / "docs" / "plan" / "seguridad" / "comprobar_paneles.py"
    especificacion = importlib.util.spec_from_file_location("comprobar_paneles", ruta)
    assert especificacion is not None and especificacion.loader is not None
    guion = importlib.util.module_from_spec(especificacion)
    especificacion.loader.exec_module(guion)
    assert guion.SITIOS == (
        ("staging.carta.cooking", "panel-staging.carta.cooking"),
        ("carta.cooking", "panel.carta.cooking"),
    )
    monkeypatch.setattr(guion, "SITIOS", guion.SITIOS[1:])
    llave = "AI" + "za" + "x" * 35  # de mitades: ninguna llave entera en el repositorio
    vive = "carta.cooking" if momento == "antes" else "panel.carta.cooking"
    acceso = "carta-de-mentira.firebaseapp.com"
    dominios = [acceso, "panel.carta.cooking", *(["carta.cooking"] if autorizada else [])]

    def curl(url: str, *args: str) -> tuple[str, str]:
        if "googleapis.com" in url:
            assert url.endswith(f"key={llave}")
            if args == ("-H", f"Referer: https://{acceso}/"):
                return ventana_de_google, ""
            propia = args == ("-H", f"Referer: https://{vive}/")
            return ("200", json.dumps({"authorizedDomains": dominios})) if propia else ("403", "")
        host, _, camino = url.removeprefix("https://").partition("/")
        codigo = MOMENTOS[momento][host]
        if codigo != "200":
            return codigo or "000", ""
        if camino == "admin":
            return "200", '<script src="/panel-assets/a.js">'
        assert camino == "panel-assets/a.js" or vive == "carta.cooking"
        return "200", f'k="{llave}"'

    monkeypatch.setattr(guion, "curl", curl)
    guion.llaves_de_firebase()
    salida = capsys.readouterr().out
    assert f"   {vive}: " in salida and "→ RESTRINGIDA\n" in salida
    assert ("sigue autorizada para entrar" in salida) == (momento == "despues" and autorizada)
    assert (f"NADIE PUEDE ENTRAR CON GOOGLE: falta «{acceso}/*»" in salida) == (
        ventana_de_google == "403"
    )
    assert ("no se pudo comprobar (000)" in salida) == (ventana_de_google == "000")
    assert llave not in salida


def test_borde_mjs_comprueba_la_regla_antes_de_medir() -> None:
    """B6: el guion pide /health por el borde y sale con 1 si la respuesta trae la cabecera,
    sin imprimir su valor ni su largo; lo hace antes de cualquier medición."""
    texto = (RAIZ / "pruebas" / "carga" / "local" / "borde" / "borde.mjs").read_text(
        encoding="utf-8"
    )
    assert "await comprobarRegla();" in texto
    assert texto.index("await comprobarRegla();") < texto.index("await directo()")
    funcion = texto[texto.index("async function comprobarRegla") :]
    funcion = funcion[: funcion.index("\n}\n") + 3]
    assert '"x-carta-borde"' in funcion and "process.exit(1)" in funcion
    assert "Request Header Transform" in funcion
    # Mira si la cabecera está, nunca su valor ni su largo.
    assert ".length" not in funcion and 'cabeceras["x-carta-borde"]' not in funcion
    # Ronda 3, B1: comprobación positiva. Por el borde `/health` debe decir el secreto esperado
    # (`vigente`, o `nuevo` en la rotación) y, entrando directo, `null`; sin eso, una regla
    # ausente o un valor mal tecleado pasaban por buenos.
    assert '"borde"' in texto and "casado !== ESPERAR" in funcion
    assert '["vigente", "nuevo"]' in texto
    assert "bordeDe(d) !== null" in funcion
    assert '"no-store"' in funcion


def test_dockerfile_fija_entorno_produccion_en_la_etapa_final() -> None:
    """T-4.10: una imagen sin `ENTORNO` arranca como producción (y no levanta sin secretos)."""
    etapas = DOCKERFILE.read_text(encoding="utf-8").split("\nFROM ")
    final = etapas[-1]
    assert final.startswith(("python:3.12", "python:")), "la etapa final es la de la API"
    # El ENV de la etapa final, no un comentario ni el de la etapa del frontend.
    instrucciones = re.findall(r"^ENV\s+((?:.*\\\n)*.*)$", final, re.MULTILINE)
    asignado = " ".join(i.replace("\\\n", " ") for i in instrucciones)
    assert re.search(r"(^|\s)ENTORNO=produccion(\s|$)", asignado), asignado


def test_dependabot_vigila_las_librerias_cada_semana() -> None:
    """T-4.10: lo que `dependabot.yml` declara se ata aquí para que un cambio se note."""
    config = yaml.safe_load((RAIZ / ".github" / "dependabot.yml").read_text(encoding="utf-8"))
    vistos = {(a["package-ecosystem"], a["directory"]): a for a in config["updates"]}
    for clave in (("uv", "/"), ("npm", "/frontend"), ("github-actions", "/"), ("docker", "/")):
        assert clave in vistos, clave
    assert all(a["schedule"]["interval"] == "weekly" for a in config["updates"])
    for clave in (("uv", "/"), ("npm", "/frontend")):
        grupos = vistos[clave]["groups"]
        (grupo,) = grupos.values()
        assert grupo["update-types"] == ["minor", "patch"], "las mayores van aparte"


def test_una_descarga_parada_se_corta_y_cabe_en_el_plazo_de_cada_trabajo_de_la_ci() -> None:
    """`actions/checkout` reintenta si git falla, pero no corta una descarga que no avanza."""
    ci = yaml.safe_load(CI.read_text(encoding="utf-8"))
    segundos = int(ci["env"]["GIT_HTTP_LOW_SPEED_TIME"])
    assert int(ci["env"]["GIT_HTTP_LOW_SPEED_LIMIT"]) > 0
    assert segundos > 0
    # Tres intentos y dos esperas de hasta 20 s (`retry-helper.ts` de actions/checkout v7.0.1).
    peor = 3 * segundos + 2 * 20
    plazos = {
        nombre: trabajo["timeout-minutes"] * 60
        for nombre, trabajo in ci["jobs"].items()
        if any("actions/checkout@" in paso.get("uses", "") for paso in trabajo["steps"])
    }
    assert plazos
    assert {n: p for n, p in plazos.items() if p <= peor + 60} == {}


def test_cada_telefono_simulado_tiene_el_plazo_que_pide_su_fila() -> None:
    """`matriz.mjs` puede pedir más de 45 minutos, y al principio sólo los Android lo respetaban."""
    flujo = yaml.safe_load((RAIZ / ".github/workflows/telefonos.yml").read_text(encoding="utf-8"))
    for sistema in ("ios", "android"):
        plazo = flujo["jobs"][sistema]["timeout-minutes"]
        assert plazo == "${{ matrix.minutos || 45 }}", sistema
