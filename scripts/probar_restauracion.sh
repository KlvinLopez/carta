#!/usr/bin/env bash
# Prueba de ida y vuelta del respaldo (T-4.3, punto 3): lo mismo que hace `deploy/respaldo/respaldar.sh`
# (pg_dump -Fc → age con llave PÚBLICA), pero con una llave DESECHABLE y sin R2, y después
# `scripts/restaurar.sh` sobre una base temporal nueva.
#
#   scripts/probar_restauracion.sh [--sin-pytest]
#
# Pasos: base de origen con un nombre nuevo → migraciones → semilla → pg_dump -Fc → age → restaurar.sh
# → mismos conteos por tabla y misma revisión de Alembic → `pytest tests/integration -q` sobre una
# segunda copia sin filas (`--sin-datos`; salvo --sin-pytest). Antes, los rechazos: llave equivocada,
# archivo dañado o truncado, base que no es temporal, base con tablas, base inexistente sin --crear.
#
# Y la vuelta a producción (T-4.37, paso 6), que es lo que promete `deploy/README.md` §8: un respaldo de
# AYER, hecho con el código de ayer y la migración anterior; un despliegue con migración y un día de
# trabajo después; restaurar en una base nueva al lado; `predespliegue.py`; la API contra ella, con
# `/ready` en 200 y el menú de La Ceiba; y las cookies de los teléfonos que seguían abiertos
# (`scripts/dia_perdido.py`). También al revés: un respaldo más nuevo que la imagen que corre. Al
# final, la base de antes está fila por fila como estaba.
#
# Requisitos: age, age-keygen, pg_dump, pg_restore, psql y curl; PostgreSQL local con
# `DATABASE_URL_SYNC` (el hook de sesión lo deja listo); y para el paso 6, que el clon traiga el commit
# anterior a la última migración. La llave desechable vive en un directorio temporal y se borra al
# salir: NUNCA es la de Railway ni se imprime. Las bases nuevas se QUEDAN (el hook de Bash no deja
# borrar bases); llevan el pid en el nombre para no chocar.
#
# Cada sentencia que falla corta el guion con su mensaje. La última línea impresa es el resumen que se
# pega en docs/plan/perf/restauraciones.md.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RAIZ"
CON_PYTEST=1
[ "${1:-}" = "--sin-pytest" ] && CON_PYTEST=0

: "${DATABASE_URL_SYNC:?falta DATABASE_URL_SYNC (el hook de sesión la exporta)}"
TMP="$(mktemp -d)"
API_PID=""
apagar_api() {
  [ -n "$API_PID" ] || return 0
  kill -TERM "$API_PID" 2>/dev/null || true
  wait "$API_PID" 2>/dev/null || true
  API_PID=""
}
trap 'apagar_api; rm -rf "$TMP"' EXIT

# Conexión al servidor por las variables de libpq (la clave no viaja por la línea de comandos).
eval "$(python3 - <<'PY'
import os, shlex
from urllib.parse import urlsplit, unquote
u = urlsplit(os.environ["DATABASE_URL_SYNC"])
for k, v in (("PGHOST", u.hostname), ("PGPORT", u.port or 5432), ("PGUSER", unquote(u.username or "")), ("PGPASSWORD", unquote(u.password or ""))):
    print(f"export {k}={shlex.quote(str(v))}")
PY
)"
SUFIJO="$$"
ORIGEN="carta_respaldo_origen_${SUFIJO}"
DESTINO="carta_test_restauracion_${SUFIJO}"
psq() { psql --no-psqlrc -X -At -v ON_ERROR_STOP=1 "$@"; }


echo "== 1. base de origen $ORIGEN: migraciones y semilla"
psq -d postgres -c "CREATE DATABASE \"$ORIGEN\" TEMPLATE template0" >/dev/null
DATABASE_URL="postgresql+asyncpg://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${ORIGEN}" ENTORNO=desarrollo uv run --quiet alembic upgrade head >/dev/null 2>&1
DATABASE_URL="postgresql+asyncpg://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${ORIGEN}" ENTORNO=desarrollo uv run --quiet python scripts/seed.py >/dev/null 2>&1

