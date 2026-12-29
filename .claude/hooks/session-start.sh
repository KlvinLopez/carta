#!/bin/bash
# SessionStart: deja una sesión de Claude Code en la nube lista para correr lint y pruebas de Carta.
# - Instala dependencias de Python con uv (Python 3.12) en .venv
# - Levanta un PostgreSQL 16 local (sin Docker) y crea las bases de desarrollo y pruebas
# - Exporta DATABASE_URL, DATABASE_URL_SYNC y TEST_DATABASE_URL para la sesión
# Idempotente: se puede correr varias veces. Sólo actúa en sesiones remotas.
# Para probarlo en un shell limpio hay que simular la sesión remota (sin eso sale en silencio con 0):
#   env -i HOME=$HOME PATH=$PATH CLAUDE_CODE_REMOTE=true CLAUDE_PROJECT_DIR=$PWD CLAUDE_ENV_FILE=/ruta/envfile bash .claude/hooks/session-start.sh

set -uo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

raiz="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$raiz" || exit 0
registro="$raiz/.claude/session-start.log"
: > "$registro"
log() { echo "[carta] $*" | tee -a "$registro"; }

# ── 1. Python y dependencias ─────────────────────────────────────────────────
if command -v uv >/dev/null 2>&1; then
  if [ -f uv.lock ]; then
    # Camino normal desde T-0.1: uv crea .venv con el Python de pyproject e instala todo (incluido el grupo dev).
    log "uv sync --frozen"
    uv sync --frozen >>"$registro" 2>&1 || uv sync >>"$registro" 2>&1 || log "uv sync falló (ver $registro)"
  else
    if [ ! -x .venv/bin/python ]; then
      log "creando .venv con Python 3.12"
      uv venv --python 3.12 .venv >>"$registro" 2>&1 || log "no se pudo crear .venv (ver $registro)"
    fi
    if [ -x .venv/bin/python ]; then
      log "instalando dependencias desde pyproject.toml"
      if ! uv pip install --python .venv/bin/python -e ".[dev]" >>"$registro" 2>&1; then
        # Si el paquete no se puede construir (pyproject viejo), instala sólo las dependencias.
        uv pip install --python .venv/bin/python -r pyproject.toml --extra dev >>"$registro" 2>&1 \
          || log "instalación de dependencias falló (ver $registro)"
      fi
    fi
  fi
else
  log "uv no está instalado; omito Python"
fi

# ── 2. PostgreSQL local (sin Docker) ─────────────────────────────────────────
PG_BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
PGPORT="${CARTA_PGPORT:-5432}"
# PostgreSQL se niega a correr como root: si somos root, usamos el usuario del sistema `postgres`.
if [ "$(id -u)" = "0" ] && id postgres >/dev/null 2>&1; then
  PGDATA="/var/lib/postgresql/carta"
  como_pg() { runuser -u postgres -- "$@"; }
else
  PGDATA="${HOME}/.carta-pg"
  como_pg() { "$@"; }