conteos() {
  psq -d "$1" -c "SELECT format('%s.%s', table_schema, table_name) || ' ' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1"
}
conteos "$ORIGEN" >"$TMP/conteos_origen"
FILAS="$(awk '{s += $2} END {print s}' "$TMP/conteos_origen")"
TABLAS="$(wc -l <"$TMP/conteos_origen" | tr -d ' ')"
echo "   $TABLAS tablas, $FILAS filas en total"

echo "== 2. llave desechable, volcado y cifrado (como respaldar.sh)"
age-keygen -o "$TMP/llave.txt" >/dev/null 2>&1
PUBLICA="$(age-keygen -y "$TMP/llave.txt")"
T0="$(date +%s.%N)"
pg_dump --format=custom --no-password --dbname="$ORIGEN" --file="$TMP/base.dump"
age --recipient "$PUBLICA" --output "$TMP/respaldo.dump.age" "$TMP/base.dump" 2>/dev/null
T1="$(date +%s.%N)"
rm -f "$TMP/base.dump"
TAMANO="$(wc -c <"$TMP/respaldo.dump.age" | tr -d ' ')"
echo "   archivo cifrado de $TAMANO bytes"

echo "== 3. restaurar.sh sobre $DESTINO"
T2="$(date +%s.%N)"
scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "$DESTINO" --crear | tee "$TMP/salida_restaurar"
T3="$(date +%s.%N)"
grep -q '^  public.restaurante ' "$TMP/salida_restaurar" || { echo "FALLO: la salida no trae conteos"; exit 1; }
conteos "$DESTINO" >"$TMP/conteos_destino"
if diff -u "$TMP/conteos_origen" "$TMP/conteos_destino"; then echo "   conteos idénticos en las $TABLAS tablas"; else echo "FALLO: los conteos difieren"; exit 1; fi
V_ORIGEN="$(psq -d "$ORIGEN" -c 'SELECT version_num FROM alembic_version')"
V_DESTINO="$(psq -d "$DESTINO" -c 'SELECT version_num FROM alembic_version')"
[ "$V_ORIGEN" = "$V_DESTINO" ] || { echo "FALLO: alembic $V_ORIGEN ≠ $V_DESTINO"; exit 1; }
# Los datos, no sólo los conteos: una huella de los contenidos de las tablas de la semilla.
huella() { psq -d "$1" -c "SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (SELECT (r.*)::text AS x FROM restaurante r UNION ALL SELECT (p.*)::text FROM platillo p UNION ALL SELECT (m.*)::text FROM mesa m UNION ALL SELECT (e.*)::text FROM personal_restaurante e) t"; }
[ "$(huella "$ORIGEN")" = "$(huella "$DESTINO")" ] || { echo "FALLO: los contenidos difieren"; exit 1; }
echo "   misma revisión de Alembic ($V_DESTINO) y mismo contenido en restaurante, platillo, mesa y personal"

echo "== 4. rechazos"
rechaza() { # rechaza <código esperado> <descripción> -- <comando…>
  esperado="$1"; descripcion="$2"; shift 3
  set +e; "$@" >"$TMP/rechazo" 2>&1; codigo=$?; set -e
  if [ "$codigo" = "$esperado" ]; then echo "   ok: $descripcion (código $codigo)"; else echo "FALLO: $descripcion salió con $codigo, esperaba $esperado"; cat "$TMP/rechazo"; exit 1; fi
}
age-keygen -o "$TMP/otra.txt" >/dev/null 2>&1
rechaza 4 "llave equivocada" -- scripts/restaurar.sh --llave "$TMP/otra.txt" --archivo "$TMP/respaldo.dump.age" --base "carta_test_rechazo_a_$SUFIJO" --crear
[ -z "$(psq -d postgres -c "SELECT 1 FROM pg_database WHERE datname = 'carta_test_rechazo_a_$SUFIJO'")" ] || { echo "FALLO: creó la base con una llave equivocada"; exit 1; }
cp "$TMP/respaldo.dump.age" "$TMP/danado.dump.age"
printf 'X' | dd of="$TMP/danado.dump.age" bs=1 seek=$((TAMANO / 2)) conv=notrunc 2>/dev/null
rechaza 5 "archivo dañado a la mitad (la transacción única no deja nada)" -- scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/danado.dump.age" --base "carta_test_rechazo_b_$SUFIJO" --crear
[ "$(psq -d "carta_test_rechazo_b_$SUFIJO" -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" = "0" ] || { echo "FALLO: el archivo dañado dejó tablas"; exit 1; }
head -c $((TAMANO / 2)) "$TMP/respaldo.dump.age" >"$TMP/truncado.dump.age"
rechaza 5 "archivo truncado" -- scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/truncado.dump.age" --base "carta_test_rechazo_c_$SUFIJO" --crear
rechaza 3 "base que no parece temporal" -- scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "railway"
rechaza 3 "base que ya tiene tablas" -- scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "$DESTINO"
rechaza 3 "base inexistente sin --crear" -- scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "carta_test_no_existe_$SUFIJO"
rechaza 5 "un servidor que no contesta" -- env PGPORT=1 scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "carta_test_rechazo_e_$SUFIJO" --crear
grep -q 'no pude conectarme al servidor' "$TMP/rechazo" || { echo "FALLO: no dice que el servidor no contesta"; exit 1; }
rechaza 2 "llave que no es privada" -- scripts/restaurar.sh --llave scripts/restaurar.sh --archivo "$TMP/respaldo.dump.age" --base "carta_test_rechazo_d_$SUFIJO"
rechaza 2 "sin llave" -- scripts/restaurar.sh --archivo "$TMP/respaldo.dump.age" --base "carta_test_rechazo_d_$SUFIJO"
rechaza 2 "fecha sin entorno" -- scripts/restaurar.sh 2026-12-19 --llave "$TMP/llave.txt" --base "carta_test_rechazo_d_$SUFIJO"
# Finales de línea de Windows (Git for Windows hace checkout con CRLF por omisión): el guion se niega
# con un mensaje que apunta a la guía, en vez de fallar en `set -eu`.
sed 's/$/\r/' scripts/restaurar.sh >"$TMP/restaurar_crlf.sh"
rechaza 2 "el guion con finales de línea de Windows (CRLF)" -- sh "$TMP/restaurar_crlf.sh" --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "carta_test_crlf_$SUFIJO" --crear
grep -q 'core.autocrlf=false' "$TMP/rechazo" || { echo "FALLO: el rechazo por CRLF no apunta a la guía"; exit 1; }
# Bajar de R2 por fecha: sin rclone ni R2 en la sesión, un `rclone` de mentira (listar y copiar) sirve una
# carpeta local como si fuera `r2:<bucket>/respaldos/<entorno>`; prueba cómo se elige el archivo.
mkdir -p "$TMP/bin" "$TMP/r2/respaldos/staging"
cat >"$TMP/bin/rclone" <<'FALSO'
#!/bin/sh
# Sólo `lsf` y `copyto`; el origen `r2:cubo/ruta` es `$FALSO_R2/ruta`.
[ "$1" = lsf ] || [ "$1" = copyto ] || exit 9
comando="$1"; shift
args=""
while [ "$#" -gt 0 ]; do
  case "$1" in --log-level | --retries) shift 2 ;; *) args="$args $1"; shift ;; esac