fi
if [ -n "$PG_BIN" ] && [ -x "$PG_BIN/pg_ctl" ]; then
  if [ ! -f "$PGDATA/PG_VERSION" ]; then
    log "inicializando PostgreSQL en $PGDATA"
    mkdir -p "$PGDATA" && { [ "$(id -u)" != "0" ] || chown postgres:postgres "$PGDATA"; }
    como_pg "$PG_BIN/initdb" -D "$PGDATA" -U postgres --auth=trust -E UTF8 >>"$registro" 2>&1 || log "initdb falló (ver $registro)"
  fi
  if ! "$PG_BIN/pg_isready" -q -h 127.0.0.1 -p "$PGPORT" 2>/dev/null; then
    log "arrancando PostgreSQL en el puerto $PGPORT"
    como_pg "$PG_BIN/pg_ctl" -D "$PGDATA" -o "-p $PGPORT -k /tmp -c listen_addresses=127.0.0.1" -l "$PGDATA/postgres.log" -w start >>"$registro" 2>&1 || log "pg_ctl start falló (ver $registro)"
  fi
  if "$PG_BIN/pg_isready" -q -h 127.0.0.1 -p "$PGPORT" 2>/dev/null; then
    psql="$PG_BIN/psql -h 127.0.0.1 -p $PGPORT -U postgres -v ON_ERROR_STOP=0 -q"
    $psql -tc "SELECT 1 FROM pg_roles WHERE rolname='carta'" | grep -q 1 || $psql -c "CREATE ROLE carta LOGIN PASSWORD 'carta_dev_password' SUPERUSER" >>"$registro" 2>&1
    for db in carta_db carta_test; do
      $psql -tc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 || $psql -c "CREATE DATABASE $db OWNER carta" >>"$registro" 2>&1
    done
    log "PostgreSQL listo: carta_db y carta_test en 127.0.0.1:$PGPORT"
  fi
else
  log "PostgreSQL no está instalado en esta imagen; las pruebas de integración necesitarán docker compose"
fi

# ── 3. Variables de entorno para la sesión ──────────────────────────────────
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  {
    echo "export DATABASE_URL='postgresql+asyncpg://carta:carta_dev_password@127.0.0.1:${PGPORT}/carta_db'"
    echo "export DATABASE_URL_SYNC='postgresql://carta:carta_dev_password@127.0.0.1:${PGPORT}/carta_db'"
    echo "export TEST_DATABASE_URL='postgresql+asyncpg://carta:carta_dev_password@127.0.0.1:${PGPORT}/carta_test'"
    echo "export SECRET_KEY='solo-para-desarrollo-local-no-usar-en-produccion-0123456789'"
    echo "export ENTORNO='desarrollo'"
    echo "export PYTHONPATH=\"$raiz\""
    echo "export PATH=\"$raiz/.venv/bin:\$PATH\""
  } >> "$CLAUDE_ENV_FILE"
fi
if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
fi

# ── 4. Etiquetas v0.1.0 y v0.2.0 (T-3.22, T-4.62) ───────────────────────────
# `tests/integration/test_rollback_v010.py` y `test_rollback_v020.py` corren el código de esas
# etiquetas; el clon de la nube no las trae. Sin red (o pasados 20 s) sigue con 0 y la prueba
# falla diciendo cómo traerla. Si una no apunta al commit que se publicó, se avisa.
traer_etiqueta() {
  if ! git rev-parse --verify --quiet "$1^{commit}" >/dev/null 2>&1; then
    timeout 20 git fetch --no-tags --depth=1 origin "+refs/tags/$1:refs/tags/$1" >>"$registro" 2>&1 \
      || { log "no pude traer la etiqueta $1 (ver $registro)"; return 0; }
  fi
  [ "$(git rev-parse "$1^{commit}" 2>/dev/null)" = "$2" ] \
    || log "OJO: la etiqueta $1 no apunta al commit que se publicó ($2)"
}
traer_etiqueta v0.1.0 e80a39d882bd057c412bd838130e2b3c6fbfd298
traer_etiqueta v0.2.0 cf12d50be36fa42a5a607c0669bac1c4377067af
# La v0.3.0 todavía no tiene etiqueta (T-4.116): al publicarse, `traer_etiqueta v0.3.0` y su commit.
antes_de_v030=4b1c1c4afc2846d745cbe0eb9138b6614d7aaf3d
git cat-file -e "$antes_de_v030^{commit}" 2>/dev/null \
  || timeout 20 git fetch --no-tags --depth=1 origin "$antes_de_v030" >>"$registro" 2>&1 \
  || log "no pude traer el commit de la v0.3.0 (ver $registro)"

log "listo. Comandos: uv run ruff check app · uv run pytest -q · uv run uvicorn app.main:app --port 8000"
exit 0