done
set -- $args
alla() { printf '%s' "$FALSO_R2/${1#r2:*/}"; }
if [ "$comando" = lsf ]; then ls "$(alla "$1")"; else cp "$(alla "$1")" "$2"; fi
FALSO
chmod +x "$TMP/bin/rclone"
cp "$TMP/respaldo.dump.age" "$TMP/r2/respaldos/staging/2026-12-18T040250Z.dump.age"
cp "$TMP/respaldo.dump.age" "$TMP/r2/respaldos/staging/2026-12-19T040015Z.dump.age"
cp "$TMP/danado.dump.age" "$TMP/r2/respaldos/staging/2026-12-19T050000Z.dump.age"
export FALSO_R2="$TMP/r2" R2_ENDPOINT=https://invalido.example R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET_PRIVADO=cubo
rcl() { PATH="$TMP/bin:$PATH" "$@"; }
rechaza 0 "bajar de R2 la fecha 2026-12-18" -- rcl scripts/restaurar.sh 2026-12-18 --entorno staging --llave "$TMP/llave.txt" --base "carta_test_r2_a_$SUFIJO" --crear --sin-datos
grep -q 'bajando 2026-12-18T040250Z.dump.age' "$TMP/rechazo" || { echo "FALLO: no eligió el respaldo del 18"; exit 1; }
rechaza 5 "ultimo elige el más reciente (aquí uno dañado) y no restaura nada" -- rcl scripts/restaurar.sh ultimo --entorno staging --llave "$TMP/llave.txt" --base "carta_test_r2_b_$SUFIJO" --crear --sin-datos
grep -q 'bajando 2026-12-19T050000Z.dump.age' "$TMP/rechazo" || { echo "FALLO: ultimo no eligió el del 19 a las 05:00"; exit 1; }
rechaza 4 "fecha sin respaldo" -- rcl scripts/restaurar.sh 2026-12-01 --entorno staging --llave "$TMP/llave.txt" --base "carta_test_r2_c_$SUFIJO" --crear
rechaza 2 "R2 sin credenciales" -- env -u R2_ENDPOINT PATH="$TMP/bin:$PATH" scripts/restaurar.sh ultimo --entorno staging --llave "$TMP/llave.txt" --base "carta_test_r2_d_$SUFIJO"
unset FALSO_R2 R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_PRIVADO
if grep -rq 'AGE-SECRET-KEY' "$TMP/rechazo" "$TMP/salida_restaurar"; then echo "FALLO: se imprimió una llave"; exit 1; fi

PYTEST="omitido"
if [ "$CON_PYTEST" = 1 ]; then
  # Las pruebas de integración suponen una base vacía (37 de ellas fallan sobre la copia completa, que
  # trae la semilla: leen tablas enteras). Se corren sobre una segunda restauración del mismo archivo,
  # `--sin-datos` (esquema y la fila de alembic_version): comprueban que el esquema que trae el respaldo
  # es el que espera el código. Que los datos volvieron lo dijeron los conteos y la huella del paso 3.
  DESTINO2="carta_test_restauracion_esquema_${SUFIJO}"
  URL_DESTINO2="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${DESTINO2}"
  echo "== 5. restaurar.sh --sin-datos sobre $DESTINO2 y pytest tests/integration -q"
  scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "$DESTINO2" --crear --sin-datos >"$TMP/salida_sin_datos"
  CON_FILAS="$(conteos "$DESTINO2" | awk '$2 > 0 && $1 != "public.alembic_version" {print $1}' | tr '\n' ' ')"
  [ -z "$CON_FILAS" ] || { echo "FALLO: --sin-datos dejó filas en: $CON_FILAS"; exit 1; }
  T4="$(date +%s.%N)"
  set +e
  ENTORNO=desarrollo TEST_DATABASE_URL="$URL_DESTINO2" uv run --quiet pytest tests/integration -q -p no:cacheprovider >"$TMP/pytest.txt" 2>&1
  CODIGO=$?
  set -e
  T5="$(date +%s.%N)"
  tail -n 3 "$TMP/pytest.txt"
  [ "$CODIGO" = 0 ] || { echo "FALLO: pytest salió con $CODIGO"; exit 1; }
  PYTEST="$(tail -n 1 "$TMP/pytest.txt" | sed 's/^=* *//; s/ *=*$//') en $(awk -v a="$T4" -v b="$T5" 'BEGIN {printf "%.0f", b - a}') s, sobre la copia sin datos"
fi

# ── 6. La vuelta a producción (T-4.37) ──────────────────────────────────────────────────────────────
echo "== 6. volver a producción desde el respaldo de ayer (deploy/README.md §8)"
url_de() { echo "postgresql+asyncpg://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/$1"; }
fallar() { echo "FALLO: $1"; exit 1; }
# El código de ayer: el árbol del commit anterior al que añadió la migración de la cabeza.
CABEZA_ARCHIVO="$(grep -ls "^revision.*= \"$V_DESTINO\"" migrations/versions/*.py)"
COMMIT_CABEZA="$(git log -1 --format=%H --diff-filter=A -- "$CABEZA_ARCHIVO")"
if [ -z "$COMMIT_CABEZA" ] || ! git rev-parse --quiet --verify "$COMMIT_CABEZA^" >/dev/null; then
  fallar "el clon no trae el commit anterior a la última migración (trae más historia: git fetch --deepen=200)"
fi
mkdir "$TMP/ayer" && git archive "$COMMIT_CABEZA^" | tar -x -C "$TMP/ayer"
[ ! -e "$TMP/ayer/$CABEZA_ARCHIVO" ] || fallar "el código de ayer ya trae la última migración"
PYTHON="$(uv run --quiet python -c 'import sys; print(sys.executable)' 2>/dev/null)"
azar() { "$PYTHON" -c 'import secrets; print(secrets.token_urlsafe(32))'; }
CARTA_GUION_TOKEN="$(azar)"; SECRETO="$(azar)"; BORDE="$(azar)"
export CARTA_GUION_TOKEN
# Nada de fuera llega a la API de la prueba: vacío, no borrado (`Settings` lee `.env` para lo que falte).
VACIAS=()
for v in R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_PUBLICO R2_BUCKET_PRIVADO R2_URL_PUBLICA \
  RESEND_API_KEY ALERTAS_CORREO_DE ALERTAS_CORREO_PARA SENTRY_DSN SENTRY_DSN_PWA VITE_SENTRY_DSN CLOUDFLARE_ZONE_ID \
  CLOUDFLARE_API_TOKEN ANTHROPIC_API_KEY METRICAS_TOKEN SECRETO_DEL_BORDE SECRETO_DEL_BORDE_NUEVO; do VACIAS+=("$v="); done
ejecutar() { # ejecutar <árbol> <base> <programa…>: con el código de ese árbol, en desarrollo
  # SUSTITUYE al proceso (`exec`): se llama con `&` o entre paréntesis. Así `$!` es el programa y no un
  # bash que lo envuelve: al matar a ese bash, la API anterior seguía contestando con la otra base.
  local arbol="$1" base_api="$2"
  shift 2
  cd "$arbol"
  exec env -u PGHOST -u PGPORT "${VACIAS[@]}" PYTHONPATH="$arbol" ENTORNO=desarrollo DOMINIO=localhost \
    SECRET_KEY="$SECRETO" DATABASE_URL="$(url_de "$base_api")" ALMACEN_LOCAL_RUTA="$TMP/datos" "$@"
}
predespliegue() { # predespliegue <árbol> <base>: como en Railway, con ENTORNO=staging y variables de mentira
  (cd "$1" && env -u PGHOST -u PGPORT "${VACIAS[@]}" PYTHONPATH="$1" ENTORNO=staging DOMINIO=prueba.example \
    SECRET_KEY="$SECRETO" SECRETO_DEL_BORDE="$BORDE" DATABASE_URL="$(url_de "$2")" R2_ENDPOINT=https://invalido.example \
    R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET_PUBLICO=x R2_BUCKET_PRIVADO=x R2_URL_PUBLICA=https://invalido.example \
    "$PYTHON" scripts/predespliegue.py) >"$TMP/predespliegue" 2>&1 || { cat "$TMP/predespliegue"; fallar "predespliegue.py salió con error sobre $2"; }
}
PUERTO="$("$PYTHON" -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
API="http://127.0.0.1:$PUERTO"
encender_api() { # encender_api <árbol> <base>
  apagar_api
  if curl -s -o /dev/null "$API/health"; then fallar "la API anterior sigue contestando en el puerto"; fi
  ejecutar "$1" "$2" "$PYTHON" -m uvicorn servidor_de_guiones:app --app-dir "$RAIZ/frontend/scripts" --host 127.0.0.1 \
    --port "$PUERTO" --timeout-graceful-shutdown 3 >"$TMP/uvicorn.txt" 2>&1 &
  API_PID=$!
  for _ in $(seq 1 120); do
    kill -0 "$API_PID" 2>/dev/null || break
    if [ "$(curl -s -o "$TMP/ready" -w '%{http_code}' "$API/ready" || true)" = 200 ]; then return 0; fi
    pausa 0.5
  done
  tail -n 20 "$TMP/uvicorn.txt"
  fallar "la API no quedó lista sobre $2"
}
pausa() { "$PYTHON" -c "import time; time.sleep($1)"; }
menu_responde() { [ "$(curl -s -o "$TMP/menu" -w '%{http_code}' "$API/api/v1/p/menu/la-ceiba")" = 200 ] && grep -q 'La Ceiba' "$TMP/menu"; }
dia() { "$PYTHON" scripts/dia_perdido.py "$1" --api "$API" --estado "$TMP/estado.json" || fallar "el momento «$1» no salió como dice la guía"; }
revision() { psq -d "$1" -c 'SELECT version_num FROM alembic_version'; }
# La huella de TODAS las filas de TODAS las tablas: ni una nueva, ni una menos, ni una cambiada.
huella_completa() {
  psq -d "$1" -c "SELECT format('SELECT %L || md5(coalesce(string_agg(t::text, chr(10) ORDER BY t::text), %L)) FROM %I.%I t', table_name || ' ', '', table_schema, table_name) FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1" >"$TMP/huella.sql"
  while IFS= read -r consulta; do psq -d "$1" -c "$consulta" </dev/null; done <"$TMP/huella.sql"
}

VIVA="carta_viva_${SUFIJO}"                             # la que está en producción
NUEVA="carta_restauracion_$(date -u +%Y%m%d)_${SUFIJO}" # la de la guía, creada al lado
echo "   ayer: base $VIVA con el código de antes de la última migración, y su respaldo"
psq -d postgres -c "CREATE DATABASE \"$VIVA\" TEMPLATE template0" >/dev/null
predespliegue "$TMP/ayer" "$VIVA"
V_AYER="$(revision "$VIVA")"
[ "$V_AYER" != "$V_DESTINO" ] || fallar "la base de ayer nació en la migración de hoy"
(ejecutar "$TMP/ayer" "$VIVA" "$PYTHON" scripts/seed.py) >"$TMP/semilla" 2>&1 || fallar "la semilla de ayer"
encender_api "$TMP/ayer" "$VIVA"
dia antes
# Apagada: `ultimo_uso_en` y las sesiones no se mueven entre el respaldo y los conteos.
apagar_api
pausa 1.1
CORTE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" # la hora que lleva el nombre del archivo
pg_dump --format=custom --no-password --dbname="$VIVA" | age --recipient "$PUBLICA" --output "$TMP/ayer.dump.age" 2>/dev/null
conteos "$VIVA" >"$TMP/conteos_ayer"

echo "   hoy: despliegue con migración ($V_AYER → $V_DESTINO) y un día de trabajo"
predespliegue "$RAIZ" "$VIVA"
[ "$(revision "$VIVA")" = "$V_DESTINO" ] || fallar "la base viva no llegó a $V_DESTINO"
encender_api "$RAIZ" "$VIVA"
dia despues

echo "   desastre: se apaga la API y se restaura al lado, en $NUEVA"
apagar_api
conteos "$VIVA" >"$TMP/conteos_viva"
huella_completa "$VIVA" >"$TMP/huella_viva"
scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/ayer.dump.age" --base "$NUEVA" --crear >"$TMP/salida_vuelta"
grep -q "la cabeza es $V_DESTINO" "$TMP/salida_vuelta" || fallar "restaurar.sh no avisa que falta migrar"
grep -q 'deploy/README.md §8.7' "$TMP/salida_vuelta" || fallar "restaurar.sh no dice cómo seguir"
conteos "$NUEVA" | diff -u "$TMP/conteos_ayer" - || fallar "la base nueva no trae lo que había a la hora del respaldo"
predespliegue "$RAIZ" "$NUEVA"
[ "$(revision "$NUEVA")" = "$V_DESTINO" ] || fallar "predespliegue.py no migró la base restaurada"
encender_api "$RAIZ" "$NUEVA"
echo "   ok: predespliegue.py la llevó de $V_AYER a $V_DESTINO y /ready responde 200"
menu_responde || fallar "el menú de La Ceiba no responde"
echo "   ok: el menú de La Ceiba responde 200"
dia comprobar
# El reloj que sí corre mientras el respaldo está guardado: el de los tres días sin uso del aparato.
apagar_api
psq -d "$NUEVA" -c "UPDATE aparato_personal SET ultimo_uso_en = ultimo_uso_en - interval '4 days'" >/dev/null
encender_api "$RAIZ" "$NUEVA"
dia envejecido
apagar_api

echo "   qué se perdió, según la base de antes (deploy/recuperacion/que_se_perdio.sql)"
psql --no-psqlrc -X -d "$VIVA" -v ON_ERROR_STOP=1 -v corte="$CORTE" -f deploy/recuperacion/que_se_perdio.sql | tee "$TMP/perdido"
for espera in 'comandas que ya no están *| *2$' 'platillos nuevos o cambiados: .*| *1$' 'QR regenerados: .*| *1$' \
  'personas dadas de alta: .*| *1$' 'personas dadas de baja, .*| *2$' 'aparatos autorizados: .*| *1$' 'aparatos dados de baja: .*| *1$'; do
  grep -q "$espera" "$TMP/perdido" || fallar "que_se_perdio.sql no trae: $espera"
done

# Sobre la copia recién restaurada y ya usada: el precio es el de antes (deploy/README.md §8.4).
psql --no-psqlrc -X -At -d "$NUEVA" -v ON_ERROR_STOP=1 -v restaurante=la-ceiba -f deploy/recuperacion/carta_de_antes.sql >"$TMP/carta"
PLATILLOS="$(psq -d "$NUEVA" -c "SELECT count(*) FROM platillo p JOIN restaurante r ON r.id = p.restaurante_id WHERE r.slug = 'la-ceiba'")"
[ "$PLATILLOS" -gt 0 ] && [ "$(wc -l <"$TMP/carta")" -eq "$PLATILLOS" ] || fallar "carta_de_antes.sql no trae los $PLATILLOS platillos de La Ceiba"
[ -z "$(psql --no-psqlrc -X -At -d "$NUEVA" -v restaurante=otro -f deploy/recuperacion/carta_de_antes.sql)" ] || fallar "carta_de_antes.sql trae platillos de otro restaurante"
echo "   ok: carta_de_antes.sql enseña los $PLATILLOS platillos de La Ceiba y de nadie más"

echo "   un respaldo más nuevo que la imagen que corre (se había vuelto atrás la versión)"
# El respaldo del paso 2 está en la cabeza; el código es el de ayer, que no la conoce.
DELANTE="carta_restauracion_delante_${SUFIJO}"
scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/respaldo.dump.age" --base "$DELANTE" --crear >/dev/null
predespliegue "$TMP/ayer" "$DELANTE"
grep -q 'la base va por delante del código' "$TMP/predespliegue" || fallar "predespliegue.py de ayer no avisó que la base va por delante"
[ "$(revision "$DELANTE")" = "$V_DESTINO" ] || fallar "el código de ayer tocó la revisión de la base"
encender_api "$TMP/ayer" "$DELANTE"
menu_responde || fallar "el código de ayer no sirve el menú sobre la base más nueva"
apagar_api
echo "   ok: arranca con aviso, sin migrar, y el menú responde"

# La de antes no se tocó: mismas filas, mismo contenido, misma revisión.
conteos "$VIVA" | diff -u "$TMP/conteos_viva" - || fallar "la base de antes cambió de filas"
huella_completa "$VIVA" | diff -u "$TMP/huella_viva" - || fallar "la base de antes cambió de contenido"
[ "$(revision "$VIVA")" = "$V_DESTINO" ] || fallar "la base de antes cambió de revisión"
echo "   ok: la base de antes, $VIVA, quedó igual en sus $(wc -l <"$TMP/huella_viva" | tr -d ' ') tablas (conteos y huella de cada fila)"

awk -v t0="$T0" -v t1="$T1" -v t2="$T2" -v t3="$T3" -v tam="$TAMANO" -v tablas="$TABLAS" -v filas="$FILAS" -v v="$V_DESTINO" -v py="$PYTEST" 'BEGIN {
  printf "RESUMEN: archivo cifrado %d bytes · volcado y cifrado %.1f s · restauración %.1f s · %d tablas, %d filas · alembic %s · pytest: %s · vuelta a producción: bien\n", tam, t1 - t0, t3 - t2, tablas, filas, v, py }'
